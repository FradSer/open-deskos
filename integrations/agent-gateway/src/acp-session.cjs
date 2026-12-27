'use strict'

const { randomUUID, createHash } = require('node:crypto')
const path = require('node:path')
const { createJsonlPeer, NativeProtocolError } = require('./jsonl-peer.cjs')
const { protectNativeCommand, ensureStateDirectory, validStateEnvironment } = require('./config-protection.cjs')
const { bounded } = require('./readers.cjs')

async function openAcpSession(agent, options) {
  const { resolveNativeExecutable, nativeEnvironment } = require('./native-session.cjs')
  const env = nativeEnvironment(options.env)
  if (options.stateEnvironment !== undefined) {
    if (!validStateEnvironment(options.stateEnvironment) || typeof options.stateDirectory !== 'string'
      || !/^[a-z][a-z0-9-]{0,47}$/.test(agent)) throw new NativeProtocolError('invalid_native_state_environment')
    const directory = ensureStateDirectory(path.join(options.stateDirectory, 'native', agent), { env, readOnlyPaths: options.readOnlyPaths })
    for (const [key, relative] of Object.entries(options.stateEnvironment)) env[key] = path.join(directory, relative)
  }
  const requests = new Map(), messages = new Map()
  let state = 'starting', nativeSessionId = options.nativeSessionId || '', nativeTurnId = null
  const notify = event => options.onEvent?.(event)
  const id = value => createHash('sha256').update(JSON.stringify([agent, nativeSessionId, value])).digest('hex')
  const peer = createJsonlPeer(resolveNativeExecutable(agent, options), options.args || [], {
    cwd: options.cwd, env, protectCommand: (command, args, context) => (options.protectCommand || protectNativeCommand)(command, args, { ...context, stateDirectory: options.stateDirectory, readOnlyPaths:options.readOnlyPaths }),
    spawnProcess: options.spawnProcess, timeoutMs: options.timeoutMs || 60000,
    onExit() { state = 'ended'; notify({ type: 'closed' }) },
    onRecord(record) {
      const params = record.params || {}
      if (params.sessionId && params.sessionId !== nativeSessionId) return
      if (record.method === 'session/update') {
        // The gateway journal owns retained history. Native load replay is not
        // another response and must not downgrade completed events to drafts.
        if (!nativeTurnId || params.sessionId !== nativeSessionId) return
        const update = params.update || {}
        if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
          const key = id(update.messageId || nativeTurnId || 'replay')
          const text = bounded((messages.get(key)?.text || '') + update.content.text, 16384)
          const event = { kind: 'assistant', eventId: key, text, partial: true }
          messages.set(key, event); notify({ type: 'message', event })
        }
        if (update.sessionUpdate === 'tool_call') notify({ type: 'message', event: { kind: 'tool', eventId: id(update.toolCallId) + '-call', toolCallId: String(update.toolCallId), toolName: bounded(update.name || 'Tool', 200), text: bounded(update.title || 'Tool', 4096) } })
        if (update.sessionUpdate === 'tool_call_update' && ['completed', 'failed'].includes(update.status)) {
          const text = (update.content || []).filter(item => item.type === 'content' && item.content?.type === 'text').map(item => item.content.text).join('\n')
          notify({ type: 'message', event: { kind: 'result', eventId: id(update.toolCallId), toolCallId: String(update.toolCallId), text: bounded(text || update.status, 65536), ...(update.status === 'failed' ? { isError: true } : {}) } })
        }
      } else if (record.id !== undefined && record.method === 'session/request_permission') {
        const choices = (params.options || []).filter(option => ['allow_once', 'reject_once'].includes(option.kind)).slice(0, 16)
        const requestId = String(record.id)
        requests.set(requestId, { nativeId: record.id, choices }); state = 'waiting'
        notify({ type: 'request', requestId, kind: 'approval', label: bounded(params.toolCall?.title || 'Agent approval', 512), options: choices.map(choice => ({ optionId: bounded(choice.optionId, 200), name: bounded(choice.name, 200), kind: choice.kind })) })
      } else if (record.id !== undefined && record.method) peer.send({ jsonrpc: '2.0', id: record.id, error: { code: -32601, message: 'Client capability unavailable' } })
    },
  })
  function finish(outcome, stopReason) {
    const turn = nativeTurnId
    if (!turn) return
    const reason=outcome==='finished'?'stop':['max_tokens','max_turn_requests'].includes(stopReason)?'length':outcome==='failed'?'error':undefined
    for (const event of messages.values()) notify({ type: 'message', event: { ...event, partial: false, ...(reason?{stopReason:reason}:{}) } })
    for (const request of requests.values()) peer.send({ jsonrpc: '2.0', id: request.nativeId, result: { outcome: { outcome: 'cancelled' } } })
    messages.clear(); requests.clear(); nativeTurnId = null; state = outcome === 'failed' ? 'error' : 'idle'
    notify({ type: 'turn-ended', nativeTurnId: turn, outcome })
  }
  const runtime = {
    snapshot: () => ({ agent, nativeSessionId, nativeTurnId, state, requests: [...requests].map(([requestId, request]) => ({ requestId, kind: 'approval', label: 'Agent approval', options: request.choices.map(choice => ({ optionId: choice.optionId, name: choice.name, kind: choice.kind })) })) }),
    async prompt(text, { messageId = randomUUID() } = {}) {
      if (!['idle', 'error'].includes(state)) throw new NativeProtocolError('native_turn_busy')
      if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 16384) throw new NativeProtocolError('invalid_native_prompt')
      nativeTurnId = messageId; state = 'running'; messages.clear()
      const pending = peer.request({ jsonrpc: '2.0', method: 'session/prompt', params: { sessionId: nativeSessionId, prompt: [{ type: 'text', text }] } }, { timeout: options.turnTimeoutMs || 600000 })
      void pending.then(response => {
        const reason=response.result?.stopReason
        if(reason==='cancelled')finish('cancelled')
        else if(reason==='end_turn')finish('finished')
        else {notify({type:'error',code:['max_tokens','max_turn_requests'].includes(reason)?'native_output_incomplete':reason==='refusal'?'native_prompt_refused':'native_stop_reason_unavailable'});finish('failed',reason)}
      }, error => { notify({ type: 'error', code: error.code || 'native_stream_failed' }); finish('failed') })
      return { accepted: true, delivery: 'queued', nativeSessionId, nativeTurnId }
    },
    async cancel(expected) {
      if (!nativeTurnId || expected !== nativeTurnId) throw new NativeProtocolError('native_turn_identity_changed')
      peer.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: nativeSessionId } })
      return { accepted: true, nativeSessionId, nativeTurnId }
    },
    async respond(requestId, response) {
      const request = requests.get(requestId), choice = request?.choices.find(value => value.optionId === response?.optionId)
      if (!choice) throw new NativeProtocolError('native_request_identity_changed')
      peer.send({ jsonrpc: '2.0', id: request.nativeId, result: { outcome: { outcome: 'selected', optionId: choice.optionId } } })
      requests.delete(requestId); state = 'running'; return { accepted: true }
    },
    async close() { options.signal?.removeEventListener('abort', abort); await peer.close(); state = 'ended' },
  }
  const abort = () => { void runtime.close().catch(() => {}) }
  options.signal?.addEventListener('abort', abort, { once: true })
  try {
    options.signal?.throwIfAborted()
    const result = await peer.request({ jsonrpc: '2.0', method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'odk-agent-gateway', version: '0.1.0' } } })
    if (result.result?.protocolVersion !== 1) throw new NativeProtocolError('native_protocol_version_mismatch')
    const capabilities = result.result.agentCapabilities || {}
    if (nativeSessionId && !capabilities.loadSession) throw new NativeProtocolError('native_resume_unavailable')
    const session = await peer.request({ jsonrpc: '2.0', method: nativeSessionId ? 'session/load' : 'session/new', params: { ...(nativeSessionId ? { sessionId: nativeSessionId } : {}), cwd: options.cwd, mcpServers: [] } })
    nativeSessionId ||= session.result?.sessionId
    if (typeof nativeSessionId !== 'string' || !nativeSessionId) throw new NativeProtocolError('native_session_identity_changed')
    state = 'idle'; notify({ type: 'ready', nativeSessionId }); return runtime
  } catch (error) { await runtime.close(); throw error }
}

module.exports = { openAcpSession }
