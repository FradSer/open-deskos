// Ported from yetone/alma electron/tools/{task,taskOutput,foregroundTaskPromotion}.ts
// at 3bf6b2f674418c2fb5240bb81598e7f439d32ed7. See ../agent-tasks/ALMA-LICENSE.
import { addAbortListener } from 'node:events'
import { ACTIVE, privateTaskHistory } from '../agent-tasks/records.mjs'

// Bind privacy to the exact snapshot. A resume can change the stored task
// before the tool returns, and public snapshots must not carry host flags.
const privateAnswers = new WeakSet()

export function taskSnapshot(task) {
  const snapshot = structuredClone(task)
  if (task.state === 'finished' && privateTaskHistory(task)) privateAnswers.add(snapshot)
  delete snapshot.privateData
  return snapshot
}

export function taskOutputDetails(value) {
  return privateAnswers.has(value) ? { privateData: true } : {}
}

// Alma TaskOutput returns the current run, never the full scheduler record.
// Keep the DeskOS turn, identity revision and verification status for follow-up.
export function taskMetadata({ taskId, turn, state, identity, verification, learning, createdAt, updatedAt, startedAt, lastActivityAt }) {
  return { taskId, turn, state, identity, verification: { status: verification.status }, learning, createdAt, updatedAt,
    ...(startedAt === undefined ? {} : { startedAt, lastActivityAt }) }
}

function result(task) {
  const value = { ...taskMetadata(task), response: task.state === 'finished' ? task.response : '' }
  if (privateAnswers.has(task)) privateAnswers.add(value)
  return value
}

// Task waits for this execution. Only a separate TaskOutput read has a timer.
export function taskRun(runtime, task, background, signal) {
  return background ? result(task) : waitForTurn(runtime, task, signal)
}

export function taskOutput(runtime, task, { block = true, timeout = 30000 } = {}, signal = undefined) {
  return block && timeout ? waitForTurn(runtime, task, signal, timeout) : result(task)
}

// Releasing a wait cannot start or stop a child. Explicit Stop belongs to
// the thread controller, which also knows about background assignments.
async function waitForTurn(runtime, task, signal, timeout = undefined) {
  signal?.throwIfAborted()
  if (!ACTIVE.has(task.state)) return result(task)
  let timer, listener
  const release = new Promise((resolve, reject) => {
    if (signal) listener = addAbortListener(signal, () => reject(signal.reason))
    if (timeout !== undefined) timer = setTimeout(resolve, timeout)
  })
  try {
    await Promise.race([runtime.wait(task.taskId), release])
    signal?.throwIfAborted()
    const current = runtime.status(task.taskId)
    if (current.turn !== task.turn) throw Error('Agent task turn changed during the wait')
    return result(current)
  } finally {
    clearTimeout(timer)
    listener?.[Symbol.dispose]()
  }
}
