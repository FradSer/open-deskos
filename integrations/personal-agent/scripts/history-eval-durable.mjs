import { checkedLivePayload } from '../tests/helpers/agent-live-contract.mjs'
import { generationDeadlineMs } from '../src/alma/isolated-generation.mjs'
import { createIsolatedGenerator } from '../src/durable-generation.mjs'
import { createDurableAgentSession } from '../src/durable-agent-session.mjs'
import { projectModelMethods, responseObject, selectDurableModel, useResponseSchema } from '../src/durable-model.mjs'
import { createHistoryTools, historyMessageIndex, historyProjection } from '../src/history-evidence.mjs'

const instructions = 'Return one flat JSON object as your entire final reply. Use exactly one field named "answer". Its value must be a nonempty string of plain text. Put numbers inside the string. Give the result first, then brief supporting details. Never encode another answer object in the string. Omit analysis and Markdown.'
const stopReasons = new Set(['stop', 'toolUse', 'length', 'error', 'aborted', 'deferred'])

// Map opaque ordinals back to public labels only after the reader selects its quotes.
export function previewCoverage(row, preview) {
  const references = new Set(row.answer_session_ids)
  const selected = new Set(preview.map(hit => row.haystack_session_ids[Number(hit.source) - 1]))
  const labeled = new Set(), recalled = new Set()
  for (const [index, id] of row.haystack_session_ids.entries()) {
    if (references.has(id) && row.haystack_sessions[index].some(message => message.has_answer === true)) labeled.add(id)
  }
  for (const hit of preview) {
    const index = Number(hit.source) - 1
    const id = row.haystack_session_ids[index]
    if (!labeled.has(id)) continue
    const message = row.haystack_sessions[index][historyMessageIndex(hit)]
    if (message?.has_answer === true && message.role === hit.attributed_to) recalled.add(id)
  }
  return { referenceSources: references.size, recalledReferenceSources: [...references].filter(id => selected.has(id)).length,
    labeledReferenceSources: labeled.size, recalledLabeledReferenceSources: recalled.size }
}

export function afterSearchCoverage(row, evidence) {
  const collected = evidence.collected
  const initial = new Set(evidence.preview.map(hit => JSON.stringify(hit)))
  const addedStatements = collected.filter(hit => !initial.has(JSON.stringify(hit))).length
  return { searches: evidence.searches, addedStatements, ...previewCoverage(row, [...evidence.preview, ...collected]) }
}

export const answerDeadlineMs = (value = 45000) => generationDeadlineMs(value, 'history answer')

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
function observeStreams(runtime, report, schemaModel) {
  return projectModelMethods(runtime, (key, method) => {
    if (key !== 'streamSimple') return
    return (model, context, options = {}) => {
      const source = method(model, context, { ...options, onPayload: checkedLivePayload(options.onPayload) })
      const turn = { stream: 'open' }
      if (useResponseSchema(model, schemaModel)) report.jsonSchema = true
      report.turns.push(turn)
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

// Only local validation can supply a format category. Never retain provider text or keys.
class HistoryAnswerFormatError extends Error {
  constructor(category) {
    super('Incomplete history answer')
    this.code = 'incomplete_answer'
    this.category = category
  }
}

// An answer may quote JSON. Reject only a whole second answer object.
function isNestedAnswer(text) {
  if (!text.startsWith('{') || !text.endsWith('}')) return false
  let inner
  try { inner = JSON.parse(text) } catch { return false }
  return Object.hasOwn(inner, 'answer') && Object.keys(inner).length === 1
}

// Use the same bounded evidence and tool as the resident. The benchmark
// reference and the full dataset stay outside the model request.
export async function answerHistoryQuestion({ cwd, modelRuntime, settingsManager, selected, schemaModel, evidence, question,
  questionDate, timeoutMs = answerDeadlineMs() }, report = { turns: [] }) {
  const signal = AbortSignal.timeout(timeoutMs)
  const available = await modelRuntime.getAvailable(undefined, { signal })
  const model = available.find(item => item.provider + '/' + item.id === selected)
  if (!model) throw Error('Selected Pi model unavailable')
  const selection = await selectDurableModel({ modelRuntime, model, settingsManager, signal })
  const generate = createIsolatedGenerator({ cwd, lifetime: signal, createSession: createDurableAgentSession, schemaModel,
    selection: () => ({ modelRuntime: observeStreams(modelRuntime, report, schemaModel), ...selection }) })
  return generate({
    timeoutMs, instructions, customTools: createHistoryTools(() => evidence),
    responseSchema: { name: 'history_answer', schema: responseObject({ answer: { type: 'string' } }) },
    serialize: useResponseSchema(selection.model, schemaModel) ? JSON.stringify
      : input => JSON.stringify(input) + '\nFinal reply format: {"answer":"..."}',
    hooks: {
      beginTurn() {},
      memory: () => historyProjection(evidence),
    },
    parse: text => {
      const reason = incompleteReason(report.turns.at(-1))
      if (reason === 'incomplete_answer') throw new HistoryAnswerFormatError('missing_text')
      if (reason) throw Error('History evaluation ended without a final reply')
      let result
      try { result = JSON.parse(text) } catch {
        if (text.startsWith('```') || text.endsWith('```')) throw new HistoryAnswerFormatError('residual_fence')
        throw new HistoryAnswerFormatError(text.startsWith('{') || text.startsWith('[') ? 'invalid_json' : 'unexpected_text')
      }
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new HistoryAnswerFormatError('not_object')
      if (!Object.hasOwn(result, 'answer')) throw new HistoryAnswerFormatError('missing_answer')
      if (Object.keys(result).length !== 1) throw new HistoryAnswerFormatError('extra_fields')
      if (typeof result.answer === 'number') throw new HistoryAnswerFormatError('numeric_answer')
      if (typeof result.answer !== 'string') throw new HistoryAnswerFormatError('non_string_answer')
      // JSON.parse keeps only the last value of a repeated key. A valid
      // one-field string answer has exactly two string tokens in the source.
      if (text.match(/"(?:[^"\\]|\\.)*"/g)?.length !== 2) throw new HistoryAnswerFormatError('extra_fields')
      const answer = result.answer.trim()
      if (!answer) throw new HistoryAnswerFormatError('empty_answer')
      if (isNestedAnswer(answer)) throw new HistoryAnswerFormatError('nested_answer')
      return answer
    },
  }, { question, questionDate })
}

// Compare only after generation. An exact match needs no interpretation.
// Equivalent wording, arithmetic and the supporting events require review.
export async function evaluateHistoryQuestion(input, reference) {
  const report = { turns: [], timeoutMs: answerDeadlineMs(input.timeoutMs) }
  try {
    const answer = await answerHistoryQuestion({ ...input, timeoutMs: report.timeoutMs }, report)
    const match = (typeof reference === 'string' || Number.isSafeInteger(reference)) && answer === String(reference).trim()
    return { ...report, answer, answerStatus: 'complete', correctness: match ? 'exact_match' : 'needs_review' }
  } catch (error) {
    const answerStatus = error?.code === 'incomplete_answer' ? 'incomplete_answer'
      : error?.code === 'generation_timeout' || error?.code === 'generation_cancelled' ? 'timeout'
      : incompleteReason(report.turns.at(-1)) ?? 'generation_failed'
    return { ...report, answerStatus, correctness: 'not_scored',
      ...(error instanceof HistoryAnswerFormatError && { answerFormatError: error.category }) }
  }
}
