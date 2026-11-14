'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const net = require('node:net')
const { once } = require('node:events')
const { createServiceData } = require('../src/service-data')
const { createServiceQueryBroker } = require('../src/service-query-broker')
const { createOdkDataRegistry } = require('../src/odk-data-registry')
const { listenServiceDataChannel, reconcileServiceDataChannel } = require('../src/service-data-channel')

async function fixture(t) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'odk-wire-')))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const registry = createOdkDataRegistry()
  registry.register({ id: 'approved-upstream', label: 'Approved', kind: 'service', read: () => ({ state: 'live', value: { count: 2 } }) })
  const source = createServiceData()
  const broker = createServiceQueryBroker({ registry })
  const channel = await listenServiceDataChannel({ directory, serviceId: 'odk.generated', revision: 'a'.repeat(64), generation: 'generation-one-12345',
    source, queryBroker: broker, queryReadings: ['approved-upstream'], authorize: async () => true,
    readings: [{ id: 'odk.generated.count', label: 'Count', schema: { type: 'object', properties: { count: { type: 'number' } } } }] })
  t.after(() => channel.close())
  for (const reading of source.readings()) registry.register(reading)
  return { directory, registry, channel }
}

async function connect(t, channel, token) {
  const socket = net.connect(channel.endpoint)
  t.after(() => socket.destroy())
  await once(socket, 'connect')
  socket.setEncoding('utf8')
  let data = ''
  const replies = [], waiters = []
  socket.on('data', chunk => {
    data += chunk
    while (data.includes('\n')) {
      const line = data.slice(0, data.indexOf('\n'))
      data = data.slice(data.indexOf('\n') + 1)
      const result = JSON.parse(line)
      if (waiters.length) waiters.shift()(result)
      else replies.push(result)
    }
  })
  const response = () => replies.length ? Promise.resolve(replies.shift()) : new Promise(resolve => waiters.push(resolve))
  socket.write(JSON.stringify({ v: 1, token }) + '\n')
  return { socket, response, send: value => socket.write(JSON.stringify(value) + '\n') }
}

test('a dedicated actual Unix channel publishes into the same source and exposes only granted reads', async t => {
  const { directory, registry, channel } = await fixture(t)
  const grant = JSON.parse(await fs.readFile(path.join(directory, 'grant.json'), 'utf8'))
  assert.equal(grant.endpoint, '/run/odk-service/data.sock')
  assert.equal((await fs.stat(path.join(directory, 'grant.json'))).mode & 0o777, 0o600)
  const client = await connect(t, channel, grant.token)
  assert.equal((await client.response()).ok, true)
  client.send({ v: 1, id: 'publish', operation: 'publish', publication: { readingId: 'odk.generated.count', state: 'live', value: { count: 7 }, measuredAt: Date.now() } })
  assert.equal((await client.response()).ok, true)
  assert.equal((await registry.read('odk.generated.count')).reading.value.count, 7)
  client.send({ v: 1, id: 'read', operation: 'read', readingId: 'approved-upstream' })
  assert.equal((await client.response()).reading.value.count, 2)
  client.send({ v: 1, id: 'raw', operation: 'connect', url: 'tcp://unapproved.invalid:11111' })
  assert.equal((await client.response()).ok, false)
  client.send({ v: 1, id: 'private', operation: 'read', readingId: 'unapproved-private-mail' })
  assert.equal((await client.response()).ok, false)
  await channel.close()
  assert.notEqual((await registry.read('odk.generated.count')).reading.state, 'live')
  assert.equal(await fs.stat(channel.endpoint).then(() => true, () => false), false)
})

test('wrong authentication cannot publish or receive the host shared channel token', async t => {
  const { registry, channel } = await fixture(t)
  const client = await connect(t, channel, 'bad-token')
  const closed = once(client.socket, 'close')
  await closed
  assert.notEqual((await registry.read('odk.generated.count')).reading.state, 'live')
})

test('explicit IPC reconciliation preserves a live listener and refuses unowned recovery material', async t => {
  const { directory, channel } = await fixture(t)
  const identity = { directory, serviceId: 'odk.generated', revision: 'a'.repeat(64), generation: 'generation-one-12345', authorize: async () => true }
  await assert.rejects(reconcileServiceDataChannel(identity), /still-live/)
  assert.equal((await fs.stat(channel.endpoint)).isSocket(), true)
  await channel.close()
  await fs.writeFile(path.join(directory, 'grant.json'), JSON.stringify({ v: 1, ...identity, token: 'fixture' }), { mode: 0o600 })
  await assert.rejects(reconcileServiceDataChannel({ ...identity, generation: 'other-generation-123' }), /ownership/)
  assert.equal((await reconcileServiceDataChannel(identity)).reconciled, true)
  assert.equal(await fs.stat(path.join(directory, 'grant.json')).then(() => true, () => false), false)
})

test('a channel with no host authorization callback cannot create a publisher', async t => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'odk-deny-')))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const source = createServiceData(), queryBroker = createServiceQueryBroker({ registry: createOdkDataRegistry() })
  await assert.rejects(listenServiceDataChannel({ directory, source, queryBroker }), /authorized/)
  assert.equal((await fs.readdir(directory)).length, 0)
})

test('explicit recovery releases a positively identified socket left by a crashed owned publisher host', async t => {
  const { spawn } = require('node:child_process')
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'odk-stale-')))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const endpoint = path.join(directory, 'data.sock')
  const child = spawn(process.execPath, ['-e', 'const n=require("node:net"),f=require("node:fs");n.createServer(()=>{}).listen(process.argv[1],()=>{f.chmodSync(process.argv[1],0o600);process.stdout.write("ready")})', endpoint], { env: {}, stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  await once(child.stdout, 'data')
  const exited = once(child, 'exit')
  child.kill('SIGKILL')
  await exited
  const record = { v: 1, serviceId: 'odk.generated', revision: 'a'.repeat(64), generation: 'stale-generation-1234', token: 'fixture' }
  await fs.writeFile(path.join(directory, 'grant.json'), JSON.stringify(record), { mode: 0o600 })
  assert.equal((await fs.stat(endpoint)).isSocket(), true)
  assert.equal((await reconcileServiceDataChannel({ directory, ...record, authorize: async () => true })).reconciled, true)
  assert.deepEqual(await fs.readdir(directory), [])
})
