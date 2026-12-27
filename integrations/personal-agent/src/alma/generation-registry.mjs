// Ported from yetone/alma server-go/internal/genreg/{genreg,create,retake,end}.go
// at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ../agent-tasks/ALMA-LICENSE.
// ClaimIdle is the only admission here. The resident and the executor share
// one event loop, so Reserve, Create, GoOwnGen and Release form one operation.
const GO_GID_BASE = 2 ** 40

export class GenerationRegistry {
  #running = new Map()
  #claims = new Map()
  #claimOf = new Map()
  #retaken = new Map()
  #minted = 0

  busy(threadId) {
    return this.#running.has(threadId) || this.#claims.has(threadId)
  }

  claimIdle(threadId, claimId) {
    if (!threadId || !claimId || this.busy(threadId) || this.#claimOf.has(claimId)) return false
    this.#claims.set(threadId, claimId)
    this.#claimOf.set(claimId, threadId)
    return true
  }

  release(claimId) {
    const threadId = this.#claimOf.get(claimId)
    if (!threadId) return false
    this.#claimOf.delete(claimId)
    this.#claims.delete(threadId)
    return true
  }

  own(threadId, claimId, turnId) {
    if (!threadId || !claimId || !turnId || this.#claims.get(threadId) !== claimId) return
    const generation = Object.freeze({ threadId, turnId, gid: GO_GID_BASE + ++this.#minted })
    this.#running.set(threadId, generation)
    this.release(claimId)
    return generation
  }

  current(threadId) {
    return this.#running.get(threadId)
  }

  isCurrent(generation) {
    return !!generation && this.current(generation.threadId) === generation
  }

  retake(threadId, oldTurn, newTurn) {
    const held = this.current(threadId)
    if (!newTurn || !held || held.turnId !== oldTurn || oldTurn === newTurn) return
    const attempts = this.#retaken.get(threadId) ?? new Map()
    if (attempts.has(newTurn)) return
    const next = Object.freeze({ ...held, turnId: newTurn })
    this.#running.set(threadId, next)
    attempts.set(oldTurn, newTurn)
    this.#retaken.set(threadId, attempts)
    return next
  }

  // EndGoTurn compares the turn before deleting. Check the generation too
  // when an external request ID can reappear on a later attempt.
  end(threadId, turnId, gid = undefined) {
    const held = this.current(threadId)
    const attempts = this.#retaken.get(threadId)
    while (attempts?.has(turnId)) turnId = attempts.get(turnId)
    if (!held || held.turnId !== turnId || (gid !== undefined && held.gid !== gid)) return false
    this.#retaken.delete(threadId)
    return this.#running.delete(threadId)
  }
}
