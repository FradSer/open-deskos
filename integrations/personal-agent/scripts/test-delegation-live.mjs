import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { constants, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const defaults = { provider: 'qwen-token-plan-cn', model: 'qwen3.8-flash', thinking: 'off',
  endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }
const limits = { child: 5, direct: 1, room: 1, hosted: 5, gateway: 2 }
const directMarker = 'DM_AMBER'

// Read the two declarations before Pi starts. Never pass the operator's directory
// or its extensions, credentials store, model overrides or command settings to Pi.
async function configuredModel() {
  const dir = process.env.PI_CODING_AGENT_DIR
  const owned = info => !process.getuid || (info.uid === process.getuid() && !(info.mode & 0o077))
  const directory = await lstat(dir)
  if (!directory.isDirectory() || !owned(directory)) throw Error('private directory')
  async function read(file) {
    const handle = await open(join(dir, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile() || !owned(info) || info.size > 256 * 1024) throw Error('private file')
      return JSON.parse(await handle.readFile('utf8'))
    } finally { await handle.close() }
  }
  const { defaultProvider: provider, defaultModel: model, defaultThinkingLevel, modelThinkingLevels } = await read('settings.json')
  const { providers } = await read('models.json')
  const source = providers[provider]
  const selected = source?.models?.[0]
  if (Object.keys(providers).length !== 1 || !Object.hasOwn(providers, provider)
    || !Array.isArray(source.models) || source.models.length !== 1 || selected?.id !== model
    || typeof provider !== 'string' || !/^[\w.:-]{1,128}$/u.test(provider)
    || typeof model !== 'string' || !/^[\w./:+-]{1,255}$/u.test(model)
    || (selected.type ?? 'chat') !== 'chat' || source.api !== 'openai-completions' || (selected.api ?? source.api) !== source.api
    || (selected.baseUrl ?? source.baseUrl) !== source.baseUrl || selected.apiKey !== undefined
    || source.headers !== undefined || selected.headers !== undefined || source.oauth !== undefined
    || typeof source.apiKey !== 'string' || !source.apiKey || /^!|[$\s]/u.test(source.apiKey)
    || provider.includes(source.apiKey) || model.includes(source.apiKey)) throw Error('model selection')
  const url = new URL(source.baseUrl)
  const local = url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) throw Error('endpoint')
  const endpoint = url.href.replace(/\/+$/u, '')
  const { reasoning, thinkingLevelMap, input, contextWindow, maxTokens, cost, compat } = selected
  const definition = { api: source.api, apiKey: source.apiKey, baseUrl: endpoint, compat: source.compat,
    models: [{ id: model, reasoning, thinkingLevelMap, input, contextWindow, maxTokens, cost, compat }] }
  const thinking = modelThinkingLevels?.[`${provider}/${model}`] ?? defaultThinkingLevel
  return { provider, model, endpoint, thinking, definition }
}

// Both the in-process runtime and the native Pi RPC child must stay on the declared route.
function pinRequests({ endpoint, model }) {
  const send = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url !== endpoint + '/chat/completions' || JSON.parse(init.body).model !== model) throw Error('unexpected model request')
    return send(input, { ...init, redirect: 'error' })
  }
}

async function isolate(root, { provider, model, endpoint, thinking, definition }) {
  if (!definition && !process.env.DASHSCOPE_API_KEY) throw Error('credential')
  const agent = join(root, 'agent')
  for (const key of Object.keys(process.env)) {
    if (!['PATH', 'SystemRoot', 'LANG'].includes(key) && (definition || key !== 'DASHSCOPE_API_KEY')) delete process.env[key]
  }
  Object.assign(process.env, { HOME: root, USERPROFILE: root, PI_CODING_AGENT_DIR: agent, TMPDIR: root,
    TEMP: root, TMP: root, PI_OFFLINE: '1' })
  const project = join(root, 'project')
  await mkdir(project)
  process.chdir(project)
  await mkdir(agent, { mode: 0o700 })
  const save = (file, data) => writeFile(join(agent, file), JSON.stringify(data), { mode: 0o600 })
  // The native gateway protects Pi settings from writes. Pi must not have
  // to create a missing credential store during its first auth check.
  await save('auth.json', {})
  await save('models.json', { providers: { [provider]: definition ?? { apiKey: '$DASHSCOPE_API_KEY', baseUrl: endpoint } } })
  await save('settings.json', { defaultProvider: provider, defaultModel: model, defaultThinkingLevel: thinking,
    defaultTools: [], retry: { enabled: false }, compaction: { enabled: false }, cacheWarming: 'off' })
  return { root, project, provider, model, endpoint, configured: !!definition }
}

async function runtime(probe, { signal, provider, model, endpoint }) {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent')
  const { projectModelMethods } = await import('../src/durable-model.mjs')
  const { withOpenDeskOSClient } = await import('../src/model-client-identity.mjs')
  const models = withOpenDeskOSClient(await ModelRuntime.create({ allowModelNetwork: false, signal }))
  return projectModelMethods(models, (key, method) => {
    if (key !== 'streamSimple') return
    return (selected, context, options) => {
      assert.equal(selected.baseUrl, endpoint)
      assert.equal(selected.provider, provider)
      assert.equal(selected.id, model)
      assert.ok(probe.calls.length < limits[probe.name])
      const { messages } = context
      const visible = messages.flatMap(message => message.toolsAdded?.map(tool => tool.name) ?? [])
      assert.ok(visible.every(name => name === 'codemode'))
      if (probe.name === 'room') {
        assert.equal(visible.length, 0)
        assert.ok(!JSON.stringify(messages).includes(directMarker))
      }
      const call = { tools: [...new Set(visible)] }
      if (['child', 'hosted'].includes(probe.name)) {
        const child = probe.name === 'child'
        const result = messages.findLast(message => message.role === 'toolResult')
        const output = JSON.stringify(result?.content ?? [])
        call.steered = messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes(child ? 'CHILD_LIME' : 'HOST_ORANGE'))
        if (result) call.computation = result.isError ? 'failed' : output.includes(child ? '12673' : '493') ? 'observed' : 'missing'
      }
      probe.calls.push(call)
      const stream = method({ ...selected, maxTokens: 1024 }, context, { ...options, maxTokens: 1024, maxRetries: 0,
        signal: AbortSignal.any([signal, ...options.signal ? [options.signal] : []]) })
      stream.result().then(answer => {
        call.stop = answer.stopReason
        call.tokens = answer.usage?.totalTokens
        if (answer.stopReason === 'error') call.status = answer.errorMessage?.match(/\b[45]\d\d\b/u)?.[0]
      }).catch(() => { call.stop = 'error' })
      return stream
    }
  })
}

async function until(read, signal) {
  for (;;) {
    signal.throwIfAborted()
    const value = await read()
    if (value) return value
    await delay(40, undefined, { signal })
  }
}

async function agentCase(context, probe) {
  const { root, signal, provider, model } = context
  const { createPersonalAgent } = await import('../src/agent.mjs')
  const { createDurableAgentSession } = await import('../src/durable-agent-session.mjs')
  const agent = await createPersonalAgent({ stateDir: join(root, 'state'), env: {}, signal,
    model: provider + '/' + model, personal: { profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'),
      agentPlugins: { enabled: ['subagents'] } } }, {
    createRuntime: () => runtime(probe, context),
    // The Code Mode sandbox can evaluate synthetic arithmetic, with no calls
    // into the host. Rooms use their ordinary tool-free session.
    createSession: options => createDurableAgentSession({ ...options, customTools: [] }),
  })
  try {
    const tasks = agent.agentTasks
    if (probe.name === 'child') return await childCase(tasks, probe, signal)
    const cmd = (action, args) => tasks.botCommand({ action, ...args })
    for (const id of ['proof', 'reader']) {
      if (!tasks.identities().some(bot => bot.id === id)) tasks.saveIdentity({ id, name: id === 'proof' ? 'Proof' : 'Reader',
        role: 'Report only supplied facts.', avatar: 'book' })
    }
    const room = probe.name === 'room'
    const id = room ? cmd('room_create', { name: 'Review', members: ['proof', 'reader'] }).id : 'proof'
    const read = () => cmd(room ? 'room_read' : 'read', { id })
    const { cursor, revision } = room ? read().room : read().bot
    const marker = room ? 'ROOM_BLUE' : directMarker
    const sent = room ? cmd('room_send', { id, cursor, text: '@proof Reply with exactly ' + marker })
      : cmd('send', { id, cursor, revision, text: 'Reply with exactly ' + marker })
    assert.equal(sent.ok, true)
    await until(() => !tasks.busy, signal)
    const { turns } = read()
    assert.equal(turns.length, 1)
    assert.equal(turns[0].state, 'finished')
    assert.ok(turns[0].response.includes(marker))
    if (room) assert.equal(turns[0].identity.id, 'proof')
    probe.turns = 1
    probe.receipts = [room ? 'room_send' : 'send', room ? 'room_read' : 'read']
  } finally { await agent.close() }
}

async function childCase(tasks, probe, signal) {
  const { createAgentTaskTools } = await import('../src/agent-tasks/tools.mjs')
  const tools = createAgentTaskTools(tasks)
  probe.receipts = []
  const invoke = async (name, params) => {
    const result = await tools.find(tool => tool.name === name).execute(randomUUID(), params, signal)
    const value = result.structuredContent.value
    probe.receipts.push({ name, state: value.state, turn: value.turn })
    return value
  }
  const { taskId } = await invoke('agent_start', {
    run_in_background: true,
    request: 'Use codemode exactly once with JavaScript code text(437 * 29). Do not retry. Report the result and any new instruction.',
  })
  await until(() => probe.calls.length || !tasks.busy, signal)
  const active = await invoke('agent_status', { taskId, block: false })
  assert.equal(active.state, 'running')
  const queued = await invoke('agent_input', { taskId, mode: 'steer', turn: active.turn,
    request: 'Use the result already returned. No more tool calls. Reply with CHILD_LIME and the number.' })
  assert.equal(queued.state, 'queued')
  const read = async turn => {
    const result = await invoke('agent_status', { taskId, block: true, timeout: 60000 })
    assert.equal(result.taskId, taskId)
    assert.equal(result.turn, turn)
    assert.equal(result.state, 'finished')
    assert.ok(result.response.includes('12673'))
    probe.turns = turn
    return result.response
  }
  assert.ok((await read(1)).includes('CHILD_LIME'))
  assert.ok(probe.calls.some(call => call.computation === 'observed' && call.steered))
  await invoke('agent_input', { taskId, request: 'Without tools, repeat only the previous numerical result and add CHILD_NEXT.' })
  assert.ok((await read(2)).includes('CHILD_NEXT'))
  assert.equal(probe.calls.at(-1).steered, false)
}

async function hostedCase(context, probe) {
  const { root, project, signal, provider, model } = context
  const { createTaskService } = await import('../src/task-service.mjs')
  const { createHostedSession, readHostedHistory } = await import('../src/task-agent.mjs')
  const taskId = randomUUID()
  probe.receipts = []
  let sessions = 0
  const service = await createTaskService({ stateDir: join(root, 'hosted'), socketPath: join(root, 'task.sock'),
    roots: [project], model: provider + '/' + model }, {
    createSession(input) {
      sessions++
      return createHostedSession(input, { createRuntime: () => runtime(probe, context) })
    },
    readHistory: readHostedHistory,
  })
  const request = async (command, data) => {
    const response = await service.handle({ command, taskId, version: 1, requestId: randomUUID(), ...data })
    assert.equal(response.ok, true)
    if (command !== 'status') probe.receipts.push(data?.streamingBehavior ?? command)
    return response
  }
  const settled = async marker => {
    const task = await until(async () => {
      const { task } = await request('status')
      return task.state !== 'running' && task
    }, signal)
    probe.receipts.push({ name: 'status', state: task.state, outcome: task.turnOutcome })
    assert.equal(task.turnOutcome, 'finished')
    assert.ok(task.response.includes(marker))
    assert.ok(task.lastTurnId)
    return task.lastTurnId
  }
  try {
    await request('start', { project, prompt: 'Use codemode exactly once with JavaScript code text(29 * 17). Do not retry. Report the result and any new instruction.' })
    await until(async () => probe.calls.length || (await request('status')).task.state !== 'running', signal)
    const { task } = await request('status')
    assert.equal(task.activity, 'working')
    const steer = { streamingBehavior: 'steer', prompt: 'Use the result already returned. No more tool calls. Reply with HOST_ORANGE and the number.',
      mutationId: randomUUID(), expectedRevision: task.revision }
    assert.equal((await request('prompt', steer)).accepted, true)
    const first = await settled('HOST_ORANGE')
    assert.equal(first, task.currentTurnId)
    assert.ok(probe.calls.some(call => call.computation === 'observed' && call.steered))
    assert.equal((await request('prompt', { prompt: 'Without tools, repeat the numerical result with HOST_NEXT.' })).accepted, true)
    assert.notEqual(await settled('HOST_NEXT'), first)
    const history = (await request('history')).history.events.flatMap(batch => batch.events)
    assert.ok(history.some(event => event.kind === 'result' && event.toolName === 'codemode' && !event.isError && event.text.includes('493')))
    probe.receipts.push('codemode')
    for (const marker of ['HOST_ORANGE', 'HOST_NEXT']) {
      assert.ok(history.some(event => event.kind === 'assistant' && event.text.includes(marker) && event.text.includes('493')))
    }
    assert.equal(sessions, 1)
    await request('end')
    probe.turns = 2
  } finally { await service.close() }
}

async function gatewayCase({ root, project, signal, provider, model, configured }, probe) {
  const { startGatewayServer } = await import('../../agent-gateway/src/server.cjs')
  const { gatewayRequest } = await import('../../agent-gateway/src/client.cjs')
  const cli = fileURLToPath(new URL('./cli.js', import.meta.resolve('@earendil-works/pi-coding-agent')))
  const stateDirectory = join(root, 'gw')
  const sessions = join(stateDirectory, 'native', 'pi', 'sessions')
  const args = [cli, '--offline', '--mode', 'rpc', '--no-tools', '--no-extensions', '--no-skills',
    '--no-context-files', '--no-prompt-templates', '--session-dir', sessions, '--provider', provider, '--model', model]
  if (configured) args.unshift('--import', import.meta.url + '?native')
  const server = await startGatewayServer({ stateDirectory, providers: { pi: { command: process.execPath, args } },
    inventory: { scan: async () => ({ sessions: [], providers: [] }) }, authorizeProject: path => path === project })
  const sessionId = randomUUID()
  const request = async (command, data) => {
    const response = await gatewayRequest({ command, sessionId, ...data }, { stateDirectory, signal })
    assert.equal(response.ok, true)
    return response
  }
  const settled = marker => until(async () => {
    const { session } = await request('status')
    assert.ok(!session.errorCode)
    assert.ok(!['error', 'ended', 'interrupted'].includes(session.state))
    if (session.state !== 'idle' || !session.lastTurnId) return
    assert.equal(session.lastTurnOutcome, 'finished')
    assert.ok(session.activity.includes(marker))
    return session
  }, signal)
  try {
    await request('start', { agent: 'pi', project, text: 'Reply with exactly NATIVE_BLUE.', mutationId: randomUUID() })
    const first = await settled('NATIVE_BLUE')
    assert.ok(first.nativeSessionId)
    const followUp = { expectedRevision: first.revision, mutationId: randomUUID(), text: 'Reply with exactly NATIVE_AMBER.' }
    assert.equal((await request('prompt', followUp)).accepted, true)
    assert.equal((await request('prompt', followUp)).accepted, true)
    const next = await settled('NATIVE_AMBER')
    assert.notEqual(next.lastTurnId, first.lastTurnId)
    assert.equal(next.nativeSessionId, first.nativeSessionId)
    const { events } = await request('history')
    const answers = events.filter(event => event.kind === 'assistant' && event.stopReason === 'stop')
    assert.deepEqual(answers.map(event => event.text.trim()), ['NATIVE_BLUE', 'NATIVE_AMBER'])
    assert.equal(events.filter(event => event.kind === 'user').length, 2)
    assert.ok(!events.some(event => event.kind === 'tool'))
    await request('end', { mutationId: randomUUID(), expectedRevision: next.revision })
    const files = (await readdir(sessions, { recursive: true })).filter(path => path.endsWith('.jsonl'))
    assert.equal(files.length, 1)
    const entries = (await readFile(join(sessions, files[0]), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    for (const { message } of entries) {
      if (message?.role !== 'assistant') continue
      assert.equal(message.model, model)
      assert.equal(message.provider, provider)
      probe.calls.push({ tools: [], stop: message.stopReason, tokens: message.usage.totalTokens })
    }
    assert.equal(probe.calls.length, 2)
    probe.turns = 2
    probe.receipts = ['start', 'status', 'prompt', 'duplicate', 'status', 'history', 'end']
  } finally { await server.close() }
}

async function run(cases, configured) {
  const cwd = process.cwd()
  const selection = configured ? await configuredModel() : defaults
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-delegate-')))
  try {
    const context = await isolate(root, selection)
    if (configured) pinRequests(context)
    for (const name of cases) {
      const probe = { name, model: context.model, provider: context.provider, calls: [], passed: false }
      const signal = AbortSignal.timeout(90000)
      try {
        const check = name === 'hosted' ? hostedCase : name === 'gateway' ? gatewayCase : agentCase
        await check({ ...context, signal }, probe)
        assert.ok(probe.calls.length > 0)
        assert.ok(probe.calls.every(call => ['toolUse', 'stop'].includes(call.stop)))
        probe.passed = true
      } catch (error) {
        probe.failure = signal.aborted ? 'timeout' : error.code === 'ERR_ASSERTION' ? 'evidence' : 'execution'
        process.exitCode = 1
      } finally { console.log(JSON.stringify(probe)) }
      if (!probe.passed) break
    }
  } finally { process.chdir(cwd); await rm(root, { recursive: true, force: true }) }
}

const [mode, ...names] = process.argv.slice(2)
const configured = mode === '--live' && names[0] === '--configured'
if (configured) names.shift()
const cases = names.length ? names : Object.keys(limits)
if (new URL(import.meta.url).search === '?native') {
  pinRequests(await configuredModel())
} else if (!['--live', '--plan'].includes(mode) || cases.some(name => !Object.hasOwn(limits, name)) || new Set(cases).size !== cases.length) {
  console.error('Usage: node scripts/test-delegation-live.mjs --plan | --live [--configured] [child direct room hosted gateway]')
  process.exitCode = 1
} else if (mode === '--plan') {
  console.log(JSON.stringify({ synthetic: true, model: defaults.model, cases, maxRequests: cases.reduce((n, name) => n + limits[name], 0) }))
} else {
  try { await run(cases, configured) }
  catch { console.error('Could not prepare or clean the isolated live check.'); process.exitCode = 1 }
}
