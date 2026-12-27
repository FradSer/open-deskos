// Ported from yetone/alma electron/{reasoningLoop,repeatedToolCall,runaway-tool-input}.ts
// at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ../agent-tasks/ALMA-LICENSE.
// One completed-call guard per turn. Reasoning and input tails belong to one stream.
const LOOP_WINDOW = 32 << 10
const LOOP_NEEDLE = 200
const LOOP_MIN_SPAN = 4000
const LOOP_MIN_REPEATS = 4
const LOOP_CHECK_EVERY = 512

export function reasoningLooping(text) {
  const s = text.length > LOOP_WINDOW ? text.slice(-LOOP_WINDOW) : text
  const n = s.length
  if (n < LOOP_MIN_SPAN) return false
  const needle = s.slice(n - LOOP_NEEDLE)
  const i = s.lastIndexOf(needle, n - LOOP_NEEDLE - 1)
  if (i < 0) return false
  const period = n - LOOP_NEEDLE - i
  let j = n - period - 1
  while (j >= 0 && s.charCodeAt(j) === s.charCodeAt(j + period)) j--
  const span = n - (j + 1)
  return span >= LOOP_MIN_SPAN && span >= LOOP_MIN_REPEATS * period
}

const RUNAWAY_WINDOW = 16 * 1024
const RUNAWAY_MAX_PERIOD = 256
const CHECK_EVERY = 1024

export function repeatingUnit(text) {
  if (text.length < RUNAWAY_WINDOW) return null
  const s = text.length === RUNAWAY_WINDOW ? text : text.slice(-RUNAWAY_WINDOW)
  outer: for (let p = 1; p <= RUNAWAY_MAX_PERIOD; p++) {
    for (let i = p; i < s.length; i++) {
      if (s.charCodeAt(i) !== s.charCodeAt(i - p)) continue outer
    }
    return s.slice(-p)
  }
  return null
}

// Pi identifies a streaming part by contentIndex before the call ID is final.
// Never persist or quote a repeating unit. It may contain private model input.
export function createStreamGuard() {
  const checked = new Map(), inputs = new Map()
  return event => {
    const index = event.contentIndex
    if (event.type === 'thinking_delta') {
      const text = event.partial.content[index]?.thinking
      if (typeof text !== 'string' || text.length < LOOP_MIN_SPAN) return
      const last = checked.get(index)
      if (last !== undefined && text.length - last < LOOP_CHECK_EVERY) return
      checked.set(index, text.length)
      if (reasoningLooping(text)) return 'ReasoningLoopError'
    } else if (event.type === 'toolcall_delta') {
      const input = inputs.get(index) ?? { text: '', unchecked: 0 }
      input.text += event.delta
      if (input.text.length > 2 * RUNAWAY_WINDOW) input.text = input.text.slice(-RUNAWAY_WINDOW)
      input.unchecked += event.delta.length
      inputs.set(index, input)
      if (input.unchecked >= CHECK_EVERY) {
        input.unchecked = 0
        if (repeatingUnit(input.text)) return 'RunawayToolInputError'
      }
    } else if (event.type === 'toolcall_end') inputs.delete(index)
  }
}

const REPEATED_CALL_MAX = 20
function keyOf(call, result) {
  // Pi accepts extra Code Mode fields but executes only args.code.
  const input = call.name === 'codemode' && typeof call.arguments?.code === 'string'
    ? { code: call.arguments.code } : call.arguments
  let output = result.structuredOutput ?? result.output
  // Pi emits the elapsed time as its own first text block. Ignore just
  // that metadata, never matching text in the script's actual output.
  if (call.name === 'codemode' && !result.structuredOutput && Array.isArray(output)
    && output[0]?.type === 'text' && /^Script (?:completed|failed)\nWall time \d+\.\d seconds\nOutput:\n$/.test(output[0].text)) {
    output = [output[0].text.split('\n', 1)[0], ...output.slice(1)]
  }
  // Like turns/repeatcall.go, omit only top-level timing fields. Retain
  // nested values, including changes in a tool's progress data.
  const stable = output && typeof output === 'object' && !Array.isArray(output)
    ? Object.fromEntries(Object.keys(output).sort().filter(k => !k.endsWith('Ms') && !k.endsWith('At')).map(k => [k, output[k]]))
    : output
  const state = result.isError ? 'output-error' : 'output-available'
  // Pi supplies Alma's errorText through diagnostics when a tool throws.
  const errors = result.isError ? (result.diagnostics ?? []).filter(item => item.severity === 'error').map(item => item.message) : []
  return [call.name, JSON.stringify(input ?? null), state, JSON.stringify([stable, errors])].join('\0')
}

export function createRepeatedToolCallGuard() {
  const seen = new Set()
  let last = '', run = 0
  return (call, result, taskId = undefined) => {
    // Pi assigns each execution a task. A provider can reuse its call ID in the next round.
    if (call.parent || seen.has(taskId)) return
    if (taskId !== undefined) seen.add(taskId)
    const key = keyOf(call, result)
    if (key === last) run++
    else { last = key; run = 1 }
    if (run >= REPEATED_CALL_MAX) return 'RepeatedToolCallError'
  }
}
