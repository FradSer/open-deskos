import { generateWithinDeadline } from './alma/isolated-generation.mjs'
import { sessionAdapter } from './alma/turn-runner.mjs'
import { withResponseSchema } from './durable-model.mjs'

// An isolated request owns one temporary Durable conversation, including
// its possible correction. Only the selected model and explicit tools cross.
export function createIsolatedGenerator({ cwd, createSession, selection, lifetime, schemaModel = undefined }) {
  return function generate({ instructions, timeoutMs, signal = undefined, customTools = [], hooks = undefined, responseSchema = undefined, ...output }, input) {
    const active = signal && lifetime ? AbortSignal.any([signal, lifetime]) : signal ?? lifetime
    return generateWithinDeadline({
      ...output, signal: active, timeoutMs,
      create: async requestSignal => {
        const { modelRuntime, model, thinkingLevel } = selection()
        const { session } = await createSession({
          cwd, modelRuntime: withResponseSchema(modelRuntime, schemaModel, responseSchema), model, thinkingLevel, instructions, signal: requestSignal,
          tools: [], customTools, ephemeral: true,
        })
        const adapter = sessionAdapter(session, hooks)
        return { prompt: adapter.prompt, abort: adapter.abort, dispose: adapter.close }
      },
      prompt: (worker, text) => worker.prompt(text),
    }, input)
  }
}
