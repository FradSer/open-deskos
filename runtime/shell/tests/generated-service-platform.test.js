'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { once } = require('node:events')
const { createOdkDataRegistry } = require('../src/odk-data-registry')
const { createGeneratedServicePlatform } = require('../src/generated-service-platform')

test('an approved portfolio publishes only directions and availability and loses access on revocation', {
  skip: require('./not-ported').posixOnlyReason('unix-socket'),
}, async t => {
  // macOS can assign a TMPDIR that exceeds the Unix socket limit once the generation is appended.
  const root = await fs.realpath(await fs.mkdtemp('/tmp/odk-platform-'))
  let platform, socket
  t.after(async () => {
    socket?.destroy()
    try { await platform?.close() } finally { await fs.rm(root, { recursive: true, force: true }) }
  })
  const ipcDirectory = path.join(root, 'generation-1234567890')
  const endpoint = path.join(ipcDirectory, 'data.sock')
  assert.ok(Buffer.byteLength(endpoint) < 104)
  await fs.mkdir(ipcDirectory, { mode: 0o700 })
  const configFile = path.join(root, 'generated.json')
  const record = { serviceId: 'odk.portfolio', revision: 'a'.repeat(64), generation: 'generation-1234567890', ipcDirectory,
    readings: [{
      id: 'odk.portfolio.holdings', label: 'Holdings',
      schema: { type: 'object', properties: { todayDirection: { type: 'string', maxLength: 20 },
        hasHoldings: { type: 'boolean' }, mixedCurrencies: { type: 'boolean' }, count: { type: 'number' } } },
      home: { mode: 'optional', priority: 0, icon: 'portfolio', fields: ['todayDirection'] },
    }], queryReadings: [] }
  const config = { schemaVersion: 1, services: [record], grants: [{ appId: 'portfolio-widget', revision: 'b'.repeat(32), readings: ['odk.portfolio.holdings'] }] }
  await fs.writeFile(configFile, JSON.stringify(config), { mode: 0o600 })
  const registry = createOdkDataRegistry()
  let approved = true
  platform = createGeneratedServicePlatform({ registry, configFile, authorize: async () => approved })
  await platform.refresh()
  assert.equal((await platform.dataGrants()).length, 1)
  const grant = JSON.parse(await fs.readFile(path.join(ipcDirectory, 'grant.json')))
  socket = net.connect(endpoint)
  await once(socket, 'connect')
  socket.write(JSON.stringify({ v: 1, token: grant.token }) + '\n')
  await once(socket, 'data')
  const publish = async value => {
    socket.write(JSON.stringify({ v: 1, id: 'one', operation: 'publish',
      publication: { readingId: 'odk.portfolio.holdings', state: 'live', value, measuredAt: Date.now() },
    }) + '\n')
    const [response] = await once(socket, 'data')
    return JSON.parse(response)
  }
  const availability = { hasHoldings: true, mixedCurrencies: false }
  const summary = { ...availability, todayDirection: 'down' }
  assert.equal((await publish({ count: 11 })).ok, false)
  assert.equal((await registry.read('odk.portfolio.holdings')).reading.state, 'unavailable')
  assert.equal((await publish(summary)).ok, true)
  for (const value of [{ ...summary, count: 11 }, { ...summary, todayDirection: '-9.8%' },
    { ...summary, mixedCurrencies: true }, { ...summary, positions: [{ price: 14.25 }] }]) {
    assert.equal((await publish(value)).error, 'invalid-service-publication')
    assert.deepEqual((await registry.read('odk.portfolio.holdings')).reading.value, summary)
  }
  const mixed = { ...availability, mixedCurrencies: true }
  assert.equal((await publish(mixed)).ok, true)
  assert.deepEqual((await registry.read('odk.portfolio.holdings')).reading.value, mixed)
  approved = false
  assert.equal((await registry.read('odk.portfolio.holdings')).reading.value, null)
  assert.deepEqual(await platform.dataGrants(), [])
  await platform.refresh()
  assert.notEqual((await registry.read('odk.portfolio.holdings')).reading?.state, 'live')
})

test('missing, unsafe, or malformed selection never grants data or overwrites another registry owner', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'odk-platform-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const registry = createOdkDataRegistry()
  registry.register({ id: 'built-in', label: 'Built in', kind: 'service', read: () => ({ state: 'live', value: { count: 1 } }) })
  const configFile = path.join(root, 'generated.json')
  const platform = createGeneratedServicePlatform({ registry, configFile, authorize: async () => true })
  t.after(() => platform.close())
  await platform.refresh()
  assert.deepEqual(await platform.dataGrants(), [])
  await fs.writeFile(configFile, '{"schemaVersion":1,"services":[],"grants":[{"appId":"mail","revision":"' + 'a'.repeat(32) + '","readings":["built-in"]}]}', { mode: 0o644 })
  await platform.refresh()
  assert.deepEqual(await platform.dataGrants(), [])
  assert.equal((await registry.read('built-in')).reading.value.count, 1)
})
