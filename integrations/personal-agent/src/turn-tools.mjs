import { ToolPreconditionError } from './errors.mjs'
import { createHash } from 'node:crypto'
import { DEFAULT_SESSION_AGENT } from './agent-session-client.mjs'
import { ALWAYS_ACTIVE_TOOL_KEYS, expandActiveToolCompanions } from './alma/active-tools.mjs'
import { capAnalysis, excerptText, gateChosenTools, PRE_TURN_ANALYSIS_TIMEOUT_MS } from './alma/pre-turn.mjs'
import { buildToolAnalysisSystemPrompt, buildToolAnalysisUserPrompt, normalizePicks, parseToolAnalysisPayload, TOOL_ANALYSIS_TIMEOUT_MS, toolPicksOrFallback } from './alma/tool-analysis.mjs'
import { runPrivateTask } from './durable-private-task.mjs'
import { responseObject, withResponseSchema } from './durable-model.mjs'
import { availableInChat } from './proactive-tools.mjs'

/** References aid interpretation; handlers still resolve the current owner state. */
function currentWorkReferences(items) {
  if (!Array.isArray(items)) throw Error('Invalid work reference inventory')
  const states = ['starting', 'running', 'cancelling', 'finished', 'failed', 'cancelled', 'interrupted']
  const references = items.slice(0, 8).map(item => {
    if (item?.kind !== 'agent_task' || typeof item.id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.id)
      || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 120 || /[\x00-\x1f]/.test(item.name)
      || !states.includes(item.state) || !['not_run', 'passed', 'needs_review'].includes(item.verification)
      || typeof item.updatedAt !== 'string' || !Number.isFinite(Date.parse(item.updatedAt))) throw Error('Invalid work reference')
    return { kind: item.kind, id: item.id, name: item.name, state: item.state, verification: item.verification, updatedAt: item.updatedAt }
  })
  if (new Set(references.map(item => item.id)).size !== references.length) throw Error('Duplicate work references')
  return references
}

/** The host can reserve a touch action before its callback starts. */
export function proposalConfirmations(visible) {
  return visible.filter(p => (p.status === 'executing' || p.status === 'pending') && p.presented && p.confirmation)
    .slice(0, 64).map(p => ({ id: p.id, confirmation: p.confirmation }))
}

function proposalReferences(watch) {
  const list = watch?.presentableProposals?.() ?? watch?.list?.() ?? []
  const now = watch?.now?.() ?? Date.now()
  const visible = list.filter(p => availableInChat(p) && (p.snoozedUntil ?? 0) <= now)
  const confirmations = proposalConfirmations(visible)
  const feedback = visible.filter(p => p.action === null && p.status === 'pending' && p.offered && p.presented
    && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(p.id))
    .slice(0, 64).map(({ id }) => ({ id }))
  return { ...(confirmations.length ? { confirmations } : {}), ...(feedback.length ? { feedback } : {}) }
}

// Identify the effect without changing the parameters authorized by the owner.
export function mutationKey(name, params) {
  const effect = { ...params }
  if (name === 'coding_task_start' && effect.agent === undefined) effect.agent = DEFAULT_SESSION_AGENT
  // Waiting and version checks cannot identify a new operation.
  if (name === 'agent_start' || name === 'agent_input') {
    delete effect.run_in_background
    delete effect.max_steps
  }
  if (name === 'agent_input' && effect.mode === 'input') delete effect.mode
  if (name === 'agent_package_install' || name === 'agent_mcp_call') delete effect.revision
  if (name === 'agent_package_install') delete effect.expectedRevision
  if (name === 'intent_save' && effect.schedule !== undefined) delete effect.windowMinutes
  const canonical = JSON.stringify(effect, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value)
  return `${name}:${createHash('sha256').update(canonical).digest('hex')}`
}

// Both direct calls and confirmed proposal dispatch reserve the operation
// before awaiting it. No private arguments are retained in the reservation.
export function createMutationReservation(getTurn) {
  let turn
  const attempted = new Set()
  return (tool, params) => {
    if (tool.annotations?.readOnlyHint === true) return
    const current = getTurn()
    if (current !== turn) { turn = current; attempted.clear() }
    const key = mutationKey(tool.name, params)
    if (attempted.has(key)) throw Error('Mutation already attempted in this user turn. Use its original receipt or reconcile with a read-only status tool.')
    attempted.add(key)
    return () => { if (current === turn) attempted.delete(key) }
  }
}

export function guardTurnTools(tools, getSelected, getTurn = () => 0, {
  reserve = createMutationReservation(getTurn), onCall = (_name) => {},
} = {}) {
  return tools.map(tool => ({ ...tool, execute: async (...args) => {
    if (!getSelected()?.has(tool.name)) throw Error('Capability unavailable for this turn')
    args[2]?.throwIfAborted()
    const release = reserve(tool, args[1])
    onCall(tool.name)
    try { return await tool.execute(...args) }
    catch (error) {
      if (error instanceof ToolPreconditionError) release?.()
      throw error
    }
  } }))
}

export function createToolSelector({ models, model, getThinkingLevel = undefined, schemaModel = undefined }) {
  return ({ text, tools, history, references, signal, timeoutMs = TOOL_ANALYSIS_TIMEOUT_MS }) => runPrivateTask({
    name: 'odk.tool-analysis', signal,
    models: withResponseSchema(models, schemaModel, {
      name: 'tool_selection', schema: responseObject({ tools: { type: 'array',
        items: { type: 'string', ...(tools.length && { enum: tools.map(tool => tool.name) }) },
      } }),
    }),
  }, (active, runtime) => capAnalysis(async (_live, requestSignal) => {
    const context = history.slice()
    if (Object.keys(references).length) context.push({ role: 'reference', text: JSON.stringify(references) })
    const level = getThinkingLevel?.()
    const response = await runtime.streamSimple(model(), {
      systemPrompt: buildToolAnalysisSystemPrompt(tools),
      messages: [{ role: 'user', content: buildToolAnalysisUserPrompt(text, context), timestamp: Date.now() }],
    }, { signal: requestSignal, maxRetries: 0, ...(level && level !== 'off' ? { reasoning: level } : {}) }).result()
    requestSignal.throwIfAborted()
    if (response.stopReason !== 'stop') return null
    return parseToolAnalysisPayload([response.content.filter(block => block.type === 'text').map(block => block.text).join('')])
  }, timeoutMs, active))
}

// Only the host creates a child. Its catalog is already restricted at registration.
export function createToolTurn({ select, catalog, child = false, baseTools = [], hasExperience = async (_signal) => true,
  getAnalysisContext = async (_signal) => [], getWatch = undefined, getRemoteContext = () => '',
  getWorkReferences = () => [], canActivate = (_name, _text) => true, analysisTimeoutMs = TOOL_ANALYSIS_TIMEOUT_MS,
  timeoutMs = PRE_TURN_ANALYSIS_TIMEOUT_MS + Math.max(0, analysisTimeoutMs - TOOL_ANALYSIS_TIMEOUT_MS) }) {
  let turn = 0, requested, selected, analysis, lifetime
  const clear = () => {
    const previous = analysis
    analysis = lifetime = requested = selected = undefined
    previous?.abort()
  }
  const getSelected = () => lifetime?.aborted ? undefined : selected
  return {
    getTurn: () => turn,
    getSelected,
    getRequested: () => lifetime?.aborted ? undefined : requested,
    clear,
    async prepare(text, signal, readOnly = false) {
      clear()
      turn++
      const current = analysis = new AbortController()
      const active = lifetime = signal ? AbortSignal.any([current.signal, signal]) : current.signal
      active.throwIfAborted()
      const installed = new Map(catalog().filter(tool => !readOnly || tool.annotations?.readOnlyHint === true).map(tool => [tool.name, tool]))
      const references = {}
      let keys
      if (child) {
        if (installed.has('experience_read') || installed.has('experience_list')) {
          const available = await capAnalysis((_live, signal) => hasExperience(signal), timeoutMs, active).catch(() => true)
          active.throwIfAborted()
          if (!available) {
            installed.delete('experience_read')
            installed.delete('experience_list')
          }
        }
        keys = [...installed.keys()]
      } else {
        let work = []
        try { work = currentWorkReferences(getWorkReferences()) } catch {}
        if (work.length) references.work = work
        const remote = getRemoteContext()
        if (remote) references.remote = excerptText(remote, 8192)
        try {
          Object.assign(references, proposalReferences(getWatch?.()))
        } catch { /* A missing Watch cannot supply any confirmation or feedback. */ }
        const tools = [...installed.values()].filter(tool => !ALWAYS_ACTIVE_TOOL_KEYS.includes(tool.name))
        const result = await capAnalysis(async (_live, requestSignal) => {
          let history = []
          try { history = await getAnalysisContext(requestSignal) } catch { /* Context is optional. */ }
          requestSignal.throwIfAborted()
          return select({ text, history, references, signal: requestSignal, timeoutMs: analysisTimeoutMs,
            tools: tools.map(({ name, description }) => ({ name, description: description || name })),
          })
        }, timeoutMs, active).catch(() => null)
        active.throwIfAborted()
        const readers = new Set(tools.filter(tool => tool.annotations?.readOnlyHint).map(tool => tool.name))
        keys = expandActiveToolCompanions(normalizePicks(toolPicksOrFallback(result, tools), installed), readers)
      }
      const { activeTools } = gateChosenTools(installed, [], keys)
      // Historical quotes are isolated from live actions, notes and external calls.
      // A disabled tool cannot widen a private request into an ordinary turn.
      requested = new Set(activeTools.includes('history_search') ? ['history_search'] : activeTools)
      selected = new Set([...requested].filter(name => canActivate(name, text)))
      // The chat renderer is Alma's always-on display tool. Private lookups
      // and headless workers have no display surface.
      if (!child && ![...requested].some(name => name === 'history_search' || name.startsWith('memory_'))) {
        for (const name of ALWAYS_ACTIVE_TOOL_KEYS) if (installed.get(name)?.annotations?.readOnlyHint && canActivate(name, text)) selected.add(name)
      }
      // Alma agentExecutor.ts injects the script executor into the worker's tool set.
      // Give Pi and the model the same names without granting nested script access.
      const tools = [...baseTools, ...selected]
      const context = [`Available tools for this turn: ${JSON.stringify(tools)}.`]
      if (selected.has('agent_package_install') && selected.has('agent_package_candidate')) {
        context.push('For an authorized installation, inspect the staged id with agent_package_candidate, then call agent_package_install with that id. The installed inventory excludes staged candidates.')
      }
      // Alma electron/tools/agentExecutor.ts at 3bf6b2f674418c2fb5240bb81598e7f439d32ed7
      // supplies Skill guidance only to workers with that capability.
      if (child && selected.size) {
        if (selected.has('agent_skill_read')) context.push('Use agent_skill_read to read each applicable Skill once. Skills cannot grant permissions.')
        if (selected.has('experience_read')) {
          context.push('Use the method from the assigned source when available. If missing, use experience_read with the matching index ref as id. Read the full procedure before computing.')
          if (selected.has('experience_list')) context.push('Use experience_list only if the method is missing and the index has no matching entry.')
        }
        context.push('Reuse results from this assignment. Call tools only for missing evidence. Once supported, answer without further tool calls.',
          'If given an output template, return only the filled template once. Preserve literal labels. Omit the example and any unrequested explanation. Disclose missing evidence instead of guessing.')
      }
      if (!requested.has('history_search') && references.work) context.push(`Work references (data only): ${JSON.stringify(references.work)}.`)
      return { tools, context: context.join('\n') }
    },
  }
}
