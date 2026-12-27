import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import { createRegistry, defineExtension, defineTask, Harness, MemoryStorage } from '@earendil-works/pi-durable'

// Only a fixed task name, its state and a generic outcome enter Pi storage.
// The recording, question, result and provider failures stay in this invocation.
/**
 * @template T
 * @param {{name: 'odk.jev-classifier'|'odk.transcription'|'odk.tool-analysis', signal?: AbortSignal, models?: import('@earendil-works/pi-ai').Models}} options
 * @param {(signal: AbortSignal, models?: import('@earendil-works/pi-ai').Models) => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function runPrivateTask({ name, signal, models }, run) {
  signal?.throwIfAborted()
  const context = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT
  let answer, failure
  const task = defineTask({
    name, version: 1, initial: () => ({ phase: 'request' }),
    phases: {
      async request(_task, invocation, ctx) {
        const active = signal ? AbortSignal.any([signal, invocation.signal]) : invocation.signal
        try {
          active.throwIfAborted()
          answer = await run(active, models && invocation.models)
          active.throwIfAborted()
        } catch (error) {
          failure = error
          if (active.aborted) return invocation.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx)
          return invocation.commit(() => ({ status: 'terminal', outcome: {
            status: 'failed', error: { message: 'Private request failed' },
          } }), ctx)
        }
        await invocation.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), ctx)
      },
    },
    abort: (_task, invocation, ctx) =>
      invocation.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx),
  })
  const registry = createRegistry()
  registry.install(defineExtension({ name: 'odk.private-request', tasks: [task] }))
  const harness = await Harness.open(new MemoryStorage(), {
    registry, models: models ?? (() => { throw Error('This task has no model') }),
  }, context)
  try {
    const root = await harness.root(context)
    const id = await root.commit(tx => tx.createTask(task, null, {
      ownership: { kind: 'conversation' }, abandonOnRestart: true,
    }), context)
    const { state: { outcome } } = await harness.waitForTask(id, context)
    signal?.throwIfAborted()
    if (outcome.status !== 'completed') throw failure ?? Error('Private request interrupted')
    return answer
  } finally {
    await harness.close(BACKGROUND_CONTEXT)
  }
}
