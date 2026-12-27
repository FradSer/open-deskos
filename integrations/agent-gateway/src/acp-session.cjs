'use strict'

const { randomUUID, createHash } = require('node:crypto')
const path = require('node:path')
const { createJsonlPeer, NativeProtocolError } = require('./jsonl-peer.cjs')
const { protectNativeCommand, ensureStateDirectory, validStateEnvironment } = require('./config-protection.cjs')
const { bounded } = require('./readers.cjs')

// Ported from yetone/alma server-go/internal/acpsession/turnguard.go at 3bf6b2f674418c2fb5240bb81598e7f439d32ed7.
// Ported from yetone/alma server-go/ai/acp/stream.go at 3bf6b2f674418c2fb5240bb81598e7f439d32ed7.
// Copyright (c) 2025-2026 yetone. See ./ALMA-LICENSE.
const DEFAULT_CANCEL_GRACE_MS = 10000

async function openAcpSession(agent, options) {
  const { resolveNativeExecutable, nativeEnvironment } = require('./native-session.cjs')
  const env = nativeEnvironment(options.env)
  if (options.stateEnvironment !== undefined) {
    if (!validStateEnvironment(options.stateEnvironment) || typeof options.stateDirectory !== 'string'
      || !/^[a-z][a-z0-9-]{0,47}$/.test(agent)) throw new NativeProtocolError('invalid_native_state_environment')
    const directory = ensureStateDirectory(path.join(options.stateDirectory, 'native', agent), { env, readOnlyPaths: options.readOnlyPaths })
    for (const [key, relative] of Object.entries(options.stateEnvironment)) env[key] = path.join(directory, relative)
  }
  const requests = new Map()
  let state = 'starting', nativeSessionId = options.nativeSessionId || '', inflight
  const notify = event => options.onEvent?.(event)
  const id = value => createHash('sha256').update(JSON.stringify([agent, nativeSessionId, inflight.turnId, value])).digest('hex')
  const cancelRequest = requestId => peer.send({ jsonrpc: '2.0', id: requestId, result: { outcome: { outcome: 'cancelled' } } })
  function endText(turn, stopReason) {
    const block = turn.text
    if (!block) return
    turn.text = undefined
    notify({ type: 'message', event: { ...block, partial: false, ...(stopReason ? { stopReason } : {}) } })
  }
  function streamUpdate(turn, update) {
    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      if (turn.messageId !== update.messageId) endText(turn)
      turn.messageId = update.messageId
      const eventId = turn.text?.eventId ?? id(['text', turn.textBlockIndex++, update.messageId])
      const text = bounded((turn.text?.text || '') + update.content.text, 16384)
      turn.text = { kind: 'assistant', eventId, text, partial: true }
      notify({ type: 'message', event: turn.text })
      return
    }
    if (!['tool_call', 'tool_call_update'].includes(update.sessionUpdate)) return
    const toolCallId = update.toolCallId
    if (typeof toolCallId !== 'string' || !toolCallId || turn.tools.get(toolCallId) === 'done') return
    // A fast tool can supply its input and result in the very first packet.
    // Both packet types share the same call and result identities.
    const eventId = id(['tool', toolCallId])
    if (!turn.tools.has(toolCallId)) {
      endText(turn)
      turn.tools.set(toolCallId, 'started')
      const name = update.title || update.name || toolCallId
      notify({ type: 'message', event: { kind: 'tool', eventId: eventId + '-call', toolCallId, toolName: bounded(name, 200), text: bounded(name, 4096) } })
    }
    if (!['completed', 'failed'].includes(update.status)) return
    turn.tools.set(toolCallId, 'done')
    const blocks = Array.isArray(update.content) ? update.content : []
    const text = typeof update.rawOutput === 'string' ? update.rawOutput : blocks
      .filter(item => item?.type === 'content' && item.content?.type === 'text').map(item => item.content.text).join('\n')
    notify({ type: 'message', event: { kind: 'result', eventId, toolCallId,
      text: bounded(text || update.status, 65536), ...(update.status === 'failed' ? { isError: true } : {}) } })
  }
  const peer = createJsonlPeer(resolveNativeExecutable(agent, options), options.args || [], {
    cwd: options.cwd, env, protectCommand: (command, args, context) => (options.protectCommand || protectNativeCommand)(command, args, { ...context, stateDirectory: options.stateDirectory, readOnlyPaths:options.readOnlyPaths }),
    spawnProcess: options.spawnProcess, timeoutMs: options.timeoutMs || 60000,
    onExit() {
      state = 'ended'
      if (inflight) finish(inflight, inflight.cancelled ? 'cancelled' : 'interrupted')
      notify({ type: 'closed' })
    },
    onRecord(record) {
      const params = record.params || {}
      if (record.method === 'session/update') {
        // The gateway journal owns retained history. Native load replay is not
        // another response and must not downgrade completed events to drafts.
        if (inflight && params.sessionId === nativeSessionId) streamUpdate(inflight, params.update || {})
      } else if (record.id !== undefined && record.method === 'session/request_permission') {
        if (!inflight || inflight.cancelled || params.sessionId !== nativeSessionId) return cancelRequest(record.id)
        const choices = (params.options || []).filter(option => ['allow_once', 'reject_once'].includes(option.kind)).slice(0, 16)
        if (!choices.length) return cancelRequest(record.id)
        const requestId = String(record.id)
        requests.set(requestId, { nativeId: record.id, choices }); state = 'waiting'
        notify({ type: 'request', requestId, kind: 'approval', label: bounded(params.toolCall?.title || 'Agent approval', 512), options: choices.map(choice => ({ optionId: bounded(choice.optionId, 200), name: bounded(choice.name, 200), kind: choice.kind })) })
      } else if (record.id !== undefined && record.method) peer.send({ jsonrpc: '2.0', id: record.id, error: { code: -32601, message: 'Client capability unavailable' } })
    },
  })
  function finish(turn, outcome, stopReason) {
    if (turn !== inflight) return
    inflight = undefined
    clearTimeout(turn.timer)
    const reason = outcome === 'finished' ? 'stop' : ['max_tokens', 'max_turn_requests'].includes(stopReason) ? 'length' : outcome === 'failed' ? 'error' : undefined
    if (outcome !== 'cancelled') endText(turn, reason)
    if (state !== 'ended') {
      for (const request of requests.values()) cancelRequest(request.nativeId)
      state = outcome === 'failed' ? 'error' : 'idle'
    }
    requests.clear()
    notify({ type: 'turn-ended', nativeTurnId: turn.turnId, outcome })
  }
  const runtime = {
    snapshot: () => ({ agent, nativeSessionId, nativeTurnId: inflight?.turnId ?? null, state, requests: [...requests].map(([requestId, request]) => ({ requestId, kind: 'approval', label: 'Agent approval', options: request.choices.map(choice => ({ optionId: choice.optionId, name: choice.name, kind: choice.kind })) })) }),
    async prompt(text, { messageId = randomUUID() } = {}) {
      if (!['idle', 'error'].includes(state)) throw new NativeProtocolError('native_turn_busy')
      if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 16384) throw new NativeProtocolError('invalid_native_prompt')
      const turn = inflight = { turnId: messageId, cancelled: false, textBlockIndex: 0, tools: new Map() }
      state = 'running'
      const failed = error => {
        if (inflight !== turn) return
        notify({ type: 'error', code: error.code || 'native_stream_failed' })
        // A timeout says nothing about whether the agent has stopped.
        if (error.code === 'native_receipt_unknown') state = 'ended'
        finish(turn, 'failed')
        if (state === 'ended') void runtime.close().catch(() => {})
      }
      const pending = peer.request({ jsonrpc: '2.0', method: 'session/prompt', params: { sessionId: nativeSessionId, prompt: [{ type: 'text', text }] } }, {
        timeout: options.turnTimeoutMs || 600000,
        onRefusal: failed,
        // Settle while reading the response, before the next record can
        // publish another update or request under this prompt's identity.
        onResponse(response) {
          if (inflight !== turn) return
          const reason = response.result?.stopReason
          if (reason === 'cancelled') return finish(turn, 'cancelled')
          if (reason === 'end_turn') return finish(turn, 'finished')
          const code = ['max_tokens', 'max_turn_requests'].includes(reason) ? 'native_output_incomplete'
            : reason === 'refusal' ? 'native_prompt_refused' : 'native_stop_reason_unavailable'
          notify({ type: 'error', code })
          finish(turn, 'failed', reason)
        },
      })
      void pending.catch(failed)
      return { accepted: true, delivery: 'queued', nativeSessionId, nativeTurnId: messageId }
    },
    async cancel(expected) {
      const turn = inflight
      if (!turn || expected !== turn.turnId) throw new NativeProtocolError('native_turn_identity_changed')
      if (!turn.cancelled) {
        // The write can synchronously settle the prompt with its native result.
        turn.cancelled = true
        state = 'running'
        turn.timer = setTimeout(() => {
          if (inflight !== turn) return
          notify({ type: 'error', code: 'native_cancel_ignored' })
          state = 'ended'
          finish(turn, 'cancelled')
          void runtime.close().catch(() => {})
        }, options.cancelGraceMs || DEFAULT_CANCEL_GRACE_MS)
        turn.timer.unref?.()
        peer.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: nativeSessionId } })
        if (inflight === turn) {
          for (const request of requests.values()) cancelRequest(request.nativeId)
          requests.clear()
        }
      }
      return { accepted: true, nativeSessionId, nativeTurnId: turn.turnId }
    },
    async respond(requestId, response) {
      const request = requests.get(requestId), choice = request?.choices.find(value => value.optionId === response?.optionId)
      if (!choice || !inflight || inflight.cancelled) throw new NativeProtocolError('native_request_identity_changed')
      peer.send({ jsonrpc: '2.0', id: request.nativeId, result: { outcome: { outcome: 'selected', optionId: choice.optionId } } })
      requests.delete(requestId); state = requests.size ? 'waiting' : 'running'; return { accepted: true }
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
