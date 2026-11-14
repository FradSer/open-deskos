'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createServiceData } = require('../src/service-data')
const { createShellOdkData } = require('../src/odk-data')
const schema = { type: 'object', properties: { count: { type: 'number' }, positions: { type: 'array', maxItems: 2, items: { type: 'object', properties: { symbol: { type: 'string', maxLength: 8 } } } } } }
const declaration = { serviceId: 'portfolio', revision: 'a'.repeat(64), readings: [{ id: 'portfolio.holdings', label: 'Holdings', schema, home: { mode: 'optional', priority: 0, icon: 'status', fields: ['count'] } }], maxAgeMs: 1000 }
const publication = { readingId: 'portfolio.holdings', state: 'live', value: { count: 1, positions: [{ symbol: 'TEST' }] }, measuredAt: 100 }
test('one registry serves bounded external values with host provenance and expires them', async () => {
  let now = 100
  const source = createServiceData({ now: () => now })
  const authority = source.activate(declaration)
  const data = createShellOdkData({ readings: [], serviceReadings: source.readings })
  assert.equal(source.publish(authority, publication).ok, true)
  const first = await data.control.dispatch({ command: 'read', readingId: publication.readingId })
  assert.equal(first.reading.value.positions[0].symbol, 'TEST')
  assert.equal(first.reading.untrusted, true)
  assert.equal(first.reading.provenance.revision, declaration.revision)
  first.reading.value.count = 999
  assert.equal((await data.registry.read(publication.readingId)).reading.value.count, 1)
  now = 1101
  const expired = await data.registry.read(publication.readingId)
  assert.equal(expired.reading.state, 'unavailable'); assert.equal(expired.reading.value, null)
})
test('activation, rollback and disconnect revoke previous publishers and values', async () => {
  const source = createServiceData({ now: () => 100 })
  const first = source.activate(declaration)
  source.publish(first, publication)
  const data = createShellOdkData({ readings: [], serviceReadings: source.readings })
  const read = async () => { data.syncServices(); return data.registry.read(publication.readingId) }
  assert.equal((await read()).reading.state, 'live')
  const second = source.activate({ ...declaration, revision: 'b'.repeat(64) })
  assert.equal(source.publish(first, publication).ok, false)
  assert.equal((await read()).reading.value, null)
  assert.equal(source.publish(second, publication).ok, true)
  source.disconnect(second)
  assert.equal(source.publish(second, publication).ok, false)
  assert.equal((await read()).reading.state, 'unavailable')
  const rollback = source.activate(declaration)
  assert.notEqual(rollback, first); assert.equal(source.publish(first, publication).ok, false)
  source.remove('portfolio'); data.syncServices()
  assert.equal(source.publish(rollback, publication).ok, false)
  assert.deepEqual(source.readings(), [])
})
test('invalid schemas, identities and home array facts are rejected before activation', () => {
  const source = createServiceData()
  for (const entry of [
    { ...declaration.readings[0], home: { ...declaration.readings[0].home, fields: ['positions'] } },
    { ...declaration.readings[0], schema: { type: 'array', items: { type: 'number' } } },
    { ...declaration.readings[0], id: 'odk.plugins.installed' },
  ]) assert.throws(() => source.activate({ ...declaration, readings: [entry] }), /invalid/)
})
test('invalid, future and undeclared publications preserve accepted values', async () => {
  const source = createServiceData({ now: () => 100 })
  const authority = source.activate(declaration)
  source.publish(authority, publication)
  for (const candidate of [
    { ...publication, value: { count: Infinity } }, { ...publication, value: { count: 2, secret: 'leak' } },
    { ...publication, value: { positions: [{ symbol: 'x'.repeat(9) }] } },
    { ...publication, value: { positions: [{ symbol: 'A' }, { symbol: 'B' }, { symbol: 'C' }] } },
    { ...publication, measuredAt: 101 }, { ...publication, readingId: 'other' }, { ...publication, unexpected: true },
  ]) assert.equal(source.publish(authority, candidate).ok, false)
  const data = createShellOdkData({ readings: [], serviceReadings: source.readings })
  assert.equal((await data.registry.read(publication.readingId)).reading.value.count, 1)
})

test('external readings are served over the actual read-only Data channel', { skip: require('./not-ported').posixOnlyReason('unix-socket') }, async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os')
  const { listenOdkData } = require('../src/odk-data-control')
  const { connect } = require('node:net'), { once } = require('node:events')
  const source = createServiceData({ now: () => 100 })
  const authority = source.activate(declaration)
  const data = createShellOdkData({ readings: [], serviceReadings: source.readings })
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-sd-'))
  const endpoint = path.join(dir, 'data.sock')
  const server = await listenOdkData({ endpoint, control: data.control })
  t.after(async () => { await server.close(); await fs.rm(dir, { recursive: true, force: true }) })
  async function request(command) {
    const socket = connect(endpoint)
    try {
      await once(socket, 'connect')
      const reply = once(socket, 'data')
      socket.write(JSON.stringify({ v: 1, id: 'test', command, readingId: publication.readingId }) + '\n')
      return JSON.parse((await reply)[0])
    } finally { socket.destroy() }
  }
  source.publish(authority, publication)
  const first = await request('read')
  assert.equal(first.reading.value.count, 1); assert.equal(first.reading.untrusted, true)
  source.publish(authority, { ...publication, value: { count: 2 } })
  assert.equal((await request('read')).reading.value.count, 2)
  assert.equal((await request('publish')).error, 'invalid-command')
  source.disconnect(authority)
  assert.equal((await request('read')).reading.value, null)
})

test('host generation cannot be revived and captured factories cannot serve an old activation', async () => {
  const source = createServiceData({ now: () => 100 })
  const authority = source.activate({ ...declaration, generation: 'first-generation-token' })
  source.publish(authority, publication)
  const captured = source.readings()[0]
  source.activate({ ...declaration, generation: 'second-generation-token' })
  assert.deepEqual(await captured.read(), { state: 'unavailable', value: null })
  assert.throws(() => source.activate({ ...declaration, generation: 'first-generation-token' }), /invalid/)
})

test('dotted Service IDs retain revision provenance without claiming built-in identities', async () => {
  const source = createServiceData({ now: () => 100 })
  const capability = source.activate({ ...declaration, serviceId: 'odk.portfolio', readings: [{ ...declaration.readings[0], id: 'odk.portfolio.holdings' }] })
  assert.equal(source.publish(capability, { ...publication, readingId: 'odk.portfolio.holdings' }).ok, true)
  const data = createShellOdkData({ readings: [], serviceReadings: source.readings })
  const result = await data.registry.read('odk.portfolio.holdings')
  assert.equal(result.reading.provenance.serviceId, 'odk.portfolio')
  assert.equal(result.reading.value.count, 1)
})

test('transport invalidation removes previous values and requires a fresh publication', async () => {
  let now = 100
  const source = createServiceData({ now: () => now })
  const authority = source.activate(declaration)
  const data = createShellOdkData({ readings: [], serviceReadings: source.readings })
  assert.equal(source.publish(authority, publication).ok, true)
  assert.equal((await data.registry.read(publication.readingId)).reading.state, 'live')
  assert.equal(source.invalidate(authority), true)
  assert.equal((await data.registry.read(publication.readingId)).reading.value, null)
  assert.equal((await data.registry.read(publication.readingId)).reading.state, 'unavailable')
  now = 101
  assert.equal(source.publish(authority, { ...publication, measuredAt: 101, value: { count: 2 } }).ok, true)
  assert.equal((await data.registry.read(publication.readingId)).reading.value.count, 2)
  source.disconnect(authority)
  assert.equal(source.invalidate(authority), false)
  assert.equal(source.publish(authority, { ...publication, measuredAt: 101 }).ok, false)
})
