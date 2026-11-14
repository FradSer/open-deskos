'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, writeFile, chmod, rename, symlink, rm } = require('node:fs/promises')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { createUserAppData, loadFutuDisplayGrants, parseDataReads } = require('../src/user-app-data')
const { FUTU_DISPLAY_READING, projectFutuDisplay } = require('../src/plugins/readings/futu')
const revision = 'a'.repeat(32), readingId = 'portfolio.holdings'
test('the Futu display reading uses its own exact grant and a bounded projection', async () => {
  const app = { id: 'portfolio-ui', revision, dataReads: [FUTU_DISPLAY_READING] }
  const reading = { state: 'live', updatedAt: 10, snapshot: { totals: { plRatio: 0.0193, cash: 5000 }, positions: [
    { code: 'US.AAPL', currency: 'USD', price: 224.78, dayRatio: 0.0132, qty: 99 },
    { code: 'US.GOOGL', currency: 'USD', price: 178.52, dayRatio: -0.0247 },
    { code: 'US.MSFT', currency: 'USD', price: 428.61, dayRatio: -0.0063 },
    { code: 'US.NVDA', currency: 'USD', price: 143.86, dayRatio: 0.031 },
  ] } }
  let registryReads = 0
  const bridge = createUserAppData({ store: { getContent: async () => ({ ok: true, app }) },
    registry: { read: () => { registryReads++ } }, readFutuDisplay: () => projectFutuDisplay(reading) })
  bridge.setGrants({ appId: app.id, revision, readings: app.dataReads })
  assert.equal((await bridge.read(app.id, revision, FUTU_DISPLAY_READING)).error, 'data-not-granted')
  bridge.replaceFutuDisplayGrants([{ appId: app.id, revision }])
  const current = await bridge.read(app.id, revision, FUTU_DISPLAY_READING)
  assert.deepEqual(current.reading.value, { todayRatio: 0.0193, positions: [
    { symbol: 'AAPL', currency: 'USD', price: 224.78, dayRatio: 0.0132 },
    { symbol: 'GOOGL', currency: 'USD', price: 178.52, dayRatio: -0.0247 },
    { symbol: 'MSFT', currency: 'USD', price: 428.61, dayRatio: -0.0063 },
  ] })
  reading.snapshot.positions[0].currency = 'HKD'
  const mixed = (await bridge.read(app.id, revision, FUTU_DISPLAY_READING)).reading.value
  assert.equal(mixed.todayRatio, null)
  assert.equal(mixed.positions[0].currency, 'HKD')
  app.data = { fields: { privateValue: { type: 'number' } } }
  assert.equal((await bridge.read(app.id, revision, FUTU_DISPLAY_READING)).error, 'private-display-publication-conflict')
  delete app.data
  reading.state = 'unavailable'
  assert.equal((await bridge.read(app.id, revision, FUTU_DISPLAY_READING)).reading.value, null)
  bridge.replaceFutuDisplayGrants([])
  assert.equal((await bridge.read(app.id, revision, FUTU_DISPLAY_READING)).error, 'data-not-granted')
  assert.equal(registryReads, 0)
})

test('the Futu grant loader refuses shared and linked files', { skip: process.platform === 'win32' }, async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'odk-futu-grants-'))
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const file = join(stateDir, 'futu-display-grants.json')
  const grants = [{ appId: 'portfolio-ui', revision }]
  await assert.rejects(loadFutuDisplayGrants(file))
  await writeFile(file, JSON.stringify({ schemaVersion: 1, grants }), { mode: 0o600 })
  assert.deepEqual(await loadFutuDisplayGrants(file), grants)
  await chmod(file, 0o644)
  await assert.rejects(loadFutuDisplayGrants(file), /invalid-data-grants/)
  await chmod(file, 0o600)
  await rename(file, file + '.target')
  await symlink(file + '.target', file)
  await assert.rejects(loadFutuDisplayGrants(file), /invalid-data-grants/)
})
test('only declared and privately granted revisions read the selected registry', async () => {
  let app = { id: 'portfolio-ui', revision, dataReads: [readingId] }, reads = 0
  const bridge = createUserAppData({ store: { getContent: async () => ({ ok: true, app }) }, registry: { read: async id => { reads++; return { ok: true, reading: { id, state: 'live', value: { count: reads } } } } } })
  assert.equal((await bridge.read(app.id, revision, readingId)).error, 'data-not-granted')
  bridge.setGrants({ appId: app.id, revision, readings: [readingId] })
  assert.equal((await bridge.read(app.id, revision, readingId)).reading.value.count, 1)
  assert.equal((await bridge.read(app.id, revision, readingId)).reading.value.count, 2)
  assert.equal((await bridge.read(app.id, revision, 'other')).ok, false)
  app = { ...app, api: { public: { url: 'https://example.com/' } } }
  assert.equal((await bridge.read(app.id, revision, readingId)).error, 'private-data-public-api-conflict')
  assert.equal(reads, 2); assert.throws(() => parseDataReads([readingId, readingId]), /invalid/)
})
test('revocation, replacement and closure refuse in-flight data', async () => {
  for (const change of ['revoke', 'revision', 'close']) {
    let app = { id: 'portfolio-ui', revision, dataReads: [readingId] }, release
    const bridge = createUserAppData({ store: { getContent: async () => ({ ok: true, app }) }, registry: { read: () => new Promise(resolve => { release = resolve }) } })
    bridge.setGrants({ appId: app.id, revision, readings: [readingId] })
    const pending = bridge.read(app.id, revision, readingId)
    await new Promise(resolve => setImmediate(resolve))
    if (change === 'revoke') bridge.revoke(app.id)
    if (change === 'revision') app = { ...app, revision: 'b'.repeat(32) }
    if (change === 'close') bridge.close()
    release({ ok: true, reading: { id: readingId, state: 'live', value: { private: true } } })
    assert.equal((await pending).ok, false, change)
  }
})

test('the served opaque SDK authenticates read results, limits requests and settles on close', async () => {
  const vm = require('node:vm'), { buildUserAppDocument, USER_APP_CSP } = require('../src/user-app-content')
  const listeners = new Map(), posted = []
  const scope = { document: { documentElement: { dataset: {}, style: { setProperty() {} } }, readyState: 'complete' }, addEventListener(type, handler) { const list = listeners.get(type) || []; list.push(handler); listeners.set(type, list) } }
  scope.parent = { postMessage: message => posted.push(message) }
  const html = buildUserAppDocument('<body>private data</body>', { token: 'fixture-token' })
  const handshake = html.match(/<script>\/\* Open DeskOS user-app readiness handshake \*\/([\s\S]*?)<\/script>/)[1]
  vm.runInNewContext(handshake, { window: scope, document: scope.document, parent: scope.parent, setTimeout, clearTimeout, AbortController })
  assert.match(USER_APP_CSP, /connect-src 'none'/)
  assert.equal(scope.odkPackageData.publish({ label: 'legacy' }), true)
  const pending = scope.odkPackageData.read(readingId)
  const request = posted.at(-1)
  assert.equal(request.type, 'odk-user-app-data-read'); assert.equal(request.readingId, readingId)
  const result = { ok: true, reading: { value: { count: 1 } } }
  const reply = { type: 'odk-user-app-data-result', token: 'fixture-token', requestId: request.requestId, result }
  for (const handler of listeners.get('message')) handler({ source: {}, data: reply })
  for (const handler of listeners.get('message')) handler({ source: scope.parent, data: { ...reply, token: 'forged' } })
  for (const handler of listeners.get('message')) handler({ source: scope.parent, data: reply })
  assert.deepEqual(await pending, result)
  const requests = Array.from({ length: 8 }, () => scope.odkPackageData.read(readingId))
  assert.equal((await scope.odkPackageData.read(readingId)).error, 'invalid-data-request')
  for (const handler of listeners.get('pagehide')) handler({})
  for (const request of requests) assert.equal((await request).error, 'frame-closed')
  assert.equal((await scope.odkPackageData.read(readingId)).error, 'frame-closed')
})

test('slow sources time out and device send declarations cannot export private data', async () => {
  const app = { id: 'portfolio-ui', revision, dataReads: [readingId] }
  const bridge = createUserAppData({ store: { getContent: async () => ({ ok: true, app }) }, registry: { read: () => new Promise(() => {}) }, timeoutMs: 5 })
  bridge.setGrants({ appId: app.id, revision, readings: [readingId] })
  assert.equal((await bridge.read(app.id, revision, readingId)).error, 'data-timeout')
  app.devices = { send: ['02:11:22:33:44:55'] }
  assert.equal((await bridge.read(app.id, revision, readingId)).error, 'private-data-device-send-conflict')
})

test('the host bounds reads even when a frame bypasses SDK limits', async () => {
  const app = { id: 'portfolio-ui', revision, dataReads: [readingId] }
  const bridge = createUserAppData({ store: { getContent: async () => ({ ok: true, app }) }, registry: { read: () => new Promise(() => {}) }, timeoutMs: 5 })
  bridge.setGrants({ appId: app.id, revision, readings: [readingId] })
  const pending = Array.from({ length: 8 }, () => bridge.read(app.id, revision, readingId))
  assert.equal((await bridge.read(app.id, revision, readingId)).error, 'data-busy')
  await Promise.all(pending)
  bridge.close()
  assert.equal((await bridge.read(app.id, revision, readingId)).error, 'runtime-stopped')
})

test('the deadline includes catalog authorization and refuses its late continuation', async () => {
  let release, reads = 0
  const bridge = createUserAppData({ store: { getContent: () => new Promise(resolve => { release = resolve }) }, registry: { read: () => { reads++; return { ok: true } } }, timeoutMs: 5 })
  bridge.setGrants({ appId: 'portfolio-ui', revision, readings: [readingId] })
  assert.equal((await bridge.read('portfolio-ui', revision, readingId)).error, 'data-timeout')
  release({ ok: true, app: { id: 'portfolio-ui', revision, dataReads: [readingId] } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads, 0)
})
