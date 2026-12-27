// Ported from yetone/alma electron/tools/subagentControl.ts and server-go/internal/turns/subagent_control.go
// at 3bf6b2f674418c2fb5240bb81598e7f439d32ed7. See ../agent-tasks/ALMA-LICENSE.
export const SUBAGENT_STEER_PREFIX =
  'A new message for you, sent while you were working on this task (from the agent that started you, or the user). Take it into account from here on; it does not end the task:\n\n'

const MAX_PENDING = 8
const MAX_PENDING_BYTES = 8192

// One registry per resident. A task handle survives resume, so bind every
// callback to the live object, and every sender to the exact delegated turn.
export class SubagentControl {
  #lives = new Map()

  get size() { return this.#lives.size }
  get(key) { return this.#lives.get(key) }
  values() { return this.#lives.values() }

  beginSubagentRun(key, { kind, turn, identityId, privateUpdate }) {
    if (!key || this.#lives.has(key)) throw Error('Agent task is already active')
    const controller = new AbortController()
    const now = new Date().toISOString()
    const live = { key, kind, turn, identityId, privateUpdate, controller, signal: controller.signal,
      startedAt: now, lastActivityAt: now, pending: [], phase: 'starting', worker: undefined,
      done: undefined, draft: undefined, timer: undefined }
    this.#lives.set(key, live)
    return live
  }

  // Pi supplies the parent task's signal only once the scheduler dispatches.
  bindExecution(live, parent) {
    const signal = live.signal = AbortSignal.any([parent, live.controller.signal])
    signal.throwIfAborted()
    signal.addEventListener('abort', () => {
      live.pending = []
      if (this.get(live.key) !== live || live.phase !== 'running') return
      void Promise.resolve().then(() => live.worker.abort()).catch(() => {})
    }, { once: true })
    return signal
  }

  working(live) {
    return live?.phase === 'running' && !live.signal.aborted && this.get(live.key) === live
  }

  touchSubagentActivity(live) {
    if (!this.working(live)) return
    const at = new Date().toISOString()
    if (at > live.lastActivityAt) live.lastActivityAt = at
  }

  liveSubagentMeta(taskId, turn) {
    const live = this.get(taskId)
    if (live?.kind !== 'delegated' || live.turn !== turn) return
    return { startedAt: live.startedAt, lastActivityAt: live.lastActivityAt }
  }

  sendToSubagent(taskId, turn, text) {
    const live = this.get(taskId)
    if (live?.kind !== 'delegated' || live.turn !== turn || !this.working(live)) throw Error('Agent task turn is not running')
    if (live.pending.length >= MAX_PENDING || live.pending.reduce((size, item) => size + Buffer.byteLength(item),
      Buffer.byteLength(text)) > MAX_PENDING_BYTES) throw Error('Agent task steer capacity reached')
    live.pending.push(text)
    return { taskId, turn, state: 'queued' }
  }

  // Swap once before mapping. The Pi request adapter appends these as user
  // messages after complete tool results, never by a saved history index.
  applySubagentSteers(live) {
    if (live.kind !== 'delegated' || !this.working(live) || !live.pending.length) return []
    const pending = live.pending
    live.pending = []
    return pending.map(text => SUBAGENT_STEER_PREFIX + text)
  }

  stopSubagent(live) {
    if (!live || this.get(live.key) !== live || live.phase === 'settled' || live.signal.aborted) return false
    live.pending = []
    live.controller.abort(new DOMException('Stopped by request', 'AbortError'))
    return true
  }

  // One resident owns one parent conversation. Take the snapshot before
  // invoking abort callbacks, which can synchronously admit another run.
  stopThreadSubagents() {
    const runs = [...this.#lives.values()].filter(live => live.kind === 'delegated')
    return runs.filter(live => this.stopSubagent(live)).map(live => live.key).sort()
  }

  // Cleanup holds the slot. Only pending or running prompts still accept Stop.
  settlePrompt(live) {
    live.phase = 'settled'
    live.pending = []
  }

  endSubagentRun(live) {
    this.settlePrompt(live)
    if (this.get(live.key) !== live) return false
    return this.#lives.delete(live.key)
  }
}
