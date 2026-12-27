// Ported from yetone/alma electron/steerFold.ts and electron/liveTurnTail.ts
// at 317dd03b467c112d66499c24e06861829b10306d. See ../agent-tasks/ALMA-LICENSE.

// Pi supplies the latest step request with its completed answers. Use that
// request as the continuation base, including any mid-turn compaction.
// A step ends after all results of a parallel call, even for repeated IDs.
function continuationBase(messages, batches) {
  const start = messages.findLastIndex(item => item.role === 'user') + 1
  const steps = []
  for (let i = start; i < messages.length; i++) {
    if (messages[i + 1]?.role === 'toolResult') continue
    const { role, timestamp, toolCallId } = messages[i]
    if (role === 'assistant' || role === 'toolResult') steps.push({ end: i + 1, timestamp, toolCallId })
  }
  const base = messages.slice(0, start)
  let cursor = start
  for (const { step, anchor, steers } of batches) {
    // Compaction can shift the first retained step. Keep a displaced
    // instruction before that step without restoring the removed exchange.
    const matches = item => item && anchor && item.end > cursor
      && item.timestamp === anchor.timestamp && item.toolCallId === anchor.toolCallId
    const retained = matches(steps[step]) ? steps[step] : steps.find(matches)
    const end = retained?.end ?? cursor
    base.push(...messages.slice(cursor, end), ...steers)
    cursor = end
  }
  return { base: [...base, ...messages.slice(cursor)], step: steps.length - 1, anchor: steps.at(-1) }
}

// Alma appends the pending user messages after the latest answer. Durable
// rebuilds each request, so retain only turn-local instructions and anchors.
export function subagentProjection(control) {
  const batches = []
  return messages => {
    control.touchActivity?.()
    const pending = control.takeSteers()
    if (!pending.length && !batches.length) return messages
    const { base, step, anchor } = continuationBase(messages, batches)
    if (!pending.length) return base
    const steers = pending.map(content => ({ role: 'user', content, timestamp: Date.now() }))
    batches.push({ step, anchor, steers })
    return [...base, ...steers]
  }
}
