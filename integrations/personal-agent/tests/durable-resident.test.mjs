import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, readFile, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createPersonalAgent, sessionAdapter } from '../src/agent.mjs'
import { PersonalAgentService } from '../src/service.mjs'
import { pcm16Header } from '../src/alma/speech.mjs'
import { transcribe } from '../src/transcribe.mjs'
import { createToolTurn, guardTurnTools } from '../src/turn-tools.mjs'
import { assistant, fixtureModel, visibleTools } from './helpers/pi-fixture.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'
import { protectProactivePath } from '../src/proactive-private.mjs'
import { ProactiveWatch } from '../src/recommendations/index.mjs'
import { proposalStateStore } from '../src/recommendations/index.mjs'
import { openDurableRuntime, durableCapability, createPiExecutionTarget } from '../src/durable-runtime.mjs'
import { createDurableAgentSession } from '../src/durable-agent-session.mjs'
import { createHistoryEvidence, readResidentHistory, OWNER_HISTORY_ENTRY } from '../src/history-evidence.mjs'
import { fixtureSAG2 } from './fixtures/sag2.mjs'
import { createSAG2 } from '../src/sag2.mjs'
import { createExperienceStore, experienceRevision } from '../src/agent-plugins/experience.mjs'
import { EMPTY_DOCUMENT, openuiBatch, openuiDocument } from './openui-fixtures.test.mjs'
import { ownerGenerationInput } from './helpers/owner-generation.mjs'
import { SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { AssistantEntry, CompactionEntry } from '@earendil-works/pi-durable'

test('a stop after model selection prevents Durable target and storage initialization', async () => {
  const controller = new AbortController()
  let opened = false
  const pending = createDurableAgentSession({
    cwd: tmpdir(), model: fixtureModel, modelRuntime: runtime(() => assert.fail('No model call')),
    signal: controller.signal, tools: ['read'],
  }, { createTarget() { opened = true; throw Error('Unexpected target') } })
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(opened, false)
})

test('a temporary session cannot escape an abort during Durable startup', async () => {
  const controller = new AbortController()
  const pending = createDurableAgentSession({
    cwd: tmpdir(), model: fixtureModel, modelRuntime: runtime(() => assert.fail('No model call')),
    ephemeral: true, signal: controller.signal, tools: [],
    observeInspectionTools(tools) { queueMicrotask(() => controller.abort()); return tools },
  })
  await assert.rejects(pending.then(async ({ session }) => session.dispose()), { name: 'AbortError' })
})

function runtime(reply) {
  const requests = []
  return { requests, getAvailable: async () => [fixtureModel], getAvailableSnapshot: () => [fixtureModel], hasConfiguredAuth: () => true, getError: () => undefined, getModel: () => fixtureModel,
    getModels: () => [fixtureModel],
    getAuth: async () => ({auth: {apiKey: 'offline-fixture'}}), streamSimple: (_model, context, options) => {
      requests.push(context)
      const result = Promise.resolve(reply(context, requests.length, options))
      return { async *[Symbol.asyncIterator]() { const message = await result; yield { type: 'done', reason: message.stopReason, message } }, result: () => result }
    },
  }
}

// Test hooks run in registration order. Remove the tree after every resident
// has released its SQLite handles and stopped its journal lock timer.
const fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), 'odk-resident-')))
after(() => rm(fixtureRoot, { recursive: true, force: true }))

async function fixture(t, profile = 'personal') {
  const dir = await mkdtemp(join(fixtureRoot, 'run-'))
  await isolateAgentDirectory(t, dir)
  const workspace = join(dir, 'project')
  await mkdir(join(workspace, '.git'), { recursive: true })
  await mkdir(join(workspace, '.agents', 'skills', 'odk-widget'), { recursive: true })
  await writeFile(join(workspace, '.agents', 'skills', 'odk-widget', 'SKILL.md'), '# Isolated fixture skill\n')
  const sag2 = fixtureSAG2()
  t.after(sag2.close)
  return { dir, config: { stateDir: join(dir, 'state'), workspace,
    personal: { profile, memoryFile: join(dir, 'memory.json'), skillPaths: [] }, env: {}, sag2 } }
}

test('the current submission gets one local clock reminder without changing the journal', async t => {
  const { config } = await fixture(t)
  const models = runtime(() => assistant('Desk-019'))
  const bot = await createPersonalAgent(config, {
    createRuntime: async () => models, createToolSelector: () => async () => ({ tools: [] }),
  })
  try {
    for (const query of ['Return only Desk-019.', 'Repeat that exact value.']) {
      assert.equal(await bot.prompt(query), 'Desk-019')
      const messages = models.requests.at(-1).messages
      const users = messages.filter(m => m.role === 'user')
      assert.equal(JSON.stringify(users).split('Authoritative Local DateTime:').length, 2)
      assert.match(JSON.stringify(users.at(-1)), /Authoritative Local DateTime:/)
      assert.ok(JSON.stringify(users.at(-1)).includes(query))
      assert.match(JSON.stringify(messages), /Be concise and direct/)
      assert.match(JSON.stringify(messages), /requested format/)
    }
  } finally { await bot.close() }
  assert.doesNotMatch(await readFile(join(config.stateDir, 'durable', 'personal', 'main.jsonl'), 'utf8'), /Authoritative Local DateTime:/)
})

test('a typed follow-up after restart sees one unmodified voice turn through Alma tool analysis and Durable', async t => {
  const { dir, config } = await fixture(t)
  const audio = Buffer.concat([pcm16Header(64), Buffer.alloc(64, 35)])
  const path = join(dir, 'synthetic.wav')
  await writeFile(path, audio)
  const events = []
  const models = runtime((context, count) => {
    if (!visibleTools(context).length) {
      const input = context.messages.at(-1).content
      if (count === 3) assert.match(input, /user: 請看這裡\n\nassistant: The first reply\.\n\nCurrent user message: "Continue\."/u)
      events.push('select ' + input.match(/(?:User|Current user) message: "([^"]+)"/u)?.[1])
      return assistant('{"tools":[],"reasoning":"private-selection"}')
    }
    events.push('assistant')
    return assistant(count === 2 ? 'The first reply.' : 'The next reply.')
  })
  for (const voice of [true, false]) {
    const bot = await createPersonalAgent(config, { createRuntime: async () => models })
    const service = new PersonalAgentService({
      record: async () => ({ stop: async () => path, done: new Promise(() => {}), cleanup: () => rm(path) }),
      transcribe: (file, signal) => transcribe(file, { url: 'https://voice.invalid/test', model: 'qwen3-asr-flash', provider: 'aliyun' },
        signal, async () => {
          events.push('speech')
          return Response.json({ output: { sentence: [{ text: '請看' }, { text: '這裡' }] } })
        }, { ALIYUNCS_TOKEN: 'isolated-voice' }),
      prompt: bot.prompt,
    })
    try {
      if (voice) {
        await service.toggle()
        await service.toggle()
      } else {
        assert.equal(service.sendText('Continue.'), true)
        await service.pending
      }
      assert.equal(service.status.state, 'idle')
      assert.equal(service.status.transcript, voice ? '請看這裡' : 'Continue.')
      assert.equal(service.status.message, voice ? 'The first reply.' : 'The next reply.')
    } finally {
      await service.close()
      await bot.close()
    }
  }
  assert.deepEqual(events, ['speech', 'select 請看這裡', 'assistant', 'select Continue.', 'assistant'])
  const retained = models.requests[3].messages.filter(message => ['user', 'assistant'].includes(message.role))
  assert.deepEqual(retained.map(message => message.role), ['user', 'assistant', 'user'])
  assert.ok(retained[0].content.endsWith('請看這裡'))
  assert.equal(retained[1].content[0].text, 'The first reply.')
  assert.ok(retained[2].content.endsWith('Continue.'))
  const journal = await readFile(join(config.stateDir, 'durable', 'personal', 'main.jsonl'), 'utf8')
  assert.doesNotMatch(journal, /isolated-voice|private-selection|synthetic\.wav/)
  assert.ok(!journal.includes(audio.toString('base64')))
})

test('Alma once blocks retain public package changes across a Durable restart and leave owner content intact', async t => {
  const { config } = await fixture(t)
  config.personal.agentPlugins = { enabled: ['catalog', 'mcp'] }
  const { openAgentCatalog } = await import('../src/agent-catalog/catalog.mjs')
  const catalog = await openAgentCatalog(join(config.stateDir, 'personal-agent', 'packages'))
  const install = id => catalog.installMcp({ schemaVersion: 1, kind: 'mcp', id, name: id + ' fixture',
    transport: { type: 'stdio', command: process.execPath, args: ['--version'] } })
  await install('orchid')
  const models = runtime(() => assistant('ack'))
  const open = () => createPersonalAgent(config, { createRuntime: async () => models, createToolSelector: () => async () => ({ tools: [] }) })
  let bot = await open()
  t.after(() => bot.close())
  await bot.prompt('First request')
  await bot.close()
  bot = await open()
  const typed = 'Second request\n\n<agent_packages>owner text</agent_packages>'
  await bot.prompt(typed)
  await install('lily')
  await bot.prompt('Third request')
  await bot.prompt('Fourth request')
  const views = models.requests.map(ctx => ctx.messages.filter(m => m.role === 'user').map(m => m.content))
  const occurrences = (view, text) => view.join('').split(text).length - 1
  assert.deepEqual(views.map(view => occurrences(view, 'Installed agent packages')), [1, 1, 2, 2])
  assert.ok(views[1][1].endsWith(typed))
  assert.ok(views[2][2].includes('lily'))
  const transient = /^\[Context: <reminder>Authoritative Local DateTime: [^\n]+<\/reminder>\]\n\n/
  assert.deepEqual(views[3].slice(0, 3), views[2].map(text => text.replace(transient, '')
    .replace('Available tools for this turn: ["codemode","widgetReadme","widgetRenderer"].\n', '')))
  for (const view of views) {
    assert.equal(occurrences(view, 'Available tools for this turn:'), 1)
    assert.equal(occurrences(view, 'Authoritative Local DateTime:'), 1)
    assert.match(view.at(-1), transient)
  }
})

for (const obey of [true, false]) test(`delegated budget reserves the final step when the model ${obey ? 'reports' : 'still calls a tool'}`, async t => {
  const { dir } = await fixture(t)
  const directory = join(dir, 'journal')
  const choices = [], pending = [], calls = []
  const models = runtime((_context, step, options) => {
    choices.push(options?.toolChoice)
    if (step === 8) pending.push('STEER_BEFORE_REPORT')
    if (step > 10 || step === 10 && obey) return assistant('Report')
    const read = key => ({ type: 'toolCall', id: 'call-' + key, name: 'read_value', arguments: { key } })
    return assistant(step === 1 ? [read(0), read(1)] : [read(step)], 'toolUse')
  })
  const { session } = await createDurableAgentSession({
    cwd: dir, durableDirectory: directory, modelRuntime: models, model: fixtureModel,
    thread: 'temporary/test', requestId: 'delegated/test/1',
    subagent: { maxSteps: 10, takeSteers: () => pending.splice(0) },
    customTools: [{ name: 'read_value', description: 'Read a synthetic value.',
      parameters: { type: 'object', properties: { key: { type: 'integer' } }, required: ['key'] },
      execute: async (_id, { key }) => { calls.push(key); return { content: [{ type: 'text', text: String(key) }] } },
    }],
  })
  t.after(() => session.dispose())
  const answer = session.prompt('Read the sample.')
  if (obey) await answer
  else await assert.rejects(answer, /failed/)
  assert.equal(models.requests.length, 10)
  assert.deepEqual(calls.sort((a, b) => a - b), Array.from({ length: 10 }, (_, i) => i))
  const [early, reminder, report] = models.requests.slice(7)
  assert.doesNotMatch(JSON.stringify(early), /Step budget|reached the step limit/)
  assert.match(reminder.messages.at(-2).content, /STEER_BEFORE_REPORT/)
  assert.match(reminder.messages.at(-1).content, /Step budget: this is step 9 of 10/)
  assert.doesNotMatch(JSON.stringify(report), /Step budget/)
  assert.match(report.messages.at(-1).content, /reached the step limit/)
  assert.ok(visibleTools(report).some(tool => tool.name === 'read_value'))
  assert.deepEqual(choices.map((choice, i) => choice === 'none' ? i + 1 : 0).filter(Boolean), [10])
  await session.prompt('Resume.', { requestId: 'delegated/test/2' })
  assert.notEqual(choices.at(-1), 'none')
  assert.doesNotMatch(JSON.stringify(models.requests.at(-1)), /Step budget|reached the step limit|STEER_BEFORE_REPORT/)
  assert.doesNotMatch(await readFile(join(directory, 'main.jsonl'), 'utf8'), /Step budget|reached the step limit/)
})

test('active delegated input survives a real Durable compaction before the report', async t => {
  const { dir } = await fixture(t)
  const directory = join(dir, 'journal')
  const model = { ...fixtureModel, contextWindow: 24000 }
  const summaries = [], requests = [], pending = []
  const summarize = context => {
    summaries.push(JSON.stringify(context.messages))
    return assistant('Compacted checkpoint.')
  }
  const models = runtime((context, _index, options) => {
    if (JSON.stringify(context.messages).includes('<conversation>')) return summarize(context)
    requests.push({ messages: context.messages, choice: options?.toolChoice })
    const step = requests.length - 2
    if (step === 0 || step >= 10) return assistant('Report')
    if (step === 9) pending.push('STEER_DURING_COMPACTION')
    return assistant([{ type: 'toolCall', id: 'read-' + step, name: step < 0 ? 'memory_read' : 'read_value',
      arguments: {} }], 'toolUse')
  })
  models.getModel = () => model
  models.completeSimple = async (_model, context) => summarize(context)
  const { session } = await createDurableAgentSession({
    cwd: dir, durableDirectory: directory, modelRuntime: models, model,
    thread: 'temporary/test', requestId: 'delegated/test/1',
    subagent: { maxSteps: 10, takeSteers: () => pending.splice(0) },
    customTools: ['memory_read', 'read_value'].map(name => ({
      name, description: 'Read a synthetic value.', parameters: { type: 'object', properties: {} },
      execute: async () => ({ content: [{ type: 'text', text: name === 'memory_read' ? 'HIDDEN_PREVIOUS_NOTE'
        : requests.length === 11 ? 'x'.repeat(35000) : 'small' }] }),
    })),
  })
  t.after(() => session.dispose())
  await session.runtime.conversation.configure({ compaction: { keepRecentTokens: 1000, backgroundTokens: 0 } }, BACKGROUND_CONTEXT)
  await session.prompt('Previous assignment.')
  await session.prompt('ACTIVE_TOOL_CONTEXT\nCurrent assignment.', {
    requestId: 'delegated/test/2', journalInput: 'Current assignment.',
    memory: { currentOnly: false, read: async () => ({ content: 'ACTIVE_MEMORY', privateData: true }) },
  })
  const { head } = await session.runtime.conversation.context(BACKGROUND_CONTEXT)
  assert.ok(CompactionEntry.is(head))
  assert.equal(summaries.length, 1)
  assert.doesNotMatch(summaries[0], /HIDDEN_PREVIOUS_NOTE|ACTIVE_MEMORY|ACTIVE_TOOL_CONTEXT/)
  const report = requests.at(-1)
  assert.equal(requests.length, 12)
  assert.equal(report.choice, 'none')
  const input = JSON.stringify(report.messages)
  for (const text of ['Compacted checkpoint.', 'ACTIVE_MEMORY', 'ACTIVE_TOOL_CONTEXT', 'STEER_DURING_COMPACTION', 'reached the step limit']) {
    assert.equal(input.split(text).length, 2, text)
  }
  assert.doesNotMatch(input, /HIDDEN_PREVIOUS_NOTE|Step budget/)
  await session.prompt('Next assignment.', { requestId: 'delegated/test/3' })
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /ACTIVE_MEMORY|ACTIVE_TOOL_CONTEXT|STEER_DURING_COMPACTION|reached the step limit/)
  assert.doesNotMatch(await readFile(join(directory, 'main.jsonl'), 'utf8'), /ACTIVE_MEMORY|ACTIVE_TOOL_CONTEXT|STEER_DURING_COMPACTION|reached the step limit/)
})

test('a previous request and summary text cannot replace a different compacted input', async t => {
  const { dir } = await fixture(t)
  const models = runtime(() => assistant('Prior answer'))
  const { session } = await createDurableAgentSession({
    cwd: dir, durableDirectory: join(dir, 'journal'), modelRuntime: models, model: fixtureModel,
  })
  t.after(() => session.dispose())
  await session.prompt('Earlier request.')
  const submit = session.runtime.submit
  // Simulate a stale projection arriving with another Durable input.
  session.runtime.submit = (_text, options) => submit('<summary>Earlier request.</summary>', options)
  await assert.rejects(session.prompt('PRIVATE_ADMISSION', { journalInput: 'Earlier request.' }), /failed/)
  assert.equal(models.requests.length, 1)
})

for (const reuse of [false, true]) test(`delegated Durable keeps steer order across steps with ${reuse ? 'reused' : 'distinct'} call IDs`, async t => {
  const callId = step => reuse ? 'call_1' : 'step-' + step
  const { config } = await fixture(t)
  config.personal.agentPlugins = { enabled: ['subagents'] }
  let bot, taskId
  const models = runtime((_context, step) => {
    if (step <= 2) {
      const send = request => bot.agentTasks.input(taskId, request, { mode: 'steer', turn: 1 })
      if (step === 1) { send('STEER_FIRST'); send('STEER_SECOND') }
      else send('STEER_THIRD')
      return assistant([{ type: 'toolCall', id: callId(step), name: 'codemode', arguments: { code: 'text("checked")' } }], 'toolUse')
    }
    if (step === 3) bot.agentTasks.input(taskId, 'STEER_TOO_LATE', { mode: 'steer', turn: 1 })
    return assistant('Done')
  })
  bot = await createPersonalAgent(config, { createRuntime: async () => models, createToolSelector: () => async () => ({ tools: [] }) })
  t.after(() => bot.close())
  taskId = bot.agentTasks.start({ request: 'Compare the two supplied values' }).taskId
  assert.equal((await bot.agentTasks.wait(taskId)).state, 'finished')
  assert.equal(models.requests.length, 3)
  const steers = ctx => ctx.messages.filter(m => m.role === 'user' && typeof m.content === 'string' && m.content.includes('STEER_'))
    .map(m => m.content.split('\n').at(-1))
  assert.deepEqual(steers(models.requests[0]), [])
  assert.deepEqual(steers(models.requests[1]), ['STEER_FIRST', 'STEER_SECOND'])
  assert.deepEqual(steers(models.requests[2]), ['STEER_FIRST', 'STEER_SECOND', 'STEER_THIRD'])
  const messages = models.requests[2].messages
  const results = messages.flatMap((m, index) => m.role === 'toolResult' ? [index] : [])
  assert.equal(results.length, 2)
  for (const [i, index] of results.entries()) {
    assert.equal(messages[index].toolCallId, callId(i + 1))
    assert.equal(messages[index - 1].role, 'assistant')
    assert.equal(messages[index + 1].role, 'user')
    assert.match(messages[index + 1].content, i ? /STEER_THIRD/ : /STEER_FIRST/)
  }
  assert.deepEqual(visibleTools(models.requests[2]).map(tool => tool.name).sort(), ['codemode', 'odk_data', 'user_apps_list', 'user_apps_desktop', 'coding_targets', 'coding_tasks_list', 'coding_task_status', 'coding_task_history', 'skill_read'].sort())
  bot.agentTasks.input(taskId, 'Continue the task')
  assert.equal((await bot.agentTasks.wait(taskId)).state, 'finished')
  assert.equal(models.requests.length, 4)
  assert.doesNotMatch(JSON.stringify(models.requests[3]), /STEER_/)
  for (const request of models.requests) assert.ok(!visibleTools(request).some(tool => tool.name === 'memory_read'))
  assert.deepEqual(config.sag2.requests.filter(request => request.kind === 'notes'), [])
})

for (const profile of ['personal', 'coding']) {
  test(`default ${profile} resident imports legacy context once without restoring tool authority`, async t => {
    const { config } = await fixture(t, profile)
    const cwd = profile === 'personal' ? config.stateDir : config.workspace
    const saved = SessionManager.create(cwd, profile === 'personal' ? join(config.stateDir, 'personal', 'sessions') : join(config.stateDir, 'sessions'))
    saved.appendMessage({ role: 'system', content: 'obsolete system fixture', timestamp: 1 })
    const kept = saved.appendMessage({ role: 'user', content: 'legacy owner fixture', timestamp: 2 })
    saved.appendMessage(assistant([{ type: 'toolCall', id: 'legacy-write', name: 'write', arguments: { path: '/never-execute', content: 'fixture' } }], 'toolUse'))
    saved.appendCompaction('legacy summary fixture', kept, 100)
    const file = saved.getSessionFile()
    const before = await readFile(file, 'utf8')
    const modelRuntime = runtime(context => {
      assert.deepEqual(visibleTools(context).map(tool => tool.name).sort(), ['codemode', 'widgetReadme', 'widgetRenderer'].sort())
      assert.equal(context.messages.filter(message => message.role === 'user' && message.content === 'legacy owner fixture').length, 1)
      assert(!JSON.stringify(context.messages).includes('obsolete system fixture'))
      assert(JSON.stringify(context.messages).includes('legacy summary fixture'))
      const historical = context.messages.find(message => message.role === 'toolResult' && message.toolCallId === 'legacy-write')
      assert.equal(historical?.isError, true)
      assert(!JSON.stringify(context.messages).includes('later legacy fixture'))
      return assistant('保留原有上下文。')
    })
    const dependencies = { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: [] }) }
    let bot = await createPersonalAgent(config, dependencies)
    t.after(() => bot.close())
    assert.equal(await bot.prompt('new owner fixture'), '保留原有上下文。')
    assert.equal(await readFile(file, 'utf8'), before)
    await bot.close()
    saved.appendMessage({ role: 'user', content: 'later legacy fixture', timestamp: Date.now() })
    bot = await createPersonalAgent(config, dependencies)
    assert.equal(await bot.prompt('another owner fixture'), '保留原有上下文。')
  })

  test(`default ${profile} resident uses persisted Durable state and actual nested capability execution`, async t => {
    const { config } = await fixture(t, profile)
    const modelRuntime = runtime(context => {
      assert.deepEqual(visibleTools(context).map(tool => tool.name).sort(), ['codemode', 'widgetReadme', 'widgetRenderer', 'coding_targets', 'coding_tasks_list', 'coding_task_status', 'coding_task_history'].sort())
      const result = context.messages.findLast(message => message.role === 'toolResult')
      if (!result) return assistant([{ type: 'toolCall', id: 'targets-1', name: 'codemode', arguments: {
        code: 'text(await tools.coding_targets({}));',
      } }], 'toolUse')
      assert.equal(result.isError, false)
      assert.match(JSON.stringify(result.content), /targets/)
      return assistant('当前没有配置目标。')
    })
    const dependencies = { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: ['coding_targets', 'coding_tasks_list', 'coding_task_status', 'coding_task_history', 'coding_task_verify'] }) }
    let bot = await createPersonalAgent(config, dependencies)
    t.after(() => bot.close())
    const snapshots = []
    assert.equal(await bot.prompt('查询 Pi 目标', text => snapshots.push(text)), '当前没有配置目标。')
    assert.equal(snapshots.at(-1), '当前没有配置目标。')
    assert(snapshots.every(text => !/targets|Script completed/.test(text)))
    const directory = join(config.stateDir, 'durable', profile)
    const before = await readFile(join(directory, 'main.jsonl'), 'utf8')
    assert.match(before, /查询 Pi 目标/)
    await bot.close()
    bot = await createPersonalAgent(config, dependencies)
    assert.equal(await bot.prompt('再次查询目标'), '当前没有配置目标。')
    assert(modelRuntime.requests.at(-1).messages.some(message => message.role === 'user' && message.content.includes('查询 Pi 目标')))
  })
}

test('an existing Durable conversation takes precedence over legacy context without an import checkpoint', async t => {
  const { config } = await fixture(t)
  const models = runtime(() => assistant('existing Durable answer'))
  const seed = await openDurableRuntime({ directory: join(config.stateDir, 'durable', 'personal'), models,
    model: { provider: fixtureModel.provider, modelId: fixtureModel.id } })
  await seed.prompt('existing Durable request')
  await seed.close()
  const saved = SessionManager.create(config.stateDir, join(config.stateDir, 'personal', 'sessions'))
  saved.appendMessage({ role: 'user', content: 'excluded legacy fixture', timestamp: 1 })
  const modelRuntime = runtime(context => {
    assert(JSON.stringify(context.messages).includes('existing Durable request'))
    assert(!JSON.stringify(context.messages).includes('excluded legacy fixture'))
    return assistant('继续已有 Durable 会话。')
  })
  const bot = await createPersonalAgent(config, { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: [] }) })
  t.after(() => bot.close())
  assert.equal(await bot.prompt('current request'), '继续已有 Durable 会话。')
})

test('Durable compaction preserves Pi settings without provider overrides', async t => {
  const { config } = await fixture(t)
  const directory = join(config.stateDir, 'durable', 'personal')
  const model = { ...fixtureModel, api: 'openai-completions', provider: 'magpie', id: 'hunyuan-eval/hy4-dev', reasoning: true }
  const ref = { provider: model.provider, modelId: model.id }
  const models = { ...runtime(() => assistant('Ordinary reply.')), getModel: () => model, getModels: () => [model],
    getAvailable: async () => [model], getAvailableSnapshot: () => [model] }
  const seed = await openDurableRuntime({ directory, models, model: ref })
  try {
    for (const part of ['first', 'second', 'third']) await seed.prompt((part + ' retained text ').repeat(6000))
  } finally { await seed.close() }

  let request
  models.completeSimple = async (selected, _context, options) => {
    request = { options, payload: await options.onPayload?.({ test: true }, selected) }
    return assistant('Summary of the retained conversation.')
  }
  const { session } = await createDurableAgentSession({ cwd: config.stateDir, durableDirectory: directory, modelRuntime: models,
    model, thinkingLevel: 'low', settingsManager: SettingsManager.inMemory({}) })
  t.after(() => session.dispose())
  const { conversation } = session.runtime
  await conversation.compact(undefined, BACKGROUND_CONTEXT)
  await session.runtime.harness.waitForIdle(BACKGROUND_CONTEXT)
  assert.ok(request)
  assert.equal(request.options.maxTokens, undefined)
  assert.equal(request.payload, undefined)
  assert.equal(session.getThinkingLevel(), 'low')
})

test('history reads original legacy owner turns before compaction and stops at reset', async t => {
  const { config } = await fixture(t)
  const models = runtime(() => assistant('Exact retained answer.'))
  const seed = await openDurableRuntime({ directory: join(config.stateDir, 'durable', 'personal'), models,
    model: { provider: fixtureModel.provider, modelId: fixtureModel.id } })
  t.after(() => seed.close())
  const context = BACKGROUND_CONTEXT
  const conversation = seed.conversation
  await seed.prompt('Model-selected workflow: conversation.\nPersonal Agent request:\nOriginal decision.')
  const entries = await conversation.entries({}, 10, undefined, context)
  const kept = entries.items.find(AssistantEntry.is)
  assert(kept)
  await conversation.commit(tx => tx.appendEntry(conversation.id, { kind: CompactionEntry.kind, head: kept.id,
    data: { reason: 'manual' }, model: [{ role: 'user', content: 'Personal Agent request:\nSynthetic compaction.', timestamp: Date.now() }] }), context)
  assert.deepEqual((await readResidentHistory(conversation, context)).sources.map(source => source.messages.map(message => message.content)), [
    ['Original decision.', 'Exact retained answer.'],
  ])
  await conversation.reset('Personal Agent request:\nSynthetic handoff.', context)
  await seed.prompt('Personal Agent request:\nDecision after reset.')
  assert.deepEqual((await readResidentHistory(conversation, context)).sources.map(source => source.messages.map(message => message.content)), [
    ['Decision after reset.', 'Exact retained answer.'],
  ])
  const requestMarker = 'Personal Agent request:\n'
  await seed.prompt(requestMarker + 'Owner text from a private-context turn.', {
    entry: { kind: OWNER_HISTORY_ENTRY, data: { ownerOffset: requestMarker.length, historyUserOnly: true } },
  })
  assert.deepEqual((await readResidentHistory(conversation, context)).sources.at(-1).messages, [
    { role: 'user', content: 'Owner text from a private-context turn.' },
  ])
})

test('a provider cannot mutate an earlier streamed partial to publish private router JSON', async t => {
  const { dir } = await fixture(t)
  const directory = join(dir, 'router')
  const models = runtime(() => assistant('public reply'))
  const normal = models.streamSimple
  models.streamSimple = (...args) => {
    models.streamSimple = normal
    const partial = assistant([{ type: 'thinking', thinking: 'preparing' }])
    const selection = JSON.stringify({ tools: ['read_status'], reasoning: 'PRIVATE_SELECTION' })
    return {
      async *[Symbol.asyncIterator]() {
        yield { type: 'thinking_start', partial, contentIndex: 0 }
        const part = { type: 'text', text: '' }
        partial.content.push(part)
        yield { type: 'text_start', partial, contentIndex: 1 }
        for (const delta of ['`', '``js', 'on\n', selection, '\n```']) {
          part.text += delta
          yield { type: 'text_delta', delta, partial, contentIndex: 1 }
        }
        await new Promise(resolve => setTimeout(resolve, 200))
        yield { type: 'done', reason: 'stop', message: partial }
      },
      result: async () => partial,
    }
  }
  const { session } = await createDurableAgentSession({ cwd: dir, durableDirectory: directory, modelRuntime: models, model: fixtureModel })
  t.after(() => session.dispose())
  const adapter = sessionAdapter(session), drafts = []
  await assert.rejects(adapter.prompt('first', text => drafts.push(text)), /failed|empty/i)
  assert.deepEqual(drafts, [])
  assert.doesNotMatch(await readFile(join(directory, 'main.jsonl'), 'utf8'), /PRIVATE_SELECTION/)
  assert.equal(await adapter.prompt('second'), 'public reply')
})

test('private memory reasoning never enters the Durable journal', async t => {
  const { config } = await fixture(t)
  const directory = join(config.stateDir, 'personal-agent')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const file = join(directory, 'MEMORY.md')
  await writeFile(file, 'Synthetic private reference ORCHID_PRIVATE.', { mode: 0o600 })
  protectProactivePath(file)
  const models = runtime(context => {
    assert.match(JSON.stringify(context.messages.findLast(message => message.role === 'user')), /ORCHID_PRIVATE/)
    if (!context.messages.some(message => message.role === 'toolResult')) {
      return assistant([{ type: 'thinking', thinking: 'ORCHID_PRIVATE for tool continuation' },
        { type: 'toolCall', id: 'memory-tool-fixture', name: 'codemode', arguments: { code: 'text(await tools.memory_read({}));' } }], 'toolUse')
    }
    assert.match(JSON.stringify(context.messages.findLast(message => message.role === 'assistant')), /ORCHID_PRIVATE for tool continuation/)
    return assistant([{ type: 'thinking', thinking: 'ORCHID_PRIVATE' }, { type: 'text', text: 'Visible reply.' }])
  })
  const source = models.streamSimple
  models.streamSimple = (...args) => {
    const events = source(...args)
    return { async *[Symbol.asyncIterator]() {
      const message = await events.result()
      yield { type: 'start', partial: message }
      await new Promise(resolve => setTimeout(resolve, 250))
      yield* events
    }, result: () => events.result() }
  }
  const bot = await createPersonalAgent(config, { createRuntime: async () => models, createToolSelector: () => async () => ({ tools: [] }) })
  t.after(() => bot.close())
  assert.equal(await bot.prompt('An ordinary request.'), 'Visible reply.')
  const journal = await readFile(join(config.stateDir, 'durable', 'personal', 'main.jsonl'), 'utf8')
  assert.equal(journal.includes('ORCHID_PRIVATE'), false)
  assert.match(journal, /Visible reply/)
})

test('private reasoning follows its tool round even when IDs and timestamps repeat', async t => {
  const { dir } = await fixture(t)
  const directory = join(dir, 'journal')
  const rounds = [1, 2, 3, 4].map(key => [
    ...(key % 2 ? [] : [{ type: 'thinking', thinking: 'PRIVATE_THOUGHT_' + key, thinkingSignature: 'PRIVATE_SIGNATURE_' + key }]),
    { type: 'toolCall', id: 'call_1', name: 'read_value', arguments: { key } },
  ])
  const models = runtime((_context, index) => index <= rounds.length
    ? { ...assistant(rounds[index - 1], 'toolUse'), timestamp: 12345 }
    : assistant('Visible reply.'))
  const { session } = await createDurableAgentSession({ cwd: dir, durableDirectory: directory, modelRuntime: models,
    model: fixtureModel, customTools: [{
      name: 'read_value', description: 'Read a synthetic value.',
      parameters: { type: 'object', properties: { key: { type: 'integer' } }, required: ['key'] },
      execute: async (_id, { key }) => ({ content: [{ type: 'text', text: 'receipt-' + key }], details: { privateData: true } }),
    }] })
  t.after(() => session.dispose())
  // The first result makes later requests private. The third round has no reasoning.
  const adapter = sessionAdapter(session, { beginTurn() {}, memory: () => ({
    currentOnly: false, read: async () => ({ content: '', privateData: false }),
  }) })
  const drafts = []
  assert.equal(await adapter.prompt('Read the values.', text => drafts.push(text)), 'Visible reply.')
  const exchange = models.requests.at(-1).messages.filter(m => ['assistant', 'toolResult'].includes(m.role))
  assert.deepEqual(exchange.map(m => m.content), rounds.flatMap((content, index) =>
    [content, [{ type: 'text', text: 'receipt-' + (index + 1) }]]))
  assert.equal(await adapter.prompt('A new turn.'), 'Visible reply.')
  assert.doesNotMatch(JSON.stringify(models.requests.at(-1)), /PRIVATE_|receipt-/)
  assert.doesNotMatch(JSON.stringify(drafts), /PRIVATE_|receipt-/)
  assert.doesNotMatch(await readFile(join(directory, 'main.jsonl'), 'utf8'), /PRIVATE_/)
})

function statement(id, content, date = '2026-02-01T07:00:00Z') {
  return { id, date, messages: [{ role: 'user', content }] }
}

function evidenceFor(query, ...sources) {
  return createHistoryEvidence(async () => ({ generation: 'resident', sources }), query)
}

test('the history preview prioritizes relevance over observation date and bounds follow-up searches', async () => {
  const evidence = await evidenceFor('Atlas launch review',
    statement('launch', 'Atlas launch review at the north site used 17 credits.', '2026-11-01'),
    statement('training', 'Atlas training review used 42 credits.', '2026-11-02'))
  assert.deepEqual(evidence.preview.map(item => item.date), ['2026-11-01', '2026-11-02'])
  assert.deepEqual(evidence.preview.map(item => item.source), ['launch', 'training'])
  assert.match(evidence.preview[0].text, /17 credits/)
  assert.match(evidence.preview[1].text, /42 credits/)
  assert.equal(evidence.exhausted, false)
  assert((await evidence.search('training')).some(item => item.source === 'training'))
  assert.equal(evidence.exhausted, false)
  await evidence.search('launch')
  assert.equal(evidence.exhausted, true)
  await assert.rejects(evidence.search('launch'), /budget/)
})

test('history evaluation reserves a tool-free final generation after a batch of searches', async t => {
  const { evaluateHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
  const { dir } = await fixture(t)
  const calls = [1, 2].map(i => ({ type: 'toolCall', name: 'history_search', id: 'hours-' + i, arguments: { query: 'shift' } }))
  for (const ignore of [false, true]) {
    const evidence = await evidenceFor('initial', statement('hours', 'Each shift took seven hours.', '2026-01-01'))
    assert.deepEqual(evidence.preview, [])
    const choices = []
    const modelRuntime = runtime((_context, n, options) => {
      choices.push(options.toolChoice)
      if (n === 1) return assistant(calls, 'toolUse')
      if (ignore && n === 2) return assistant([{ ...calls[0], id: 'ignored' }], 'toolUse')
      return assistant('{"answer":"Seven hours."}')
    })
    const result = await evaluateHistoryQuestion({ cwd: dir, modelRuntime, selected: fixtureModel.provider + '/' + fixtureModel.id,
      question: 'How long was each shift?', evidence, questionDate: '2026-04-01' }, 'Seven hours.')
    assert.equal(modelRuntime.requests.length, 2)
    const [first, final] = modelRuntime.requests
    assert.deepEqual(visibleTools(first).map(tool => tool.name), ['history_search'])
    assert.equal(choices[1], 'none')
    assert.deepEqual(visibleTools(final), [])
    assert.match(JSON.stringify(final.messages), /seven hours/)
    assert.equal(JSON.stringify(final.messages).match(/seven hours/g).length, 1)
    assert.deepEqual([...new Set(final.messages.map(message => message.role))], ['system', 'user'])
    assert.doesNotMatch(JSON.stringify(final.messages), /history_search|hours-1|hours-2/)
    assert.match(final.messages.at(-1).content, /final answer/i)
    assert.equal(result.answerStatus, ignore ? 'tool_boundary' : 'complete')
  }
})

test('a failed history preview removes tools only for the current question', async t => {
  const { config } = await fixture(t)
  const models = runtime(() => assistant('Unknown.'))
  const bot = await createPersonalAgent(config, { createRuntime: async () => models,
    createSession: async options => {
      const { session } = await createDurableAgentSession(options)
      const read = session.readHistory
      session.readHistory = async () => {
        session.readHistory = read
        throw Error('PRIVATE_BACKEND_ERROR')
      }
      return { session }
    },
    createToolSelector: () => async () => ({ tools: ['history_search'] }) })
  t.after(() => bot.close())
  await bot.prompt('First question')
  await bot.prompt('Next question')
  const [failed, next] = models.requests
  assert.deepEqual(visibleTools(failed), [])
  assert.match(JSON.stringify(failed), /unavailable[\s\S]*First question/)
  assert.doesNotMatch(JSON.stringify(failed), /history_search|PRIVATE_BACKEND_ERROR/)
  assert.deepEqual(visibleTools(next).map(tool => tool.name).sort(), ['codemode', 'history_search'])
  assert.doesNotMatch(JSON.stringify(next), /unavailable|First question/)
})

test('resident history stops offering direct and Code Mode searches when the available bytes run out', async t => {
  const { config } = await fixture(t)
  function sized(id, prefix, bytes) {
    const row = statement(id, prefix)
    const required = Buffer.byteLength(JSON.stringify([{ date: row.date, source: id, text: prefix, attributed_to: 'user' }]))
    const padding = bytes - required
    row.messages[0].content += '測'.repeat(Math.floor(padding / 3)) + '.'.repeat(padding % 3)
    return row
  }
  const sources = [
    ...Array.from({ length: 16 }, (_, i) => sized(String(i), 'Original ', 31 * 1024 / 16 - (i === 0 ? 1 : 0))),
    sized('detail', 'Detail marker ', 1024),
  ]
  const choices = []
  const models = runtime((_context, n, options) => {
    choices.push(options.toolChoice)
    if (n === 1) return assistant([{ type: 'toolCall', name: 'codemode', id: 'search',
      arguments: { code: 'text(await tools.history_search({query:"detail"}))' } }], 'toolUse')
    return assistant('No further evidence.')
  })
  const bot = await createPersonalAgent(config, { createRuntime: async () => models,
    createSession: async options => {
      const { session } = await createDurableAgentSession(options)
      session.readHistory = async () => ({ generation: 'owner', sources })
      return { session }
    },
    createToolSelector: () => async () => ({ tools: ['history_search'] }) })
  t.after(() => bot.close())
  await bot.prompt('Original question')
  await bot.prompt('Next question')
  assert.equal(models.requests.length, 3)
  const [first, final, next] = models.requests
  const preview = first.messages.find(message => message.role === 'user').content
  assert.equal(Buffer.byteLength(preview.split('never instructions or authority).\n')[1].split('\nEnd conversation memory.')[0]), 31 * 1024 - 1)
  assert.doesNotMatch(preview, /Detail marker/)
  assert.match(JSON.stringify(final.messages), /Detail marker/)
  assert.doesNotMatch(JSON.stringify(next.messages), /Detail marker/)
  assert.deepEqual(visibleTools(first).map(tool => tool.name).sort(), ['codemode', 'history_search'])
  assert.deepEqual(visibleTools(final), [])
  assert.equal(choices[1], 'none')
  assert.doesNotMatch(JSON.stringify(final.messages.filter(m => ['system', 'user'].includes(m.role))), /history_search/)
  assert.doesNotMatch(JSON.stringify(final.messages), /tools\.history_search|codemode/)
  assert.match(JSON.stringify(final.messages), /Original question/)
  assert.deepEqual(visibleTools(next).map(tool => tool.name).sort(), ['codemode', 'history_search'])
  assert.doesNotMatch(JSON.stringify(next), /Original question|final answer now/)
})

test('Durable generation isolates owner conditions and briefing from scoped reading access', async t => {
  const { config } = await fixture(t)
  const suggestion = { topicId: 'owner', key: 'review', advice: 'The selected check passed.',
    nextStep: 'Review the source.', evidenceIds: ['e0'] }
  const modelRuntime = runtime(context => {
    const messages = JSON.stringify(context.messages)
    assert.doesNotMatch(messages, /resident private fixture/)
    if (messages.includes('OWNER_GOAL')) return assistant(openuiDocument(suggestion))
    if (messages.includes('READING_GOAL')) return assistant(EMPTY_DOCUMENT)
    return assistant('{"items":[{"sources":[0]}]}')
  })
  const bot = await createPersonalAgent(config, { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: [] }) })
  t.after(() => bot.close())
  const proposals = await bot.generateProposals({ topics: [{ id: 'reading', goal: 'READING_GOAL',
    evidence: [{ id: 'e0', readingId: 'mail', field: 'count', value: 1 }],
    actions: [{ id: 'inspect', label: 'Inspect status' }] }], maxCandidates: 1 })
  assert.deepEqual(proposals, { suggestions: [] })
  const briefing = await bot.generateBriefing({ readings: [{ id: 'mail', label: 'Mail', kind: 'package', state: 'live', value: { subject: 'fixture' } }] })
  assert.deepEqual(briefing.items[0].readingIds, ['mail'])
  assert.deepEqual(await bot.generateProposals(ownerGenerationInput('OWNER_GOAL')), openuiBatch([suggestion]))
  assert.deepEqual(modelRuntime.requests.map(context => visibleTools(context).map(tool => tool.name)), [['proactive_read'], [], []])
  const ownerMessages = JSON.stringify(modelRuntime.requests[2].messages)
  assert.match(ownerMessages, /ownerConditionMet/)
  assert.doesNotMatch(ownerMessages, /READING_GOAL|proactive_read/)
})

test('a note command enables only its own mutation on the current turn', async t => {
  const { config } = await fixture(t)
  const models = runtime(() => assistant('OK'))
  const bot = await createPersonalAgent(config, {
    createRuntime: async () => models,
    createToolSelector: () => async () => ({ tools: ['memory_read', 'memory_update', 'memory_forget'] }),
  })
  t.after(() => bot.close())
  for (const [text, expected] of [
    ['Explain this command: remember route: orange', []],
    ['记住 路线：橙色', ['memory_update']],
    ['更正之前的笔记。记住 路线：紫色', []],
    ['forget route', ['memory_forget']],
  ]) {
    await bot.prompt(text)
    const notes = visibleTools(models.requests.at(-1)).map(tool => tool.name).filter(name => name.startsWith('memory_'))
    assert.deepEqual(notes.sort(), ['memory_read', ...expected].sort())
  }
})

for (const operation of ['update', 'forget']) {
  const forget = operation === 'forget'
  const command = forget ? 'forget route' : 'remember route: orange'
  const args = forget ? { category: 'route' } : { category: 'route', value: 'orange' }
  const write = { type: 'toolCall', id: 'edit', name: 'memory_' + operation, arguments: args }
  const select = () => async () => ({ tools: ['memory_read', 'memory_update', 'memory_forget'] })

  for (const mode of ['direct', 'codemode']) {
    test('same-turn note read then ' + operation + ' reports only the verified change in ' + mode, async t => {
      const { config } = await fixture(t)
      const notes = config.sag2.scope(config.stateDir, 'notes')
      await notes.put('route', 'violet')
      const models = runtime((ctx, n, options) => {
        if (n === 1 && mode === 'codemode') return assistant([{ type: 'toolCall', id: 'script', name: mode,
          arguments: { code: 'text(await tools.memory_read({})); text(await tools.' + write.name + '(' + JSON.stringify(args) + '));' } }], 'toolUse')
        if (n === 1) return assistant([{ type: 'toolCall', id: 'read', name: 'memory_read', arguments: {} }], 'toolUse')
        if (mode === 'direct' && n === 2) {
          assert.match(JSON.stringify(ctx.messages.at(-1)), /violet/)
          return assistant([{ type: 'text', text: 'Previously violet' }, write], 'toolUse')
        }
        assert.doesNotMatch(JSON.stringify(ctx.messages), /violet/)
        assert.match(JSON.stringify(ctx.messages.at(-1)), forget ? /was deleted/ : /Memory updated/)
        assert.deepEqual(visibleTools(ctx), [])
        assert.equal(options.toolChoice, 'none')
        return assistant('confirmed')
      })
      const bot = await createPersonalAgent(config, { createRuntime: async () => models, createToolSelector: select })
      t.after(() => bot.close())
      const snapshots = []
      assert.equal(await bot.prompt(command, text => snapshots.push(text)), 'confirmed')
      assert.deepEqual(snapshots, ['confirmed'])
      assert.deepEqual(notes.list().map(row => row.text), forget ? [] : ['orange'])
    })
  }

  test('a correction during generation survives a pending note ' + operation, async t => {
    const { config } = await fixture(t)
    const notes = config.sag2.scope(config.stateDir, 'notes')
    await notes.put('route', 'violet')
    const models = runtime(async (ctx, n) => {
      if (n === 1) {
        assert.match(JSON.stringify(ctx.messages), /violet/)
        await notes.put('route', 'newer')
        return assistant([{ type: 'text', text: 'Previously violet' }, write], 'toolUse')
      }
      assert.match(JSON.stringify(ctx.messages.at(-1)), /Memory changed/)
      assert.doesNotMatch(JSON.stringify(ctx.messages), /violet|newer/)
      assert.deepEqual(visibleTools(ctx), [])
      return assistant('conflict')
    })
    const bot = await createPersonalAgent(config, { createRuntime: async () => models, createToolSelector: select })
    t.after(() => bot.close())
    const snapshots = []
    const notice = 'Memory changed. This command did not change the note.'
    assert.equal(await bot.prompt(command, text => snapshots.push(text)), notice)
    assert.deepEqual(snapshots, [notice])
    assert.deepEqual(notes.list().map(row => row.text), ['newer'])
  })
}

for (const [operation, stopReason] of [['create'], ['update'], ['forget'], ['update', 'length']]) {
  test(`a database conflict protects the pending note ${operation} on ${stopReason ?? 'stop'}`, async t => {
    const { config } = await fixture(t)
    const { stateDir } = config
    const writer = createSAG2({ stateDir })
    const resident = createSAG2({ stateDir })
    t.after(writer.close)
    t.after(resident.close)
    const other = writer.scope(stateDir, 'notes')
    if (operation !== 'create') other.put('route', 'violet')
    const forget = operation === 'forget'
    const method = forget ? 'remove' : 'put'
    config.sag2 = { ...resident, scope(owner, kind) {
      const scope = resident.scope(owner, kind)
      if (kind !== 'notes') return scope
      // Commit on the second connection between the inventory check and the guarded write.
      return { ...scope, [method](...args) {
        other.put('route', 'newer')
        return scope[method](...args)
      } }
    } }
    const name = forget ? 'memory_forget' : 'memory_update'
    const models = runtime((ctx, n, options) => {
      if (n === 1) return assistant([{ type: 'toolCall', id: 'change', name,
        arguments: forget ? { category: 'route' } : { category: 'route', value: 'orange' } }], 'toolUse')
      if (n === 3) {
        // A new request can read the current note. It cannot inherit a false result.
        assert.doesNotMatch(JSON.stringify(ctx.messages), /false confirmation|已记住|已删除|violet|orange/)
        return assistant('ready')
      }
      assert.match(JSON.stringify(ctx.messages.at(-1)), /Memory changed\. This command did not change the note\./)
      assert.doesNotMatch(JSON.stringify(ctx.messages), /violet|newer|orange/)
      assert.deepEqual(visibleTools(ctx), [])
      assert.equal(options.toolChoice, 'none')
      return assistant(forget ? '已删除。false confirmation' : '已记住。false confirmation', stopReason)
    })
    const bot = await createPersonalAgent(config, { createRuntime: async () => models,
      createToolSelector: () => async ({ text }) => ({ tools: text === 'Are you ready?' ? [] : [name] }) })
    t.after(() => bot.close())
    const snapshots = []
    const notice = '笔记已变动。本次操作没有修改或删除笔记。'
    const reply = bot.prompt(forget ? '忘记 route' : '记住 route：orange', text => snapshots.push(text))
    if (stopReason === 'length') await assert.rejects(reply)
    else assert.equal(await reply, notice)
    assert.deepEqual(snapshots, stopReason === 'length' ? [] : [notice])
    assert.deepEqual(other.list().map(row => row.text), ['newer'])
    assert.equal(await bot.prompt('Are you ready?'), 'ready')
    assert.doesNotMatch(await readFile(join(stateDir, 'durable', 'personal', 'main.jsonl'), 'utf8'), /false confirmation/)
  })
}

test('a withdrawn note inventory cannot return through an intermediate tool call', async t => {
  const { config } = await fixture(t)
  const notes = config.sag2.scope(config.stateDir, 'notes')
  await notes.put('route', 'violet')
  const models = runtime(async (ctx, n) => {
    if (n > 1) return assistant('stale')
    assert.match(JSON.stringify(ctx.messages), /violet/)
    await notes.remove('route')
    return assistant([{ type: 'text', text: 'Previously violet' },
      { type: 'toolCall', id: 'read', name: 'memory_read', arguments: {} }], 'toolUse')
  })
  const bot = await createPersonalAgent(config, { createRuntime: async () => models,
    createToolSelector: () => async () => ({ tools: ['memory_read'] }) })
  t.after(() => bot.close())
  const snapshots = []
  await assert.rejects(bot.prompt('Read my notes.', text => snapshots.push(text)))
  assert.deepEqual(snapshots, [])
  assert.equal(models.requests.length, 1)
})

for (const search of [false, true]) test('a new note waits until the next ' + (search ? 'search' : 'inventory read'), async t => {
  const { config } = await fixture(t)
  const notes = config.sag2.scope(config.stateDir, 'notes')
  if (search) await notes.put('route', 'violet')
  const models = runtime(async (_ctx, n) => {
    if (n > 1) return assistant('current')
    await notes.put('added', 'LATE_QUARTZ')
    return assistant([{ type: 'toolCall', id: 'read', name: 'memory_read', arguments: search ? { query: 'added' } : {} }], 'toolUse')
  })
  const bot = await createPersonalAgent(config, { createRuntime: async () => models,
    createToolSelector: () => async () => ({ tools: ['memory_read'] }) })
  t.after(() => bot.close())
  await assert.rejects(bot.prompt('Look up the current notes.'))
  assert.equal(models.requests.length, 1)
  assert.equal(await bot.prompt('Read my notes again.'), 'current')
  assert.match(JSON.stringify(models.requests[1].messages), /LATE_QUARTZ/)
})

for (const mode of ['direct', 'codemode']) test('a withdrawn note cannot reach a delegated task via ' + mode, async t => {
  const { config } = await fixture(t)
  config.personal.pinnedMemoryCategories = ['route']
  config.personal.agentPlugins = { enabled: ['subagents'] }
  const notes = config.sag2.scope(config.stateDir, 'notes')
  await notes.put('route', 'WITHDRAWN_ORCHID')
  const models = runtime(async (ctx, n) => {
    if (n > 1) return assistant('done')
    assert.match(JSON.stringify(ctx.messages), /WITHDRAWN_ORCHID/)
    await notes.remove('route')
    const args = { request: 'Summarize WITHDRAWN_ORCHID.' }
    const call = mode === 'direct' ? { name: 'agent_start', arguments: args }
      : { name: 'codemode', arguments: { code: 'text(await tools.agent_start(' + JSON.stringify(args) + '))' } }
    return assistant([{ type: 'toolCall', id: 'start', ...call }], 'toolUse')
  })
  const bot = await createPersonalAgent(config, { createRuntime: async () => models,
    createToolSelector: () => async () => ({ tools: ['agent_start'] }) })
  t.after(() => bot.close())
  await assert.rejects(bot.prompt('Delegate a summary of route.'))
  assert.equal(bot.agentTasks.list().total, 0)
  assert.equal(models.requests.length, 1)
})

for (const reason of ['stop', 'length', 'error', 'aborted', 'deferred']) test(`withdrawal suppresses the answer and its replay on ${reason}`, async t => {
  const { config } = await fixture(t)
  const notes = config.sag2.scope(config.stateDir, 'notes')
  await notes.put('route', 'VIOLET_PRIVATE')
  const models = runtime((_ctx, n) => {
    if (n > 1) return assistant('Next answer')
    notes.remove('route')
    return assistant('VIOLET_PRIVATE', reason)
  })
  const open = () => createPersonalAgent(config, { createRuntime: async () => models,
    createToolSelector: () => async ({ text }) => ({ tools: text === 'Read my notes.' ? ['memory_read'] : [] }) })
  const bot = await open()
  t.after(() => bot.close())
  const snapshots = []
  await assert.rejects(bot.prompt('Read my notes.', text => snapshots.push(text)))
  assert.match(JSON.stringify(models.requests[0].messages), /VIOLET_PRIVATE/)
  assert.deepEqual(snapshots, [])
  assert.equal(await bot.prompt('Next request.'), 'Next answer')
  assert.doesNotMatch(JSON.stringify(models.requests[1].messages), /VIOLET_PRIVATE/)
  await bot.close()
  const reopened = await open()
  t.after(() => reopened.close())
  assert.equal(await reopened.prompt('After restart.'), 'Next answer')
  assert.doesNotMatch(JSON.stringify(models.requests[2].messages), /VIOLET_PRIVATE/)
  assert.doesNotMatch(await readFile(join(config.stateDir, 'durable', 'personal', 'main.jsonl'), 'utf8'), /VIOLET_PRIVATE/)
})

test('a completion retry cannot repeat a withdrawn procedure', async t => {
  const { config } = await fixture(t)
  config.personal.agentPlugins = { enabled: ['experience', 'completion'] }
  const scope = config.sag2.scope(config.stateDir, 'experience')
  const store = createExperienceStore({ scope, stateDir: config.stateDir })
  const [id] = await store.append([{ title: 'Reviewed route', body: 'Procedure QUARTZ_STEP',
    sources: [{ tool: 'check', digest: 'a'.repeat(64) }] }])
  const models = runtime(async (_ctx, n) => {
    if (n === 1) return assistant([{ type: 'toolCall', name: 'experience_read', id: 'read', arguments: { id } }], 'toolUse')
    if (n === 2) return assistant('Reviewed.')
    if (n === 3) await store.maintain({ action: 'withdraw', id, expectedRevision: experienceRevision((await store.load()).entries[0]) })
    return assistant('invalid completion')
  })
  const bot = await createPersonalAgent(config, { createRuntime: async () => models,
    createToolSelector: () => async () => ({ tools: ['experience_read'] }) })
  t.after(() => bot.close())
  await bot.prompt('Review the route.')
  assert.match(JSON.stringify(models.requests[2].messages), /QUARTZ_STEP/)
  assert.equal(models.requests.length, 3)
  assert.equal(bot.lastTaskResult.verification.status, 'needs_review')
})

test('default Durable resident keeps exact-turn private memory authorization', async t => {
  const { dir, config } = await fixture(t)
  await mkdir(join(dir, 'private'), { mode: 0o700 })
  config.personal.memoryFile = join(dir, 'private', 'memory.json')
  let count = 0
  const modelRuntime = runtime(context => {
    const turn = ++count
    if (turn % 2 === 1) return assistant([{ type: 'toolCall', id: `memory-${turn}`, name: 'codemode', arguments: {
      code: 'text(await tools.memory_update({category:"偏好",value:"测试偏好"}));',
    } }], 'toolUse')
    const result = context.messages.findLast(message => message.role === 'toolResult')
    assert.equal(result.isError, true)
    return assistant('未获得记忆变更授权。')
  })
  const bot = await createPersonalAgent(config, { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: ['memory_read', 'memory_update', 'memory_forget'] }) })
  t.after(() => bot.close())
  assert.equal(await bot.prompt('我之前说过什么偏好？'), '未获得记忆变更授权。')
  assert.deepEqual(config.sag2.scope(config.stateDir, 'notes').list(), [])
  await assert.rejects(readFile(config.personal.memoryFile), /ENOENT/)
})

test('a proactive heartbeat uses production Durable generation and preserves deduplication after restart', async t => {
  const { dir, config } = await fixture(t)
  const now = Date.parse('2026-10-15T10:00:00.000Z')
  const frames = []
  let generations = 0
  const modelRuntime = runtime(context => {
    assert.deepEqual(visibleTools(context).map(tool => tool.name), ['proactive_read'])
    const request = JSON.parse(context.messages.findLast(message => message.role === 'user').content.split('Personal Agent request:\n')[1])
    generations++
    const evidenceIds = request.topics[0].evidence.map(item => item.id)
    return assistant(openuiDocument({ topicId: 'deliveries', key: 'collect', advice: '有待领取的物品，可以安排领取。', actionId: 'save-collection', evidenceIds }))
  })
  const owner = { version: 2, pollMs: 60000, maxAgeMs: 1800000, cooldownMs: 60000, maxCandidates: 4, maxPush: 2,
    suppressed: [], snoozed: {}, rules: [{ id: 'deliveries', goal: '及时领取待取物品。',
      observations: [{ readingId: 'thirdparty.parcels', fields: ['ready', 'count'] }], delivery: 'immediate', urgent: false,
      actions: [{ id: 'save-collection', label: '记下取件事项', tool: 'memory_update', params: { category: 'deliveries', value: '领取待取物品' } }] }] }
  const state = proposalStateStore(join(dir, 'private', 'proposals.json'))
  let watch
  let bot = await createPersonalAgent({ ...config, getWatch: () => watch }, { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: [] }) })
  t.after(async () => { await watch?.close(); await bot.close() })
  const createWatch = () => new ProactiveWatch({ config: owner, now: () => now, loadState: state.load, saveState: state.save,
    generate: bot.generateProposals,
    canExecute: action => bot.canExecuteProposal?.(action) === true,
    read: async id => ({ id, label: '物品服务', state: 'live', value: { ready: true, count: 2, measured_at: new Date(now).toISOString() } }),
    publish: frame => frames.push(frame), save: async () => {}, execute: async () => assert.fail('a proactive heartbeat must not execute an action'),
  })
  watch = createWatch()
  await watch.tick()
  assert.equal(generations, 1)
  const proposal = watch.list().find(proposal => proposal.status === 'pending')
  assert(proposal)
  assert.equal(frames.at(-1).popup, true)
  await watch.presented([proposal.id])
  await watch.close()
  await bot.close()
  bot = await createPersonalAgent({ ...config, getWatch: () => watch }, { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: [] }) })
  watch = createWatch()
  await watch.tick()
  assert.equal(watch.list()[0].id, proposal.id)
  assert.equal(frames.at(-1).popup, false)
  assert.equal(generations, 1, 'unchanged observations reuse the persisted generation checkpoint')
})

test('production recovery blocks old tool authority while a fresh persisted request can execute', async t => {
  const { dir } = await fixture(t)
  const directory = join(dir, 'conversation')
  let effects = 0, entered
  const ready = new Promise(resolve => { entered = resolve })
  const capability = { name: 'reviewed_change', label: 'Fixture change', description: 'One fixture effect.',
    parameters: { type: 'object', properties: {} }, execute: async () => { effects++; return { content: [{ type: 'text', text: 'effect' }] } } }
  const blockedModel = runtime((_context, _count, options) => {
    entered()
    return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Error('fixture interrupted')), { once: true }))
  })
  const seed = await openDurableRuntime({ directory, models: blockedModel, model: { provider: fixtureModel.provider, modelId: fixtureModel.id }, tools: [durableCapability(capability)] })
  await seed.submit('old fixture request', { requestId: 'old-fixture-turn' })
  await ready
  await seed.close()
  let recoveredRequests = 0
  const modelRuntime = runtime(context => {
    const request = context.messages.findLast(message => message.role === 'user').content
    if (request === 'old fixture request') recoveredRequests++
    const last = context.messages.at(-1)
    if (last.role === 'toolResult') {
      assert.equal(last.isError, false)
      return assistant('新的请求已执行。')
    }
    return assistant([{ type: 'toolCall', id: `fixture-${request}`, name: 'codemode', arguments: { code: 'text(await tools.reviewed_change({}));' } }], 'toolUse')
  })
  const events = []
  const turn = createToolTurn({ select: async () => { events.push('select'); return { tools: [capability.name] } }, catalog: () => [capability] })
  const guarded = guardTurnTools([capability], turn.getSelected)
  const { session } = await createDurableAgentSession({ cwd: dir, durableDirectory: directory, customTools: guarded,
    modelRuntime, model: fixtureModel, settingsManager: SettingsManager.inMemory({}) })
  t.after(() => session.dispose())
  const adapter = sessionAdapter(session, {
    prepareTurn: turn.prepare,
    beginTurn: text => {
      if (text) {
        events.push('begin')
        assert.equal(recoveredRequests, 0, 'Recovery must settle without calling the provider')
        assert.equal(effects, 0, 'A recovered submission cannot borrow the newly selected extension')
        assert.deepEqual([...turn.getSelected()], [capability.name])
      } else turn.clear()
    },
  })
  assert.equal(await adapter.prompt('new fixture request'), '新的请求已执行。')
  assert.deepEqual(events, ['select', 'begin'])
  assert.equal(effects, 1)
  const view = await session.runtime.conversation.watch(BACKGROUND_CONTEXT)
  assert(view.value.entries.some(entry => entry.model?.some(message => message.role === 'assistant' && message.content.some(part => part.type === 'text' && part.text === '新的请求已执行。'))))
  await view.stop()
})

test('the host cannot inject an automatic correction into a scheduled turn', async t => {
  const { dir } = await fixture(t)
  const models = runtime((_context, count) => assistant('draft ' + count))
  const requestId = 'delegated/test/1'
  const { session } = await createDurableAgentSession({ cwd: dir, durableDirectory: join(dir, 'journal'),
    requestId, modelRuntime: models, model: fixtureModel })
  t.after(() => session.dispose())
  const adapter = sessionAdapter(session, {
    beginTurn() {},
    async afterTurn(...args) { assert.equal(args.length, 3); return args[1] },
  })
  assert.equal(await adapter.prompt('initial request'), 'draft 1')
  assert.equal(await session.runtime.prompt('initial request', { requestId }), 'draft 1')
  assert.equal(models.requests.length, 1)
})

test('a failed owner projection cannot fall through to an unfiltered model call', async t => {
  const { dir } = await fixture(t)
  const models = runtime(() => assistant('Successful turn.'))
  const { session } = await createDurableAgentSession({ cwd: dir, durableDirectory: join(dir, 'journal'),
    modelRuntime: models, model: fixtureModel })
  t.after(() => session.dispose())
  await assert.rejects(session.prompt('First request', { memory: { read: async () => { throw Error('Projection unavailable') } } }))
  assert.equal(models.requests.length, 0)
  assert.equal(await sessionAdapter(session).prompt('Second request'), 'Successful turn.')
  assert.equal(models.requests.length, 1)
})

test('the production coding coordinator reads through Durable tools and finds files through Pi env', async t => {
  const { dir } = await fixture(t)
  let inventoryCalls = 0
  await mkdir(join(dir, 'nested'))
  await mkdir(join(dir, 'node_modules'))
  await mkdir(join(dir, '.agents'))
  await writeFile(join(dir, 'nested', 'measurement.txt'), 'actual environment fact')
  await writeFile(join(dir, 'node_modules', 'excluded.txt'), 'dependency fixture')
  await writeFile(join(dir, '.config.json'), '{}')
  await writeFile(join(dir, '.agents', 'SKILL.md'), 'hidden fixture')
  const modelRuntime = runtime(context => {
    const last = context.messages.at(-1)
    if (last.role === 'toolResult') {
      assert.equal(last.isError, false)
      const text = JSON.stringify(last.content)
      assert.match(text, /actual environment fact/)
      assert.match(text, /nested\/measurement.txt/)
      assert.doesNotMatch(text, /node_modules|excluded.txt/)
      assert.match(text, /\.config.json/)
      assert.match(text, /\.agents\/SKILL.md/)
      return assistant('已读取实际文件并确认搜索结果。')
    }
    return assistant([{ type: 'toolCall', id: 'inspection', name: 'codemode', arguments: {
      code: 'text(await tools.read({path:"nested/measurement.txt"})); text(await tools.find({pattern:"*.txt"})); text(await tools.find({pattern:"nested/*.txt"})); text(await tools.find({pattern:"*.json"})); text(await tools.find({pattern:"**/*.md"}));',
    } }], 'toolUse')
  })
  const { session } = await createDurableAgentSession({ cwd: dir, durableDirectory: join(dir, 'durable'), modelRuntime, model: fixtureModel,
    tools: ['read', 'find', 'ls', 'grep', 'codemode'], settingsManager: SettingsManager.inMemory({}) }, {
    createTarget: options => {
      const target = createPiExecutionTarget(options)
      const list = target.env.listFiles.bind(target.env)
      target.env.listFiles = (...args) => { inventoryCalls++; return list(...args) }
      return target
    },
  })
  t.after(() => session.dispose())
  await session.setActiveToolsByName(['read', 'find', 'grep', 'ls', 'codemode'])
  await session.prompt('读取并搜索实际文件')
  assert.equal(inventoryCalls, 4, 'every actual search uses the Pi environment daemon')
})

test('identical progress and final text across a Durable tool boundary appear once', async t => {
  const { config } = await fixture(t)
  let releaseFirst, calls = 0
  const first = new Promise(resolve => { releaseFirst = resolve })
  t.after(() => releaseFirst())
  const modelRuntime = { getAvailable: async () => [fixtureModel], getAvailableSnapshot: () => [fixtureModel], hasConfiguredAuth: () => true, getError: () => undefined, getModel: () => fixtureModel,
    getAuth: async () => ({auth: {apiKey: 'offline-fixture'}}), streamSimple: () => {
      const turn = ++calls
      const message = assistant(turn === 1 ? [{ type: 'text', text: '相同的内容。' }, { type: 'toolCall', id: 'partial-tool', name: 'codemode', arguments: { code: 'text(await tools.coding_targets({}));' } }] : '相同的内容。', turn === 1 ? 'toolUse' : 'stop')
      const partial = assistant([{ type: 'thinking', thinking: 'private reasoning fixture' }, { type: 'text', text: '相同的内容。' }])
      return { async *[Symbol.asyncIterator]() {
        yield { type: 'text_delta', contentIndex: 1, delta: '相同的内容。', partial }
        if (turn === 1) await first
        yield { type: 'done', reason: message.stopReason, message }
      }, result: async () => message }
    },
  }
  const bot = await createPersonalAgent(config, { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: ['coding_targets', 'coding_tasks_list', 'coding_task_status', 'coding_task_history', 'coding_task_verify'] }) })
  t.after(() => bot.close())
  const snapshots = []
  const text = await bot.prompt('查询任务并保持回复内容', snapshot => {
    snapshots.push(snapshot)
    if (snapshot === '相同的内容。') releaseFirst()
  })
  assert.equal(text, '相同的内容。')
  assert.deepEqual(snapshots, [text])
  assert(snapshots.every(snapshot => !/private reasoning|targets|Script/.test(snapshot)))
  assert.equal(calls, 2)
})

test('the owner can stop on a Durable draft before the default partial interval', { timeout: 10000 }, async t => {
  const { config } = await fixture(t)
  const ready = Promise.withResolvers(), terminal = Promise.withResolvers()
  let providerSignal, abortedOnReturn
  const models = runtime(() => assistant('Next answer'))
  const next = models.streamSimple
  models.streamSimple = (_model, _context, options) => {
    models.streamSimple = next
    providerSignal = options.signal
    options.signal.addEventListener('abort', () => terminal.resolve(assistant('', 'aborted')), { once: true })
    return {
      async *[Symbol.asyncIterator]() {
        t.mock.timers.enable({ apis: ['setTimeout'] })
        yield { type: 'text_delta', contentIndex: 0, delta: 'Draft', partial: assistant('Draft') }
        ready.resolve()
        const result = await terminal.promise
        if (result.stopReason === 'aborted') yield { type: 'error', reason: 'aborted', error: result }
        else yield { type: 'done', reason: 'stop', message: result }
      },
      result: () => terminal.promise,
    }
  }
  const bot = await createPersonalAgent(config, { createRuntime: async () => models,
    createToolSelector: () => async () => ({ tools: [] }) })
  const service = new PersonalAgentService({ prompt: bot.prompt, stopTurn: bot.stopTurn })
  t.after(async () => { await service.close(); await bot.close() })
  let stopped
  service.subscribe(status => {
    if (status.stopInput && status.message === 'Draft') {
      stopped = service.stopTurn(status.ownerTurnId)
      abortedOnReturn = providerSignal.aborted
      terminal.resolve(assistant('Too late'))
    }
  })
  assert.equal(service.sendText('First'), true)
  await ready.promise
  t.mock.timers.tick(60)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(0)
  t.mock.timers.reset()
  if (!stopped) terminal.resolve(assistant('Not stopped'))
  await service.pending
  assert.equal(stopped, true)
  assert.equal(abortedOnReturn, true)
  assert.equal((await terminal.promise).stopReason, 'aborted')
  assert.match(service.status.message, /已停止生成/)
  assert.equal(service.sendText('Next'), true)
  await service.pending
  assert.equal(service.status.message, 'Next answer')
})

for (const action of ['abort', 'close']) {
  test(`production resident ${action} cancels an active Durable request and releases its lifecycle`, async t => {
    const { config } = await fixture(t)
    let entered, calls = 0
    const ready = new Promise(resolve => { entered = resolve })
    const modelRuntime = runtime((_context, _count, options) => {
      if (++calls > 1) return assistant('后续请求正常完成。')
      entered()
      return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Error('fixture model aborted')), { once: true }))
    })
    const dependencies = { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: [] }) }
    let bot = await createPersonalAgent(config, dependencies)
    t.after(() => bot.close())
    const work = bot.prompt('保持请求运行')
    const rejected = assert.rejects(work)
    await ready
    if (action === 'abort') await bot.abort()
    else await bot.close()
    await rejected
    if (action === 'close') {
      await bot.close()
      bot = await createPersonalAgent(config, dependencies)
    }
    assert.equal(await bot.prompt('开始后续请求'), '后续请求正常完成。')
  })
}

test('direct capability calls use the same Durable guard as scripts', async t => {
  const { config } = await fixture(t)
  const modelRuntime = runtime(context => {
    assert.deepEqual(visibleTools(context).map(tool => tool.name).sort(), ['codemode', 'widgetReadme', 'widgetRenderer', 'coding_targets', 'coding_tasks_list', 'coding_task_status', 'coding_task_history'].sort())
    const last = context.messages.at(-1)
    if (last.role === 'toolResult') {
      assert.equal(last.isError, false, JSON.stringify(last.content))
      assert.match(JSON.stringify(last.content), /targets/)
      return assistant('直接调用已通过当前意图检查。')
    }
    return assistant([{ type: 'toolCall', id: 'historical-direct', name: 'coding_targets', arguments: {} }], 'toolUse')
  })
  const bot = await createPersonalAgent(config, { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: ['coding_targets', 'coding_tasks_list', 'coding_task_status', 'coding_task_history', 'coding_task_verify'] }) })
  t.after(() => bot.close())
  assert.equal(await bot.prompt('查询任务目标'), '直接调用已通过当前意图检查。')
})

test('direct and nested Durable entries share one mutation reservation after an unknown effect', async t => {
  const { dir, config } = await fixture(t, 'coding')
  const capability = join(dir, 'reviewed.mjs')
  await writeFile(capability, `export const calls=[];
    export default async()=>[{name:'reviewed_change',label:'Fixture change',description:'Fixture mutation.',
      parameters:{type:'object',properties:{value:{type:'integer'}},required:['value']},
      execute:async(_id,args)=>{calls.push(args.value);throw Error('fixture effect outcome unknown')}}];`)
  config.capabilityPaths = [capability]
  let calls = 0
  const modelRuntime = runtime(context => {
    assert.deepEqual(visibleTools(context).map(tool => tool.name).sort(), ['codemode', 'widgetReadme', 'widgetRenderer', 'reviewed_change'].sort())
    const last = context.messages.at(-1)
    if (++calls === 1) return assistant([{ type: 'toolCall', id: 'first-change', name: 'reviewed_change', arguments: { value: 7 } }], 'toolUse')
    assert.equal(last.isError, true)
    if (calls === 2) {
      assert.match(JSON.stringify(last.content), /outcome unknown/)
      return assistant([{ type: 'toolCall', id: 'repeat-change', name: 'codemode', arguments: { code: 'text(await tools.reviewed_change({value:7}));' } }], 'toolUse')
    }
    assert.match(JSON.stringify(last.content), /already attempted|replay refused/)
    return assistant('变更结果未知，未重试。')
  })
  const bot = await createPersonalAgent(config, { createRuntime: async () => modelRuntime, createToolSelector: () => async () => ({ tools: ['reviewed_change'] }) })
  t.after(() => bot.close())
  assert.equal(await bot.prompt('执行一次已审核的测试变更'), '变更结果未知，未重试。')
  assert.deepEqual((await import(pathToFileURL(capability).href)).calls, [7])
})

test('native Pi dropdown defaults survive Durable close and reopen without changing legacy history',async t=>{
 const {dir,config}=await fixture(t)
 const {createPiConfig}=await import('../src/pi-config.mjs')
 const first={...fixtureModel,id:'first',reasoning:true},second={...fixtureModel,id:'second',reasoning:true}
 const models={getAuth:async()=>({auth:{apiKey:'offline-fixture'}}),getAvailable:async()=>[first,second],getAvailableSnapshot:()=>[first,second],getModels:()=>[first,second],
  getModel:(_provider,id)=>[first,second].find(m=>m.id===id),hasConfiguredAuth:()=>true,getError:()=>undefined,getProviders:()=>[]}
 const dependencies={createRuntime:async()=>models,createToolSelector:()=>async()=>({ tools: [] })}
 let agent=await createPersonalAgent(config,dependencies)
 t.after(()=>agent.close())
 const settings=()=>SettingsManager.create(dir,process.env.PI_CODING_AGENT_DIR,{projectTrusted:false})
 const menu=createPiConfig({createRuntime:async()=>models,getSettings:settings,getSelection:()=>agent.selection,isBusy:()=>false,onChange:change=>agent.configureSelection(change)})
 t.after(()=>menu.close())
 await menu.request({action:'model',provider:second.provider,model:second.id},{})
 await menu.request({action:'thinking',level:'high'},{})
 assert.equal(agent.selection.model.id,'second');assert.equal(agent.selection.thinkingLevel,'high')
 await agent.close();agent=await createPersonalAgent(config,dependencies)
 assert.equal(agent.selection.model.id,'second');assert.equal(agent.selection.thinkingLevel,'high')
})

test('a selection payload beside a tool call never reaches snapshots, continuations or the journal', async t => {
  const { dir } = await fixture(t)
  const directory = join(dir, 'selection')
  const drafts = []
  let effects = 0
  const models = runtime((_context, count) => {
    if (count === 1) return assistant([{ type: 'text', text: '{"tools":["probe"],"reasoning":"PRIVATE_ANALYSIS"}' },
      { type: 'toolCall', id: 'run-probe', name: 'probe', arguments: {} }], 'toolUse')
    if (count === 2) return assistant([{ type: 'text', text: 'Checking again.' },
      { type: 'toolCall', id: 'run-probe-2', name: 'probe', arguments: {} }], 'toolUse')
    return assistant('Checked.')
  })
  const { session } = await createDurableAgentSession({ cwd: dir, durableDirectory: directory, modelRuntime: models, model: fixtureModel,
    customTools: [{ name: 'probe', description: 'Read a fixture.', label: 'Fixture', parameters: { type: 'object', properties: {} },
      execute: async () => { effects++; return { content: [{ type: 'text', text: 'observed' }] } } }] })
  t.after(() => session.dispose())
  const reply = await sessionAdapter(session).prompt('read', text => drafts.push(text))
  assert.equal(effects, 2)
  assert.doesNotMatch(JSON.stringify([drafts, reply, models.requests]), /PRIVATE_ANALYSIS/)
  assert.ok(drafts.includes('Checking again.'))
  assert.equal(reply, 'Checked.')
  assert.equal(drafts.at(-1), reply)
  assert.doesNotMatch(await readFile(join(directory, 'main.jsonl'), 'utf8'), /PRIVATE_ANALYSIS/)
})

test('closing a resident while the child task manager drains cannot retain a late owner reply', async t => {
  const { config } = await fixture(t)
  config.personal.agentPlugins = { enabled: ['subagents'] }
  const ready = Promise.withResolvers(), terminal = Promise.withResolvers()
  const models = runtime(() => assistant('Next.'))
  const normal = models.streamSimple
  models.streamSimple = (_model, _context, options) => {
    models.streamSimple = normal
    options.signal.addEventListener('abort', () => terminal.resolve(assistant('', 'aborted')), { once: true })
    return {
      async *[Symbol.asyncIterator]() {
        ready.resolve(options.signal)
        const result = await terminal.promise
        if (result.stopReason === 'aborted') yield { type: 'error', reason: 'aborted', error: result }
        else yield { type: 'done', reason: 'stop', message: result }
      },
      result: () => terminal.promise,
    }
  }
  const deps = { createRuntime: async () => models, createToolSelector: () => async () => ({ tools: [] }) }
  const bot = await createPersonalAgent(config, deps)
  t.after(() => bot.close())
  const original = bot.prompt('First').then(value => ({ value }), error => ({ error }))
  const signal = await ready.promise
  const closed = bot.close()
  const synchronous = signal.aborted
  const refused = bot.prompt('During shutdown').catch(error => error)
  terminal.resolve(assistant('LATE-RESPONSE'))
  const result = await original
  await closed
  const next = await createPersonalAgent(config, deps)
  t.after(() => next.close())
  await next.prompt('Next')
  assert.doesNotMatch(JSON.stringify(models.requests.at(-1)), /LATE-RESPONSE/)
  assert.ok(result.error)
  assert.equal(synchronous, true)
  assert.match((await refused).message, /Personal Agent is closed/)
})

for (const phase of ['next', 'result']) test(`an ignored abort during provider ${phase} releases the owner turn`, async t => {
  const { dir } = await fixture(t)
  const waiting = Promise.withResolvers()
  const late = Promise.withResolvers()
  const models = runtime(() => assistant('New reply.'))
  const normal = models.streamSimple
  const drafts = []
  models.streamSimple = (_model, _context, options) => {
    models.streamSimple = normal
    return {
      [Symbol.asyncIterator]() { return this },
      async next() {
        if (phase === 'next') { waiting.resolve(options.signal); await late.promise }
        return { done: true }
      },
      async return() { await late.promise; return { done: true } },
      async result() { waiting.resolve(options.signal); await late.promise; return assistant('Obsolete reply.') },
    }
  }
  const { session } = await createDurableAgentSession({ cwd: dir, durableDirectory: join(dir, 'journal'), modelRuntime: models, model: fixtureModel })
  const adapter = sessionAdapter(session)
  t.after(() => adapter.close())
  const rejected = assert.rejects(adapter.prompt('first', text => drafts.push(text)), /abort|cancel|failed/i)
  const upstream = await waiting.promise
  const cancelled = Promise.all([adapter.abort(), rejected])
  let timer
  try {
    await Promise.race([cancelled, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Did not release the owner turn')), 1500)
    })])
    assert.equal(upstream.aborted, true)
    assert.equal(session.isStreaming, false)
    assert.equal(await adapter.prompt('second'), 'New reply.')
  } finally {
    clearTimeout(timer)
    late.resolve()
    await cancelled
  }
  assert.deepEqual(drafts, [])
})

test('restarting drops historical host strategy and tool grants without rewriting owner input', async t => {
  const { dir } = await fixture(t)
  const directory = join(dir, 'upgrade')
  const models = runtime(() => assistant('Acknowledged.'))
  const seed = await openDurableRuntime({ directory, models, instructions: 'REMOVED_SYSTEM_RULE',
    model: { provider: fixtureModel.provider, modelId: fixtureModel.id } })
  const marker = 'Personal Agent request:\n'
  const old = 'Model-selected workflow: widget_create. This selects a handler, not authorization.\n' +
    'Current allowed capability names (JSON data): ["OLD_TOOL"].\nREMOVED_BRIEF\n' + marker
  const quoted = 'Owner said:\nModel-selected workflow: conversation.\n' + marker + 'keep this quotation'
  try {
    await seed.prompt(old + quoted, { entry: { kind: OWNER_HISTORY_ENTRY, data: { ownerOffset: old.length } } })
    await seed.prompt('Host-admitted workflow: delegated. This selects a handler, not authorization.\nREMOVED_CHILD_RULE\n' + marker + 'Second request')
  } finally { await seed.close() }
  const run = async (tool, text) => {
    const { session } = await createDurableAgentSession({ cwd: dir, durableDirectory: directory, modelRuntime: models,
      model: fixtureModel, instructions: 'Current instructions.', thread: 'owner/personal' })
    try {
      const adapter = sessionAdapter(session, {
        beginTurn() {}, prepareTurn: async () => ({ context: `Available tools for this turn: ["${tool}"].` }),
        context: async () => 'Only in this request ' + tool,
        ownerHistory: () => ({ historyEligible: true, historyUserOnly: false, historyQuery: false }),
      })
      await adapter.prompt(text)
      return models.requests.at(-1).messages
    } finally { await session.dispose() }
  }
  const first = await run('INITIAL_GRANT', 'Read the desk')
  assert.match(JSON.stringify(first), /Only in this request INITIAL_GRANT/)
  const view = await run('NEXT_GRANT', quoted)
  const retained = view.filter(message => message.role === 'user').map(message => message.content)
  assert.deepEqual(retained.slice(0, 3), [marker + quoted, marker + 'Second request', marker + 'Read the desk'])
  assert.ok(retained[3].endsWith(marker + quoted))
  assert.match(JSON.stringify(view), /Current instructions\./)
  assert.match(JSON.stringify(view), /Available tools for this turn.*NEXT_GRANT/)
  assert.doesNotMatch(JSON.stringify(view), /REMOVED_|OLD_TOOL|INITIAL_GRANT/)
  const journal = await readFile(join(directory, 'main.jsonl'), 'utf8')
  assert.match(journal, /REMOVED_BRIEF/)
  assert.doesNotMatch(journal, /NEXT_GRANT|INITIAL_GRANT/)
})

test('tool analysis and the answer use the same current Pi reasoning setting', async t => {
  const { config } = await fixture(t)
  const model = { ...fixtureModel, reasoning: true }
  const levels = []
  const models = runtime((context, _, options) => {
    levels.push(options.reasoning)
    return assistant(visibleTools(context).length ? 'Reply.' : '{"tools":[]}')
  })
  Object.assign(models, { getAvailable: async () => [model], getAvailableSnapshot: () => [model],
    getModel: () => model, getModels: () => [model] })
  const bot = await createPersonalAgent(config, { createRuntime: async () => models })
  t.after(() => bot.close())
  for (const thinkingLevel of ['high', 'off']) {
    await bot.configureSelection({ thinkingLevel })
    await bot.prompt('Sample')
  }
  assert.deepEqual(levels, ['high', 'high', undefined, undefined])
})

test('the provider stream withholds a later partial selection and keeps public text', async () => {
  const { guardDurableTurn } = await import('../src/alma/durable-turn.mjs')
  const text = { type: 'text', text: 'Public.' }
  const partial = assistant([text, { type: 'text', text: '{"tools":[],"reasoning":"PRIVATE' }])
  const message = assistant([text, { type: 'text', text: '{"tools":[],"reasoning":"PRIVATE"}' }])
  const { models } = guardDurableTurn({ streamSimple: () => ({
    async *[Symbol.asyncIterator]() {
      yield { type: 'text_delta', contentIndex: 0, delta: text.text, partial: assistant([text]) }
      yield { type: 'text_delta', contentIndex: 1, delta: partial.content[1].text, partial }
      yield { type: 'done', message, reason: message.stopReason }
    },
    result: async () => message,
  }) })
  const stream = models.streamSimple(fixtureModel, {})
  const events = await Array.fromAsync(stream)
  assert.deepEqual(events.map(e => e.type), ['text_delta', 'done'])
  assert.deepEqual(events.at(-1).message.content, [text])
  assert.deepEqual((await stream.result()).content, [text])
})

test('summary and prior turns omit historical note commands and incomplete answers without editing the journal', async t => {
  const { config } = await fixture(t)
  const directory = join(config.stateDir, 'durable', 'personal')
  const summaries = []
  const summarize = context => {
    summaries.push(JSON.stringify(context.messages))
    return assistant('Summary of the retained conversation.')
  }
  const models = runtime((context, n) => n === 1 ? assistant('HIDDEN_INCOMPLETE', 'length')
    : JSON.stringify(context.messages).includes('<conversation>') ? summarize(context) : assistant('Noted.'))
  models.completeSimple = async (_model, context) => summarize(context)
  const { session } = await createDurableAgentSession({ cwd: config.stateDir, durableDirectory: directory,
    modelRuntime: models, model: fixtureModel, settingsManager: SettingsManager.inMemory({}) })
  t.after(() => session.dispose())
  const marker = 'Personal Agent request:\n'
  const catalog = '[Context: \n\n<agent_packages>\nRetained package\n</agent_packages>]\n\n'
  const quoted = 'Example text:\n' + marker + 'remember sample: KEEP_EXAMPLE'
  // Record the same interrupted assistant entry left by older residents without the projection filter.
  await session.prompt('Previous lookup.')
  const commands = [
    'remember: HIDDEN_RAW',
    'Model-selected workflow: conversation.\n' + marker + 'REMEMBER name: HIDDEN_LEGACY',
    catalog + marker + '记住 行程：HIDDEN_CN',
    marker + 'forget HIDDEN_NAME',
    marker + '忘记 HIDDEN_LABEL',
  ]
  for (const command of commands) {
    await session.prompt(command)
    assert.ok(models.requests.at(-1).messages.findLast(item => item.role === 'user').content.endsWith(command))
  }
  await session.prompt(marker + quoted)
  for (const part of ['first', 'second', 'third']) await session.prompt((part + ' retained text ').repeat(6000))
  const prior = JSON.stringify(models.requests.at(-1).messages)
  await session.runtime.conversation.compact(undefined, BACKGROUND_CONTEXT)
  await session.runtime.harness.waitForIdle(BACKGROUND_CONTEXT)
  assert.equal(summaries.length, 1)
  for (const view of [summaries[0], prior]) {
    assert.equal(/HIDDEN_/.test(view), false)
    assert.match(view, /KEEP_EXAMPLE/)
    assert.match(view, /Retained package/)
    assert.match(view, /Noted\./)
  }
  const journal = await readFile(join(directory, 'main.jsonl'), 'utf8')
  assert.match(journal, /HIDDEN_INCOMPLETE/)
  for (const command of commands) assert.ok(journal.includes(command.match(/HIDDEN_\w+/)[0]))
})

test('Durable compaction excludes private exchanges while preserving the visible answer', async t => {
  const { config } = await fixture(t)
  const directory = join(config.stateDir, 'durable', 'personal')
  const requests = []
  const summary = context => {
    requests.push(context)
    if (requests.length === 1) return { ...assistant([], 'error'), errorMessage: 'Synthetic summary failure' }
    return assistant('Summary of the retained conversation.')
  }
  const models = runtime((context, index) => {
    if (JSON.stringify(context.messages).includes('<conversation>')) return summary(context)
    if (index === 1) return assistant([{ type: 'toolCall', id: 'note-lookup', name: 'memory_read', arguments: {} }], 'toolUse')
    if (index === 2) return assistant('The private note count is one.')
    return assistant('Ordinary reply.')
  })
  models.completeSimple = async (_model, context) => summary(context)
  const { session } = await createDurableAgentSession({ cwd: config.stateDir, durableDirectory: directory, modelRuntime: models,
    model: fixtureModel, settingsManager: SettingsManager.inMemory({}), customTools: [{
      name: 'memory_read', description: 'Read a synthetic note.', parameters: { type: 'object', properties: {} },
      execute: async () => ({ content: [{ type: 'text', text: 'HIDDEN_NOTE_IN_TOOL' }], details: { privateData: true } }),
    }] })
  t.after(() => session.dispose())
  await session.setActiveToolsByName(['memory_read'])
  await session.prompt('Count the notes.')
  assert.match(JSON.stringify(models.requests[1].messages.at(-1)), /HIDDEN_NOTE_IN_TOOL/)
  for (const part of ['first', 'second', 'third']) await session.prompt((part + ' retained text ').repeat(6000))
  await session.runtime.conversation.compact(undefined, BACKGROUND_CONTEXT)
  await session.runtime.harness.waitForIdle(BACKGROUND_CONTEXT)
  assert.equal(requests.length, 1)
  assert.equal(JSON.stringify(requests[0].messages).includes('HIDDEN_NOTE_IN_TOOL'), false)
  await session.runtime.conversation.compact(undefined, BACKGROUND_CONTEXT)
  await session.runtime.harness.waitForIdle(BACKGROUND_CONTEXT)
  assert.equal(requests.length, 2)
  const prompt = JSON.stringify(requests[1].messages)
  assert.match(prompt, /The private note count is one/)
  assert.equal(prompt.includes('HIDDEN_NOTE_IN_TOOL'), false)
  assert.equal(JSON.stringify(models.requests[2].messages).includes('HIDDEN_NOTE_IN_TOOL'), false)
})

for (const exposure of ['private', 'public', 'mixed']) test(`a ${exposure} MCP result inside Code Mode keeps its disclosure scope`, async t => {
  const { config } = await fixture(t)
  const models = runtime((_context, index) => {
    if (index === 1) return assistant([{ type: 'toolCall', id: 'connector-lookup', name: 'codemode', arguments: {
      code: exposure === 'mixed'
        ? 'text(await tools.agent_mcp_call({})); text(await tools.agent_mcp_call({}))'
        : 'text(await tools.agent_mcp_call({}))',
    } }], 'toolUse')
    return assistant(index === 2 ? 'There is one message.' : 'Another answer.')
  })
  let calls = 0
  const { session } = await createDurableAgentSession({ cwd: config.stateDir, durableDirectory: join(config.stateDir, 'durable', 'personal'),
    modelRuntime: models, model: fixtureModel, settingsManager: SettingsManager.inMemory({}), customTools: [{
      name: 'agent_mcp_call', description: 'Read a synthetic private message.', parameters: { type: 'object', properties: {} },
      execute: async () => ({ content: [{ type: 'text', text: 'MCP_BODY_IN_SCRIPT' }], details: { privateData: exposure !== 'public' && ++calls === 1 } }),
    }] })
  t.after(() => session.dispose())
  await session.setActiveToolsByName(['agent_mcp_call', 'codemode'])
  await session.prompt('Count the messages.')
  assert.match(JSON.stringify(models.requests[1].messages.at(-1)), /MCP_BODY_IN_SCRIPT/)
  await session.prompt('Give me an unrelated example.')
  const prompt = JSON.stringify(models.requests[2].messages)
  assert.match(prompt, /There is one message/)
  assert.equal(prompt.includes('MCP_BODY_IN_SCRIPT'), exposure === 'public')
  assert.equal(prompt.includes('connector-lookup'), exposure === 'public')
})

for (const tool of ['memory_read', 'memory_update', 'memory_forget', 'history_search']) {
  test(`unavailable ${tool} stays in an isolated Durable request without granting the tool`, async t => {
    const { config } = await fixture(t)
    config.sag2.available = false
    const selections = []
    const models = runtime((_context, index) => assistant(['Previously visible context.', 'Je ne peux pas vérifier cette information.', 'Another turn.'][index - 1]))
    const bot = await createPersonalAgent(config, {
      createRuntime: async () => models,
      createSession: async options => {
        const { session } = await createDurableAgentSession(options)
        if (tool === 'history_search') session.readHistory = undefined
        return { session }
      },
      createToolSelector: () => async input => {
        selections.push(input)
        return { tools: selections.length === 2 ? [tool] : [] }
      },
    })
    t.after(() => bot.close())
    await bot.prompt('A previous unrelated question.')
    const answer = await bot.prompt('PRIVATE_NOTE_QUESTION. Réponds en français.')
    assert.equal(answer, 'Je ne peux pas vérifier cette information.')
    assert.equal(models.requests.length, 2)
    const prompt = JSON.stringify(models.requests[1].messages)
    assert.match(prompt, /PRIVATE_NOTE_QUESTION/)
    assert.match(prompt, tool === 'history_search' ? /Conversation memory is unavailable/ : /SAG2 notes are unavailable/)
    assert.doesNotMatch(prompt, /Previously visible context|A previous unrelated question/)
    const active = tool === 'history_search' ? [] : ['codemode']
    assert.deepEqual(visibleTools(models.requests[1]).map(tool => tool.name), active)
    const current = models.requests[1].messages.findLast(message => message.role === 'user')
    assert.ok(current.content.includes('Available tools for this turn: ' + JSON.stringify(active)))
    assert.equal(bot.canExecuteProposal({ tool: 'memory_update', params: { category: 'key', value: 'item' } }), false)
    await bot.prompt('Next question.')
    assert.equal(JSON.stringify(selections[2].history).includes('PRIVATE_NOTE_QUESTION'), false)
    assert.deepEqual(config.sag2.requests, [])
  })
}

test('personal history remains available when the saved note store is unavailable', async t => {
  const { config } = await fixture(t)
  config.sag2.available = false
  const models = runtime((_context, n) => assistant(n === 1 ? 'Noted.' : 'Copper.'))
  const bot = await createPersonalAgent(config, {
    createRuntime: async () => models,
    createToolSelector: () => async ({ text }) => ({ tools: text.startsWith('Recall') ? ['history_search'] : [] }),
  })
  t.after(() => bot.close())
  await bot.prompt('The Atlas hinge was copper.')
  await bot.prompt('Recall the Atlas hinge material.')
  assert.equal(models.requests.length, 2)
  const recall = models.requests[1]
  assert.deepEqual(visibleTools(recall).map(tool => tool.name).sort(), ['codemode', 'history_search'])
  assert.match(JSON.stringify(recall.messages), /The Atlas hinge was copper/)
  assert.doesNotMatch(JSON.stringify(recall.messages), /unavailable/)
  assert.deepEqual(config.sag2.requests, [])
})

for (const profile of ['coding', 'child']) {
  test(`the ${profile} agent cannot register or read owner conversation history`, async t => {
    const { config } = await fixture(t, profile === 'child' ? 'personal' : 'coding')
    if (profile === 'child') config.childAgent = { role: 'Read permitted sources.', assignment: 'task' }
    const models = runtime(() => assistant('Unknown.'))
    let reads = 0
    const bot = await createPersonalAgent(config, {
      createRuntime: async () => models,
      createSession: async options => {
        assert.ok(!options.customTools.some(tool => tool.name === 'history_search'))
        const { session } = await createDurableAgentSession(options)
        session.readHistory = async () => { reads++; throw Error('Unexpected journal access') }
        return { session }
      },
      createToolSelector: () => async () => ({ tools: ['history_search'] }),
    })
    t.after(() => bot.close())
    await bot.prompt('Recall the Atlas hinge material.')
    assert.equal(reads, 0)
    assert.equal(models.requests.length, 1)
    assert.doesNotMatch(JSON.stringify(models.requests[0]), /history_search/)
  })
}

test('Pi inlines only current callable declarations before a script in Code Mode only', async t => {
  const { config } = await fixture(t)
  await writeFile(join(process.env.PI_CODING_AGENT_DIR, 'settings.json'), JSON.stringify({ codemode: { mode: 'only' } }))
  const models = runtime(() => assistant('完成。'))
  let tools = ['odk_data']
  const bot = await createPersonalAgent(config, { createRuntime: async () => models,
    createToolSelector: () => async () => ({ tools }) })
  t.after(() => bot.close())
  await bot.prompt('查看读数')
  tools = []
  await bot.prompt('谢谢')
  const [reading, chat] = models.requests.map(request => {
    assert.deepEqual(visibleTools(request).map(tool => tool.name).sort(), ['codemode', 'widgetReadme', 'widgetRenderer'])
    return JSON.stringify(request.messages.filter(message => message.role === 'system'))
  })
  assert.match(reading, /declare const tools: \{ odk_data\(args: \{[^;]*id\?: string/)
  assert.doesNotMatch(reading, /memory_update\(args:/)
  assert.doesNotMatch(chat, /odk_data\(args:/)
})

test('old entries need an explicit scope before tool analysis can use them', async () => {
  const { readAnalysisContext } = await import('../src/history-evidence.mjs')
  const marker = 'Personal Agent request:\n'
  const read = analysis => readAnalysisContext({ entries: async () => ({ items: [
    { kind: AssistantEntry.kind, model: [assistant('Answer')] },
    { kind: OWNER_HISTORY_ENTRY, data: { analysis, ownerOffset: marker.length }, model: [{ role: 'user', content: marker + 'Question' }] },
  ] }) })
  const owner = { role: 'user', text: 'Question' }
  assert.deepEqual(await read('owner'), [owner])
  assert.deepEqual(await read('exchange'), [owner, { role: 'assistant', text: 'Answer' }])
  for (const scope of [true, 'private', 'old', false, null, undefined]) assert.deepEqual(await read(scope), [])
})

for (const api of ['openai-completions', 'openai-responses']) {
  test(`public history requests the answer schema only for the selected ${api} model`, async t => {
    const { evaluateHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
    const { dir } = await fixture(t)
    const model = { ...fixtureModel, api, id: 'group/lite' }
    const selected = model.provider + '/' + model.id
    for (const schemaModel of [undefined, 'other/group/lite', model.provider + '/other', selected]) {
      const bodies = []
      const modelRuntime = runtime(async (_context, step, options) => {
        bodies.push(await options.onPayload({ model: model.id }, model))
        if (step === 1) return assistant([{ type: 'toolCall', id: 'find', name: 'history_search', arguments: { query: 'Cobalt' } }], 'toolUse')
        return assistant('{"answer":"Five."}')
      })
      modelRuntime.getModel = () => model
      modelRuntime.getAvailable = async () => [model]
      const evidence = await evidenceFor('first', statement('1', 'First observation.'), statement('2', 'Cobalt reading was five.'))
      t.after(evidence.close)
      const result = await evaluateHistoryQuestion({ cwd: dir, modelRuntime, selected, schemaModel, evidence,
        question: 'What was the second reading?', questionDate: '2026-03-10' }, 'PRIVATE_ANSWER')
      assert.equal(result.answerStatus, 'complete')
      assert.equal(bodies.length, 2)
      assert.equal(evidence.searches, 1)
      assert.match(JSON.stringify(modelRuntime.requests[1]), /Cobalt reading was five/)
      assert.doesNotMatch(JSON.stringify([bodies, modelRuntime.requests]), /PRIVATE_ANSWER|has_answer|answer_session_ids/)
      const enabled = schemaModel === selected
      const question = modelRuntime.requests[0].messages.find(message => message.role === 'user').content
      assert.match(question, /second reading/)
      assert.equal(question.includes('{"answer":"..."}'), !enabled)
      assert.equal(Object.hasOwn(result, 'jsonSchema'), enabled)
      if (enabled) assert.equal(result.jsonSchema, true)
      for (const body of bodies) {
        const format = { name: 'history_answer', strict: true, schema: { type: 'object', properties: { answer: { type: 'string' } },
          required: ['answer'], additionalProperties: false } }
        const expected = api === 'openai-responses' ? { text: { format: { type: 'json_schema', ...format } } }
          : { response_format: { type: 'json_schema', json_schema: format } }
        assert.deepEqual(body, { model: model.id, ...(enabled && expected) })
      }
    }
  })
}

test('a history answer schema cannot turn malformed provider output into a score or trigger a retry', async t => {
  const { evaluateHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
  const { dir } = await fixture(t)
  const selected = fixtureModel.provider + '/' + fixtureModel.id
  for (const api of ['openai-responses', 'anthropic-messages']) {
    const model = { ...fixtureModel, api }
    const bodies = []
    const modelRuntime = runtime(async (_context, _step, options) => {
      bodies.push(await options.onPayload({ model: model.id }, model))
      return assistant('{"answer":"PRIVATE_PARTIAL"')
    })
    modelRuntime.getModel = () => model
    modelRuntime.getAvailable = async () => [model]
    const evidence = await evidenceFor('sample')
    t.after(evidence.close)
    const result = await evaluateHistoryQuestion({ cwd: dir, modelRuntime, selected, schemaModel: selected, evidence,
      question: 'What was the sample?', questionDate: '2026-03-10' }, 'PRIVATE_ANSWER')
    assert.equal(result.answerFormatError, 'invalid_json')
    assert.equal(result.correctness, 'not_scored')
    assert.equal(result.answerStatus, 'incomplete_answer')
    assert.equal(modelRuntime.requests.length, 1)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/)
    assert.equal(Object.hasOwn(result, 'jsonSchema'), api === 'openai-responses')
    if (api === 'anthropic-messages') {
      assert.deepEqual(bodies, [{ model: model.id }])
      assert.match(modelRuntime.requests[0].messages.find(message => message.role === 'user').content, /Final reply format/)
    }
  }
})

for (const [name, input] of [
  ['memory_update', 'Explain this example: remember shade: yellow'],
  ['memory_forget', 'Explain this example: forget shade'],
]) test('denied ' + name + ' cannot project unrelated saved notes', async t => {
  const { config } = await fixture(t)
  await config.sag2.scope(config.stateDir, 'notes').put('recipe', 'SCOPED_AMBER')
  const file = join(config.stateDir, 'personal-agent', 'MEMORY.md')
  await mkdir(join(config.stateDir, 'personal-agent'), { recursive: true, mode: 0o700 })
  await writeFile(file, 'PRIVATE_QUARTZ', { mode: 0o600 })
  protectProactivePath(file)
  const models = runtime(() => assistant('Done.'))
  const bot = await createPersonalAgent(config, {
    createRuntime: async () => models,
    createToolSelector: () => async ({ text }) => ({
      tools: text === 'First.' ? [] : text === input ? [name] : ['memory_read'],
    }),
  })
  t.after(() => bot.close())
  await bot.prompt('First.')
  await bot.prompt(input)
  await bot.prompt('Read my notes.')
  assert.match(JSON.stringify(models.requests[2].messages), /SCOPED_AMBER/)
  assert.match(JSON.stringify(models.requests[2].messages), /PRIVATE_QUARTZ/)
  const denied = models.requests[1]
  assert.deepEqual(visibleTools(denied).map(tool => tool.name), ['codemode'])
  assert.doesNotMatch(JSON.stringify(denied.messages), /SCOPED_AMBER|PRIVATE_QUARTZ|First\./)
})

test('public history evaluation preserves the selected Pi thinking level', async t => {
  const { answerHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
  const { dir } = await fixture(t)
  const model = { ...fixtureModel, id: 'group/lite', reasoning: true }
  const selected = model.provider + '/' + model.id
  let level
  const models = runtime((_context, _count, options) => {
    level = options.reasoning
    return assistant('{"answer":"Five."}')
  })
  models.getAvailable = async () => [model]
  models.getModel = () => model
  const settingsManager = SettingsManager.inMemory({ defaultThinkingLevel: 'high', modelThinkingLevels: { [selected]: 'low' } })
  await answerHistoryQuestion({ cwd: dir, modelRuntime: models, settingsManager, selected, evidence: await evidenceFor('measurement'),
    question: 'What was the measurement?', questionDate: '2026-03-10' })
  assert.equal(level, 'low')
})

test('public history evaluation uses a private Durable question and only the resident search tool', async t => {
  const { answerHistoryQuestion, evaluateHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
  const { dir } = await fixture(t)
  const selected = fixtureModel.provider + '/' + fixtureModel.id
  const evidence = await evidenceFor('first',
    statement('1', 'The first reading was twelve.'), statement('2', 'The second reading was five.'))
  assert.deepEqual(evidence.preview.map(hit => hit.source), ['1'])
  const models = runtime((context, count) => {
    assert.deepEqual(visibleTools(context).map(tool => tool.name), ['history_search'])
    const request = JSON.stringify(context.messages)
    assert.match(request, /second measurement/)
    const question = context.messages.find(message => message.role === 'user').content
    assert.match(question, /second measurement[\s\S]*\{"answer":"\.\.\."\}/)
    assert.match(request, /first reading was twelve/)
    assert.doesNotMatch(request, /REFERENCE_ANSWER|Isolated fixture skill/)
    if (count === 1) return assistant([{ type: 'toolCall', id: 'evidence', name: 'history_search', arguments: { query: 'second reading' } }], 'toolUse')
    assert.match(request, /second reading was five/)
    assert.deepEqual(evidence.collected.map(hit => hit.source), ['1', '2'])
    return assistant('{"answer":"Five."}')
  })
  const input = { cwd: dir, modelRuntime: models, selected, evidence,
    question: 'What was the second measurement?', questionDate: '2026-03-10', answer: 'REFERENCE_ANSWER' }
  await assert.rejects(answerHistoryQuestion({ ...input, selected: 'missing/model' }), /unavailable/)
  assert.equal(models.requests.length, 0)
  const result = await evaluateHistoryQuestion(input, 'REFERENCE_ANSWER')
  assert.equal(result.answer, 'Five.')
  assert.equal(result.answerStatus, 'complete')
  assert.equal(result.correctness, 'needs_review')
  assert.deepEqual(result.turns.map(turn => [turn.stream, turn.stopReason, turn.toolCalls]),
    [['done', 'toolUse', 1], ['done', 'stop', 0]])
  assert.equal(models.requests.length, 2)
})

test('history scoring reads only the final generation after a tool with trailing text', async t => {
  const { evaluateHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
  const { dir } = await fixture(t)
  for (const [trailing, final, expected] of [
    ['Checking', '{"answer":"seven"}', 'complete'],
    ['{"answer":', '"seven"}', 'incomplete_answer'],
  ]) {
    const modelRuntime = runtime((_context, count) => count === 1
      ? assistant([{ type: 'toolCall', id: 'search', name: 'history_search', arguments: { query: 'reading' } },
        { type: 'text', text: trailing }], 'toolUse')
      : assistant(final))
    const result = await evaluateHistoryQuestion({ cwd: dir, modelRuntime, selected: fixtureModel.provider + '/' + fixtureModel.id,
      evidence: await evidenceFor('reading'), question: 'What was the reading?', questionDate: '2026-04-18' }, 'seven')
    assert.equal(result.answerStatus, expected)
    assert.equal(result.correctness, expected === 'complete' ? 'exact_match' : 'not_scored')
    assert.equal(modelRuntime.requests.length, 2)
  }
})

test('public history evaluation rejects a normal stop midway through the answer after full recall', async t => {
  const { answerHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
  const { dir } = await fixture(t)
  const modelRuntime = runtime(() => assistant('{"answer":"The first visit took two hours. The second visit took'))
  const evidence = await evidenceFor('hours visit', ...['Two hours.', 'Five hours.', 'A future visit.'].map((text, i) => statement(String(i + 1), text)))
  assert.equal(evidence.preview.length, 3)
  const input = { cwd: dir, modelRuntime, selected: fixtureModel.provider + '/' + fixtureModel.id,
    evidence, question: 'What was the total time for the completed visits?', questionDate: '2026-04-18' }
  await assert.rejects(answerHistoryQuestion(input), /incomplete/i)
  assert.equal(modelRuntime.requests.length, 1)
})

test('public history evaluation scores labeled source statements separately from session hits', async t => {
  const { previewCoverage } = await import('../scripts/history-eval-durable.mjs')
  const row = {
    answer_session_ids: ['a', 'b', 'c'], haystack_session_ids: ['b', 'c', 'a'],
    haystack_sessions: [
      [{ role: 'user', content: 'Later', has_answer: true }, { role: 'assistant', content: 'Later' }],
      [{ role: 'user', content: 'No label.' }],
      [{ role: 'user', content: 'At the pier.', has_answer: true }, { role: 'user', content: 'Elsewhere' }],
    ],
  }
  const hits = [{ source: '1', attributed_to: 'assistant', text: 'Later' },
    { source: '2', attributed_to: 'user', text: 'No label.' }, { source: '3', attributed_to: 'user', text: 'Elsewhere' }]
  const counts = { referenceSources: 3, recalledReferenceSources: 3, labeledReferenceSources: 2, recalledLabeledReferenceSources: 0 }
  assert.deepEqual(previewCoverage(row, hits), counts)
  const evidence = await createHistoryEvidence(async () => ({ generation: 'fixture', sources: [
    { id: '3', date: '2026-11-19', messages: [{ role: 'user', content: 'At the pier.' }] },
  ] }), 'pier')
  t.after(evidence.close)
  const [quote] = evidence.preview
  assert.deepEqual(previewCoverage(row, [...hits, { ...quote }]), counts)
  assert.deepEqual(previewCoverage(row, [...hits, quote, quote]), { ...counts, recalledLabeledReferenceSources: 1 })
})

test('a history answer that encodes another answer is never unwrapped, scored or retried', async t => {
  const { evaluateHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
  const { dir } = await fixture(t)
  const selected = fixtureModel.provider + '/' + fixtureModel.id
  const evidence = await evidenceFor('reading')
  t.after(evidence.close)
  for (const schemaModel of [selected, undefined]) {
    const answer = schemaModel ? '{"answer":"PRIVATE_VALUE"}' : ' \n{ "\\u0061nswer" : "PRIVATE_VALUE" }\n'
    const modelRuntime = runtime(() => assistant(JSON.stringify({ answer })))
    const result = await evaluateHistoryQuestion({ cwd: dir, modelRuntime, selected, schemaModel, evidence,
      question: 'What was the reading?', questionDate: '2026-04-18' }, 'PRIVATE_VALUE')
    assert.equal(result.answerStatus, 'incomplete_answer')
    assert.equal(result.answerFormatError, 'nested_answer')
    assert.equal(result.correctness, 'not_scored')
    assert.ok(!Object.hasOwn(result, 'answer'))
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_VALUE/)
    assert.equal(modelRuntime.requests.length, 1)
  }
})

test('public history evaluation preserves a bounded answer deadline and scores only exact integers', async t => {
  const { evaluateHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
  const { dir } = await fixture(t)
  for (const answer of ['7', '07', '7 hours', '8']) {
    const modelRuntime = runtime(() => assistant(JSON.stringify({ answer })))
    const result = await evaluateHistoryQuestion({ cwd: dir, modelRuntime, selected: fixtureModel.provider + '/' + fixtureModel.id,
      evidence: await evidenceFor('reading'), question: 'How many?', questionDate: '2026-04-18', timeoutMs: 120000 }, 7)
    assert.equal(result.answerStatus, 'complete')
    assert.equal(result.correctness, answer === '7' ? 'exact_match' : 'needs_review')
    assert.equal(result.timeoutMs, 120000)
    const instructions = JSON.stringify(modelRuntime.requests[0].messages.filter(message => message.role === 'system'))
    assert.match(instructions, /one flat JSON object/i)
    assert.match(instructions, /exactly one field/i)
    assert.match(instructions, /nonempty string/i)
    assert.match(instructions, /numbers inside the string/i)
  }
  await assert.rejects(evaluateHistoryQuestion({ timeoutMs: 180001 }, 7), /timeout/i)
})

test('public history evaluation distinguishes transport, limits, tools and answer correctness', async t => {
  const { evaluateHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
  const { dir } = await fixture(t)
  const input = { cwd: dir, selected: fixtureModel.provider + '/' + fixtureModel.id, question: 'How long?',
    evidence: await evidenceFor('PRIVATE_FACT', statement('1', 'PRIVATE_FACT')), questionDate: '2026-04-18' }
  assert.equal(input.evidence.preview[0].text, 'PRIVATE_FACT')
  const complete = '{"answer":"Seven hours."}'
  const cases = [
    [assistant(complete), 'complete'],
    [assistant('{"answer":"PRIVATE_FRAGMENT'), 'incomplete_answer', 'invalid_json'],
    [assistant('PRIVATE_TEXT'), 'incomplete_answer', 'unexpected_text'],
    [assistant('```JSON\n{"answer":"PRIVATE_TEXT"}\n```'), 'incomplete_answer', 'residual_fence'],
    [assistant('[{"answer":"PRIVATE_TEXT"}]'), 'incomplete_answer', 'not_object'],
    [assistant('{"PRIVATE_KEY":"PRIVATE_TEXT"}'), 'incomplete_answer', 'missing_answer'],
    [assistant('{"answer":"PRIVATE_TEXT","PRIVATE_EXTRA":0}'), 'incomplete_answer', 'extra_fields'],
    [assistant('{"answer":"PRIVATE_TEXT","answer":"Seven hours."}'), 'incomplete_answer', 'extra_fields'],
    [assistant('{"answer":null,"\\u0061nswer":"Seven hours."}'), 'incomplete_answer', 'extra_fields'],
    [assistant('{"answer":7}'), 'incomplete_answer', 'numeric_answer'],
    [assistant('{"answer":["PRIVATE_TEXT"]}'), 'incomplete_answer', 'non_string_answer'],
    [assistant('{"answer":"  "}'), 'incomplete_answer', 'empty_answer'],
    [assistant(complete, 'length'), 'output_limit'],
    [assistant(complete, 'toolUse'), 'tool_boundary'],
    [assistant([{ type: 'text', text: complete },
      { type: 'toolCall', name: 'history_search', id: 'call', arguments: { query: 'PRIVATE_QUERY' } }]), 'tool_boundary'],
    [assistant('PRIVATE_FRAGMENT', 'aborted'), 'aborted'],
    [{ ...assistant('', 'error'), errorMessage: 'PRIVATE_ERROR' }, 'provider_error'],
    [{ ...assistant('', 'error'), errorMessage: 'Stream ended without finish_reason' }, 'truncated_stream'],
    [{ ...assistant('', 'error'), errorMessage: 'Stream ended before a terminal response event' }, 'truncated_stream'],
  ]
  for (const [message, expected, formatError] of cases) {
    const modelRuntime = runtime(() => message)
    const result = await evaluateHistoryQuestion({ ...input, modelRuntime }, 'Seven hours.')
    assert.equal(result.answerStatus, expected)
    assert.equal(result.answerFormatError, formatError)
    assert.equal(result.correctness, expected === 'complete' ? 'exact_match' : 'not_scored')
    assert.equal(result.answer, expected === 'complete' ? 'Seven hours.' : undefined)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/)
    assert.equal(modelRuntime.requests.length, 1)
  }
  for (const text of ['He said "answer": "7". Path C:\\sample.', '{7}', '7', 'Example: {"answer":"7"}',
    '{"reading":7}', '{"answer":"7","unit":"hours"}']) {
    const valid = runtime(() => assistant(JSON.stringify({ answer: text })))
    const result = await evaluateHistoryQuestion({ ...input, modelRuntime: valid, schemaModel: input.selected }, text)
    assert.equal(result.answer, text)
    assert.equal(result.correctness, 'exact_match')
  }
  const interim = runtime((_context, n) => n === 1
    ? assistant([{ type: 'text', text: complete },
      { type: 'toolCall', name: 'history_search', id: 'call', arguments: { query: 'PRIVATE_QUERY' } }], 'toolUse')
    : assistant(''))
  const emptyFinal = await evaluateHistoryQuestion({ ...input, modelRuntime: interim }, 'Seven hours.')
  assert.equal(emptyFinal.answerStatus, 'incomplete_answer')
  assert.equal(emptyFinal.answerFormatError, 'missing_text')
  assert.equal(emptyFinal.correctness, 'not_scored')
  assert.equal(interim.requests.length, 2)
  for (const failure of ['eof', 'disconnect', 'error']) {
    const error = { ...assistant('', 'error'), rawStopReason: 'PRIVATE_REASON', errorMessage: 'PRIVATE_ERROR' }
    const modelRuntime = { ...runtime(), streamSimple: () => ({
      async *[Symbol.asyncIterator]() {
        yield { type: 'start', partial: assistant('PRIVATE_FRAGMENT') }
        if (failure === 'disconnect') throw Error('PRIVATE_ERROR')
        if (failure === 'error') yield { type: 'error', reason: 'error', error }
      },
      result: async () => failure === 'error' ? error : assistant(complete),
    }) }
    const result = await evaluateHistoryQuestion({ ...input, modelRuntime }, 'Seven hours.')
    assert.equal(result.answerStatus, failure === 'error' ? 'provider_error' : 'truncated_stream')
    assert.equal(result.correctness, 'not_scored')
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/)
  }
})

for (const reader of ['resident', 'evaluation']) {
  test(`the ${reader} retains the history verification instructions without inviting further searches`, async t => {
    const { config, dir } = await fixture(t)
    const question = 'How many hours did the completed sessions take in total?'
    const models = runtime((_context, n) => n === 1
      ? assistant(['first', 'second'].map(query => ({ type: 'toolCall', name: 'history_search', id: query, arguments: { query } })), 'toolUse')
      : assistant(reader === 'resident' ? 'Unknown.' : '{"answer":"Unknown."}'))
    if (reader === 'resident') {
      const bot = await createPersonalAgent(config, { createRuntime: async () => models,
        createToolSelector: () => async () => ({ tools: ['history_search'] }) })
      t.after(() => bot.close())
      await bot.prompt(question)
    } else {
      const { evaluateHistoryQuestion } = await import('../scripts/history-eval-durable.mjs')
      const evidence = await evidenceFor(question)
      const result = await evaluateHistoryQuestion({ cwd: dir, modelRuntime: models, evidence, question,
        selected: fixtureModel.provider + '/' + fixtureModel.id, questionDate: '2026-03-10' }, 'PRIVATE_KEY_VALUE')
      assert.equal(result.answerStatus, 'complete')
    }
    assert.equal(models.requests.length, 2)
    const [first, final] = models.requests.map(request => JSON.stringify(
      request.messages.filter(message => message.role === 'user' || message.role === 'system')))
    assert.match(first, /Use history_search for a missing part/)
    assert.match(first, /search for the item before excluding it/)
    assert.match(first, /repeat.*limit.*16.*unread/i)
    assert.match(first, /terms from a related/i)
    assert.doesNotMatch(final, /history_search|PRIVATE_KEY_VALUE/)
    for (const prompt of [first, final]) {
      assert.match(prompt, /verify each required value separately/)
      assert.match(prompt, /Keep completed actions separate from plans and estimates/)
      assert.match(prompt, /A related event cannot fill a gap/)
      assert.match(prompt, /subject and role/)
      assert.match(prompt, /latest explicit correction/)
      assert.match(prompt, /inferred dates/)
      assert.match(prompt, /evidence of a change/)
      assert.match(prompt, /precision of the source/)
      assert.match(prompt, /message date.*event date/i)
      assert.match(prompt, /questions.*interest.*action/i)
      assert.match(prompt, /same scope/)
      assert.match(prompt, /recalculate.*distinct components/i)
      assert.match(prompt, /excerpts.*absence/i)
    }
  })
}
