import { stat, readFile, writeFile } from 'node:fs/promises'
import { normalizePicks } from '../../src/alma/tool-analysis.mjs'

const MAX_LIVE_OUTPUT_TOKENS = 16384
const MAX_LIVE_DEADLINE_MS = 1800000

export const agentLivePlan = Object.freeze({ maxRequests: 80, maxOutputTokens: 2048, deadlineMs: 900000,
  syntheticData: true, providerCallsRequireLiveFlag: true, productionWrites: false, physicalCapture: false,
  scenarios: ['natural-language Skill installation', 'natural-language MCP installation', 'saved identity creation',
    'saved child report and completion', 'saved identity restart, seeded experience retrieval and active avatar metadata', 'temporary child isolation',
  ],
})

export const liveStopPolicy = Object.freeze({ automaticRetries: 0, automaticWorkflowReplay: false,
  healthChecksPerProviderOperation: 1, explicitTargetedRetriesPerProviderOperation: 1,
  persistentTransientFailure: 'external_blocked only after recorded health and explicit targeted retry evidence',
  neverAutomaticallyRetry: [451], neverExternalBlocked: ['configuration', 'permission', 'authorization', 'resource', 'evidence', 'quality'] })

export function selectLiveEvaluation({ mode, scenario, taskEvaluation = false } = {}) {
  const selected = mode ?? (taskEvaluation ? 'targeted' : 'core')
  if (!['core', 'targeted'].includes(selected) || (taskEvaluation && (selected !== 'targeted' || (scenario && scenario !== 'saved-report')))
    || (selected !== 'targeted' && scenario !== undefined)) throw Error('Invalid live evaluation selection')
  const target = selected === 'targeted' ? scenario ?? 'saved-report' : undefined
  if (target !== undefined && !['saved-report', 'provider-health'].includes(target)) throw Error('Invalid live targeted scenario')
  return { mode: selected, ...(target ? { scenario: target } : {}),
    coverage: selected === 'core' ? 'delivery_core' : target === 'saved-report' ? 'targeted_saved_report' : 'provider_health' }
}

/** Parse all scope and resource options before credentials or containers are accessed. */
export function parseLiveOptions(args) {
  const flags = ['--live', '--plan', '--host-relay', '--task-evaluation']
  const prefixes = ['--output=', '--max-requests=', '--max-output-tokens=', '--deadline-ms=', '--mode=', '--scenario=']
  if (args.some(arg => !flags.includes(arg) && !prefixes.some(prefix => arg.startsWith(prefix)))
    || [...flags, ...prefixes].some(key => args.filter(arg => flags.includes(key) ? arg === key : arg.startsWith(key)).length > 1)
    || args.includes('--live') === args.includes('--plan')) throw Error('Invalid live command options')
  const value = prefix => args.find(arg => arg.startsWith(prefix))?.slice(prefix.length)
  if (prefixes.some(prefix => value(prefix) === '') || (args.includes('--plan') && (value('--output=') || args.includes('--host-relay')))) throw Error('Invalid live command options')
  const selection = selectLiveEvaluation({ mode: value('--mode='), scenario: value('--scenario='), taskEvaluation: args.includes('--task-evaluation') })
  const resources = {}
  for (const [prefix, name] of [['--max-requests=', 'maxRequests'], ['--max-output-tokens=', 'maxOutputTokens'], ['--deadline-ms=', 'deadlineMs']]) {
    const raw = value(prefix)
    if (raw !== undefined) { if (!/^[1-9]\d*$/.test(raw)) throw Error('Invalid live resource option'); resources[name] = Number(raw) }
  }
  return { live: args.includes('--live'), selection, plan: createLivePlan({ ...resources, ...selection }),
    output: value('--output='), hostRelay: args.includes('--host-relay') }
}

// Never retain provider reasoning, unknown names, tool descriptions or arguments.
// An explicit empty result is distinct from a failed analysis or wholly unknown picks.
export function liveSelectionEvidence(tools, decision) {
  const catalog = new Map(tools.map(tool => [tool.name, tool]))
  const picks = Array.isArray(decision?.tools) ? normalizePicks(decision.tools, catalog) : []
  return { catalogSize: catalog.size, tools: picks, valid: Array.isArray(decision?.tools) && (!decision.tools.length || picks.length > 0) }
}

/** Count tool analysis, generation and explicit health probes before dispatch. */
export function createLiveRequestBudget(maxRequests = agentLivePlan.maxRequests) {
  if (!Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > 256) throw Error('Invalid live request limit')
  const calls = []
  let exhausted = false
  return { calls, get exhausted() { return exhausted }, reserve(kind, phase) {
    if (!['generation', 'jev'].includes(kind) || typeof phase !== 'string') throw Error('Invalid live request metadata')
    if (calls.length >= maxRequests) { exhausted = true; throw Error('Live request budget exhausted') }
    const call = { kind, phase, startedAt: new Date().toISOString() }
    calls.push(call)
    return call
  } }
}

export function createLivePlan({ maxRequests = agentLivePlan.maxRequests, deadlineMs = agentLivePlan.deadlineMs, maxOutputTokens = agentLivePlan.maxOutputTokens, mode = 'core', scenario } = {}) {
  createLiveRequestBudget(maxRequests)
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > MAX_LIVE_DEADLINE_MS) throw Error('Invalid live execution limit')
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > MAX_LIVE_OUTPUT_TOKENS) throw Error('Invalid live output limit')
  const selection = selectLiveEvaluation({ mode, scenario })
  if (selection.scenario === 'provider-health') maxRequests = Math.min(2, maxRequests)
  const scenarios = mode === 'core' ? agentLivePlan.scenarios
    : selection.scenario === 'saved-report' ? ['saved report execution and completion with host-prepared setup']
      : ['fixed tool-free model health', 'fixed typed-choice judgment health']
  return { ...agentLivePlan, ...selection, maxRequests, deadlineMs, maxOutputTokens, scenarios }
}

/** A single unknown or rejected request does not establish persistent external failure. */
export function classifyLiveFailure(calls, { exhausted = false, deadline = false, errorCode } = {}) {
  // A parent can still answer after its child verifier stopped. Keep the failed
  // operation, but never treat an earlier call as eligible for a fresh attempt.
  const last = calls.at(-1)
  const call = calls.findLast(entry => entry.httpStatus >= 400 || entry.transportFailure
    || ['length', 'aborted', 'error'].includes(entry.stopReason)) ?? last
  const category = exhausted || deadline || ['length', 'aborted'].includes(call?.stopReason) ? 'resource'
    : ['EACCES', 'EPERM'].includes(errorCode) ? 'permission'
      : ['ENOENT', 'ENOTDIR', 'EINVAL', 'ERR_MODULE_NOT_FOUND'].includes(errorCode) ? 'configuration'
        : [401, 403].includes(call?.httpStatus) ? 'authorization'
    : [429, 502, 503, 504].includes(call?.httpStatus) || call?.transportFailure ? 'external_transient'
      : call?.httpStatus >= 400 ? 'provider_rejected' : call?.stopReason === 'error' ? 'provider_response' : 'quality'
  return { category, ...(call ? { provider: call.kind, operation: call.phase } : {}), retryEligible: call === last && category === 'external_transient', externalBlocked: false }
}

// Completion has already validated the literal citations. Match their tool
// results to the exact version that the host read back, regardless of wording.
export function verifiedSetup(verification, receipts, { id, revision }) {
  if (verification?.status !== 'passed' || !id || !revision) return false
  const cited = verification.checks.filter(check => check.status === 'passed' && check.scope === 'completion')
    .flatMap(check => check.evidence)
  const matches = entry => entry?.id === id && entry.revision === revision
  const prefix = 'Tool output:\n'
  return cited.some(citation => {
    const receipt = receipts.find(item => item.id === citation.id)
    if (receipt?.status !== 'succeeded' || receipt.truncated || receipt.admissionOnly
      || !receipt.text.startsWith(prefix) || !receipt.text.includes(citation.quote)) return false
    const readback = entries => {
      const entry = entries.find(matches)
      if (!entry || entries.some(other => other !== entry && JSON.stringify(other).includes(citation.quote))) return false
      // A literal match for a header or a shared key proves nothing about the
      // entry. Check the span of the ID or a distinct revision prefix.
      const item = JSON.stringify(entry)
      const offset = receipt.text.indexOf(item)
      const start = receipt.text.indexOf(citation.quote)
      const covers = (field, value) => {
        const prefix = '"' + field + '":"'
        const position = item.indexOf(prefix + value)
        const from = offset + position + prefix.length
        return position >= 0 && start <= from && start + citation.quote.length >= from + value.length
      }
      return offset >= 0 && (covers('id', id) || covers('revision', revision.slice(0, 12)))
    }
    try {
      const output = JSON.parse(receipt.text.slice(prefix.length))
      switch (receipt.tool) {
        case 'agent_package_install':
        case 'agent_skill_read':
        case 'agent_mcp_tools': return readback([output.value])
        case 'agent_packages_list': return readback(output.value.entries)
        case 'agent_identity_save':
        case 'agent_identity_read': return readback([output])
        case 'agent_identity_list': return readback(output)
        default: return false
      }
    } catch { return false }
  })
}

/** Only a successful, complete entry can establish actual memory retrieval. */
export function fullExperienceReceipt(receipt) {
  return receipt.tool === 'experience_read' && receipt.status === 'succeeded' && !receipt.truncated
}

export function capLiveModelOutput(model, limit = agentLivePlan.maxOutputTokens) {
  const configured = model.maxTokens ?? limit
  if (!Number.isSafeInteger(configured) || configured < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIVE_OUTPUT_TOKENS) throw Error('Invalid live output limit')
  // Anthropic adds reasoning tokens up to model.maxTokens, even when request maxTokens is lower.
  return { ...model, maxTokens: Math.min(configured, limit) }
}

/** Raw models.json entries are partial definitions, not complete SDK stream models. */
export async function normalizeLiveModel({ modelsPath, provider, selected, source, settings, limit = agentLivePlan.maxOutputTokens }) {
  // The pinned SDK exports ModelRuntime publicly; its memory-only stores are adjacent modules.
  // Load them only for --live, so --plan never initializes models or credentials.
  const entry = import.meta.resolve('@earendil-works/pi-coding-agent')
  const [{ ModelRuntime, SettingsManager }, { AuthStorage }, { InMemoryCodingAgentModelsStore }, { isCommandConfigValue, resolveConfigValueOrThrow }, { selectDurableModel }] = await Promise.all([
    import('@earendil-works/pi-coding-agent'), import(new URL('./core/auth-storage.js', entry).href),
    import(new URL('./core/models-store.js', entry).href), import(new URL('./core/resolve-config-value.js', entry).href),
    import('../../src/durable-model.mjs'),
  ])
  // The isolated worker has no host environment. Resolve with Pi once and
  // escape values for registerProvider's second pass through Pi's parser.
  function literal(value) {
    if (typeof value !== 'string' || isCommandConfigValue(value)) throw Error('Unsupported live provider setting')
    const resolved = resolveConfigValueOrThrow(value, 'live provider setting')
    return resolved.replaceAll('$', '$$$$').replace(/^!/, '$$!')
  }
  const headers = values => values && Object.fromEntries(Object.entries(values).map(([k, v]) => [k, literal(v)]))
  const providerConfig = { apiKey: literal(source.apiKey), headers: headers(source.headers) }
  for (const key of ['name', 'baseUrl', 'api', 'authHeader']) if (source[key] !== undefined) providerConfig[key] = source[key]
  const modelHeaders = headers(selected.headers)
  const runtime = await ModelRuntime.create({ modelsPath, credentials: AuthStorage.inMemory(),
    modelsStore: new InMemoryCodingAgentModelsStore(), refreshOnCreate: false, allowModelNetwork: false })
  try {
    const model = runtime.getModel(provider, selected.id)
    if (!model || model.provider !== provider || model.id !== selected.id || model.api !== (selected.api ?? source.api)
      || model.baseUrl !== (selected.baseUrl ?? source.baseUrl)) throw Error('Configured live model is unavailable or changed')
    const { thinkingLevel } = await selectDurableModel({ modelRuntime: runtime, model, settingsManager: SettingsManager.inMemory(settings) })
    return { model: capLiveModelOutput({ ...model, headers: modelHeaders }, limit), providerConfig, thinkingLevel,
      pricingKnown: ['input', 'output', 'cacheRead', 'cacheWrite'].every(key => Number.isFinite(selected.cost?.[key]) && selected.cost[key] >= 0) }
  } finally { await runtime.dispose() }
}

// Pi merges provider sampling settings before this callback. Preserve any Durable request hook.
export function checkedLivePayload(previous) {
  return async (payload, selected) => {
    const body = await previous?.(payload, selected) ?? payload
    if (['openai-responses', 'openai-completions', 'anthropic-messages'].includes(selected.api)
      && body.model !== selected.id) throw Error('Live generation changed its selected model')
    return body
  }
}

function liveResponseSchema(payload) {
  const schema = payload.response_format?.type === 'json_schema' ? payload.response_format.json_schema
    : payload.text?.format?.type === 'json_schema' ? payload.text.format : undefined
  if (schema?.strict === true && schema.name === 'completion') return schema.name
}

function validateGenerationOutput(body, limit) {
  try {
    const payload = JSON.parse(body)
    const fields = ['max_tokens', 'max_output_tokens', 'max_completion_tokens'].filter(key => Object.hasOwn(payload, key))
    const outputLimitField = fields[0], outputLimit = payload[outputLimitField]
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIVE_OUTPUT_TOKENS || fields.length !== 1
      || !Number.isSafeInteger(outputLimit) || outputLimit < 1 || outputLimit > limit
      || (payload.n !== undefined && payload.n !== 1)) throw Error()
    const effort = payload.reasoning_effort ?? payload.reasoning?.effort
    const metadata = { outputLimitField, outputLimit }
    const schema = liveResponseSchema(payload)
    if (schema) metadata.jsonSchema = schema
    if (['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(effort)) metadata.reasoningEffort = effort
    return { payload, metadata }
  } catch { throw Error('Invalid live generation output limit') }
}

export function createBudgetedFetch({ budget, kind, phase, signal, modelId = undefined, maxOutputTokens, fetchImpl = fetch, onCall = () => {} }) {
  return async (input, options = {}) => {
    const requestSignal = options.signal ?? (input instanceof Request ? input.signal : undefined)
    const activeSignal = signal && requestSignal ? AbortSignal.any([signal, requestSignal]) : signal ?? requestSignal
    activeSignal?.throwIfAborted()
    const current = phase()
    let requested
    if (kind === 'generation' && maxOutputTokens !== undefined) {
      const { payload: body, metadata } = validateGenerationOutput(options.body, maxOutputTokens)
      requested = metadata
      if (modelId !== undefined && body.model !== modelId) throw Error('Live generation changed its selected model')
      if (current.startsWith('provider-health:') && [body.tools, body.functions].some(value =>
        value !== undefined && (!Array.isArray(value) || value.length))) throw Error('Health probes cannot use tools')
    }
    const call = budget.reserve(kind, current), started = performance.now()
    if (requested) Object.assign(call, requested)
    onCall(call)
    try {
      const response = await fetchImpl(input, { ...options, signal: activeSignal, redirect: 'error' })
      call.httpStatus = response.status
      if (kind === 'generation') call.headersMs = Math.round(performance.now() - started)
      return response
    } catch (error) {
      call.failed = true
      const code = error?.cause?.code ?? error?.code
      if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code) && !activeSignal?.aborted) call.transportFailure = code
      throw error
    }
    finally { if (call.failed || kind !== 'generation') call.elapsedMs = Math.round(performance.now() - started) }
  }
}

/** Retain usage metadata without retaining generated content. */
export function recordLiveGenerationUsage(call, message) {
  if (!call) return
  if (Array.isArray(message.content)) call.hasText = message.content.some(part => part?.type === 'text' && typeof part.text === 'string' && part.text.trim())
  if (['pending', 'stop', 'length', 'toolUse', 'error', 'aborted', 'deferred'].includes(message.stopReason)) call.stopReason = message.stopReason
  for (const key of ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite']) {
    const count = message.usage?.[key]
    if (Number.isSafeInteger(count) && count >= 0) call[key + 'Tokens'] = count
  }
  // Pi excludes cache hits and writes from input. Missing components leave the total unknown.
  const prompt = call.inputTokens + call.cacheReadTokens + call.cacheWriteTokens
  if (Number.isSafeInteger(prompt)) call.promptTokens = prompt
  if (call.outputLimit !== undefined && call.outputTokens !== undefined) {
    call.outputExceedsLimit = call.outputTokens > call.outputLimit
    // Pi also reports zero when the provider omits the reasoning count.
    if (call.reasoningTokens > 0 && call.reasoningTokens <= call.outputTokens) {
      call.nonReasoningTokens = call.outputTokens - call.reasoningTokens
    }
  }
}

/** One new handle or one exact continuation is a fresh host admission. */
export function selectLiveChildAdmission(before, tasks, identity = null) {
  const changed = tasks.filter(task => !before.has(task.taskId) || before.get(task.taskId) !== task.turn)
  if (changed.length !== 1) throw Error('Exactly one fresh child admission is required')
  const task = changed[0], continued = before.has(task.taskId)
  const admission = { taskId: task.taskId, turn: continued ? before.get(task.taskId) + 1 : 1,
    identity: identity ? { id: identity.id, revision: identity.revision } : null, continued }
  assertLiveChildTurn(admission, task)
  return admission
}

export function assertLiveChildTurn(admission, task) {
  if (task?.taskId !== admission.taskId || task?.turn !== admission.turn
    || (admission.identity ? task.identity?.id !== admission.identity.id || task.identity?.revision !== admission.identity.revision : task.identity !== null)) {
    throw Error('Child task turn or identity changed')
  }
}

export function finalizeAgentAcceptance(result, { exitCode, sourceUnchanged, sourceFailure = false, forcedCleanup = false }) {
  const passed = exitCode === 0 && result.functionalPassed === true && result.cleanupPassed === true
    && result.hostValidationRequired === true && sourceUnchanged === true && !sourceFailure && !forcedCleanup
  return { ...result, passed, status: passed ? 'passed' : 'failed', sourceUnchanged: sourceUnchanged === true,
    deliveryCorePassed: passed && result.evaluation?.mode === 'core',
    targetedPassed: passed && result.evaluation?.mode === 'targeted',
    ...(sourceFailure ? { hostFailure: 'source_fingerprint_unavailable' } : {}),
    fingerprintScope: 'Personal Agent source, referenced Shell JavaScript/JSON, acceptance artifacts, and package lockfiles; dependency bytes are outside this sample.' }
}

export async function finalizeAgentAcceptanceFile(file, { exitCode, fingerprints, fingerprint, forcedCleanup }) {
  if ((await stat(file)).size > 262144) throw Error('Oversized verification report')
  const result = JSON.parse(await readFile(file, 'utf8'))
  let sourceUnchanged = false, sourceFailure = false
  try { sourceUnchanged = JSON.stringify(await fingerprint()) === JSON.stringify(fingerprints) } catch { sourceFailure = true }
  const final = finalizeAgentAcceptance(result, { exitCode, sourceUnchanged, sourceFailure, forcedCleanup })
  await writeFile(file, JSON.stringify(final, null, 2), { mode: 0o600 })
  return final
}
