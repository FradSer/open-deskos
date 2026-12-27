'use strict'

const fs = require('node:fs')
const net = require('node:net')
const { StringDecoder } = require('node:string_decoder')
const path = require('node:path')
const { gatewayPaths, privateSocket, projectPath, containsProject } = require('./paths.cjs')
const { ensureStateDirectory } = require('./config-protection.cjs')
const { createSessionGateway } = require('./gateway.cjs')

async function startGatewayServer(options = {}) {
  const paths = gatewayPaths(options)
  ensureStateDirectory(paths.stateDirectory,{home:options.home,env:options.env,readOnlyPaths:Object.values(options.providers||{}).flatMap(provider=>provider.readOnlyPaths||[])})
  if (Buffer.byteLength(paths.socketPath) > 103) throw Error('Gateway socket path too long')
  if (fs.existsSync(paths.socketPath)) {
    privateSocket(paths.socketPath)
    const live = await new Promise((resolve, reject) => {
      const probe = net.connect(paths.socketPath)
      probe.once('connect', () => { probe.destroy(); resolve(true) })
      probe.once('error', error => { probe.destroy(); if (error.code === 'ECONNREFUSED') resolve(false); else reject(error) })
      probe.setTimeout(1000, () => { probe.destroy(); reject(Error('Gateway socket probe timed out')) })
    })
    if (live) throw Error('gateway_already_running')
    fs.unlinkSync(paths.socketPath)
  }
  const gateway = options.gateway || createSessionGateway({ ...options, stateDirectory: paths.stateDirectory })
  const connections = new Set()
  const server = net.createServer(socket => {
    if (connections.size >= 32) { socket.destroy(); return }
    connections.add(socket)
    const decoder = new StringDecoder('utf8')
    let pending = '', accepted = false
    socket.setTimeout(10000, () => socket.destroy())
    socket.on('data', bytes => {
      if (accepted) { socket.destroy(); return }
      pending += decoder.write(bytes)
      if (Buffer.byteLength(pending) > 65536) { socket.destroy(); return }
      const delimiter = pending.indexOf('\n')
      if (delimiter < 0) return
      accepted = true; socket.setTimeout(0)
      let request
      try { request = JSON.parse(pending.slice(0, delimiter)) } catch { socket.destroy(); return }
      if (request?.command === 'subscribe_completions') {
        const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
        if (request.version !== 1 || !uuid.test(request.requestId || '') || Object.keys(request).some(key => !['version', 'requestId', 'command', 'projects'].includes(key))
          || !Array.isArray(request.projects) || !request.projects.length || request.projects.length > 32 || !request.projects.every(project => typeof project === 'string' && path.isAbsolute(project))) { socket.destroy(); return }
        const projects = request.projects.map(projectPath)
        const completed = new Set()
        const write = frame => { if (!socket.destroyed && socket.writableLength < 65536) socket.write(JSON.stringify({ version: 1, requestId: request.requestId, ...frame }) + '\n') }
        const unsubscribe = gateway.subscribe((session, cause) => {
          if (cause !== 'turn-ended' || !session || !uuid.test(session.lastTurnId || '') || !['finished', 'failed', 'cancelled'].includes(session.lastTurnOutcome) || session.nativeTurnId
            || !projects.some(project => containsProject(project, session.cwd))) return
          const key = session.sessionId + ':' + session.lastTurnId
          if (completed.has(key)) return
          completed.add(key)
          if (completed.size > 512) completed.delete(completed.values().next().value)
          write({ type: 'completion', taskId: session.sessionId, project: session.cwd, lastTurnId: session.lastTurnId, outcome: session.lastTurnOutcome })
        })
        const heartbeat = setInterval(() => write({ type: 'heartbeat' }), 15000)
        socket.once('close', () => { clearInterval(heartbeat); unsubscribe() })
        write({ ok: true, subscription: 'completions' })
        return
      }
      // Admission belongs to the resident gateway, not the lifetime of this socket.
      void gateway.handle(request).then(response => {
        const line = JSON.stringify(response) + '\n'
        if (!socket.destroyed && Buffer.byteLength(line) <= 2 * 1024 * 1024) socket.end(line)
        else socket.destroy()
      }, () => socket.destroy())
    })
    socket.on('error', () => socket.destroy())
    socket.once('close', () => connections.delete(socket))
  })
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(paths.socketPath, resolve) })
    fs.chmodSync(paths.socketPath, 0o600)
  } catch (error) { if (!options.gateway) await gateway.close(); throw error }
  const socketIdentity = fs.lstatSync(paths.socketPath)
  let closed = false
  return { ...paths, gateway, async close() {
    if (closed) return
    closed = true
    for (const socket of connections) socket.destroy()
    await new Promise(resolve => server.close(resolve))
    await gateway.close()
    try { const current = fs.lstatSync(paths.socketPath); if (current.ino === socketIdentity.ino && current.dev === socketIdentity.dev) fs.unlinkSync(paths.socketPath) } catch (error) { if (error.code !== 'ENOENT') throw error }
  } }
}

module.exports = { startGatewayServer }
