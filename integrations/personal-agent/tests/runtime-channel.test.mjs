import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { channelRequiresToken, channelRequest } from '../src/runtime-channel.mjs'
import { SendDedupe } from '../src/alma/send-dedupe.mjs'

test('Alma send deduplication expires old receipts and evicts only the oldest at capacity', () => {
  let now = 0, writes = 0
  const cache = new SendDedupe(() => now)
  const admit = id => cache.admit({ requestId: String(id), text: 'one' }, undefined, () => Boolean(++writes))
  for (let id = 0; id <= 5000; id++) admit(id)
  admit(1)
  assert.equal(writes, 5001)
  admit(0)
  assert.equal(writes, 5002)
  now = 30 * 60 * 1000
  admit(5000)
  assert.equal(writes, 5002)
  now++
  admit(5000)
  assert.equal(writes, 5003)
})

test('named pipe overrides require a token even when resolved on a Unix host', () => {
  assert.equal(channelRequiresToken('\\\\.\\pipe\\odk-data', 'linux'), true)
  assert.equal(channelRequiresToken('tcp://127.0.0.1:17840', 'linux'), true)
  assert.equal(channelRequiresToken('/run/user/1000/odk-data.sock', 'linux'), false)
})

test('a request already aborted opens no connection', async () => {
  let connections = 0
  await assert.rejects(channelRequest({
    endpoint: '/unused.sock', payload: { v: 1, id: 'request' }, label: 'Open DeskOS Data',
    signal: AbortSignal.abort(),
    connect() { connections++; return Object.assign(new EventEmitter(), { setEncoding() {}, destroy() {} }) },
  }), /request aborted/)
  assert.equal(connections, 0)
})

test('a peer closing without a complete response fails immediately', async t => {
  for (const partial of ['', '{"v":1']) {
    await t.test(partial ? 'partial response' : 'empty response', async () => {
      const socket = Object.assign(new EventEmitter(), { setEncoding() {}, destroy() {}, write() {} })
      const response = channelRequest({ endpoint: '/fixture.sock', payload: { v: 1, id: 'request' }, label: 'Open DeskOS Data', timeoutMs: 100, connect: () => socket })
      socket.emit('data', partial)
      socket.emit('close')
      await assert.rejects(response, /closed before a complete response/)
    })
  }
})
