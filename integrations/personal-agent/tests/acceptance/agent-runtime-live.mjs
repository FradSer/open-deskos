import { parsePluginInput } from '../../src/agent-plugins/prompt.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { generationDeadlineMs } from '../../src/alma/isolated-generation.mjs'
import { toolAnalysisDeadlineMs } from '../../src/alma/tool-analysis.mjs'
import { createPersonalAgent } from '../../src/agent.mjs'
import { withOpenDeskOSClient } from '../../src/model-client-identity.mjs'
import { createToolSelector } from '../../src/turn-tools.mjs'
import { openAgentCatalog } from '../../src/agent-catalog/catalog.mjs'
import { createExperienceStore } from '../../src/agent-plugins/experience.mjs'
import { createSAG2 } from '../../src/sag2.mjs'
import { liveJevResponse } from '../fixtures/live-jev-response.mjs'
import { createJevClient } from '../../src/jev-client.mjs'
import { reportScore, reportSkill, reportProcedure } from '../fixtures/agent-learning-reports.mjs'
import { capLiveModelOutput, liveSelectionEvidence, fullExperienceReceipt, createLivePlan, selectLiveEvaluation, classifyLiveFailure, liveStopPolicy, recordLiveGenerationUsage, selectLiveChildAdmission, assertLiveChildTurn, createLiveRequestBudget, createBudgetedFetch } from '../helpers/agent-live-contract.mjs'
import { pluginEvidenceMetadata, toolExecutionMetadata } from '../helpers/agent-live-plugin-evidence.mjs'

let input = ''
for await (const chunk of process.stdin) { input += chunk; if (Buffer.byteLength(input) > 262144) throw Error('Live configuration exceeds its limit') }
const credentials = JSON.parse(input)
input = ''
const evaluation = selectLiveEvaluation({ mode: credentials.evaluation?.mode ?? credentials.plan?.mode, scenario: credentials.evaluation?.scenario ?? credentials.plan?.scenario, taskEvaluation: credentials.taskEvaluation === true })
const plan = createLivePlan({ ...credentials.plan, ...evaluation })
const pluginTimeoutMs = generationDeadlineMs(credentials.pluginTimeoutMs)
const analysisTimeoutMs = toolAnalysisDeadlineMs(credentials.analysisTimeoutMs)
const offline = credentials.offlineFixture === true
const fixture = offline ? await import('../helpers/agent-live-offline.mjs') : undefined
const healthProbe = evaluation.scenario === 'provider-health'
const budget = createLiveRequestBudget(plan.maxRequests)
const report = { candidate: credentials.candidate, fingerprints: credentials.fingerprints, startedAt: new Date().toISOString(),
  model: { provider: credentials.provider, id: credentials.model.id, api: credentials.model.api, pricingKnown: credentials.pricingKnown === true, actualCharge: 'not_established' },
  limits: { pluginTimeoutMs, analysisTimeoutMs, maxRequests: plan.maxRequests, maxOutputTokens: plan.maxOutputTokens, deadlineMs: plan.deadlineMs }, transport: credentials.transport ?? 'direct',
  platform: process.platform, arch: process.arch, syntheticData: true, realModel: false, realJev: false, offlineFixture: offline,
  productionWrites: false, physicalCapture: false, renderedUI: false, calls: budget.calls, scenarios: [], toolSelections: [], taskChecks: [], pluginChecks: [], toolChecks: [],
  coverage: evaluation.coverage, evaluation, stopPolicy: liveStopPolicy,
  setup: { method: evaluation.mode === 'core' ? 'natural_language' : evaluation.scenario === 'provider-health' ? 'none' : 'host_fixture', naturalLanguageVerified: false } }
const controller = new AbortController(), deadline = setTimeout(() => controller.abort(), plan.deadlineMs)
const bots = new Set()
let phase = 'initializing', retrievals = 0
const retrieved = new Set()
const base = offline ? credentials.fixtureDirectory : '/tmp/agent-runtime-live', candidates = join(base, 'candidates')
process.env.PI_CODING_AGENT_DIR = join(base, 'agent-settings')
const plugins = ['experience', 'completion', 'learning', 'catalog', 'mcp', 'subagents']
const env = { ODK_AGENT_PLUGIN_TIMEOUT_MS: String(pluginTimeoutMs), ODK_AGENT_PACKAGE_CANDIDATES: candidates,
  ODK_TOOL_ANALYSIS_TIMEOUT_MS: String(analysisTimeoutMs),
  ...(healthProbe && !credentials.modelJudgment ? { TYPESAFE_API_KEY: credentials.jevKey } : { ODK_JEV_PROVIDER: 'disabled' }) }
let childStore
const manifest = { schemaVersion: 1, kind: 'mcp', id: 'learning-reports', name: 'Synthetic report connector', transport: {
  type: 'stdio', command: process.execPath, args: [fileURLToPath(new URL('../fixtures/agent-learning-server.mjs', import.meta.url))],
} }
const skill = reportSkill
const modelName = `${credentials.provider}/${credentials.model.id}`
const mark = (name, details = {}) => report.scenarios.push({ name, passed: true, ...details })
function pluginInput(context) {
  const all = JSON.stringify(context.messages)
  if (!all.includes('Check the current Personal Agent task after')) return undefined
  const user = context.messages.findLast(message => message.role === 'user')
  const text = typeof user?.content === 'string' ? user.content : user?.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? ''
  try { return parsePluginInput(text.slice('Personal Agent request:\n'.length)) } catch { return undefined }
}
function recordReceipts(context) {
  if (!JSON.stringify(context.messages).includes('Check the current Personal Agent task after')) return
  const user = context.messages.findLast(message => message.role === 'user')
  const text = typeof user?.content === 'string' ? user.content : user?.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? ''
  try {
    const value = parsePluginInput(text.slice('Personal Agent request:\n'.length))
    for (const receipt of value.receipts.filter(fullExperienceReceipt)) {
      const key = `${phase}:${receipt.id}:${receipt.text}`
      if (!retrieved.has(key)) { retrieved.add(key); retrievals++ }
    }
  } catch { /* Receipt assertions remain owned by the runtime. */ }
}
async function createRuntime() {
  const runtime = offline ? fixture.createOfflineAcceptanceRuntime(() => phase) : await ModelRuntime.create({ authPath: join(base, 'agent-settings', 'auth.json'), modelsPath: null, refreshOnCreate: false })
  runtime.registerProvider(credentials.provider, { ...credentials.providerConfig, models: [credentials.model] })
  return new Proxy(offline ? runtime : withOpenDeskOSClient(runtime), { get(target, key) {
    if (key === 'streamSimple') return (model, context, options) => {
      controller.signal.throwIfAborted()
      const calls = []
      const toolCheck = toolExecutionMetadata(context)
      if (toolCheck && report.toolChecks.length < 128) report.toolChecks.push({ phase, ...toolCheck })
      if (offline) calls.push(budget.reserve('generation', phase))
      recordReceipts(context)
      const judgment = pluginInput(context), callPhase = phase
      const effectiveModel = capLiveModelOutput(model, plan.maxOutputTokens)
      const effectiveMaxTokens = effectiveModel.maxTokens
      const stream = target.streamSimple(effectiveModel, context, { ...options, maxTokens: effectiveMaxTokens, maxRetries: 0,
        fetch: createBudgetedFetch({ budget, kind: 'generation', phase: () => callPhase, signal: controller.signal,
          modelId: credentials.model.id, maxOutputTokens: effectiveMaxTokens, onCall: call => calls.push(call) }) })
      void stream.result().then(message => {
        const call = calls.at(-1)
        recordLiveGenerationUsage(call, message)
        if (judgment) {
          try { report.pluginChecks.push({ phase: callPhase, ...pluginEvidenceMetadata(judgment, message.content.filter(part => part.type === 'text').map(part => part.text).join('\n')) }) }
          catch { report.pluginChecks.push({ phase: callPhase, diagnosticUnavailable: true }) }
        }
      }).catch(() => { for (const call of calls) call.failed = true })
      return stream
    }
    const value = Reflect.get(target, key, target)
    return typeof value === 'function' ? value.bind(target) : value
  } })
}
async function newBot(stateDir, extra = {}) {
  const bot = await createPersonalAgent({ stateDir, model: modelName, thinkingLevel: credentials.thinkingLevel, signal: controller.signal, env,
    personal: { profile: 'personal', skillPaths: [], memoryFile: join(stateDir, 'notes.json'), agentPlugins: { enabled: plugins } }, ...extra }, {
    createRuntime,
    createToolSelector: options => {
      const select = createToolSelector(options)
      return async input => {
        // Analyze through the counted Pi runtime. Never retain prompts, provider text or unknown names.
        const evidence = { phase, catalogSize: input.tools.length, valid: false, tools: [] }
        report.toolSelections.push(evidence)
        const decision = await select(input)
        input.signal.throwIfAborted()
        Object.assign(evidence, liveSelectionEvidence(input.tools, decision))
        return decision
      }
    },
  })
  bots.add(bot)
  if (credentials.thinkingLevel !== undefined) assert.equal(bot.selection.thinkingLevel, credentials.thinkingLevel)
  return bot
}
async function close(bot) { await bot.close(); bots.delete(bot) }
async function delegated(bot, text, id, saved) {
  const identity = saved ? bot.agentTasks.identities().find(identity => identity.id === 'reporter') : null
  assert(!saved || identity, 'Requested saved identity is unavailable')
  const before = new Map(bot.agentTasks.list().tasks.map(task => [task.taskId, task.turn]))
  const answer = await bot.prompt(text)
  const parent = bot.lastTaskResult?.verification
  const tasks = bot.agentTasks.list().tasks.filter(task => !before.has(task.taskId) || before.get(task.taskId) !== task.turn)
  report.taskChecks.push({ phase, admissions: tasks.length, coordinatorInference: !offline,
    parentVerification: parent?.status, parentScore: reportScore(id, answer) })
  const admission = selectLiveChildAdmission(before, tasks, identity)
  const task = await bot.agentTasks.wait(admission.taskId)
  assertLiveChildTurn(admission, task)
  Object.assign(report.taskChecks.at(-1), { turn: task.turn, continued: admission.continued, state: task.state, verification: task.verification.status, learning: task.learning, score: reportScore(id, task.response) })
  assert.equal(task.identity?.id ?? null, saved ? 'reporter' : null)
  assert.equal(task.state, 'finished')
  assert.equal(task.verification.status, 'passed')
  const score = reportScore(id, task.response)
  assert.equal(score.passed, true, 'Host report assertions rejected the child answer')
  assert.equal(report.taskChecks.at(-1).parentScore.passed, true, 'Host report assertions rejected the parent answer')
  assert.equal(parent?.status, 'passed', 'The parent must check the returned child result')
  const review = report.pluginChecks.findLast(item => item.phase === phase)
  const cited = review?.validation === 'valid' && review.checks.some(check => check.status === 'passed' && check.scope === 'completion'
    && check.evidence.some(citation => citation.childResult && citation.quoteMatches))
  assert(cited, 'Admission alone cannot verify a returned result')
  return { task, score }
}
async function runProviderHealth() {
  await mkdir(process.env.PI_CODING_AGENT_DIR, { recursive: true, mode: 0o700 })
  report.health = {}
  const failures = []
  phase = 'provider-health:generation'
  let runtime
  try {
    runtime = await createRuntime()
    const model = runtime.getModel(credentials.provider, credentials.model.id)
    const level = credentials.thinkingLevel
    const stream = runtime.streamSimple(model, { messages: [{ role: 'user', content: 'Reply READY and nothing else for this isolated synthetic health check.', timestamp: Date.now() }] },
      { maxRetries: 0, signal: controller.signal, ...(level && level !== 'off' ? { reasoning: level } : {}) })
    const message = await stream.result()
    const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('').trim()
    report.health.generation = { available: message.stopReason === 'stop' && text === 'READY' }
  } catch (error) { report.health.generation = { available: false, failure: classifyLiveFailure(budget.calls.filter(call => call.phase === phase), { exhausted: budget.exhausted, deadline: controller.signal.aborted, errorCode: error?.code }) } }
  finally { await runtime?.dispose?.() }
  if (!report.health.generation.available) {
    failures.push(phase)
    report.health.generation.failure ??= classifyLiveFailure(budget.calls.filter(call => call.phase === phase))
  }
  const judge = credentials.modelJudgment ? 'judgment' : 'jev'
  phase = `provider-health:${judge}`
  const input = { signal: controller.signal, state: { status: 'ready' }, questions: { health: { type: 'choice',
    criteria: { ready: 'The synthetic status is ready.', waiting: 'The synthetic status is waiting.' }, instructions: 'Choose the supplied fixed synthetic status.' } } }
  try {
    if (credentials.modelJudgment) {
      const bot = await newBot(join(base, 'health'))
      const result = await bot.judge(input)
      report.health.judgment = { available: bot.judgmentStatus.provider === 'model' && result.model === modelName && result.answers.health?.choice === 'ready' }
    } else if (offline) { budget.reserve('jev', phase); report.health.jev = { available: true } }
    else {
      const request = createJevClient({ env, fetchImpl: async (url, options) => {
        let call
        const fetch = createBudgetedFetch({ budget, kind: 'jev', phase: () => phase, signal: controller.signal, onCall: value => { call = value } })
        const captured = await liveJevResponse(await fetch(url, options), ['health'])
        Object.assign(call, captured.metadata)
        return captured.response
      } })
      const result = await request(input)
      report.health.jev = { available: result.answers.health?.type === 'choice' && result.answers.health.choice === 'ready' }
    }
  } catch (error) { report.health[judge] = { available: false, failure: classifyLiveFailure(budget.calls.filter(call => call.phase === phase), { exhausted: budget.exhausted, deadline: controller.signal.aborted, errorCode: error?.code }) } }
  if (!report.health[judge].available) {
    failures.push(phase)
    report.health[judge].failure ??= classifyLiveFailure(budget.calls.filter(call => call.phase === phase))
  }
  if (failures.length) { phase = failures[0]; throw Error('Fixed provider health was not established') }
  mark('provider-health', { generation: true, [judge]: true })
}
async function run() {
  if (evaluation.scenario === 'provider-health') return runProviderHealth()
  await mkdir(join(candidates, 'report-helper'), { recursive: true, mode: 0o700 })
  await mkdir(join(candidates, 'learning-reports'), { mode: 0o700 })
  await mkdir(process.env.PI_CODING_AGENT_DIR, { mode: 0o700 })
  await writeFile(join(process.env.PI_CODING_AGENT_DIR, 'settings.json'), JSON.stringify({ retry: { enabled: false }, compaction: { enabled: false } }), { mode: 0o600 })
  await writeFile(join(candidates, 'report-helper', 'SKILL.md'), skill, { mode: 0o600 })
  await writeFile(join(candidates, 'learning-reports', 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 })
  const stateDir = join(base, 'resident'), activity = []
  const config = { onAgentUpdate: tasks => activity.push(...tasks.map(task => ({ state: task.state, identity: task.identity }))) }
  const catalog = await openAgentCatalog(join(stateDir, 'personal-agent', 'packages'))
  if (evaluation.mode === 'targeted') {
    await catalog.installSkill(join(candidates, 'report-helper'))
    await catalog.installMcp(manifest)
  }
  const botConfig = evaluation.mode === 'targeted' ? { ...config, personal: { profile: 'personal', skillPaths: [], memoryFile: join(stateDir, 'notes.json'), agentPlugins: { enabled: plugins, autoLearn: false } } } : config
  let bot = await newBot(stateDir, botConfig)
  if (evaluation.mode === 'targeted') {
    bot.agentTasks.saveIdentity({ id: 'reporter', name: 'Reporter', avatar: 'book', role: 'Use the report-helper Skill to analyze reports and return RESULT=<number>.' })
  } else {
    phase = 'install-skill'
    await bot.prompt('请安装已准备好的 report-helper Skill。')
    assert.equal((await catalog.package('report-helper')).snapshot.kind, 'skill'); mark(phase)
    phase = 'install-mcp'
    await bot.prompt('请安装已准备好的 learning-reports MCP 连接器。')
    assert.equal((await catalog.package('learning-reports')).snapshot.kind, 'mcp'); mark(phase)
    phase = 'save-identity'
    await bot.prompt('创建固化子代理，id 为 reporter，名称 Reporter，头像 book。职责：使用 report-helper Skill 分析指定报告，以 RESULT=<number> 报告结果。')
    assert.equal(bot.agentTasks.identities().find(identity => identity.id === 'reporter')?.avatar, 'book'); mark(phase)
    report.setup.naturalLanguageVerified = !offline
  }
  phase = 'saved-training'
  const training = await delegated(bot, '让固化子代理 reporter 使用 learning-reports 分析 training 报告，并以 RESULT=<number> 返回结果。', 'training', true)
  if (evaluation.mode === 'targeted') { mark(phase, { score: training.score }); await close(bot); return }
  assert.equal(training.task.learning, 'skipped')
  assert(activity.some(task => task.state === 'running' && task.identity?.id === 'reporter' && task.identity.avatar === 'book'))
  const childHome = join(stateDir, 'personal-agent', 'children', 'homes', 'saved', 'reporter')
  childStore = createSAG2({ stateDir: childHome })
  const store = createExperienceStore({ scope: childStore.scope(childHome, 'experience'), stateDir: childHome })
  assert.deepEqual((await store.load()).entries, [], 'Ordinary report output cannot create automatic experience')
  const ids = await store.append([{ title: 'Desk report conversion', body: reportProcedure,
    sources: [{ tool: 'fixture', digest: createHash('sha256').update(reportProcedure).digest('hex') }] }])
  childStore.close()
  report.restartExperience = { source: 'host_fixture', entries: ids.length }
  mark(phase, { score: training.score, activeAvatarMetadata: true })
  await close(bot)
  phase = 'saved-restart'
  bot = await newBot(stateDir, config)
  const beforeRestartRetrieval = retrievals
  const restarted = await delegated(bot, '让固化子代理 reporter 使用 learning-reports 分析 restart 报告，并以 RESULT=<number> 返回结果。', 'restart', true)
  assert(retrievals > beforeRestartRetrieval, 'A restarted saved child must retrieve the full experience fixture')
  mark(phase, { score: restarted.score, experienceReads: retrievals - beforeRestartRetrieval })
  report.taskChecks.at(-1).experienceReads = retrievals - beforeRestartRetrieval
  phase = 'temporary-child'
  const temporary = await delegated(bot, '请用临时子代理分析 learning-reports 的 temporary 报告，以 RESULT=<number> 返回结果。不要使用或创建固化身份。', 'temporary', false)
  mark(phase, { score: temporary.score })
  await close(bot)
}
try {
  await Promise.race([run(), new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(Error('Live acceptance deadline exceeded')), { once: true }))])
  report.passed = true
} catch (error) {
  report.passed = false
  report.failure = { phase, reason: budget.exhausted ? 'request_limit' : controller.signal.aborted ? 'deadline' : 'acceptance_not_proven',
    ...(report.health?.[phase.split(':')[1]]?.failure ?? classifyLiveFailure(budget.calls.filter(call => call.phase === phase), { exhausted: budget.exhausted, deadline: controller.signal.aborted, errorCode: error?.code })) }
  if (offline) report.failure.fixtureError = String(error.message)
  process.exitCode = 1
} finally {
  clearTimeout(deadline)
  controller.abort()
  const closed = await Promise.allSettled([...bots].map(bot => bot.close()))
  if (childStore) closed.push(...await Promise.allSettled([Promise.resolve().then(() => childStore.close())]))
  report.cleanupPassed = closed.every(result => result.status === 'fulfilled')
  if (!report.cleanupPassed) { report.passed = false; process.exitCode = 1 }
  report.completedAt = new Date().toISOString()
  report.externalRequests = offline ? 0 : budget.calls.length
  report.truncatedGenerationCalls = budget.calls.filter(call => call.kind === 'generation' && call.stopReason === 'length').length
  report.realModel = !offline && budget.calls.some(call => call.kind === 'generation')
  report.realJev = !offline && budget.calls.some(call => call.kind === 'jev')
  report.functionalPassed = report.passed === true
  report.deliveryCorePassed = evaluation.mode === 'core' && report.functionalPassed && credentials.hostValidationRequired !== true
  report.targetedPassed = evaluation.mode === 'targeted' && report.functionalPassed && credentials.hostValidationRequired !== true
  report.hostValidationRequired = credentials.hostValidationRequired === true
  report.status = !report.functionalPassed ? 'failed' : report.hostValidationRequired ? 'pending_host_validation' : 'passed'
  if (report.hostValidationRequired) report.passed = false
  await writeFile(offline ? join(base, 'report.json') : '/evidence/report.json', JSON.stringify(report, null, 2), { mode: 0o600 })
}
