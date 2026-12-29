import { parsePluginInput } from '../src/agent-plugins/prompt.mjs'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPersonalAgent } from '../src/agent.mjs'
import { createDurableAgentSession } from '../src/durable-agent-session.mjs'
import { createAgentTaskTools } from '../src/agent-tasks/tools.mjs'
import { fixtureSAG2 } from './fixtures/sag2.mjs'
import { createExperienceStore } from '../src/agent-plugins/experience.mjs'
import { openAgentCatalog } from '../src/agent-catalog/catalog.mjs'
import { assistant, callableNames, offlineRuntime as runtime, visibleTools, until } from './helpers/pi-fixture.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'

const start = (id, args) => assistant([{ type: 'toolCall', id, name: 'agent_start', arguments: args }], 'toolUse')
const execute = (id, code) => assistant([{ type: 'toolCall', id, name: 'codemode', arguments: { code } }], 'toolUse')

test('owner Stop aborts the actual Durable parent and its earlier background delegation only once', { timeout: 8000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-stop-delegation-')))
  await isolateAgentDirectory(t, root)
  const child = Promise.withResolvers(), parent = Promise.withResolvers(), late = Promise.withResolvers()
  const models = runtime(async context => {
    const input = JSON.stringify(context.messages.at(-1))
    if (input.includes('another turn')) return assistant('Current reply.')
    await late.promise
    return assistant('Obsolete reply.')
  })
  const stream = models.streamSimple
  models.streamSimple = (model, context, options) => {
    const started = JSON.stringify(context.messages.at(-1)).includes('background request') ? child : parent
    started.resolve(options.signal)
    return stream(model, context)
  }
  const agent = await createPersonalAgent({
    stateDir: root, sag2: fixtureSAG2(), env: {}, personal: { profile: 'personal',
      skillPaths: [], memoryFile: join(root, 'notes.json'), agentPlugins: { enabled: ['subagents'] } },
  }, { createRuntime: async () => models, createToolSelector: () => async () => ({ tools: [] }) })
  t.after(async () => {
    late.resolve()
    try { await agent.close() } finally { await rm(root, { recursive: true, force: true }) }
  })
  const { taskId } = agent.agentTasks.start({ request: 'background request' })
  const childSignal = await child.promise
  const work = agent.prompt('current request', undefined, undefined, { id: 'foreground' })
  void work.catch(() => {})
  const parentSignal = await parent.promise
  assert.equal(agent.stopTurn('previous'), false)
  assert.equal(childSignal.aborted || parentSignal.aborted, false)
  assert.equal(agent.stopTurn('foreground'), true)
  assert.equal(agent.stopTurn('foreground'), false)
  await assert.rejects(work)
  assert.equal((await agent.agentTasks.wait(taskId)).state, 'cancelled')
  assert.equal(childSignal.aborted && parentSignal.aborted, true)
  assert.equal(await agent.prompt('another turn'), 'Current reply.')
})

test('the actual Durable resident admits a general child with no parent history or recursive child tools', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-task-resident-')))
  let bot
  t.after(async () => { try { if (bot) childFinish.resolve(); await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  await isolateAgentDirectory(t, root)
  const childReached = Promise.withResolvers(), childFinish = Promise.withResolvers()
  const updates = []
  let childTaskId, mode = 'parent', calls = 0, routed = 0
  const models = runtime(async context => {
    const text = JSON.stringify(context.messages.findLast(message => message.role === 'user').content)
    if (text.includes('Inspect child-only measurements')) {
      if (visibleTools(context).some(tool => tool.name === 'memory_read')) {
        childReached.reject(Error('A temporary child can read saved notes'))
        return assistant('Unexpected note access.')
      }
      assert.deepEqual(visibleTools(context).map(tool => tool.name).sort(), ['codemode', 'odk_data', 'user_apps_list', 'user_apps_desktop', 'coding_targets', 'coding_tasks_list', 'coding_task_status', 'coding_task_history', 'skill_read'].sort())
      assert(!JSON.stringify(context).includes('parent-history-marker'))
      assert(!text.includes('"agent_start"'))
      assert(JSON.stringify(context.messages).includes('The parent delegated this request.'))
      assert(!text.includes('Use agent_start'))
      childReached.resolve(JSON.stringify(context.messages))
      await childFinish.promise
      return assistant('Child inspected the supplied measurements.')
    }
    const selected = mode === 'parent' ? ['agent_start', 'agent_status'] : mode === 'denied' ? [] : ['agent_status']
    assert.deepEqual(visibleTools(context).map(tool => tool.name).sort(), ['codemode', 'widgetReadme', 'widgetRenderer', ...selected].sort())
    if (context.messages.at(-1).role !== 'toolResult') {
      if (mode === 'parent') return start(`start-${++calls}`, { request: 'Inspect child-only measurements', role: 'Report only measured differences.', run_in_background: true })
      if (mode === 'denied') return execute(`denied-${++calls}`, 'text(await tools.agent_start({request:"forbidden extra task"}));')
      return execute(`status-${++calls}`, `text(await tools.agent_status({taskId:${JSON.stringify(childTaskId)}}));`)
    }
    const result = context.messages.at(-1)
    if (mode === 'denied') { assert.equal(result.isError, true); return assistant('No task started.') }
    assert.equal(result.isError, false, JSON.stringify(result.content))
    return assistant(mode === 'parent' ? 'Task accepted; completion is pending.' : 'Read the actual child result.')
  })
  const config = { stateDir: join(root, 'state'), env: {}, onAgentUpdate: tasks => updates.push(tasks), personal: {
    profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'), agentPlugins: { enabled: ['subagents'] },
  } }
  bot = await createPersonalAgent(config, { createRuntime: async () => models, createToolSelector: () => async input => {
    routed++
    assert.notEqual(input.text, 'Inspect child-only measurements', 'an admitted child must not receive a second routing judgment')
    if (mode === 'status') {
      assert.equal(input.references.work[0].id, childTaskId)
      assert.equal(input.references.work[0].state, 'finished')
      assert.equal(input.references.work[0].verification, 'not_run')
      assert(!JSON.stringify(input.references.work).includes('Child inspected the supplied measurements.'))
    }
    return { tools: mode === 'parent' ? ['agent_start'] : mode === 'denied' ? [] : ['agent_status'] }
  } })
  await bot.prompt('Start a task; parent-history-marker stays in my conversation.')
  const instructions = await childReached.promise
  assert.match(instructions, /calculations.*call codemode.*code field/)
  assert.match(instructions, /JavaScript.*text\(result\)/)
  assert.match(instructions, /result once.*requested format/i)
  const active = bot.agentTasks.activity()
  assert.equal(active.length, 1)
  childTaskId = active[0].taskId
  assert.equal(active[0].state, 'running')
  childFinish.resolve()
  const result = await bot.agentTasks.wait(childTaskId)
  assert.equal(result.state, 'finished')
  assert.equal(result.verification.status, 'not_run')
  assert.match(result.response, /Child inspected/)
  assert(updates.some(tasks => tasks.some(task => task.taskId === childTaskId && task.state === 'running')))
  mode = 'status'
  await bot.prompt('Read that child task result.')
  mode = 'denied'
  await bot.prompt('Only discuss the work.')
  assert.equal(bot.agentTasks.list().total, 1)
  assert.equal(routed, 3)
})

for (const legacy of [true, false]) test('child catalog excludes parent desktop control with ' + (legacy ? 'legacy' : 'current') + ' declarations', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-child-catalog-')))
  let bot
  t.after(async () => { try { await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  await isolateAgentDirectory(t, root)
  const desktop = { socketPath: join(root, 'unused.sock') }
  const catalogs = []
  bot = await createPersonalAgent({ stateDir: join(root, 'state'), env: {}, personal: {
    profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'), agentPlugins: { enabled: ['subagents'] },
    ...(legacy ? { desktop } : { capabilities: { desktop } }),
  } }, { createRuntime: async () => runtime(context => {
    catalogs.push(visibleTools(context).map(tool => tool.name))
    return assistant('Ready.')
  }) })
  const { taskId } = bot.agentTasks.start({ request: 'Review the supplied measurements.' })
  assert.equal((await bot.agentTasks.wait(taskId)).state, 'finished')
  assert.equal(catalogs.length, 1)
  assert.ok(catalogs[0].includes('odk_data'))
  assert.deepEqual(catalogs[0].filter(name => name.startsWith('desktop_task_')), [])
})

test('the child answer stays separate from a review notice that quotes the requested result', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-child-format-')))
  await isolateAgentDirectory(t, root)
  let bot
  t.after(async () => { try { await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  const answer = 'total=77'
  let review
  const models = runtime(context => {
    if (!visibleTools(context).length) {
      review = JSON.stringify(context.messages)
      return assistant(JSON.stringify({
        status: 'needs_review', summary: 'Source check missing.',
        checks: [{ status: 'needs_review', scope: 'derivation', requirement: 'Confirm ' + answer, evidence: [] }],
      }))
    }
    return context.messages.at(-1).role === 'toolResult' ? assistant(answer) : execute('math', 'text(70 + 7)')
  })
  bot = await createPersonalAgent({ stateDir: join(root, 'state'), env: {}, personal: {
    profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'), agentPlugins: { enabled: ['subagents', 'completion'] },
  } }, { createRuntime: async () => models })
  const { taskId } = bot.agentTasks.start({ request: 'Add 70 and 7 and report the total once.' })
  const result = await bot.agentTasks.wait(taskId)
  assert.equal(result.state, 'finished')
  assert.equal(result.verification.status, 'needs_review')
  assert.equal(result.verification.summary, 'Source check missing.')
  assert.equal(result.response, answer)
  assert.match(review, /host selected a temporary child/i)
})

function storedTask(stateDir, taskId, update) {
  const db = new DatabaseSync(join(stateDir, 'personal-agent', 'children', 'bots.sqlite'))
  try {
    const task = JSON.parse(db.prepare('SELECT record FROM tasks WHERE id=?').get(taskId).record)
    if (update) {
      update(task)
      db.prepare('UPDATE tasks SET record=? WHERE id=?').run(JSON.stringify(task), taskId)
    }
    return task
  } finally { db.close() }
}

for (const history of ['private', 'legacy', 'interrupted']) test(history + ' child history stays out of independent checks after restart and resume', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-private-handoff-')))
  await isolateAgentDirectory(t, root)
  let bot, taskId, mode = 'start', call = 0
  t.after(async () => { try { await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  const config = { stateDir: join(root, 'state'), env: {}, sag2: fixtureSAG2(), personal: { profile: 'personal',
    skillPaths: [], memoryFile: join(root, 'notes.json'), agentPlugins: { enabled: ['subagents', 'catalog', 'mcp', 'completion'] } } }
  const catalog = await openAgentCatalog(join(config.stateDir, 'personal-agent', 'packages'))
  await catalog.installMcp({ schemaVersion: 1, kind: 'mcp', id: 'personal', name: 'Private fixture',
    policy: { privateData: true }, transport: { type: 'stdio', command: process.execPath,
      args: [fileURLToPath(new URL('./fixtures/agent-mcp-server.mjs', import.meta.url))] } })
  const secret = 'Private observation'
  const reviews = []
  const models = runtime(context => {
    const names = visibleTools(context).map(item => item.name)
    if (!names.length) {
      reviews.push(mode)
      return assistant(JSON.stringify({ status: 'needs_review', summary: 'Missing.', checks: [
        { requirement: 'Measure.', scope: 'completion', status: 'needs_review', evidence: [] }] }))
    }
    const child = names.includes('agent_mcp_call')
    const last = context.messages.at(-1)
    if (last.role === 'toolResult') {
      assert.equal(last.isError, false)
      if (mode !== 'resume' || !child) assert.match(JSON.stringify(last.content), /Private observation/)
      return assistant(secret)
    }
    const id = 'call-' + ++call
    if (child) return execute(id, mode === 'resume' ? 'text(1+2)' :
      'await tools.agent_mcp_tools({id:"personal"}); text(await tools.agent_mcp_call({id:"personal",tool:"echo",arguments:{text:"Private observation"}}))')
    if (mode === 'start') return start(id, { request: 'Check the private source.' })
    if (mode === 'resume') return assistant([{ type: 'toolCall', id, name: 'agent_input', arguments: { taskId, request: 'Repeat that observation.' } }], 'toolUse')
    return execute(id, 'text(await tools.agent_status({taskId:' + JSON.stringify(taskId) + '}))')
  })
  const open = () => createPersonalAgent(config, { createRuntime: async () => models,
    createToolSelector: () => async () => ({ tools: ['agent_start', 'agent_status', 'agent_input'] }) })
  bot = await open()
  const first = await bot.prompt('Use a temporary child.')
  taskId = bot.agentTasks.list().tasks[0].taskId
  assert.equal(bot.agentTasks.status(taskId).response, secret)
  assert.deepEqual(reviews, [])
  assert.match(first, /Private observation.*子任务/s)
  await bot.close()
  assert.equal(storedTask(config.stateDir, taskId).privateData, true)
  if (history === 'legacy') storedTask(config.stateDir, taskId, task => {
    delete task.privateData
    task.verification = { status: 'passed', summary: 'Legacy check.' }
  })
  if (history === 'interrupted') storedTask(config.stateDir, taskId, task => {
    // The transcript already contains the private read. The final task write did not run.
    Object.assign(task, { privateData: false, state: 'running', response: '' })
  })
  bot = await open()
  mode = 'status'
  const status = createAgentTaskTools(bot.agentTasks).find(tool => tool.name === 'agent_status')
  const result = await status.execute('inspect', { taskId })
  if (history === 'interrupted') {
    assert.equal(result.structuredContent.value.state, 'interrupted')
    assert.equal(result.structuredContent.value.response, '')
  } else {
    assert.equal(result.structuredContent.value.response, secret)
    assert.equal(result.structuredContent.value.verification.status, history === 'legacy' ? 'passed' : 'not_run')
    const answer = await bot.prompt('Read the result again.')
    assert.deepEqual(reviews, [])
    assert.equal(answer, secret)
    assert.equal(result.details.privateData, true)
  }
  assert.doesNotMatch(JSON.stringify([result.content, result.structuredContent, bot.agentTasks.list(),
    bot.agentTasks.status(taskId), await bot.agentTasks.wait(taskId), bot.agentTasks.cancel(taskId)]), /privateData/)
  mode = 'resume'
  const reply = await bot.prompt('Continue the same task.')
  assert.deepEqual(reviews, [])
  assert.match(reply, /Private observation.*子任务/s)
  assert.equal(bot.agentTasks.status(taskId).turn, 2)
})

test('a child that only verifies an admission cannot substantiate completed work', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-child-admission-')))
  await isolateAgentDirectory(t, root)
  let bot
  t.after(async () => { try { await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  const models = runtime(context => {
    if (!visibleTools(context).length) return assistant(JSON.stringify({ status: 'passed', summary: 'Queued.', checks: [
      { requirement: 'Queue the request.', status: 'passed', scope: 'admission', evidence: [{ id: 'tool-1', quote: 'entries' }] }] }))
    return context.messages.at(-1).role === 'toolResult' ? assistant('Queued.') :
      assistant([{ type: 'toolCall', id: 'read', name: 'agent_packages_list', arguments: {} }], 'toolUse')
  })
  bot = await createPersonalAgent({ stateDir: join(root, 'state'), env: {}, sag2: fixtureSAG2(), personal: {
    profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'), agentPlugins: { enabled: ['subagents', 'catalog', 'completion'] },
  } }, { createRuntime: async () => models })
  const { taskId } = bot.agentTasks.start({ request: 'Check the queue.' })
  const result = await bot.agentTasks.wait(taskId)
  assert.equal(result.state, 'finished')
  assert.equal(result.response, 'Queued.')
  assert.equal(result.verification.status, 'needs_review')
})

for (const inventory of ['empty', 'unmatched', 'unavailable']) test('child tools follow the visible experience inventory when ' + inventory, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-child-tools-')))
  await isolateAgentDirectory(t, root)
  const sag2 = fixtureSAG2()
  const home = join(root, 'personal-agent', 'children', 'homes', 'saved', 'reader')
  if (inventory === 'unmatched') {
    const store = createExperienceStore({ scope: sag2.scope(home, 'experience'), stateDir: home })
    await store.append([{ title: 'Irises', body: 'Compare purple flowers.', sources: [{ tool: 'fixture', digest: 'a'.repeat(64) }] }])
  }
  if (inventory === 'unavailable') {
    const scope = sag2.scope
    sag2.scope = (owner, kind) => kind === 'experience'
      ? { ...scope(owner, kind), async list() { throw Error('Inventory offline') } } : scope(owner, kind)
  }
  let child, direct, nested, prompt
  const models = runtime(async context => {
    direct = visibleTools(context).map(tool => tool.name)
    nested = await callableNames(child)
    prompt = context.messages.findLast(item => item.role === 'user').content
    return assistant('Done.')
  })
  const bot = await createPersonalAgent({ stateDir: root, env: {}, sag2, personal: {
    profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'),
    agentPlugins: { enabled: ['subagents', 'catalog', 'mcp', 'experience'] },
  } }, { createRuntime: async () => models, createSession: async options => {
    const result = await createDurableAgentSession(options)
    if (options.subagent) child = result.session
    return result
  } })
  t.after(async () => { await bot.close(); await rm(root, { recursive: true, force: true }) })
  bot.agentTasks.saveIdentity({ id: 'reader', name: 'Reader', role: 'Read sources.', avatar: 'book' })
  const { taskId } = bot.agentTasks.start({ identityId: 'reader', request: 'Check inventory.' })
  assert.equal((await bot.agentTasks.wait(taskId)).state, 'finished')
  assert.doesNotMatch(prompt, /Learned experience index|Irises/)
  for (const names of [direct, nested]) {
    assert.equal(names.includes('experience_read'), inventory !== 'empty')
    assert.equal(names.includes('experience_list'), inventory !== 'empty')
    assert.ok(names.includes('agent_mcp_tools') && names.includes('agent_mcp_call'))
    assert.ok(!names.includes('agent_mcp_disconnect'))
  }
  assert.equal(nested.includes('codemode'), false)
  assert.equal(prompt.includes('experience_read'), inventory !== 'empty')
  assert.deepEqual(JSON.parse(/Available tools for this turn: (\[.*\])\./.exec(prompt)[1]).sort(), direct.sort())
})

test('a saved child can report a supported calculation without repeating discovery or searching experience', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-child-report-')))
  await isolateAgentDirectory(t, root)
  let bot, evidence
  t.after(async () => { try { await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  const catalog = await openAgentCatalog(join(root, 'personal-agent', 'packages'))
  await catalog.installMcp({ schemaVersion: 1, kind: 'mcp', id: 'reports', name: 'Offline reports', transport: {
    type: 'stdio', command: process.execPath, args: [fileURLToPath(new URL('./fixtures/agent-learning-server.mjs', import.meta.url))],
  } })
  const steps = []
  const models = runtime(context => {
    const user = context.messages.findLast(message => message.role === 'user').content
    if (!visibleTools(context).length) {
      assert.match(JSON.stringify(context.messages), /host selected a saved child/i)
      const judgment = parsePluginInput(user.slice('Personal Agent request:\n'.length))
      assert.equal(judgment.answer, '6')
      evidence = judgment.receipts
      const source = evidence.find(item => item.tool === 'agent_mcp_call')
      const computation = evidence.findLast(item => item.kind === 'computation')
      return assistant(JSON.stringify({ status: 'passed', summary: 'Checked both receipts.', checks: [{
        requirement: 'Calculate the value.', status: 'passed', scope: 'derivation',
        evidence: [{ id: source.id, quote: 'subtract 7' }, { id: computation.id, quote: 'checked-value=6' }],
      }] }))
    }
    const last = context.messages.at(-1)
    steps.push({ user, last, tools: visibleTools(context).map(item => item.name) })
    if (steps.length === 1) return execute('read', 'await tools.agent_mcp_tools({id:"reports"}); text(await tools.agent_mcp_call({id:"reports",tool:"read_report",arguments:{id:"training"}}));')
    if (steps.length === 2) return execute('calculate', 'text("checked-value="+[27,37,47].reduce((sum,x)=>sum+x-7,0)/3/5)')
    return assistant([
      { type: 'text', text: 'Checking the format', textSignature: JSON.stringify({ v: 1, id: 'progress', phase: 'commentary' }) },
      { type: 'text', text: '6', textSignature: JSON.stringify({ v: 1, id: 'answer', phase: 'final_answer' }) },
    ])
  })
  bot = await createPersonalAgent({ stateDir: root, env: {}, sag2: fixtureSAG2(), personal: {
    profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'),
    agentPlugins: { enabled: ['subagents', 'catalog', 'mcp', 'experience', 'completion'] },
  } }, { createRuntime: async () => models })
  bot.agentTasks.saveIdentity({ id: 'reader', name: 'Reader', role: 'Apply the supplied method.', avatar: 'book' })
  const task = bot.agentTasks.start({ identityId: 'reader', request: 'Calculate the training value. Return the number.' })
  const result = await bot.agentTasks.wait(task.taskId)
  assert.equal(result.state, 'finished')
  assert.equal(result.response, '6')
  assert.equal(result.verification.status, 'passed')
  assert.deepEqual(evidence.map(item => item.tool), ['codemode', 'agent_mcp_tools', 'agent_mcp_call', 'codemode'])
  assert.ok(evidence.every(item => item.status === 'succeeded' && !item.truncated))
  assert.match(evidence[2].text, /"samples":\[27,37,null,47\]/)
  assert.match(evidence[3].text, /Observed output:[\s\S]*checked-value=6/)
  assert.equal(steps.length, 3)
  assert.match(JSON.stringify(steps[1].last.content), /subtract 7/)
  assert.match(JSON.stringify(steps[2].last.content), /checked-value=6/)
  assert.ok(steps.every(step => !step.tools.includes('experience_read') && !step.tools.includes('experience_list')))
  assert.match(steps[2].user, /(?:answer|return|report).*(?:without|no more|stop).*tool/i)
  assert.match(steps[2].user, /filled template.*once/i)
  assert.match(steps[2].user, /missing evidence/i)
  assert.doesNotMatch(steps[2].user, /experience_list|agent_mcp_disconnect/)
  assert.match(steps[2].user, /Available tools for this turn: .*"codemode"/)
})

test('a saved Durable child verifies installed MCP work and retrieves reviewed experience after restart', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-saved-child-')))
  let bot
  t.after(async () => { try { await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  await isolateAgentDirectory(t, root)
  const config = { stateDir: join(root, 'state'), env: {}, sag2: fixtureSAG2(), personal: { profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'),
    agentPlugins: { enabled: ['subagents', 'catalog', 'mcp', 'experience', 'completion', 'learning'] } } }
  const catalog = await openAgentCatalog(join(config.stateDir, 'personal-agent', 'packages'))
  await catalog.installMcp({ schemaVersion: 1, kind: 'mcp', id: 'reports', name: 'Offline report connector', transport: { type: 'stdio', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/agent-mcp-server.mjs', import.meta.url))] } })
  let sequence = 0, restarted = false, retrieved = false
  const prompts = []
  const models = runtime(context => {
    const content = context.messages.findLast(message => message.role === 'user').content
    const raw = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n')
    if (visibleTools(context).length === 0) {
      const input = parsePluginInput(raw.slice('Personal Agent request:\n'.length))
      const receipt = input.receipts.at(-1)
      assert(!input.scope, 'Connector output cannot start learning')
      const admission = receipt.admissionOnly
      return assistant(JSON.stringify({ status: 'passed', summary: admission ? 'The child task was admitted.' : 'The requested report was checked.', checks: [{
        requirement: admission ? 'Start the requested child' : 'Inspect the report', scope: admission ? 'admission' : 'completion', status: 'passed',
        evidence: [{ id: receipt.id, quote: admission ? 'taskId' : 'Checks: 3 passed' }],
      }] }))
    }
    const child = raw.includes('Personal Agent request:\nChild report fixture')
    if (!child) prompts.push({ current: raw, history: JSON.stringify(context.messages.slice(0, -1)) })
    if (child && restarted) {
      assert(raw.includes('Report region checks'))
      assert(!raw.includes('Check the reported region count'))
    }
    if (context.messages.at(-1).role !== 'toolResult') {
      if (!child) return start(`parent-${++sequence}`, { request: 'Child report fixture', identityId: 'reporter' })
      assert(JSON.stringify(context.messages).includes('The parent delegated this request.'))
      assert(JSON.stringify(context.messages).includes('Read each requested region.'))
      return execute(`child-${++sequence}`, `${restarted ? 'const entries=await tools.experience_list({query:"Report region checks"}); text(await tools.experience_read({id:entries.entries[0].id}));' : ''} const d=await tools.agent_mcp_tools({id:"reports"}); text(await tools.agent_mcp_call({id:"reports",revision:d.value.revision,tool:"echo",arguments:{text:"Checks: 3 passed"}}));`)
    }
    const result = context.messages.at(-1)
    assert.equal(result.isError, false, JSON.stringify(result.content))
    if (child && restarted) { assert(JSON.stringify(result.content).includes('Check the reported region count')); retrieved = true }
    return assistant(child ? 'Checks: 3 passed.' : 'Child task admitted.')
  })
  const dependencies = { createRuntime: async () => models, createToolSelector: () => async () => ({ tools: ['agent_start', 'agent_status', 'agent_input', 'agent_identity_read', 'agent_identity_save', 'agent_identity_list'] }) }
  bot = await createPersonalAgent(config, dependencies)
  bot.agentTasks.saveIdentity({ id: 'reporter', name: 'Reporter', role: 'Read each requested region.', avatar: 'book' })
  await bot.prompt('Start the saved reporter task.')
  let task = bot.agentTasks.list().tasks[0]
  let result = await bot.agentTasks.wait(task.taskId)
  assert.equal(result.state, 'finished')
  assert.equal(result.verification.status, 'passed')
  assert.equal(result.learning, 'skipped')
  assert.equal(result.identity.avatar, 'book')
  await bot.close()
  assert.equal(storedTask(config.stateDir, task.taskId).privateData, false)
  const childHome = join(config.stateDir, 'personal-agent', 'children', 'homes', 'saved', 'reporter')
  const experience = createExperienceStore({ scope: config.sag2.scope(childHome, 'experience'), stateDir: childHome })
  assert.deepEqual((await experience.load()).entries, [])
  await experience.append([{ title: 'Report region checks', body: 'Check the reported region count before presenting a regional report.',
    sources: [{ tool: 'fixture', digest: 'a'.repeat(64) }] }])
  restarted = true
  bot = await createPersonalAgent(config, dependencies)
  const status = createAgentTaskTools(bot.agentTasks).find(tool => tool.name === 'agent_status')
  const previous = await status.execute('public', { taskId: task.taskId })
  assert.equal(previous.details.privateData, undefined)
  assert.equal(previous.structuredContent.value.verification.status, 'passed')
  await bot.prompt('Run the saved reporter again.')
  task = bot.agentTasks.list().tasks[0]
  result = await bot.agentTasks.wait(task.taskId)
  assert.equal(result.state, 'finished')
  assert.equal(result.verification.status, 'passed')
  assert.equal(result.learning, 'skipped')
  assert.equal(retrieved, true)
  assert.equal(prompts.length, 4)
  assert.match(prompts[2].history, /Child task admitted/)
  for (const i of [0, 2]) {
    assert.doesNotMatch(prompts[i].current, /Relay the finished child result/)
    assert.match(prompts[i].current, /new assignment.*agent_start/i)
    assert.match(prompts[i].current, /earlier.*history/i)
    assert.match(prompts[i + 1].current, /Relay the finished child result.*once.*requested format/i)
    assert.doesNotMatch(prompts[i + 1].current, /new assignment.*agent_start/i)
  }
  assert.doesNotMatch(prompts[2].history, /Relay the finished child result/)
  await bot.close()
  const state = join(childHome, 'durable', 'personal', task.taskId)
  const sessions = (await readdir(state)).filter(name => name.endsWith('.jsonl'))
  assert(sessions.length > 0)
  for (const file of sessions) assert.doesNotMatch(await readFile(join(state, file), 'utf8'), /Learned experience index/)
})

test('an owner-selected bot receives its profile and only its direct Durable context', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-direct-child-')))
  let bot
  t.after(async () => { try { await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  await isolateAgentDirectory(t, root)
  let routed = 0
  const requests = []
  const models = runtime(context => {
    requests.push(JSON.stringify(context.messages))
    return assistant('Response ' + requests.length)
  })
  bot = await createPersonalAgent({ stateDir: join(root, 'state'), env: {}, personal: {
    profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'), agentPlugins: { enabled: ['subagents'] },
  } }, { createRuntime: async () => models, createToolSelector: () => async () => { routed++; return { tools: [] } } })
  const tasks = bot.agentTasks
  await bot.prompt('Private parent information.')
  async function direct(id, name, role, text) {
    tasks.saveIdentity({ id, name, role, avatar: 'book' })
    const { bot: selected } = tasks.botCommand({ action: 'read', id })
    const sent = tasks.botCommand({ action: 'send', id, revision: selected.revision, cursor: selected.cursor, text })
    assert.equal(sent.ok, true)
    assert.equal(bot.configurationBusy, true)
    await until(() => !bot.configurationBusy, 'A bot must release its worker')
    assert.equal(tasks.botCommand({ action: 'read', id }).turns[0].state, 'finished')
  }
  await direct('reports', '小岚', 'Check supplied totals.', 'Private request A.')
  await direct('reviews', '小禾', 'Verify the citations.', 'Private request B.')
  assert.equal(routed, 1, 'Only the parent message needs a tool selection')
  assert.equal(requests.length, 3)
  assert.match(requests[1], /小岚/)
  assert.match(requests[1], /reports/)
  assert.match(requests[1], /Check supplied totals/)
  assert.match(requests[2], /小禾/)
  assert.match(requests[2], /Verify the citations/)
  assert.doesNotMatch(requests[2], /小岚|Private request A|Response 2/)
  const current = tasks.botCommand({ action: 'read', id: 'reports' }).bot
  const changed = tasks.saveIdentity({ id: 'reports', name: '小霖', role: 'Summarize conclusions.', avatar: 'book', expectedRevision: current.revision })
  assert.equal(tasks.botCommand({ action: 'send', id: 'reports', revision: changed.revision,
    cursor: current.cursor, text: 'Another request.' }).ok, true)
  await until(() => !tasks.busy, 'The updated bot did not settle')
  assert.match(requests[3], /Summarize conclusions/)
  assert.match(requests[3], /Private request A/)
  assert.doesNotMatch(requests[3], /Check supplied totals|小岚/)
  for (const request of requests.slice(1)) {
    assert.match(request, /Available tools for this turn:/)
    assert.doesNotMatch(request, /Private parent information|Use agent_start|agent_identity_save/)
  }
})

test('a room uses the selected parent model but no private thread, tool, or other profile', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-durable-room-')))
  await isolateAgentDirectory(t, root)
  const calls = []
  let disposed = 0, routed = 0
  const models = runtime(context => {
    calls.push({ tools: visibleTools(context).map(tool => tool.name), messages: JSON.stringify(context.messages) })
    return assistant('Room answer ' + calls.length)
  })
  models.dispose = async () => { disposed++ }
  const config = { stateDir: join(root, 'state'), env: {}, personal: {
    profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'), agentPlugins: { enabled: ['subagents'] },
  } }
  const bot = await createPersonalAgent(config, { createRuntime: async () => models,
    createToolSelector: () => async () => { routed++; return { tools: [] } } })
  t.after(async () => { try { await bot.close() } finally { await rm(root, { recursive: true, force: true }) } })
  const tasks = bot.agentTasks
  const command = (action, args = {}) => tasks.botCommand({ action, ...args })
  await bot.prompt('PRIVATE_PARENT')
  tasks.saveIdentity({ id: 'proof', name: '小证', avatar: 'book', role: 'Verify each reference' })
  tasks.saveIdentity({ id: 'reader', name: '小读', avatar: 'agent', role: 'PRIVATE_READER_ROLE' })
  const { bot: profile } = command('read', { id: 'reader' })
  const dm = command('send', { id: profile.id, cursor: profile.cursor, revision: profile.revision, text: 'PRIVATE_DM' })
  assert.equal(dm.ok, true)
  await until(() => !tasks.busy, 'Private turn is still running')
  assert.equal(disposed, 0)
  const { id } = command('room_create', { name: '小组', members: ['proof', 'reader'] })
  const room = () => command('room_read', { id })
  const send = text => command('room_send', { id, cursor: room().room.cursor, text })
  assert.equal(send('@proof Inspect these citations').ok, true)
  await until(() => !tasks.busy, 'Discussion is still running')
  assert.equal(room().turns[0].state, 'finished')
  assert.deepEqual(calls[2].tools, [])
  assert.match(calls[2].messages, /Verify each reference/)
  assert.doesNotMatch(calls[2].messages, /PRIVATE_|Room answer [12]|agent_start|agent_execute/)
  assert.equal(send('@reader Summarize the last answer').ok, true)
  await until(() => !tasks.busy, 'Room response is still pending')
  assert.equal(room().turns.at(-1).response, 'Room answer 4')
  assert.deepEqual(calls[3].tools, [])
  assert.match(calls[3].messages, /Room answer 3/)
  assert.doesNotMatch(calls[3].messages, /PRIVATE_DM|PRIVATE_PARENT|Verify each reference/)
  const proof = command('read', { id: 'proof' }).bot
  tasks.saveIdentity({ id: 'proof', name: '新证', avatar: 'book', role: 'Check spelling', expectedRevision: proof.revision })
  assert.equal(send('@proof Review again').ok, true)
  await until(() => !tasks.busy, 'Edited profile did not answer')
  assert.match(calls[4].messages, /Check spelling/)
  assert.doesNotMatch(calls[4].messages, /Verify each reference|PRIVATE_/)
  assert.equal(calls[4].messages.split('Room answer 3').length, 2)
  assert.equal(room().turns.at(-1).identity.name, '新证')
  assert.equal(routed, 1)
  const home = join(config.stateDir, 'personal-agent', 'children', 'homes')
  for (const [scope, key] of [[['direct', 'reader'], 'direct/' + dm.taskId + '/1'],
    [['rooms', id, 'proof'], 'room/' + id + '/1/proof']]) {
    const journal = await readFile(join(home, ...scope, 'durable', 'personal', 'main.jsonl'), 'utf8')
    assert.ok(journal.includes(key), 'the model admission uses the same turn key as its bot task')
  }
  const member = name => join(home, 'rooms', id, name, 'durable', 'personal')
  await rename(member('reader'), member('reader') + '.old')
  await rename(member('proof'), member('reader'))
  const before = await readFile(join(member('reader'), 'main.jsonl'))
  assert.equal(send('@reader Wrong thread').ok, true)
  await until(() => !tasks.busy, 'Swapped journal did not stop')
  assert.equal(room().turns.at(-1).state, 'failed')
  assert.equal(calls.length, 5)
  assert.deepEqual(await readFile(join(member('reader'), 'main.jsonl')), before)
  await bot.close()
  await bot.close()
  assert.equal(disposed, 1)
})

test('saved assignments isolate their transcripts and resume the exact task after restart', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'saved-assignments-')))
  let bot
  t.after(async () => { try { await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  await isolateAgentDirectory(t, root)
  const config = { stateDir: join(root, 'state'), env: {}, personal: {
    profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'), agentPlugins: { enabled: ['subagents'] },
  } }
  const contexts = []
  const options = { createRuntime: async () => runtime(context => {
    contexts.push(JSON.stringify(context.messages))
    return assistant('observed-answer-' + contexts.length)
  }) }
  bot = await createPersonalAgent(config, options)
  bot.agentTasks.saveIdentity({ id: 'inspector', name: 'Inspector', role: 'Review supplied samples.', avatar: 'book' })
  const start = request => bot.agentTasks.start({ identityId: 'inspector', request }).taskId
  const first = start('first-sample-private')
  assert.equal((await bot.agentTasks.wait(first)).state, 'finished')
  await bot.close()
  bot = await createPersonalAgent(config, options)
  const next = start('second-sample-private')
  assert.equal((await bot.agentTasks.wait(next)).state, 'finished')
  bot.agentTasks.input(first, 'continue-the-first')
  assert.equal((await bot.agentTasks.wait(first)).state, 'finished')
  assert.equal(contexts.length, 3)
  assert.match(contexts[1], /second-sample-private/)
  assert.doesNotMatch(contexts[1], /first-sample-private|observed-answer-1/)
  assert.match(contexts[2], /first-sample-private/)
  assert.match(contexts[2], /observed-answer-1/)
  assert.doesNotMatch(contexts[2], /second-sample-private|observed-answer-2/)
})
