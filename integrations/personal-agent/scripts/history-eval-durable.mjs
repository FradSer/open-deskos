import { createIsolatedGenerator } from '../src/durable-generation.mjs'
import { createDurableAgentSession } from '../src/durable-agent-session.mjs'
import { projectModelMethods } from '../src/durable-model.mjs'
import { createHistoryTools, historyProjection } from '../src/history-evidence.mjs'

const instructions = 'Return one JSON object as your entire final reply. Put the result first and brief supporting details in the same string. Omit analysis, Markdown and other text outside the object.'
const stopReasons = new Set(['stop', 'toolUse', 'length', 'error', 'aborted', 'deferred'])

// Pi reports a missing native finish as an error event. Keep the category
// only. A provider can include arbitrary text in its error or native reason.
function terminal(event) {
  const message = event.type === 'done' ? event.message : event.error
  const truncated = message.stopReason === 'error' && /\bstream ended (?:without|before)\b/i.test(message.errorMessage)
  const turn = {
    stream: truncated ? 'truncated' : event.type,
    stopReason: stopReasons.has(message.stopReason) ? message.stopReason : 'unknown',
    providerReasonPresent: Boolean(message.rawStopReason),
    hasText: message.content.some(part => part.type === 'text' && part.text.trim()),
    toolCalls: message.content.filter(part => part.type === 'toolCall').length,
  }
  if (Number.isSafeInteger(message.usage?.output)) turn.outputTokens = message.usage.output
  return turn
}

// Durable consumes the event iterator and then reads result(). An iterator
// that ends without a terminal event must not promote a partial result.
function observeStreams(runtime, turns) {
  return projectModelMethods(runtime, (key, method) => {
    if (key !== 'streamSimple') return
    return (...args) => {
      const source = method(...args)
      const turn = { stream: 'open' }
      turns.push(turn)
      return {
        async *[Symbol.asyncIterator]() {
          try {
            for await (const event of source) {
              if (event.type === 'done' || event.type === 'error') Object.assign(turn, terminal(event))
              yield event
            }
            if (turn.stream === 'open') throw Error('History evaluation stream ended before completion')
          } finally {
            if (turn.stream === 'open') turn.stream = 'truncated'
          }
        },
        result: () => source.result(),
      }
    }
  })
}

function incompleteReason(turn) {
  if (turn?.stream === 'truncated') return 'truncated_stream'
  if (turn?.stopReason === 'length') return 'output_limit'
  if (turn?.stopReason === 'aborted') return 'aborted'
  if (turn?.stream === 'error' || turn?.stopReason === 'error') return 'provider_error'
  if (turn?.stopReason === 'toolUse' || turn?.toolCalls) return 'tool_boundary'
  if (turn?.stream !== 'done' || turn.stopReason !== 'stop') return 'generation_failed'
  // The resident can fall back to pre-tool commentary. A benchmark needs
  // text from the final generation even when the earlier text is valid JSON.
  if (!turn.hasText) return 'incomplete_answer'
}

// Use the same bounded evidence and tool as the resident. The benchmark
// reference and the full dataset stay outside the model request.
export async function answerHistoryQuestion({ cwd, modelRuntime, selected, evidence, question, questionDate }, turns = []) {
  const signal = AbortSignal.timeout(45000)
  const available = await modelRuntime.getAvailable(undefined, { signal })
  const model = available.find(item => item.provider + '/' + item.id === selected)
  if (!model) throw Error('Selected Pi model unavailable')
  const generate = createIsolatedGenerator({ cwd, lifetime: signal, createSession: createDurableAgentSession,
    selection: () => ({ modelRuntime: observeStreams(modelRuntime, turns), model }) })
  return generate({
    timeoutMs: 45000, instructions, customTools: createHistoryTools(() => evidence),
    serialize: input => JSON.stringify(input) + '\nFinal reply format: {"answer":"..."}',
    hooks: {
      beginTurn() {},
      memory: () => historyProjection(evidence),
    },
    parse: text => {
      if (incompleteReason(turns.at(-1))) throw Error('History evaluation ended without a final reply')
      let result
      try { result = JSON.parse(text) } catch { /* Do not expose partial private text in parser errors. */ }
      if (typeof result?.answer !== 'string' || !result.answer.trim() || Object.keys(result).length !== 1) {
        throw Object.assign(Error('Incomplete history answer'), { code: 'incomplete_answer' })
      }
      return result.answer.trim()
    },
  }, { question, questionDate })
}

// Compare only after generation. An exact match needs no interpretation.
// Equivalent wording, arithmetic and the supporting events require review.
export async function evaluateHistoryQuestion(input, reference) {
  const turns = []
  try {
    const answer = await answerHistoryQuestion(input, turns)
    const match = typeof reference === 'string' && answer === reference.trim()
    return { turns, answer, answerStatus: 'complete', correctness: match ? 'exact_match' : 'needs_review' }
  } catch (error) {
    const answerStatus = error?.code === 'incomplete_answer' ? 'incomplete_answer'
      : error?.code === 'generation_timeout' || error?.code === 'generation_cancelled' ? 'timeout'
      : incompleteReason(turns.at(-1)) ?? 'generation_failed'
    return { turns, answerStatus, correctness: 'not_scored' }
  }
}
