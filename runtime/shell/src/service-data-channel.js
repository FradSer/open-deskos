'use strict'

const fs = require('node:fs/promises')
const net = require('node:net')
const path = require('node:path')
const { randomBytes, timingSafeEqual } = require('node:crypto')

const MAX_BYTES = 64 * 1024
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, keys) => plain(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',')

/** One generation receives its own socket and token, never the host channel token. */
async function listenServiceDataChannel({ directory, serviceId, revision, generation, source, readings, queryBroker,
  queryReadings = [], maxAgeMs = 60000, authorize = async () => false } = {}) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || await fs.realpath(directory) !== directory) throw Error('unsafe-service-ipc')
  const info = await fs.lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || info.mode & 0o077 || info.uid !== process.getuid?.()) throw Error('unsafe-service-ipc')
  if (!source?.activate || !source?.disconnect || !queryBroker?.grant || !Array.isArray(queryReadings)) throw Error('invalid-service-channel')
  const endpoint = path.join(directory, 'data.sock'), grantFile = path.join(directory, 'grant.json')
  if (await fs.lstat(endpoint).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false })) throw Error('service-channel-exists')
  if (await fs.lstat(grantFile).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false })) throw Error('service-channel-reconciliation-required')
  if (await authorize() !== true) throw Error('service-channel-not-authorized')
  const token = randomBytes(32).toString('hex'), sockets = new Set(), pending = new Set()
  let publisher, query, server, stopped = false, closing, socketIdentity, grantIdentity, activePublishers = 0
  const tokenMatches = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
    && timingSafeEqual(Buffer.from(value), Buffer.from(token))
  const write = (socket, record) => {
    if (stopped || socket.destroyed) return
    const encoded = JSON.stringify(record) + '\n'
    if (Buffer.byteLength(encoded) > MAX_BYTES || socket.writableLength > MAX_BYTES) return socket.destroy()
    socket.write(encoded)
  }
  const releaseFile = async (file, expected) => {
    if (!expected) return
    const current = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (!current) return
    if (current.dev !== expected.dev || current.ino !== expected.ino) throw Error('service-ipc-ownership-changed')
    await fs.unlink(file)
  }
  const close = () => {
    if (closing) return closing
    stopped = true
    if (publisher) source.disconnect(publisher)
    if (query) queryBroker.revoke(query)
    for (const socket of sockets) socket.destroy()
    closing = (async () => {
      if (server?.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
      await Promise.allSettled([...pending])
      await releaseFile(endpoint, socketIdentity)
      await releaseFile(grantFile, grantIdentity)
    })().catch(error => { closing = null; throw error })
    return closing
  }
  try {
    server = net.createServer(socket => {
      if (stopped || sockets.size >= 4) return socket.destroy()
      sockets.add(socket)
      socket.setEncoding('utf8')
      socket.setTimeout(2000, () => socket.destroy())
      let authenticated = false, buffer = '', running = 0, published = false, requests = 0, window = Date.now()
      socket.on('error', () => socket.destroy())
      socket.on('close', () => {
        sockets.delete(socket)
        if (published && --activePublishers === 0 && publisher) source.invalidate(publisher)
      })
      socket.on('data', chunk => {
        if (stopped) return socket.destroy()
        buffer += chunk
        if (Buffer.byteLength(buffer) > MAX_BYTES) return socket.destroy()
        while (buffer.includes('\n')) {
          const index = buffer.indexOf('\n'), line = buffer.slice(0, index)
          buffer = buffer.slice(index + 1)
          let request
          try { request = JSON.parse(line) } catch { return socket.destroy() }
          if (!authenticated) {
            if (!exact(request, ['v', 'token']) || request.v !== 1 || !tokenMatches(request.token)) return socket.destroy()
            authenticated = true
            socket.setTimeout(120000, () => socket.destroy())
            write(socket, { v: 1, ok: true })
            continue
          }
          if (Date.now() - window >= 60000) { requests = 0; window = Date.now() }
          if (++requests > 120 || running >= 8 || pending.size >= 16) return socket.destroy()
          if (!plain(request) || request.v !== 1 || typeof request.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(request.id)) return socket.destroy()
          const answer = result => write(socket, { v: 1, id: request.id, ...result })
          running++
          const operation = Promise.resolve().then(async () => {
            if (stopped || await authorize() !== true || stopped) {
              void close().catch(() => {})
              return
            }
            if (request.operation === 'publish' && exact(request, ['v', 'id', 'operation', 'publication'])) {
              const result = source.publish(publisher, request.publication)
              if (result.ok && !published) { published = true; activePublishers++ }
              answer(result)
            } else if (request.operation === 'read' && exact(request, ['v', 'id', 'operation', 'readingId']) && query) {
              const result = await queryBroker.read(query, { operation: 'read', readingId: request.readingId })
              if (await authorize() === true && !stopped) answer(result)
              else void close().catch(() => {})
            } else answer({ ok: false, error: 'operation-not-granted' })
          }).catch(() => { void close().catch(() => {}) })
          pending.add(operation)
          void operation.finally(() => { running--; pending.delete(operation) }).catch(() => {})
        }
      })
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(endpoint, () => { server.removeListener('error', reject); resolve() })
    })
    server.on('error', () => { void close().catch(() => {}) })
    socketIdentity = await fs.lstat(endpoint)
    await fs.chmod(endpoint, 0o600)
    publisher = source.activate({ serviceId, revision, generation, readings, maxAgeMs })
    if (queryReadings.length) query = queryBroker.grant({ serviceId, revision, generation, readings: queryReadings })
    await fs.writeFile(grantFile, JSON.stringify({ v: 1, endpoint: '/run/odk-service/data.sock', token, serviceId, revision, generation }), { flag: 'wx', mode: 0o600 })
    grantIdentity = await fs.lstat(grantFile)
    return { endpoint, close }
  } catch (error) {
    await close()
    throw Error('service-channel-unavailable', { cause: error })
  }
}

/** Explicit recovery removes only positively identified, non-listening owned IPC. */
async function reconcileServiceDataChannel({ directory, serviceId, revision, generation, authorize = async () => false } = {}) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || await fs.realpath(directory) !== directory) throw Error('unsafe-service-ipc')
  const parent = await fs.lstat(directory)
  if (!parent.isDirectory() || parent.uid !== process.getuid?.() || parent.mode & 0o077 || await authorize() !== true) throw Error('service-channel-not-authorized')
  const endpoint = path.join(directory, 'data.sock'), grantFile = path.join(directory, 'grant.json')
  const describe = file => fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error })
  const socketInfo = await describe(endpoint), grantInfo = await describe(grantFile)
  if (!socketInfo && !grantInfo) return { ok: true, reconciled: false }
  if (socketInfo && (!socketInfo.isSocket() || socketInfo.uid !== process.getuid?.() || socketInfo.mode & 0o077)) throw Error('unsafe-service-ipc')
  if (!grantInfo || !grantInfo.isFile() || grantInfo.isSymbolicLink() || grantInfo.uid !== process.getuid?.()
    || grantInfo.mode & 0o077 || grantInfo.nlink !== 1 || grantInfo.size > 2048) throw Error('unsafe-service-ipc')
  const handle = await fs.open(grantFile, require('node:fs').constants.O_RDONLY | require('node:fs').constants.O_NOFOLLOW | require('node:fs').constants.O_NONBLOCK)
  let grant
  try {
    const info = await handle.stat()
    if (info.ino !== grantInfo.ino || info.dev !== grantInfo.dev || info.size > 2048) throw Error('service-ipc-ownership-changed')
    const buffer = Buffer.alloc(2049)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const after = await handle.stat()
    if (bytesRead > 2048 || after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw Error('service-ipc-ownership-changed')
    grant = JSON.parse(buffer.subarray(0, bytesRead))
  } finally { await handle.close() }
  if (grant.serviceId !== serviceId || grant.revision !== revision || grant.generation !== generation || grant.v !== 1) throw Error('service-ipc-ownership-changed')
  if (socketInfo) await new Promise((resolve, reject) => {
    const socket = net.connect(endpoint)
    socket.setTimeout(500, () => { socket.destroy(); reject(Error('service-ipc-recovery-unconfirmed')) })
    socket.once('connect', () => { socket.destroy(); reject(Error('service-channel-still-live')) })
    socket.once('error', error => {
      socket.destroy()
      if (error.code === 'ECONNREFUSED') resolve()
      else reject(Error('service-ipc-recovery-unconfirmed'))
    })
  })
  if (await authorize() !== true) throw Error('service-channel-not-authorized')
  for (const [file, expected] of [[grantFile, grantInfo], [endpoint, socketInfo]]) if (expected) {
    const current = await describe(file)
    if (!current || current.ino !== expected.ino || current.dev !== expected.dev) throw Error('service-ipc-ownership-changed')
    await fs.unlink(file)
  }
  return { ok: true, reconciled: true }
}

module.exports = { listenServiceDataChannel, reconcileServiceDataChannel }
