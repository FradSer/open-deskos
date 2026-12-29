import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createPersonalAgent } from '../src/agent.mjs'
import { createToolSelector, createToolTurn, guardTurnTools, proposalConfirmations } from '../src/turn-tools.mjs'
import { fixtureSAG2 } from './fixtures/sag2.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'
import { createDurableAgentSession } from '../src/durable-agent-session.mjs'
import { callableNames, fixtureModel, offlineRuntime, assistant, visibleTools } from './helpers/pi-fixture.mjs'

test('child procedure guidance follows only its current readable tools', async () => {
  const names = ['experience_list', 'experience_read', 'agent_skill_read']
  const allowed = new Set(names)
  const turn = createToolTurn({ child: true, catalog: () => names.map(name => ({ name })),
    canActivate: name => allowed.has(name), select: () => assert.fail('No parent selection') })
  const { context } = await turn.prepare('Use the requested procedure.')
  assert.match(context, /agent_skill_read.*Skill/)
  assert.match(context, /experience_read.*ref/)
  assert.match(context, /experience_list.*method/)
  allowed.delete('experience_read')
  allowed.delete('agent_skill_read')
  assert.doesNotMatch((await turn.prepare('Continue.')).context, /experience_read|agent_skill_read|read the full procedure/)
  allowed.clear()
  assert.equal((await turn.prepare('Finish.')).context, 'Available tools for this turn: [].')
})

async function resident(t, plans, agentPlugins) {
  const stateDir = await realpath(await mkdtemp(join(tmpdir(), 'odk-alma-selection-')))
  await isolateAgentDirectory(t, stateDir)
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const analyses = [], generations = []
  let session
  const callable = []
  const models = offlineRuntime(async context => {
    if (visibleTools(context).length === 0) {
      analyses.push(context)
      return assistant(plans.shift())
    }
    callable.push((await callableNames(session)).sort())
    generations.push(context)
    return assistant('Done.')
  })
  const bot = await createPersonalAgent({ stateDir, sag2: fixtureSAG2(), env: { ODK_JEV_PROVIDER: 'disabled' },
    personal: { profile: 'personal', agentPlugins, memoryFile: join(stateDir, 'memory.json'), skillPaths: [] } },
  { createRuntime: async () => models, createSession: async options => {
    const result = await createDurableAgentSession(options)
    session = result.session
    return result
  } })
  t.after(() => bot.close())
  return { bot, analyses, generations, callable }
}

test('the installed catalog can combine tools without a label and keep analysis out of the transcript', async t => {
  const { bot, analyses, generations, callable } = await resident(t, [
    'private-selection-marker {"tools":["bad"]}\n{"tools":["ODK_DATA","coding_task_status","odk_data","not_real"]}',
    '{"tools":[]}',
  ])
  assert.equal(await bot.prompt('Compare a reading and a task.'), 'Done.')
  assert.equal(await bot.prompt('Thank you.'), 'Done.')
  assert.equal(analyses.length, 2)
  assert.match(JSON.stringify(analyses[0]), /odk_data/)
  assert.match(JSON.stringify(analyses[0]), /coding_task_status/)
  assert.doesNotMatch(JSON.stringify(analyses[0]), /widget_create|session_continue|app_manage/)
  assert.equal(generations.length, 2)
  assert.deepEqual(visibleTools(generations[0]).map(t => t.name).sort(), ['codemode', 'coding_task_status', 'odk_data', 'widgetReadme', 'widgetRenderer'])
  assert.deepEqual(callable[0], ['coding_task_status', 'odk_data'])
  assert.deepEqual(callable[1], [])
  assert.deepEqual(visibleTools(generations[1]).map(t => t.name).sort(), ['codemode', 'widgetReadme', 'widgetRenderer'])
  for (const generation of generations) {
    const user = generation.messages.findLast(message => message.role === 'user').content
    const advertised = JSON.parse(/Available tools for this turn: (\[.*\])\./.exec(user)[1])
    assert.deepEqual(advertised.sort(), visibleTools(generation).map(tool => tool.name).sort())
  }
  assert.doesNotMatch(JSON.stringify(generations), /private-selection-marker|generation quality brief/)
})

test('only a failed analysis receives the available read-only fallback', async t => {
  const { bot, generations, callable } = await resident(t, ['invalid response', '{"tools":[]}'])
  assert.equal(await bot.prompt('Look into this.'), 'Done.')
  assert.equal(await bot.prompt('Wait.'), 'Done.')
  assert.ok(callable[0].some(name => name === 'skill_read'))
  assert.ok(callable[0].every(name => ['codemode', 'skill_read', 'agent_skill_read'].includes(name)))
  assert.deepEqual(callable[1], [])
  assert.deepEqual(visibleTools(generations[1]).map(t => t.name).sort(), ['codemode', 'widgetReadme', 'widgetRenderer'])
})

test('a displayed confirmation stays selection context after the host reserves its action', () => {
  const confirmation = '记住 watering：检查盆土后浇水'
  assert.deepEqual(proposalConfirmations([
    { id: 'reserved', status: 'executing', presented: true, confirmation },
    { id: 'unshown', status: 'pending', presented: false, confirmation },
    { id: 'old', status: 'completed', presented: true, confirmation },
  ]), [{ id: 'reserved', confirmation }])
})

test('mutation reservations cover concurrent calls and canonical arguments without caching fresh reads', async () => {
  let turn = 1, changes = 0, reads = 0, release
  const tools = guardTurnTools([
    { name: 'reviewed_change', execute: async () => { changes++; await new Promise(resolve => { release = resolve }); return { ok: true } } },
    { name: 'reviewed_read', annotations: { readOnlyHint: true }, execute: async () => ++reads },
  ], () => new Set(['reviewed_change','reviewed_read']), () => turn)
  const first = tools[0].execute('direct', { a: 1, nested: { x: 2, y: 3 } })
  await assert.rejects(tools[0].execute('nested', { nested: { y: 3, x: 2 }, a: 1 }), /already attempted/)
  assert.equal(changes, 1)
  release(); await first
  await assert.rejects(tools[0].execute('later', { a: 1, nested: { x: 2, y: 3 } }), /already attempted/)
  turn++
  const next = tools[0].execute('new-user-turn', { a: 1, nested: { x: 2, y: 3 } })
  release(); await next
  assert.equal(changes, 2)
  assert.equal(await tools[1].execute('read-1', {}), 1)
  assert.equal(await tools[1].execute('read-2', {}), 2)
})

test('ride status reconciliation remains a repeatable read after mutation reservation', async () => {
  const { createDidiTools } = await import('../src/didi/index.mjs')
  let count = 0
  const tools = guardTurnTools(createDidiTools({ snapshot: () => ({ sandbox: true }), status: async () => ({ phase: 'active', order: { sequence: ++count } }) }), () => new Set(['didi_status']))
  const status = tools.find(tool => tool.name === 'didi_status')
  assert.equal((await status.execute('before', {})).structuredContent.result.order.sequence, 1)
  assert.equal((await status.execute('reconcile', {})).structuredContent.result.order.sequence, 2)
})

test('aborting or superseding a turn immediately revokes its grants and cannot change the next selection', async () => {
  const slow = Promise.withResolvers()
  const catalog = () => [{ name: 'read', annotations: { readOnlyHint: true } }, { name: 'action' }]
  const turn = createToolTurn({ catalog, select: async ({ text }) => text === 'old' ? slow.promise : { tools: [text] } })
  const old = assert.rejects(turn.prepare('old'), /abort/i)
  const controller = new AbortController()
  await turn.prepare('read', controller.signal)
  await old
  slow.resolve({ tools: ['action'] })
  assert.deepEqual([...turn.getSelected()], ['read'])
  controller.abort()
  assert.equal(turn.getSelected(), undefined)
  await turn.prepare('action')
  assert.deepEqual([...turn.getSelected()], ['action'])
  turn.clear()
  assert.equal(turn.getSelected(), undefined)
})

test('selection references exclude private records and tolerate a missing watch', async () => {
  const id = '01234567-1234-1234-1234-0123456789ab'
  const issued = []
  const item = { id, kind: 'agent_task', state: 'finished', name: 'Report', verification: 'passed',
    updatedAt: new Date().toISOString(), args: 'PRIVATE_PAYLOAD' }
  let watch = { list: () => [
    { id, action: null, status: 'pending', offered: true, presented: true, evidence: 'PRIVATE_PAYLOAD' },
    { id: 'old', status: 'ignored', confirmation: 'PRIVATE_PAYLOAD', presented: true },
  ] }
  const turn = createToolTurn({ catalog: () => [{ name: 'history_search' }, { name: 'live' }],
    getWatch: () => watch, getWorkReferences: () => [item],
    select: async input => { issued.push(input); return { tools: ['history_search', 'live'] } } })
  await turn.prepare('private history')
  assert.deepEqual(issued[0].references.feedback, [{ id }])
  assert.equal(issued[0].references.work[0].name, 'Report')
  assert.doesNotMatch(JSON.stringify(issued[0]), /PRIVATE_PAYLOAD/)
  assert.deepEqual([...turn.getSelected()], ['history_search'])
  watch = {}
  item.name = '\nPRIVATE_PAYLOAD'
  await turn.prepare('next')
  assert.deepEqual(issued[1].references, {})
  assert.deepEqual(issued[1].history, [])
})

for (const stop of ['timeout', 'owner']) test('a pending history read observes the analysis ' + stop, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const history = Promise.withResolvers()
  const caller = new AbortController()
  let readSignal, calls = 0
  const turn = createToolTurn({
    timeoutMs: 50, getAnalysisContext: signal => { readSignal = signal; return history.promise },
    catalog: () => [{ name: 'read', annotations: { readOnlyHint: true } }, { name: 'action' }],
    select: async () => { calls++; return { tools: ['action'] } },
  })
  const result = turn.prepare('first', caller.signal)
  const done = stop === 'timeout' ? result : assert.rejects(result, { name: 'AbortError' })
  if (stop === 'timeout') t.mock.timers.tick(50)
  else caller.abort()
  const completed = await Promise.race([done.then(() => true), new Promise(resolve => setImmediate(() => resolve(false)))])
  assert.equal(completed, true, 'the reply is still waiting for history')
  assert.equal(readSignal.aborted, true)
  history.resolve([{ role: 'user', text: 'late' }])
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 0)
  if (stop === 'timeout') assert.deepEqual([...turn.getSelected()], ['read'])
  else assert.equal(turn.getSelected(), undefined)
})

test('analysis timeout keeps only installed read-only defaults even if selection finishes late', async () => {
  const slow = Promise.withResolvers()
  const turn = createToolTurn({ timeoutMs: 5, select: async () => slow.promise, catalog: () => [
    { name: 'skill_read', annotations: { readOnlyHint: false } }, { name: 'read', annotations: { readOnlyHint: true } },
    { name: 'action' },
  ] })
  await turn.prepare('wait')
  slow.resolve({ tools: ['action'] })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([...turn.getSelected()], ['read'])
})

test('a read-only owner request removes mutations before analysis and before Code Mode discovery', async t => {
  const { bot, analyses, callable } = await resident(t, [
    '{"tools":["odk_data","coding_task_start"]}', '{"tools":["coding_task_start"]}',
  ])
  const owner = { id: 'read-only-fixture', readOnly: true, bind: () => assert.fail('no mutation') }
  await bot.prompt('Read only.', undefined, undefined, owner)
  assert.doesNotMatch(JSON.stringify(analyses[0]), /- coding_task_start:/)
  assert.deepEqual(callable[0], ['odk_data'])
  await bot.prompt('Fresh turn.')
  assert.match(JSON.stringify(analyses[1]), /- coding_task_start:/)
  assert.deepEqual(callable[1], ['coding_task_start', 'coding_task_status'])
})

test('tool selection uses one presentable snapshot and excludes stale confirmations', async () => {
  const hidden = { id: 'old', confirmation: 'PRIVATE_HIDDEN', presented: true, status: 'pending' }
  const shown = { id: 'current', confirmation: 'Use this', presented: true, offered: true, status: 'pending' }
  let reads = 0, input
  const turn = createToolTurn({ select: async value => { input = value; return { tools: [] } }, catalog: () => [],
    getWatch: () => ({
      now: () => 20,
      list: () => [hidden],
      presentableProposals: () => { reads++; return [shown, { ...hidden, id: 'later', snoozedUntil: 30 }] },
    }) })
  await turn.prepare('Check')
  assert.equal(reads, 1)
  assert.deepEqual(input.references.confirmations, [{ id: shown.id, confirmation: shown.confirmation }])
  assert.doesNotMatch(JSON.stringify(input), /PRIVATE_HIDDEN/)
  turn.clear()
})

test('selecting a delegation tool alone never tells the parent to relay an old result', async () => {
  const tools = ['agent_start', 'agent_input', 'agent_status', 'agent_list']
  const catalog = () => tools.map(name => ({ name, annotations: { readOnlyHint: name === 'agent_status' } }))
  let selected
  const turn = createToolTurn({ catalog, select: async () => ({ tools: [selected] }) })
  for (selected of tools) {
    const { context } = await turn.prepare('Check my assignment.')
    assert.doesNotMatch(context, /Relay the finished child result|requested format|template/i)
  }
})

test('a staged installation needs candidate inspection, while installed inventory remains independently selectable', async () => {
  const install = 'agent_package_install', inspect = 'agent_package_candidate', list = 'agent_packages_list'
  const catalog = () => [install, inspect, list].map(name => ({ name, annotations: { readOnlyHint: name !== install } }))
  let tools = [inspect, install]
  const turn = createToolTurn({ catalog, select: async () => ({ tools }) })
  await turn.prepare('Install the staged package.')
  assert.deepEqual([...turn.getSelected()], [inspect, install])
  tools = [list]
  await turn.prepare('Which packages are installed?')
  assert.deepEqual([...turn.getSelected()], [list])
})

test('Alma pairs an operation only with installed read-only discovery or result tools', async () => {
  for (const [start, status] of [['agent_start', 'agent_status'], ['coding_task_start', 'coding_task_status'], ['desktop_task_start', 'desktop_task_result'], ['intent_save', 'odk_data']]) {
    const reader = { name: status, annotations: { readOnlyHint: true } }
    const turn = createToolTurn({ catalog: () => [{ name: start }, reader, { name: 'unrelated' }], select: async () => ({ tools: [start] }) })
    await turn.prepare('delegate')
    assert.deepEqual([...turn.getSelected()], [start, status])
    reader.annotations.readOnlyHint = false
    await turn.prepare('another request')
    assert.deepEqual([...turn.getSelected()], [start])
  }
})

test('Alma selector reads the previous public exchange from Durable after reopening and stops at a private turn', async t => {
  const stateDir = await realpath(await mkdtemp(join(tmpdir(), 'odk-previous-')))
  await isolateAgentDirectory(t, stateDir)
  t.after(() => rm(stateDir, { recursive: true, force: true }))
  const config = { stateDir, sag2: fixtureSAG2(), personal: { profile: 'personal', skillPaths: [] }, env: {} }
  const inputs = []
  let answer = 'previous', picks = []
  const open = () => createPersonalAgent(config, { createRuntime: async () => offlineRuntime(() => assistant(answer)),
    createToolSelector: () => async input => { inputs.push(input); return { tools: picks } } })
  let bot = await open()
  t.after(() => bot.close())
  await bot.prompt('older question')
  answer = 'x'.repeat(500) + 'cut'
  await bot.prompt('y'.repeat(500) + 'cut')
  await bot.close()
  bot = await open()
  picks = ['memory_read']
  answer = 'private answer'
  await bot.prompt('private question')
  assert.deepEqual(inputs.at(-1).history, [{ role: 'user', text: 'y'.repeat(500) }, { role: 'assistant', text: 'x'.repeat(500) }])
  picks = []
  await bot.prompt('unrelated')
  assert.deepEqual(inputs.at(-1).history, [])
})

for (const analysisTimeoutMs of [undefined, 60_000]) test(`the provider deadline aborts selection inside the turn budget (${analysisTimeoutMs ?? 'Alma default'})`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ready = Promise.withResolvers(), response = Promise.withResolvers()
  const models = offlineRuntime(() => response.promise)
  const stream = models.streamSimple
  models.streamSimple = (model, context, options) => {
    ready.resolve(options.signal)
    return stream(model, context)
  }
  const select = createToolSelector({ models, model: () => fixtureModel })
  const turn = createToolTurn({ select, analysisTimeoutMs, catalog: () => [{ name: 'intent_save' }] })
  const task = turn.prepare('Save a ROUTINE')
  const signal = await ready.promise
  t.mock.timers.tick((analysisTimeoutMs ?? 25_000) - 1)
  assert.equal(signal.aborted, false)
  t.mock.timers.tick(1)
  const aborted = signal.aborted
  response.resolve(assistant('{"tools":["intent_save"]}'))
  await task
  assert.equal(aborted, true)
  assert.equal(turn.getSelected().has('intent_save'), false)
})

test('a longer host budget permits late valid picks and still honors stop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const response = Promise.withResolvers()
  const turn = createToolTurn({ catalog: () => [{ name: 'intent_save' }], analysisTimeoutMs: 60_000,
    select: () => response.promise })
  const first = turn.prepare('Save a routine')
  t.mock.timers.tick(31_000)
  response.resolve({ tools: ['intent_save', 'unknown'] })
  await first
  assert.deepEqual([...turn.getSelected()], ['intent_save'])
  const stop = new AbortController()
  const second = turn.prepare('Save another routine', stop.signal)
  stop.abort()
  await assert.rejects(second, { name: 'AbortError' })
  assert.equal(turn.getSelected(), undefined)
})

test('the catalog names ROUTINE without authorizing tools by a keyword', async t => {
  const { bot, analyses, callable } = await resident(t, ['{"tools":[]}'], { enabled: ['intent'] })
  await bot.prompt('What is a ROUTINE?')
  for (const operation of ['list', 'save', 'mute']) {
    const line = analyses[0].systemPrompt.split('\n').find(s => s.startsWith(`- intent_${operation}:`))
    assert.match(line, /ROUTINE/)
  }
  assert.deepEqual(callable[0], [])
})

test('standalone tool selection uses the same opt-in schema as a resident', async () => {
  const models = offlineRuntime(() => assistant('{"tools":[]}'))
  const stream = models.streamSimple
  let payload
  models.streamSimple = (model, context, options) => {
    payload = options.onPayload?.({ model: model.id }, model)
    return stream(model, context)
  }
  const select = createToolSelector({ models, model: () => fixtureModel, schemaModel: fixtureModel.provider + '/' + fixtureModel.id })
  const decision = await select({ text: 'Say hello', tools: [], references: {}, history: [] })
  assert.deepEqual(decision.tools, [])
  assert.equal((await payload)?.text?.format?.name, 'tool_selection')
  assert.ok(!('enum' in (await payload).text.format.schema.properties.tools.items))
  for (const names of [['read', 'skill_read'], ['history_search']]) {
    const tools = names.map(name => ({ name, description: 'private-description' }))
    await select({ text: 'Show the status', tools, history: [], references: {} })
    const schema = (await payload).text.format.schema
    assert.deepEqual(schema.properties.tools.items.enum, names)
    assert.doesNotMatch(JSON.stringify(schema), /private-description/)
  }
})
