import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { createHistoryIndexer } from '../src/history-evidence.mjs'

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
