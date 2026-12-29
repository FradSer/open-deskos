import { randomUUID } from 'node:crypto'
import { isPtcDenylisted } from './alma/active-tools.mjs'
import { subagentProjection } from './alma/steer-fold.mjs'
import { budgetStep, DEFAULT_SUBAGENT_MAX_STEPS, validSubagentMaxSteps } from './alma/subagent-budget.mjs'
import { applyTurnContext, dateReminder, placePackageContexts, retainedOwnerPrompt, withoutPreviousAdmission } from './alma/turn-context.mjs'
import { minimatch } from 'minimatch'
import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import { collapseSystemMessages, normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import { CompactionEntry, CompactionTask, defineDoc, defineExtension, GenerationTask, hook, LiveDoc, ToolTask, wrapTool } from '@earendil-works/pi-durable'
import { createReadTool } from '@earendil-works/pi-durable/tools'
import { createReadOnlyTools, createFindTool, generateSummary } from '@earendil-works/pi-coding-agent'
import { openDurableRuntime, durableCapability, createPiExecutionTarget } from './durable-runtime.mjs'
import { projectModelMethods, selectDurableModel } from './durable-model.mjs'
import { importLegacyContext } from './durable-legacy-context.mjs'
import { bindConnectorAdmission } from './connector-admission.mjs'
import { noteCommand, stripLegacyMemoryContext } from './memory.mjs'
import { memoryReportStep, readAnalysisContext, readResidentHistory } from './history-evidence.mjs'

/** @typedef {{status: 'succeeded'|'failed', output: string, diagnostics: {severity: 'info'|'warn'|'error', code?: string, message: string}[], truncated: boolean}} ComputationOutcome */
/** @typedef {{requestId: string, taskId: string, callId: string, source: string, truncated: boolean, kind: 'computation', learningEligible: false}} ComputationStart */
/** @typedef {{read: (signal?: AbortSignal) => Promise<{content: string, privateData: boolean}>, currentOnly: boolean, finalInstructions?: string, rejectionNotice?: string, onPrivateData?: () => void, validate?: () => unknown}} OwnerMemoryProjection */

const Thread = defineDoc({
  kind: 'odk.bot-thread', version: 1, scope: 'conversation', history: 'latest', fork: 'current',
  initial: () => ({ key: '' }), checkpointWhen: () => true,
})

// Bind the logical thread before updating a model, prompt, or capability.
// Role edits do not transfer the thread to a different author or audience.
function bindThread(key) {
  return conversation => conversation.commit(async tx => {
    const record = await tx.doc(Thread, conversation.id)
    if (record.key && record.key !== key) throw Error('Conversation belongs to a different bot or thread')
    if (!record.key) record.key = key
  }, BACKGROUND_CONTEXT)
}

/** Remove only recognized snapshots from historical user input. */
function priorInput(message) {
  const clean = text => withoutPreviousAdmission(stripLegacyMemoryContext(text))
  if (message.role !== 'user') return message
  if (typeof message.content === 'string') {
    const content = clean(message.content)
    return content === message.content ? message : { ...message, content }
  }
  let changed = false
  const content = message.content.map(part => {
    if (part.type !== 'text') return part
    const text = clean(part.text)
    if (text === part.text) return part
    changed = true
    return { ...part, text }
  })
  return changed ? { ...message, content } : message
}

/** @param {import('@earendil-works/pi-ai').Message} message */
function ownerMessageText(message) {
  if (message.role !== 'user') return undefined
  if (typeof message.content === 'string') return message.content
  if (message.content.length === 1 && message.content[0].type === 'text') return message.content[0].text
}

// Keep the journal and public package prefix intact. Only an entire original
// command is private. A command quoted inside another request is ordinary text.
function priorNote(message) {
  const input = ownerMessageText(message)
  if (!input) return
  const text = input.startsWith('Application destination for this owner turn: ') ? input.slice(input.indexOf('\n') + 1) : input
  const prefix = retainedOwnerPrompt(text, '')
  if (!noteCommand(text.startsWith(prefix) ? text.slice(prefix.length) : text)) return
  return { ...message, content: retainedOwnerPrompt(text, '[Private note command omitted.]') }
}

/** Keep executable source and results as bounded, untrusted computation evidence. */
function computationOutcome(result) {
  let output = '', truncated = false
  for (const part of result.output ?? []) {
    if (part.type !== 'text') { truncated = true; continue }
    const text = `${output ? '\n' : ''}${part.text}`
    const remaining = Math.max(0, 16000 - output.length)
    output += text.slice(0, remaining)
    if (text.length > remaining) truncated = true
  }
  const diagnostics = (result.diagnostics ?? []).slice(0, 16).map(item => ({
    severity: item.severity, ...(item.code ? { code: item.code.slice(0, 128) } : {}), message: item.message.slice(0, 1000),
  }))
  truncated ||= (result.diagnostics?.length ?? 0) > diagnostics.length || (result.diagnostics ?? []).some(item =>
    item.message.length > 1000 || (item.code?.length ?? 0) > 128 || /truncat|limit/i.test(item.code ?? ''))
  // Code Mode formats its own truncation before ToolTask hooks run. A spill
  // path and the SDK's warning both mean that the retained text is incomplete.
  truncated ||= Boolean(result.details?.fullOutputPath) || output.includes('Warning: truncated output')
  return { status: result.isError ? 'failed' : 'succeeded', output, diagnostics, truncated }
}

// Pi reports a failed beforeRequest hook and can continue with the original
// messages. Require the exact projection at dispatch, even for a public turn.
/** @param {import('@earendil-works/pi-ai').Models} source */
function residentModels(source, admissions, current) {
  const stream = (model, context, options) => {
    const approval = admissions.get(context.messages.at(-1))
    if (approval?.summary) {
      admissions.delete(context.messages.at(-1))
      return source.streamSimple(model, context, options)
    }
    if (!approval || !current(approval.requestId)) throw Error('Missing current model admission')
    const signal = options?.signal ? AbortSignal.any([options.signal, approval.signal]) : approval.signal
    const events = source.streamSimple(model, context, {
      ...options, signal, ...(approval.toolChoice ? { toolChoice: approval.toolChoice } : {}),
    })
    return approval.privateRounds ? privateResponseStream(events, approval) : events
  }
  return projectModelMethods(source, key => key === 'streamSimple' ? stream : undefined)
}

function hasToolCall(message) {
  return message.role === 'assistant' && message.content.some(part => part.type === 'toolCall')
}

// Code Mode keeps nested call names and arguments even on partial failure.
const privateTools = new Set(['memory_read', 'memory_update', 'memory_forget', 'history_search', 'experience_read',
  'experience_list', 'personal_agent_proposals', 'personal_agent_proposal_respond', 'personal_agent_ride_preview'])
const connectorTools = new Set(['agent_mcp_call', 'agent_mcp_tools'])
function privateToolResult(message) {
  if (message.role !== 'toolResult') return false
  // Older Code Mode records kept call names without the connector's scope.
  const sensitive = name => privateTools.has(name) || (connectorTools.has(name) && message.details?.privateData !== false)
  return message.details?.privateData === true || sensitive(message.toolName)
    || (Array.isArray(message.details?.calls) && message.details.calls.some(call => sensitive(call?.name)))
}

// An intermediate call can quote an earlier result. Remove the private turn's
// entire tool exchange, leaving complete call/result pairs in all other turns.
function priorTurns(messages, end) {
  const out = []
  let start = 0, sensitive = false
  for (let i = 0; i <= end; i++) {
    if (i < end && messages[i].role !== 'user') {
      sensitive ||= messages[i].odkPrivateExchange === true || privateToolResult(messages[i])
      continue
    }
    for (let j = start; j < i; j++) {
      const item = priorInput(messages[j])
      // Older journals can contain private drafts that never reached validation.
      if (item.role === 'assistant' && item.stopReason !== 'stop' && item.stopReason !== 'toolUse') continue
      if (item.role === 'user') {
        const note = priorNote(item)
        if (note) sensitive = true
        out.push(note ?? item)
      } else if (sensitive && (item.role === 'toolResult' || hasToolCall(item))) continue
      else if (sensitive && item.role === 'assistant') out.push({ ...item, content: item.content.filter(part => part.type === 'text') })
      else out.push(item)
    }
    start = i
    sensitive = false
  }
  return out.concat(messages.slice(end))
}

// Durable normally serializes raw entries for compaction. If a projection
// changed that range, give Pi's summarizer only the same safe transcript.
function privateCompaction(admissions) {
  return hook(CompactionTask, {
    async beforeCompact({ messages, instructions }, api, context) {
      try {
        const safe = priorTurns(messages, messages.length)
        if (safe.length === messages.length && safe.every((item, index) => item === messages[index])) return undefined
        const { model: ref, thinkingLevel } = await api.agent(context)
        const model = ref && api.models.getModel(ref.provider, ref.modelId)
        if (!model) return { kind: 'decline' }
        const summary = await generateSummary(safe, model, undefined, undefined, undefined, context.abortSignal,
          instructions, undefined, thinkingLevel, (selected, request, options) => {
            admissions.set(request.messages.at(-1), { summary: true })
            return api.models.streamSimple(selected, request, options)
          })
        return { kind: 'summary', summary }
      } catch {
        // An unhandled hook error would allow the original, unfiltered request.
        return { kind: 'decline' }
      }
    },
  })
}

/** @typedef {{index: number, part: import('@earendil-works/pi-ai').ThinkingContent}[][]} PrivateRounds */

// Once a result makes this request private, all remaining rounds are private.
// Match that suffix from the end. IDs and timestamps can repeat. Keep Pi's
// original calls and arguments, including every call in a parallel round.
function restorePrivateThinking(messages, start, privateRounds) {
  let round = privateRounds.length
  for (let i = messages.length - 1; i >= start && round > 0; i--) {
    const message = messages[i]
    if (message.stopReason !== 'toolUse' || !hasToolCall(message)) continue
    const blocks = privateRounds[--round]
    if (!blocks.length) continue
    const content = [...message.content]
    for (const { index, part } of blocks) content.splice(index, 0, { ...part })
    messages[i] = { ...message, content }
  }
}

/** @param {ReturnType<import('@earendil-works/pi-ai').Models['streamSimple']>} events
 * @param {{privateRounds: PrivateRounds, finalMemoryStep: boolean, rejectionNotice?: string, validate?: OwnerMemoryProjection['validate']}} approval */
function privateResponseStream(events, { privateRounds, finalMemoryStep, rejectionNotice, validate }) {
  // Even an ordinary tool call can quote a private input. Mark the call itself
  // so recovery and compaction do not depend on a matching result arriving.
  const withoutThinking = message => ({ ...message, ...(hasToolCall(message) && { odkPrivateExchange: true }),
    content: message.content.filter(part => part.type !== 'thinking') })
  const terminal = message => {
    // Pi can journal an interrupted generation. It never passed the final evidence check.
    if (message.stopReason !== 'stop') {
      if (message.stopReason === 'toolUse' && hasToolCall(message)) return withoutThinking(message)
      return { ...message, content: [] }
    }
    // A rejected write has an authoritative result. Persist the same notice the owner sees.
    if (rejectionNotice && !hasToolCall(message)) {
      return { ...message, odkNoteRejected: true, content: [{ type: 'text', text: rejectionNotice }] }
    }
    return withoutThinking(message)
  }
  return new Proxy(events, { get(target, key) {
    if (key === 'result') return async () => {
      const response = await target.result()
      if (finalMemoryStep && (response.stopReason === 'toolUse' || hasToolCall(response))) {
        throw Error('The final memory answer cannot request more tools')
      }
      if (response.stopReason === 'stop') await validate?.()
      // Some providers need their own reasoning on tool continuation. Retain
      // it only in the active request, never in the journal or recovery state.
      if (response.stopReason === 'toolUse' && hasToolCall(response)) {
        privateRounds.push(response.content.flatMap((part, index) => part.type === 'thinking' ? [{ index, part: { ...part } }] : []))
      }
      return terminal(response)
    }
    if (key === Symbol.asyncIterator) return async function* () {
      for await (const event of target) {
        if (event.type.startsWith('thinking_')) continue
        if (event.type === 'done') yield { ...event, message: terminal(event.message) }
        else if (event.type === 'error') yield { ...event, error: terminal(event.error) }
        else yield { ...event, partial: withoutThinking(event.partial) }
      }
    }
    const value = Reflect.get(target, key, target)
    return typeof value === 'function' ? value.bind(target) : value
  } })
}

/** Reuse Pi's find schema and output bounds with the environment's daemon inventory. */
function inspectionTools(cwd, target) {
  return [createReadTool(), ...createReadOnlyTools(cwd).filter(tool => tool.name !== 'read').map(tool => {
    if (tool.name === 'find') tool = { ...tool, execute: /** @param {import('@earendil-works/pi-coding-agent').FindToolInput} args */ (id, args, signal, onUpdate) => {
      const call = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT
      return createFindTool(cwd, { operations: {
        exists: async path => { const result = await target.env.exists(path, call); if (result.ok === false) throw result.error; return result.value },
        glob: async (pattern, path, options) => {
          // Pi env takes entry names, rather than the SDK glob exclusions.
          const result = await target.env.listFiles(path, { exclude: ['node_modules', '.git'], maxEntries: 50000, maxBytes: 4 * 1024 * 1024, timeoutMs: 10000 }, call)
          if (result.ok === false) throw result.error
          if (result.value.truncated) throw Error('Pi environment file inventory is incomplete; narrow the search path')
          const fullPath = pattern.includes('/')
          const effective = fullPath && !pattern.startsWith('/') && !pattern.startsWith('**/') ? `**/${pattern}` : pattern
          return result.value.entries.filter(entry => minimatch(fullPath ? `${path.replaceAll('\\', '/')}/${entry.path}` : entry.path.split('/').at(-1), effective, { dot: true }))
            .map(entry => entry.path).slice(0, options.limit)
        },
      } }).execute(id, args, signal, onUpdate)
    } }
    return durableCapability(tool, { callers: ['model', 'tools'] })
  })]
}

/** The resident port keeps its response events while Durable owns execution and storage.
 * @param {{cwd: string, modelRuntime: import('@earendil-works/pi-ai').Models,
 * model?: import('@earendil-works/pi-ai').Model<import('@earendil-works/pi-ai').Api>,
 * settingsManager?: import('@earendil-works/pi-coding-agent').SettingsManager,
 * resourceLoader?: import('@earendil-works/pi-coding-agent').ResourceLoader,
 * customTools?: import('@earendil-works/pi-coding-agent').ToolDefinition[], tools?: string[],
 * thinkingLevel?: import('@earendil-works/pi-ai').ModelThinkingLevel, instructions?: string, legacyDirectory?: string,
 * thread?: string, requestId?: string, discussion?: boolean,
 * taskContext?: () => string,
 * subagent?: {takeSteers: () => string[], touchActivity?: () => void, maxSteps?: number},
 * durableDirectory?: string, ephemeral?: boolean, available?: readonly import('@earendil-works/pi-ai').Model<import('@earendil-works/pi-ai').Api>[], signal?: AbortSignal,
 * observeInspectionTools?: (tools: import('@earendil-works/pi-durable').ToolRegistration[]) => import('@earendil-works/pi-durable').ToolRegistration[],
 * observeCodeModeExecution?: (start: ComputationStart) => ((outcome: ComputationOutcome) => void)
 * connectorAdmission?: () => import('./connector-admission.mjs').ConnectorAdmission | undefined | Promise<import('./connector-admission.mjs').ConnectorAdmission | undefined>
 * }} options
 * @param {{createTarget?: typeof createPiExecutionTarget}} [dependencies]
 */
export async function createDurableAgentSession(options, { createTarget = createPiExecutionTarget } = {}) {
  const { cwd, customTools = [], modelRuntime, resourceLoader, settingsManager, ephemeral = false, durableDirectory } = options
  let { model, thinkingLevel } = await selectDurableModel({ modelRuntime, settingsManager, model: options.model,
    thinkingLevel: options.thinkingLevel, available: options.available, signal: options.signal })
  options.signal?.throwIfAborted()
  if (options.discussion && (customTools.length || options.tools?.length || resourceLoader || options.legacyDirectory)) {
    throw Error('A room cannot load private skills, history, or capabilities')
  }
  if (options.subagent && (options.discussion || !/^(temporary|delegated)\//.test(options.thread ?? '') || !options.requestId?.startsWith('delegated/'))) {
    throw Error('Only delegated tasks can accept steers')
  }
  const maxSteps = options.subagent ? options.subagent.maxSteps ?? DEFAULT_SUBAGENT_MAX_STEPS : undefined
  if (maxSteps !== undefined && !validSubagentMaxSteps(maxSteps)) throw Error('Invalid subagent step budget')
  const target = !ephemeral && options.tools?.includes('read') ? createTarget({ cwd }) : undefined
  const inspection = target ? inspectionTools(cwd, target) : []
  const observedInspection = options.observeInspectionTools ? options.observeInspectionTools(inspection) : inspection
  const capabilities = customTools.map(tool => durableCapability(tool, {
    callers: isPtcDenylisted(tool.name) ? ['model'] : ['model', 'tools'],
  }))
  const tools = [...observedInspection, ...capabilities]
  const codeMode = !ephemeral && !options.discussion
  const instructions = options.instructions ?? [resourceLoader?.getSystemPrompt(), ...(resourceLoader?.getAppendSystemPrompt() ?? []),
    ...(resourceLoader?.getAgentsFiles().agentsFiles ?? []).map(file => `Project context (${file.path}):\n${file.content}`),
    ...(resourceLoader?.getSkills().skills ?? []).map(skill => `Available Skill: ${skill.name}. ${skill.description}\nRead ${skill.filePath} when this Skill applies.`),
  ].filter(Boolean).join('\n\n')
  let runtime, activeRequestId, activeInput, clock, projectSteers, streaming = false, disposed = false, closing
  let requestStop
  function abortRequest() {
    // Queue the Durable cancellation before the provider can report its terminal event.
    const stopping = runtime.abort()
    requestStop?.abort()
    return stopping
  }
  /** @type {{requestId: string, text: string, projection: OwnerMemoryProjection, privateResponse: boolean, privateRounds: PrivateRounds} | undefined} */
  let ownerMemory
  const admissions = new WeakMap()
  /** @type {ReturnType<typeof bindConnectorAdmission> | undefined} */
  let connector
  const computations = new Map()
  const scriptScopes = new Map()
  function clearComputations() {
    computations.clear()
    scriptScopes.clear()
  }
  const listeners = new Set()
  const emit = event => { for (const listener of listeners) listener(event) }
  const registered = new Set(tools.map(tool => tool.name))
  if (codeMode) registered.add('codemode')
  // Give Pi one authoritative list. It renders both direct schemas and
  // script declarations from this turn's loadout, including on reopen.
  const onlyScripts = codeMode && settingsManager?.getSettings?.().codemode?.mode === 'only'
  const modelTools = [...registered].filter(name => !onlyScripts || isPtcDenylisted(name)).map(name => ({ name }))
  const selectTools = names => new Set(names.filter(name => registered.has(name)))
  let activeTools = options.tools && codeMode ? selectTools(options.tools) : registered
  // A recovered run may execute concurrently with admission of a later request.
  // Match the persisted submission identity before using the active owner's authority.
  function isActive(requestId, context) {
    return Boolean(requestId && activeRequestId === requestId && !disposed && !context.abortSignal?.aborted
      && (!connector || connector.active))
  }
  async function ownedRun(requestId, api, context) {
    if (!runtime || !isActive(requestId, context)) return undefined
    const live = await api.snapshot(LiveDoc, api.conversationId, context)
    for (const id of live?.run?.inputs ?? []) {
      const submission = await runtime.harness.submission(id)
      const record = await submission?.status(context)
      if (record?.type === 'input' && record.status === 'placed' && record.requestId === requestId && isActive(requestId, context)) {
        return { entry: record.entry, turns: live.run.turns }
      }
    }
    return undefined
  }
  // Pi can keep only the latest tool exchange after a mid-run compaction.
  // Recover just this submission, never an earlier message with similar text.
  async function inputPosition(projected, saved, run, api, context) {
    const index = projected.findLastIndex(message => message.role === 'user')
    if (index >= 0 && ownerMessageText(projected[index]) === saved) return index
    const { head } = await api.context(api.conversationId, context)
    if (!CompactionEntry.is(head) || !(head.head > run.entry) || index < 0 ||
        index !== projected.findIndex(message => message.role !== 'system') ||
        ownerMessageText(projected[index]) !== ownerMessageText(head.model[0])) throw Error('Current owner request is missing')
    const submitted = await api.entry(run.entry, context)
    const input = submitted?.model?.[0]
    if (!input || ownerMessageText(input) !== saved) throw Error('Current owner request is missing')
    projected.splice(index + 1, 0, input)
    return index + 1
  }

  // Durable commits the tool checkpoint after beforeTool. Recheck at dispatch,
  // including nested Code Mode calls, if the catalog changed during that write.
  const wraps = capabilities.filter(tool => connectorTools.has(tool.name))
    .map(tool => wrapTool(tool, base => ({ ...base, async execute(args, api, context) {
      const requestId = activeRequestId
      if (connector) await connector.check()
      if (!isActive(requestId, context)) throw Error('Connector admission changed before dispatch')
      return base.execute(args, api, context)
    } })))
  const authority = defineExtension({ name: 'odk.owner-turn-authority', wraps, hooks: [privateCompaction(admissions), hook(GenerationTask, {
    afterTools: async (entryId, _results, api, context) => {
      const requestId = activeRequestId
      if (connector || ownerMemory?.privateResponse || !await ownedRun(requestId, api, context)) return undefined
      const entry = await api.entry(entryId, context)
      if (!isActive(requestId, context)) return undefined
      for (const message of entry?.model ?? []) {
        if (message.role === 'assistant') emit({ type: 'message_end', message })
      }
      return undefined
    },
    beforeRequest: async ({ messages }, api, context) => {
      const requestId = activeRequestId
      const run = await ownedRun(requestId, api, context)
      if (!run) return undefined
      const bound = ownerMemory
      const finalInstructions = bound?.projection.finalInstructions
      const finalMemoryStep = Boolean(finalInstructions)
      // The saved request omits the original list of available tools.
      const currentInput = finalMemoryStep ? undefined : activeInput
      let projected = [...messages]
      const saved = currentInput?.saved ?? bound?.text
      const index = saved === undefined ? -1 : await inputPosition(projected, saved, run, api, context)
      if (currentInput) projected[index] = { ...projected[index], content: currentInput.text }
      if (options.discussion) {
        // The host provides the same room cutoff to all invited speakers.
        // Never add an earlier private draft or duplicate their public answers.
        const input = projected.findLast(item => item.role === 'user')
        if (!input) return undefined
        projected = [...projected.filter(item => item.role === 'system'), input]
      }
      if (bound) {
        const current = await bound.projection.read(context.abortSignal)
        if (ownerMemory !== bound || !isActive(requestId, context)) return undefined
        if (current.privateData) bound.projection.onPrivateData?.()
        const message = projected[index]
        if (message.role !== 'user') throw Error('Current owner memory request has no user input')
        bound.privateResponse ||= current.privateData || Boolean(current.content) || bound.projection.currentOnly || projected.slice(index + 1).some(privateToolResult)
        if (current.content) {
          projected[index] = { ...message }
          applyTurnContext(projected[index], { memory: current.content })
        }
        if (bound.privateResponse && !finalMemoryStep) restorePrivateThinking(projected, index + 1, bound.privateRounds)
        if (bound.projection.currentOnly) projected = [...projected.slice(0, index).filter(item => item.role === 'system'), ...projected.slice(index)]
      }
      if (codeMode && !bound?.projection.currentOnly) {
        const end = projected.findLastIndex(item => item.role === 'user')
        if (end < 0) throw Error('Current owner request is missing')
        projected = placePackageContexts(priorTurns(projected, end))
      }
      // Add current task guidance to the provider view only. Old receipts
      // in the journal cannot trigger a handoff on the next owner request.
      const taskContext = currentInput && options.taskContext?.()
      if (clock || taskContext) {
        const index = projected.findLastIndex(item => item.role === 'user')
        if (index < 0) throw Error('Current owner request is missing')
        const message = projected[index] = { ...projected[index] }
        if (taskContext) applyTurnContext(message, { dynamic: taskContext })
        if (clock) applyTurnContext(message, { dynamic: clock })
      }
      // Pi stores system sections as patches. A bot can change its name or
      // instructions while old messages keep their original public author.
      if (options.discussion || codeMode) {
        projected = collapseSystemMessages(normalizeContext({ messages: projected })).messages
      }
      if (projectSteers) projected = projectSteers(projected)
      const rejectionNotice = bound?.projection.rejectionNotice
      if (rejectionNotice) projected = projected.filter(item => item.role === 'system')
      const step = finalInstructions ? memoryReportStep(projected, finalInstructions)
        : maxSteps === undefined ? null : budgetStep(run.turns, maxSteps, projected)
      if (step) projected = step.messages
      if (connector) await connector.check()
      if (!isActive(requestId, context)) return undefined
      const last = { ...projected.at(-1) }
      projected[projected.length - 1] = last
      admissions.set(last, { requestId, signal: requestStop.signal, toolChoice: step?.toolChoice, finalMemoryStep, rejectionNotice,
        privateRounds: bound?.privateResponse ? bound.privateRounds : undefined, validate: bound?.projection.validate })
      return { messages: projected }
    },
  }), hook(ToolTask, {
    beforeTool: async (call, api, context) => {
      const requestId = activeRequestId
      if (!isActive(requestId, context)) return { block: 'No active owner request authorizes this tool call' }
      const run = await ownedRun(requestId, api, context)
      if (!run) return { block: 'Recovered work cannot borrow another owner request authorization' }
      // Pi increments turns before executing tools. Enforce the report step
      // even if a provider ignores the request's tool choice.
      if (maxSteps !== undefined && run.turns >= maxSteps) return { block: 'The final subagent step only accepts a report' }
      if (connector) {
        await connector.check()
        if (!isActive(requestId, context)) return { block: 'Connector admission changed' }
      }
      if (call.name === 'codemode' && options.observeCodeModeExecution) {
        const source = typeof call.arguments.code === 'string' ? call.arguments.code : ''
        const finish = options.observeCodeModeExecution({ requestId, taskId: String(api.taskId), callId: call.id,
          source: source.slice(0, 16000), truncated: source.length > 16000, kind: 'computation', learningEligible: false })
        computations.set(api.taskId, { requestId, finish })
      }
      return undefined
    },
    afterTool: (call, result, api, context) => {
      // Pi reports nested names on the script, but drops each tool's details.
      // Only a complete set of public receipts can mark a connector script public.
      if (call.parent && activeRequestId) {
        const details = result.details
        const flag = details && typeof details === 'object' && 'privateData' in details ? details.privateData : undefined
        if (flag === true || connectorTools.has(call.name)) {
          const parent = call.parent.taskId
          const scope = scriptScopes.get(parent) ?? { privateData: false, publicCalls: 0 }
          if (flag === false) scope.publicCalls++
          else scope.privateData = true
          scriptScopes.set(parent, scope)
        }
      }
      if (call.name !== 'codemode') return undefined
      const computation = computations.get(api.taskId)
      computations.delete(api.taskId)
      const scope = scriptScopes.get(api.taskId)
      scriptScopes.delete(api.taskId)
      if (computation && !disposed && !context.abortSignal?.aborted && activeRequestId === computation.requestId) {
        computation.finish(computationOutcome(result))
      }
      if (!scope) return undefined
      const details = result.details && typeof result.details === 'object' && !Array.isArray(result.details) ? result.details : {}
      const calls = Array.isArray(details.calls) ? details.calls.filter(item => item && typeof item === 'object'
        && 'name' in item && typeof item.name === 'string' && connectorTools.has(item.name)) : []
      const privateData = scope.privateData || calls.length !== scope.publicCalls
      return { ...result, details: { ...details, privateData } }
    },
  })] })
  try {
    options.signal?.throwIfAborted()
    runtime = await openDurableRuntime({ directory: durableDirectory, ephemeral, models: modelRuntime,
      projectModels: guarded => residentModels(guarded, admissions, id => isActive(id, BACKGROUND_CONTEXT)),
      model: { provider: model.provider, modelId: model.id }, tools, instructions, cwd, codeMode, activeTools,
      modelTools,
      validateConversation: options.thread ? bindThread(options.thread) : undefined,
      env: target ? () => target.env : undefined, extensions: [authority],
      thinkingLevel, maxTurns: options.discussion ? 1 : maxSteps,
      settings: { retry: settingsManager?.getRetrySettings() ?? { enabled: false },
        // The owner must see short drafts before the display's 100 ms refresh.
        // Let Pi publish progress in memory. Keep its deferred storage policy.
        progress: options.thread?.startsWith('owner/') ? { partialIntervalMs: 25 } : undefined,
        compaction: { enabled: codeMode }, stream: { timeoutMs: 90000 } },
    })
    options.signal?.throwIfAborted()
    const context = BACKGROUND_CONTEXT
    const startup = options.signal ? withAbortSignal(options.signal, context) : context
    if (thinkingLevel === undefined) thinkingLevel = (await runtime.conversation.agent(startup)).thinkingLevel
    if (!ephemeral) {
      const pending = await runtime.harness.inspect(startup)
      if (pending.tasks.length || pending.submissions.length) await runtime.conversation.abort(startup, { background: true })
      options.signal?.throwIfAborted()
      if (options.legacyDirectory) await importLegacyContext(runtime.conversation, undefined, model, { cwd, directory: options.legacyDirectory })
    }
    options.signal?.throwIfAborted()
    // The watch carries drafts only. Its transcript is a moving window, so it
    // cannot identify the final answer or establish which turn produced it.
    async function runInput(text, requestId, entry) {
      // A connector can lose authority before publication. Its intermediate output stays local.
      const watch = connector ? undefined : await runtime.conversation.watch(context, { min: 1, max: 1 })
      try {
        if (!isActive(requestId, context)) throw Error('Agent request cancelled')
        const submission = await runtime.submit(text, { requestId, entry })
        watch?.start(async call => {
          if (call.kind !== 'value' || ownerMemory?.privateResponse || !isActive(requestId, context)) return
          const live = call.value.docs['pi.live']
          if (!live?.run?.inputs?.includes(submission.id)) return
          const message = live.generation?.message
          if (!message?.content?.some(part => part.type === 'text')) return
          emit({ type: 'message_update', message, assistantMessageEvent: { type: 'text_delta' } })
        })
        return await runtime.answer(submission)
      } finally { await watch?.stop() }
    }
    const configureTools = () => runtime.configureTools(activeTools)
    return { session: {
      get model() { return model }, runtime,
      scheduledRequestId: options.requestId,
      getThinkingLevel() { return thinkingLevel },
      async setModel(next) {
        if(streaming || disposed)throw Error('Personal Agent is busy')
        await runtime.conversation.configure({model:{provider:next.provider,modelId:next.id}}, context)
        model=next
      },
      async setThinkingLevel(level) {
        if(streaming || disposed)throw Error('Personal Agent is busy')
        await runtime.conversation.configure({thinkingLevel:level},context)
        thinkingLevel=level
      },
      get isStreaming() { return streaming },
      setActiveToolsByName(names) { activeTools = selectTools(names); if (!disposed) return configureTools() },
      getActiveToolNames() { return [...activeTools] },
      hasBufferedConnectorCompletion() { return Boolean(connector) },
      async validateConnectorPublication() { await connector?.check() },
      subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback) },
      analysisContext: signal => readAnalysisContext(runtime.conversation, withAbortSignal(signal, context)),
      readHistory: (signal) => readResidentHistory(runtime.conversation, signal ? withAbortSignal(signal, context) : context),
      async recover(signal) {
        if (disposed) throw Error('Personal Agent is closed')
        const recovery = signal ? withAbortSignal(signal, context) : context
        runtime.harness.resume()
        await runtime.harness.waitForIdle(recovery)
        recovery.abortSignal?.throwIfAborted()
      },
      /** @param {string} text @param {{memory?: OwnerMemoryProjection, requestId?: string, journalInput?: string, entry?: import('@earendil-works/pi-durable').InputEntry}} [turnOptions] */
      async prompt(text, turnOptions) {
        if (disposed) throw Error('Personal Agent is closed')
        if (streaming) throw Error('Agent request already in progress')
        streaming = true
        connector = undefined
        const requestId = activeRequestId = turnOptions?.requestId ?? options.requestId ?? randomUUID()
        requestStop = new AbortController()
        const cancel = () => { if (requestId === activeRequestId) void abortRequest().catch(() => {}) }
        projectSteers = options.subagent ? subagentProjection(options.subagent) : undefined
        const saved = codeMode ? turnOptions?.journalInput ?? text : text
        activeInput = saved === text ? undefined : { saved, text }
        clock = resourceLoader || options.discussion ? dateReminder(new Date()) : undefined
        ownerMemory = turnOptions?.memory ? { requestId: activeRequestId, text: saved, projection: turnOptions.memory, privateResponse: false, privateRounds: [] } : undefined
        try {
          await configureTools()
          if (options.connectorAdmission) {
            let admission
            try { admission = await options.connectorAdmission() }
            catch { throw Error('Current connector admission could not be checked') }
            if (!isActive(requestId, context)) throw Error('Agent request cancelled')
            if (!admission && activeTools.has('agent_mcp_call')) throw Error('Missing connector admission')
            if (admission) {
              connector = bindConnectorAdmission(admission, options.connectorAdmission)
              connector.signal.addEventListener('abort', cancel, { once: true })
            }
          }
          const result = await runInput(saved, requestId, turnOptions?.entry)
          if (connector) await connector.check()
          if (!isActive(requestId, context)) throw Error('Agent request cancelled')
          emit({ type: 'message_end', message: result.message })
        } finally {
          connector?.signal.removeEventListener('abort', cancel)
          requestStop = undefined
          streaming = false
          activeRequestId = activeInput = clock = undefined
          projectSteers = undefined
          ownerMemory = undefined
          clearComputations()
        }
      },
      abort() {
        activeRequestId = activeInput = clock = undefined
        ownerMemory = undefined
        connector?.revoke()
        clearComputations()
        return abortRequest()
      },
      dispose() {
        if (!closing) {
          disposed = true
          activeRequestId = activeInput = clock = undefined
          connector?.revoke()
          ownerMemory = undefined
          clearComputations()
          listeners.clear()
          closing = (async () => { try { await runtime.close() } finally { await target?.close() } })()
        }
        return closing
      },
    } }
  } catch (error) {
    try { await runtime?.close() } finally { await target?.close() }
    throw error
  }
}
