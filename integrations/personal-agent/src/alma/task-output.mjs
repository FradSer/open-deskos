// Ported from yetone/alma electron/tools/{task,taskOutput,agentExecutor}.ts
// at 64c99d641741b7a63a8d87e7e6c600e29f51a1fa. See ../agent-tasks/ALMA-LICENSE.
import { setTimeout as delay } from 'node:timers/promises'
import { ACTIVE } from '../agent-tasks/records.mjs'

// Alma TaskOutput returns the current run, never the full scheduler record.
// Keep the DeskOS turn, identity revision and verification status for follow-up.
export function taskMetadata({ taskId, turn, state, identity, verification, learning, createdAt, updatedAt, startedAt, lastActivityAt }) {
  return { taskId, turn, state, identity, verification: { status: verification.status }, learning, createdAt, updatedAt,
    ...(startedAt === undefined ? {} : { startedAt, lastActivityAt }) }
}

function result(task) {
  return { ...taskMetadata(task), response: task.state === 'finished' ? task.response : '' }
}

// The scheduler already owns the child. A foreground wait owns only its
// timer. Expiry or a cancelled parent must never rerun or kill that child.
export async function taskOutput(runtime, task, { block = true, timeout = 30000 } = {}, signal = undefined) {
  signal?.throwIfAborted()
  if (!block || !timeout || !ACTIVE.has(task.state)) return result(task)
  const timer = new AbortController()
  const waiting = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal
  try {
    await Promise.race([runtime.wait(task.taskId), delay(timeout, undefined, { signal: waiting })])
    waiting.throwIfAborted()
    const current = runtime.status(task.taskId)
    if (current.turn !== task.turn) throw Error('Agent task turn changed during the wait')
    return result(current)
  } finally { timer.abort() }
}
