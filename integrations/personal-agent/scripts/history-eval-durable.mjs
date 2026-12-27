import { sessionAdapter } from '../src/alma/turn-runner.mjs'
import { createDurableAgentSession } from '../src/durable-agent-session.mjs'
import { createHistoryTools, HISTORY_INSTRUCTIONS, renderHistoryPreview } from '../src/history-evidence.mjs'
import { generateWithinDeadline } from '../src/proactive-generation-session.mjs'

// Use the same bounded evidence and tool as the resident. The benchmark
// reference and the full dataset stay outside the model request.
export async function answerHistoryQuestion({ cwd, modelRuntime, selected, evidence, question, questionDate }) {
  const signal = AbortSignal.timeout(45000)
  const available = await modelRuntime.getAvailable(undefined, { signal })
  const model = available.find(item => item.provider + '/' + item.id === selected)
  if (!model) throw Error('Selected Pi model unavailable')
  return generateWithinDeadline({
    signal, timeoutMs: 45000,
    create: async () => (await createDurableAgentSession({
      cwd, modelRuntime, model, ephemeral: true, tools: [], signal,
      instructions: HISTORY_INSTRUCTIONS, customTools: createHistoryTools(() => evidence),
    })).session,
    prompt: (session, text) => sessionAdapter(session, {
      beginTurn() {},
      memory: () => ({ currentOnly: true,
        read: async () => ({ content: renderHistoryPreview(evidence.preview), privateData: true }),
      }),
    }).prompt(text),
    parse: text => {
      if (!text) throw Error('History evaluation returned no answer')
      return text
    },
  }, { question, questionDate })
}
