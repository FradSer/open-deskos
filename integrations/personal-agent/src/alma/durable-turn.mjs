// Pi Durable binding for the turn guards ported from Alma. See turn-guards.mjs.
import { addAbortListener } from 'node:events'
import { defineExtension, GenerationTask, hook, ToolTask } from '@earendil-works/pi-durable'
import { createRepeatedToolCallGuard, createStreamGuard } from './turn-guards.mjs'
import { checkFinalAnswer, holdSelectionDraft } from './assistant-output.mjs'
import { projectModelMethods } from '../durable-model.mjs'

// Providers can ignore abort, even after their last event. End both waits
// locally and keep a rejection handler on the abandoned provider promise.
async function untilCancelled(signal, read) {
  signal.throwIfAborted()
  let listener
  const aborted = new Promise((_, reject) => {
    listener = addAbortListener(signal, () => reject(signal.reason))
  })
  try {
    const value = await Promise.race([read(), aborted])
    signal.throwIfAborted()
    return value
  } finally { listener[Symbol.dispose]() }
}

// A per-call controller closes the provider even if the upstream iterator
// does not implement return(). The owner's signal remains authoritative.
function guardedStream(source, model, context, options) {
  const stop = new AbortController()
  const signal = options?.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal
  const stream = source.streamSimple(model, context, { ...options, signal })
  const check = createStreamGuard()
  return {
    async *[Symbol.asyncIterator]() {
      const iterator = stream[Symbol.asyncIterator]()
      let done = false
      try {
        while (true) {
          const step = await untilCancelled(signal, () => iterator.next())
          if (step.done) { done = true; return }
          const event = step.value
          const failure = check(event)
          if (failure) throw Error(failure)
          if (event.partial) {
            if (holdSelectionDraft(event.partial)) continue
            // A provider may reuse its array after a deferred live commit.
            const content = event.partial.content.map(part => ({ ...part }))
            yield { ...event, partial: { ...event.partial, content } }
          } else if (event.type === 'done') {
            yield { ...event, message: checkFinalAnswer(event.message) }
          } else yield event
        }
      } finally {
        if (!done) {
          stop.abort()
          void Promise.resolve().then(() => iterator.return?.()).catch(() => {})
        }
      }
    },
    result: async () => checkFinalAnswer(await untilCancelled(signal, () => stream.result())),
  }
}

/** The host opens one root conversation per Harness. Never count history
 * loaded from disk, nested calls, or a tool from a different generation.
 * @param {import('@earendil-works/pi-durable').HarnessOptions['models']} models */
export function guardDurableTurn(models) {
  let repeated = createRepeatedToolCallGuard()
  let failure
  const extension = defineExtension({ name: 'odk.alma-turn', hooks: [
    hook(ToolTask, {
      beforeTool() { return failure ? { block: failure } : undefined },
      afterTool(call, result, api) {
        failure ??= repeated(call, result, api.taskId)
        return undefined
      },
    }),
    hook(GenerationTask, {
      onRunEnd() {
        failure = undefined
        repeated = createRepeatedToolCallGuard()
      },
    }),
  ] })
  function wrap(source) {
    function stream(model, context, options) {
      if (failure) throw Error(failure)
      return guardedStream(source, model, context, options)
    }
    return projectModelMethods(source, key => key === 'streamSimple' ? stream : undefined)
  }
  return { extension, models: typeof models === 'function' ? () => wrap(models()) : wrap(models) }
}
