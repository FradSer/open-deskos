'use strict'

const net = require('node:net')
const { randomUUID } = require('node:crypto')
const { StringDecoder } = require('node:string_decoder')
const { gatewayPaths, privateSocket } = require('./paths.cjs')

async function gatewayRequest(request, options = {}) {
  const { socketPath } = gatewayPaths(options)
  privateSocket(socketPath)
  const payload = { ...request, version: 1, requestId: request.requestId || randomUUID() }
  const line = JSON.stringify(payload) + '\n'
  if (Buffer.byteLength(line) > 65536) throw Error('Gateway request too large')
  const mutation = ['start', 'resume', 'prompt', 'cancel', 'respond', 'end'].includes(payload.command)
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath), decoder = new StringDecoder('utf8')
    let pending = '', finished = false, sent = false
    const finish = (error, value) => {
      if (finished) return
      finished = true; clearTimeout(timer); options.signal?.removeEventListener('abort', abort); socket.destroy()
      if (error) { error.code = mutation && sent ? 'gateway_delivery_unknown' : 'gateway_unavailable'; error.delivery = mutation && sent ? 'unconfirmed' : 'not_sent'; reject(error) }
      else resolve(value)
    }
    const abort = () => finish(Error('Gateway request interrupted'))
    const timer = setTimeout(() => finish(Error('Gateway response timeout')), options.timeoutMs || 10000)
    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.signal?.aborted) { abort(); return }
    socket.once('connect', () => { sent = true; socket.write(line) })
    socket.on('data', bytes => {
      pending += decoder.write(bytes)
      if (Buffer.byteLength(pending) > 2 * 1024 * 1024) { finish(Error('Gateway response too large')); return }
      const delimiter = pending.indexOf('\n')
      if (delimiter < 0) return
      try {
        const response = JSON.parse(pending.slice(0, delimiter))
        if (response.version !== 1 || response.requestId !== payload.requestId || typeof response.ok !== 'boolean') throw Error('Invalid gateway response correlation')
        finish(null, response)
      } catch (error) { finish(error) }
    })
    socket.once('error', () => finish(Error('Gateway connection unavailable')))
    socket.once('close', () => finish(Error('Gateway connection ended before a response')))
  })
}

async function gatewaySubscribe(request, { onRecord, ...options } = {}) {
  const { socketPath } = gatewayPaths(options)
  privateSocket(socketPath)
  const socket = net.connect(socketPath), decoder = new StringDecoder('utf8')
  let pending = '', closing = false
  const finished = new Promise(resolve => socket.once('close', resolve))
  socket.once('connect', () => socket.write(JSON.stringify(request) + '\n'))
  socket.on('error', () => socket.destroy())
  socket.on('data', bytes => {
    pending += decoder.write(bytes)
    if (Buffer.byteLength(pending) > 65536) { socket.destroy(); return }
    const lines = pending.split('\n'); pending = lines.pop()
    for (const line of lines.filter(Boolean)) {
      try { const record = JSON.parse(line); if (record.version !== 1 || record.requestId !== request.requestId) throw Error('Invalid subscription correlation'); onRecord?.(record) }
      catch { socket.destroy(); return }
    }
  })
  return { finished, close() { if (closing) return; closing = true; socket.destroy() } }
}

function sessionSnapshot(sessions, { scannedAt = Date.now(), omittedSessions = 0, observation } = {}) {
  const workspaces = new Map()
  for (const session of sessions) {
    if (!workspaces.has(session.cwd)) workspaces.set(session.cwd, { cwd: session.cwd, name: session.workspaceName, sessions: [] })
    workspaces.get(session.cwd).sessions.push(session)
  }
  return { ok: true, scannedAt, sessions, workspaces: [...workspaces.values()], omittedSessions, ...(observation ? { observation } : {}),
    summary: { total: sessions.length, running: sessions.filter(session => session.status === 'running').length,
      settled: sessions.filter(session => session.status === 'settled').length, exited: sessions.filter(session => session.status === 'exited').length,
      ...(sessions.some(session => session.status === 'unknown') ? { unknown: sessions.filter(session => session.status === 'unknown').length } : {}), workspacesCount: workspaces.size } }
}

module.exports = { gatewayRequest, gatewaySubscribe, sessionSnapshot }
