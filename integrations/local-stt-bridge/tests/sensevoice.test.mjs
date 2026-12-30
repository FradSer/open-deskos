import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { createBridge } from '../scripts/sensevoice.mjs'

const wav = Buffer.from(
  '524946462800000057415645666d74201000000001000100803e0000007d00000200100064617461040000000080ff7f', 'hex')

async function fixture(t, recognize, observe) {
  const server = createBridge(recognize)
  if (observe) server.on('request', observe)
  t.after(() => server.close())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const health = await fetch(url + '/health')
  assert.deepEqual(await health.json(), { status: 'ok' })
  return async (fields = {}, audio = wav, signal) => {
    const body = new FormData()
    body.append('file', new Blob([audio], { type: 'audio/wav' }), 'audio.wav')
    for (const [key, value] of Object.entries({ translate: 'false', ...fields })) body.append(key, value)
    return fetch(url + '/inference', { method: 'POST', body, signal, headers: { Authorization: 'Bearer unused' } })
  }
}

test('the local recognizer receives mono PCM and returns its original words', async t => {
  const post = await fixture(t, samples => {
    assert.deepEqual([...samples], [-1, 32767 / 32768])
    return 'The original words. 保留原文。'
  })
  assert.deepEqual(await (await post()).json(), { text: 'The original words. 保留原文。' })
})

test('unsupported settings and malformed recordings never reach inference', async t => {
  let calls = 0
  const post = await fixture(t, () => { ++calls; return 'unreachable' })
  for (const fields of [{ prompt: 'vocabulary' }, { translate: 'true' }, { language: 'fr' }]) {
    assert.equal((await post(fields)).status, 400)
  }
  for (const audio of [wav.subarray(0, -1), Buffer.alloc(44), Buffer.from(wav).fill(0, 24, 28)]) {
    assert.equal((await post({}, audio)).status, 400)
  }
  assert.equal((await post({}, Buffer.alloc(2 ** 21))).status, 413)
  assert.equal(calls, 0)
})

test('each request selects a language without changing the default', async t => {
  const post = await fixture(t, (_audio, language) => language)
  for (const language of ['zh', 'en', 'auto', 'ja', 'ko', 'yue', undefined]) {
    const response = await post(language ? { language } : {})
    assert.deepEqual(await response.json(), { text: language ?? 'auto' })
  }
})

test('WAV validation checks the complete recording while allowing metadata', async t => {
  let calls = 0
  const post = await fixture(t, () => { ++calls; return 'ok' })
  const append = chunk => {
    const copy = Buffer.concat([wav, chunk])
    copy.writeUInt32LE(copy.length - 8, 4)
    return copy
  }
  const byteRate = Buffer.from(wav)
  byteRate.writeUInt32LE(1, 28)
  const alignment = Buffer.from(wav)
  alignment.writeUInt16LE(7, 32)
  for (const audio of [byteRate, alignment, append(Buffer.from('fmt ')), append(wav.subarray(12, 36)), append(wav.subarray(36))]) {
    assert.equal((await post({}, audio)).status, 400)
  }
  assert.equal((await post({}, append(Buffer.from('4a554e4b010000000000', 'hex')))).status, 200)
  assert.equal(calls, 1)
})

test('abandoned requests cannot fill an unbounded audio queue', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  let received, closed, calls = 0
  const post = await fixture(t, async () => {
    ++calls
    started.resolve()
    await release.promise
    return 'ok'
  }, (req, res) => {
    if (!received) return
    req.once('end', received.resolve)
    res.once('close', closed.resolve)
  })
  const first = post()
  await started.promise
  try {
    for (let i = 0; i < 3; ++i) {
      received = Promise.withResolvers()
      closed = Promise.withResolvers()
      const client = new AbortController()
      const waiting = post({}, wav, client.signal)
      await received.promise
      client.abort()
      await assert.rejects(waiting, { name: 'AbortError' })
      await closed.promise
      assert.equal(calls, 1)
    }
    assert.equal((await post()).status, 503)
  } finally {
    release.resolve()
    await first
  }
  assert.equal((await post()).status, 200)
  assert.equal(calls, 2)
})
