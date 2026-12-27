import { parsePluginInput } from '../src/agent-plugins/prompt.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPersonalAgent } from '../src/agent.mjs'
import { fixtureMem0 } from './fixtures/mem0.mjs'
import { createExperienceStore } from '../src/agent-plugins/experience.mjs'
import { openAgentCatalog } from '../src/agent-catalog/catalog.mjs'
import { assistant, offlineRuntime as runtime, visibleTools, until } from './helpers/pi-fixture.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'

const start = (id, args) => assistant([{ type: 'toolCall', id, name: 'agent_start', arguments: args }], 'toolUse')
const execute = (id, code) => assistant([{ type: 'toolCall', id, name: 'codemode', arguments: { code } }], 'toolUse')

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
  assert.match(await childReached.promise, /Code Mode.*calculation/)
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

test('a saved Durable child verifies installed MCP work and retrieves reviewed experience after restart', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-saved-child-')))
  let bot
  t.after(async () => { try { await bot?.close() } finally { await rm(root, { recursive: true, force: true }) } })
  await isolateAgentDirectory(t, root)
  const config = { stateDir: join(root, 'state'), env: {}, mem0: fixtureMem0(), personal: { profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'),
    agentPlugins: { enabled: ['subagents', 'catalog', 'mcp', 'experience', 'completion', 'learning'] } } }
  const catalog = await openAgentCatalog(join(config.stateDir, 'personal-agent', 'packages'))
  await catalog.installMcp({ schemaVersion: 1, kind: 'mcp', id: 'reports', name: 'Offline report connector', transport: { type: 'stdio', command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/agent-mcp-server.mjs', import.meta.url))] } })
  let sequence = 0, restarted = false, retrieved = false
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
  const childHome = join(config.stateDir, 'personal-agent', 'children', 'homes', 'saved', 'reporter')
  const experience = createExperienceStore({ scope: config.mem0.scope(childHome, 'experience'), stateDir: childHome })
  assert.deepEqual((await experience.load()).entries, [])
  await experience.append([{ title: 'Report region checks', body: 'Check the reported region count before presenting a regional report.',
    sources: [{ tool: 'fixture', digest: 'a'.repeat(64) }] }])
  restarted = true
  bot = await createPersonalAgent(config, dependencies)
  await bot.prompt('Run the saved reporter again.')
  task = bot.agentTasks.list().tasks[0]
  result = await bot.agentTasks.wait(task.taskId)
  assert.equal(result.state, 'finished')
  assert.equal(result.verification.status, 'passed')
  assert.equal(result.learning, 'skipped')
  assert.equal(retrieved, true)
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
