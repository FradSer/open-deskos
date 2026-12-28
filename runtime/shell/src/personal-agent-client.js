const net = require('node:net')
const { canStopTurn, parseNotifications, parseReplyPresentation, parseVoiceFailure } = require('./personal-agent-frame')
const { parseReplyActions } = require('./openui-frame')
const { parseConversation } = require('./conversation-frame')
const { parseReplyTo } = require('./personal-agent-reply-reference')
const { randomUUID } = require('node:crypto')
const { sanitizeRuntimePlugins } = require('./plugin-runtime-report')
const { parseHomeBriefing } = require('./home-briefing-frame')
const { parseRemoteConversation } = require('./remote-conversation-frame')
const { parseJevStatus } = require('./jev-status-frame')
const { parseJudgmentStatus } = require('./judgment-status-frame')
const { parseAgentTasks, parseBotResult } = require('./agent-task-frame')
const { normalizeHydraSnapshot } = require('./hydra-projection')
const { readOrCreateToken, requiresToken, writeHandshake } = require('./local-channel')
const { resolveShellHost } = require('./platform')

const STATES = new Set(['idle', 'recording', 'transcribing', 'thinking', 'error', 'unavailable'])
const MAX_STATUS_BYTES = 131072
const MAX_MESSAGE_CHARACTERS = 16384
const MAX_TRANSCRIPT_CHARACTERS = 4096
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/

function parseProposalReply(record) {
  const reply = record.proposalReply
  if (record.ownerOnly !== true || typeof record.ownerTurnId !== 'string' || !UUID.test(record.ownerTurnId)
      || typeof reply?.id !== 'string' || !UUID.test(reply.id)) return undefined
  if (reply.expiresAt === undefined) return { id: reply.id }
  if (!Number.isSafeInteger(reply.expiresAt) || reply.expiresAt < 0 || reply.expiresAt > 8640000000000000 || typeof reply.validUntil !== 'string'
      || reply.validUntil.length > 80 || /[\x00-\x1f\x7f]/.test(reply.validUntil)) return undefined
  return { id: reply.id, expiresAt: reply.expiresAt, validUntil: reply.validUntil }
}

/**
 * The voice link is a runtime channel, so its endpoint comes from the host's own
 * naming: a socket in the runtime directory on a Unix host, and the `personal-agent`
 * named pipe on a Windows host. A Unix host with no runtime directory still
 * resolves nothing rather than guessing where a service would listen.
 */
function resolvePersonalAgentSocketPath(env = process.env, host = null) {
  const resolved = host || resolveShellHost({ env })
  return resolved.endpoint('personal-agent')
}

function createPersonalAgentClient({ socketPath, env = process.env, platform = process.platform, host = null, token = '', reconnectDelayMs = 1000, diagnosisTimeoutMs = 500 } = {}) {
  const resolvedHost = host || resolveShellHost({ env, platform })
  // A named pipe carries no owner, so the channel token is what authenticates the
  // peer there. A Unix socket is already gated by ownership, and a client written
  // before the token existed keeps reaching the protocol with every byte it sent.
  const needsToken = Boolean(socketPath) && requiresToken({ endpoint: socketPath, platform })
  let tokenPromise = null
  let socket = null
  let connected = false
  let stoppedTurn
  let proposalConsumerReady
  let completionPending = false
  let completionEnabled = false
  let diagnosisReady = false
  let diagnosisSupported = false
  let running = false
  let timer = null
  let historyRevision = -1
  let hydra = null
  let status = { state: 'unavailable', message: 'Personal Agent service unavailable' }
  const listeners = new Set()
  const diagnoses = new Map()
  const receipts = new Map()
  const configRequests = new Map()
  const botRequests = new Map()
  function finishBot(id, result) {
    const pending = botRequests.get(id)
    if (!pending) return
    botRequests.delete(id)
    clearTimeout(pending.timer)
    pending.resolve(parseBotResult(pending.command, result))
  }
  function disconnectBots() {
    for (const id of botRequests.keys()) finishBot(id)
  }
  function finishConfig(id, value, error) {
    const pending=configRequests.get(id)
    if(!pending)return
    configRequests.delete(id);clearTimeout(pending.timer)
    error?pending.reject(Error(error)):pending.resolve(value)
  }
  function finishReceipt(id, accepted, delivery = accepted ? 'accepted' : 'unknown') {
    const request = receipts.get(id)
    if (!request) return
    receipts.delete(id)
    clearTimeout(request.timer)
    request.resolve({ accepted, delivery })
  }
  const unavailable = reason => ({ host: 'personal-agent', instance: 'resident', state: 'unavailable', reason, plugins: [] })
  function finishDiagnosis(id, runtime) {
    const pending = diagnoses.get(id)
    if (!pending) return
    diagnoses.delete(id)
    clearTimeout(pending.timer)
    pending.signal?.removeEventListener('abort', pending.abort)
    pending.resolve([runtime])
  }
  function cancelDiagnoses(reason) {
    for (const id of diagnoses.keys()) finishDiagnosis(id, unavailable(reason))
  }

  // The token is read when the endpoint needs one, not when the client is
  // created, because the Shell builds its client before anything is listening.
  async function channelToken() {
    if (token) return token
    if (!needsToken) return ''
    if (!tokenPromise) tokenPromise = readOrCreateToken({ stateDir: resolvedHost.stateDir })
    return tokenPromise
  }

  function receiveHistory(value) {
    const history = parseConversation(value)
    if (!history || history.revision <= historyRevision) return null
    historyRevision = history.revision
    return history
  }

  function receiveHydra(record) {
    const candidate = record?.briefing?.hydra ?? record?.hydra
    if (candidate === undefined) {
      if (record?.type === 'status' && record.state === 'unavailable') hydra = null
      return
    }
    hydra = normalizeHydraSnapshot(candidate)
  }

  function publish(next, refusal) {
    const { hydra: carried, ...rest } = next
    status = { ...rest, ...(hydra ? { hydra } : {}) }
    // A refusal belongs to one transition. Never replay it with snapshots
    // or subsequent briefing and conversation updates.
    const toggleRefusal = typeof refusal?.requestId === 'string' && UUID.test(refusal.requestId)
      && ['configuration', 'busy', 'unavailable'].includes(refusal.reason)
      ? { requestId: refusal.requestId, reason: refusal.reason } : undefined
    for (const listener of listeners) listener({ ...status, ...(toggleRefusal ? { toggleRefusal } : {}) })
  }

  function write(type, payload = {}) {
    if (!connected || !socket || socket.destroyed) return false
    socket.write(`${JSON.stringify({ v: 1, type, ...payload })}\n`)
    return true
  }

  function servicePush(readingIds) {
    if (!Array.isArray(readingIds) || readingIds.length === 0 || readingIds.length > 32
      || !readingIds.every(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id))) return false
    const completion = readingIds.length === 1 && readingIds[0] === 'odk.app.pi-sessions.completed'
    const sent = diagnosisReady && write('proactive_event', { readingIds })
    if (completion) { completionEnabled = true; completionPending = !sent }
    return sent
  }

  function requestText(text, replyTo, actionId) {
    const reference = replyTo === undefined ? undefined : parseReplyTo(replyTo)
    if (reference === null || (reference && status.replyInput !== true)) return Promise.resolve({accepted:false,delivery:'refused'})
    const context = actionId === undefined ? (reference ? { replyTo: reference } : {}) : { actionId }
    if ((actionId === undefined ? typeof text !== 'string' || !text.trim() || Buffer.byteLength(text, 'utf8') > 3000
        : typeof actionId !== 'string' || !/^[a-f0-9]{64}$/.test(actionId) || reference !== undefined)
      || status.textInput !== true || receipts.size || !['idle', 'error'].includes(status.state)) return Promise.resolve({accepted:false,delivery:'refused'})
    return requestReceipt('text', { text, ...context })
  }

  function requestReceipt(type, payload) {
    const requestId = randomUUID()
    const frame = { ...payload, requestId }
    if (receipts.size >= 32 || Buffer.byteLength(JSON.stringify({ v: 1, type, ...frame })) > 4095) {
      return Promise.resolve({ accepted: false, delivery: 'refused' })
    }
    return new Promise(resolve => {
      const timer = setTimeout(() => finishReceipt(requestId, false), 5000)
      receipts.set(requestId, { resolve, timer, expected: type === 'text' ? 'text_receipt' : 'proposal_receipt' })
      try { if (!write(type, frame)) finishReceipt(requestId, false, 'refused') }
      catch { finishReceipt(requestId, false) }
    })
  }

  function connect() {
    if (!running) return
    const active = net.createConnection(socketPath)
    socket = active
    let remainder = ''
    active.setEncoding('utf8')
    active.once('connect', () => {
      connected = true
      channelToken().then((value) => {
        // A connection that lost its socket while the token was being read must
        // not write into it, and an unreadable token is not a reason to present
        // an unauthenticated connection: the service drops those anyway.
        if (socket !== active || !connected || active.destroyed) return
        if (value) writeHandshake(active, value)
        diagnosisReady = true
        write('status', { runtimeDiagnosis: 1, ...(proposalConsumerReady ? { proposalConsumerReady } : {}) })
        if (completionPending) servicePush(['odk.app.pi-sessions.completed'])
      }, () => active.destroy())
    })
    historyRevision = -1
    active.on('data', (chunk) => {
      remainder += chunk
      const lines = remainder.split('\n')
      remainder = lines.pop()
      if (Buffer.byteLength(remainder) > MAX_STATUS_BYTES) return active.destroy()
      for (const line of lines) {
        if (Buffer.byteLength(line) > MAX_STATUS_BYTES) return active.destroy()
        let record
        try { record = JSON.parse(line) } catch { continue }
        if (record?.v === 1 && record.type === 'bot_result') { finishBot(record.requestId, record.result); continue }
        receiveHydra(record)
        if(record?.v===1 && record.type==='pi_config_result'){finishConfig(record.requestId,record.result,record.error);continue}
        if (record?.v === 1 && (record.type === 'text_receipt' || record.type === 'proposal_receipt')) {
          if (receipts.get(record.requestId)?.expected === record.type) {
            finishReceipt(record.requestId, record.accepted === true, record.accepted === true ? 'accepted' : record.accepted === false ? 'refused' : 'unknown')
          }
          continue
        }
        if (record?.v === 1 && record.type === 'runtime_diagnosis') {
          if (!diagnoses.has(record.requestId)) continue
          const runtime = record.runtime
          try {
            if (runtime?.host !== 'personal-agent' || runtime.instance !== 'resident') throw Error('invalid runtime')
            if (runtime.state === 'available') finishDiagnosis(record.requestId, { host: 'personal-agent', instance: 'resident', state: 'available', plugins: sanitizeRuntimePlugins(runtime, 'personal-agent') })
            else if (runtime.state === 'unavailable' && typeof runtime.reason === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(runtime.reason)) finishDiagnosis(record.requestId, unavailable(runtime.reason))
            else throw Error('invalid runtime')
          } catch { finishDiagnosis(record.requestId, unavailable('invalid-report')) }
          continue
        }
        if (record?.v === 1 && record.type === 'conversation') {
          const conversation = receiveHistory(record.conversation)
          if (conversation) publish({ ...status, conversation })
          continue
        }
        if (record?.v === 1 && record.type === 'remote_conversation') {
          publish({...status,remote:parseRemoteConversation(record.remote)})
          continue
        }
        if (record?.v === 1 && record.type === 'briefing') {
          publish({ ...status, briefing: parseHomeBriefing(record.briefing) })
          continue
        }
        if (record?.v !== 1 || record.type !== 'status' || !STATES.has(record.state)) continue
        if (record.state === 'unavailable' || !record.agents?.botRevision) disconnectBots()
        if (record.state === 'unavailable' && status.state !== 'unavailable') historyRevision = -1
        const conversation = record.state === 'unavailable' ? null : receiveHistory(record.conversation)
        diagnosisSupported = record.runtimeDiagnosis === 1
        const level = record.state === 'recording' && Number.isFinite(record.level)
          && record.level >= 0 && record.level <= 1 ? record.level : 0
        const transcript = ['thinking', 'idle', 'error'].includes(record.state) && typeof record.transcript === 'string'
          ? record.transcript.slice(0, MAX_TRANSCRIPT_CHARACTERS) : ''
        const proposalReply = parseProposalReply(record)
        const replyPresentation = parseReplyPresentation(record, { allowOwnerOnly: Boolean(proposalReply) })
        publish({
          state: record.state,
          ...(Array.isArray(record.notifications) ? { notifications: parseNotifications(record.notifications) } : {}),
          ...(record.replyActions === undefined ? {} : {replyActions: parseReplyActions(record,{allowOwnerOnly:Boolean(proposalReply)})}),
          ...(replyPresentation ? { replyPresentation } : {}),
          ...(proposalReply ? { proposalReply } : {}),
          ...(parseVoiceFailure(record) ? {voiceFailure:parseVoiceFailure(record)} : {}),
          textInput: record.textInput === true,
          cancelInput: record.cancelInput === true,
          ...(canStopTurn(record) && record.ownerTurnId !== stoppedTurn ? { stopInput: true } : {}),
          replyInput: record.replyInput === true,
          message: typeof record.message === 'string' ? record.message.slice(0, MAX_MESSAGE_CHARACTERS) : '',
          ...(record.ownerOnly === true ? { ownerOnly: true } : {}),
          transcript,
          ...(typeof record.ownerTurnId === 'string' && UUID.test(record.ownerTurnId) ? { ownerTurnId: record.ownerTurnId } : {}),
          ...(parseReplyTo(record.replyTo) && typeof record.threadId==='string' && /^[a-f0-9]{64}$/.test(record.threadId) ? {replyTo:parseReplyTo(record.replyTo),threadId:record.threadId} : {}),
          level,
          agents: parseAgentTasks(record.agents),
          jev: parseJevStatus(record.jev),
          judgment: parseJudgmentStatus(record.judgment),
          ...((conversation || status.conversation) ? { conversation: conversation || status.conversation } : {}),
          ...(record.remote ? {remote:parseRemoteConversation(record.remote)} : status.remote ? {remote:status.remote} : {}),
          ...(record.briefing ? { briefing: parseHomeBriefing(record.briefing) } : status.briefing ? { briefing: status.briefing } : {}),
          ...(Array.isArray(record.proposals) && record.proposals.length <= 64 ? { proposals: record.proposals, proposalPopup: record.proposalPopup === true, proposalInteraction: record.proposalInteraction === true, proposalRecovery: record.proposalRecovery === true, proposalHiddenCount: Number.isSafeInteger(record.proposalHiddenCount) ? record.proposalHiddenCount : 0 } : {}),
          ...(record.proposalCapabilities !== undefined ? { proposalCapabilities: { read: record.proposalCapabilities?.read === true, respond: record.proposalCapabilities?.respond === true, acknowledge: record.proposalCapabilities?.acknowledge === true } } : {}),
          ...(typeof record.proposalError === 'string' ? { proposalError: record.proposalError.slice(0, 256) } : {}),
          ...(record.proposalPartialFailure === true && typeof record.proposalError === 'string' ? { proposalPartialFailure: true } : {}),
        }, record.toggleRefusal)
      }
    })
    active.on('error', () => {})
    active.once('close', () => {
      if (socket !== active) return
      connected = false
      if (completionEnabled) completionPending = true
      diagnosisReady = false
      diagnosisSupported = false
      socket = null
      disconnectBots()
      for(const id of configRequests.keys())finishConfig(id,null,'Pi disconnected')
      cancelDiagnoses('disconnected')
      for (const id of receipts.keys()) finishReceipt(id, false)
      publish({ ...(status.conversation ? { conversation: status.conversation } : {}), state: 'unavailable', message: 'Personal Agent service unavailable', jev: { status: 'unavailable' }, judgment: {status:'unavailable',provider:'model'},
        agents: { state: 'unavailable', tasks: [] },
        ...(status.remote ? { remote: {...status.remote, state:'stale'} } : {}),
        ...(status.briefing ? { briefing: { ...status.briefing, state: status.briefing.items.length ? 'stale' : 'unavailable' } } : {}) })
      if (running) timer = setTimeout(connect, reconnectDelayMs)
    })
  }

  return {
    start() {
      if (running || !socketPath) return
      running = true
      connect()
    },
    stop() {
      running = false
      if (status.stopInput) status = { ...status, stopInput: false }
      clearTimeout(timer)
      connected = false
      diagnosisReady = false
      diagnosisSupported = false
      const active = socket
      socket = null
      disconnectBots()
      for(const id of configRequests.keys())finishConfig(id,null,'Pi disconnected')
      cancelDiagnoses('stopped')
      for (const id of receipts.keys()) finishReceipt(id, false)
      active?.destroy()
    },
    diagnose({ signal } = {}) {
      if (signal?.aborted) return Promise.resolve([unavailable('stopped')])
      if (!diagnosisReady || !connected || !socket || socket.destroyed) return Promise.resolve([unavailable('disconnected')])
      if (!diagnosisSupported) return Promise.resolve([unavailable('not-supported')])
      if (diagnoses.size >= 16) return Promise.resolve([unavailable('busy')])
      return new Promise(resolve => {
        const requestId = randomUUID()
        const timer = setTimeout(() => finishDiagnosis(requestId, unavailable('timeout')), diagnosisTimeoutMs)
        const abort = () => finishDiagnosis(requestId, unavailable('stopped'))
        diagnoses.set(requestId, { resolve, timer, signal, abort })
        signal?.addEventListener('abort', abort, { once: true })
        try {
          if (!write('runtime_diagnose', { requestId })) finishDiagnosis(requestId, unavailable('disconnected'))
        } catch { finishDiagnosis(requestId, unavailable('send-failed')) }
      })
    },
    async botCommand(command) {
      if (!connected || !diagnosisReady || status.state === 'unavailable' || !status.agents?.botRevision) return { ok: false, reason: 'unavailable' }
      if (botRequests.size >= 8) return { ok: false, reason: 'busy' }
      if (!['list', 'read', 'save', 'send', 'cancel', 'room_create', 'room_read', 'room_send', 'room_cancel'].includes(command?.action)) return { ok: false, reason: 'invalid' }
      const requestId = randomUUID()
      let frame
      try { frame = JSON.stringify({ v: 1, type: 'bot_command', requestId, command }) + '\n' }
      catch { return { ok: false, reason: 'invalid' } }
      if (Buffer.byteLength(frame) > 4096) return { ok: false, reason: 'invalid' }
      return new Promise(resolve => {
        const timer = setTimeout(() => finishBot(requestId), 5000)
        botRequests.set(requestId, { command, timer, resolve })
        try { socket.write(frame) } catch { finishBot(requestId) }
      })
    },
    configure(command) {
      if (!command || typeof command!=='object' || JSON.stringify(command).length>3500 || configRequests.size>=4) return Promise.reject(Error('Invalid Pi command'))
      const requestId=randomUUID()
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>finishConfig(requestId,null,'Pi configuration timed out'),15000)
        configRequests.set(requestId,{resolve,reject,timer})
        try {if(!write('pi_config',{requestId,command}))finishConfig(requestId,null,'Pi disconnected')}
        catch {finishConfig(requestId,null,'Pi disconnected')}
      })
    },
    consumerReady(id) {
      if (id === null) { proposalConsumerReady = undefined; return true }
      if (typeof id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) return false
      proposalConsumerReady = id
      return diagnosisReady && write('status', { proposalConsumerReady: id })
    },
    toggle: requestId => write('toggle', { requestId }),
    cancelRecording: () => status.state === 'recording' && status.cancelInput === true && write('cancel_recording'),
    stopTurn(ownerTurnId) {
      if (!diagnosisReady || !canStopTurn(status) || ownerTurnId !== status.ownerTurnId || ownerTurnId === stoppedTurn) return false
      if (!write('stop_turn', { ownerTurnId })) return false
      // The service owns the next status. Never queue or replay a Stop.
      stoppedTurn = ownerTurnId
      return true
    },
    sendText: async (text, replyTo) => (await requestText(text, replyTo)).accepted,
    sendTextReceipt: requestText,
    replyActionReceipt: id => requestText('',undefined,id),
    servicePush,
    proposalResponseReceipt: ({ id, decision, confirmation }) => requestReceipt('proposal_respond', { id, decision, confirmation }),
    proposalCommand: ({ type, ...payload }) => ['proposal_respond', 'proposal_list', 'proposal_presented'].includes(type) && write(type, payload),
    snapshot: () => ({ ...status }),
    subscribe(listener) {
      listeners.add(listener)
      listener({ ...status })
      return () => listeners.delete(listener)
    },
  }
}

module.exports = { createPersonalAgentClient, resolvePersonalAgentSocketPath }
