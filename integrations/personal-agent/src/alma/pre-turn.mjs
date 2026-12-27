// Ported from yetone/alma electron/{pre-turn-analysis,analysis-input,turn-tool-gate}.ts
// and server-go/internal/threads/analyses.go at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b.
// See ../agent-tasks/ALMA-LICENSE.
export const PRE_TURN_ANALYSIS_TIMEOUT_MS = 30_000
export const ANALYSIS_INPUT_MAX_CHARS = 6000

export function excerptText(text, maxChars = ANALYSIS_INPUT_MAX_CHARS) {
  if (text.length <= maxChars) return text
  const marker = omitted => `\n[… ${omitted} characters omitted from this excerpt; the assistant receives the full content …]\n`
  const room = Math.max(0, maxChars - marker(text.length).length)
  const headLen = Math.ceil(room * 0.75)
  const tailLen = room - headLen
  const omitted = text.length - headLen - tailLen
  return text.slice(0, headLen) + marker(omitted) + (tailLen > 0 ? text.slice(text.length - tailLen) : '')
}

// Reject on cancellation as well as timeout. The caller decides which sections
// can be omitted. A failed analysis cannot authorize an action.
/**
 * @template T
 * @param {(live: () => boolean, signal: AbortSignal) => Promise<T>} run
 * @param {number} waitMs
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
export function capAnalysis(run, waitMs, signal) {
  let settled = false
  const live = () => !settled
  const controller = new AbortController()
  return new Promise((resolve, reject) => {
    const finish = deliver => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      deliver()
    }
    const stop = reason => finish(() => {
      controller.abort(reason)
      reject(reason)
    })
    const cancel = () => stop(signal.reason)
    const timeout = () => stop(new DOMException('Analysis timed out', 'TimeoutError'))
    const timer = setTimeout(timeout, waitMs)
    if (signal?.aborted) return cancel()
    if (waitMs <= 0) return timeout()
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      Promise.resolve(run(live, controller.signal)).then(
        value => finish(() => resolve(value)),
        error => finish(() => reject(error)),
      )
    } catch (error) { finish(() => reject(error)) }
  })
}

// Alma gives retrieval the full deadline. The shorter budget only applies
// to query rewriting. Mem0 receives the original words.
// Each permitted section starts independently. Assemble the results in
// declaration order and leave missing sections out of the request.
export async function runTurnAnalyses(sections, signal) {
  const results = await Promise.all(Object.entries(sections).map(async ([key, section]) => {
    if (!section) return
    const result = await capAnalysis(section.run, section.waitMs ?? PRE_TURN_ANALYSIS_TIMEOUT_MS, signal)
      .catch(() => section.fallback ?? '')
    return [key, result]
  }))
  signal?.throwIfAborted()
  return Object.fromEntries(results.filter(Boolean))
}

// DeskOS resolves skill, display and companion permissions at the host.
// Never expand them beyond the current explicit selection on a later step.
export function gateChosenTools(catalog, activeTools, toolKeys) {
  const want = new Set(toolKeys)
  want.delete('ToolSearch')
  const out = new Map()
  for (const [name, tool] of catalog) if (want.has(name)) out.set(name, tool)
  const active = new Set(activeTools.filter(name => out.has(name)))
  for (const name of want) if (out.has(name)) active.add(name)
  return { catalog: out, activeTools: [...active] }
}

// Ported from electron/server.ts (contextMessagesForAnalysis) and
// server-go/internal/turnprep/analysessections.go at 64c99d641741b7a63a8d87e7e6c600e29f51a1fa.
export function analysisContext(messages) {
  const context = []
  for (const { role, text } of messages.slice(-2)) {
    if ((role === 'user' || role === 'assistant') && text?.trim()) {
      context.push({ role, text: text.substring(0, 500).replace(/[\uD800-\uDBFF]$/, '') })
    }
  }
  return context
}
