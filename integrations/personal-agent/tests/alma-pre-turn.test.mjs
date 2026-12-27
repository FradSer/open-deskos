import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capAnalysis, runTurnAnalyses, gateChosenTools } from '../src/alma/pre-turn.mjs'
import { applyTurnContext, packageReference, placePackageContexts } from '../src/alma/turn-context.mjs'

test('once blocks reappear after a compaction and never strip owner text or mutate the journal', () => {
  const versions = ['A', 'A', 'B', 'B', 'A']
  const suffix = 'Personal Agent request:\n' + packageReference('owner') + 'example'
  const history = versions.map(v => ({ role: 'user', content: packageReference(v) + suffix }))
  const projected = placePackageContexts(history)
  assert.deepEqual(projected.map(m => m.content === suffix), [false, true, false, true, false])
  assert.equal(placePackageContexts(history.slice(1))[0].content, packageReference('A') + suffix)
  assert.equal(history[1].content, packageReference('A') + suffix)
  const saved = { role: 'user', content: [{ type: 'image', data: 'image' }] }
  const view = { ...saved }
  applyTurnContext(view, { memory: 'private', dynamic: 'current' })
  assert.deepEqual(view.content, [{ type: 'text', text: '[Context: current]\n\nprivate' }, ...saved.content])
  assert.equal(saved.content.length, 1)
})

test('parallel analysis sections preserve declaration order and stop late broadcasts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = [], progress = []
  const notes = Promise.withResolvers()
  const result = runTurnAnalyses({
    memory: { run: async (live, signal) => {
      started.push('memory')
      await notes.promise
      assert.equal(signal.aborted, true)
      if (live()) progress.push('late')
      return 'expired notes'
    } },
    disabled: undefined,
    experience: { run: async () => { started.push('experience'); return 'experience' } },
    failure: { run: () => { throw Error('private') }, fallback: 'empty' },
  })
  assert.deepEqual(started, ['memory', 'experience'])
  await Promise.resolve()
  t.mock.timers.tick(30_000)
  const grouped = await result
  assert.deepEqual(Object.keys(grouped), ['memory', 'experience', 'failure'])
  assert.deepEqual(grouped, { memory: '', experience: 'experience', failure: 'empty' })
  notes.resolve()
  await Promise.resolve()
  assert.deepEqual(progress, [])
})

test('cancelling an analysis closes progress before notifying the provider', async () => {
  const parent = new AbortController()
  let notified
  const result = capAnalysis((live, signal) => {
    signal.addEventListener('abort', () => { notified = { live: live(), reason: signal.reason } })
    return new Promise(() => {})
  }, 10000, parent.signal)
  parent.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.deepEqual(notified, { live: false, reason: parent.signal.reason })
})

test('a chosen catalog drops old, missing, discovered and prototype keys', () => {
  const tools = new Map([['ToolSearch', 0], ['Read', 1], ['Edit', 2], ['codemode', 3]])
  const { activeTools, catalog } = gateChosenTools(tools, ['Edit', 'Read', 'ToolSearch'], ['Read', 'codemode', 'ToolSearch', 'constructor'])
  assert.deepEqual(activeTools, ['Read', 'codemode'])
  assert.deepEqual([...catalog], [['Read', 1], ['codemode', 3]])
  assert.equal(gateChosenTools(tools, [...tools.keys()], []).catalog.size, 0)
})

test('memory retrieval can finish after the Alma rewrite deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const result = runTurnAnalyses(Object.fromEntries(['notes', 'experience'].map(key => [key, {
    run: () => new Promise(resolve => setTimeout(() => resolve(key), 5_500)),
  }])))
  t.mock.timers.tick(5_500)
  assert.deepEqual(await result, { notes: 'notes', experience: 'experience' })
})

test('Alma uses the local date, weekday and fractional UTC offset for the reminder', async t => {
  const previous = process.env.TZ
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous })
  const { dateReminder } = await import('../src/alma/turn-context.mjs')
  const instant = new Date('2026-12-27T19:31:09Z')
  process.env.TZ = 'Asia/Kathmandu'
  assert.match(dateReminder(instant), /Authoritative Local DateTime: 2026-12-28 01:16:09 \(Monday, UTC\+5:45\)/)
  process.env.TZ = 'America/New_York'
  assert.match(dateReminder(instant), /2026-12-27 14:31:09 \(Sunday, UTC-5\)/)
})
