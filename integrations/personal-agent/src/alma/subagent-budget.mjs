// Ported from yetone/alma electron/tools/{managedAgents,emptySubagentResult}.ts
// at 3bf6b2f674418c2fb5240bb81598e7f439d32ed7. See ../agent-tasks/ALMA-LICENSE.
export const DEFAULT_SUBAGENT_MAX_STEPS = 100
export const SUBAGENT_STEP_LIMITS = Object.freeze({ minimum: 10, maximum: 500 })

export function validSubagentMaxSteps(value) {
  return Number.isInteger(value) && value >= SUBAGENT_STEP_LIMITS.minimum && value <= SUBAGENT_STEP_LIMITS.maximum
}

const FINAL_REPORT_NUDGE =
  'You have reached the step limit for this task. Do not call any more tools. ' +
  'Write your final answer now: what you did, what you found, and anything left unfinished.'

function budgetNote(stepNumber, maxSteps) {
  if (maxSteps < 10 || stepNumber >= maxSteps - 1 || stepNumber < maxSteps - Math.ceil(maxSteps / 5)) return null
  const left = maxSteps - 1 - stepNumber
  return `Step budget: this is step ${stepNumber + 1} of ${maxSteps}. ${left} more step(s) may call tools; after that you must write your final answer. ` +
    'Lock in finished work first — for code, run the checks and save (or commit, if your task asks for commits) what is done — before starting anything new.'
}

// Pi counts completed tool rounds in LiveDoc. The reminder belongs only
// to the current provider request, after steering and compaction.
export function budgetStep(stepNumber, maxSteps, messages) {
  const report = maxSteps >= 2 && stepNumber === maxSteps - 1
  const content = report ? FINAL_REPORT_NUDGE : budgetNote(stepNumber, maxSteps)
  if (!content) return null
  return { messages: [...messages, { role: 'user', content, timestamp: Date.now() }], ...(report ? { toolChoice: 'none' } : {}) }
}
