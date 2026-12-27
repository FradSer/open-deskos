import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { Harness, createRegistry, defineExtension, defineTask } from '@earendil-works/pi-durable'
import { openPrivateDurableStorage } from '../durable-storage.mjs'
import { privateDirectory } from './records.mjs'

// Persist only the reference to a turn. A task never inherits the authority of a
// later request, even when an OS restart interrupts a provider or tool call.
export async function openBotScheduler(directory) {
  privateDirectory(directory)
  const workers = new Map()
  const turn = defineTask({
    name: 'odk.bot-turn', version: 1,
    initial: () => ({ phase: 'execute' }),
    phases: {
      async execute(task, runtime, ctx) {
        const dispatch = workers.get(task.input.requestId)
        if (!dispatch || dispatch.started || dispatch.signal.aborted) {
          await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx)
          return
        }
        dispatch.started = true
        let status
        try { status = await dispatch.run(runtime.signal) }
        catch { status = 'failed' }
        // Pi persists a thrown exception. Never copy a provider or teardown
        // error into this journal, which must contain only task metadata.
        if (dispatch.signal.aborted || runtime.signal.aborted || status === 'cancelled') {
          await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx)
        } else if (status === 'finished') {
          await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), ctx)
        } else {
          await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'failed', error: { message: 'Bot turn failed' } } }), ctx)
        }
      },
    },
    async abort(_task, runtime, ctx) {
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx)
    },
  })
  const registry = createRegistry()
  registry.install(defineExtension({ name: 'odk.bots', tasks: [turn] }))
  const storage = await openPrivateDurableStorage(directory, context)
  let harness
  try {
    // Only the individual bot conversation has a model and a tool catalog.
    harness = await Harness.open(storage, { registry, models: () => { throw Error('No model in the bot scheduler') } }, context)
    const root = await harness.root(context)
    harness.resume()
    await harness.waitForIdle(context)
    return {
      async schedule(requestId, signal, run) {
        if (workers.has(requestId)) throw Error('Bot turn already admitted')
        workers.set(requestId, { run, signal, started: false })
        let cancel
        try {
          const id = await root.commit(tx => tx.createTask(turn, { requestId }, {
            ownership: { kind: 'conversation' }, abandonOnRestart: true,
          }), context)
          cancel = () => { void harness.abortTask(id, context).catch(() => {}) }
          if (signal.aborted) cancel()
          else signal.addEventListener('abort', cancel, { once: true })
          const { state } = await harness.waitForTask(id, context)
          return state.outcome.status === 'completed' ? 'finished'
            : state.outcome.status === 'aborted' ? 'cancelled' : 'failed'
        } finally {
          if (cancel) signal.removeEventListener('abort', cancel)
          workers.delete(requestId)
        }
      },
      close: () => harness.close(context),
    }
  } catch (error) {
    if (harness) await harness.close(context)
    else await storage.close(context)
    throw error
  }
}
