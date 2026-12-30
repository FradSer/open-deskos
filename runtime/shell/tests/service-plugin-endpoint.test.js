'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const { readOrCreateToken, writeHandshake } = require('../src/local-channel')
const { createServicePluginSocket } = require('../src/service-plugin-socket')
const { posixOnlyReason } = require('./not-ported')

async function temporaryDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-plugin-endpoint-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

/** A port nothing is using right now, so a test can state one explicitly. */
function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

/** One plugin connection: optional handshake, then the records it would push. */
// `hold` keeps the plugin's connection open, because a connection that closes is
// a reading that stops being live; the caller destroys the returned socket.
function push(endpoint, records, { token, hold = false, expectRefusal = false } = {}) {
  const target = endpoint.startsWith('tcp://')
    ? (() => { const [host, port] = endpoint.slice('tcp://'.length).split(':'); return { host, port: Number.parseInt(port, 10) } })()
    : endpoint
  return new Promise((resolve, reject) => {
    const socket = net.connect(target)
    socket.setTimeout(3000)
    socket.on('connect', () => {
      if (token !== undefined) socket.write(`${JSON.stringify({ v: 1, token })}\n`)
      for (const record of records) socket.write(`${JSON.stringify(record)}\n`)
      setTimeout(() => { if (hold) resolve(socket); else { socket.end(); resolve() } }, 250)
    })
    socket.on('timeout', () => { socket.destroy(); resolve() })
    socket.on('error', error => {
      // Authentication refusal can close TCP with a reset before queued writes drain.
      if (expectRefusal && error.code === 'ECONNRESET') resolve()
      else reject(error)
    })
  })
}

function collect() {
  const snapshots = []
  const rejections = []
  return {
    snapshots,
    rejections,
    onSnapshot: (record) => snapshots.push(record),
    onReject: (reason) => rejections.push(reason),
  }
}

async function servePlugin(t, { endpoint, token, onReject = false }) {
  const sink = collect()
  const server = createServicePluginSocket({
    endpoint,
    channelToken: token,
    services: { 'futu-poller': { revision: 'r1' } },
    onSnapshot: sink.onSnapshot,
    ...(onReject ? { onReject: sink.onReject } : {}),
    onStatus: () => {},
  })
  await server.start()
  t.after(() => server.stop())
  return sink
}

const HELLO = { v: 1, type: 'hello', service: 'futu-poller', revision: 'r1', proto: 1 }
const DATA = { v: 1, type: 'data', service: 'futu-poller', snapshot: { positions: [{ code: 'HK.00700' }], totals: {} }, updatedAt: Date.now() }

test('a tcp endpoint accepts a plugin that presents the channel token', async (t) => {
  const dir = await temporaryDir(t)
  const token = await readOrCreateToken({ stateDir: dir })
  const endpoint = `tcp://127.0.0.1:${await freePort()}`
  const sink = await servePlugin(t, { endpoint, token })

  await push(endpoint, [HELLO, DATA], { token })
  await new Promise((resolve) => setTimeout(resolve, 150))

  assert.deepEqual(sink.rejections, [])
  // The hello is answered with a status and an ack; only the data record becomes a snapshot.
  assert.equal(sink.snapshots.length, 1)
  assert.equal(sink.snapshots[0]?.snapshot.positions[0].code, 'HK.00700')
})

test('a tcp endpoint refuses a plugin that presents no token or the wrong one', async (t) => {
  const dir = await temporaryDir(t)
  const token = await readOrCreateToken({ stateDir: dir })
  const endpoint = `tcp://127.0.0.1:${await freePort()}`
  const sink = await servePlugin(t, { endpoint, token, onReject: true })

  await push(endpoint, [HELLO, DATA], { expectRefusal: true })
  await push(endpoint, [HELLO, DATA], { token: 'not-the-token', expectRefusal: true })
  await new Promise((resolve) => setTimeout(resolve, 150))

  assert.deepEqual(sink.snapshots, [], 'a plugin that cannot prove the token never reaches the protocol')
  assert.equal(sink.rejections.length, 2)
  assert.ok(sink.rejections.every((reason) => reason.includes('token')))
})

test('a tcp endpoint that is already bound is refused rather than taken over', async (t) => {
  const dir = await temporaryDir(t)
  const token = await readOrCreateToken({ stateDir: dir })
  const endpoint = `tcp://127.0.0.1:${await freePort()}`
  const options = { endpoint, channelToken: token, services: { 'futu-poller': { revision: 'r1' } }, onSnapshot: () => {} }
  const first = createServicePluginSocket(options)
  await first.start()
  t.after(() => first.stop())

  const second = createServicePluginSocket(options)
  await assert.rejects(second.start(), /in use|listening/i)
})

test('a socket endpoint still accepts the plugin that predates the token', { skip: posixOnlyReason('unix-socket') }, async (t) => {
  const dir = await temporaryDir(t)
  const token = await readOrCreateToken({ stateDir: dir })
  const endpoint = path.join(dir, 'odk', 'futu-poller.sock')
  const sink = await servePlugin(t, { endpoint, token })

  // The reference host's running poller sends no handshake: ownership is what
  // authenticates it there, and that must not change.
  await push(endpoint, [HELLO, DATA])
  await new Promise((resolve) => setTimeout(resolve, 150))

  assert.equal(sink.snapshots.some((record) => record.snapshot), true)
})

test('a socket endpoint is created private, unlike the world-readable socket it replaces', { skip: posixOnlyReason('posix-modes') }, async (t) => {
  const dir = await temporaryDir(t)
  const token = await readOrCreateToken({ stateDir: dir })
  const endpoint = path.join(dir, 'odk', 'futu-poller.sock')
  const server = createServicePluginSocket({ endpoint, channelToken: token, services: { 'futu-poller': { revision: 'r1' } }, onSnapshot: () => {} })
  await server.start()
  t.after(() => server.stop())

  const socket = await fs.stat(endpoint)
  assert.equal(socket.mode & 0o777, 0o600)
  const directory = await fs.stat(path.dirname(endpoint))
  assert.equal(directory.mode & 0o777, 0o700)
})

test('an endpoint that is not a path, a pipe, or tcp is refused with a reason', async (t) => {
  const dir = await temporaryDir(t)
  const token = await readOrCreateToken({ stateDir: dir })
  const server = createServicePluginSocket({ endpoint: 'udp://127.0.0.1:9999', channelToken: token, services: {}, onSnapshot: () => {} })

  await assert.rejects(server.start(), /endpoint/i)
})

async function futuChannel(t, now) {
  const { createFutuSource } = require('../src/futu-source')
  const dir = await temporaryDir(t)
  const windows = process.platform === 'win32'
  const channelToken = windows ? await readOrCreateToken({ stateDir: dir }) : ''
  const service = 'futu-poller'
  const endpoint = windows ? '\\\\.\\pipe\\odk-futu-' + crypto.randomUUID() : path.join(dir, 'futu-poller.sock')
  const declaration = { revision: 'r1', endpoint }
  let updated, socket
  const source = createFutuSource({
    stateDir: dir, channelToken, now,
    services: () => ({ [service]: declaration }),
    onUpdate: () => updated?.resolve(source.snapshot(service)),
  })
  await source.start()
  t.after(async () => { socket.destroy(); await source.stop() })
  const send = record => socket.write(`${JSON.stringify({ v: 1, service, ...record })}\n`)
  const read = record => {
    updated = Promise.withResolvers()
    send(record)
    return updated.promise
  }
  const connect = () => {
    socket = net.connect(declaration.endpoint)
    socket.resume()
    if (windows) writeHandshake(socket, channelToken)
    send({ ...HELLO, revision: declaration.revision })
  }
  const disconnect = () => new Promise(resolve => {
    socket.once('close', resolve)
    socket.end()
  })
  connect()
  return { source, declaration, connect, disconnect, read, snapshot: () => source.snapshot(service) }
}

const reading = updatedAt => ({ type: 'data', snapshot: { ...DATA.snapshot, updatedAt } })

test('an OpenD rejection clears the live reading until a fresh snapshot arrives', { timeout: 15000 }, async t => {
  const { STALE_MS } = require('../src/futu-source')
  let now = 1000
  const { read, snapshot } = await futuChannel(t, () => now)
  // PollLoop timestamps the snapshot before the transport adds the envelope.
  const data = reading(now)
  assert.equal((await read(data)).state, 'live')
  const message = 'OpenD client handshake rejected'
  now += 100
  const failed = await read({ type: 'error', code: 'gateway-incompatible', message })
  assert.equal(failed.state, 'unavailable')
  assert.equal(failed.error, message)
  assert.equal(failed.snapshot, undefined)
  now += 100
  assert.deepEqual(await read(data), failed)
  assert.deepEqual(await read(reading(data.snapshot.updatedAt - 1)), failed)
  now += STALE_MS + 1
  const earlier = reading(now - STALE_MS - 1)
  const delayed = await read(earlier)
  assert.equal(delayed.state, 'unavailable')
  assert.equal(delayed.error, 'stale snapshot')
  assert.equal(delayed.updatedAt, earlier.snapshot.updatedAt)
  assert.deepEqual(delayed.snapshot, earlier.snapshot)
  assert.equal((await read(reading(now))).state, 'live')
  const future = reading(now + 3600000)
  assert.equal((await read(future)).state, 'live')
  now += STALE_MS + 1
  assert.equal(snapshot().error, 'stale snapshot')
  assert.equal((await read(future)).error, 'stale snapshot')
  assert.equal((await read(reading(now))).state, 'live')
})

for (const interruption of ['error', 'disconnect']) {
  test('a clock correction cannot replay readings after ' + interruption, { timeout: 15000 }, async t => {
    let now = 1000
    const { read, connect, disconnect } = await futuChannel(t, () => now)
    const initial = reading(now)
    const fast = reading(now + 3600000)
    const error = { type: 'error', code: 'gateway-incompatible' }
    assert.equal((await read(initial)).state, 'live')
    assert.equal((await read(fast)).updatedAt, fast.snapshot.updatedAt)
    if (interruption === 'disconnect') {
      await disconnect()
      connect()
    } else await read(error)
    now += 100
    assert.equal((await read(initial)).state, 'unavailable')
    assert.equal((await read(reading(now))).state, 'live')
  })
}

test('a clock correction cannot revive fast readings when local time catches up', { timeout: 15000 }, async t => {
  let now = 1000
  const { read } = await futuChannel(t, () => now)
  const ahead = [reading(now + 3600000), reading(now + 3660000)]
  for (const fast of ahead) assert.equal((await read(fast)).updatedAt, fast.snapshot.updatedAt)
  now += 100
  assert.equal((await read(reading(now))).updatedAt, now)
  for (const fast of ahead) {
    const failed = await read({ type: 'error', code: 'gateway-incompatible' })
    assert.deepEqual(await read(fast), failed)
    now = fast.snapshot.updatedAt + 1
    assert.deepEqual(await read(fast), failed)
    assert.equal((await read(reading(now))).state, 'live')
  }
})

for (const change of ['revision', 'endpoint']) {
  test('a changed service ' + change + ' requires a new measurement', { timeout: 15000 }, async t => {
    let now = 1000
    const { declaration, source, snapshot, connect, disconnect, read } = await futuChannel(t, () => now)
    const previous = reading(now)
    assert.equal((await read(previous)).state, 'live')
    if (change === 'revision') declaration.revision = 'r2'
    else {
      const original = declaration.endpoint
      declaration.endpoint = 'unresolved.sock' // No runtime directory for bare names.
      assert.equal(snapshot().state, 'syncing')
      declaration.endpoint = original + '2'
    }
    assert.equal(snapshot().state, 'syncing')
    await disconnect()
    await source.refreshServices()
    connect()
    assert.equal((await read(previous)).state, 'syncing')
    now += 100
    assert.equal((await read(reading(now))).state, 'live')
  })
}

test('the declared service timestamp takes precedence and malformed times are not published', async t => {
  const dir = await temporaryDir(t)
  const token = await readOrCreateToken({ stateDir: dir })
  const endpoint = `tcp://127.0.0.1:${await freePort()}`
  const sink = await servePlugin(t, { endpoint, token })
  await push(endpoint, [
    HELLO, { ...DATA, updatedAt: 42, snapshot: { updatedAt: 1 } },
    { ...DATA, updatedAt: -1 }, { ...DATA, updatedAt: 1.5 },
    { ...DATA, updatedAt: 8_640_000_000_000_000 },
    { ...DATA, updatedAt: 8_640_000_000_000_001 },
    { ...DATA, updatedAt: undefined, snapshot: { updatedAt: Number.MAX_SAFE_INTEGER } },
    { ...DATA, updatedAt: undefined, snapshot: { updatedAt: 'invalid' } },
  ], { token })
  assert.deepEqual(sink.snapshots.map(record => record.updatedAt), [42, 8_640_000_000_000_000])
})

test('a declared tcp endpoint carries a plugin snapshot all the way to the source', async (t) => {
  const { createFutuSource } = require('../src/futu-source')
  const dir = await temporaryDir(t)
  const token = await readOrCreateToken({ stateDir: dir })
  const endpoint = `tcp://127.0.0.1:${await freePort()}`
  // Exactly what an installed app declares, so the same app works on either host.
  const source = createFutuSource({
    runtimeDir: '',
    stateDir: dir,
    channelToken: token,
    services: () => ({ 'futu-poller': { revision: 'r1', endpoint } }),
  })
  await source.start()
  t.after(() => source.stop())

  assert.equal(source.snapshot('futu-poller').state, 'syncing')
  const plugin = await push(endpoint, [HELLO, DATA], { token, hold: true })
  await new Promise((resolve) => setTimeout(resolve, 200))

  const snapshot = source.snapshot('futu-poller')
  assert.equal(snapshot.state, 'live')
  assert.equal(snapshot.snapshot.positions[0].code, 'HK.00700')
  plugin.destroy()
})

test('a declared endpoint wins over the historical socket field', () => {
  const { resolveEndpoint } = require('../src/futu-source')

  // What counts as an absolute path is the platform's rule, not this test's.
  const absolute = path.join(path.sep, 'run', 'user', '1000', 'odk', 'futu-poller.sock')
  assert.equal(resolveEndpoint({ endpoint: 'tcp://127.0.0.1:8790', socket: '/run/ignored.sock' }, '/run'), 'tcp://127.0.0.1:8790')
  assert.equal(resolveEndpoint({ socket: absolute }, '/run'), absolute)
  assert.equal(resolveEndpoint({ socket: 'futu-poller.sock' }, path.join(path.sep, 'run', 'odk')), path.join(path.sep, 'run', 'odk', 'futu-poller.sock'))
  assert.equal(resolveEndpoint({ socket: '\\\\.\\pipe\\odk-futu' }, '/run'), '\\\\.\\pipe\\odk-futu')
  assert.equal(resolveEndpoint({}, '/run'), null)
})
