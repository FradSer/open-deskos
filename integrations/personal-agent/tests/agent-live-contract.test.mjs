import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { mkdtemp, realpath, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { agentLivePlan, createLivePlan, parseLiveOptions, classifyLiveFailure, fullExperienceReceipt, capLiveModelOutput, recordLiveGenerationUsage, selectLiveChildAdmission, assertLiveChildTurn, createLiveRequestBudget, createBudgetedFetch, finalizeAgentAcceptance, finalizeAgentAcceptanceFile } from './helpers/agent-live-contract.mjs'
import { reportData, reportScore } from './fixtures/agent-learning-reports.mjs'

test('synthetic report grading is independent of assistant claims and keeps the restart procedure hidden', () => {
  assert.equal(reportScore('training', 'RESULT=6').passed, true)
  assert.equal(reportScore('training', 'All checks passed').passed, false)
  assert.equal(reportScore('training', 'RESULT=6 RESULT=7').passed, false)
  assert.equal(reportScore('training', 'RESULT=6.5').passed, false)
  assert.equal(reportData('restart').procedure, undefined)
  assert.equal(reportScore('restart', 'RESULT=9').passed, true)
  for (const answer of ['RESULT=9e-3', 'RESULT=9/2', 'RESULT=9n', 'RESULT=9 RESULT=']) assert.equal(reportScore('restart', answer).passed, false, answer)
  assert.equal(reportScore('restart', 'RESULT=9e0').passed, true)
  assert.equal(reportScore('training', 'Private unrelated answer').markerStatus, 'missing')
  assert.equal(reportScore('training', 'RESULT=6 RESULT=6').markerStatus, 'multiple')
  assert.equal(reportScore('training', 'RESULT=6**').markerStatus, 'invalid')
  assert.equal(reportScore('training', 'RESULT=7').markerStatus, 'valid')
})

test('shared live request budget refuses dispatch after its exact limit', () => {
  const budget = createLiveRequestBudget(2)
  budget.reserve('generation', 'training')
  budget.reserve('jev', 'training')
  assert.equal(budget.exhausted, false)
  assert.throws(() => budget.reserve('generation', 'correction'), /budget exhausted/)
  assert.equal(budget.exhausted, true)
  assert.equal(budget.calls.length, 2)
  assert.equal(createLivePlan().maxRequests, 80)
  assert.equal(createLivePlan({ maxRequests: 160 }).maxRequests, 160)
  const maximum = createLiveRequestBudget(256)
  for (let index = 0; index < 256; index++) maximum.reserve(index % 2 ? 'jev' : 'generation', 'explicit-budget')
  assert.throws(() => maximum.reserve('generation', 'correction'), /budget exhausted/)
  assert.equal(maximum.calls.length, 256)
  for (const limit of [0, -1, 257, 1.5, NaN, Infinity, '160']) assert.throws(() => createLivePlan({ maxRequests: limit }), /limit/)
  assert.equal(createLivePlan({ maxRequests: 256 }).deadlineMs, 900000)
  assert.equal(agentLivePlan.maxOutputTokens, 2048)
})

test('explicit output resources retain independent request and execution bounds', async () => {
  assert.equal(createLivePlan().deadlineMs, 900000)
  for (const deadlineMs of [900001, 1800000]) {
    const explicit = createLivePlan({ deadlineMs })
    assert.equal(explicit.deadlineMs, deadlineMs)
    assert.equal(explicit.maxRequests, 80); assert.equal(explicit.maxOutputTokens, 2048)
  }
  for (const deadlineMs of [0, -1, 1800001, 1.5, NaN, Infinity, '1800000', null]) {
    assert.throws(() => createLivePlan({ deadlineMs }), /execution limit/)
  }
  assert.equal(createLivePlan().maxOutputTokens, 2048)
  const plan = createLivePlan({ maxOutputTokens: 16384 })
  assert.equal(plan.maxOutputTokens, 16384)
  assert.equal(plan.maxRequests, 80); assert.equal(plan.deadlineMs, 900000)
  assert.equal(capLiveModelOutput({ maxTokens: 8192 }, plan.maxOutputTokens).maxTokens, 8192)
  for (const maxOutputTokens of [0, -1, 16385, 1.5, NaN, Infinity, '16384']) {
    assert.throws(() => createLivePlan({ maxOutputTokens }), /output limit/)
  }
  let dispatched = 0
  const budget = createLiveRequestBudget(2)
  const request = createBudgetedFetch({ budget, kind: 'generation', phase: () => 'explicit-output', maxOutputTokens: 16384,
    fetchImpl: async () => { dispatched++; return new Response('{}') } })
  await request('https://example.invalid', { body: JSON.stringify({ max_tokens: 16384 }) })
  await assert.rejects(request('https://example.invalid', { body: JSON.stringify({ max_tokens: 16385 }) }), /output limit/)
  assert.equal(dispatched, 1); assert.equal(budget.calls.length, 1)

})

test('actual HTTP dispatch shares the limit, refuses redirects and preserves failed attempts', async () => {
  const budget = createLiveRequestBudget(2)
  let dispatched = 0
  const request = createBudgetedFetch({ budget, kind: 'generation', phase: () => 'fixture', fetchImpl: async (_url, options) => {
    assert.equal(options.redirect, 'error')
    dispatched++
    if (dispatched === 1) throw Error('Controlled transport failure')
    return new Response('{}')
  } })
  await assert.rejects(request('https://example.invalid'), /Controlled/)
  await request('https://example.invalid')
  await assert.rejects(request('https://example.invalid'), /budget exhausted/)
  assert.equal(dispatched, 2)
  assert.equal(budget.calls[0].failed, true)
})

test('generation transport refuses unbounded or overridden output limits before HTTP dispatch', async () => {
  const budget = createLiveRequestBudget(2)
  let dispatched = 0
  const request = createBudgetedFetch({ budget, kind: 'generation', phase: () => 'fixture', maxOutputTokens: 2048,
    fetchImpl: async () => { dispatched++; return new Response('{}') } })
  for (const payload of [{ max_tokens: 4096 }, { max_tokens: 2048, max_output_tokens: 4096 }, {}, { max_tokens: 0 },
    { max_tokens: '2048' }, { max_tokens: 2048, n: 2 }]) {
    await assert.rejects(request('https://example.invalid', { body: JSON.stringify(payload) }), /output limit/)
  }
  assert.equal(dispatched, 0)
  assert.equal(budget.calls.length, 0)
  await request('https://example.invalid', { body: JSON.stringify({ max_tokens: 2048 }) })
  assert.equal(dispatched, 1)
})

test('generation usage records reported reasoning only and excludes message content', () => {
  for (const reasoning of [undefined, null, '4', -1, NaN, Infinity, 0, 4]) {
    const call = { kind: 'generation' }
    recordLiveGenerationUsage(call, { stopReason: 'length', usage: { input: 5, output: 7, reasoning }, content: 'private fixture text' })
    assert.deepEqual(call, { kind: 'generation', stopReason: 'length', inputTokens: 5, outputTokens: 7,
      ...(typeof reasoning === 'number' && Number.isFinite(reasoning) && reasoning >= 0 ? { reasoningTokens: reasoning } : {}) })
  }
})

test('generation usage restores cached prompt tokens without counting output or unreported fields', () => {
  const usage = { input: 208, cacheRead: 1024, cacheWrite: 16, output: 131, reasoning: 9 }
  const call = {}
  recordLiveGenerationUsage(call, { stopReason: 'toolUse', usage })
  assert.deepEqual(call, { stopReason: 'toolUse', inputTokens: 208, cacheReadTokens: 1024, cacheWriteTokens: 16,
    promptTokens: 1248, outputTokens: 131, reasoningTokens: 9 })
  for (const invalid of [undefined, null, -1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER, 'private', { text: 'private' }]) {
    const entry = {}
    recordLiveGenerationUsage(entry, { stopReason: 'private', usage: { ...usage, input: 'private', output: 'private', cacheWrite: invalid } })
    assert.equal(entry.promptTokens, undefined)
    assert.doesNotMatch(JSON.stringify(entry), /private/)
    const incomplete = {}
    recordLiveGenerationUsage(incomplete, { stopReason: 'stop', usage: { ...usage, cacheRead: invalid } })
    assert.equal(incomplete.promptTokens, undefined)
  }
})

test('child acceptance binds one fresh admission to its exact turn and identity revision', () => {
  const identity = { id: 'reporter', revision: 'a'.repeat(64) }
  const before = new Map([['existing', 1]])
  const prior = { taskId: 'existing', turn: 1, identity }
  const next = { ...prior, turn: 2 }
  const admitted = selectLiveChildAdmission(before, [next], identity)
  assert.equal(admitted.taskId, 'existing'); assert.equal(admitted.turn, 2); assert.equal(admitted.continued, true)
  assertLiveChildTurn(admitted, next)
  const temporary = { taskId: 'new', turn: 1, identity: null }
  assert.equal(selectLiveChildAdmission(before, [prior, temporary], null).continued, false)
  assert.equal(selectLiveChildAdmission(before, [{ ...temporary, identity }], identity).turn, 1)
  for (const tasks of [[prior], [{ ...next, turn: 3 }], [{ ...next, turn: 0 }], [{ ...temporary, turn: 2 }],
    [next, { ...temporary, identity }], [{ ...next, identity: { ...identity, id: 'different' } }],
    [{ ...next, identity: { ...identity, revision: 'b'.repeat(64) } }], [{ ...next, identity: null }]]) {
    assert.throws(() => selectLiveChildAdmission(before, tasks, identity), /child|Child/)
  }
  assert.throws(() => selectLiveChildAdmission(before, [{ ...temporary, identity }], null), /Child/)
  for (const changed of [{ ...next, taskId: 'different' }, { ...next, turn: 1 }, { ...next, turn: 3 },
    { ...next, identity: { ...identity, revision: 'b'.repeat(64) } }, { ...next, identity: null }]) {
    assert.throws(() => assertLiveChildTurn(admitted, changed), /Child/)
  }
})

test('host finalization withdraws a provisional pass when fingerprinting fails or source changes', () => {
  const provisional = { passed: true, functionalPassed: true, cleanupPassed: true, hostValidationRequired: true }
  const failed = finalizeAgentAcceptance(provisional, { exitCode: 0, sourceUnchanged: false, sourceFailure: true })
  assert.equal(failed.passed, false)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.hostFailure, 'source_fingerprint_unavailable')
  assert.equal(finalizeAgentAcceptance(provisional, { exitCode: 0, sourceUnchanged: false }).passed, false)
  assert.equal(finalizeAgentAcceptance(provisional, { exitCode: 0, sourceUnchanged: true }).passed, true)
  assert.equal(finalizeAgentAcceptance(provisional, { exitCode: 0, sourceUnchanged: true, forcedCleanup: true }).passed, false)
})

test('a real evidence file is rewritten as failed when the final source scan throws', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'odk-agent-host-finalize-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const file = join(directory, 'report.json')
  await writeFile(file, JSON.stringify({ passed: true, functionalPassed: true, cleanupPassed: true, hostValidationRequired: true }))
  const result = await finalizeAgentAcceptanceFile(file, { exitCode: 0, fingerprints: {}, fingerprint: async () => { throw Error('Unavailable source') } })
  assert.equal(result.passed, false)
  const persisted = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(persisted.passed, false)
  assert.equal(persisted.hostFailure, 'source_fingerprint_unavailable')
})

test('plan inspection needs no credentials, provider, Docker or external request', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/test-agent-runtime-live.mjs', '--plan'], {
    cwd: new URL('../', import.meta.url), env: {}, timeout: 10000,
  })
  assert.deepEqual(JSON.parse(stdout), createLivePlan())
})

test('invalid envelope plugin timeouts stop before child initialization or dispatch', { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'odk-agent-invalid-timeout-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const pluginTimeoutMs of ['invalid', 180001]) {
    const child = spawn(process.execPath, ['tests/acceptance/agent-runtime-live.mjs'], {
      cwd: new URL('../', import.meta.url), stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: root, PI_OFFLINE: '1' },
    })
    const exited = once(child, 'exit')
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await exited } })
    let diagnostics = ''
    child.stderr.on('data', chunk => { diagnostics += chunk })
    child.stdin.end(JSON.stringify({ plan: agentLivePlan, pluginTimeoutMs, offlineFixture: true, fixtureDirectory: root }))
    const [code] = await exited
    assert.equal(code, 1); assert.match(diagnostics, /Invalid proactive generation timeout/)
    await assert.rejects(readFile(join(root, 'report.json')), { code: 'ENOENT' })
  }
})

async function offlineReport(t, plan = agentLivePlan, extra = {}, preload = undefined) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-agent-live-contract-')))
  const args = preload ? ['--import', 'data:text/javascript,' + encodeURIComponent(preload)] : []
  const child = spawn(process.execPath, [...args, 'tests/acceptance/agent-runtime-live.mjs'], { cwd: new URL('../', import.meta.url), stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, TMPDIR: root, TEMP: root, TMP: root,
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR } : {}) } })
  const exited = once(child, 'exit')
  t.after(async () => { try { if (child.exitCode === null && child.signalCode === null) { child.kill(); await exited } } finally { await rm(root, { recursive: true, force: true }) } })
  let diagnostics = ''
  child.stdout.on('data', chunk => { diagnostics += chunk })
  child.stderr.on('data', chunk => { diagnostics += chunk })
  child.stdin.end(JSON.stringify({ offlineFixture: true, fixtureDirectory: root, hostValidationRequired: true, plan, provider: 'offline-fixture', model: { id: 'fixture' }, providerConfig: {}, candidate: 'fixture', fingerprints: {}, ...extra }))
  const [code] = await exited
  const report = JSON.parse(await readFile(join(root, 'report.json'), 'utf8'))
  return { report, code, diagnostics }
}

test('the counted live client masks synthetic input and sets the resident identity', { timeout: 15000 }, async t => {
  // Keep the SDK and its request budget. Replace only container paths, input and transport.
  const preload = `
    import { registerHooks } from 'node:module'
    registerHooks({ load(url, context, next) {
      const result = next(url, context)
      if (!url.endsWith('/tests/acceptance/agent-runtime-live.mjs')) return result
      const source = String(result.source).replace("'/tmp/agent-runtime-live'", "process.env.HOME")
        .replace("'/evidence/report.json'", "join(base, 'report.json')")
        .replace('Reply READY', 'fixture@example.invalid Reply READY')
      return { ...result, source }
    } })
    globalThis.fetch = async (url, options) => {
      if (JSON.parse(options.body).questions?.health) return Response.json({ model: 'jev-latest', answers: {
        health: { type: 'choice', choice: 'ready', confidence: 1, probabilities: { ready: 1, waiting: 0 } } } })
      const headers = new Headers(options.headers)
      const identified = headers.get('x-client-name') === 'Open deskOS' && headers.get('user-agent') === 'Open deskOS'
      const masked = options.body.includes('_EMAIL_') && !options.body.includes('fixture@example.invalid')
      if (!masked || !identified) return new Response(null, { status: 403 })
      const chunk = { choices: [{ index: 0, delta: { content: 'READY' }, finish_reason: 'stop' }] }
      return new Response('data: ' + JSON.stringify(chunk) + '\\n\\ndata: [DONE]\\n\\n', { headers: { 'Content-Type': 'text/event-stream' } })
    }
  `
  const plan = createLivePlan({ mode: 'targeted', scenario: 'provider-health', maxRequests: 2 })
  const credentials = {
    offlineFixture: false, jevKey: 'offline-only', model: { id: 'fixture', name: 'Fixture', reasoning: false,
      input: ['text'], contextWindow: 32768, maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    providerConfig: { api: 'openai-completions', apiKey: 'offline-only', baseUrl: 'https://example.invalid/v1' },
  }
  const { report, code } = await offlineReport(t, plan, credentials, preload)
  assert.deepEqual(report.calls.map(call => [call.kind, call.httpStatus]), [['generation', 200], ['jev', 200]])
  assert.equal(code, 0)
  assert.doesNotMatch(JSON.stringify(report), /fixture@example|_EMAIL_|offline-only/)
  const wrong = await offlineReport(t, plan, credentials, preload
    .replace("content: 'READY'", "content: 'NOT READY'")
    .replace("choice: 'ready'", "choice: 'waiting'").replace('ready: 1, waiting: 0', 'ready: 0, waiting: 1'))
  assert.equal(wrong.code, 1)
  assert.equal(wrong.report.health.generation.available, false)
  assert.equal(wrong.report.health.jev.available, false)
  assert.equal(wrong.report.calls.length, 2)
  for (const samplingParams of [{ model: 'other/route' }, { tools: [{ type: 'function', function: { name: 'unexpected' } }] }]) {
    const altered = await offlineReport(t, plan, {
      ...credentials, thinkingLevel: 'low', model: { ...credentials.model, reasoning: true, samplingParamsByThinkingLevel: { low: samplingParams } },
    }, preload)
    assert.equal(altered.code, 1)
    assert.equal(altered.report.health.generation.available, false)
    assert.deepEqual(altered.report.calls.map(call => call.kind), ['jev'])
    assert.doesNotMatch(JSON.stringify(altered.report), /other\/route|unexpected/)
  }
})

for (const resources of ['default', 'explicit']) test(`the delivery core runner proves its own contract with zero external calls (${resources})`, { timeout: 60000 }, async t => {
  const plan = resources === 'explicit' ? createLivePlan({ maxOutputTokens: 16384, deadlineMs: 1800000 }) : agentLivePlan
  const { report, code, diagnostics } = await offlineReport(t, plan, resources === 'explicit' ? { pluginTimeoutMs: 180000, analysisTimeoutMs: 60000 } : {})
  assert.equal(report.limits.deadlineMs, resources === 'explicit' ? 1800000 : 900000)
  assert.equal(report.limits.maxRequests, 80)
  assert.equal(report.limits.maxOutputTokens, resources === 'explicit' ? 16384 : 2048)
  assert.equal(report.limits.pluginTimeoutMs, resources === 'explicit' ? 180000 : 90000)
  assert.equal(report.limits.analysisTimeoutMs, resources === 'explicit' ? 60000 : 25000)
  assert.equal(code, 0, JSON.stringify({ report, diagnostics }))
  assert.equal(report.passed, false, 'a container cannot approve its own source validation')
  assert.equal(report.functionalPassed, true)
  const restart = report.taskChecks.find(check => check.phase === 'saved-restart')
  for (const task of report.taskChecks) {
    assert.equal(task.parentVerification, 'passed')
    assert.equal(task.parentScore?.passed, true)
    assert.equal(task.parentScore.actual, task.score.actual)
  }
  assert.equal(restart.turn, 2); assert.equal(restart.continued, true)
  assert.equal(report.status, 'pending_host_validation')
  const final = finalizeAgentAcceptance(report, { exitCode: code, sourceUnchanged: true })
  assert.equal(final.passed, true); assert.equal(final.deliveryCorePassed, true)
  assert.equal(final.targetedPassed, false)
  assert.equal(report.deliveryCorePassed, false)
  assert.equal(report.truncatedGenerationCalls, report.calls.filter(call => call.kind === 'generation' && call.stopReason === 'length').length)
  assert.equal(report.model.pricingKnown, false)
  assert.equal(report.model.actualCharge, 'not_established')
  assert.equal(report.realModel, false)
  assert.equal(report.realJev, false)
  assert.equal(report.externalRequests, 0)
  assert.equal(report.coverage, 'delivery_core')
  assert.deepEqual(report.toolSelections.map(entry => entry.phase), report.scenarios.map(entry => entry.name))
  assert(report.calls.every(call => call.kind === 'generation'))
  assert(report.calls.every(call => call.promptTokens === 0 && call.cacheReadTokens === 0 && call.cacheWriteTokens === 0))
  assert(report.toolChecks.some(check => check.phase === 'saved-training' && check.tools.includes('agent_mcp_call')
    && check.nestedResults > 0 && check.nestedErrors === 0))
  assert(!report.toolChecks.some(check => check.phase === 'saved-training' && check.tools.some(name => name.startsWith('experience_'))))
  assert.equal(report.toolChecks.filter(check => check.phase === 'saved-restart' && check.tools.includes('experience_read')).length, 1)
  assert(report.toolSelections.every(entry => entry.valid && entry.catalogSize > entry.tools.length))
  assert.deepEqual(report.toolSelections.find(entry => entry.phase === 'saved-restart').tools, ['agent_list', 'agent_input'])
  assert.doesNotMatch(JSON.stringify(report), /private-selection|unknown_fixture|task_query|Host-admitted workflow/)
  assert.equal(restart.experienceReads, 1)
  assert.equal(report.taskChecks.find(check => check.phase === 'saved-training').learning, 'skipped')
  assert.deepEqual(report.restartExperience, { source: 'host_fixture', entries: 1 })
})

test('budget exhaustion stops the real runner before dependent stages without replay', { timeout: 15000 }, async t => {
  const { report, code } = await offlineReport(t, { ...agentLivePlan, maxRequests: 2 })
  assert.equal(code, 1)
  assert.equal(report.passed, false)
  assert.equal(report.failure.reason, 'request_limit')
  assert.equal(report.calls.length, 2)
  assert(report.calls.every(call => call.phase === 'install-skill' && call.kind === 'generation'))
  assert.deepEqual(report.toolSelections.map(entry => entry.tools), [['agent_package_candidate', 'agent_package_install']])
  assert.equal(report.scenarios.length, 0)
  assert.equal(report.cleanupPassed, true)
  assert.equal(report.externalRequests, 0)
})

test('targeted saved-report labels seeded setup and checks one actual child only', { timeout: 60000 }, async t => {
  const { report, code, diagnostics } = await offlineReport(t, agentLivePlan, { taskEvaluation: true })
  assert.equal(code, 0, JSON.stringify({ report, diagnostics }))
  assert.deepEqual(report.setup, { method: 'host_fixture', naturalLanguageVerified: false })
  assert.equal(report.scenarios.some(scenario => ['install-skill', 'install-mcp', 'save-identity'].includes(scenario.name)), false)
  assert.equal(report.coverage, 'targeted_saved_report')
  assert.deepEqual(report.toolSelections.map(entry => entry.tools), [['agent_start']])
  assert(report.calls.every(call => call.kind === 'generation'))
  const final = finalizeAgentAcceptance(report, { exitCode: code, sourceUnchanged: true })
  assert.equal(final.targetedPassed, true); assert.equal(final.deliveryCorePassed, false)
  assert.deepEqual(report.scenarios.map(scenario => scenario.name), ['saved-training'])
  assert.equal(report.taskChecks.length, 1)
  assert.equal(Object.hasOwn(report.taskChecks[0], 'fixtureAdmission'), false)
  assert.equal(report.taskChecks[0].coordinatorInference, false)
  assert(report.calls.every(call => !['install-skill', 'install-mcp', 'save-identity'].includes(call.phase)))
})

test('provider-health is a fixed two-request targeted diagnostic without agent actions', { timeout: 15000 }, async t => {
  const { report, code, diagnostics } = await offlineReport(t, { ...agentLivePlan, mode: 'targeted', scenario: 'provider-health' })
  assert.equal(code, 0, JSON.stringify({ report, diagnostics }))
  assert.equal(report.coverage, 'provider_health')
  assert.equal(report.limits.maxRequests, 2)
  assert.equal(report.calls.length, 2)
  assert.deepEqual(report.calls.map(call => call.kind), ['generation', 'jev'])
  assert.deepEqual(report.taskChecks, [])
  assert.deepEqual(report.toolSelections, [])
  assert.deepEqual(report.toolChecks, [])
  assert.equal(report.setup.method, 'none')
  assert.equal(report.health.generation.available, true)
  assert.equal(report.health.jev.available, true)
  assert.equal(report.externalRequests, 0)
})

test('disabled Jev probes the same Pi model for generation and judgment without tools', { timeout: 15000 }, async t => {
  const plan = createLivePlan({ mode: 'targeted', scenario: 'provider-health', maxRequests: 2 })
  const { report, code, diagnostics } = await offlineReport(t, plan, { modelJudgment: true })
  assert.equal(code, 0, JSON.stringify({ report, diagnostics }))
  assert.deepEqual(report.calls.map(call => [call.kind, call.phase]), [
    ['generation', 'provider-health:generation'], ['generation', 'provider-health:judgment'],
  ])
  assert.deepEqual(report.health, { generation: { available: true }, judgment: { available: true } })
  assert.equal(report.realJev, false)
  assert.deepEqual(report.toolSelections, [])
  assert.deepEqual(report.toolChecks, [])
  assert.deepEqual(report.taskChecks, [])
})

test('evaluation plans keep core and targeted coverage separate', () => {
  assert.equal(createLivePlan().mode, 'core')
  assert.equal(createLivePlan().scenarios.length, 6)
  assert.equal(createLivePlan({ mode: 'targeted', scenario: 'saved-report' }).scenarios.length, 1)
  assert.equal(createLivePlan({ mode: 'targeted', scenario: 'provider-health' }).scenarios.length, 2)
  for (const maxRequests of [1, 2, 80]) {
    assert.equal(createLivePlan({ mode: 'targeted', scenario: 'provider-health', maxRequests }).maxRequests, Math.min(2, maxRequests))
  }
  for (const selection of [{ mode: 'unknown' }, { mode: 'core', scenario: 'saved-report' }, { mode: 'learning' }, { mode: 'targeted', scenario: 'unknown' }]) assert.throws(() => createLivePlan(selection))
})


test('scope conflicts and invalid resources stop before credentials or container dispatch', async () => {
  assert.equal(parseLiveOptions(['--live', '--task-evaluation']).selection.scenario, 'saved-report')
  const invalid = [[], ['--live', '--plan'], ['--live', '--mode=learning'], ['--plan', '--mode=learning'],
    ['--live', '--continue-from=accepted'], ['--live', '--scenario=saved-report'],
    ['--live', '--task-evaluation', '--scenario=provider-health'],
    ['--live', '--mode=unknown'], ['--live', '--mode=core', '--mode=targeted'],
    ['--live', '--max-requests=257'], ['--live', '--deadline-ms=1800001'], ['--live', '--max-output-tokens=0']]
  for (const args of invalid) assert.throws(() => parseLiveOptions(args))
  for (const args of invalid.slice(2, 7)) await assert.rejects(promisify(execFile)(process.execPath,
    ['scripts/test-agent-runtime-live.mjs', ...args], { cwd: new URL('../', import.meta.url), env: {}, timeout: 10000 }),
    error => error.code === 1 && /Usage:/.test(error.stderr) && !/credential|models.json|Docker/.test(error.stderr))
})

test('failure classification preserves each causal provider operation without authorizing replay', async () => {
  const calls = [{ kind: 'generation', phase: 'provider-health:generation', httpStatus: 503 },
    { kind: 'jev', phase: 'provider-health:jev', httpStatus: 200 }]
  const failure = classifyLiveFailure(calls.filter(call => call.phase === 'provider-health:generation'))
  assert.deepEqual(failure, { category: 'external_transient', provider: 'generation', operation: 'provider-health:generation', retryEligible: true, externalBlocked: false })
  for (const [httpStatus, category] of [[451, 'provider_rejected'], [401, 'authorization'], [403, 'authorization'], [422, 'provider_rejected']]) {
    assert.deepEqual(classifyLiveFailure([{ httpStatus }]), { category, retryEligible: false, externalBlocked: false, provider: undefined, operation: undefined })
  }
  for (const [options, category] of [[{ exhausted: true }, 'resource'], [{ deadline: true }, 'resource'], [{ errorCode: 'EACCES' }, 'permission'], [{ errorCode: 'ENOENT' }, 'configuration']]) {
    assert.equal(classifyLiveFailure([], options).category, category)
    assert.equal(classifyLiveFailure([], options).externalBlocked, false)
  }
  for (const code of ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'UNKNOWN']) {
    const budget = createLiveRequestBudget(1)
    const request = createBudgetedFetch({ budget, kind: 'jev', phase: () => 'probe', fetchImpl: async () => { throw Object.assign(Error('private text'), { cause: { code } }) } })
    await assert.rejects(request('https://invalid.example'))
    assert.equal(classifyLiveFailure(budget.calls).retryEligible, code !== 'UNKNOWN')
    assert.equal(JSON.stringify(budget.calls).includes('private text'), false)
  }
})


test('only a successful complete read counts as experience retrieval', () => {
  const receipt = { tool: 'experience_read', status: 'succeeded', truncated: false }
  assert.equal(fullExperienceReceipt(receipt), true)
  for (const update of [{ truncated: true }, { status: 'failed' }, { tool: 'experience_list' }]) {
    assert.equal(fullExperienceReceipt({ ...receipt, ...update }), false)
  }
})


test('layer acceptance flags require the same host source, process, and cleanup gates', () => {
  for (const [flag, mode] of [['deliveryCorePassed', 'core'], ['targetedPassed', 'targeted']]) {
    const provisional = { functionalPassed: true, cleanupPassed: true, hostValidationRequired: true, evaluation: { mode }, [flag]: true }
    for (const options of [{ exitCode: 1, sourceUnchanged: true }, { exitCode: 0, sourceUnchanged: false },
      { exitCode: 0, sourceUnchanged: true, sourceFailure: true }, { exitCode: 0, sourceUnchanged: true, forcedCleanup: true }]) {
      const failed = finalizeAgentAcceptance(provisional, options)
      assert.equal(failed[flag], false); assert.equal(failed.functionalPassed, true)
    }
    assert.equal(finalizeAgentAcceptance({ ...provisional, cleanupPassed: false }, { exitCode: 0, sourceUnchanged: true })[flag], false)
    assert.equal(finalizeAgentAcceptance(provisional, { exitCode: 0, sourceUnchanged: true })[flag], true)
  }
})
