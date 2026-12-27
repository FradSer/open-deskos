import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { createHistoryEvidence, createHistoryIndexer, historyProjection } from '../src/history-evidence.mjs'

test('history preserves only supported Mem0 attributions in the preview and tool results', async () => {
  const date = '2026-11-19T12:00:00Z'
  const facts = ['assistant', 'user', 'PRIVATE_LABEL', undefined].map((attributed_to, index) => ({
    id: String(index), memory: 'An appointment at the clinic.', created_at: date, attributed_to,
    metadata: { odk_key: 'source', attributed_to: 'assistant', private: 'PRIVATE_METADATA' },
  }))
  const evidence = await createHistoryEvidence({ search: async () => facts }, 'Which appointment did I attend?')
  const expected = facts.map(({ memory }, index) => ({ date, text: memory, source: 'source',
    ...(index < 2 ? { attributed_to: facts[index].attributed_to } : {}) }))
  assert.deepEqual(evidence.preview, expected)
  assert.deepEqual(await evidence.search('clinic'), expected)
  const { content } = await historyProjection(evidence).read()
  assert.match(content, /each source/i)
  assert.match(content, /assistant suggestion/i)
  assert.doesNotMatch(content, /PRIVATE_/)
})

test('history charges the attribution and fact separators to the evidence budget', async () => {
  const date = '2026-11-19T12:00:00Z', source = 's'
  const size = Buffer.byteLength(JSON.stringify([{ date, text: '', source }]))
  const evidence = await createHistoryEvidence({ search: async () => [
    { id: source, created_at: date, memory: 'x'.repeat(31 * 1024 - size - 1), attributed_to: 'assistant' },
    { id: 'other', created_at: date, memory: 'smaller fact', attributed_to: 'user' },
  ] }, 'question')
  assert.deepEqual(evidence.preview.map(item => item.source), ['other'])
  const pair = [{ date, text: '測量', source }, { date, text: '', source: 'other' }]
  const text = 'x'.repeat(31 * 1024 - Buffer.byteLength(JSON.stringify(pair)))
  const boundary = await createHistoryEvidence({ search: async () => [
    { id: source, created_at: date, memory: pair[0].text },
    { id: 'other', created_at: date, memory: text },
  ] }, 'question')
  // The pair fits with a comma alone. The line break adds one byte.
  assert.deepEqual(boundary.preview, [pair[0]])
})

test('concurrent history searches cannot spend the final bytes twice', async () => {
  const date = '2026-11-19T12:00:00Z'
  function result(source, bytes) {
    const size = Buffer.byteLength(JSON.stringify([{ date, text: '', source }]))
    return [{ id: source, created_at: date, memory: 'x'.repeat(bytes - size) }]
  }
  for (const left of [0, 1, 2]) {
    const late = Promise.withResolvers()
    const evidence = await createHistoryEvidence({ search: async query => {
      if (query === 'preview') return result('preview', 31 * 1024)
      if (query === 'first') return result('first', 1024 - left)
      return late.promise
    } }, 'preview')
    const first = evidence.search('first')
    const second = evidence.search('second')
    assert.equal((await first)[0].source, 'first')
    late.resolve([])
    if (left < 2) await assert.rejects(second, /budget exhausted/)
    else assert.deepEqual(await second, [])
    assert.equal(evidence.exhausted, true)
    assert.deepEqual(evidence.collected.map(fact => fact.source), ['preview', 'first'])
  }
})

test('the Alma preview and targeted recall keep Mem0 rank ahead of observation date', async () => {
  const limits = []
  const facts = Array.from({ length: 22 }, (_, n) => ({
    id: String(n), memory: 'Measurement ' + n, created_at: new Date(Date.UTC(2026, 10, 23 - n)).toISOString(),
  }))
  const evidence = await createHistoryEvidence({ search: async (_query, { limit }) => {
    limits.push(limit)
    return facts.slice(0, limit)
  } }, 'Measurements')
  const expected = ['0', '1', '2', '3', '4']
  assert.deepEqual(evidence.preview.map(item => item.source), facts.slice(0, 16).map(item => item.id))
  assert.equal(evidence.preview[0].date, facts[0].created_at)
  assert.match((await historyProjection(evidence).read()).content, /subset/)
  await assert.rejects(evidence.search('month', undefined, 17))
  assert.deepEqual((await evidence.search('week')).map(item => item.source), expected)
  assert.equal((await evidence.search('month', undefined, 16)).length, 16)
  assert.deepEqual(limits, [16, 5, 16])
  assert.equal(evidence.exhausted, true)
})

test('history writes retry after backoff and stop retrying on shutdown', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  t.mock.method(Math, 'random', () => 0)
  const controller = new AbortController()
  const attempts = []
  const indexed = []
  const sources = [{ id: 'initial', date: '2026-11-21T00:00:00Z', messages: [] }]
  const indexer = createHistoryIndexer({
    backend: {
      enabled: true,
      scope: () => ({
        async ingest(id) {
          attempts.push(id)
          if (id === 'later' || attempts.length === 1) throw Error('Temporary failure')
          indexed.push(id)
        },
      }),
    },
    owner: 'test',
    readHistory: async () => ({ generation: 'current', sources }),
    signal: controller.signal,
  })
  t.after(async () => { controller.abort(); await indexer.close() })

  indexer.schedule()
  await setImmediate()
  assert.deepEqual(attempts, ['initial'])
  t.mock.timers.tick(59999)
  await setImmediate()
  assert.deepEqual(attempts, ['initial'])
  t.mock.timers.tick(1)
  await setImmediate()
  assert.deepEqual(indexed, ['initial'])

  sources.push({ ...sources[0], id: 'later' })
  indexer.schedule()
  await setImmediate()
  assert.deepEqual(attempts, ['initial', 'initial', 'later'])
  controller.abort()
  await indexer.close()
  t.mock.timers.tick(60000)
  await setImmediate()
  assert.deepEqual(attempts, ['initial', 'initial', 'later'])
})

test('repeated failures back off exponentially up to the retry ceiling', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  t.mock.method(Math, 'random', () => 0)
  const controller = new AbortController()
  let attempts = 0
  const indexer = createHistoryIndexer({
    backend: { enabled: true, scope: () => ({ async ingest() { attempts++; throw Error('Unavailable') } }) },
    owner: 'test',
    readHistory: async () => ({ generation: 'current', sources: [{ id: 'one', date: '2026-11-21T00:00:00Z', messages: [] }] }),
    signal: controller.signal,
  })
  t.after(async () => { controller.abort(); await indexer.close() })
  indexer.schedule()
  await setImmediate()
  for (const [index, delay] of [60000, 120000, 240000, 480000, 900000, 900000].entries()) {
    t.mock.timers.tick(delay - 1)
    indexer.schedule()
    await setImmediate()
    assert.equal(attempts, index + 1)
    t.mock.timers.tick(1)
    await setImmediate()
    assert.equal(attempts, index + 2)
  }
})
