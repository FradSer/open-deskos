'use strict'

const { listenChannel } = require('./local-channel')
const { randomBytes } = require('node:crypto')
const { sanitizeRuntimePlugins } = require('./plugin-runtime-report')

const PROTO_VERSION = 1
const MAX_FRAME_BYTES = 64 * 1024

function frame(record) {
  return `${JSON.stringify(record)}\n`
}

function createServicePluginSocket({ socketPath, endpoint, channelToken = '', stateDir = '', services = {}, onSnapshot = () => {}, onStatus = () => {}, onReject = () => {} } = {}) {
  // A plugin declares one endpoint: a socket path, a named pipe, or tcp://host:port.
  // The path form is the historical name and still works.
  const channelEndpoint = endpoint ?? socketPath
  if (!channelEndpoint) throw Error('endpoint-required')
  let channel = null
  let stopping = null
  const connections = new Map()
  const pending = new Map()

  function settle(requestId, error, report) {
    const request = pending.get(requestId)
    if (!request) return
    pending.delete(requestId)
    clearTimeout(request.timer)
    request.signal?.removeEventListener('abort', request.abort)
    if (error) request.reject(Error(error))
    else request.resolve(report)
  }

  function retire(socket, reason) {
    connections.delete(socket)
    for (const [id, request] of pending) if (request.socket === socket) settle(id, reason)
  }

  function diagnoseRuntime(service, { timeoutMs = 500, signal } = {}) {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2000) return Promise.reject(Error('invalid-timeout'))
    if (signal?.aborted) return Promise.reject(Error('cancelled'))
    const candidates = [...connections].filter(([socket, state]) => !socket.destroyed && state.peer?.service === service && state.runtimeDiagnosis)
    if (candidates.length !== 1) return Promise.reject(Error(candidates.length ? 'ambiguous-peer' : 'capability-unavailable'))
    if (pending.size >= 16) return Promise.reject(Error('requests-full'))
    const [socket] = candidates[0]
    if (socket.writableLength > MAX_FRAME_BYTES) return Promise.reject(Error('channel-busy'))
    const requestId = randomBytes(16).toString('hex')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle(requestId, 'timeout'), timeoutMs)
      const abort = () => settle(requestId, 'cancelled')
      pending.set(requestId, { socket, resolve, reject, timer, signal, abort })
      signal?.addEventListener('abort', abort, { once: true })
      try { socket.write(frame({ v: 1, type: 'runtime_diagnosis', service, requestId })) }
      catch { settle(requestId, 'disconnected') }
    })
  }

  function send(socket, record) {
    try { socket.write(frame(record)) } catch {}
  }

  function handleRecord(socket, state, record) {
    if (!record || typeof record !== 'object' || record.v !== 1 || typeof record.type !== 'string') {
      send(socket, { v: 1, type: 'ack', ok: false, error: 'malformed-record' })
      return
    }
    if (record.type === 'hello') {
      const declared = services[record.service]
      if (!declared || (declared.revision !== undefined && declared.revision !== record.revision) || record.proto !== PROTO_VERSION) {
        send(socket, { v: 1, type: 'ack', ok: false, error: 'unknown-service' })
        socket.end()
        return
      }
      retire(socket, 'peer-changed')
      state.peer = { service: record.service, revision: record.revision }
      state.runtimeDiagnosis = Array.isArray(record.capabilities) && record.capabilities.includes('runtime_diagnosis')
      connections.set(socket, state)
      send(socket, { v: 1, type: 'ack', ok: true, ...(state.runtimeDiagnosis ? { capabilities: ['runtime_diagnosis'] } : {}) })
      onStatus({ service: record.service, state: 'connected' })
      return
    }
    if (!state.peer || record.service !== state.peer.service) {
      send(socket, { v: 1, type: 'ack', ok: false, error: 'not-identified' })
      return
    }
    if (record.type === 'runtime_diagnosis_result') {
      const request = pending.get(record.requestId)
      if (!state.runtimeDiagnosis || !request || request.socket !== socket) return
      try {
        const report = record.report
        if (report?.host !== 'python-agent' || report.instance !== 'futu-poller') throw Error('invalid report')
        let result
        if (report.state === 'available') result = { host: report.host, instance: report.instance,
          state: 'available', plugins: sanitizeRuntimePlugins(report, 'python-agent') }
        else {
          if (report.state !== 'unavailable' || typeof report.reason !== 'string' || !/^[a-z][a-z0-9-]{0,79}$/.test(report.reason)) throw Error('invalid report')
          result = { host: report.host, instance: report.instance, state: 'unavailable', reason: report.reason, plugins: [] }
        }
        settle(record.requestId, null, result)
      } catch { settle(record.requestId, 'invalid-report') }
      return
    }
    if (record.type === 'data') {
      // PollLoop timestamps the reading before the transport adds the envelope.
      const updatedAt = record.updatedAt ?? record.snapshot?.updatedAt ?? Date.now()
      if (!record.snapshot || typeof record.snapshot !== 'object' || !Number.isSafeInteger(updatedAt)
        || updatedAt < 0 || Number.isNaN(new Date(updatedAt).getTime())) {
        send(socket, { v: 1, type: 'ack', ok: false, error: 'malformed-record' })
        return
      }
      onSnapshot({ service: state.peer.service, revision: state.peer.revision, snapshot: record.snapshot, updatedAt })
      send(socket, { v: 1, type: 'ack', ok: true })
      return
    }
    if (record.type === 'error' || record.type === 'auth-required' || record.type === 'auth-state') {
      onSnapshot({ service: state.peer.service, revision: state.peer.revision, status: record.type, code: record.code, message: record.message, secrets: record.secrets, state: record.state, updatedAt: record.updatedAt ?? Date.now() })
      send(socket, { v: 1, type: 'ack', ok: true })
      return
    }
    send(socket, { v: 1, type: 'ack', ok: false, error: 'unknown-record' })
  }

  function handleConnection(socket) {
    const state = { peer: null, buffer: '' }
    onStatus({ state: 'connection' })
    socket.on('data', (chunk) => {
      state.buffer += chunk.toString('utf8')
      if (Buffer.byteLength(state.buffer, 'utf8') > MAX_FRAME_BYTES * 4) {
        send(socket, { v: 1, type: 'ack', ok: false, error: 'frame-too-large' })
        socket.end()
        return
      }
      let index
      while ((index = state.buffer.indexOf('\n')) !== -1) {
        const line = state.buffer.slice(0, index)
        state.buffer = state.buffer.slice(index + 1)
        if (!line.trim()) continue
        if (Buffer.byteLength(line, 'utf8') > MAX_FRAME_BYTES) {
          send(socket, { v: 1, type: 'ack', ok: false, error: 'frame-too-large' })
          continue
        }
        let record
        try { record = JSON.parse(line) } catch {
          send(socket, { v: 1, type: 'ack', ok: false, error: 'malformed-record' })
          continue
        }
        handleRecord(socket, state, record)
      }
    })
    socket.on('close', () => {
      retire(socket, 'disconnected')
      if (state.peer) onStatus({ service: state.peer.service, state: 'disconnected' })
    })
    socket.on('error', () => {})
  }

  return {
    diagnoseRuntime,
    async start() {
      // The transport and its authentication belong to the channel: a Unix socket
      // is authenticated by the private directory it sits in, a named pipe and a
      // network address by the shared token.
      channel = await listenChannel({
        endpoint: channelEndpoint,
        token: channelToken,
        stateDir,
        onConnection: handleConnection,
        onReject: (reason) => {
          onReject(reason)
          onStatus({ state: 'connection', rejected: reason })
        },
      })
      return channel
    },
    async stop() {
      for (const id of pending.keys()) settle(id, 'stopped')
      connections.clear()
      if (stopping) return stopping
      if (!channel) return
      const closing = channel
      const operation = Promise.resolve().then(() => closing.close())
      stopping = operation
      try {
        await operation
        if (channel === closing) channel = null
      } finally {
        if (stopping === operation) stopping = null
      }
    },
  }
}

module.exports = { createServicePluginSocket, PROTO_VERSION, MAX_FRAME_BYTES }
