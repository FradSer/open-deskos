import { AgentValidationError, validateCompletion } from '../../src/agent-plugins/completion.mjs'

const status = value => ['passed', 'needs_review'].includes(value) ? value : 'invalid'
const scope = value => ['admission', 'completion', 'derivation'].includes(value) ? value : 'unspecified'
const knownTools = new Set(['codemode', 'agent_packages_list', 'agent_skill_read', 'agent_package_candidate', 'agent_package_install', 'agent_package_remove', 'agent_package_rollback', 'agent_mcp_tools', 'agent_mcp_call', 'agent_mcp_disconnect', 'experience_list', 'experience_read', 'agent_identity_list', 'agent_identity_read', 'agent_identity_save', 'agent_start', 'agent_list', 'agent_status', 'agent_input', 'agent_stop'])
const mentions = (text, pattern) => typeof text === 'string' && pattern.test(text)

function failureCategory(result) {
  const text = (Array.isArray(result.content) ? result.content : []).slice(0, 64)
    .filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text.slice(0, 1024)).join('\n').slice(0, 8192)
  return /revision.*changed/i.test(text) ? 'revision_changed'
    : /arguments.*(?:schema|match)|validation|invalid.*argument/i.test(text) ? 'arguments'
    : /undefined|not a function|unknown member|tool.*(?:not found|does not exist)/i.test(text) ? 'code_entry'
    : /capability unavailable for this turn|owner turn|authoriz/i.test(text) ? 'authority'
    : /already.*turn|reserved|replay/i.test(text) ? 'replay'
    : /abort|cancel/i.test(text) ? 'cancelled'
    : /unavailable|unsafe|catalog|staged/i.test(text) ? 'unavailable' : 'unknown'
}

/** Pi appends one result per direct call. Only Code Mode's completed rows establish nested calls. */
export function toolExecutionMetadata({ messages }) {
  if (messages.at(-1)?.role !== 'toolResult') return undefined
  const start = messages.findLastIndex(message => message.role !== 'toolResult') + 1
  const names = new Set()
  const record = name => names.add(knownTools.has(name) ? name : 'other')
  let errors = 0, lastFailure, nestedResults = 0, nestedErrors = 0
  for (let i = start; i < messages.length; i++) {
    const result = messages[i]
    record(result.toolName)
    if (result.isError) { errors++; lastFailure = result }
    if (result.toolName !== 'codemode' || !Array.isArray(result.details?.calls)) continue
    for (const call of result.details.calls) {
      if (call?.status !== 'ok' && call?.status !== 'error') continue
      record(call.name)
      nestedResults++
      if (call.status === 'error') nestedErrors++
    }
  }
  return { tools: [...names], results: messages.length - start, errors,
    ...(lastFailure ? { error: failureCategory(lastFailure) } : {}),
    ...(nestedResults ? { nestedResults, nestedErrors } : {}) }
}

/** Keep validation facts only. Neither provider text nor receipt text enters evidence. */
export function pluginEvidenceMetadata(input, text) {
  const result = { kind: 'completion', jsonValid: false }
  let value
  try { value = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n/, '').replace(/\n```$/, '')); result.jsonValid = true } catch { return result }
  try { validateCompletion(value, input.receipts); result.validation = 'valid' }
  catch (error) {
    result.validation = 'invalid'
    if (error instanceof AgentValidationError) result.failureCode = error.code
  }
  result.receipts = input.receipts.slice(0, 64).map(receipt => ({ tool: knownTools.has(receipt.tool) ? receipt.tool : 'other',
    kind: ['computation', 'child_result'].includes(receipt.kind) ? receipt.kind : 'tool',
    succeeded: receipt.status === 'succeeded', truncated: receipt.truncated === true, admissionOnly: receipt.admissionOnly === true }))
  result.status = status(value?.status)
  result.checks = Array.isArray(value?.checks) ? value.checks.slice(0, 32).map(check => ({
    status: status(check?.status), scope: scope(check?.scope), skill: mentions(check?.requirement, /skill/i),
    report: mentions(check?.requirement, /report|报告/i), result: mentions(check?.requirement, /result|结果/i),
    evidence: Array.isArray(check?.evidence) ? check.evidence.slice(0, 4).map(citation => {
      const receipt = input.receipts.find(receipt => receipt.id === citation?.id)
      return { receiptKnown: Boolean(receipt), childResult: receipt?.kind === 'child_result', quoteMatches: Boolean(receipt && typeof citation?.quote === 'string' && receipt.text.includes(citation.quote)) }
    }) : [],
  })) : []
  return result
}
