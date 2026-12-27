import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateWithinDeadline } from '../src/alma/isolated-generation.mjs'

for (const stop of ['timeout', 'owner']) test('the ' + stop + ' cancels a pending temporary session before any model call', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const controller = new AbortController()
  const opening = Promise.withResolvers()
  let creating, calls = 0, disposals = 0
  const pending = generateWithinDeadline({
    signal: controller.signal, timeoutMs: 1000,
    create: signal => { creating = signal; return opening.promise },
    prompt: async () => { calls++; return '{}' },
  }, {})
  const done = assert.rejects(pending, { code: stop === 'timeout' ? 'generation_timeout' : 'generation_cancelled' })
  if (stop === 'timeout') t.mock.timers.tick(1000)
  else controller.abort()
  await done
  opening.resolve({ dispose() { disposals++ } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(creating?.aborted, true)
  assert.equal(calls, 0)
  assert.equal(disposals, 1)
})

for (const stage of ['serialize', 'correction']) test('a stop during ' + stage + ' prevents the next model call', async () => {
  const controller = new AbortController()
  let calls = 0, disposals = 0
  const diagnostics = []
  await assert.rejects(generateWithinDeadline({
    signal: controller.signal,
    create: async () => ({ abort: async () => {}, dispose() { disposals++ } }),
    onDiagnostic: item => diagnostics.push(item),
    serialize: input => { if (stage === 'serialize') controller.abort(); return JSON.stringify(input) },
    prompt: async () => { calls++; return 'invalid' },
    formatCorrection: () => { controller.abort(); return 'Return JSON.' },
  }, {}), { code: 'generation_cancelled' })
  assert.equal(calls, stage === 'serialize' ? 0 : 1)
  assert.equal(disposals, 1)
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].cancelled, true)
})

test('timeout and owner stop in the same tick cannot abort a provider twice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const controller = new AbortController()
  const prompted = Promise.withResolvers()
  const diagnostics = []
  let aborts = 0
  const result = generateWithinDeadline({
    signal: controller.signal, timeoutMs: 1000,
    create: async () => ({ abort: async () => { aborts++ }, dispose() {} }),
    prompt: async () => { prompted.resolve(); return new Promise(() => {}) },
    onDiagnostic: item => diagnostics.push(item),
  }, {})
  const done = assert.rejects(result, { code: 'generation_timeout' })
  await prompted.promise
  t.mock.timers.tick(1000)
  controller.abort()
  await done
  assert.equal(aborts, 1)
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].timedOut, true)
  assert.equal(diagnostics[0].cancelled, false)
})
