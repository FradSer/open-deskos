import { createIsolatedGenerator } from '../src/durable-generation.mjs'
import { createDurableAgentSession } from '../src/durable-agent-session.mjs'
import { createHistoryTools, HISTORY_INSTRUCTIONS, renderHistoryPreview } from '../src/history-evidence.mjs'

// Use the same bounded evidence and tool as the resident. The benchmark
// reference and the full dataset stay outside the model request.
export async function answerHistoryQuestion({ cwd, modelRuntime, selected, evidence, question, questionDate }) {
  const signal = AbortSignal.timeout(45000)
  const available = await modelRuntime.getAvailable(undefined, { signal })
  const model = available.find(item => item.provider + '/' + item.id === selected)
  if (!model) throw Error('Selected Pi model unavailable')
  const generate = createIsolatedGenerator({ cwd, lifetime: signal, createSession: createDurableAgentSession,
    selection: () => ({ modelRuntime, model }) })
  return generate({
    timeoutMs: 45000, instructions: HISTORY_INSTRUCTIONS, customTools: createHistoryTools(() => evidence),
    hooks: {
      beginTurn() {},
      memory: () => ({ currentOnly: true,
        read: async () => ({ content: renderHistoryPreview(evidence.preview), privateData: true }),
      }),
    },
    parse: text => {
      if (!text) throw Error('History evaluation returned no answer')
      return text
    },
  }, { question, questionDate })
}
