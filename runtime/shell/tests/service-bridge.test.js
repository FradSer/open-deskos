'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { PassThrough } = require('node:stream')
const { setImmediate: settle } = require('node:timers/promises')
const { createServiceBridge } = require('../src/service-bridge')

function fixture(t, options = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  const records = []
  output.on('data', data => records.push(JSON.parse(data.toString())))
  const bridge = createServiceBridge({ input, output, ...options })
  t.after(() => bridge.close())
  const write = (id, method, args = []) => input.write(JSON.stringify({ id, method, args }) + '\n')
  const ready = () => {
    bridge.ready()
    assert.deepEqual(records.shift(), { event: 'ready', args: [] })
  }
  return { bridge, input, output, write, ready, records }
}

test('the bridge accepts UTF-8 split at any byte and keeps request ordering independent', async t => {
  const { bridge, input, records, ready, write } = fixture(t)
  let resume
  const pending = new Promise(resolve => { resume = resolve })
  bridge.ipc.handle('odk-echo', (client, text) => {
    assert.equal(bridge.isClient(client), true)
    return text
  })
  bridge.ipc.handle('odk-wait', () => pending)
  bridge.send('ignored-during-startup')
  ready()
  write(3, 'odk-wait')
  for (const byte of Buffer.from('{"id":4,"method":"odk-echo","args":["像素风"]}\n')) input.write(Buffer.from([byte]))
  await settle()
  assert.deepEqual(records, [{ id: 4, result: '像素风' }])
  resume('later')
  await settle()
  assert.deepEqual(records.at(-1), { id: 3, result: 'later' })
  bridge.send('odk-update', { status: 'live' })
  assert.deepEqual(records.at(-1), { event: 'odk-update', args: [{ status: 'live' }] })
  bridge.ipc.removeHandler('odk-echo')
  write(5, 'odk-echo')
  await settle()
  assert.deepEqual(records.at(-1), { id: 5, error: 'method-unavailable' })
})

test('invalid requests do not reach a provider or disclose private failures', async t => {
  const { bridge, input, records, ready, write } = fixture(t, { maxBytes: 120 })
  const calls = []
  bridge.ipc.handle('odk-method', (_client, arg) => {
    calls.push(arg)
    if (arg === 'fail') throw Error('PRIVATE_STACK_DETAIL')
    if (arg === 'large') return 'x'.repeat(121)
    return arg
  })
  ready()
  input.write('{"id":10,')
  input.write('"method":"odk-method","args":["' + 'x'.repeat(120))
  input.write('"]}\n')
  input.write('not-json\n')
  input.write('{"id":11,"method":"odk-method","args":[],"sender":"not a client"}\n')
  write(-1, 'odk-method')
  write(12, 'odk-method', {})
  write(13, 'odk-method', ['fail'])
  write(14, 'odk-method', ['large'])
  write(15, 'odk-method', ['ok'])
  await settle()
  assert.deepEqual(calls, ['fail', 'large', 'ok'])
  assert.ok(records.some(record => record.event === 'error'))
  assert.deepEqual(records.find(record => record.id === 13), { id: 13, error: 'method-failed' })
  assert.deepEqual(records.find(record => record.id === 14), { id: 14, error: 'response-too-large' })
  assert.deepEqual(records.find(record => record.id === 15), { id: 15, result: 'ok' })
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE_STACK_DETAIL/)
})

test('bounded concurrency rejects duplicate work and disconnect revokes peer identity', async t => {
  const { bridge, input, records, ready, write } = fixture(t, { maxPending: 1 })
  let client, resume
  let calls = 0
  bridge.ipc.handle('odk-operation', peer => {
    client = peer
    calls++
    return new Promise(resolve => { resume = resolve })
  })
  ready()
  write(1, 'odk-operation')
  write(1, 'odk-operation')
  write(2, 'odk-operation')
  await settle()
  assert.equal(calls, 1)
  assert.equal(bridge.isClient(client), true)
  assert.ok(records.some(record => record.event === 'error'))
  assert.deepEqual(records.find(record => record.id === 2), { id: 2, error: 'busy' })
  input.end()
  await settle()
  assert.equal(bridge.signal.aborted, true)
  assert.equal(bridge.isClient(client), false)
  resume(true)
  await settle()
  assert.equal(records.some(record => record.id === 1), false)
})

test('losing the output pipe cancels the service before input ends', async t => {
  const { bridge, input, output, ready } = fixture(t)
  ready()
  output.destroy(new Error('pipe closed'))
  await settle()
  assert.equal(bridge.signal.aborted, true)
  assert.equal(input.readableEnded, false)
  assert.ok(input.isPaused())
  input.destroy()
})

test('built-in and replacement holdings pass through the same public projection', async t => {
  const f = fixture(t)
  const snapshot = { totals: { plRatio: .0123, marketVal: 1240000 }, positions: [{ code: 'US.TEST', price: '42.50', qty: 2, dayRatio: -.0234 }] }
  f.bridge.ipc.handle('odk-futu-holdings', () => ({ state: 'live', snapshot }))
  f.ready()
  f.write(1, 'odk-futu-holdings')
  await settle()
  assert.deepEqual(f.records[0].result, {
    state:'live', todayRatio: .0123, summary: { hasHoldings: true, mixedCurrencies: false, todayDirection: 'up' },
    positions: [{ code: 'US.TEST', price: 42.5, dayRatio: -.0234, todayDirection: 'down' }],
  })
})
