import { fixtureSAG2 } from './fixtures/sag2.mjs'
import { createSAG2 } from '../src/sag2.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ProactiveWatch, feedbackFor, feedbackRuleKey, validateFeedbackState, proposalStateStore } from '../src/recommendations/index.mjs'
import { openuiSuggestion } from './openui-fixtures.test.mjs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const now = Date.parse('2026-10-25T10:00:00Z')
const next = () => new Promise(resolve => setImmediate(resolve))
async function settle(watch) { await new Promise(resolve => setTimeout(resolve, 5)); await watch.feedbackInflight }
function fixture(beforePut, overrides = {}) {
  const feedbackStore = beforePut ? fixtureSAG2({ beforePut }).scope('test', 'feedback') : undefined
  let saved = { version: 1, proposals: [] }, count = 1, generation = []
  const rule = { id: 'work', goal: 'Review pending work', urgent: false, delivery: 'immediate', observations: [{ readingId: 'work', fields: ['count'] }],
    actions: [{ id: 'inspect', label: 'Inspect the work', tool: 'memory_update', params: { category: 'note', value: 'Inspect work' } }] }
  const options = { config: { version: 2, pollMs: 60000, maxAgeMs: 1800000, cooldownMs: 60000, generationIntervalMs: 300000, attentionCooldownMs: 0, maxPush: 1, maxCandidates: 8, suppressed: [], snoozed: {}, rules: [rule] },
    read: async id => ({ id, state: 'live', value: { count, measured_at: new Date(now).toISOString() } }), now: () => now,
    canExecute: () => true, execute: async () => { throw Error('Feedback must not execute') }, save: async () => {}, publish: () => {},
    feedbackMemoryEnabled: true, loadState: () => structuredClone(saved), saveState: state => { saved = structuredClone(state) }, feedbackStore,
    generate: async input => { generation.push(structuredClone({ ...input, signal: undefined })); return { suggestions: [openuiSuggestion({ topicId: 'work', key: 'inspect', advice: 'Review pending work.', actionId: 'inspect', evidenceIds: ['e0'] })] } },
    ...overrides }
  const watch = new ProactiveWatch(options)
  return { watch, options, saved: () => saved, generation, count: n => { count = n } }
}

test('feedback persists before SAG2 writes and learned memory reaches the next generation', async t => {
  let release, calls = 0
  const f = fixture(async input => { calls++; assert.equal(input.metadata.signals[0].decision, 'useful'); return new Promise(resolve => { release = () => resolve({ subject: 'pending work', dimension: 'utility' }) }) })
  t.after(() => f.watch.close())
  await f.watch.tick(); const p = f.watch.list()[0]
  const receipt = await f.watch.respond(p.id, 'useful')
  assert.equal(receipt.feedback, 'useful'); assert.equal(receipt.status, 'pending')
  assert.equal(calls, 0); assert.equal(f.saved().feedbackMemory.jobs[0].status, 'queued')
  await settleStart(f.watch); assert.equal(calls, 1)
  await f.watch.tick(); assert.equal(f.generation.length, 1, 'the current generation checkpoint remains cached')
  release(); await f.watch.feedbackInflight
  assert.equal(f.saved().feedbackMemory.jobs.length, 0)
  assert.equal(f.watch.list()[0].feedbackLearning.status, 'applied')
  await f.watch.tick(); assert.equal(f.generation.length, 2, 'learned feedback invalidates its topic generation key')
  assert.equal(f.generation[1].topics[0].feedbackMemory.signals[0].subject, 'Review pending work.')
  assert.equal(f.generation[1].topics[0].feedbackMemory.signals[0].decision, 'useful')
  await f.watch.respond(p.id, 'useful'); await settle(f.watch); assert.equal(calls, 1, 'duplicate feedback never repeats learning')
})
async function settleStart(watch) { while (!watch.feedbackInflight) await next() }

test('a newer feedback decision discards the earlier in-flight result', async t => {
  const releases = [], requests = []
  const f = fixture(input => { requests.push(input); return new Promise(resolve => releases.push(resolve)) })
  t.after(() => f.watch.close())
  await f.watch.tick(); const p = f.watch.list()[0]
  await f.watch.respond(p.id, 'useful'); await settleStart(f.watch)
  await f.watch.respond(p.id, 'incorrect')
  releases[0]({ subject: 'pending work', dimension: 'utility' })
  while (requests.length < 2) await next()
  releases[1]({ subject: 'pending work', dimension: 'accuracy' })
  await f.watch.feedbackInflight
  assert.deepEqual((await feedbackFor(f.watch, f.watch.config.rules[0])).signals.map(s => s.decision), ['incorrect'])
  assert.equal(f.watch.list()[0].status, 'ignored')
})

test('only the latest applied decision survives display eviction and restart', async t => {
  const f = fixture(() => {})
  t.after(() => f.watch.close())
  await f.watch.tick()
  const { id } = f.watch.list()[0]
  await f.watch.respond(id, 'useful')
  await settle(f.watch)
  await f.watch.respond(id, 'incorrect')
  await settle(f.watch)
  const decisions = async watch => (await feedbackFor(watch, watch.config.rules[0])).signals.map(item => item.decision)
  assert.deepEqual(await decisions(f.watch), ['incorrect'])
  for (let count = 2; count <= 68; count++) { f.count(count); await f.watch.tick() }
  assert.ok(!f.watch.list().some(item => item.id === id))
  await f.watch.close()
  const resumed = new ProactiveWatch(f.options)
  t.after(() => resumed.close())
  assert.deepEqual(await decisions(resumed), ['incorrect'])
  assert.deepEqual(f.options.feedbackStore.list().map(row => row.metadata.revision), [2])
  resumed.proposals.length = 0
  resumed.canRefineFeedbackMemory = () => false
  assert.equal(await feedbackFor(resumed, resumed.config.rules[0]), undefined)
})

test('withdrawing permission for a replacement removes its old signal after the owner receipt', async t => {
  let allowed = true
  const f = fixture(() => {}, { canRefineFeedbackMemory: () => allowed })
  t.after(() => f.watch.close())
  await f.watch.tick()
  const { id } = f.watch.list()[0]
  await f.watch.respond(id, 'useful')
  await settle(f.watch)
  assert.equal(f.options.feedbackStore.list().length, 1)
  allowed = false
  await f.watch.respond(id, 'incorrect')
  await settle(f.watch)
  assert.equal(f.saved().proposals[0].feedback, 'incorrect')
  assert.equal(f.saved().proposals[0].feedbackLearning.status, 'unavailable')
  assert.deepEqual(f.options.feedbackStore.list(), [])
  allowed = true
  assert.equal(await feedbackFor(f.watch, f.watch.config.rules[0]), undefined)
})

test('a competing replacement between the read and delete preserves the new row', async t => {
  const db = createSAG2({ stateDir: ':memory:' })
  const store = db.scope('owner', 'feedback')
  const f = fixture(undefined, { feedbackStore: store })
  t.after(async () => { await f.watch.close(); db.close() })
  await f.watch.tick()
  const { id } = f.watch.list()[0]
  await f.watch.respond(id, 'useful')
  await settle(f.watch)
  const [original] = store.list()
  const remove = store.remove
  store.remove = (...args) => {
    store.put(id, original.text, { ...original.metadata, revision: 3 })
    return remove(...args)
  }
  f.watch.canRefineFeedbackMemory = () => false
  await f.watch.respond(id, 'incorrect')
  assert.deepEqual(store.list().map(row => row.metadata.revision), [3])
})

test('failed deletion preserves the withdrawal receipt until cleanup can retry', async t => {
  const f = fixture(() => {})
  t.after(() => f.watch.close())
  await f.watch.tick()
  const { id } = f.watch.list()[0]
  await f.watch.respond(id, 'useful')
  await settle(f.watch)
  const store = f.options.feedbackStore, remove = store.remove
  store.remove = () => { throw Error('Store busy') }
  f.watch.canRefineFeedbackMemory = () => false
  await f.watch.respond(id, 'incorrect')
  for (let count = 2; count <= 68; count++) { f.count(count); await f.watch.tick() }
  f.watch.canRefineFeedbackMemory = () => true
  assert.equal(await feedbackFor(f.watch, f.watch.config.rules[0]), undefined)
  await f.watch.close()
  store.remove = remove
  const resumed = new ProactiveWatch(f.options)
  t.after(() => resumed.close())
  resumed.start()
  assert.deepEqual(store.list(), [])
})

test('a failed receipt cannot invalidate the last committed signal', async t => {
  const f = fixture(() => {})
  t.after(() => f.watch.close())
  await f.watch.tick()
  const { id } = f.watch.list()[0]
  await f.watch.respond(id, 'useful')
  await settle(f.watch)
  f.watch.saveState = () => { throw Error('disk unavailable') }
  await assert.rejects(f.watch.respond(id, 'incorrect'))
  assert.deepEqual((await feedbackFor(f.watch, f.watch.config.rules[0])).signals.map(item => item.decision), ['useful'])
})

for (const first of [1, 2]) test(`the newer feedback survives when revision ${first} writes first`, async t => {
  const delayed = [Promise.withResolvers(), Promise.withResolvers()]
  const f = fixture(({ metadata }) => delayed[metadata.revision - 1].promise)
  await f.watch.tick()
  const { id } = f.watch.list()[0]
  await f.watch.respond(id, 'useful')
  await settleStart(f.watch)
  const resumed = new ProactiveWatch(f.options)
  const writers = [f.watch, resumed]
  t.after(async () => {
    for (const wait of delayed) wait.resolve()
    await Promise.all(writers.map(watch => watch.close()))
  })
  await resumed.respond(id, 'incorrect')
  await settleStart(resumed)
  if (first === 1) {
    f.watch.emit()
    assert.equal(f.saved().proposals[0].feedback, 'incorrect')
  }
  for (const index of [first - 1, 2 - first]) {
    delayed[index].resolve()
    await writers[index].feedbackInflight
    assert.equal(f.saved().proposals[0].feedback, 'incorrect')
  }
  assert.deepEqual(f.options.feedbackStore.list().map(row => row.metadata.revision), [2])
  assert.deepEqual((await feedbackFor(resumed, resumed.config.rules[0])).signals.map(item => item.decision), ['incorrect'])
  f.watch.emit()
  const restarted = new ProactiveWatch(f.options)
  t.after(() => restarted.close())
  assert.deepEqual(restarted.list()[0].feedbackLearning, { revision: 2, decision: 'incorrect', status: 'applied' })
  assert.deepEqual((await feedbackFor(restarted, restarted.config.rules[0])).signals.map(item => item.decision), ['incorrect'])
})

test('a feedback subject never splits an emoji at the length limit', async t => {
  const f = fixture(() => {})
  t.after(() => f.watch.close())
  await f.watch.tick()
  const proposal = f.watch.proposals[0]
  const prefix = '星'.repeat(119)
  proposal.advice = prefix + '🚀 Next launch'
  await f.watch.respond(proposal.id, 'useful')
  await settle(f.watch)
  assert.equal(proposal.feedbackLearning.status, 'applied')
  assert.equal((await feedbackFor(f.watch, f.watch.config.rules[0])).signals[0].subject, prefix)
})

test('recent feedback survives the row limit, including equal timestamp decisions', async t => {
  const f = fixture(() => {})
  t.after(() => f.watch.close())
  const rule = f.watch.config.rules[0], ruleVersionKey = feedbackRuleKey(rule)
  for (let i = 0; i < 520; i++) {
    const id = '00000000-0000-0000-0000-' + String(i).padStart(12, '0')
    const subject = 'Decision ' + i
    await f.options.feedbackStore.put(id, 'useful: ' + subject, {
      proposal_id: id, revision: 1, rule_id: rule.id, rule_version_key: ruleVersionKey,
      signals: [{ decision: 'useful', dimension: 'utility', subject, at: new Date(now + Math.floor(i / 2)).toISOString() }],
    })
  }
  const entry = await feedbackFor(f.watch, rule)
  assert.deepEqual(entry.signals.map(signal => signal.subject), Array.from({ length: 8 }, (_, index) => 'Decision ' + (512 + index)))
})

test('a legacy signal migrates once and stays scoped to its topic after restart', async t => {
  const f = fixture(() => {})
  t.after(() => f.watch.close())
  const rule = f.watch.config.rules[0]
  const signals = [{ decision: 'useful', dimension: 'utility', subject: 'Prior work', at: new Date(now).toISOString() }]
  f.watch.feedbackMemory.entries.push({ ruleId: rule.id, ruleVersionKey: feedbackRuleKey(rule), revision: 1, signals })
  assert.deepEqual((await feedbackFor(f.watch, rule)).signals, signals)
  assert.deepEqual(f.saved().feedbackMemory.entries, [])
  await f.watch.close()
  const resumed = new ProactiveWatch(f.options)
  t.after(() => resumed.close())
  assert.deepEqual((await feedbackFor(resumed, rule)).signals, signals)
  assert.equal(await feedbackFor(resumed, { ...rule, goal: 'A different topic' }), undefined)
  assert.equal(f.options.feedbackStore.list().length, 1)
})

test('stopped or changed topics cannot receive late memory writes', async () => {
  for (const stop of [true, false]) {
    let release
    const f = fixture(() => new Promise(resolve => { release = resolve }))
    await f.watch.tick(); await f.watch.respond(f.watch.list()[0].id, 'useful'); await settleStart(f.watch)
    let closing
    if (stop) closing = f.watch.close()
    else f.watch.config.rules[0].goal = 'Different topic'
    release({ subject: 'pending work', dimension: 'utility' }); await f.watch.feedbackInflight; await closing
    assert.equal(f.saved().feedbackMemory.entries.length, 0)
    await f.watch.close()
  }
})

test('queued work resumes after restart without replaying proposal actions', async () => {
  let calls = 0
  const f = fixture(async () => { calls++; return { subject: 'pending work', dimension: 'utility' } })
  await f.watch.tick(); await f.watch.respond(f.watch.list()[0].id, 'useful'); await f.watch.close()
  assert.equal(calls, 0)
  const resumed = new ProactiveWatch(f.options); resumed.start(); await settle(resumed)
  assert.equal(calls, 1); assert.equal(resumed.list()[0].feedbackLearning.status, 'applied')
  await resumed.close()
})

test('missing or failing SAG2 preserves committed feedback and truthful learning status', async () => {
  for (const refine of [undefined, async () => { throw Error('Private provider message') }]) {
    const f = fixture(refine); await f.watch.tick(); const p = f.watch.list()[0]
    await f.watch.respond(p.id, 'useful'); await settle(f.watch)
    assert.equal(f.watch.list()[0].feedback, 'useful')
    assert.equal(f.watch.list()[0].feedbackLearning.status, refine ? 'failed' : 'unavailable')
    assert.equal(f.saved().feedbackMemory.entries.length, 0)
    assert(!JSON.stringify(f.saved()).includes('Private provider message'))
    await f.watch.close()
  }
})

test('private checkpoint validates feedback learning and retains old checkpoint compatibility', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'odk-feedback-memory-'))); t.after(() => rm(directory, { recursive: true, force: true }))
  const store = proposalStateStore(join(directory, 'private', 'state.json'))
  store.save({ version: 1, proposals: [] })
  assert.deepEqual(store.load(), { version: 1, proposals: [] })
  const f = fixture(); await f.watch.tick(); await f.watch.respond(f.watch.list()[0].id, 'useful'); store.save(f.saved()); assert.deepEqual(store.load(), f.saved())
  for (const change of [{ entries: [{ ruleId: '__proto__' }], jobs: [] }, { entries: [], jobs: [{ proposalId: 'invalid' }] }]) assert.throws(() => store.save({ ...f.saved(), feedbackMemory: { version: 1, ...change } }))
  await f.watch.close()
})

test('learning persistence failure never publishes or reuses an uncommitted memory result', async () => {
  let fail = false
  const f = fixture(async () => ({ subject: 'pending work', dimension: 'utility' }))
  const save = f.watch.saveState
  f.watch.saveState = state => { if (fail && state.proposals.some(p => p.feedbackLearning?.status === 'applied')) throw Error('disk unavailable'); save(state) }
  await f.watch.tick(); const p = f.watch.list()[0]; await f.watch.respond(p.id, 'useful'); fail = true
  await settle(f.watch)
  assert.equal(f.saved().feedbackMemory.entries.length, 0)
  assert.equal(await feedbackFor(f.watch, f.watch.config.rules[0]), undefined)
  assert.equal(f.watch.list()[0].feedbackLearning.status, 'running')
  assert.deepEqual(f.options.feedbackStore.list(), [])
  await f.watch.close()
  const resumed = new ProactiveWatch(f.options)
  try {
    assert.equal(await feedbackFor(resumed, resumed.config.rules[0]), undefined)
    resumed.start()
    await settle(resumed)
    assert.deepEqual((await feedbackFor(resumed, resumed.config.rules[0])).signals.map(item => item.decision), ['useful'])
  } finally { await resumed.close() }
})

test('feedback commit failure rolls back its queued learning work', async () => {
  let calls = 0
  const f = fixture(async () => { calls++; return { subject: 'pending work', dimension: 'utility' } })
  await f.watch.tick(); const p = f.watch.list()[0]
  f.watch.saveState = () => { throw Error('disk unavailable') }
  await assert.rejects(f.watch.respond(p.id, 'useful'))
  await settle(f.watch)
  assert.equal(f.watch.list()[0].feedback, undefined)
  assert.equal(f.watch.feedbackMemory.jobs.length, 0); assert.equal(calls, 0)
  await f.watch.close()
})

test('host privacy policy suppresses raw feedback learning and derived memory reuse', async () => {
  let allowed = false, calls = 0
  const f = fixture(async input => { calls++; return { subject: 'pending work', dimension: input.metadata.signals[0].decision === 'snooze' ? 'timing' : 'utility' } }, { canRefineFeedbackMemory: () => allowed })
  await f.watch.tick(); const p = f.watch.list()[0]
  await f.watch.respond(p.id, 'useful'); await settle(f.watch)
  assert.equal(calls, 0); assert.equal(f.saved().feedbackMemory.jobs.length, 0)
  assert.equal(f.watch.list()[0].feedbackLearning.status, 'unavailable')
  allowed = true
  await f.watch.respond(p.id, 'snooze'); await settle(f.watch)
  assert.equal(calls, 1); assert.equal((await f.options.feedbackStore.list()).length, 1)
  allowed = false; f.count(2); await f.watch.tick()
  assert.equal(f.generation.at(-1).topics[0].feedbackMemory, undefined)
  await f.watch.close()
})

test('privacy withdrawal between feedback and inference prevents any raw input submission', async () => {
  let allowed = true, calls = 0
  const f = fixture(async () => { calls++; return { subject: 'pending work', dimension: 'utility' } }, { canRefineFeedbackMemory: () => allowed })
  await f.watch.tick(); await f.watch.respond(f.watch.list()[0].id, 'useful')
  allowed = false; await settle(f.watch)
  assert.equal(calls, 0); assert.equal(f.saved().feedbackMemory.jobs.length, 0)
  assert.equal(f.watch.list()[0].feedbackLearning.status, 'unavailable')
  await f.watch.close()
})

test('applying learned memory invalidates an older in-flight generation without replaying a handled occurrence', async () => {
  let releaseLearning, releaseGeneration
  const f = fixture(() => new Promise(resolve => { releaseLearning = resolve }))
  await f.watch.tick(); const p = f.watch.list()[0]
  await f.watch.respond(p.id, 'useful'); await settleStart(f.watch)
  const originalGenerate = f.watch.generate
  f.watch.generate = input => new Promise(resolve => { releaseGeneration = () => originalGenerate(input).then(resolve) })
  f.count(2); const generation = f.watch.tick()
  while (!releaseGeneration) await next()
  releaseLearning({ subject: 'pending work', dimension: 'utility' }); await f.watch.feedbackInflight
  releaseGeneration(); await generation
  assert.equal(f.watch.list().filter(item => item.status === 'pending').length, 0)
  f.watch.generate = originalGenerate; await f.watch.tick()
  assert.equal(f.generation.at(-1).topics[0].feedbackMemory.signals[0].decision, 'useful')
  const current = f.watch.list().find(item => item.status === 'pending')
  await f.watch.respond(current.id, 'incorrect'); await f.watch.close()
  const restored = new ProactiveWatch(f.options); await restored.tick()
  assert.equal(restored.list().some(item => item.status === 'pending'), false, 'handled occurrence remains suppressed with learned memory')
  await restored.close()
})

test('temporary runtime absence retains work that resumes when the selected plugin returns', async () => {
  const f = fixture(undefined); await f.watch.tick(); const p = f.watch.list()[0]
  await f.watch.respond(p.id, 'useful'); await f.watch.close()
  assert.equal(f.saved().feedbackMemory.jobs[0].status, 'unavailable')
  let calls = 0
  const resumed = new ProactiveWatch({ ...f.options, feedbackStore: fixtureSAG2({ beforePut: () => { calls++ } }).scope('resume', 'feedback') })
  resumed.start(); await settle(resumed)
  assert.equal(calls, 1); assert.equal(resumed.list()[0].feedbackLearning.status, 'applied')
  await resumed.close()
})

test('failed learning resumes at most once across restarts and an explicit same-decision retry remains possible', async () => {
  let calls = 0
  const f = fixture(async () => { calls++; throw Error('Transient provider failure') })
  await f.watch.tick(); const p = f.watch.list()[0]
  await f.watch.respond(p.id, 'incorrect'); await settle(f.watch); await f.watch.close()
  assert.equal(calls, 1); assert.equal(f.saved().feedbackMemory.jobs[0].attempts, 1)
  const resumed = new ProactiveWatch(f.options); resumed.start(); await settle(resumed); await resumed.close()
  assert.equal(calls, 2); assert.equal(f.saved().feedbackMemory.jobs[0].attempts, 2)
  const bounded = new ProactiveWatch(f.options); bounded.start(); await settle(bounded)
  assert.equal(calls, 2, 'restarts cannot create unbounded provider retries')
  bounded.feedbackStore = fixtureSAG2({ beforePut: () => { calls++ } }).scope('retry', 'feedback')
  await bounded.respond(p.id, 'incorrect'); await settle(bounded)
  assert.equal(calls, 3); assert.equal(bounded.list()[0].feedbackLearning.status, 'applied')
  assert.equal(bounded.list()[0].status, 'ignored', 'retry cannot reopen the handled occurrence')
  await bounded.close()
})

for (const metadata of [{ privateData: true }, { sourcePolicy: { skipAutomaticLearning: true } }]) {
  test(`host private source policy never queues or submits raw recommendation context ${JSON.stringify(metadata)}`, async () => {
    let calls = 0
    const f = fixture(async () => { calls++; throw Error('Private context must not reach a learner') }, { canRefineFeedbackMemory: () => true })
    await f.watch.tick(); const p = f.watch.proposals[0]; Object.assign(p, metadata)
    await f.watch.respond(p.id, 'useful'); await settle(f.watch)
    assert.equal(calls, 0); assert.equal(f.saved().feedbackMemory.jobs.length, 0)
    assert.equal(f.watch.list()[0].feedbackLearning.status, 'unavailable')
    await f.watch.close()
  })
}

test('proposal-history pressure cannot silently discard acknowledged pending learning work', async t => {
  let calls = 0
  const f = fixture(async () => { calls++; return { subject: 'pending work', dimension: 'accuracy' } })
  t.after(() => f.watch.close())
  await f.watch.tick(); const first = f.watch.list()[0]
  await f.watch.respond(first.id, 'incorrect')
  for (let count = 2; count <= 68; count++) { f.count(count); await f.watch.tick() }
  assert.equal(calls, 0, 'inference still awaits its timer boundary')
  assert(f.watch.list().some(p => p.id === first.id), 'unfinished learning retains its proposal authority and privacy context')
  assert.equal(f.saved().feedbackMemory.jobs.length, 1)
  await settle(f.watch)
  assert.equal(calls, 1); assert.equal((await feedbackFor(f.watch, f.watch.config.rules[0])).signals[0].decision, 'incorrect')
  assert.equal(f.watch.list().find(p => p.id === first.id).feedbackLearning.status, 'applied')
  await f.watch.close()
})

test('full feedback capacity preserves all work and reports backpressure on new recommendations', async t => {
  const f = fixture(async () => { throw Error('No timer may run during admission') })
  t.after(() => f.watch.close())
  for (let count = 1; count <= 64; count++) {
    f.count(count); await f.watch.tick(); const p = f.watch.list().find(item => item.status === 'pending')
    assert(p); await f.watch.respond(p.id, 'incorrect')
  }
  f.count(65); await f.watch.tick()
  assert.equal(f.saved().feedbackMemory.jobs.length, 64)
  assert.equal(f.watch.list().length, 64)
  assert.equal(f.watch.list().some(p => p.status === 'pending'), false)
  assert.match(f.watch.generationError, /容量已满/)
  await f.watch.close()
})

const withoutFeedback = ({ feedback: _feedback, feedbackLearning: _learning, ...proposal }) => proposal
async function completeAction(watch) {
  await watch.tick(); const p = watch.list()[0]
  await watch.presented([p.id])
  const completed = await watch.respond(p.id, 'accept', p.confirmation)
  assert.equal(completed.status, 'completed')
  return completed
}

for (const decision of ['useful', 'irrelevant', 'incorrect']) test(`completed action accepts ${decision} feedback without replay or terminal changes`, async t => {
  let executions = 0, saves = 0, calls = 0, release
  const f = fixture(input => { calls++; return new Promise(resolve => { release = () => resolve({ subject: 'pending work', dimension: { useful: 'utility', irrelevant: 'relevance', incorrect: 'accuracy' }[input.metadata.signals[0].decision] }) }) }, {
    execute: async () => { executions++; return { outcome: 'completed', text: 'Work inspected', receipt: { verified: true } } }, save: async () => { saves++ },
  })
  t.after(() => f.watch.close())
  const before = await completeAction(f.watch), handled = structuredClone(f.saved().handledOccurrences), config = structuredClone(f.watch.config)
  const receipt = await f.watch.respond(before.id, decision)
  assert.equal(receipt.feedback, decision); assert.equal(receipt.feedbackLearning.status, 'queued'); assert.equal(calls, 0)
  assert.deepEqual(withoutFeedback(receipt), withoutFeedback(before))
  const queuedRevision = receipt.feedbackLearning.revision
  await f.watch.respond(before.id, decision)
  assert.equal(f.saved().feedbackMemory.jobs.length, 1); assert.equal(f.watch.list()[0].feedbackLearning.revision, queuedRevision)
  await settleStart(f.watch); await f.watch.respond(before.id, decision); assert.equal(calls, 1)
  release(); await f.watch.feedbackInflight
  assert.equal(f.saved().feedbackMemory.jobs.length, 0); assert.equal(f.watch.list()[0].feedbackLearning.status, 'applied')
  const entryRevision = (await f.options.feedbackStore.list())[0].metadata.revision
  await f.watch.respond(before.id, decision); await settle(f.watch)
  assert.equal((await f.options.feedbackStore.list())[0].metadata.revision, entryRevision); assert.equal(calls, 1)
  assert.deepEqual(withoutFeedback(f.watch.list()[0]), withoutFeedback(before))
  assert.deepEqual(f.saved().handledOccurrences, handled); assert.deepEqual(f.watch.config, config); assert.equal(saves, 1)
  for (const invalid of ['accept', 'done', 'snooze', 'ignore', 'mute']) await assert.rejects(f.watch.respond(before.id, invalid, before.confirmation))
  assert.equal(executions, 1); assert.equal(saves, 1)
})

test('completed feedback retries failed or unavailable learning without repeating the action', async t => {
  for (const unavailable of [false, true]) {
    let executions = 0, fail = true, calls = 0
    const refine = async () => { calls++; if (fail) throw Error('Fixture unavailable'); return { subject: 'pending work', dimension: 'utility' } }
    const f = fixture(unavailable ? undefined : refine, { execute: async () => { executions++; return 'Work inspected' } })
    t.after(() => f.watch.close())
    const before = await completeAction(f.watch)
    await f.watch.respond(before.id, 'useful'); await settle(f.watch)
    assert.equal(f.watch.list()[0].feedbackLearning.status, unavailable ? 'unavailable' : 'failed')
    fail = false; f.watch.feedbackStore = fixtureSAG2({ beforePut: refine }).scope('retry', 'feedback')
    await f.watch.respond(before.id, 'useful'); await settle(f.watch)
    assert.equal(f.watch.list()[0].feedbackLearning.status, 'applied'); assert.equal(executions, 1)
    assert.equal(calls, unavailable ? 1 : 2); assert.deepEqual(withoutFeedback(f.watch.list()[0]), withoutFeedback(before))
  }
})

test('completed feedback commit failure rolls back and privacy denial preserves the receipt', async t => {
  for (const failSave of [false, true]) {
    let calls = 0
    const f = fixture(async () => { calls++; return { subject: 'pending work', dimension: 'utility' } }, {
      execute: async () => 'Work inspected', canRefineFeedbackMemory: () => false,
    })
    t.after(() => f.watch.close())
    const before = await completeAction(f.watch), handled = structuredClone(f.saved().handledOccurrences)
    if (failSave) {
      f.watch.saveState = () => { throw Error('Fixture disk failure') }
      await assert.rejects(f.watch.respond(before.id, 'useful'))
      assert.deepEqual(f.watch.list()[0], before); assert.equal(f.watch.feedbackMemory.jobs.length, 0)
    } else {
      await f.watch.respond(before.id, 'useful'); await settle(f.watch)
      assert.equal(f.watch.list()[0].feedbackLearning.status, 'unavailable')
      assert.deepEqual(withoutFeedback(f.watch.list()[0]), withoutFeedback(before))
    }
    assert.equal(calls, 0); assert.deepEqual(f.saved().handledOccurrences, handled)
  }
})

test('completed read-only Done learning retry preserves its original completion time', async t => {
  let calls = 0, fail = true
  const f = fixture(async () => { calls++; if (fail) throw Error('Fixture unavailable'); return { subject: 'pending work', dimension: 'completion' } })
  t.after(() => f.watch.close())
  await f.watch.tick(); const p = f.watch.proposals[0]
  p.action = null; p.confirmation = ''
  await f.watch.respond(p.id, 'done'); await settle(f.watch)
  assert.equal(f.watch.list()[0].feedbackLearning.status, 'failed')
  const before = f.watch.list()[0], handled = structuredClone(f.saved().handledOccurrences)
  f.watch.now = () => now + 1000; fail = false
  await f.watch.respond(p.id, 'done'); await settle(f.watch)
  assert.equal(f.watch.list()[0].feedbackLearning.status, 'applied'); assert.equal(calls, 2)
  assert.deepEqual(withoutFeedback(f.watch.list()[0]), withoutFeedback(before)); assert.deepEqual(f.saved().handledOccurrences, handled)
})

test('legacy completed category feedback retries only learning without replaying configuration changes', async t => {
  for (const decision of ['mute', 'ignore']) for (const status of ['failed', 'unavailable']) {
    let saves = 0, executions = 0, calls = 0
    const f = fixture(async () => { calls++; return { subject: 'pending work', dimension: 'relevance' } }, {
      execute: async () => { executions++; return 'Work inspected' }, save: async () => { saves++ },
    })
    t.after(() => f.watch.close())
    await completeAction(f.watch)
    if (decision === 'ignore') f.watch.config.version = 1
    const p = f.watch.proposals[0]
    p.feedback = decision; p.feedbackLearning = { revision: 1, decision, status }
    const before = structuredClone(p), config = structuredClone(f.watch.config), handled = structuredClone(f.saved().handledOccurrences)
    await f.watch.respond(p.id, decision); await settle(f.watch)
    assert.equal(f.watch.list()[0].feedbackLearning.status, 'applied'); assert.equal(calls, 1)
    assert.deepEqual(withoutFeedback(f.watch.list()[0]), withoutFeedback(before))
    assert.deepEqual(f.watch.config, config); assert.deepEqual(f.saved().handledOccurrences, handled)
    assert.equal(saves, 1); assert.equal(executions, 1)
  }
})
