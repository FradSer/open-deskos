'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const { createRequire } = require('node:module')
const systemFile = path.resolve(__dirname, '../src/user-app-system.js')
const systemRequire = createRequire(systemFile)

function fixture({ pendingListener = false, closeFailures = 0, pendingClose = false, handlerFailures = 0, realStoreConsumers = false } = {}) {
  const handlers = new Map()
  const cleanups = []
  const removals = new Map()
  let closed = 0
  let release
  let waiting = false
  let stopping = false
  let storesCreated = 0, verifiersCreated = 0
  let releaseClose
  const closeGate = pendingClose ? new Promise(resolve => { releaseClose = resolve }) : Promise.resolve()
  const gate = pendingListener ? new Promise(resolve => { release = resolve }) : Promise.resolve()
  const host = { stateDir: '/fixture', platform: 'linux', provisionsUserAppControl: true, endpoint: () => '/fixture/control.sock' }
  const store = { list: async () => [], getContent: async () => ({ ok: false }) }
  const modules = {
    './user-app-api': require('../src/user-app-api'),
    './user-app-store': { createUserAppStore: () => { storesCreated++; return store } },
    './user-app-verifier': { createUserAppVerifier: () => { verifiersCreated++; return { verify: () => true, close: async () => {} } } },
    './user-app-control': { createUserAppControl: realStoreConsumers ? require('../src/user-app-control').createUserAppControl : () => ({ dispatch: () => ({ ok: true }) }), listenUserAppControl: async () => { waiting = true; await gate; return { close: async () => {
      closed++
      await closeGate
      if (closed <= closeFailures) throw Error('listener close failed')
    } } } },
    './platform': { resolveShellHost: () => host },
    './local-channel': { readOrCreateToken: async () => 'fixture-token' },
  }
  const module = { exports: {} }
  vm.runInNewContext(fs.readFileSync(systemFile, 'utf8'), { module, require: id => modules[id] || systemRequire(id), process: { env: {} }, console, URL })
  const start = (options = {}) => module.exports.startUserAppSystem({ broadcast() {}, ipc: { handle: (id, handler) => handlers.set(id, handler), removeHandler: id => {
    removals.set(id, (removals.get(id) || 0) + 1)
    if (id === 'odk-user-apps-publish' && removals.get(id) <= handlerFailures) throw Error('handler release failed')
    handlers.delete(id)
  } }, isStopping: () => stopping, onCleanup: fn => cleanups.push(fn), ...options })
  return { start, handlers, cleanups, removals, storesCreated: () => storesCreated, verifiersCreated: () => verifiersCreated, closed: () => closed,
    waiting: () => waiting, cancel: () => { stopping = true }, release: () => release?.(), releaseClose: () => releaseClose?.() }
}

test('installed package runtime releases IPC handlers and the listener through its owner', async () => {
  const f = fixture()
  await f.start()
  const channels = ['odk-user-apps-mount', 'odk-user-apps-unmount', 'odk-user-apps-device', 'odk-user-apps-dispatch', 'odk-user-apps-list', 'odk-user-apps-api', 'odk-user-apps-publish', 'odk-user-apps-read-data'].sort()
  assert.deepEqual([...f.handlers.keys()].sort(), channels)
  assert.equal(f.cleanups.length, 1)
  await f.cleanups[0]()
  await f.cleanups[0]()
  assert.equal(f.handlers.size, 0)
  assert.deepEqual([...f.removals.keys()].sort(), channels)
  assert.ok([...f.removals.values()].every(count => count === 1))
  assert.equal(f.closed(), 1)
})

test('a cancelled package runtime closes a listener that finishes startup later', async () => {
  const f = fixture({ pendingListener: true })
  const starting = f.start()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.waiting(), true)
  assert.equal(f.cleanups.length, 1)
  f.cancel()
  const cleaning = f.cleanups[0]()
  let finished = false
  void cleaning.then(() => { finished = true })
  await new Promise(setImmediate)
  assert.equal(finished, false)
  f.release()
  await starting
  await cleaning
  assert.equal(f.closed(), 1)
  assert.equal(f.handlers.size, 0)
})

test('failed IPC removal remains owned while successful handlers release only once', async () => {
  const f = fixture({ handlerFailures: 1 })
  await f.start()
  await assert.rejects(f.cleanups[0](), /cleanup failed/)
  assert.deepEqual([...f.handlers.keys()], ['odk-user-apps-publish'])
  await f.cleanups[0]()
  assert.equal(f.handlers.size, 0)
  assert.equal(f.removals.get('odk-user-apps-publish'), 2)
  assert.equal(f.removals.get('odk-user-apps-list'), 1)
  assert.equal(f.removals.get('odk-user-apps-dispatch'), 1)
  assert.equal(f.removals.get('odk-user-apps-device'), 1)
  assert.equal(f.closed(), 1)
})

test('runtime cleanup retries failed listeners without replaying successful release', async () => {
  const f = fixture({ closeFailures: 1 })
  await f.start()
  await assert.rejects(f.cleanups[0](), /cleanup failed/)
  assert.equal(f.handlers.size, 0)
  await f.cleanups[0]()
  assert.equal(f.closed(), 2)
  await f.cleanups[0]()
  assert.equal(f.closed(), 2)
})

test('concurrent cleanup calls drain one listener close operation', async () => {
  const f = fixture({ pendingClose: true })
  await f.start()
  const first = f.cleanups[0]()
  const second = f.cleanups[0]()
  let finished = false
  void second.then(() => { finished = true })
  await new Promise(setImmediate)
  assert.equal(f.closed(), 1)
  assert.equal(finished, false)
  f.releaseClose()
  await Promise.all([first, second])
})

test('cancelled startup retains a late listener whose first close fails', async () => {
  const f = fixture({ pendingListener: true, closeFailures: 1 })
  const starting = f.start()
  await new Promise(setImmediate)
  f.cancel()
  f.release()
  await assert.rejects(starting, /cleanup failed/)
  await f.cleanups[0]()
  assert.equal(f.closed(), 2)
})

test('Plugin Host retains installed-runtime dependencies until cleanup retry succeeds', async () => {
  const { createPluginHost } = require('../src/plugin-host')
  const { createDeskRuntimePlugins, DESK_PORTS } = require('../src/plugins/desk-runtime')
  const f = fixture({ closeFailures: 1 })
  const host = createPluginHost({ capabilities: { 'desk.user-apps': {
    start: options => f.start(options), options: {}, smokeMode: false, isStopping: () => false,
  } } })
  let released = 0
  host.register({ manifest: { schemaVersion: 1, id: 'odk.test.catalog', name: 'Catalog', version: '1.0.0', kind: 'service', host: 'shell-service',
    provides: [{ interface: DESK_PORTS.catalog }], requires: [], permissions: [] },
  create: () => ({ ports: { [DESK_PORTS.catalog]: { list: async () => [] } } }) })
  host.register({ manifest: { schemaVersion: 1, id: 'odk.test.data', name: 'Data', version: '1.0.0', kind: 'service', host: 'shell-service',
    provides: [{ interface: DESK_PORTS.data }], requires: [], permissions: [] }, create() {
    return { ports: { [DESK_PORTS.data]: { async syncPackages() {} } }, stop() { released++ } }
  } })
  host.register(createDeskRuntimePlugins().find(plugin => plugin.manifest.id === 'odk.system.user-apps'))
  await host.start()
  assert.equal(f.storesCreated(), 0)
  assert.equal(f.verifiersCreated(), 0)
  await host.stop()
  assert.equal(host.list().find(plugin => plugin.manifest.id === 'odk.system.user-apps').state, 'cleanup-failed')
  assert.equal(host.list().find(plugin => plugin.manifest.id === 'odk.test.data').state, 'cleanup-blocked')
  assert.equal(released, 0)
  await assert.rejects(host.start(), /still owns resources/)
  await host.stop()
  assert.equal(f.closed(), 2)
  assert.equal(released, 1)
  await host.start()
  await host.stop()
  assert.equal(f.closed(), 3)
})

test('installed runtime uses an injected catalog for public consumers without default reconstruction', async () => {
  const f = fixture({ realStoreConsumers: true })
  const apps = [{ id: 'chosen', revision: 'a'.repeat(32) }]
  let removed = 0
  const store = {
    async list() { return apps },
    async remove(id) { assert.equal(id, 'chosen'); removed++; return { ok: true } },
    async getContent(id) { assert.equal(id, 'chosen'); return { ok: true, app: apps[0], html: '<p>Selected content</p>' } },
  }
  await f.start({ store })
  try {
    const listed = await f.handlers.get('odk-user-apps-list')()
    assert.equal(listed.apps, apps)
    assert.equal((await f.handlers.get('odk-user-apps-dispatch')(null, { command: 'remove', appId: 'chosen' })).ok, true)
    assert.equal(removed, 1)
    const mount = await f.handlers.get('odk-user-apps-mount')({}, { appId: 'chosen', revision: apps[0].revision, frameToken: 'fixture' })
    assert.match(mount.html, /Selected content/)
    assert.equal(f.storesCreated(), 0)
    assert.equal(f.verifiersCreated(), 0)
  } finally { await f.cleanups[0]() }
})

test('runtime release waits for selected catalog verification without closing its owner', async () => {
  const f = fixture()
  let release, finished = false, waits = 0
  const gate = new Promise(resolve => { release = resolve })
  const store = { waitForVerification() { waits++; return gate } }
  await f.start({ store })
  const cleaning = f.cleanups[0]().then(() => { finished = true })
  await new Promise(resolve => setImmediate(resolve))
  const finishedEarly = finished
  release()
  await cleaning
  assert.equal(finishedEarly, false)
  assert.equal(waits, 1)
  assert.equal(f.verifiersCreated(), 0)
})

test('Service data IPC authenticates active frames and reloads private grants without disrupting concurrent reads', async () => {
  const f = fixture()
  const revision = 'a'.repeat(32), readingId = 'portfolio.holdings', appId = 'portfolio-ui'
  const event = {}
  let grants = [{ appId, revision, readings: [readingId] }], reads = 0, release
  const store = { list: async () => [], getContent: async () => ({ ok: true, html: '<p>Portfolio</p>', app: { id: appId, revision, dataReads: [readingId] } }) }
  await f.start({ store, dataGrants: async () => grants,
    odkData: { registry: { read: async id => { reads++; if (release) await release.gate; return { ok: true, reading: { id, state: 'live', value: { count: reads } } } } } } })
  const dispatch = f.handlers.get('odk-user-apps-read-data')
  assert.equal(typeof dispatch, 'function')
  const request = { appId, revision, readingId, frameToken: 'frame-token' }
  assert.equal((await f.handlers.get('odk-user-apps-mount')(event, request)).ok, true)
  assert.equal((await dispatch({}, request)).ok, false)
  assert.equal((await dispatch(event, { ...request, frameToken: 'forged' })).ok, false)
  const concurrent = await Promise.all([dispatch(event, request), dispatch(event, request)])
  assert.ok(concurrent.every(result => result.ok)); assert.equal(reads, 2)
  let resolveOld
  grants = new Promise(done => { resolveOld = done })
  const oldAuthorization = dispatch(event, request)
  await new Promise(setImmediate)
  grants = []
  assert.equal((await dispatch(event, request)).ok, false)
  resolveOld([{ appId, revision, readings: [readingId] }])
  assert.equal((await oldAuthorization).ok, false)
  assert.equal(reads, 2, 'late old authorization cannot restore a revoked grant')
  grants = [{ appId, revision, readings: [readingId] }]
  let resolve
  release = { gate: new Promise(done => { resolve = done }) }
  const pending = dispatch(event, request)
  await new Promise(setImmediate)
  grants = []; resolve()
  assert.equal((await pending).ok, false)
  grants = [{ appId, revision, readings: [readingId] }]
  release = { gate: new Promise(done => { resolve = done }) }
  const lateFrame = dispatch(event, request)
  await new Promise(setImmediate)
  await f.handlers.get('odk-user-apps-unmount')(event, request)
  resolve()
  assert.equal((await lateFrame).ok, false)
  assert.equal((await dispatch(event, request)).ok, false)
  request.frameToken = 'replacement'
  assert.equal((await f.handlers.get('odk-user-apps-mount')(event, request)).ok, true)
  release = { gate: new Promise(done => { resolve = done }) }
  const lateStop = dispatch(event, request)
  await new Promise(setImmediate)
  let cleaned = false
  const closing = f.cleanups[0]().then(() => { cleaned = true })
  await new Promise(setImmediate)
  assert.equal(cleaned, false)
  resolve()
  assert.equal((await lateStop).ok, false)
  await closing
})
