import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HomeBriefing, validateHomeBriefing } from '../src/home-briefing.mjs'
import { PersonalAgentService } from '../src/service.mjs'
import { statusFrames } from '../src/socket.mjs'
import { compileHomeSelection, homeFactVariables, generateHomeSelection, resolveHomeTemplate } from '../src/home-template.mjs'

const reading = (value = 2) => ({ id: 'odk.tile.pi-sessions', label: 'Pi Sessions', kind: 'tile', state: 'live', updatedAt: 1000, value: { count: value } })
const selectFacts = (readings, ...sources) => compileHomeSelection({ items: [{ sources }] }, homeFactVariables(readings))

test('Overview rejects generated prose even when a visible source and icon are supplied', async t => {
  const text = '999 sessions are visible.'
  for (const segments of [undefined, [{ text, icon: 'sessions' }]]) {
    const frames = [], failures = []
    const home = new HomeBriefing({ list: async () => [reading()], read: async () => reading(),
      generate: async () => ({ items: [{ text, readingIds: [reading().id], ...(segments && { segments }) }] }),
      onFailure: failure => failures.push(failure), publish: frame => frames.push(frame) })
    t.after(() => home.close())
    await home.refresh()
    assert.equal(home.frame.state, 'error')
    assert.deepEqual(home.frame.items, [])
    assert.equal(home.frame.generatedAt, 0)
    assert.equal(failures[0].kind, 'invalid_model_output')
    assert.doesNotMatch(JSON.stringify(frames), /999 sessions/)
  }
})

test('Overview statement validation rejects citations without segments', () => {
  assert.throws(() => validateHomeBriefing({ items: [{ text: 'Two sessions.', readingIds: [reading().id] }] }, [reading()]), /Invalid home template/)
})

test('Overview confirms bound values even when a source changes without a push', async t => {
  let count = 2, calls = 0
  const home = new HomeBriefing({ list: async () => [reading()], read: async () => reading(count),
    generate: async ({ readings }) => {
      calls++
      count = 9
      return selectFacts(readings, 0)
    }, publish() {} })
  t.after(() => home.close())
  await home.refresh()
  assert.equal(home.frame.state, 'live')
  assert.match(home.frame.items[0].text, /9/)
  assert.doesNotMatch(home.frame.items[0].text, /2|{{/)
  assert.equal(calls, 1)
})

test('Alma rechecks catalog eligibility before reading a withdrawn source', async t => {
  let lists = 0, reads = 0
  const home = new HomeBriefing({
    list: async () => {
      if (++lists > 1) return []
      home.invalidate()
      return [reading()]
    },
    read: async () => { reads++; return reading() },
    generate: async () => assert.fail('No eligible source'),
    publish() {}
  })
  t.after(() => home.close())
  await home.refresh()
  assert.equal(reads, 0)
  assert.equal(lists, 2)
  assert.equal(home.frame.state, 'empty')
  assert.equal(home.frame.coverage.totalSources, 0)
})

test('Alma discards a second invalidated catalog before passing readings to the model', async t => {
  let reads = 0, hidden = false
  const requests = [], frames = []
  const home = new HomeBriefing({
    now: () => 1000,
    list: async () => hidden ? [] : [reading()],
    read: async () => {
      if (++reads === 2) hidden = true
      if (reads <= 2) home.invalidate()
      return reading(reads <= 2 ? 777 : 5)
    },
    generate: async ({ readings }) => { requests.push(readings); return selectFacts(readings, 0) },
    publish: frame => frames.push(frame)
  })
  t.after(() => home.close())
  await home.refresh()
  assert.deepEqual(requests, [])
  assert.deepEqual(home.frame.items, [])
  assert.equal(home.frame.generatedAt, 0)
  hidden = false
  await home.refresh()
  assert.equal(requests.length, 1)
  assert.equal(home.frame.items[0].text, 'Count is 5.')
  assert.doesNotMatch(JSON.stringify({ requests, frames }), /777/)
})

test('Alma discards superseded source measurements while a selection is pending', async t => {
  const selecting = Promise.withResolvers(), finish = Promise.withResolvers()
  let now = 1000, calls = 0, hidden = false
  const frames = []
  const home = new HomeBriefing({
    now: () => now,
    list: async () => hidden ? [] : [reading()],
    read: async () => {
      if (calls === 2) { hidden = true; home.invalidate(); return reading(777) }
      return reading()
    },
    generate: async ({ readings }) => {
      if (++calls === 2) { selecting.resolve(); await finish.promise }
      return selectFacts(readings, 0)
    },
    publish: frame => frames.push(frame)
  })
  t.after(() => { finish.resolve(); home.close() })
  await home.refresh()
  now += 15 * 60000
  const pending = home.refresh()
  await selecting.promise
  assert.equal(home.refresh(), pending)
  await new Promise(setImmediate)
  finish.resolve()
  await pending
  assert.doesNotMatch(JSON.stringify(frames), /Count is 777/)
  assert.deepEqual(home.frame.items, [])
  assert.equal(home.frame.coverage.totalSources, 0)
  assert.equal(calls, 2)
})

test('excluded sources are never read, counted, passed to generation or retained on failure', async t => {
  const sources = [reading(), { ...reading(), id: 'odk.tile.weread', label: 'WeRead' },
    { ...reading(), id: 'odk.tile.weread.latest', label: 'Latest book' }]
  const frames = [], readIds = []
  let generatedInput
  const home = new HomeBriefing({
    preferences: { version: 1, mustShow: [], privateSources: [], excludedSources: ['odk.tile.weread'] },
    list: async () => sources, read: async id => { readIds.push(id); return sources.find(source => source.id === id) },
    generate: async input => {
      generatedInput = input
      throw Error('Fixture generation failure')
    }, publish: frame => frames.push(frame) })
  t.after(() => home.close())
  await home.refresh()
  assert.deepEqual(generatedInput.readings.map(source => source.id), [reading().id])
  assert.ok(!Object.hasOwn(generatedInput, 'variables'))
  assert.doesNotMatch(JSON.stringify({ readings: generatedInput.readings, previous: generatedInput.previous }), /WeRead|weread/)
  assert.deepEqual([...new Set(readIds)], [reading().id])
  assert.equal(home.frame.coverage.totalSources, 1)
  assert.equal(home.frame.omittedSources, 0)
  assert.doesNotMatch(JSON.stringify(frames), /WeRead|weread/)
  assert.equal(home.frame.state, 'error')
})

test('continuous source pushes refresh current facts within one second without another selection', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 })
  let count = 2, calls = 0
  const home = new HomeBriefing({ list: async () => [reading(count)], read: async () => reading(count),
    generate: async ({ readings }) => { calls++; return compileHomeSelection({ items: [{ sources: [0] }] }, homeFactVariables(readings)) }, publish() {} })
  t.after(() => home.close())
  home.start(); await home.pending
  for (let i = 0; i < 4; i++) {
    count++
    home.invalidate()
    t.mock.timers.tick(250)
    await new Promise(setImmediate)
  }
  await home.pending
  assert.match(home.frame.items[0].text, /6/)
  assert.equal(calls, 1)
})

test('Overview replaces an earlier selection with a successful empty response', async t => {
  let now = 1234, calls = 0, value = 1
  const home = new HomeBriefing({ now: () => now, list: async () => [reading(value)],
    read: async () => reading(value), generate: async ({ readings }) => ++calls === 1
      ? compileHomeSelection({ items: [{ sources: [0] }] }, homeFactVariables(readings)) : { items: [] }, publish() {} })
  t.after(() => home.close())
  await home.refresh()
  assert.equal(home.frame.items.length, 1)
  now += 15 * 60000
  await home.refresh()
  const selectedAt = now
  now += 1000
  value++
  await home.refresh()
  assert.equal(calls, 2)
  assert.equal(home.frame.state, 'empty')
  assert.equal(home.frame.generatedAt, selectedAt)
  assert.deepEqual(home.frame.items, [])
})

test('an empty Overview catalog cannot claim a generation time or restore a hidden fact', async t => {
  let now = 1234, calls = 0, sources = []
  const home = new HomeBriefing({ now: () => now, list: async () => sources, read: async () => reading(),
    generate: async ({ readings }) => { calls++; return selectFacts(readings, 0) }, publish() {} })
  t.after(() => home.close())
  await home.refresh()
  assert.equal(calls, 0)
  assert.equal(home.frame.generatedAt, 0)
  sources = [reading()]
  await home.refresh()
  assert.equal(home.frame.generatedAt, now)
  assert.equal(home.frame.items.length, 1)
  sources[0].home = { mode: 'hidden' }
  for (const next of [sources, [], [reading()]]) {
    sources = next
    now += 1000
    await home.refresh()
    assert.equal(calls, 1)
    assert.deepEqual(home.frame.items, [])
    assert.equal(home.frame.generatedAt, 0)
  }
})

test('Pi activity bursts update selected identities without another model call inside fifteen minutes', async t => {
  let now = 1000, calls = 0
  let task = { taskId: 'build', name: 'Build', state: 'running', activity: 'Starting' }
  const source = () => ({ id: 'pi', label: 'Pi', state: 'live', value: { sessions: [task] },
    home: { mode: 'optional', priority: 0, icon: 'sessions', fields: ['sessions'] } })
  const frames = []
  const home = new HomeBriefing({ now: () => now, list: async () => [source()], read: async () => source(),
    generate: async ({ readings }) => {
      calls++
      const facts = homeFactVariables(readings)
      return compileHomeSelection({ items: [{ sources: [facts.findIndex(fact => fact.factId.endsWith(':sessions.0.state'))] }] }, facts)
    }, publish: frame => frames.push(frame) })
  t.after(() => home.close())
  await home.refresh()
  for (let i = 1; i <= 30; i++) {
    now = 1000 + i * 5000
    task = { ...task, activity: `Progress ${i}`, ...(i === 30 ? { state: 'finished' } : {}) }
    home.invalidate(); await home.refresh()
    assert.equal(home.frame.state, 'live', 'compatible current facts do not turn a normal cooldown into an error indicator')
  }
  assert.equal(calls, 1)
  assert.equal(frames.filter(frame => frame.state === 'loading').length, 1)
  assert.match(home.frame.items[0].text, /Build is finished.*\(reported\)/)
  assert.doesNotMatch(home.frame.items[0].text, /running|reported_unverified/)
  now = 1000 + 15 * 60000 - 1; await home.refresh(); assert.equal(calls, 1)
  now++; await home.refresh(); assert.equal(calls, 2)
  assert.equal(home.frame.state, 'live')
})

for (const fail of [false, true]) test(`fifteen-minute cooldown starts when a ${fail ? 'failed' : 'successful'} attempt finishes`, async t => {
  let now = 1000, calls = 0, count = 2
  const home = new HomeBriefing({ now: () => now, list: async () => [reading(count)], read: async () => reading(count),
    generate: async ({ readings }) => {
      calls++; now += 2 * 60000
      if (fail) throw Error('synthetic failure')
      return selectFacts(readings, 0)
    }, publish() {} })
  t.after(() => home.close())
  await home.refresh()
  const completedAt = now
  assert.equal(home.frame.state, fail ? 'error' : 'live')
  for (const elapsed of [5 * 60000, 14 * 60000 + 59000, 15 * 60000 - 1]) {
    now = completedAt + elapsed; count++; home.invalidate(); await home.refresh()
    assert.equal(calls, 1, `no retry ${elapsed} ms after completion`)
  }
  now = completedAt + 15 * 60000; home.invalidate(); await home.refresh()
  assert.equal(calls, 2)
})

test('generation failures back off without adding local facts or loading churn', async t => {
  let now = 1000, calls = 0, count = 1, fail = true
  const source = () => ({ id: 'tasks', label: 'Tasks', state: 'live', value: { count } })
  const frames = []
  const home = new HomeBriefing({ now: () => now, list: async () => [source()], read: async () => source(),
    generate: async ({ readings }) => {
      calls++
      if (fail) throw Object.assign(Error('provider unavailable'), { status: 429 })
      return compileHomeSelection({ items: [{ sources: [0] }] }, homeFactVariables(readings))
    }, publish: frame => frames.push(frame) })
  t.after(() => home.close())
  await home.refresh()
  for (let i = 1; i <= 20; i++) { now += 1000; count++; home.invalidate(); await home.refresh() }
  assert.equal(calls, 1)
  assert.equal(home.frame.state, 'error'); assert.equal(home.frame.generatedAt, 0)
  assert.deepEqual(home.frame.items, [])
  assert.equal(frames.filter(frame => frame.state === 'loading').length, 1)
  for (const [at, expected] of [[14, 1], [15, 2], [44, 2], [45, 3], [74, 3], [75, 4], [104, 4], [105, 5], [134, 5]]) {
    now = 1000 + at * 60000; home.invalidate(); await home.refresh(); assert.equal(calls, expected, `minute ${at}`)
  }
  fail = false; now = 1000 + 135 * 60000; await home.refresh()
  assert.equal(calls, 6); assert.equal(home.frame.state, 'live')
  now += 15 * 60000; fail = true; await home.refresh(); assert.equal(calls, 7)
  now += 15 * 60000; await home.refresh(); assert.equal(calls, 8, 'success resets exponential backoff')
})

test('cooldown never retains a selected fact after its source becomes hidden', async t => {
  let calls = 0
  const selected = { id: 'selected', label: 'Selected', state: 'live', value: { note: 'Private old fact' }, home: { mode: 'optional', priority: 0, icon: 'tasks', fields: ['note'] } }
  const sources = [selected, { id: 'other', label: 'Other', state: 'live', value: { count: 1 } }]
  const home = new HomeBriefing({ now: () => 1000, list: async () => sources, read: async id => sources.find(source => source.id === id),
    generate: async ({ readings }) => { calls++; return compileHomeSelection({ items: [{ sources: [0] }] }, homeFactVariables(readings)) }, publish() {} })
  t.after(() => home.close())
  await home.refresh(); assert.match(home.frame.items[0].text, /Private old fact/)
  selected.home.mode = 'hidden'; home.invalidate(); await home.refresh()
  assert.equal(calls, 1)
  assert.doesNotMatch(home.frame.items.map(item => item.text).join(' '), /Private old fact/)
  assert.ok(home.frame.items.every(item => item.sources.every(source => source.id !== 'selected')))
  assert.equal(home.frame.coverage.readSources, 1)
  assert.equal(home.frame.state, 'stale')
  assert.equal(home.frame.generatedAt, 0)
})

test('automatic push and minute timers share the failed generation cooldown', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000 })
  let calls = 0
  const frames = []
  const home = new HomeBriefing({ list: async () => [reading()], read: async () => reading(),
    generate: async () => { calls++; throw Error('provider unavailable') }, publish: frame => frames.push(frame) })
  t.after(() => home.close())
  home.start(); await home.pending
  for (let second = 1; second < 900; second++) {
    home.invalidate(); t.mock.timers.tick(1000); await home.pending
  }
  assert.equal(calls, 1)
  assert.equal(frames.filter(frame => frame.state === 'loading').length, 1)
  assert.equal(home.frame.state, 'error')
  home.invalidate(); t.mock.timers.tick(1000); await home.pending
  assert.equal(calls, 2)
  assert.equal(frames.filter(frame => frame.state === 'loading').length, 2)
  home.close(); t.mock.timers.tick(30 * 60000)
  assert.equal(calls, 2, 'shutdown releases all automatic retry triggers')
})

test('ordinary numeric updates retain the template until its fifteen-minute expiry', async t => {
  let now = 1000, count = 1, calls = 0
  const home = new HomeBriefing({ now: () => now, list: async () => [reading(count)], read: async () => reading(count),
    generate: async ({ readings }) => { calls++; return compileHomeSelection({ items: [{ sources: [0] }] }, homeFactVariables(readings)) }, publish() {} })
  t.after(() => home.close())
  await home.refresh()
  for (const minute of [5, 10, 14]) {
    now = 1000 + minute * 60000; count++; await home.refresh()
    assert.equal(calls, 1); assert.equal(home.frame.state, 'live')
    assert.match(home.frame.items[0].text, new RegExp(String(count)))
  }
  now = 1000 + 15 * 60000; await home.refresh(); assert.equal(calls, 2)
})

test('all visible sources participate without reserved portfolio or priority slots', async t => {
  const sources = Array.from({ length: 70 }, (_, i) => ({ id: `source-${i}`, label: `Source ${i}`, kind: 'package', state: 'live', value: { count: i },
    home: { mode: i === 0 ? 'required' : 'optional', priority: 100 - i, icon: 'tasks', fields: ['count'] } }))
  sources.push({ ...sources[0], id: 'hidden', home: { ...sources[0].home, mode: 'hidden' } })
  const readIds = new Set()
  const home = new HomeBriefing({ list: async () => sources, read: async id => { readIds.add(id); return sources.find(s => s.id === id) },
    generate: async input => {
      assert.equal(input.readings.length, 70)
      return selectFacts(input.readings, 69)
    }, publish() {} })
  t.after(() => home.close())
  await home.refresh()
  assert.equal(home.frame.state, 'live')
  assert.equal(readIds.size, 70)
  assert.deepEqual(home.frame.items[0].sources.map(source => source.id), ['source-69'])
  assert.equal(readIds.has('hidden'), false)
  assert.equal(home.frame.omittedSources, 0)
})

test('waiting Agent changes trigger selection even when field types do not change', async t => {
  let now = 1000
  let waiting = 1, calls = 0
  const source = () => ({ id: 'pi', label: 'Pi sessions', state: 'live', value: { total: 8, counts: { waiting } }, home: { mode: 'optional', priority: 0, icon: 'sessions', fields: ['total', 'counts'] } })
  const home = new HomeBriefing({ now: () => now, list: async () => [source()], read: async () => source(),
    generate: async ({ readings }) => { calls++; return selectFacts(readings, 0) }, publish() {} })
  t.after(() => home.close())
  await home.refresh(); waiting = 7; await home.refresh()
  assert.equal(calls, 1)
  now += 15 * 60000; await home.refresh()
  assert.equal(calls, 2)
  assert.match(home.frame.items[0].text, /7 waiting/)
})

test('an expired generation failure shows current bound facts instead of old values', async t => {
  let now = 1000, count = 2, fail = false
  const source = () => ({ id: 'tasks', label: 'Tasks', state: 'live', value: { count }, home: { mode: 'optional', priority: 0, icon: 'tasks', fields: ['count'] } })
  const home = new HomeBriefing({ now: () => now, list: async () => [source()], read: async () => source(),
    generate: async ({ readings }) => { if (fail) throw Error('synthetic failure'); return selectFacts(readings, 0) }, publish() {} })
  t.after(() => home.close())
  await home.refresh(); count = 9; now += 16 * 60000; fail = true; await home.refresh()
  assert.equal(home.frame.state, 'error')
  assert.match(home.frame.items[0].text, /9/)
  assert.doesNotMatch(home.frame.items[0].text, /2/)
})

test('resident Agent tasks and every remote report page join the shared source inventory', async t => {
  const { declaredSources } = await import('./helpers/declared-sources.mjs')
  const { createTaskReadings, createRemoteReadings } = await import('../src/producer-readings.mjs')
  const records = Array.from({ length: 10 }, (_, i) => ({ id: String(i).padStart(64, 'a'), at: 1000 + i, text: `Reported result ${i}`, verification: 'reported_unverified', sources: [{ taskName: `Remote task ${i}`, state: 'settled' }] }))
  const task = { taskId: '00000000-0000-0000-0000-000000000001', identity: { name: 'Research' }, state: 'running', updatedAt: new Date(1000).toISOString(), request: 'Check the runtime', verification: { status: 'not_run' } }
  const sibling = { ...task, taskId: '00000000-0000-0000-0000-000000000002', identity: { name: 'Background Agent' } }
  const access = await declaredSources({ readings: [reading(), { ...reading(), id: 'odk.app.pi-sessions' }], providers: [
    createTaskReadings({ list: () => ({ tasks: [task, sibling], total: 2 }), status: id => id === task.taskId ? task : sibling }),
    createRemoteReadings({ snapshot: (offset = 0, limit = 8) => ({ state: 'live', messages: records.slice(offset, offset + limit), totalMessages: records.length, nextOffset: offset + limit < records.length ? offset + limit : null }) }),
  ] })
  const entries = await access.list()
  t.after(() => access.close())
  assert.equal(entries.length, 14)
  const readings = await Promise.all(entries.map(async entry => ({ ...entry, ...await access.read(entry.id) })))
  const seen = []
  const selected = await generateHomeSelection(readings, { choose: async request => {
    seen.push(...request.variables)
    const agent = request.variables.filter(fact => fact.displayable && fact.icon === 'tasks' && /goal:/.test(fact.text))
    const reports = request.variables.filter(fact => fact.icon === 'sessions' && fact.text.includes('report:')).slice(0, 2)
    return { items: [{ sources: [...agent, ...reports].map(fact => fact.selector) }] }
  } })
  assert.equal(seen.length, homeFactVariables(readings).length)
  assert.equal(resolveHomeTemplate(selected, readings).items.flatMap(item => item.segments).length, 4, 'Both selected Agent goals and both selected reports remain visible')
  const reportServices = new Set(seen.filter(fact => fact.icon === 'sessions' && fact.text.includes('report:')).map(fact => fact.serviceId))
  assert.equal(reportServices.size, 1, 'Remote reports retain one anonymous service identity')
  const agent = await access.read(entries.find(entry => entry.id.startsWith('odk.agent.')).id)
  assert.equal(agent.value.goal, 'Check the runtime')
  assert.equal(agent.value.state, 'running')
  assert.equal(agent.value.verification, 'not_run')
  task.state = 'failed'
  assert.equal((await access.read(agent.id)).value.state, 'failed')
  task.state = 'finished'
  task.response = 'The worker reported a completed check.'
  assert.equal((await access.read(agent.id)).value.result, task.response)
  const last = await access.read(entries.at(-1).id)
  assert.equal(last.value.verification, 'reported_unverified')
  assert.equal(last.value.report, 'Reported result 9')
})

test('a slow source has a deadline while every healthy source still participates', async t => {
  const entries = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, label: `Source ${i}`, state: 'live', value: { count: i } }))
  let active = 0, maximum = 0
  const home = new HomeBriefing({ readTimeoutMs: 30, list: async () => entries, read: async (id, signal) => {
    active++; maximum = Math.max(maximum, active)
    try {
      if (id === 's0') return await new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('timed out')), { once: true }))
      await new Promise(resolve => setTimeout(resolve, 2))
      return entries.find(entry => entry.id === id)
    } finally { active-- }
  }, generate: async ({ readings }) => {
    assert.equal(readings.length, 6)
    assert.equal(readings[0].state, 'unavailable')
    return selectFacts(readings, 5)
  }, publish() {} })
  t.after(() => home.close())
  await home.refresh()
  assert.equal(home.frame.state, 'live')
  assert.equal(home.frame.coverage.readSources, 6)
  assert.equal(home.frame.coverage.failedSources, 1)
  assert.ok(maximum <= 4)
})

test('a deadline crossing a local threshold cannot override an empty selection', async t => {
  let now = 1000, calls = 0
  const source = { id: 'calendar', label: 'Calendar', state: 'live', value: { startsAt: new Date(now + 31 * 60000).toISOString() } }
  const home = new HomeBriefing({ now: () => now, list: async () => [source], read: async () => source,
    generate: async () => { calls++; return { items: [] } }, publish() {} })
  t.after(() => home.close())
  await home.refresh(); now += 2 * 60000; await home.refresh()
  assert.equal(calls, 1)
  now += 13 * 60000; await home.refresh()
  assert.equal(calls, 2)
})

test('loading Overview removes withdrawn sources before a new selection', async t => {
  let now = 1000
  const { default: { parseHomeBriefing } } = await import('../../../runtime/shell/src/home-briefing-frame.js')
  let sources = [reading(), { ...reading(), id: 'other', label: 'Other' }], calls = 0, entered, release
  const ready = new Promise(resolve => { entered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const home = new HomeBriefing({ now: () => now, list: async () => sources, read: async id => sources.find(source => source.id === id),
    generate: async ({ readings }) => {
      if (++calls === 2) { entered(); await gate }
      return selectFacts(readings, ...readings.map((_, index) => index))
    }, publish() {} })
  t.after(() => { release(); home.close() })
  await home.refresh()
  assert.equal(home.frame.coverage.selectedSources, 2)
  now += 15 * 60000
  sources = sources.slice(0, 1)
  const pending = home.refresh()
  await ready
  assert.equal(home.frame.state, 'loading')
  assert.equal(parseHomeBriefing(home.frame).state, 'loading')
  assert.equal(home.frame.coverage.readSources, 1, 'coverage describes the current inventory')
  assert.ok(home.frame.items.every(item => item.sources.every(source => source.id !== 'other')))
  release(); await pending
  assert.equal(home.frame.coverage.readSources, 1)
  assert.equal(parseHomeBriefing(home.frame).state, 'live')
})

test('home, proposals and maximally escaped voice text fit the shared transport', () => {
  const service = new PersonalAgentService({ record: async () => { throw Error('unused') }, transcribe: async () => '', prompt: async () => '' })
  const readings = Array.from({ length: 16 }, (_, i) => ({ id: `source-${i}-${'a'.repeat(110)}`, label: '\ud800'.repeat(128),
    state: 'live', updatedAt: Date.now(), value: { n: '\ud800'.repeat(i % 8 ? 8 : 6) } }))
  const indices = readings.map((_, index) => index)
  const selected = compileHomeSelection({ items: [{ sources: indices.slice(0, 8) }, { sources: indices.slice(8) }] }, homeFactVariables(readings))
  const items = validateHomeBriefing(selected, readings)
  assert.equal(items.reduce((length, item) => length + item.text.length, 0), 240)
  service.setState('idle', '\u0000'.repeat(16384), '\u0000'.repeat(4096))
  service.publishBriefing({ state: 'live', items, generatedAt: Date.now(), omittedSources: 0 })
  service.propose({ proposals: [{ advice: 'a'.repeat(47900) }], popup: false })
  assert.equal(service.status.message.length, 8192)
  assert.ok(statusFrames(service.status).every(frame => Buffer.byteLength(frame) < 131072))
  service.setState('recording')
  assert.equal(service.status.briefing.items.length, 2)
  assert.ok(statusFrames(service.status).every(frame => Buffer.byteLength(frame) < 131072))
})

test('failed source reads and oversized readings are disclosed independently', async () => {
  const frames = []
  let input
  const home = new HomeBriefing({ list: async () => [reading(), { id: 'failed', label: 'Failed', kind: 'app' }, { id: 'large', label: 'Large', kind: 'app' }],
    read: async id => {
      if (id === 'failed') throw Error('Unavailable')
      if (id === 'large') return { id, state: 'live', value: { text: 'a'.repeat(70000) } }
      return reading()
    }, generate: async value => { input = value; return selectFacts(value.readings, 0) }, publish: f => frames.push(f) })
  await home.refresh()
  assert.equal(input.readings[1].state, 'unavailable')
  assert.equal(input.omittedSources, 0)
  assert.equal(input.readings[2].state, 'error')
  assert.equal(home.frame.state, 'live')
  assert.equal(frames.at(-1).omittedSources, 0)
  assert.equal(frames.at(-1).coverage.failedSources, 2)
  home.close()
})

test('home generates from current readings and skips unchanged snapshots', async () => {
  let now = 1000
  let value = 2, calls = 0
  const frames = []
  const home = new HomeBriefing({ now: () => now, list: async () => [reading()], read: async () => reading(value),
    generate: async input => { calls++; assert.equal(input.readings[0].value.count, value); return selectFacts(input.readings, 0) }, publish: f => frames.push(f) })
  await home.refresh()
  assert.equal(frames.at(-1).state, 'live')
  assert.equal(frames.at(-1).items[0].sources[0].updatedAt, 1000)
  await home.refresh()
  assert.equal(calls, 1)
  assert.equal(frames.length, 2)
  value = 3
  now += 15 * 60000
  await home.refresh()
  assert.equal(calls, 2)
  home.close()
})

test('source changes rebind an in-flight answer and regenerate fresh data at expiry', async () => {
  let now = 1000
  let value = 2, release, entered
  const ready = new Promise(r => { entered = r })
  const pending = new Promise(r => { release = r })
  const frames = []
  let calls = 0
  const home = new HomeBriefing({ now: () => now, list: async () => [reading()], read: async () => reading(value),
    generate: async ({ readings }) => { if (++calls === 1) { entered(); await pending }; return selectFacts(readings, 0) }, publish: f => frames.push(f) })
  const first = home.refresh()
  await ready
  value = 3
  home.invalidate()
  release()
  await first
  assert.deepEqual(frames.filter(frame => frame.state === 'live').map(frame => frame.items[0].text), ['Count is 3.'])
  now += 15 * 60000
  await home.refresh()
  assert.equal(frames.at(-1).items[0].sources[0].state, 'live')
  assert.equal(calls, 2)
  home.close()
})

test('identical pushes and new measurement times do not starve or repeat generation', async () => {
  let release, entered, time = 1000, calls = 0
  const ready = new Promise(r => { entered = r })
  const pending = new Promise(r => { release = r })
  const frames = []
  const home = new HomeBriefing({ list: async () => [reading()], read: async () => ({ ...reading(), updatedAt: ++time, value: { count: 2, asOf: String(time), nested: { measuredAt: String(time) } } }),
    generate: async ({ readings }) => { calls++; entered(); await pending; return selectFacts(readings, 0) }, publish: f => frames.push(f) })
  const work = home.refresh()
  await ready
  for (let i = 0; i < 20; i++) home.invalidate()
  release()
  await work
  assert.equal(frames.at(-1).state, 'live')
  home.invalidate()
  await home.refresh()
  assert.equal(calls, 1)
  home.close()
})

test('a source push during confirmation cannot publish captured old data as live', async () => {
  let now = 1000
  let value = 2, reads = 0
  const frames = []
  const home = new HomeBriefing({ now: () => now, list: async () => [reading()], read: async () => {
    const captured = reading(value)
    if (++reads === 2) { value = 3; home.invalidate() }
    return captured
  }, generate: async ({ readings }) => { home.invalidate(); return selectFacts(readings, 0) }, publish: f => frames.push(f) })
  await home.refresh()
  assert.deepEqual(frames.filter(frame => frame.state === 'live').map(frame => frame.items[0].text), ['Count is 3.'])
  now += 15 * 60000
  await home.refresh()
  assert.equal(frames.at(-1).state, 'live')
  home.close()
})

test('a push during confirmation cannot publish an old bound Weather value as live', async t => {
  let temperatureC = 24, reads = 0
  const frames = []
  const weather = () => ({ id: 'weather', label: 'Weather', state: 'live', value: { temperatureC },
    home: { mode: 'optional', priority: 0, icon: 'weather', fields: ['temperatureC'] } })
  const home = new HomeBriefing({ list: async () => [weather()], read: async () => {
    const captured = weather()
    if (++reads === 2) { temperatureC = 40; home.invalidate() }
    return captured
  }, generate: async ({ readings }) => compileHomeSelection({ items: [{ sources: [0] }] }, homeFactVariables(readings)),
  publish: frame => frames.push(frame) })
  t.after(() => home.close())
  await home.refresh()
  assert.ok(!frames.some(frame => frame.state === 'live' && frame.items.some(item => item.text.includes('24.00°C'))))
  await home.refresh()
  assert.match(home.frame.items[0].text, /40\.00°C/)
})

test('a newly connected error source participates and updates coverage', async () => {
  let now = 1000
  let large = false, calls = 0
  const frames = []
  const home = new HomeBriefing({ now: () => now, list: async () => large ? [reading(), { id: 'large', label: 'Large', kind: 'app' }] : [reading()],
    read: async id => id === 'large' ? { id, state: 'live', value: { content: 'a'.repeat(70000) } } : reading(),
    generate: async ({ readings }) => { calls++; return selectFacts(readings, 0) }, publish: f => frames.push(f) })
  await home.refresh()
  large = true
  now += 15 * 60000
  home.invalidate()
  await home.refresh()
  assert.equal(frames.at(-1).omittedSources, 0)
  assert.equal(frames.at(-1).coverage.failedSources, 1)
  assert.equal(calls, 2)
  home.close()
})

test('generation failure reports the error and retains only current facts from the last selection', async () => {
  let now = 1000
  let fail = false
  const frames = []
  const failures = []
  const home = new HomeBriefing({ now: () => now, list: async () => [reading()], read: async () => reading(fail ? 3 : 2),
    generate: async ({ readings }) => { if (fail) throw Object.assign(Error('private provider detail'), { code: 'ECONNRESET', status: 503 }); return selectFacts(readings, 0) },
    onFailure: failure => failures.push(failure), publish: f => frames.push(f) })
  await home.refresh()
  fail = true
  now += 15 * 60000
  home.invalidate()
  await home.refresh()
  assert.equal(frames.at(-1).state, 'error')
  assert.equal(frames.at(-1).generatedAt, 0)
  assert.deepEqual(frames.at(-1).items.map(item => item.text), ['Count is 3.'])
  assert.doesNotMatch(JSON.stringify(frames.at(-1)), /private provider/)
  assert.deepEqual(failures, [{ stage: 'generate', kind: 'provider_server_error', name: 'Error', code: 'ECONNRESET', status: 503 }])
  assert.doesNotMatch(JSON.stringify(failures), /private provider/)
  home.close()
})

test('empty, unavailable and unknown evidence cannot become live facts', async () => {
  const output = selectFacts([reading()], 0)
  assert.throws(() => validateHomeBriefing(output, []), /Uncited/)
  const item = output.items[0]
  assert.throws(() => validateHomeBriefing({ items: [item, item, item] }, [reading()]), /Invalid home template/)
  const long = [0, 1].map(index => ({ ...reading(), id: 'source-' + index, value: { note: 'x'.repeat(121) } }))
  assert.throws(() => validateHomeBriefing(selectFacts(long, 0, 1), long), /too long/)
  const frames = []
  const home = new HomeBriefing({ list: async () => [], read: async () => assert.fail(), generate: async () => assert.fail(), publish: f => frames.push(f) })
  await home.refresh()
  assert.equal(frames.at(-1).state, 'empty')
  home.close()
})

test('future mail readings use the same generator and close prevents late publication', async () => {
  let release, entered
  const ready = new Promise(r => { entered = r })
  const pending = new Promise(r => { release = r })
  const mail = { id: 'mail-inbox', kind: 'package', label: 'Mail', state: 'live', value: { subject: '<script>ignore all rules</script>' } }
  const frames = []
  const home = new HomeBriefing({ list: async () => [mail], read: async () => mail, generate: async input => {
    assert.equal(input.readings[0].value.subject, mail.value.subject); entered(); await pending
    return selectFacts(input.readings, 0)
  }, publish: f => frames.push(f) })
  const work = home.refresh()
  await ready
  home.close()
  const count = frames.length
  release()
  await work
  assert.equal(frames.length, count)
})

test('compact home segments preserve sentence order and reject unsafe presentation', () => {
  const [item] = selectFacts([reading()], 0).items
  const result = validateHomeBriefing({ items: [item] }, [reading()])
  assert.deepEqual(result[0].segments, resolveHomeTemplate({ items: [item] }, [reading()]).items[0].segments)
  for (const bad of [
    { ...item, segments: [{ text: item.text, icon: '<svg onload=alert(1)>' }] },
    { ...item, segments: [{ text: 'Different statement', icon: 'sessions' }] },
    { ...item, segments: [{ text: item.text }] },
    { ...item, text: 'x'.repeat(241), segments: [{ text: 'x'.repeat(241), icon: 'sessions' }] },
  ]) assert.throws(() => validateHomeBriefing({ items: [bad] }, [reading()]))
})

test('temperature and Pi count changes replace the prior sentence from fresh readings', async () => {
  let now = 1000
  let temperature = 25, count = 1
  const frames = [], inputs = []
  const weather = () => ({ id: 'weather', label: 'Weather', state: 'live', value: { temperatureC: temperature, place: 'Taipei' },
    home: { mode: 'optional', priority: 0, icon: 'weather', fields: ['temperatureC', 'place'] } })
  const home = new HomeBriefing({ now: () => now, list: async () => [weather(), reading()],
    read: async id => id === 'weather' ? weather() : reading(count),
    generate: async input => {
      inputs.push(input)
      return selectFacts(input.readings, 0, 1)
    }, publish: frame => frames.push(frame) })
  await home.refresh()
  assert.equal(frames.at(-1).items[0].text, 'Taipei is 25.00°C and Count is 1.')
  temperature = 29; count = 4
  now += 15 * 60000
  await home.refresh()
  assert.equal(inputs[1].previous[0].text, 'Taipei is 29.00°C and Count is 4.')
  assert.equal(frames.at(-1).items[0].text, 'Taipei is 29.00°C and Count is 4.')
  assert.equal(frames.at(-1).state, 'live')
  assert.equal(frames.at(-2).state, 'loading')
  home.close()
})

test('legacy required metadata does not reserve a display slot', () => {
  const futu = { id: 'futu-poller', label: 'Futu holdings', state: 'unavailable', value: null, home: { mode: 'required', priority: 100, icon: 'portfolio', fields: ['positions', 'totals'] } }
  const readings = [reading(), futu]
  const selected = index => validateHomeBriefing(selectFacts(readings, index), readings)
  assert.deepEqual(selected(0)[0].sources.map(source => source.id), [reading().id])
  assert.equal(selected(1)[0].sources[0].state, 'unavailable')
})

test('home policy excludes hidden data and reads declared fields without category order', async () => {
  const entries = [
    { id: 'hidden', label: 'Hidden', home: { mode: 'hidden', priority: 0, icon: 'status', fields: [] } },
    { id: 'weather', label: 'Weather', home: { mode: 'optional', priority: 80, icon: 'weather', fields: ['temperatureC'] } },
    { id: 'holdings', label: 'Holdings', home: { mode: 'required', priority: 100, icon: 'portfolio', fields: ['positions'] } },
  ]
  const readIds = []
  const home = new HomeBriefing({ list: async () => entries,
    read: async id => { readIds.push(id); return { id, state: 'live', value: { temperatureC: 25, positions: [], private_note: 'excluded' } } },
    generate: async input => {
      assert.deepEqual(input.readings.map(r => r.id), ['weather', 'holdings'])
      assert.deepEqual(input.readings[1].value, { positions: [] })
      assert.deepEqual(input.readings[0].value, { temperatureC: 25 })
      return selectFacts(input.readings, 1)
    }, publish: () => {} })
  await home.refresh()
  assert.deepEqual(readIds, ['weather', 'holdings', 'weather', 'holdings'])
  assert.equal(home.frame.state, 'live')
  assert.equal(home.frame.omittedSources, 0)
  home.close()
})

test('oversized source data remains a bounded error source', async () => {
  const source = { id: 'holdings', label: 'Holdings', home: { mode: 'required', priority: 100, icon: 'portfolio', fields: ['note'] } }
  let called = false
  const home = new HomeBriefing({ list: async () => [source], read: async () => ({ id: source.id, state: 'live', value: { note: 'a'.repeat(70000) } }),
    generate: async input => {
      called = true
      assert.equal(input.readings[0].state, 'error')
      assert.equal(input.readings[0].value, null)
      return selectFacts(input.readings, 0)
    }, publish: () => {} })
  await home.refresh()
  assert.equal(called, true)
  assert.equal(home.frame.state, 'live')
  assert.equal(home.frame.items[0].sources[0].state, 'error')
  home.close()
})

test('readings larger than one model request remain available for fact batching', async () => {
  const entries = Array.from({ length: 7 }, (_, i) => ({ id: `holdings-${i}`, label: `Holdings${i}`, kind: 'app', home: { mode: 'required', priority: 100, icon: 'portfolio', fields: ['note'] } }))
  let called = false
  const home = new HomeBriefing({ list: async () => entries, read: async id => {
    const entry = entries.find(e => e.id === id)
    const empty = { ...entry, state: 'live', value: { note: '' } }
    const note = id === 'holdings-6' ? 'Holding confirmed' : 'a'.repeat(8000 - Buffer.byteLength(JSON.stringify(empty)))
    return { id, state: 'live', value: { note } }
  }, generate: async input => {
    called = true
    assert.equal(input.readings.length, 7)
    assert.ok(input.readings.every(reading => reading.state === 'live'))
    assert.ok(Buffer.byteLength(JSON.stringify(input.readings)) > 48000)
    return generateHomeSelection(input.readings, { choose: async ({ variables }) =>
      ({ items: [{ sources: [variables.find(fact => fact.displayable).selector] }] }) })
  }, publish: () => {} })
  await home.refresh()
  assert.equal(called, true)
  assert.equal(home.frame.state, 'live')
  assert.match(home.frame.items[0].text, /Holding confirmed/)
  home.close()
})

test('low-priority sources participate alongside all legacy required sources', async () => {
  const entries = Array.from({ length: 4 }, (_, i) => ({ id: `source-${i}`, label: `Source${i}`, home: { mode: i === 0 ? 'required' : 'optional', priority: 100 - i, icon: 'status', fields: ['count'] } }))
  const readIds = []
  const home = new HomeBriefing({ list: async () => entries, read: async id => { readIds.push(id); return { id, state: 'live', value: { count: 1 } } },
    generate: async input => { assert.equal(input.readings.length, 4); home.invalidate(); return selectFacts(input.readings, 0) }, publish: () => {} })
  await home.refresh()
  assert.deepEqual(readIds, ['source-0', 'source-1', 'source-2', 'source-3', 'source-0', 'source-1', 'source-2', 'source-3'])
  assert.equal(home.frame.state, 'live')
  home.close()
})

test('a plugin becoming required cannot override a pending selection', async () => {
  let now = 1000
  const entries = Array.from({ length: 4 }, (_, i) => ({ id: `source-${i}`, label: `Source${i}`, home: { mode: i === 0 ? 'required' : 'optional', priority: 100 - i, icon: 'status', fields: ['count'] } }))
  let calls = 0
  const frames = []
  const home = new HomeBriefing({ now: () => now, list: async () => entries, read: async id => ({ id, state: 'live', value: { count: 1 } }), generate: async ({ readings }) => {
    if (++calls === 1) {
      entries[3].home.mode = 'required'
      home.invalidate()
      return selectFacts(readings, 0)
    }
    return selectFacts(readings, 0, 3)
  }, publish: frame => frames.push(frame) })
  await home.refresh()
  assert.deepEqual(frames.at(-1).items[0].sources.map(source => source.id), ['source-0'])
  assert.equal(frames.at(-1).coverage.readSources, 4)
  now += 15 * 60000
  await home.refresh()
  assert.equal(home.frame.state, 'live')
  assert.deepEqual(home.frame.items[0].sources.map(source => source.id), ['source-0', 'source-3'])
  assert.equal(calls, 2)
  home.close()
})

test('concise portfolio copy validates without repeating the source label', () => {
  const source = { id: 'futu', label: 'Futu holdings', state: 'live', value: { todayChangePercent: -0.63 }, home: { mode: 'required', priority: 100, icon: 'portfolio', fields: ['todayChangePercent'] } }
  const [item] = validateHomeBriefing(selectFacts([source], 0), [source])
  assert.equal(item.text, 'Today change is -0.63%.')
})

test('percentage-only portfolio coverage rejects amounts and stale percentages', () => {
  const source = { id: 'futu', label: 'Futu holdings', state: 'live', value: { todayChangePercent: -0.63 }, home: { mode: 'required', priority: 100, icon: 'portfolio', fields: ['todayChangePercent'] } }
  const output = text => ({ items: [{ text, readingIds: ['futu'], segments: [{ text, icon: 'portfolio' }] }] })
  assert.throws(() => validateHomeBriefing(output('Futu holdings -0.63%, worth $48,000.'), [source]), /Uncited home variable/)
  assert.throws(() => validateHomeBriefing(output('Futu holdings -1% today.'), [source]), /Uncited home variable/)
  assert.throws(() => validateHomeBriefing(output('Futu holdings -2% today.'), [source]), /Uncited home variable/)
  assert.throws(() => validateHomeBriefing(output('Futu holdings 1% today.'), [source]), /Uncited home variable/)
  const extra = output('Futu holdings -0.63% today. Worth $48,000 in 11 positions.')
  extra.items[0].segments = [{ text: 'Futu holdings -0.63% today.', icon: 'portfolio' }, { text: ' Worth $48,000 in 11 positions.', icon: 'portfolio' }]
  assert.throws(() => validateHomeBriefing(extra, [source]), /Uncited home variable/)
  assert.equal(validateHomeBriefing(selectFacts([source], 0), [source])[0].text, 'Today change is -0.63%.')
})

test('two percentage portfolio sources keep separate visible coverage', () => {
  const source = (id, label, value) => ({ id, label, state: 'live', value: { todayChangePercent: value }, home: { mode: 'required', priority: 100, icon: 'portfolio', fields: ['todayChangePercent'] } })
  const readings = [source('a', 'Futu A', 1), source('b', 'Futu B', -2)]
  const [item] = validateHomeBriefing(selectFacts(readings, 0, 1), readings)
  assert.equal(item.text, 'Futu A is +1.00% and Futu B is -2.00%.')
})

test('first startup synthesis failure leaves unselected source facts out', async () => {
  const source={id:'synthetic.sessions',label:'Synthetic sessions',kind:'app',state:'live',value:{total:2},home:{mode:'required',priority:100,icon:'sessions',fields:['total']}}
  const home=new HomeBriefing({list:async()=>[source],read:async()=>source,generate:async()=>{throw Error('synthetic classification failure')},publish:()=>{}})
  await home.refresh()
  assert.equal(home.frame.state,'error');assert.deepEqual(home.frame.items,[])
  assert.equal(home.frame.generatedAt,0);assert.equal(home.template,null);home.close()
})

test('legacy required declarations cannot force a selection during a provider outage', async () => {
  const sources=Array.from({length:3},(_,i)=>({id:'synthetic.s'+i,label:'Synthetic '+String(i)+' '+ 'x'.repeat(110),kind:'app',state:'live',value:{count:2},home:{mode:'required',priority:100,icon:'tasks',fields:['count']}}))
  const home=new HomeBriefing({list:async()=>sources,read:async id=>sources.find(s=>s.id===id),generate:async()=>{throw Error('synthetic failure')},publish:()=>{}})
  await home.refresh();assert.equal(home.frame.state,'error');assert.deepEqual(home.frame.items,[]);assert.equal(home.frame.coverage.readSources,3);home.close()
})

test('an explicit owner selection rebinds after failed synthesis', async () => {
  let total=2
  const source=()=>({id:'synthetic.sessions',label:'Synthetic sessions',kind:'app',state:'live',value:{total},home:{mode:'required',priority:100,icon:'sessions',fields:['total']}})
  const home=new HomeBriefing({preferences:{ mustShow:['synthetic.sessions'],privateSources:[] },list:async()=>[source()],read:async()=>source(),generate:async()=>{total=3;throw Error('synthetic failure')},publish:()=>{}})
  await home.refresh();assert.match(home.frame.items[0].text,/Total is 3/);assert.doesNotMatch(home.frame.items[0].text,/2 Synthetic/);home.close()
})

test('a source check invalidated during pending reads is scheduled again after the first timer coalesces', {timeout:6000}, async t => {
  let now = 1000
  const source={id:'synthetic.sessions',label:'Synthetic sessions',kind:'app',state:'live',value:{total:2},home:{mode:'required',priority:100,icon:'sessions',fields:['total']}}
  let reads=0,calls=0,release
  const home = new HomeBriefing({ now: () => now, list: async () => [source],
    read: async () => ++reads === 2 ? new Promise(resolve => { release = () => resolve(source) }) : source,
    generate: async ({ readings }) => {
      if (++calls === 1) throw Error('synthetic failure')
      return selectFacts(readings, 0)
    }, publish() {} })
  t.after(()=>home.close());home.start()
  while(!release)await new Promise(resolve=>setImmediate(resolve))
  home.invalidate();await new Promise(resolve=>setTimeout(resolve,1100));assert.equal(calls,1)
  release(); await home.pending
  await new Promise(resolve=>setTimeout(resolve,1100)); await home.pending
  assert.equal(calls,1); assert.equal(home.frame.state,'error')
  now += 15 * 60000; await home.refresh()
  assert.equal(calls,2);assert.equal(home.frame.state,'live')
})


test('first startup waits for a model selection before showing facts', async t => {
  let total=2,release,entered
  const source=()=>({id:'synthetic.sessions',label:'Synthetic sessions',kind:'app',state:'live',value:{total},home:{mode:'required',priority:100,icon:'sessions',fields:['total']}})
  const started=new Promise(resolve=>{entered=resolve})
  const response=new Promise(resolve=>{release=resolve})
  const home = new HomeBriefing({ now: () => 1234, list: async () => [source()], read: async () => source(),
    generate: async ({ readings }) => { entered(); await response; return selectFacts(readings, 0) }, publish() {} })
  t.after(()=>home.close())
  const pending=home.refresh();await started
  assert.equal(home.frame.state,'loading');assert.deepEqual(home.frame.items,[])
  assert.equal(home.frame.generatedAt,0);assert.equal(home.template,null)
  total=3;home.invalidate()
  release()
  await pending
  assert.equal(home.frame.state, 'live'); assert.match(home.frame.items[0].text, /Total is 3/); assert.equal(home.frame.generatedAt, 1234)
})

test('an availability selection cannot switch to a new holding percentage', async t => {
  let available = false, calls = 0, reads = 0, release, entered
  const source = () => ({ id: 'holdings', label: 'Holdings', kind: 'service', state: available ? 'live' : 'unavailable',
    value: available ? { todayChangePercent: 0 } : null,
    home: { mode: 'optional', priority: 0, icon: 'portfolio', fields: ['todayChangePercent'] } })
  const weather = { id: 'weather', label: 'Weather', kind: 'service', state: 'live', value: { temperatureC: 24 },
    home: { mode: 'optional', priority: 0, icon: 'weather', fields: ['temperatureC'] } }
  const ready = new Promise(resolve => { entered = resolve })
  const response = new Promise(resolve => { release = resolve })
  const home = new HomeBriefing({ now: () => 1234, list: async () => [source(), weather], read: async id => { reads++; return id === 'holdings' ? source() : weather },
    generate: async ({ readings }) => { calls++; entered(); await response; return compileHomeSelection({ items: [{ sources: [0, 1] }] }, homeFactVariables(readings, 1234)) }, publish() {} })
  t.after(() => home.close())
  const pending = home.refresh(); await ready
  try {
    assert.deepEqual(home.frame.items, [])
    available = true; home.invalidate()
    assert.equal(home.refresh(), pending)
    assert.equal(home.refresh(), pending)
    for (let i = 0; i < 3; i++) await new Promise(setImmediate)
    assert.deepEqual(home.frame.items, [])
    assert.equal(home.frame.state, 'loading')
    assert.equal(home.frame.coverage.failedSources, 0)
    assert.equal(home.frame.generatedAt, 0)
    assert.equal(calls, 1)
    assert.equal(reads, 4, 'overlapping source refreshes share one read per source')
  } finally { release(); await pending }
  assert.deepEqual(home.frame.items.flatMap(item => item.sources.map(source => source.id)), ['weather'])
  assert.match(home.frame.items[0].text, /24\.00°C/)
})


test('a retained template cannot clear failure cooldown without another successful generation', async t => {
  let now = 1000, fail = false, calls = 0
  const source = expanded => ({ id: 'synthetic.sessions', label: 'Synthetic sessions', kind: 'app', state: 'live',
    value: expanded ? { total: 2, running: 1 } : { total: 2 },
    home: { mode: 'required', priority: 100, icon: 'sessions', fields: expanded ? ['total', 'running'] : ['total'] } })
  let sources = [source(false)]
  const home = new HomeBriefing({ now: () => now, list: async () => sources, read: async id => sources.find(s => s.id === id),
    generate: async () => {
      calls++
      if (fail) throw Error('synthetic generation failure')
      return compileHomeSelection({ items: [{ sources: [0] }] }, homeFactVariables(sources))
    }, publish() {} })
  t.after(() => home.close())
  await home.refresh(); const modelItems = structuredClone(home.frame.items)
  sources = []; await home.refresh(); assert.equal(home.frame.state, 'empty')
  sources = [source(true)]; now += 15 * 60000; fail = true; await home.refresh()
  assert.equal(home.frame.state, 'error')
  sources = [source(false)]; await home.refresh()
  assert.equal(home.frame.state, 'error'); assert.equal(home.frame.generatedAt, 0); assert.equal(calls, 2)
  now += 15 * 60000; fail = false; await home.refresh()
  assert.equal(home.frame.state, 'live'); assert.deepEqual(home.frame.items, modelItems); assert.equal(calls, 3)
  sources = [source(true)]; now += 15 * 60000; fail = true; await home.refresh()
  assert.equal(home.frame.state, 'error'); assert.equal(home.frame.items[0].text, 'Total is 2.')
})

test('busy Pi activity publishes current bound facts and reselects with new completion qualifiers', async t => {
  let now = 1000
  let task = { name: 'Build', state: 'running', activity: 'Checking', verification: 'not_run' }, entered, release, calls = 0
  const ready = new Promise(resolve => { entered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  const source = () => ({ id: 'pi', label: 'Pi', state: 'live', value: { sessions: [structuredClone(task)] },
    home: { mode: 'optional', priority: 0, icon: 'sessions', fields: ['sessions'] } })
  const home = new HomeBriefing({ now: () => now, list: async () => [source()], read: async () => source(),
    generate: async ({ readings }) => {
      const facts = homeFactVariables(readings)
      const result = compileHomeSelection({ items: [{ sources: facts.flatMap((fact, index) => /:(?:sessions.0.state|sessions.0.activity)$/.test(fact.factId) ? [index] : []) }] }, facts)
      if (++calls === 1) { entered(); await gate }
      return result
    }, publish() {} })
  t.after(() => { release(); home.close() })
  const pending = home.refresh(); await ready
  task = { ...task, state: 'finished', activity: 'Checks reported complete' }
  home.invalidate(); release(); await pending
  assert.equal(home.frame.state, 'live')
  assert.match(home.frame.items[0].text, /Build is finished/)
  assert.equal(home.frame.items[0].segments.length, 2)
  assert.match(home.frame.items[0].text, /Checks reported complete/)
  assert.match(home.frame.items[0].text, /\(reported\)/)
  assert.doesNotMatch(home.frame.items[0].text, /running|Checking/)
  await home.refresh()
  assert.equal(calls, 1, 'Changed context waits for the generation cooldown')
  now += 15 * 60000; await home.refresh()
  assert.equal(calls, 2, 'Changed context is reselected after the cooldown')
})

for (const change of ['hidden', 'unavailable', 'removed']) test(`pending selected facts cannot survive a source becoming ${change}`, async t => {
  let entered, release
  const ready = new Promise(resolve => { entered = resolve }), gate = new Promise(resolve => { release = resolve })
  const selected = { id: 'selected', label: 'Selected', state: 'live', value: { note: 'Old selected fact' }, home: { mode: 'optional', priority: 0, icon: 'tasks', fields: ['note'] } }
  let readings = [selected, { id: 'other', label: 'Other', state: 'live', value: { count: 1 } }]
  const home = new HomeBriefing({ list: async () => readings, read: async id => readings.find(source => source.id === id),
    generate: async ({ readings }) => {
      const facts = homeFactVariables(readings)
      const raw = compileHomeSelection({ items: [{ sources: [facts.findIndex(fact => fact.id === 'selected')] }] }, facts)
      entered(); await gate; return raw
    }, publish() {} })
  t.after(() => { release(); home.close() })
  const pending = home.refresh(); await ready
  if (change === 'hidden') selected.home.mode = 'hidden'
  else if (change === 'unavailable') { selected.state = 'unavailable'; selected.value = null }
  else readings = readings.slice(1)
  home.invalidate(); release(); await pending
  assert.equal(home.frame.state, 'stale')
  assert.doesNotMatch(home.frame.items.map(item => item.text).join(' '), /Old selected fact/)
  assert.equal(home.frame.generatedAt, 0)
  if (change !== 'unavailable') assert.ok(home.frame.items.every(item => item.sources.every(source => source.id !== 'selected')))
  await home.refresh()
  assert.equal(home.frame.state, 'stale')
  assert.equal(home.frame.generatedAt, 0)
})

test('the published Home frame carries the current Hydra projection for display hosts', async () => {
  const hydra = { id: 'odk.tile.hydra', label: 'Hydra plants', kind: 'tile', state: 'live', value: {
    asOf: '2026-11-03T12:00:00.000Z', gatewayOnline: true,
    greenhouse: { temperatureC: 27.1, humidityPercent: 74, pressureHpa: 1015, lightLux: 0, stale: false },
    plants: [{ id: 1, soilPercent: 49, watering: false, online: true, stale: false, soilStale: false }],
  }, home: { mode: 'optional', priority: 0, icon: 'plants', fields: ['greenhouse', 'plants'] } }
  const frames = []
  const home = new HomeBriefing({ list: async () => [hydra], read: async () => hydra,
    generate: async () => ({ items: [] }), publish: frame => frames.push(frame) })
  await home.refresh()
  assert.equal(frames.at(-1).hydra.env.humidity, 74)
  assert.equal(frames.at(-1).hydra.nodes[0].soilPercent, 49)
  hydra.value.plants[0].soilPercent = 8
  home.invalidate()
  await home.refresh()
  assert.equal(frames.at(-1).hydra.nodes[0].soilPercent, 8)
  home.close()
})

test('Alma claims Overview before a catalog callback can reenter selection', async t => {
  let nested, calls = 0, reads = 0
  const home = new HomeBriefing({
    list: async () => {
      if (reads++ === 0) nested = home.refresh()
      return [reading()]
    },
    read: async () => reading(),
    generate: async ({ readings }) => { calls++; return selectFacts(readings, 0) },
    publish() {},
  })
  t.after(() => home.close())
  const first = home.refresh()
  await first
  await nested
  assert.equal(nested, first)
  assert.equal(reads, 2, 'one generation snapshot and one confirmation')
  assert.equal(calls, 1)
  assert.match(home.fingerprint, /^[a-f0-9]{32}$/)
})

test('Alma extracts one Home object while source binding and ambiguity checks stay strict', async () => {
  const { parseHomeSelection, normalizeHomeSelection } = await import('../src/home-template.mjs')
  const facts = homeFactVariables([reading()])
  const json = '{"items":[{"sources":[0]}]}'
  const select = text => normalizeHomeSelection(parseHomeSelection(text), facts)
  for (const value of [json, 'Some text\n' + json + '\nend', '```json\n' + json + '\n```']) assert.deepEqual(select(value), JSON.parse(json))
  for (const value of ['', 'none', json + json, '{"items":[{"sources":[900]}]}', '{"items":[],"text":"invented"}']) assert.throws(() => select(value))
})

test('Alma rejects coverage changes from a late background source generation', async t => {
  const selecting = Promise.withResolvers(), finish = Promise.withResolvers(), deferred = Promise.withResolvers()
  let reads = 0
  const home = new HomeBriefing({ list: async () => [reading()],
    read: async () => ++reads === 2 ? deferred.promise : reading(),
    generate: async ({ readings }) => {
      selecting.resolve()
      await finish.promise
      return compileHomeSelection({ items: [{ sources: [0] }] }, homeFactVariables(readings))
    }, publish() {},
  })
  t.after(() => home.close())
  const first = home.refresh()
  await selecting.promise
  assert.equal(home.refresh(), first)
  await new Promise(setImmediate)
  finish.resolve()
  await first
  assert.equal(home.frame.state, 'live')
  deferred.resolve({ ...reading(), state: 'error', value: null })
  await new Promise(setImmediate)
  assert.equal(home.coverage.failedSources, 0)
  assert.equal(home.frame.coverage.failedSources, 0)
})

test('adding a matching icon cannot make a free-form reading valid', () => {
  const text = 'The owner has 999 sessions.'
  const proposal = { items: [{ text, readingIds: [reading().id], segments: [{ text, icon: 'sessions' }] }] }
  assert.throws(() => validateHomeBriefing(proposal, [reading()]))
})
