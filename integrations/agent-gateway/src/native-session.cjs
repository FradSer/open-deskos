'use strict'

const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { randomUUID, createHash } = require('node:crypto')
const { createJsonlPeer, NativeProtocolError } = require('./jsonl-peer.cjs')
const { protectNativeCommand, ensureStateDirectory } = require('./config-protection.cjs')
const { normalizeEvents, bounded, trackPiMessage } = require('./readers.cjs')
const { codexAssistantText } = require('./alma-transcript.cjs')

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function nativeEnvironment(environment = process.env) {
  const identities = new Set(['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'PI_SESSION_ID', 'PI_PARENT_SESSION_ID', 'CLAUDECODE', 'CLAUDE_CODE_PARENT_SESSION_ID', 'CLAUDE_CODE_SESSION_ID', 'T3CODE_THREAD_ID'])
  return Object.fromEntries(Object.entries(environment).filter(([name, value]) => value !== undefined && !/^(ODK_|AGENT_GATEWAY_)/.test(name) && !identities.has(name)))
}

function resolveNativeExecutable(agent, { command, env = process.env, home = os.homedir() } = {}) {
  const names = command ? [command] : [path.join(home, '.local', 'bin', agent), ...String(env.PATH || '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, agent))]
  for (const name of names) {
    if (!path.isAbsolute(name)) continue
    try { fs.accessSync(name, fs.constants.X_OK); if (fs.statSync(name).isFile()) return name } catch {}
  }
  throw new NativeProtocolError('native_executable_unavailable')
}

function asyncQueue() {
  const items = [], waiting = []
  let closed = false
  return {
    push(value) { if (closed) throw new NativeProtocolError('native_connection_closed'); const next = waiting.shift(); if (next) next({ value, done: false }); else items.push(value) },
    close() { closed = true; items.length = 0; for (const next of waiting.splice(0)) next({ done: true }) },
    [Symbol.asyncIterator]() { return this },
    next() { if (items.length) return Promise.resolve({ value: items.shift(), done: false }); if (closed) return Promise.resolve({ done: true }); return new Promise(resolve => waiting.push(resolve)) },
  }
}

async function boundedWait(promise, milliseconds) {
  let timer
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new NativeProtocolError('native_initialization_timeout')), milliseconds) })]) }
  finally { clearTimeout(timer) }
}

async function openNativeSession(agent, options = {}) {
  if (options.protocol === 'acp') return require('./acp-session.cjs').openAcpSession(agent, options)
  if (!['pi', 'codex', 'claude'].includes(agent)) throw new NativeProtocolError('native_provider_unavailable')
  const cwd = options.cwd
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw new NativeProtocolError('native_project_unavailable')
  const command = resolveNativeExecutable(agent, options)
  let env = nativeEnvironment(options.env), apiModel
  if (agent === 'claude' && options.api) {
    const selected = await require('./claude-api.cjs').claudeApiOptions(options.api, { env, readCredential: options.readApiCredential, readEnvironment: options.readApiEnvironment, signal: options.signal })
    env = selected.env; apiModel = selected.model
  }
  if (agent === 'codex' && !options.args) {
    if (!options.stateDirectory) throw new NativeProtocolError('native_state_directory_required')
    env.CODEX_SQLITE_HOME = ensureStateDirectory(path.join(options.stateDirectory, 'native', 'codex-state'), { env })
  }
  const readOnlyPaths = [...(options.readOnlyPaths || []), ...(agent === 'claude' ? [options.api?.credential?.file, options.api?.environment?.module, options.api?.environment?.file].filter(Boolean) : [])]
  const protect = (command, args, context) => (options.protectCommand || protectNativeCommand)(command, args, { ...context, stateDirectory: options.stateDirectory,readOnlyPaths })
  const spawnProcess = options.spawnProcess || spawn
  const runtimeId = randomUUID(), pendingRequests = new Map(), requestDescriptions = new Map()
  let peer, sdkQuery, sdkDrain, sdkInput, sdkChild, sessionFile = options.sessionFile, nativeSessionId = options.nativeSessionId || '', nativeTurnId = null
  let state = 'starting', closed = false, cancelling = false, sequence = 0, lastMessage = null, piMessageId = null
  const partial = new Map(), piCalls = new Set()
  let piAnswer, piReason, codexStarting
  const notify = event => {
    if (event.type === 'request') requestDescriptions.set(event.requestId, event)
    if (['turn-ended', 'closed'].includes(event.type)) requestDescriptions.clear()
    options.onEvent?.(event)
  }
  const emitMessage = event => { lastMessage = event; notify({ type: 'message', event }) }
  // Pi may start another run after agent_end. Keep one bounded candidate
  // until settlement, so an intermediate stop never reaches the journal as final.
  const flushPiAnswer = (finished = false) => {
    if (piAnswer) {
      const { stopReason, ...message } = piAnswer
      emitMessage(finished ? piAnswer : message)
    }
    piAnswer = piReason = undefined
  }
  const beginTurn = messageId => {
    nativeTurnId = messageId; state = 'running'; lastMessage = null; cancelling = false; partial.clear()
    piMessageId = null; piCalls.clear(); piAnswer = piReason = undefined
  }
  const finishTurn = outcome => {
    if (!nativeTurnId) return
    const turnId = nativeTurnId
    if (agent === 'pi') flushPiAnswer(outcome === 'finished')
    else if (outcome === 'finished' && lastMessage?.kind === 'assistant') emitMessage({ ...lastMessage, partial: false, stopReason: 'stop' })
    nativeTurnId = null; cancelling = false; state = outcome === 'failed' ? 'error' : 'idle'
    for (const request of pendingRequests.values()) if (request.kind === 'claude-tool') { request.signal.removeEventListener('abort', request.abort); request.resolve({ behavior: 'deny', message: 'Turn ended' }) }
    pendingRequests.clear()
    notify({ type: 'turn-ended', nativeTurnId: turnId, outcome })
  }
  const convertMessage = row => {
    for (const event of normalizeEvents(agent, { nativeSessionId }, [{ row, offset: ++sequence }])) {
      if (event.kind === 'user') continue // The gateway journal owns admission and user-message identity.
      if (agent === 'pi' && event.kind === 'assistant') {
        const answer = { ...event, eventId: piMessageId || digest([runtimeId, nativeTurnId, sequence]), partial: event.partial === true,
          ...(Number.isSafeInteger(row.message?.timestamp) ? { nativeMessageAt: row.message.timestamp } : {}) }
        if (event.stopReason === 'stop') piAnswer = answer
        else emitMessage(answer)
      } else emitMessage(agent === 'claude' ? { ...event, eventId: digest([runtimeId, nativeTurnId, row.uuid || sequence, event.kind, event.toolCallId || null]) } : event)
    }
  }
  const endProcess = () => {
    if (state === 'ended') return
    if (nativeTurnId) finishTurn('interrupted')
    state = 'ended'; notify({ type: 'closed' })
  }
  function nativeRecord(record) {
    if (agent === 'pi') {
      if (['agent_start', 'turn_start', 'message_update'].includes(record.type)
        || ['message_start', 'message_end'].includes(record.type) && ['user', 'assistant', 'toolResult', 'tool'].includes(record.message?.role)) flushPiAnswer()
      if (record.type === 'agent_start') state = 'running'
      if (record.type === 'message_start' && record.message?.role === 'assistant') piMessageId = digest([runtimeId, nativeTurnId, ++sequence])
      if (record.type === 'message_end' && record.message) {
        trackPiMessage(piCalls, record.message)
        convertMessage({ type: 'message', message: record.message })
        if (record.message.role === 'assistant') {
          piReason = record.message.stopReason
          if (piMessageId) partial.delete(piMessageId)
          piMessageId = null
        }
      }
      if (record.type === 'message_update' && record.assistantMessageEvent?.type === 'text_delta') {
        const id = piMessageId ||= digest([runtimeId, nativeTurnId, ++sequence])
        const text = bounded((partial.get(id) || '') + record.assistantMessageEvent.delta, 16384)
        partial.set(id, text); emitMessage({ kind: 'assistant', eventId: id, text, partial: true })
      }
      if (record.type === 'agent_end' && Array.isArray(record.messages)) {
        const pending = new Set()
        let complete = false
        for (const message of record.messages) complete = trackPiMessage(pending, message)
        if (!complete) {
          const reason = record.messages.at(-1)?.stopReason ?? piReason
          flushPiAnswer()
          piReason = reason
        }
      }
      // Pi 1.12 sends willRetry even when false. Older peers end at agent_end.
      if (record.type === 'agent_settled' || record.type === 'agent_end' && typeof record.willRetry !== 'boolean') {
        const aborted = record.aborted === true || piReason === 'aborted' || record.type === 'agent_end' && cancelling
        finishTurn(aborted ? 'cancelled' : piAnswer && !piCalls.size ? 'finished' : 'failed')
      }
      if (record.type === 'extension_ui_request' && typeof record.id === 'string' && ['confirm', 'select', 'input', 'editor'].includes(record.method)) {
        pendingRequests.set(record.id, { kind: 'pi-ui', record })
        state = 'waiting'; notify({ type: 'request', requestId: record.id, kind: record.method, label: bounded(record.title || record.message || 'Agent input', 512), options: Array.isArray(record.options) ? record.options.slice(0, 32).map(value => bounded(value, 256)) : [] })
      }
      return
    }
    const params = record.params || {}
    if (!nativeTurnId || (params.threadId && params.threadId !== nativeSessionId) || (params.turnId && params.turnId !== nativeTurnId)) {
      if (record.id !== undefined && record.method) peer.send({ id: record.id, error: { code: -32600, message: 'Inactive native turn' } })
      return
    }
    if (record.method === 'turn/started' && params.turn?.id) {
      if (nativeTurnId !== codexStarting && params.turn.id !== nativeTurnId) return
      nativeTurnId = params.turn.id; state = 'running'
      notify({ type: 'turn-started', nativeTurnId })
    }
    if (record.method === 'item/agentMessage/delta') {
      const id = digest([nativeSessionId, params.itemId])
      const raw = bounded((partial.get(id) || '') + (params.delta || ''), 16384)
      partial.set(id, raw)
      const text = codexAssistantText(raw, true)
      if (text) emitMessage({ kind: 'assistant', eventId: id, text, partial: true })
    }
    if (record.method === 'item/completed') {
      const item = params.item || {}, id = digest([nativeSessionId, item.id])
      if (item.type === 'agentMessage' && typeof item.text === 'string') {
        partial.delete(id)
        const text = codexAssistantText(item.text)
        if (text) emitMessage({ kind: 'assistant', eventId: id, text: bounded(text, 16384), partial: false })
      }
      if (item.type === 'commandExecution') {
        emitMessage({ kind: 'tool', eventId: id + '-call', text: bounded(item.command || '', 4096), toolName: 'Command', toolCallId: String(item.id) })
        if (typeof item.aggregatedOutput === 'string') emitMessage({ kind: 'result', eventId: id, text: bounded(item.aggregatedOutput, 65536), toolCallId: String(item.id), ...(item.exitCode ? { isError: true } : {}) })
      }
    }
    if (record.method === 'turn/completed' && params.turn?.id === nativeTurnId) finishTurn(params.turn.status === 'interrupted' || cancelling ? 'cancelled' : params.turn.status === 'failed' ? 'failed' : 'finished')
    if (record.id !== undefined && record.method && /requestApproval$|requestUserInput$/.test(record.method)) {
      const requestId = String(record.id)
      pendingRequests.set(requestId, { kind: 'codex-ui', nativeId: record.id, record })
      state = 'waiting'; notify({ type: 'request', requestId, kind: record.method.endsWith('requestUserInput') ? 'input' : 'approval', label: bounded(params.command || params.reason || 'Agent approval', 512), questions: Array.isArray(params.questions) ? params.questions : [],
        ...(record.method === 'item/permissions/requestApproval' ? { permissions: params.permissions } : {}) })
    } else if (record.id !== undefined && record.method) {
      peer.send({ id: record.id, error: { code: -32601, message: 'Native request unavailable through this gateway' } })
      notify({ type: 'error', code: 'native_request_unsupported' })
    }
  }
  async function initializeClaude() {
    const sdk = options.claudeSdk || await import('@anthropic-ai/claude-agent-sdk')
    options.signal?.throwIfAborted()
    sdkInput = asyncQueue()
    const selectedId = nativeSessionId || randomUUID()
    nativeSessionId = selectedId
    sdkQuery = sdk.query({ prompt: sdkInput, options: {
      cwd, env, pathToClaudeCodeExecutable: command, settingSources: ['user', 'project', 'local'],
      ...(apiModel ? { model: apiModel } : {}),
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      ...(options.ephemeral ? { persistSession: false } : {}),
      ...(options.nativeSessionId ? { resume: options.nativeSessionId } : { sessionId: selectedId }),
      spawnClaudeCodeProcess(spawnOptions) {
        options.signal?.throwIfAborted()
        const selected = protect(spawnOptions.command, spawnOptions.args, { cwd: spawnOptions.cwd || cwd, env: spawnOptions.env })
        sdkChild = spawnProcess(selected.command, selected.args, { ...spawnOptions, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
        return sdkChild
      },
      canUseTool(toolName, input, context) {
        return new Promise(resolve => {
          if (context.signal.aborted) { resolve({ behavior: 'deny', message: 'Request cancelled' }); return }
          const requestId = context.toolUseID || randomUUID()
          const abort = () => {
            pendingRequests.delete(requestId)
            requestDescriptions.delete(requestId)
            if (!pendingRequests.size && state === 'waiting') state = 'running'
            resolve({ behavior: 'deny', message: 'Request cancelled' })
          }
          pendingRequests.set(requestId, { kind: 'claude-tool', input, resolve, signal: context.signal, abort })
          context.signal.addEventListener('abort', abort, { once: true })
          state = 'waiting'; notify({ type: 'request', requestId, kind: toolName === 'AskUserQuestion' ? 'input' : 'approval', label: bounded(toolName, 200), input })
        })
      },
    } })
    sdkDrain = (async () => {
      try {
        for await (const message of sdkQuery) {
          if (message.session_id && message.session_id !== nativeSessionId) throw new NativeProtocolError('native_session_identity_changed')
          if (message.type === 'assistant' || message.type === 'user') {
            if (message.type === 'assistant') state = 'running'
            convertMessage(message)
          }
          if (message.type === 'result') {
            if (!lastMessage && typeof message.result === 'string' && message.result) emitMessage({ kind: 'assistant', text: bounded(message.result, 16384), eventId: digest([runtimeId, message.uuid || ++sequence]) })
            finishTurn(cancelling ? 'cancelled' : message.is_error || message.subtype !== 'success' ? 'failed' : 'finished')
          }
        }
        if (!closed) endProcess()
      } catch { if (!closed) { finishTurn('failed'); endProcess(); notify({ type: 'error', code: 'native_stream_failed' }) } }
    })()
    await boundedWait(sdkQuery.initializationResult(), options.timeoutMs || 60000)
  }
  const runtime = {
    snapshot() { return { agent, nativeSessionId, nativeTurnId, state, ...(sessionFile ? { sessionFile } : {}), requests: [...requestDescriptions.values()] } },
    async prompt(text, { behavior, messageId = randomUUID() } = {}) {
      if (closed || !['idle', 'error', 'running', 'waiting'].includes(state)) throw new NativeProtocolError('native_session_unavailable')
      if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 16384) throw new NativeProtocolError('invalid_native_prompt')
      const busy = state === 'running' || state === 'waiting'
      if (busy && !['steer', 'followUp'].includes(behavior)) throw new NativeProtocolError('native_turn_busy')
      if (busy && agent !== 'pi') throw new NativeProtocolError('native_queued_delivery_unavailable')
      const previous = { state, nativeTurnId, lastMessage }
      if (!busy) beginTurn(messageId)
      try {
      if (agent === 'pi') {
        let queuedFor
        const result = await peer.request({ type: 'prompt', message: text, ...(behavior ? { streamingBehavior: behavior } : {}) }, {
          onResponse({ data }) {
            // Capture this before a settlement in the same chunk clears the ID.
            if (busy && data?.disposition === 'queued' && nativeTurnId === previous.nativeTurnId) queuedFor = nativeTurnId
            // Pi can settle the earlier turn during prompt preflight. Bind
            // the new run before parsing any following message or settlement.
            if (busy && data?.disposition === 'started' && !nativeTurnId && !closed) {
              beginTurn(messageId)
              notify({ type: 'turn-started', nativeTurnId })
            }
          },
        })
        const disposition = result.data?.disposition
        if (!busy && disposition === 'handled' && nativeTurnId === messageId) finishTurn('interrupted')
        const queued = disposition === 'queued' || (!disposition && busy)
        return { accepted: true, delivery: queued ? 'queued' : 'accepted', nativeSessionId,
          ...(queuedFor ? { queuedFor } : {}),
          nativeTurnId: disposition === 'started' ? messageId : nativeTurnId }
      }
      if (agent === 'codex') {
        codexStarting = messageId
        const result = await peer.request({ method: 'turn/start', params: { threadId: nativeSessionId, input: [{ type: 'text', text }] } }, {
          // Bind the native ID before the next event in this same chunk.
          onResponse({ result }) {
            if (nativeTurnId === messageId) nativeTurnId = result.turn.id
            codexStarting = undefined
          },
        })
        return { accepted: true, delivery: result.result.turn.startedAt === null ? 'queued' : 'accepted', nativeSessionId, nativeTurnId: result.result.turn.id }
      }
      sdkInput.push({ type: 'user', uuid: messageId, session_id: nativeSessionId, parent_tool_use_id: null, message: { role: 'user', content: text } })
      return { accepted: true, delivery: 'queued', nativeSessionId, nativeTurnId }
      } catch (error) {
        if (state !== 'ended') {
          if (error.code === 'native_request_refused') {
            if (!busy && nativeTurnId === messageId) { state = previous.state; nativeTurnId = previous.nativeTurnId; lastMessage = previous.lastMessage }
          }
          else if (nativeTurnId) state = 'uncertain'
        }
        notify({ type: 'error', code: error.code || 'native_delivery_unknown' })
        throw error
      }
    },
    async cancel(expectedTurnId) {
      if (!nativeTurnId || expectedTurnId !== nativeTurnId) throw new NativeProtocolError('native_turn_identity_changed')
      cancelling = true
      if (agent === 'pi') await peer.request({ type: 'abort' })
      else if (agent === 'codex') await peer.request({ method: 'turn/interrupt', params: { threadId: nativeSessionId, turnId: nativeTurnId } })
      else await sdkQuery.interrupt()
      return { accepted: true, nativeSessionId, nativeTurnId: expectedTurnId }
    },
    async respond(requestId, response) {
      const request = pendingRequests.get(requestId)
      if (!request || !response || typeof response !== 'object') throw new NativeProtocolError('native_request_identity_changed')
      if (request.kind === 'claude-tool') {
        if (typeof response.allow !== 'boolean') throw new NativeProtocolError('invalid_native_response')
        pendingRequests.delete(requestId); request.signal.removeEventListener('abort', request.abort)
        request.resolve(response.allow ? { behavior: 'allow', updatedInput: request.input } : { behavior: 'deny', message: 'Owner declined' })
      } else if (request.kind === 'codex-ui') {
        if (request.record.method.endsWith('requestUserInput')) {
          if (!response.answers || typeof response.answers !== 'object') throw new NativeProtocolError('invalid_native_response')
          peer.send({ id: request.nativeId, result: { answers: response.answers } })
        } else {
          if (typeof response.allow !== 'boolean') throw new NativeProtocolError('invalid_native_response')
          peer.send({ id: request.nativeId, result: request.record.method === 'item/permissions/requestApproval'
            ? { permissions: response.allow ? request.record.params.permissions : {}, scope: 'turn' }
            : { decision: response.allow ? 'accept' : 'decline' } })
        }
        pendingRequests.delete(requestId)
      } else {
        const method = request.record.method
        if (method === 'confirm' && typeof response.confirmed !== 'boolean' || ['input', 'select', 'editor'].includes(method) && typeof response.value !== 'string') throw new NativeProtocolError('invalid_native_response')
        peer.send({ type: 'extension_ui_response', id: requestId, ...(method === 'confirm' ? { confirmed: response.confirmed } : { value: response.value }) })
        pendingRequests.delete(requestId)
      }
      requestDescriptions.delete(requestId)
      state = pendingRequests.size ? 'waiting' : 'running'
      return { accepted: true }
    },
    async close() {
      if (closed) return
      closed = true
      for (const request of pendingRequests.values()) if (request.kind === 'claude-tool') { request.signal.removeEventListener('abort', request.abort); request.resolve({ behavior: 'deny', message: 'Session closed' }) }
      pendingRequests.clear()
      if (peer) await peer.close()
      if (sdkInput) sdkInput.close()
      sdkQuery?.close()
      if (sdkChild && sdkChild.exitCode === null && sdkChild.signalCode === null) {
        try { if (process.platform !== 'win32') process.kill(-sdkChild.pid, 'SIGTERM'); else sdkChild.kill('SIGTERM') } catch {}
      }
      let stop
      if (sdkChild) stop = setTimeout(() => { try { if (sdkChild.exitCode === null && sdkChild.signalCode === null) { if (process.platform !== 'win32') process.kill(-sdkChild.pid, 'SIGKILL'); else sdkChild.kill('SIGKILL') } } catch {} }, 2500)
      try { await boundedWait(sdkDrain || Promise.resolve(), 5000) } finally { clearTimeout(stop) }
      options.signal?.removeEventListener('abort', abort)
      endProcess()
    },
  }
  const abort = () => { void runtime.close().catch(() => {}) }
  options.signal?.addEventListener('abort', abort, { once: true })
  try {
    options.signal?.throwIfAborted()
    if (agent === 'claude') await initializeClaude()
    else {
      const args = options.args || (agent === 'pi' ? ['--offline', '--mode', 'rpc', ...(options.sessionFile ? ['--session', options.sessionFile] : options.sessionDirectory ? ['--session-dir', options.sessionDirectory] : [])]
        : ['app-server', '--listen', 'stdio://'])
      peer = createJsonlPeer(command, args, { cwd, env, spawnProcess, protectCommand: protect, timeoutMs: options.timeoutMs || 120000, onRecord: nativeRecord, onExit: endProcess })
      if (agent === 'pi') {
        const result = await peer.request({ type: 'get_state' })
        nativeSessionId = result.data?.sessionId
        sessionFile = result.data?.sessionFile || sessionFile
      } else {
        await peer.request({ method: 'initialize', params: { clientInfo: { name: 'odk-agent-gateway', version: '0.1.0' }, capabilities: {} } })
        peer.send({ method: 'initialized' })
        const result = await peer.request({ method: options.nativeSessionId ? 'thread/resume' : 'thread/start', params: { ...(options.nativeSessionId ? { threadId: options.nativeSessionId } : options.ephemeral ? { ephemeral: true } : {}), cwd } })
        nativeSessionId = result.result?.thread?.id
      }
    }
    if (typeof nativeSessionId !== 'string' || !nativeSessionId || options.nativeSessionId && nativeSessionId !== options.nativeSessionId) throw new NativeProtocolError('native_session_identity_changed')
    state = pendingRequests.size ? 'waiting' : 'idle'; notify({ type: 'ready', nativeSessionId })
    return runtime
  } catch (error) { await runtime.close(); throw error }
}

module.exports = { openNativeSession, resolveNativeExecutable, nativeEnvironment }
