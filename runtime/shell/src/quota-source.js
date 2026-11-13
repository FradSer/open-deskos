'use strict'

function createQuotaSource({ read, signal, now = Date.now, onUpdate = () => {} } = {}) {
  if (typeof read !== 'function') throw TypeError('Quota source requires a read operation')
  const controller = new AbortController()
  let pending = null
  let snapshot
  let updatedAt = -Infinity
  const unavailable = () => ({ state: 'unavailable', reason: 'Quota source stopped' })
  const abort = () => controller.abort()
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  return {
    async read({ force = false } = {}) {
      if (controller.signal.aborted) return unavailable()
      if (pending) return pending
      if (!force && now() - updatedAt < 60000) return snapshot
      const operation = Promise.resolve().then(async () => {
        if (controller.signal.aborted) return unavailable()
        try {
          const value = await read({ signal: controller.signal })
          if (controller.signal.aborted) return unavailable()
          snapshot = value
          updatedAt = now()
          try { onUpdate() } catch { /* Notifications cannot discard a provider measurement. */ }
          return value
        } catch (error) {
          if (controller.signal.aborted) return unavailable()
          updatedAt = -Infinity
          throw error
        }
      }).finally(() => { if (pending === operation) pending = null })
      pending = operation
      return operation
    },
    async stop() {
      abort()
      signal?.removeEventListener('abort', abort)
      await Promise.allSettled(pending ? [pending] : [])
    },
  }
}

module.exports = { createQuotaSource }
