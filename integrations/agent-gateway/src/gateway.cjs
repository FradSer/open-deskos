'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { randomUUID, createHash } = require('node:crypto')
const { createStateStore } = require('./state-store.cjs')
const { projectPath, containsProject } = require('./paths.cjs')
const { createSessionInventory, createOwnedPiNameReader, sessionIdentity, linkPersistedPiReplies } = require('./readers.cjs')
const { openNativeSession: defaultOpenNativeSession } = require('./native-session.cjs')

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const MUTATIONS = new Set(['start', 'resume', 'prompt', 'cancel', 'respond', 'end'])
const READS = new Set(['list', 'status', 'history', 'events', 'health'])
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const failure = code => Object.assign(Error(code), { code })

// The CLI and socket clients serialize the same fields in different orders.
// Sort only object keys. Native decision arrays are ordered answers.
function orderedFields(value) {
  if (Array.isArray(value)) return value.map(orderedFields)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, orderedFields(value[key])]))
}

// Older Pi journals repeated an assistant event with a synthetic stop at
// agent_end. Repair only the read view, preserving positions and native IDs.
function readJournal(store, record) {
  const rows = store.events(record.sessionId)
  if (record.agent !== 'pi') return rows
  const answers = new Map()
  let latest
  for (const { event } of rows) {
    if (event.type === 'message') {
      const message = event.event
      if (message.kind === 'assistant' && !message.partial && message.eventId) {
        const original = answers.get(message.eventId)
        if (original && message.stopReason === 'stop') event.event = original
        else answers.set(message.eventId, message)
      }
      if (message.kind !== 'user' || message.delivery === 'pending') latest = event.event
    } else if (event.type === 'turn-ended') {
      if (event.outcome === 'finished' && latest && (latest.kind !== 'assistant' || latest.partial || latest.stopReason !== 'stop')) {
        event.outcome = latest.stopReason === 'aborted' ? 'cancelled' : 'failed'
      }
      latest = undefined
      answers.clear()
    }
  }
  return rows
}

function createSessionGateway({ stateDirectory, inventory = createSessionInventory(), openNativeSession = defaultOpenNativeSession,
  providers = { pi: {}, codex: {}, claude: {} }, now = Date.now, maxRunning = 8, authorizeProject = () => true, onDiagnostic = () => {} } = {}) {
  const store = createStateStore(stateDirectory), records = new Map(), runtimes = new Map(), locks = new Map(), drafts = new Map(), listeners = new Set(), controllers = new Map()
  const recordJobs = new Map()
  // The opening job can still be waiting for the connected peer's first receipt.
  const atCapacity = () => new Set([...recordJobs.keys(), ...runtimes.keys()]).size >= maxRunning
  const piSessionRoot = path.join(store.root, 'native', 'pi', 'sessions')
  const ownedPiName = createOwnedPiNameReader(piSessionRoot)
  let observedNames = new Map()
  let closed = false
  const save = record => { record.updatedAt = now(); store.write('sessions', record.sessionId, record) }
  for (const record of store.list('sessions')) {
    if (!record || !UUID.test(record.sessionId) || typeof record.agent !== 'string') throw failure('invalid_gateway_recovery_state')
    // Never replay a prompt retained by an earlier gateway during startup.
    delete record.initialPrompt
    const tail = readJournal(store, record)
    const lastTurn = tail.findLast(row => row.event.type === 'turn-ended')?.event
    record.position = Math.max(record.position || 0, tail.at(-1)?.position || 0)
    if (record.lifecycle !== 'ended') { record.lifecycle = 'interrupted'; record.state = 'interrupted'; record.controlEpoch++; save(record) }
    if (record.agent === 'pi' && record.lastTurnOutcome === 'finished' && lastTurn
      && (!lastTurn.nativeTurnId || lastTurn.nativeTurnId === record.lastTurnId)) record.lastTurnOutcome = lastTurn.outcome
    records.set(record.sessionId, record)
  }
  const snapshot = id => {
    const record = records.get(id)
    if (!record) return null
    const native = runtimes.get(id)?.snapshot()
    const state = native?.state || record.state
    const live = Boolean(native && state !== 'ended')
    const nativeTurnId = native?.nativeTurnId || null
    const privateName = record.agent === 'pi' ? ownedPiName(record) : undefined
    const name = privateName ?? observedNames.get(record.agent + ':' + record.nativeSessionId) ?? record.name
    const { nativeSessionFile, ...publicRecord } = record
    return { ...publicRecord, ...(typeof name === 'string' ? { name } : {}), state, nativeTurnId, uuid: id, pid: null, isAlive: live,
      status: state === 'running' || state === 'waiting' ? 'running' : state === 'idle' ? 'settled' : state === 'ended' || state === 'interrupted' ? 'exited' : 'unknown',
      workspaceName: path.basename(record.cwd) || record.cwd,
      revision: hash([id, record.agent, record.nativeSessionId, record.controlEpoch, record.lifecycle, nativeTurnId]),
      capabilities: { read: true, reply: live && ['idle', 'error'].includes(state), cancel: live && Boolean(nativeTurnId), respond: live && Boolean(native?.requests?.length), resume: !live && Boolean(record.nativeSessionId) && record.explicitEnded !== true },
      gateway: true, requests: native?.requests || [] }
  }
  const publish = (record, cause) => { for (const listener of listeners) { try { listener(snapshot(record.sessionId), cause) } catch {} } }
  const diagnose = (record, code) => { try { onDiagnostic({ agent: record.agent, sessionId: record.sessionId, nativeSessionId: record.nativeSessionId || null, code }) } catch {} }
  const append = (record, event) => {
    record.position++
    store.append(record.sessionId, { position: record.position, event })
    save(record); publish(record, event.type)
  }
  function nativeEvent(record, event) {
    if (closed) return
    if (event.type === 'message') {
      if (event.event.kind === 'user') return // The admission journal owns submitted user messages.
      // Pi streams one assistant message at a time. A retry can replace a
      // draft whose failed message_end contained no visible text.
      if (record.agent === 'pi' && event.event.kind === 'assistant') drafts.get(record.sessionId)?.clear()
      if (event.event.partial) {
        if (!drafts.has(record.sessionId)) drafts.set(record.sessionId, new Map())
        drafts.get(record.sessionId).set(event.event.eventId, event.event); publish(record)
      } else {
        drafts.get(record.sessionId)?.delete(event.event.eventId)
        if (event.event.kind === 'assistant') record.activity = event.event.text.slice(0, 4096)
        append(record, event)
      }
    } else {
      if (event.type === 'ready') { record.nativeSessionId = event.nativeSessionId; record.lifecycle = 'live'; record.state = 'idle'; record.controlEpoch++; delete record.errorCode }
      if (record.agent === 'pi' && event.type === 'turn-started') {
        record.currentTurnId = event.nativeTurnId
        record.state = 'running'
        drafts.delete(record.sessionId)
        delete record.errorCode
      }
      if (event.type === 'turn-ended') {
        if (event.outcome === 'cancelled') drafts.delete(record.sessionId)
        record.state = event.outcome === 'failed' ? 'error' : 'idle'
        record.lastTurnOutcome = event.outcome
        record.lastTurnId = record.currentTurnId || event.nativeTurnId
        record.currentTurnId = null
        record.controlEpoch++
        if (event.outcome === 'failed') diagnose(record, record.errorCode || 'native_turn_failed')
      }
      if (event.type === 'closed') {
        record.state = 'ended'; record.lifecycle = 'ended'; record.controlEpoch++
        // A failed handshake still reports its error through the opening job.
        if (runtimes.delete(record.sessionId)) controllers.delete(record.sessionId)
      }
      if (event.type === 'error') { record.errorCode = event.code; diagnose(record, event.code) }
      append(record, event)
    }
  }
  function open(record, { text, mutationId }, source) {
    const controller = new AbortController(); controllers.set(record.sessionId, controller)
    const current = () => !closed && !controller.signal.aborted && controllers.get(record.sessionId) === controller
    const job = Promise.resolve().then(() => openNativeSession(record.agent, {
      ...providers[record.agent], cwd: record.cwd, nativeSessionId: record.nativeSessionId || undefined,
      sessionFile: source?.file || record.nativeSessionFile, stateDirectory: store.root,
      sessionDirectory: path.join(store.root, 'native', record.agent, 'sessions'),
      signal: controller.signal,
      onEvent: event => { if (current()) nativeEvent(record, event) },
    })).then(async runtime => {
      if (!current()) { await runtime.close(); return }
      runtimes.set(record.sessionId, runtime)
      record.nativeSessionId = runtime.snapshot().nativeSessionId
      if (runtime.snapshot().sessionFile) record.nativeSessionFile = runtime.snapshot().sessionFile
      record.state = runtime.snapshot().state; record.lifecycle = 'live'; save(record); publish(record)
      if (text) {
        try { await deliver(record, runtime, text, mutationId) }
        catch (error) {
          if (!current()) return
          record.errorCode = error.code || 'native_delivery_unknown'; save(record); publish(record)
        }
      }
    }).catch(error => {
      if (!current()) return
      controllers.delete(record.sessionId)
      record.state = 'error'; record.lifecycle = 'interrupted'; record.errorCode = error.code || 'native_open_failed'; record.controlEpoch++
      diagnose(record, record.errorCode)
      save(record); publish(record)
    })
    recordJobs.set(record.sessionId, job)
    void job.finally(() => recordJobs.delete(record.sessionId))
  }
  async function list(project, refresh = true) {
    const root = projectPath(project)
    const retained = inventory.snapshot?.()
    const observed = refresh || !retained?.sessions ? await inventory.scan() : retained
    observedNames = new Map(observed.sessions.filter(session => typeof session.name === 'string')
      .map(session => [session.agent + ':' + session.nativeSessionId, session.name]))
    const owned = [...records.keys()].map(snapshot)
    const identities = new Set(owned.filter(s => s.nativeSessionId).map(s => s.agent + ':' + s.nativeSessionId))
    const combined = [...owned, ...observed.sessions.filter(s => !identities.has(s.agent + ':' + s.nativeSessionId))]
      .filter(s => !root || containsProject(root, s.cwd))
      .sort((a, b) => Number(b.isAlive) - Number(a.isAlive) || (b.updatedAt || 0) - (a.updatedAt || 0))
    const sessions = combined.slice(0, 64)
    return { sessions, ...(root !== project ? { resolvedProject: root } : {}),
      scannedAt: now(), providers: observed.providers, observation: observed.observation,
      omittedSessions: (observed.omittedSessions || 0) + combined.length - sessions.length }
  }
  async function existing(id) {
    if (records.has(id)) return snapshot(id)
    return (await inventory.scan()).sessions.find(s => s.sessionId === id) || null
  }
  async function history(id) {
    if (!records.has(id)) {
      try { inventory.source(id) } catch { await inventory.scan() }
      return inventory.history(id)
    }
    const rows = readJournal(store, records.get(id)), events = new Map()
    for (const row of rows) if (row.event.type === 'message') events.set(row.event.event.eventId, row.event.event)
    for (const draft of drafts.get(id)?.values() || []) events.set(draft.eventId, draft)
    const retained = []; let bytes = 0
    for (const event of [...events.values()].reverse()) {
      const size = Buffer.byteLength(JSON.stringify(event))
      if (retained.length >= 300 || bytes + size > 900 * 1024) break
      bytes += size; retained.unshift(event)
    }
    const record = records.get(id)
    const completeJournal = rows[0]?.position === 1 && events.size === retained.length
    let replies = retained
    if (record.agent === 'pi' && record.nativeSessionFile) {
      try {
        const file = record.nativeSessionFile
        let root = piSessionRoot
        if (!file.startsWith(piSessionRoot + path.sep)) {
          const source = inventory.source(sessionIdentity('pi', record.nativeSessionId))
          if (source.file !== file || source.cwd !== record.cwd) throw Error('Native Pi source changed')
          root = path.dirname(source.file)
        }
        replies = linkPersistedPiReplies(root, record, retained, completeJournal)
      } catch { /* The journal remains readable if the original path is unavailable. */ }
    }
    return { events: replies, position: rows.at(-1)?.position || 0, sessionId: id, truncated: events.size > retained.length || rows.length >= 300 }
  }
  const validText = text => typeof text === 'string' && text.trim() && Buffer.byteLength(text) <= 16384
  async function deliver(record, runtime, text, messageId, behavior) {
    record.controlEpoch++
    const previousGoal = record.latestGoal
    record.latestGoal = text.slice(0, 8192)
    const idle = ['idle', 'error'].includes(runtime.snapshot().state)
    const activeTurn = !idle && record.currentTurnId
    if (!record.currentTurnId || idle) record.currentTurnId = messageId
    if (idle) {
      drafts.delete(record.sessionId)
      delete record.errorCode
    }
    const event = { kind: 'user', text, eventId: messageId, delivery: 'pending' }
    append(record, { type: 'message', event })
    try {
      const receipt = await runtime.prompt(text, { messageId, behavior })
      const queued = receipt.delivery === 'queued' && activeTurn && receipt.queuedFor === activeTurn
      append(record, { type: 'message', event: { ...event, delivery: receipt.delivery, ...(queued ? { queuedFor: activeTurn } : {}) } })
      return { ...receipt, session: snapshot(record.sessionId) }
    } catch (error) {
      const refused = ['native_request_refused', 'native_turn_busy', 'native_queued_delivery_unavailable'].includes(error.code)
      // A refusal is a delivery receipt. It cannot own a turn or replace the
      // current goal. Unconfirmed deliveries still need their correlation ID.
      if (refused) {
        record.latestGoal = previousGoal
        if (record.currentTurnId === messageId) {
          record.currentTurnId = null
          record.errorCode = error.code
        }
      }
      append(record, { type: 'message', event: { ...event, delivery: refused ? 'refused' : 'unconfirmed' } })
      throw error
    }
  }
  async function perform(request) {
    if (request.command === 'start') {
      if (atCapacity()) throw failure('gateway_session_capacity')
      if (!Object.hasOwn(providers, request.agent)) throw failure('native_provider_unavailable')
      if (request.sessionId !== undefined && (!UUID.test(request.sessionId) || records.has(request.sessionId))) throw failure('session_identity_reused')
      if (typeof request.project !== 'string' || !path.isAbsolute(request.project) || !fs.statSync(request.project).isDirectory()) throw failure('native_project_unavailable')
      const cwd = fs.realpathSync(request.project)
      if (!authorizeProject(cwd)) throw failure('native_project_not_allowed')
      if (request.text !== undefined && !validText(request.text)) throw failure('invalid_native_prompt')
      const record = { sessionId: request.sessionId || randomUUID(), agent: request.agent, nativeSessionId: '', cwd,
        state: 'starting', lifecycle: 'starting', controlEpoch: 1, position: 0, createdAt: now(), updatedAt: now() }
      save(record); records.set(record.sessionId, record); open(record, request)
      return { accepted: true, delivery: 'starting', session: snapshot(record.sessionId) }
    }
    const id = request.sessionId, current = await existing(id)
    if (!current) throw failure('unknown_session_identity')
    if (!authorizeProject(current.cwd) || request.project !== undefined && projectPath(request.project) !== current.cwd) throw failure('native_project_not_allowed')
    if (request.expectedRevision !== current.revision) throw failure('session_revision_changed')
    if (request.command === 'resume') {
      if (atCapacity()) throw failure('gateway_session_capacity')
      if (current.isAlive || runtimes.has(id) || recordJobs.has(id)) throw failure('external_session_busy')
      const source = records.has(id) ? null : inventory.source(id)
      const previousHistory = source ? await inventory.history(id) : null
      if (atCapacity()) throw failure('gateway_session_capacity')
      const record = records.get(id) || { sessionId: id, agent: current.agent, nativeSessionId: current.nativeSessionId, cwd: current.cwd, latestGoal: current.latestGoal || '', activity: current.activity || '', controlEpoch: 0, position: 0, createdAt: now() }
      if (typeof current.name === 'string') record.name = current.name
      if (record.explicitEnded) throw failure('native_session_explicitly_ended')
      if (!Object.hasOwn(providers, record.agent)) throw failure('native_provider_unavailable')
      if (request.text !== undefined && !validText(request.text)) throw failure('invalid_native_prompt')
      // A new connection cannot continue the interrupted execution's mutation.
      // Its original admission journal remains unchanged and is never replayed.
      record.currentTurnId = null
      record.state = 'starting'; record.lifecycle = 'starting'; record.controlEpoch++
      const seed = (previousHistory?.events || []).map(event => ({ position: ++record.position, event: { type: 'message', event } }))
      store.appendBatch(id, seed)
      records.set(id, record); save(record); open(record, request, source)
      return { accepted: true, delivery: 'starting', session: snapshot(id) }
    }
    const record = records.get(id), runtime = runtimes.get(id)
    if (request.command === 'end' && record) {
      if (record.explicitEnded) return { accepted: true, session: snapshot(id) }
      if (runtime) await runtime.close()
      else controllers.get(id)?.abort()
      controllers.delete(id); runtimes.delete(id)
      record.explicitEnded = true; record.lifecycle = 'ended'; record.state = 'ended'; record.controlEpoch++; save(record)
      return { accepted: true, session: snapshot(id) }
    }
    if (!record || !runtime) throw failure('session_is_read_only')
    if (request.command === 'prompt') {
      if (!validText(request.text)) throw failure('invalid_native_prompt')
      if (request.streamingBehavior !== undefined && !['steer', 'followUp'].includes(request.streamingBehavior)) throw failure('invalid_native_behavior')
      return deliver(record, runtime, request.text, request.mutationId, request.streamingBehavior)
    }
    if (request.command === 'cancel') {
      if (request.nativeTurnId !== current.nativeTurnId) throw failure('native_turn_identity_changed')
      const result = await runtime.cancel(request.nativeTurnId)
      record.controlEpoch++; save(record)
      return { ...result, session: snapshot(id) }
    }
    if (request.command === 'respond') {
      const result = await runtime.respond(request.nativeRequestId, request.response)
      record.controlEpoch++; save(record)
      return { ...result, session: snapshot(id) }
    }
    throw failure('unknown_gateway_command')
  }
  async function mutate(request) {
    if (!UUID.test(request.mutationId || '')) throw failure('invalid_mutation_identity')
    const { requestId, ...content } = request
    const digest = hash(orderedFields(content)), previous = store.read('mutations', request.mutationId)
    if (previous) {
      // Existing receipts used the original wire order.
      if (previous.digest !== digest && previous.digest !== hash(content)) throw failure('mutation_identity_reused')
      if (previous.state === 'finished') { if (previous.result.errorCode) throw failure(previous.result.errorCode); return previous.result }
      return { accepted: false, delivery: 'unconfirmed', mutationId: request.mutationId }
    }
    store.write('mutations', request.mutationId, { digest, state: 'started', at: now() })
    try {
      const result = await perform(request)
      if (request.project && result.session && request.project !== result.session.cwd) result.resolvedProject = result.session.cwd
      store.write('mutations', request.mutationId, { digest, state: 'finished', result, at: now() })
      return result
    } catch (error) {
      const unknown = ['native_receipt_unknown', 'native_process_exited', 'native_connection_closed', 'native_stream_failed', 'native_delivery_unknown'].includes(error.code)
      store.write('mutations', request.mutationId, { digest, state: unknown ? 'unknown' : 'finished',
        result: { accepted: false, ...(unknown ? { delivery: 'unconfirmed' } : {}), errorCode: error.code || 'gateway_request_failed' }, at: now() })
      throw error
    }
  }
  return {
    snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    async handle(request) {
      const requestId = request?.requestId
      try {
        if (closed) throw failure('gateway_closed')
        if (!request || request.version !== 1 || !UUID.test(requestId || '') || ![...READS, ...MUTATIONS].includes(request.command)) throw failure('invalid_gateway_request')
        if (request.command !== 'start' && !['list', 'health'].includes(request.command) && !UUID.test(request.sessionId || '')) throw failure('invalid_session_identity')
        if (READS.has(request.command)) {
          let result
          if (request.command === 'health') result = { gateway: 'agent-sessions', protocol: 1, providers: Object.keys(providers), processId: process.pid,
            ...( /^[a-f0-9]{64}$/.test(path.basename(path.resolve(__dirname, '..'))) ? { releaseDigest: path.basename(path.resolve(__dirname, '..')) } : {}) }
          else if (request.command === 'list') result = await list(request.project, request.refresh !== false)
          else if (request.command === 'status' || request.command === 'history') {
            const status = request.command === 'status'
            const scoped = request.project !== undefined
            const session = status || scoped ? await existing(request.sessionId) : undefined
            if (scoped && (!session || projectPath(request.project) !== session.cwd)) throw failure('native_project_not_allowed')
            if (status && !session) throw failure('unknown_session_identity')
            result = status ? { session } : await history(request.sessionId)
            if (scoped && request.project !== session.cwd) result.resolvedProject = session.cwd
          } else {
            const limit = request.limit ?? 100
            if (!Number.isSafeInteger(request.after) || request.after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 300 || !records.has(request.sessionId)) throw failure('invalid_event_position')
            const rows = readJournal(store, records.get(request.sessionId)), remaining = rows.filter(row => row.position > request.after)
            const gap = request.after > 0 && rows.length > 0 && rows[0].position > request.after + 1
            const selected = gap ? [] : remaining.slice(0, limit)
            result = { records: selected, position: selected.at(-1)?.position || request.after, hasMore: !gap && remaining.length > selected.length, requiresSnapshot: gap }
          }
          return { version: 1, requestId, ok: true, ...result }
        }
        const key = request.sessionId || request.mutationId
        const previous = locks.get(key) || Promise.resolve()
        const operation = previous.then(() => mutate(request))
        const boundary = operation.catch(() => {})
        locks.set(key, boundary)
        try { return { version: 1, requestId, ok: true, ...await operation } }
        finally { if (locks.get(key) === boundary) locks.delete(key) }
      } catch (error) { return { version: 1, requestId, ok: false, errorCode: error.code || 'gateway_request_failed', accepted: false,
        ...(['native_receipt_unknown', 'native_process_exited', 'native_connection_closed', 'native_stream_failed', 'native_delivery_unknown'].includes(error.code) ? { delivery: 'unconfirmed' } : {}) } }
    },
    async close() {
      if (closed) return
      closed = true
      for (const controller of controllers.values()) controller.abort()
      await Promise.allSettled([...locks.values(), ...recordJobs.values()])
      for (const [id, runtime] of runtimes) {
        await runtime.close()
        const record = records.get(id)
        if (record.lifecycle !== 'ended') { record.lifecycle = 'interrupted'; record.state = 'interrupted'; record.controlEpoch++; save(record) }
      }
      runtimes.clear(); listeners.clear()
    },
  }
}

module.exports = { createSessionGateway }
