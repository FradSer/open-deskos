import { parsePluginInput, renderPluginInput } from '../../src/agent-plugins/prompt.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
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
import { capLiveModelOutput, liveSelectionEvidence, verifiedSetup, fullExperienceReceipt, createLivePlan, selectLiveEvaluation, classifyLiveFailure, liveStopPolicy, recordLiveGenerationUsage, selectLiveChildAdmission, assertLiveChildTurn, createLiveRequestBudget, createBudgetedFetch } from '../helpers/agent-live-contract.mjs'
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
const deadlineAt = performance.now() + plan.deadlineMs
const controller = new AbortController(), deadline = setTimeout(() => controller.abort(), plan.deadlineMs)
const bots = new Set()
const usageReports = []
let ownerReceipts = []
let phase = 'initializing', phaseStarted = performance.now(), seededId
const reportByPhase = new Map()
report.phaseDurationsMs = {}
// A synchronous callback can finish after the deadline before the timer runs.
function deadlineReached() {
  return controller.signal.aborted || performance.now() >= deadlineAt
}
function checkDeadline() {
  if (deadlineReached()) controller.abort()
  controller.signal.throwIfAborted()
}
function phaseFailure(error) {
  return classifyLiveFailure(budget.calls.filter(call => call.phase === phase),
    { exhausted: budget.exhausted, deadline: deadlineReached(), errorCode: error?.code })
}
function finishPhase(name = phase) {
  const now = performance.now()
  report.phaseDurationsMs[name] = (report.phaseDurationsMs[name] ?? 0) + Math.round(now - phaseStarted)
  phaseStarted = now
}
function enterPhase(next) {
  checkDeadline()
  finishPhase()
  phase = next
  ownerReceipts = []
}
const restartReads = new Set()
const base = offline ? credentials.fixtureDirectory : '/tmp/agent-runtime-live', candidates = join(base, 'candidates')
process.env.PI_CODING_AGENT_DIR = join(base, 'agent-settings')
const plugins = ['experience', 'completion', 'learning', 'catalog', 'mcp', 'subagents']
const env = { ODK_AGENT_PLUGIN_TIMEOUT_MS: String(pluginTimeoutMs), ODK_AGENT_PACKAGE_CANDIDATES: candidates,
  ODK_TOOL_ANALYSIS_TIMEOUT_MS: String(analysisTimeoutMs),
  ...(credentials.jsonSchema === true && { ODK_PI_JSON_SCHEMA_MODEL: `${credentials.provider}/${credentials.model.id}` }),
  ...(healthProbe && !credentials.modelJudgment ? { TYPESAFE_API_KEY: credentials.jevKey } : { ODK_JEV_PROVIDER: 'disabled' }) }
let childStore, healthRuntime
const manifest = { schemaVersion: 1, kind: 'mcp', id: 'learning-reports', name: 'Synthetic report connector', transport: {
  type: 'stdio', command: process.execPath, args: [fileURLToPath(new URL('../fixtures/agent-learning-server.mjs', import.meta.url))],
} }
const skill = reportSkill
const modelName = `${credentials.provider}/${credentials.model.id}`
function mark(name, details = {}) {
  checkDeadline()
  report.scenarios.push({ name, passed: true, ...details })
}
function pluginInput(context) {
  const user = context.messages.findLast(message => message.role === 'user')
  const text = typeof user?.content === 'string' ? user.content : user?.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? ''
  const prefix = 'Personal Agent request:\n'
  if (!text.startsWith(prefix)) return
  // The parser also accepts legacy JSON. Only the host's framed input is a verification request.
  const frame = text.slice(prefix.length)
  try {
    const input = parsePluginInput(frame)
    if (renderPluginInput(input) === frame) return input
  } catch { /* Ordinary requests have no plugin frame. */ }
}
function recordReceipts(receipts) {
  // Only the coordinator can delegate. Keep its receipts in memory until the host grades this phase.
  if (!reportByPhase.has(phase) || receipts.some(receipt => receipt.kind === 'child_result')) {
    ownerReceipts = receipts
    return
  }
  if (phase !== 'saved-restart') return
  const prefix = 'Tool output:\n'
  for (const receipt of receipts.filter(fullExperienceReceipt)) {
    if (!receipt.text.startsWith(prefix)) continue
    try {
      const entry = JSON.parse(receipt.text.slice(prefix.length)).referenceData
      if (entry?.id === seededId && entry.body === reportProcedure) restartReads.add(receipt.id)
    } catch { /* Malformed evidence cannot prove retrieval. */ }
  }
}
async function createRuntime() {
  const runtime = offline ? fixture.createOfflineAcceptanceRuntime(() => phase) : await ModelRuntime.create({ authPath: join(base, 'agent-settings', 'auth.json'), modelsPath: null, refreshOnCreate: false })
  runtime.registerProvider(credentials.provider, { ...credentials.providerConfig, models: [credentials.model] })
  return new Proxy(offline ? runtime : withOpenDeskOSClient(runtime), { get(target, key) {
    if (key === 'streamSimple') return (model, context, options) => {
      checkDeadline()
      const calls = []
      const toolCheck = toolExecutionMetadata(context)
      if (toolCheck && report.toolChecks.length < 128) report.toolChecks.push({ phase, ...toolCheck })
      if (offline) calls.push(budget.reserve('generation', phase))
      const judgment = pluginInput(context), callPhase = phase
      if (judgment) recordReceipts(judgment.receipts)
      const effectiveModel = capLiveModelOutput(model, plan.maxOutputTokens)
      const effectiveMaxTokens = effectiveModel.maxTokens
      const started = performance.now()
      const stream = target.streamSimple(effectiveModel, context, { ...options, maxTokens: effectiveMaxTokens, maxRetries: 0,
        fetch: createBudgetedFetch({ budget, kind: 'generation', phase: () => { checkDeadline(); return callPhase }, signal: controller.signal,
          modelId: credentials.model.id, maxOutputTokens: effectiveMaxTokens, onCall: call => calls.push(call) }) })
      usageReports.push(stream.result().then(message => {
        const call = calls.at(-1)
        if (call) call.elapsedMs = Math.round(performance.now() - started)
        recordLiveGenerationUsage(call, message)
        if (judgment) {
          const check = { phase: callPhase, request: call && budget.calls.indexOf(call) + 1 }
          // A review notice can repeat a template. Keep only the marker status seen by this verifier.
          const id = reportByPhase.get(callPhase)
          if (id && typeof judgment.answer === 'string') check.answerMarkerStatus = reportScore(id, judgment.answer).markerStatus
          if (call) call.formatCorrection = Boolean(judgment.formatCorrection)
          try { report.pluginChecks.push({ ...check, ...pluginEvidenceMetadata(judgment, message.content.filter(part => part.type === 'text').map(part => part.text).join('\n')) }) }
          catch { report.pluginChecks.push({ ...check, diagnosticUnavailable: true }) }
        }
      }).catch(() => { for (const call of calls) call.failed = true }))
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
async function delegated(bot, text, id, identity = null) {
  if (identity) {
    const current = bot.agentTasks.identities().find(item => item.id === identity.id)
    assert.equal(current?.revision, identity.revision, 'Saved identity changed before delegation')
  }
  const before = new Map(bot.agentTasks.list().tasks.map(task => [task.taskId, task.turn]))
  reportByPhase.set(phase, id)
  const answer = await bot.prompt(text + '有依据时，请在最终答复中用 RESULT=<number> 标注结果，且只标注一次。')
  const parent = bot.lastTaskResult?.verification
  const tasks = bot.agentTasks.list().tasks.filter(task => !before.has(task.taskId) || before.get(task.taskId) !== task.turn)
  report.taskChecks.push({ phase, admissions: tasks.length, coordinatorInference: !offline,
    parentVerification: parent?.status, parentScore: reportScore(id, answer) })
  const admission = selectLiveChildAdmission(before, tasks, identity)
  const task = await bot.agentTasks.wait(admission.taskId)
  assertLiveChildTurn(admission, task)
  Object.assign(report.taskChecks.at(-1), { turn: task.turn, continued: admission.continued, state: task.state, verification: task.verification.status, learning: task.learning, score: reportScore(id, task.response) })
  assert.equal(task.state, 'finished')
  assert.equal(task.verification.status, 'passed')
  const score = reportScore(id, task.response)
  assert.equal(score.passed, true, 'Host report assertions rejected the child answer')
  assert.equal(report.taskChecks.at(-1).parentScore.passed, true, 'Host report assertions rejected the parent answer')
  assert.equal(parent?.status, 'passed', 'The parent must check the returned child result')
  const review = report.pluginChecks.findLast(item => item.phase === phase)
  const results = ownerReceipts.filter(receipt => receipt.kind === 'child_result' && receipt.status === 'succeeded' && !receipt.truncated
    && receipt.child.taskId === task.taskId && receipt.child.turn === task.turn
    && isDeepStrictEqual(receipt.child.identity, task.identity) && receipt.text === task.response)
  const cited = review?.validation === 'valid' && parent.checks.some(check => check.status === 'passed' && check.scope === 'completion'
    && check.evidence.some(citation => results.some(receipt => receipt.id === citation.id && receipt.text.includes(citation.quote))))
  assert(cited, 'The parent must cite the result of the admitted child turn')
  return { task, score }
}
async function runProviderHealth() {
  await mkdir(process.env.PI_CODING_AGENT_DIR, { recursive: true, mode: 0o700 })
  report.health = {}
  const failures = []
  enterPhase('provider-health:generation')
  try {
    healthRuntime = await createRuntime()
    const model = healthRuntime.getModel(credentials.provider, credentials.model.id)
    const level = credentials.thinkingLevel
    const stream = healthRuntime.streamSimple(model, { messages: [{ role: 'user', content: 'Reply READY and nothing else for this isolated synthetic health check.', timestamp: Date.now() }] },
      { maxRetries: 0, signal: controller.signal, ...(level && level !== 'off' ? { reasoning: level } : {}) })
    const message = await stream.result()
    checkDeadline()
    const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('').trim()
    report.health.generation = { available: message.stopReason === 'stop' && text === 'READY' }
  } catch (error) { report.health.generation = { available: false, failure: phaseFailure(error) } }
  finally { await healthRuntime?.dispose?.(); healthRuntime = undefined }
  if (!report.health.generation.available) {
    failures.push(phase)
    report.health.generation.failure ??= phaseFailure()
  }
  const judge = credentials.modelJudgment ? 'judgment' : 'jev'
  enterPhase(`provider-health:${judge}`)
  const input = { signal: controller.signal, state: { status: 'ready' }, questions: { health: { type: 'choice',
    criteria: { ready: 'The synthetic status is ready.', waiting: 'The synthetic status is waiting.' }, instructions: 'Choose the supplied fixed synthetic status.' } } }
  try {
    if (credentials.modelJudgment) {
      const bot = await newBot(join(base, 'health'))
      const result = await bot.judge(input)
      checkDeadline()
      report.health.judgment = { available: bot.judgmentStatus.provider === 'model' && result.model === modelName && result.answers.health?.choice === 'ready' }
    } else if (offline) { budget.reserve('jev', phase); report.health.jev = { available: true } }
    else {
      const request = createJevClient({ env, fetchImpl: (url, options) => {
        let call
        const fetch = createBudgetedFetch({ budget, kind: 'jev', phase: () => { checkDeadline(); return phase }, signal: controller.signal, onCall: value => { call = value } })
        // The classifier can return on cancellation before its transport settles.
        const pending = fetch(url, options).then(response => liveJevResponse(response, ['health'])).then(captured => {
          Object.assign(call, captured.metadata)
          return captured.response
        })
        usageReports.push(pending)
        return pending
      } })
      const result = await request(input)
      checkDeadline()
      report.health.jev = { available: result.answers.health?.type === 'choice' && result.answers.health.choice === 'ready' }
    }
  } catch (error) { report.health[judge] = { available: false, failure: phaseFailure(error) } }
  if (!report.health[judge].available) {
    failures.push(phase)
    report.health[judge].failure ??= phaseFailure()
  }
  if (failures.length) { enterPhase(failures[0]); throw Error('Fixed provider health was not established') }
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
  let reporter
  if (evaluation.mode === 'targeted') {
    reporter = bot.agentTasks.saveIdentity({ id: 'reporter', name: 'Reporter', avatar: 'book', role: 'Use the report-helper Skill to analyze reports and return RESULT=<number>.' })
  } else {
    const verifySetup = target => {
      assert(verifiedSetup(bot.lastTaskResult?.verification, ownerReceipts, target), 'Setup requires verified evidence of the current revision')
      mark(phase, { verification: 'passed' })
    }
    const verifyPackage = async (id, kind) => {
      const { snapshot, revision } = await catalog.package(id)
      assert.equal(snapshot.kind, kind)
      verifySetup({ id, revision })
    }
    enterPhase('install-skill')
    await bot.prompt('请安装已准备好的 report-helper Skill。')
    await verifyPackage('report-helper', 'skill')
    enterPhase('install-mcp')
    await bot.prompt('请安装已准备好的 learning-reports MCP 连接器。')
    await verifyPackage('learning-reports', 'mcp')
    enterPhase('save-identity')
    await bot.prompt('创建固化子代理，id 为 reporter，名称 Reporter，头像 book。职责：使用 report-helper Skill 分析指定报告，以 RESULT=<number> 报告结果。')
    reporter = bot.agentTasks.identities().find(identity => identity.id === 'reporter')
    assert.equal(reporter?.name, 'Reporter')
    assert.equal(reporter?.avatar, 'book')
    verifySetup(reporter)
    report.setup.naturalLanguageVerified = !offline
  }
  enterPhase('saved-training')
  const training = await delegated(bot, '让固化子代理 reporter 使用 learning-reports 分析 training 报告。', 'training', reporter)
  if (evaluation.mode === 'targeted') { mark(phase, { score: training.score }); await close(bot); return }
  assert.equal(training.task.learning, 'skipped')
  assert(activity.some(task => task.state === 'running' && task.identity?.id === 'reporter' && task.identity.avatar === 'book'))
  const childHome = join(stateDir, 'personal-agent', 'children', 'homes', 'saved', 'reporter')
  childStore = createSAG2({ stateDir: childHome })
  const store = createExperienceStore({ scope: childStore.scope(childHome, 'experience'), stateDir: childHome })
  assert.deepEqual((await store.load()).entries, [], 'Ordinary report output cannot create automatic experience')
  const ids = await store.append([{ title: 'Desk report conversion', body: reportProcedure,
    sources: [{ tool: 'fixture', digest: createHash('sha256').update(reportProcedure).digest('hex') }] }])
  assert.equal(ids.length, 1)
  seededId = ids[0]
  childStore.close()
  report.restartExperience = { source: 'host_fixture', entries: ids.length }
  mark(phase, { score: training.score, activeAvatarMetadata: true })
  await close(bot)
  enterPhase('saved-restart')
  bot = await newBot(stateDir, config)
  const restarted = await delegated(bot, '让固化子代理 reporter 使用 learning-reports 分析 restart 报告。', 'restart', reporter)
  assert(restartReads.size, 'A restarted saved child must retrieve the full experience fixture')
  mark(phase, { score: restarted.score, experienceReads: restartReads.size })
  report.taskChecks.at(-1).experienceReads = restartReads.size
  enterPhase('temporary-child')
  const saved = bot.agentTasks.identities()
  const temporary = await delegated(bot, '请用临时子代理分析 learning-reports 的 temporary 报告。不要使用或创建固化身份。', 'temporary')
  assert(isDeepStrictEqual(bot.agentTasks.identities(), saved), 'A temporary assignment must leave saved identities unchanged')
  mark(phase, { score: temporary.score })
  await close(bot)
}
const execution = run()
async function cleanup() {
  const closed = await Promise.allSettled([...bots].map(async bot => bot.close()))
  // A cancelled probe still owns its runtime. Its result and usage can arrive after abort.
  await execution.catch(() => {})
  await Promise.allSettled(usageReports)
  if (childStore) closed.push(...await Promise.allSettled([Promise.resolve().then(() => childStore.close())]))
  return !healthRuntime && closed.every(result => result.status === 'fulfilled')
}
try {
  await Promise.race([execution, new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(Error('Live acceptance deadline exceeded')), { once: true }))])
  checkDeadline()
  report.passed = true
} catch (error) {
  report.passed = false
  const expired = deadlineReached()
  const healthFailure = expired || budget.exhausted ? undefined : report.health?.[phase.split(':')[1]]?.failure
  report.failure = { phase, reason: budget.exhausted ? 'request_limit' : expired ? 'deadline' : 'acceptance_not_proven',
    ...(healthFailure ?? phaseFailure(error)) }
  if (offline) report.failure.fixtureError = String(error.message)
  process.exitCode = 1
} finally {
  finishPhase()
  clearTimeout(deadline)
  controller.abort()
  // This grace period permits cleanup only, well inside the host's forced removal deadline.
  let timer
  try {
    report.cleanupPassed = await Promise.race([cleanup(), new Promise(resolve => { timer = setTimeout(resolve, 3000, false) })])
  } finally { clearTimeout(timer) }
  if (!report.cleanupPassed) { report.passed = false; process.exitCode = 1 }
  finishPhase('cleanup')
  report.completedAt = new Date().toISOString()
  report.externalRequests = offline ? 0 : budget.calls.length
  report.outputLimitExceededCalls = budget.calls.filter(call => call.outputExceedsLimit).length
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
  if (!report.cleanupPassed) process.exit(1)
}
