// Ported from yetone/alma server-go/internal/genreg/genreg.go at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ../agent-tasks/ALMA-LICENSE.
// Ported from yetone/alma server-go/internal/threads/localsteer.go at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ../agent-tasks/ALMA-LICENSE.
// Ported from yetone/alma server-go/internal/turns/settle.go at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ../agent-tasks/ALMA-LICENSE.
import { randomUUID } from 'node:crypto'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { ConversationIdle } from '@earendil-works/pi-durable'

// SteerAppend, SteerSnapshot and SteerTake keep IDs paired with their
// admissions. Durable owns the actual input bytes and their delivery order.
class SteeringQueue {
  #pending = new Map()
  #last = Promise.resolve()

  append(id, send) {
    // A send cannot overtake an earlier late steer's idle claim. Wait for
    // admission only. Waiting for the answer here would block live steering.
    const admission = this.#last.then(send)
    this.#last = admission.catch(() => undefined)
    this.#pending.set(id, this.#last)
    return admission
  }

  snapshot() { return [...this.#pending] }
  take(ids) { for (const id of ids) this.#pending.delete(id) }
  clear() { this.#pending.clear() }
  get size() { return this.#pending.size }
}

/** One thread in the host registry. A late follow-up has its own generation,
 * but retains the outer task receipt until all accepted inputs settle. */
export class HostedSteering {
  #registry
  #threadId
  #runtime
  #answer
  #sync
  #turn

  constructor({ registry, threadId, runtime, answer, sync }) {
    this.#registry = registry
    this.#threadId = threadId
    this.#runtime = runtime
    this.#answer = answer
    this.#sync = sync
  }

  get busy() { return !!this.#turn }

  current() {
    const turn = this.#turn
    if (turn && !turn.aborted && this.#registry.isCurrent(turn.generation)) return turn
  }

  #claim(requestId) {
    const claim = randomUUID()
    if (!this.#registry.claimIdle(this.#threadId, claim)) throw Error('Hosted Pi 已有活动请求')
    const generation = this.#registry.own(this.#threadId, claim, requestId)
    if (!generation) {
      this.#registry.release(claim)
      throw Error('Hosted Pi 请求已结束')
    }
    return generation
  }

  #end(generation) {
    if (!this.#registry.isCurrent(generation)) return false
    return this.#registry.end(generation.threadId, generation.turnId, generation.gid)
  }

  async prompt(text, requestId) {
    if (this.#turn) throw Error('流式提示需要 delivery behavior')
    const generation = this.#claim(requestId)
    let finish
    const turn = this.#turn = { generation, requests: new Set([requestId]), aborted: false, queue: new SteeringQueue(),
      finished: new Promise(resolve => { finish = resolve }) }
    try {
      const initial = await this.#runtime.submit(text, { requestId })
      let answer = await this.#answer(this.#runtime, initial)
      do {
        const snapshot = turn.queue.snapshot()
        for (const [, pending] of snapshot) {
          const submission = await pending
          if (!submission || turn.aborted) continue
          const result = await this.#answer(this.#runtime, submission)
          if (result.id == null || answer.id == null || result.id > answer.id) answer = result
        }
        turn.queue.take(snapshot.map(([id]) => id))
        // Draining committed events can itself admit a final steer. Keep it
        // with this owner before releasing the generation and its task slot.
        await this.#sync()
      } while (turn.queue.size && this.current() === turn)
      return this.current() === turn ? answer : { text: '', stopReason: 'aborted' }
    } finally {
      turn.queue.clear()
      this.#end(turn.generation)
      if (this.#turn === turn) this.#turn = undefined
      finish()
    }
  }

  async deliver(text, whenBusy, requestId) {
    const turn = this.current()
    if (!turn) throw Error('Hosted Pi 当前没有活动请求')
    if (!['steer', 'followUp'].includes(whenBusy)) throw Error('流式提示需要 delivery behavior')
    if (turn.requests.has(requestId)) throw Error('Hosted Pi 已接收该请求')
    turn.requests.add(requestId)
    try {
      await turn.queue.append(requestId, () => this.#queueLocalSteer(turn, text, whenBusy, requestId))
    } catch {
      turn.requests.delete(requestId)
      throw Error('Hosted Pi 当前请求无法接收提示')
    }
  }

  async #queueLocalSteer(turn, text, whenBusy, requestId) {
    if (this.current() !== turn) throw Error('Hosted Pi 请求已结束')
    try {
      return await this.#runtime.conversation.submit({ type: 'input', content: text, requestId, whenBusy, whenIdle: 'reject' }, BACKGROUND_CONTEXT)
    } catch (error) {
      // Alma's settle + localFollowUp. Only ConversationIdle proves Pi never
      // placed this input. A transport error does not authorize a retry.
      const takenOver = !this.#registry.isCurrent(turn.generation)
      const followUp = !turn.aborted && !takenOver && turn.queue.size > 0
      if (!(error instanceof ConversationIdle) || !followUp || !this.#end(turn.generation)) throw error
      turn.generation = this.#claim(requestId)
      return this.#runtime.submit(text, { requestId, whenBusy: 'reject' })
    }
  }

  async abort() {
    const turn = this.#turn
    if (!turn) return
    if (!turn.aborted) {
      turn.aborted = true
      turn.queue.clear()
      if (this.#registry.isCurrent(turn.generation)) await this.#runtime.abort()
    }
    await turn.finished
  }

  async cancelIgnored(requestId) {
    const turn = this.#turn
    if (!turn?.aborted || !turn.requests.has(requestId) || !this.#registry.isCurrent(turn.generation)) return
    await this.#runtime.conversation.abort(BACKGROUND_CONTEXT, { background: true })
  }
}
