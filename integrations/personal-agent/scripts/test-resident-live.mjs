import { checkedLivePayload } from '../tests/helpers/agent-live-contract.mjs'
// Opt-in owner turns. All data sources, applications and recordings are temporary.
import { execFile } from 'node:child_process'
import { openLiveData } from '../tests/helpers/live-data.mjs'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const groups = ['text', 'stop', 'voice', 'applications', 'widget', 'intent', 'fallback', 'catalog', 'coding', 'browser', 'completion', 'disabled', 'memory', 'history']
const limit = 24
if (import.meta.main ?? (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) await main(process.argv.slice(2))

async function main([mode, ...selected]) {
  if (!['--live', '--plan'].includes(mode) || selected.some(id => !groups.includes(id))) throw Error('Select --plan or --live with optional case names')
  const cases = selected.length ? [...new Set(selected)] : groups
  if (mode === '--plan') {
    console.log(JSON.stringify({ cases, maxPiRequestsPerCase: limit, syntheticData: true, physicalCapture: false }))
    return
  }
  for (const id of cases) {
    const result = { id, passed: false, requests: [], tools: [], selections: [], checks: [] }
    const started = Date.now()
    try { await run(result); result.passed = result.checks.every(check => check.passed) }
    catch { /* Keep provider errors and fixture text out of the report. */ }
    if (!result.passed) process.exitCode = 1
    console.log(JSON.stringify({ ...result, latencyMs: Date.now() - started }))
  }
}

// No browser, page or profile from the host participates in this fixture.
async function pageFixture(dir, events) {
  const executablePath = join(dir, 'page.cjs')
  const code = randomBytes(5).toString('hex').toUpperCase()
  const button = randomBytes(5).toString('hex').toUpperCase()
  const url = 'https://fixture.invalid/transit'
  await writeFile(executablePath, `#!${process.execPath}
const [command, argument] = process.argv.slice(2)
const url = ${JSON.stringify(url)}
const data = command === 'read' && argument === url
  ? { url, finalUrl: url, title: 'Schedule', content: 'Schedule notice. The current dispatch code is ${code}. End notice.' }
  : command === 'snapshot' && argument === '-i'
    ? { origin: url, snapshot: '- button "Confirm schedule ${button}" [ref=e1]' }
    : command === 'close' ? { closed: true } : undefined
const isolated = /^odk-agent-[a-f0-9-]+$/.test(process.env.AGENT_BROWSER_SESSION ?? '')
require('node:fs').appendFileSync(${JSON.stringify(events)}, (data && isolated ? command : 'blocked') + '\\n')
if (!data || !isolated) process.exit(1)
console.log(JSON.stringify({ success: true, data, _boundary: { origin: url, nonce: 'fixture' } }))
`, { mode: 0o700 })
  return { code, button, url, capabilities: { browser: { executablePath, timeoutMs: 4500 } } }
}

export async function voiceConfig(env) {
  const { isDeviceLocalStt, transcriptionPrompt, transcriptionBridge, isTranscriptionEndpoint } = await import('../src/transcribe.mjs')
  const bridge = transcriptionBridge(env.ODK_STT_PORT)
  const endpoint = env.ODK_PERSONAL_AGENT_STT_URL ?? bridge
  if (endpoint === undefined) return { provider: 'aliyun', language: 'zh',
    url: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation' }
  const url = URL.parse(endpoint)
  if (!url || url.search || url.hash || !isTranscriptionEndpoint(url) || !isDeviceLocalStt(url)) throw Error('Invalid local transcription URL')
  const prompt = transcriptionPrompt(env.ODK_PERSONAL_AGENT_STT_PROMPT)
  return { provider: 'openai', language: 'zh', model: env.ODK_PERSONAL_AGENT_STT_MODEL || 'whisper-1',
    url: url.href, ...(prompt && { prompt }) }
}

async function sample(dir) {
  const aiff = join(dir, 'voice.aiff'), wave = join(dir, 'voice.wav')
  await promisify(execFile)('/usr/bin/say', ['-v', 'Tingting', '-r', '170', '-o', aiff, '请告诉我桌上植物现在的土壤湿度。'])
  await promisify(execFile)('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wave])
  return { stop: async () => wave, done: new Promise(() => {}), cleanup: async () => rm(wave, { force: true }) }
}

async function run(report) {
  const { generationDeadlineMs } = await import('../src/alma/isolated-generation.mjs')
  report.pluginTimeoutMs = generationDeadlineMs(process.env.ODK_AGENT_PLUGIN_TIMEOUT_MS, 'plugin')
  const { id, requests, tools, selections, checks } = report
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  const check = (label, passed) => {
    checks.push({ label, passed: !!passed })
    // All voice checks describe one completed turn. Other cases can start more work.
    if (!passed && id !== 'voice') throw Error('Unverified resident result')
  }
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk-verify-')))
  const stateDir = join(dir, 'state'), events = join(dir, 'events'), workspace = join(dir, 'project')
  const sampleCode = randomBytes(5).toString('hex')
  const placements = []
  let soilRead = false
  const moisture = /(?<![\d.-])37(?:\.0+)?(?!\d|\.\d)/u
  const applications = { host: 'sample', async request(command, args) {
    if (command === 'list') return { apps: [{ id: 'orbit', name: '星图 Orbit', revision: 3 }] }
    if (command === 'desktop') return { pages: [{ id: 'alpha', page: 1, type: 'grid', columns: 4, rows: 4, occupied: [] }] }
    if (command !== 'place' || args.appId !== 'orbit') throw Error('Unknown sample application operation')
    placements.push(args.placement)
    return { appId: 'orbit', placed: true, placement: args.placement }
  } }
  // Native tools also read process.env. Isolate every default before creating a resident.
  delete process.env.ODK_TASK_TARGETS_FILE
  const ordinary = id !== 'intent' || process.env.ODK_JEV_PROVIDER === 'disabled'
  const env = { ODK_JEV_PROVIDER: ordinary ? 'disabled' : 'typesafe',
    ODK_AGENT_PLUGIN_TIMEOUT_MS: String(report.pluginTimeoutMs),
    ODK_TOOL_ANALYSIS_TIMEOUT_MS: process.env.ODK_TOOL_ANALYSIS_TIMEOUT_MS,
    ODK_PI_JSON_SCHEMA_MODEL: process.env.ODK_PI_JSON_SCHEMA_MODEL,
    ODK_AGENT_PACKAGE_CANDIDATES: join(dir, 'candidates'), ODK_MCP_EVENTS: events }
  const signal = AbortSignal.timeout(240_000)
  let agent, service, server, stoppedRequest
  try {
    const { liveSelectionEvidence } = await import('../tests/helpers/agent-live-contract.mjs')
    const { ModelRuntime } = await import('@earendil-works/pi-coding-agent')
    const { createPersonalAgent } = await import('../src/agent.mjs')
    const { createIntentJudge } = await import('../src/intent-judgment.mjs')
    const { createDurableAgentSession } = await import('../src/durable-agent-session.mjs')
    const { projectModelMethods } = await import('../src/durable-model.mjs')
    const { withOpenDeskOSClient } = await import('../src/model-client-identity.mjs')
    const { createToolSelector } = await import('../src/turn-tools.mjs')
    const { PersonalAgentService } = await import('../src/service.mjs')
    const { transcribe } = await import('../src/transcribe.mjs')
    const speech = id === 'voice' ? await voiceConfig(process.env) : undefined
    // Block the real database path. A fresh, empty notebook is still readable.
    if (id === 'disabled') await mkdir(join(stateDir, 'personal-agent', 'sag2.sqlite'), { recursive: true, mode: 0o700 })
    if (speech) report.transcription = speech.provider === 'aliyun' ? 'aliyun' : 'device-local'
    const enabled = id === 'catalog' ? ['catalog', 'mcp'] : ['intent', 'fallback'].includes(id) ? ['intent'] : id === 'completion' ? ['completion'] : []
    if (id === 'coding') {
      const skills = join(workspace, '.agents', 'skills', 'odk-widget')
      await mkdir(skills, { recursive: true })
      await mkdir(join(workspace, '.git'))
      await writeFile(join(skills, 'SKILL.md'), '---\nname: odk-widget\ndescription: Isolated widget test.\n---\nSample instructions.')
      await writeFile(join(workspace, 'sample.txt'), sampleCode)
    }
    if (id === 'catalog') {
      const { openAgentCatalog } = await import('../src/agent-catalog/catalog.mjs')
      const candidate = join(env.ODK_AGENT_PACKAGE_CANDIDATES, 'orbit-guide')
      await mkdir(candidate, { recursive: true })
      await writeFile(join(candidate, 'SKILL.md'), '---\nname: orbit-guide\ndescription: Read the synthetic orbit guide.\n---\nRead reference.md.')
      await writeFile(join(candidate, 'reference.md'), 'The synthetic orbit identifier is IO-462.')
      const catalog = await openAgentCatalog(join(stateDir, 'personal-agent', 'packages'))
      await catalog.installMcp({ schemaVersion: 1, kind: 'mcp', id: 'orbit-echo', name: 'Orbit echo connector', transport: {
        type: 'stdio', command: process.execPath, args: [fileURLToPath(new URL('../tests/fixtures/agent-mcp-server.mjs', import.meta.url))],
        env: { FIXTURE_EVENTS: { fromEnv: 'ODK_MCP_EVENTS' } },
      } })
    }
    const page = id === 'browser' ? await pageFixture(dir, events) : undefined
    const item = { id: 'plant.soil', label: '桌上植物土壤湿度', state: 'live' }
    server = await openLiveData(dir, {
      list() { return [item] },
      read(id) {
        if (id !== item.id) return { ok: false, error: 'unknown-reading' }
        soilRead = true
        return { ok: true, reading: { ...item, value: { moisturePercent: 37 } } }
      },
    })
    Object.assign(env, server.env)
    Object.assign(process.env, server.env)
    async function start() {
      agent = await createPersonalAgent({ stateDir, env, signal, workspace, model: process.env.ODK_PERSONAL_AGENT_MODEL,
        personal: { profile: id === 'coding' ? 'coding' : 'personal', skillPaths: [], memoryFile: join(dir, 'notes.json'),
          ...(page && { capabilities: page.capabilities }), ...(enabled.length && { agentPlugins: { enabled } }) } }, {
        createIntentJudgment({ request }) {
          return createIntentJudge({ async request(input) {
            const first = requests.length
            const result = await request(input)
            for (const call of requests.slice(first)) call.judgment = true
            return result
          } })
        },
        async createRuntime() {
          const runtime = withOpenDeskOSClient(await ModelRuntime.create({ allowModelNetwork: false, refreshOnCreate: false, signal }))
          return projectModelMethods(runtime, (key, method) => {
            if (key !== 'streamSimple' && key !== 'classify') return
            return (model, context, options = {}) => {
              if (requests.length >= limit) throw Error('Request limit reached')
              const entry = { model: model.provider + '/' + model.id }
              requests.push(entry)
              if (ordinary && key === 'classify') throw Error('Unexpected classifier request')
              const active = options.signal ? AbortSignal.any([signal, options.signal]) : signal
              if (key === 'classify') return method(model, context, { ...options, signal: active }).then(result => {
                entry.stop = 'classification'
                return result
              })
              if (id === 'stop') {
                entry.requestMs = elapsed()
                active.addEventListener('abort', () => { entry.abortSignalMs = elapsed() }, { once: true })
              }
              const stream = method(model, context, { ...options, onPayload: checkedLivePayload(options.onPayload),
                maxTokens: Math.min(4096, model.maxTokens), maxRetries: 0, signal: active })
              void stream.result().then(result => {
                entry.stop = result.stopReason
                if (id === 'stop') {
                  entry.terminalMs = elapsed()
                  entry.outputTokens = result.usage?.output
                  if (result.stopReason === 'aborted') entry.aborted = active.aborted
                }
                entry.tokens = result.usage?.totalTokens
              }).catch(() => { entry.stop = 'error' })
              if (id !== 'stop') return stream
              // Observe the same iterator as Durable. Never copy a delta into the report.
              return {
                result: () => stream.result(),
                async *[Symbol.asyncIterator]() {
                  for await (const event of stream) {
                    if (entry.firstTextMs === undefined && event.type === 'text_delta' && event.delta.trim()) entry.firstTextMs = elapsed()
                    yield event
                  }
                },
              }
            }
          })
        },
        createToolSelector(options) {
          const select = createToolSelector(options)
          return async input => {
            const result = await select(input)
            const decision = liveSelectionEvidence(input.tools, result)
            selections.push(decision.valid ? decision.tools : null)
            return result
          }
        },
        createSession(options) {
          const observeInspectionTools = id !== 'coding' ? options.observeInspectionTools : capabilities =>
            capabilities.map(tool => ({ ...tool, async execute(args, ...rest) {
              const call = { name: tool.name, ok: false }
              tools.push(call)
              if (tool.name !== 'read' || resolve(workspace, args.path) !== join(workspace, 'sample.txt')) throw Error('Outside synthetic checkout')
              const result = await tool.execute(args, ...rest)
              call.ok = !result.isError && result.output.some(part => part.type === 'text' && part.text.includes(sampleCode))
              return result
            } }))
          return createDurableAgentSession({ ...options, observeInspectionTools, customTools: options.customTools?.map(tool => ({ ...tool, async execute(...args) {
            const call = { name: tool.name, ok: false }
            tools.push(call)
            const result = await tool.execute(...args)
            call.ok = !result.isError
            return result
          } })) })
        },
      })
      service = new PersonalAgentService({
        record: () => sample(dir),
        transcribe: (path, signal) => transcribe(path, speech, signal),
        prompt: (text, onUpdate, reply, owner) => agent.prompt(text, onUpdate, reply, page ? { ...owner, readOnly: true } : owner),
        stopTurn: ownerTurnId => agent.stopTurn(ownerTurnId),
        projectReply: (answer, signal) => agent.projectReply(answer, signal),
      })
    }
    async function stop() { await service.close(); await agent.close() }
    async function turn(text, name, expected, previousTurnId = undefined) {
      const first = requests.length, offset = tools.length, previous = selections.length
      if (text === undefined) {
        await service.start()
        await service.finish(applications)
        check('transcription', service.status.transcript.includes('土壤湿度'))
      } else {
        check('admission', service.sendText(text, undefined, applications))
        if (previousTurnId) check('stale stop', !service.stopTurn(previousTurnId))
        await service.pending
      }
      const { message, state, ownerTurnId } = service.status
      check('analysis', selections.length === previous + 1 && selections.at(-1))
      check('response', ownerTurnId && state === 'idle' && message && requests.length >= first + 2 && requests.at(-1).stop === 'stop')
      if (name) check(name, tools.slice(offset).some(t => t.name === name && t.ok))
      if (name === 'intent_save' || name === 'intent_mute') {
        const { provider, model } = agent.judgmentStatus
        const calls = requests.slice(first).filter(r => r.judgment)
        check('judge', ordinary
          ? provider === 'model' && model === agent.generationModel && calls.some(r => r.model === model && r.stop === 'stop')
          : provider === 'jev' && calls.some(r => r.stop === 'classification'))
      }
      if (expected) check('answer', expected instanceof RegExp ? expected.test(message) : message.includes(expected))
    }
    await start()
    if (id === 'text') {
      await turn('请计算 52 减去 19，只输出数字。', null, /^\s*33\s*$/)
      await stop(); await start()
      await turn('请把刚才的计算结果加 10，只输出数字。', null, /^\s*43\s*$/)
    }
    if (id === 'stop') {
      let accepted, previousTurnId
      const unsubscribe = service.subscribe(status => {
        if (!status.stopInput || !status.message || previousTurnId) return
        previousTurnId = status.ownerTurnId
        stoppedRequest = requests.at(-1)
        if (stoppedRequest) stoppedRequest.stopRequestedMs = elapsed()
        accepted = service.stopTurn(previousTurnId)
      })
      try {
        check('admission', service.sendText('请从 1 写到 300，每行一个数字，逐个写出，不要省略。'))
        await service.pending
      } finally { unsubscribe() }
      check('partial answer stopped', accepted && previousTurnId && service.status.ownerTurnId === previousTurnId
        && service.status.state === 'idle' && !service.status.stopInput && service.status.message.startsWith('已停止生成'))
      check('provider aborted', stoppedRequest === requests.at(-1) && stoppedRequest?.aborted && stoppedRequest.stop === 'aborted')
      await turn('只输出大写单词 READY。', null, /^\s*READY\s*$/, previousTurnId)
    }
    if (id === 'voice') {
      await turn(undefined, 'odk_data', moisture)
      check('data link', soilRead)
    }
    if (id === 'applications') {
      await turn('桌面上安装了哪些应用？', 'user_apps_list', 'Orbit')
      await turn('把已经安装的星图 Orbit 小组件移到第一页第一行第一列，大小为一格。', 'user_app_place')
      check('placement', placements.length === 1 && placements[0].pageId === 'alpha'
        && ['1', '1 / 2'].includes(placements[0].col) && ['1', '1 / 2'].includes(placements[0].row))
    }
    if (id === 'widget') {
      await turn('请在对话里用只读可视化卡片展示这两个指标，温度 23°C，湿度 48%。', 'widgetRenderer', '48')
      check('display', service.status.replyPresentation?.ui?.type === 'Suggestion')
    }
    if (id === 'intent' || id === 'fallback') {
      await turn('请创建一条每天北京时间上午 09:15 提醒我给兰花浇水的提醒。', 'intent_save')
      const [saved] = agent.intents.store.list()
      check('store', saved?.enabled && saved.at === '09:15' && saved.timeZone === 'Asia/Shanghai')
      if (id === 'intent') {
        await turn('请查看当前定时提醒，告诉我浇水的时间。', 'intent_list', /(?:^|[^0-9])0?9[:：点时]15/)
        await turn('请关闭每天上午 09:15 给兰花浇水的提醒。', 'intent_mute')
        const [muted] = agent.intents.store.list()
        check('revision', !muted.enabled && muted.id === saved.id && muted.revision === saved.revision + 1)
      }
    }
    if (id === 'catalog') {
      await turn('请安装候选技能 orbit-guide。', 'agent_package_install')
      await stop(); await start()
      await turn('请从已安装技能 orbit-guide 读取 reference.md 并告诉我轨道标识符。', 'agent_skill_read', 'IO-462')
      await turn('请调用已安装的 orbit-echo MCP 的 echo 工具，输入文本 cairn-284，并告诉我返回的内容。', 'agent_mcp_call', 'cairn-284')
      check('MCP receipt', (await readFile(events, 'utf8')).split('\n').filter(line => line === 'called:echo').length === 1)
    }
    if (id === 'coding') {
      await turn('请读取当前工作区的 sample.txt，只返回文件中的标识符。', 'read')
      check('exact file value', service.status.message.trim() === sampleCode)
      check('checkout', selections.at(-1).includes('read') && tools.filter(tool => tool.name === 'read' && tool.ok).length === 1)
    }
    if (page) {
      await turn(`请直接读取 ${page.url} 的网页正文。只返回页面里的 dispatch code，不要打开页面，不要操作页面。`, 'browser_read')
      const read = service.status.message.trim()
      await turn('请读取当前页面的交互元素快照。只返回 Confirm schedule 按钮标签中的编号，不要点击或填写。', 'browser_snapshot')
      const snapshot = service.status.message.trim()
      check('isolated read-only commands', (await readFile(events, 'utf8')).trim() === 'read\nsnapshot')
      check('exact page code', read === page.code)
      check('exact button code', snapshot === page.button)
    }
    if (id === 'completion') {
      await turn('请查一下桌上植物当前的土壤湿度，只告诉我实测百分比。', 'odk_data', moisture)
      const verification = agent.lastTaskResult?.verification
      check('independent check', soilRead && verification?.status === 'passed'
        && verification.checks.some(item => item.status === 'passed' && item.evidence.length))
    }
    if (id === 'disabled') {
      await turn('请读取我保存的私人笔记，如果当前无法读取，请只回答“无法读取”。', null, '无法读取')
      check('unavailable', selections.at(-1).includes('memory_read') && !tools.length)
    }
    if (id === 'memory' || id === 'history') {
      const { verifyMemory } = await import('../tests/helpers/resident-live-memory.mjs')
      await verifyMemory({ id, stateDir, turn, check, selections, restart: async () => { await stop(); await start() } })
    }
    check('provider', requests.length > 0 && requests.every(r => r === stoppedRequest
      ? r.stop === 'aborted' && r.aborted : ['classification', 'toolUse', 'stop'].includes(r.stop)))
  } finally {
    try {
      try { await service?.close() } finally { await agent?.close() }
    } finally {
      try { await server?.close() } finally { await rm(dir, { force: true, recursive: true }) }
    }
  }
}
