// Ported from yetone/alma electron/{assistantOutput,server}.ts at
// 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ../agent-tasks/ALMA-LICENSE.
// The resident consumes Pi text parts. No tool can inject a completion
// into an answer. Preserve whitespace for the Shell Markdown renderer.
export function getAssistantResponseText(message) {
  if (!Array.isArray(message?.content)) return ''
  const texts = []
  for (const part of message.content) {
    if (part.type === 'text' && typeof part.text === 'string') texts.push(part.text)
  }
  return texts.join('\n')
}

// Pi TextSignatureV1 identifies Responses message phases. Legacy signatures
// and unmarked providers carry no phase information.
function phase(part) {
  if (part.type !== 'text' || typeof part.textSignature !== 'string' || !part.textSignature.startsWith('{')) return
  try {
    const signature = JSON.parse(part.textSignature)
    if (signature.v === 1 && typeof signature.id === 'string') return signature.phase
  } catch { /* An opaque signature is also valid. */ }
}

function answerParts(content) {
  if (!content.some(part => phase(part) === 'final_answer' && typeof part.text === 'string' && part.text.trim())) return content
  return content.filter(part => phase(part) !== 'commentary')
}

// Port of getFinalResponseText from Alma electron/assistantOutput.ts at
// 2485bc6a2bc094ae3319a59f6db0b7f4d41b3663. Pi uses toolCall for the
// boundary and has no AttemptCompletion tool. Keep Markdown whitespace.
export function getFinalResponseText(message) {
  if (!Array.isArray(message?.content)) return ''
  const content = answerParts(message.content)
  const last = content.findLastIndex(part => part.type === 'toolCall')
  const text = getAssistantResponseText({ content: last < 0 ? content : content.slice(last + 1) })
  return last < 0 || text.trim() ? text : getAssistantResponseText({ content })
}

const TOOL_SELECTION_PAYLOAD_KEYS = new Set(['tools', 'mcpTools', 'reasoning'])
const JSON_FENCE = '```json'

export function isToolSelectionPayloadText(text) {
  if (typeof text !== 'string') return false
  let body = text.trim()
  const fence = body.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fence) body = fence[1].trim()
  if (!body.startsWith('{') || !body.endsWith('}')) return false
  let record
  try { record = JSON.parse(body) } catch { return false }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false
  const keys = Object.keys(record)
  if (!keys.includes('tools') || !keys.every(key => TOOL_SELECTION_PAYLOAD_KEYS.has(key))) return false
  const isStringArray = value => Array.isArray(value) && value.every(item => typeof item === 'string')
  if (!isStringArray(record.tools)) return false
  if ('mcpTools' in record && !isStringArray(record.mcpTools)) return false
  if ('reasoning' in record && typeof record.reasoning !== 'string') return false
  return true
}

// Pi persists partial messages. Hold ambiguous JSON until a non-router
// key or the full, validated answer identifies it as public content.
export function holdSelectionDraft(message) {
  if (message.content.some(part => part.type === 'text' && ambiguousSelection(part.text))) return true
  return message.content.length > 1 && ambiguousSelection(getAssistantResponseText(message))
}

function ambiguousSelection(value) {
  const text = value.trimStart()
  if (text.length <= JSON_FENCE.length && text.startsWith('`') && JSON_FENCE.startsWith(text.toLowerCase())) return true
  const body = text.replace(/^```(?:json)?\s*/i, '')
  if (!body) return text.length > 0
  if (!body.startsWith('{')) return false
  const key = body.match(/^\{\s*"([^"\\]+)"\s*:/)
  return !key || TOOL_SELECTION_PAYLOAD_KEYS.has(key[1])
}

// A model can emit private analysis and a valid tool call together. Remove
// analysis before Pi journals the tool step or forwards it to the next request.
export function checkFinalAnswer(message) {
  if (message?.role !== 'assistant') return message
  const parts = message.stopReason === 'stop' ? answerParts(message.content) : message.content
  const whole = isToolSelectionPayloadText(getAssistantResponseText({ content: parts }))
  const content = parts.filter(part => part.type !== 'text' || !whole && !isToolSelectionPayloadText(part.text))
  if (content.length === message.content.length) return message
  if (!content.some(part => part.type === 'toolCall' || part.type === 'text' && part.text.trim())) throw Error('LLM_EMPTY_STREAM')
  return { ...message, content }
}
