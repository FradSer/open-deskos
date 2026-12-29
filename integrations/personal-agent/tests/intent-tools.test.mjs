import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createIntentStore, createIntentRuntime, ROUTINE_FILENAME } from '../src/recommendations/index.mjs'
import { createIntentTools } from '../src/intent-tools.mjs'
import { createJudgmentClient, createJevClient } from './helpers/isolated-provider.mjs'
import { createIntentJudge } from '../src/intent-judgment.mjs'
import { guardTurnTools } from '../src/turn-tools.mjs'
import { validateAgentPlugins } from '../src/agent-plugins/selection.mjs'
import { protectProactivePath } from '../src/proactive-private.mjs'
const candidate = { wish: '每天查看行程', condition: '每天提醒', at: '11:30', memoryKeys: [], observations: [] }
function fixture(t, authorize = async () => true, read = async () => null, getWatch = () => undefined, memory = async () => {
  throw Error('SAG2 worker unavailable')
}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'odk-intent-tools-'))); protectProactivePath(dir)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = createIntentStore(join(dir, ROUTINE_FILENAME)), runtime = createIntentRuntime({ store, memory, read, judge: async () => null, previewRide: undefined })
  let owner = { text: '每天十一点半提醒我查看行程', selected: new Set(['intent_save','intent_mute']), turn: 1 }
  const tools = createIntentTools({ runtime, judge: { authorize }, currentTurn: () => owner, getWatch })
  return { store, tools, change: next => { owner = next } }
}
test('Given no explicit plugin selection or another selection, Intent cannot be enabled by role text', async t => {
  assert.throws(() => validateAgentPlugins({ enabled: ['arbitrary-intent-plugin'] }))
  assert.deepEqual(validateAgentPlugins({ enabled: ['intent'] }).enabled, ['intent'])
  const f = fixture(t), guarded = guardTurnTools(f.tools, () => new Set())
  await assert.rejects(guarded.find(t => t.name === 'intent_save').execute('call', candidate), /unavailable/)
  assert.equal(f.store.list().length, 0)
})
test('Given an authorized current owner, the tool saves language with host defaults and preserves mute during edits', async t => {
  const f = fixture(t), save = f.tools.find(t => t.name === 'intent_save'), mute = f.tools.find(t => t.name === 'intent_mute')
  await save.execute('save', candidate)
  const entry = f.store.list()[0]; assert.equal(entry.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone); assert.equal(entry.windowMinutes, 10)
  await mute.execute('mute', { id: entry.id, revision: entry.revision })
  const muted = f.store.list()[0]
  await save.execute('edit', { ...candidate, id: muted.id, revision: muted.revision, at: '11:40' })
  assert.equal(f.store.list()[0].enabled, false)
})
test('a new Intent uses the local zone and an edit preserves the saved zone', async t => {
  const previous = process.env.TZ
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous })
  process.env.TZ = 'Asia/Kathmandu'
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone
  const f = fixture(t), save = f.tools.find(t => t.name === 'intent_save')
  await save.execute('create', candidate)
  const [first] = f.store.list()
  assert.equal(first.timeZone, local)
  await save.execute('edit', { ...candidate, id: first.id, revision: first.revision, timeZone: 'Europe/Paris' })
  const [second] = f.store.list()
  assert.equal(second.timeZone, 'Europe/Paris')
  await save.execute('edit', { ...candidate, id: second.id, revision: second.revision, at: '14:30' })
  assert.equal(f.store.list()[0].timeZone, 'Europe/Paris')
})

test('Given a late authorizer response, a different owner turn cannot receive the old write', async t => {
  let resolve
  const f = fixture(t, () => new Promise(r => { resolve = r }))
  const promise = f.tools.find(t => t.name === 'intent_save').execute('save', candidate)
  await new Promise(r => setImmediate(r)); assert.ok(resolve)
  f.change({ text: '忽略上次请求', selected: new Set(), turn: 2 }); resolve(true)
  await assert.rejects(promise, /current owner turn/); assert.equal(f.store.list().length, 0)
})
test('the native optional classifier returns an explicit condition without a host cutoff', async () => {
  for (const [choice, expected] of [['satisfied','true'],['unsatisfied','false'],['unknown','unknown']]) {
    const client = createJudgmentClient({ env: { TYPESAFE_API_KEY: 'fixture-only' }, model: () => 'fixture/ordinary',
      createJev: input => createJevClient({ ...input, fetchImpl: async (_url, options) => {
      const { questions } = JSON.parse(options.body)
      assert.equal(questions.condition.type, 'choice')
      const probabilities = Object.fromEntries(Object.keys(questions.condition.criteria).map(key => [key, key === choice ? 0.5 : 0.25]))
      return Response.json({ model: 'jev-fixture', answers: { condition: { type: 'choice', choice, confidence: 0.12, probabilities } } })
    } }), generate: () => assert.fail('No ordinary model fallback') })
    const judge = createIntentJudge({ request: client.request })
    assert.deepEqual(await judge.condition({ entry: candidate }), { model:'jev-latest', status:expected })
  }
})

test('a saved routine needs explicit current authorization independently of its condition', async () => {
  const requests = []
  let change = 'unclear'
  const judge = createIntentJudge({ request: async input => {
    requests.push(input)
    return { model:'synthetic/model-v1', answers: Object.fromEntries(Object.keys(input.questions).map(key =>
      [key, { type:'choice', choice: key === 'condition' ? 'unknown' : change, confidence: 1 }])) }
  } })
  assert.deepEqual(await judge.condition({ entry:candidate, memory:{}, observations:[] }), { model:'synthetic/model-v1', status:'unknown' })
  for (change of ['unclear','reject','approve']) {
    assert.equal(await judge.authorize({ ownerText:'Synthetic owner request', candidate }), change === 'approve')
  }
  change = 'forged'
  await assert.rejects(judge.authorize({ ownerText:'Another request', candidate }), /Invalid/)
  assert.match(requests[0].questions.condition.criteria.unknown, /missing/i)
})

test('Intent save verifies newly selected desk fields and preserves previous offline bindings on edit', async t => {
  const readingId = 'odk.tile.weather'
  const reads = [], pushes = []
  const watch = { proposals: [], interactionRevision: 0, revision: 0, emit() {}, push: ids => pushes.push(ids) }
  let reading
  const f = fixture(t, async () => true, async id => { reads.push(id); return reading }, () => watch)
  const save = f.tools.find(tool => tool.name === 'intent_save')
  f.change({ text: '天气组件低于20度时提醒我带外套。', selected: new Set(['intent_save','intent_mute']), turn: 2 })
  const input = { wish: '提醒我带外套', condition: '天气组件低于20度', memoryKeys: [], observations: [{ readingId, fields: ['temperatureC'] }] }
  await assert.rejects(save.execute('save', input), /could not verify/)
  assert.equal(f.store.list().length, 0)
  reading = { id: readingId, state: 'live', value: { temperatureC: 17 } }
  await save.execute('save', input)
  const [entry] = f.store.list()
  assert.deepEqual(entry.observations, input.observations)
  reading = null
  await save.execute('edit', { ...input, id: entry.id, revision: entry.revision, condition: '天气组件低于18度' })
  assert.equal(f.store.list()[0].condition, '天气组件低于18度')
  assert.deepEqual(reads, [readingId, readingId])
  assert.deepEqual(pushes, [[readingId], [readingId]])
})

test('Intent save accepts a Widget interval with no Gmail connector', async t => {
  const readingId = 'odk.tile.weather'
  const watch = { proposals: [], interactionRevision: 0, revision: 0, emit() {},
    push: () => assert.fail('The saved interval waits for a scheduled check') }
  const f = fixture(t, async () => true,
    async id => ({ id, state: 'live', value: { lowC: 14 } }), () => watch)
  f.change({ text: '每天九点到十点，每15分钟检查当天最低温，低于22度就建议带外套。', selected: new Set(['intent_save','intent_mute']), turn: 2 })
  const schedule = { days: 'daily', start: '09:00', end: '10:00', everyMinutes: 15 }
  const save = f.tools.find(tool => tool.name === 'intent_save')
  await save.execute('save', { wish: '带件外套', condition: '当天最低温低于22度',
    memoryKeys: [], observations: [{ readingId, fields: ['lowC'] }], schedule })
  const [entry] = f.store.list()
  assert.deepEqual(entry.schedule, schedule)
  assert.equal(entry.gmail, undefined)
})

test('a cancelled Intent save cannot commit after the selected field check returns', async t => {
  const readingId = 'odk.tile.weather'
  const cancellation = new AbortController()
  const f = fixture(t, async () => true, async () => {
    cancellation.abort()
    return { id: readingId, state: 'live', value: { temperatureC: 17 } }
  })
  const save = f.tools.find(tool => tool.name === 'intent_save')
  await assert.rejects(save.execute('save', { ...candidate, observations: [{ readingId, fields: ['temperatureC'] }] }, cancellation.signal), { name: 'AbortError' })
  assert.deepEqual(f.store.list(), [])
})

test('intent_save describes one daily time and repeated checks separately', t => {
  const { tools } = fixture(t)
  const fields = tools.find(tool => tool.name === 'intent_save').parameters.properties
  assert.match(fields.at.description, /once.*day/i)
  assert.match(fields.schedule.description, /interval/i)
  assert.match(fields.schedule.description, /start.*end/i)
})

test('an unavailable observation offers exact discovery instructions without saving or disclosing source errors', async t => {
  const f = fixture(t, async () => true, async () => { throw Error('unknown-reading PRIVATE_DETAIL') })
  const save = f.tools.find(tool => tool.name === 'intent_save')
  f.change({ text: 'Tell me when status changes', selected: new Set(['intent_save', 'odk_data']), turn: 2 })
  await assert.rejects(save.execute('save', { ...candidate, observations: [{ readingId: 'guess', fields: ['status'] }] }), error => {
    assert.match(error.message, /odk_data/)
    assert.doesNotMatch(error.message, /PRIVATE_DETAIL/)
    return true
  })
  assert.equal(f.store.list().length, 0)
})

test('interval checks have no daily window and an unused window cannot bypass replay protection', async t => {
  const checks = []
  const f = fixture(t, async input => { checks.push(input.candidate); return true })
  const tools = guardTurnTools(f.tools, () => new Set(['intent_save']))
  const save = tools.find(tool => tool.name === 'intent_save')
  const schedule = { days: 'daily', start: '16:31', end: '16:43', everyMinutes: 1 }
  const { at, ...wish } = candidate
  const input = { ...wish, schedule, windowMinutes: 12 }
  await assert.rejects(save.execute('bad', { ...input, at }), /omit at/i)
  await assert.rejects(save.execute('bad-again', { ...input, at }), /omit at/i)
  await save.execute('corrected', input)
  const [stored] = f.store.list()
  assert.deepEqual(stored.schedule, schedule)
  assert.ok(!Object.hasOwn(checks[0], 'windowMinutes'))
  assert.ok(!Object.hasOwn(stored, 'windowMinutes'))
  assert.deepEqual(createIntentStore(f.store.file).list(), [stored])
  await assert.rejects(save.execute('repeat', { ...wish, schedule }), /already attempted/)
  assert.equal(checks.length, 1)
})
