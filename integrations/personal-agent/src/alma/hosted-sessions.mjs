// Ported from yetone/alma server-go/internal/acpsession/turnguard.go at 64c99d641741b7a63a8d87e7e6c600e29f51a1fa. See ../agent-tasks/ALMA-LICENSE.
// Ported from yetone/alma server-go/internal/acpsession/manager.go at 3bf6b2f674418c2fb5240bb81598e7f439d32ed7. See ../agent-tasks/ALMA-LICENSE.
const DEFAULT_CANCEL_GRACE_MS = 10000
const STOPPED_PROMPT_WAIT_MS = 3000

// TurnGuard.waitCancelled and Manager.GetOrCreate. Include the Durable
// receipt in settlement. A timed-out worker still owns its project.
export async function waitCancelled(turn, timeout = STOPPED_PROMPT_WAIT_MS) {
  let timer
  try {
    return await Promise.race([
      turn.then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), timeout) }),
    ])
  } finally { clearTimeout(timer) }
}

// Guard one prompt, including its steer follow-ups. Dispatching Stop must
// not wait on a provider inside the host's shared control queue.
export class HostedTurnGuard {
  #inflight
  #grace

  constructor(grace = DEFAULT_CANCEL_GRACE_MS) {
    this.#grace = grace || DEFAULT_CANCEL_GRACE_MS
  }

  get hasInflight() { return !!this.#inflight && !this.#inflight.settled }

  get stopping() { return this.#inflight?.stopping }

  cancel() {
    const current = this.#inflight
    if (!current || current.settled || current.stopping) return false
    const { session, requestId } = current
    // Durable abort drains ordinary work. The grace escalates to this
    // conversation's background tasks only, never to another worker.
    current.stopping = Promise.resolve().then(() => {
      if (this.#inflight === current && !current.settled) return session.abort()
    }).catch(() => {})
    if (this.#grace > 0) {
      current.timer = setTimeout(() => {
        Promise.resolve().then(() => {
          if (this.#inflight === current && !current.settled) return session.cancelIgnored?.(requestId)
        }).catch(() => {})
      }, this.#grace)
      current.timer.unref?.()
    }
    return true
  }

  async prompt(session, requestId, signal, execute) {
    if (this.hasInflight) throw Error('Hosted Pi 已有活动请求')
    const current = this.#inflight = { session, requestId, settled: false, stopping: undefined, timer: undefined }
    const stop = () => { if (this.#inflight === current) this.cancel() }
    signal.addEventListener('abort', stop, { once: true })
    try {
      if (signal.aborted) return { text: '', stopReason: 'aborted' }
      return await execute()
    } finally {
      current.settled = true
      signal.removeEventListener('abort', stop)
      clearTimeout(current.timer)
      if (this.#inflight === current) this.#inflight = undefined
    }
  }
}

function available(task, entry) {
  return task?.lifecycle === 'live' && task.activity === 'idle' && !entry.attached && !entry.guard?.hasInflight && !entry.draining
}

// ReapIdle takes a snapshot and checks its owner and last activity again
// immediately before disposal. A Console attachment also pins a session.
// The local host's four-slot hard cap can require one immediate eviction.
export async function reapHostedIdle(live, records, now, ttl, freeSlot, park) {
  const idle = []
  for (const [key, entry] of live) {
    const task = records.get(key)
    if (!available(task, entry)) continue
    idle.push({ key, entry, task, last: task.updatedAt, timer: entry.idleTimer })
  }
  idle.sort((a, b) => a.last.localeCompare(b.last) || a.task.createdAt.localeCompare(b.task.createdAt) || a.key.localeCompare(b.key))
  for (const { key, entry, task, last, timer } of idle) {
    const expired = now - Date.parse(last) >= ttl
    if (!expired && !freeSlot) break
    if (live.get(key) !== entry || records.get(key) !== task || !available(task, entry) || task.updatedAt !== last || entry.idleTimer !== timer) continue
    const parked = await park(task, entry, expired ? 'idle_expired' : 'evicted')
    if (freeSlot) return parked
  }
}

// Manager.ReapIdle and Manager.take release ownership under the lock and
// dispose outside it. Keep the host slot until the worker actually exits.
export function retireHosted(live, key, entry) {
  if (entry.draining) return entry.draining
  const release = () => { if (live.get(key) === entry) live.delete(key) }
  entry.draining = Promise.resolve(entry.guard?.stopping)
    .then(() => entry.hosted.dispose())
    .then(() => {
      // Disposal itself can release a pending prompt.
      if (entry.turn) void entry.turn.then(release)
      else release()
      return true
    }, () => false)
  return entry.draining
}
