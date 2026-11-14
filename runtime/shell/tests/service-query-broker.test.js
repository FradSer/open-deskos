'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createServiceQueryBroker } = require('../src/service-query-broker')
const { createOdkDataRegistry } = require('../src/odk-data-registry')
const { createFutuServiceReadings } = require('../src/plugins/readings/futu')

const ID = 'futu-poller'
const grant = (broker, fields = {}) => broker.grant({
  serviceId: 'odk.generated.worker', revision: 'a'.repeat(64), generation: 'generation-1', readings: [ID], ...fields,
})
const request = { operation: 'read', readingId: ID }
const reading = value => ({ ok: true, reading: { id: ID, label: 'Holdings', kind: 'service', state: 'live', value } })
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

test('a named capability reads the explicitly granted current Futu reading without a broker cache', async () => {
  const registry = createOdkDataRegistry()
  let reads = 0
  const positions = [{ code: 'US.DEMO', price: 35.5, qty: 72, dayRatio: -0.06 }]
  const source = { snapshot: () => ({
    state: 'live', updatedAt: 1700000000000, snapshot: { positions, totals: { plRatio: ++reads === 1 ? -0.012 : 0.01, marketVal: 2556 } },
  }) }
  registry.register(createFutuServiceReadings(source, { [ID]: 'Holdings' })[0])
  const broker = createServiceQueryBroker({ registry })
  const capability = grant(broker)
  assert.equal(Object.isFrozen(capability), true)
  assert.equal(reads, 0, 'granting authority must not contact the source')
  const first = await broker.read(capability, request)
  assert.equal(first.ok, true)
  assert.equal(first.reading.value.todayChangePercent, -1.2)
  assert.equal(first.reading.value.positions[0].symbol, 'US.DEMO')
  assert.equal((await broker.read(capability, request)).reading.value.todayChangePercent, 1)
  assert.equal(reads, 2)
  broker.close()
})

test('a guessed or serialized capability never authorizes source work', async () => {
  let calls = 0
  const broker = createServiceQueryBroker({ registry: { read: async () => { calls++; return reading({}) } } })
  const capability = grant(broker)
  for (const copy of [{}, JSON.parse(JSON.stringify(capability)), null]) {
    assert.equal((await broker.read(copy, request)).ok, false)
  }
  assert.equal(calls, 0)
  broker.close()
})

test('read scope and exact request shape reject mutation, raw access, and forced refresh', async () => {
  let calls = 0
  const broker = createServiceQueryBroker({ registry: { read: async () => { calls++; return reading({}) } } })
  const capability = grant(broker)
  for (const attempted of [
    { operation: 'read', readingId: 'private-mail' },
    { operation: 'place_order', readingId: ID },
    { operation: 'connect', url: 'tcp://nas:11111' },
    { ...request, url: 'https://example.invalid' },
    { ...request, forceRefresh: true },
    { ...request, serviceId: 'odk.other' },
    ['read', ID], null,
  ]) assert.equal((await broker.read(capability, attempted)).ok, false)
  assert.equal(calls, 0)
  broker.close()
})

test('replacing a service generation fences pending and old capability results', async () => {
  const source = deferred()
  const broker = createServiceQueryBroker({ registry: { read: () => source.promise }, timeoutMs: 1000 })
  const old = grant(broker)
  const pending = broker.read(old, request)
  const current = grant(broker, { generation: 'generation-2' })
  assert.deepEqual(await pending, { ok: false, error: 'capability-revoked' })
  source.resolve(reading({ old: true }))
  assert.equal((await broker.read(old, request)).ok, false)
  assert.equal((await broker.read(current, request)).ok, true)
  broker.close()
})

test('revoke and close release callers while an underlying source is still pending', async () => {
  const broker = createServiceQueryBroker({ registry: { read: () => new Promise(() => {}) }, timeoutMs: 1000 })
  const capability = grant(broker)
  const pending = broker.read(capability, request)
  assert.equal(broker.revoke(capability), true)
  assert.deepEqual(await pending, { ok: false, error: 'capability-revoked' })
  const another = grant(broker, { generation: 'generation-2' })
  const pendingClose = broker.read(another, request)
  broker.close()
  assert.equal((await pendingClose).ok, false)
  assert.equal((await broker.read(another, request)).ok, false)
  assert.throws(() => grant(broker), /broker-closed/)
})

test('a timed-out source keeps its concurrency slots until its actual work settles', async () => {
  const pending = []
  let calls = 0
  const broker = createServiceQueryBroker({ registry: { read: () => { calls++; const item = deferred(); pending.push(item); return item.promise } }, timeoutMs: 10 })
  const capability = grant(broker)
  const first = broker.read(capability, request)
  const second = broker.read(capability, request)
  assert.deepEqual(await broker.read(capability, request), { ok: false, error: 'broker-busy' })
  assert.equal((await first).error, 'reading-timeout')
  assert.equal((await second).error, 'reading-timeout')
  assert.equal((await broker.read(capability, request)).error, 'broker-busy')
  assert.equal(calls, 2, 'timeouts must not permit an unbounded retry queue')
  pending.forEach(item => item.resolve(reading({})))
  await new Promise(resolve => setImmediate(resolve))
  const next = broker.read(capability, request)
  assert.equal(calls, 3)
  pending[2].resolve(reading({ current: true }))
  assert.equal((await next).ok, true)
  broker.close()
})

test('one hanging source does not consume another service per-service allowance', async () => {
  const source = deferred()
  const broker = createServiceQueryBroker({ registry: { read: id => id === ID ? source.promise
    : Promise.resolve({ ok: true, reading: { id, state: 'live', value: { healthy: true } } }) }, timeoutMs: 10 })
  const capability = grant(broker)
  await Promise.all([broker.read(capability, request), broker.read(capability, request)])
  const other = grant(broker, { serviceId: 'odk.other.worker', readings: ['weather-source'] })
  assert.equal((await broker.read(other, { operation: 'read', readingId: 'weather-source' })).ok, true)
  source.resolve(reading({}))
  broker.close()
})

test('rate limits restrict dispatch without caching source values', async () => {
  let now = 1000
  let calls = 0
  const broker = createServiceQueryBroker({ registry: { read: async () => { calls++; return reading({}) } }, now: () => now })
  const capability = grant(broker)
  for (let count = 0; count < 120; count++) assert.equal((await broker.read(capability, request)).ok, true)
  assert.deepEqual(await broker.read(capability, request), { ok: false, error: 'rate-limited' })
  assert.equal(calls, 120)
  now += 60000
  assert.equal((await broker.read(capability, request)).ok, true)
  assert.equal(calls, 121)
  broker.close()
})

test('responses are detached, bounded, and never relay exception text', async () => {
  let output = reading({ count: 1 })
  const broker = createServiceQueryBroker({ registry: { read: async () => output } })
  const capability = grant(broker)
  const first = await broker.read(capability, request)
  first.reading.value.count = 2
  assert.equal(output.reading.value.count, 1)
  output = reading({ huge: 'a'.repeat(64 * 1024) })
  assert.deepEqual(await broker.read(capability, request), { ok: false, error: 'reading-too-large' })
  output = reading({})
  output.reading.id = 'private-mail'
  assert.equal((await broker.read(capability, request)).ok, false)
  output = { ok: false, error: 'secret=never-show' }
  assert.deepEqual(await broker.read(capability, request), { ok: false, error: 'reading-unavailable' })
  broker.close()
  const rejecting = createServiceQueryBroker({ registry: { read: () => { throw Error('secret=never-show') } } })
  assert.deepEqual(await rejecting.read(grant(rejecting), request), { ok: false, error: 'reading-unavailable' })
  rejecting.close()
})

test('host grant validation rejects ambiguous identities and duplicate reading scopes', () => {
  const broker = createServiceQueryBroker({ registry: { read: async () => reading({}) } })
  for (const fields of [{ readings: [ID, ID] }, { readings: ['../escape'] }, { readings: [] },
    { generation: '' }, { revision: 'mutable' }, { serviceId: '../host' }, { secret: 'not-a-grant-field' }]) {
    assert.throws(() => grant(broker, fields), /invalid-query-grant/)
  }
  broker.close()
})

test('aggregate concurrency limits remain reserved across timed-out generations', async () => {
  const source = deferred()
  let calls = 0
  const broker = createServiceQueryBroker({ registry: { read: () => { calls++; return source.promise } }, timeoutMs: 10 })
  const requests = []
  for (let index = 0; index < 8; index++) {
    const capability = grant(broker, { serviceId: `odk.worker${index}` })
    requests.push(broker.read(capability, request), broker.read(capability, request))
  }
  await Promise.all(requests)
  assert.equal(calls, 16)
  const next = grant(broker, { serviceId: 'odk.worker9' })
  assert.deepEqual(await broker.read(next, request), { ok: false, error: 'broker-busy' })
  assert.equal(calls, 16)
  source.resolve(reading({}))
  broker.close()
})

test('revocation during dispatch does not leave a caller waiting for its source', async () => {
  let capability, broker
  broker = createServiceQueryBroker({ registry: { read: () => {
    broker.revoke(capability)
    return new Promise(() => {})
  } }, timeoutMs: 1000 })
  capability = grant(broker)
  assert.deepEqual(await broker.read(capability, request), { ok: false, error: 'capability-revoked' })
  broker.close()
})

test('non-JSON source values are refused instead of silently becoming null or partial data', async () => {
  const cyclic = {}; cyclic.self = cyclic
  const sparse = new Array(2); sparse[1] = 1
  for (const value of [{ value: NaN }, { value: undefined }, { value: Infinity }, cyclic, sparse]) {
    const broker = createServiceQueryBroker({ registry: { read: async () => reading(value) } })
    assert.deepEqual(await broker.read(grant(broker), request), { ok: false, error: 'invalid-reading' })
    broker.close()
  }
})
