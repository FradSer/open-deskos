// Ported from yetone/alma electron/send-dedupe.ts and server-go/internal/threads/idleturn.go
// at 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ../agent-tasks/ALMA-LICENSE.
import { createHash } from 'node:crypto'

const SEND_DEDUPE_TTL_MS = 30 * 60 * 1000
const SEND_DEDUPE_MAX = 5000

// One resident owns one foreground thread. The transport requestId is its
// optimistic id. Keep the admission and a digest, never the text or reply.
export class SendDedupe {
  #taken = new Map()

  constructor(now = Date.now) {
    this.now = now
  }

  #seen(id) {
    const row = this.#taken.get(id)
    if (!row) return
    if (this.now() - row.at > SEND_DEDUPE_TTL_MS) {
      this.#taken.delete(id)
      return
    }
    return row
  }

  #take(id, digest) {
    const now = this.now()
    if (this.#taken.size >= SEND_DEDUPE_MAX) {
      for (const [key, { at }] of this.#taken) {
        if (now - at > SEND_DEDUPE_TTL_MS || this.#taken.size >= SEND_DEDUPE_MAX) this.#taken.delete(key)
        else break
      }
    }
    this.#taken.set(id, { at: now, digest })
  }

  admit({ requestId, text, actionId, replyTo }, host, claimIdle) {
    const digest = createHash('sha256').update(JSON.stringify([
      host?.name, host?.platform, text, actionId, replyTo?.messageId, replyTo?.sourceKey, replyTo?.sourceRevision,
    ])).digest('hex')
    const existing = this.#seen(requestId)
    if (existing) return existing.digest === digest
    // Admission is synchronous. A rejected claim writes no receipt here and
    // may be retried. An accepted turn can perform work even if it later fails.
    if (!claimIdle()) return false
    this.#take(requestId, digest)
    return true
  }
}
