// Ported from yetone/alma 3bf6b2f674418c2fb5240bb81598e7f439d32ed7
// server-go/internal/heartbeat/{heartbeat.go startTimer/tick, g36_tick.go goTick/isHeartbeatOK}
// and threadbriefs/pipeline.go Wait, schedule, enqueue, drain and runBriefJob.
// See ../agent-tasks/ALMA-LICENSE. Each resident service owns one queue.
const MAX_QUEUE = 64
const MAX_TIMER_DELAY = 2 ** 31 - 1

// A generation belongs to its trigger and source set. A second heartbeat joins
// the active one, but a different due check must still run after it finishes.
export class AlmaBriefPipeline {
  #queue = new Map()
  #pending = new Map()
  #active
  #timer
  #closed = false

  get current() { return this.#active?.promise }

  // Capture work already admitted. A future timer or a push deferred until
  // the caller's turn ends must not block that turn's read.
  async wait() {
    await Promise.all([this.current, ...Array.from(this.#queue.values(), job => job.promise)])
  }

  startTimer(interval, tick) {
    if (this.#closed || this.#timer) return
    this.#timer = setInterval(tick, interval)
    tick()
  }

  // The first notification sets the wake time. Continuous updates cannot
  // postpone it by repeatedly restarting the debounce timer.
  schedule(key, delay, wake) {
    if (this.#closed || this.#pending.has(key)) return
    this.#pending.set(key, setTimeout(() => {
      this.#pending.delete(key)
      if (!this.#closed) wake()
    }, delay))
  }

  cancel(key) {
    clearTimeout(this.#pending.get(key))
    this.#pending.delete(key)
  }

  // server-go/internal/cron/schedule.go setLongTimeout. Recalculate remaining
  // wall time between native timers. A visible expiry also needs a wake on resume.
  scheduleAt(key, dueAt, now, wake, visibleExpiry) {
    const limit = visibleExpiry ? 1000 : MAX_TIMER_DELAY
    const arm = () => {
      const remaining = dueAt - now()
      this.schedule(key, Math.min(limit, Math.max(100, remaining)), () => {
        if (now() < dueAt) arm()
        else wake()
      })
    }
    arm()
  }

  enqueue(key, eligible, run) {
    if (this.#closed || !eligible()) return Promise.resolve()
    if (this.#active?.key === key) return this.#active.promise
    const queued = this.#queue.get(key)
    if (queued) return queued.promise
    let resolve, reject
    const promise = new Promise((done, fail) => { resolve = done; reject = fail })
    const job = { key, eligible, run, promise, resolve, reject }
    this.#queue.set(key, job)
    if (this.#queue.size > MAX_QUEUE) {
      const oldest = this.#queue.values().next().value
      this.#queue.delete(oldest.key)
      oldest.resolve()
    }
    if (!this.#active) void this.#drain()
    return job.promise
  }

  async #drain() {
    while (this.#queue.size) {
      const job = this.#queue.values().next().value
      this.#queue.delete(job.key)
      // Install ownership before any source callback can synchronously reenter.
      this.#active = job
      try {
        if (job.eligible()) await job.run()
        job.resolve()
      } catch (error) {
        job.reject(error)
      } finally {
        this.#active = undefined
      }
    }
  }

  close() {
    this.#closed = true
    clearInterval(this.#timer)
    for (const timer of this.#pending.values()) clearTimeout(timer)
    this.#pending.clear()
    for (const job of this.#queue.values()) job.resolve()
    this.#queue.clear()
  }
}

export function isHeartbeatOK(text) {
  const reply = text.trim().replace(/\s+/g, ' ').replace(/[a-z]/g, letter => letter.toUpperCase())
  return reply.startsWith('HEARTBEAT_OK') || reply.endsWith('HEARTBEAT_OK')
}
