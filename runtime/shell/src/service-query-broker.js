'use strict'

const { READING_ID, MAX_READING_BYTES } = require('./odk-data-registry')

const SERVICE_ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const REVISION = /^[a-f0-9]{64}$/
const GENERATION = /^[A-Za-z0-9_-]{1,128}$/
const MAX_GRANTS = 64
const MAX_READINGS = 16
const MAX_CONCURRENT = 16
const MAX_SERVICE_CONCURRENT = 2
const MAX_REQUESTS_PER_MINUTE = 120
const SAFE_ERRORS = new Set(['unknown-reading', 'reading-too-large', 'reading-unavailable', 'invalid-reading-id'])
const READING_FIELDS = new Set(['id', 'label', 'kind', 'state', 'value', 'updatedAt', 'measuredAt', 'asOf', 'untrusted', 'provenance'])
const failure = error => ({ ok: false, error })
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))

function cloneReading(result, readingId) {
  if (!plain(result)) return failure('reading-unavailable')
  if (result.ok !== true) return failure(SAFE_ERRORS.has(result.error) ? result.error : 'reading-unavailable')
  const reading = result.reading
  if (!plain(reading) || reading.id !== readingId || typeof reading.state !== 'string' || !reading.state
    || Object.keys(reading).some(key => !READING_FIELDS.has(key))) return failure('invalid-reading')
  let nodes = 0
  const inspect = (value, depth) => {
    if (++nodes > 8192 || depth > 16) throw Error('invalid-reading')
    if (value === null || typeof value === 'boolean') return
    if (typeof value === 'number' && Number.isFinite(value)) return
    if (typeof value === 'string') {
      if (Buffer.byteLength(value) > MAX_READING_BYTES) throw Error('reading-too-large')
      return
    }
    if (!Array.isArray(value) && !plain(value)) throw Error('invalid-reading')
    if (Array.isArray(value) && Object.keys(value).length !== value.length) throw Error('invalid-reading')
    for (const child of Object.values(value)) inspect(child, depth + 1)
  }
  try {
    inspect(reading, 0)
    const encoded = JSON.stringify({ ok: true, reading })
    if (Buffer.byteLength(encoded) > MAX_READING_BYTES) return failure('reading-too-large')
    return JSON.parse(encoded)
  } catch (error) {
    return failure(error?.message === 'reading-too-large' ? 'reading-too-large' : 'invalid-reading')
  }
}

/** Host-owned capabilities expose existing registry reads, never raw provider access. */
function createServiceQueryBroker({ registry, now = Date.now, timeoutMs = 1000 } = {}) {
  if (typeof registry?.read !== 'function' || typeof now !== 'function' || !Number.isSafeInteger(timeoutMs)
    || timeoutMs < 1 || timeoutMs > 10000) throw Error('invalid-query-broker')
  const capabilities = new WeakMap()
  const active = new Map()
  let stopped = false
  let running = 0
  const current = record => !stopped && record && active.get(record.serviceId) === record && !record.revoked
  const clock = () => {
    const value = now()
    if (!Number.isFinite(value) || value < 0) throw Error('broker-clock-unavailable')
    return value
  }

  function retire(record) {
    if (!record || record.revoked) return false
    record.revoked = true
    if (active.get(record.serviceId) === record) active.delete(record.serviceId)
    for (const cancel of record.pending) cancel({ kind: 'revoked' })
    record.pending.clear()
    return true
  }

  return {
    grant(value) {
      if (stopped) throw Error('broker-closed')
      if (!plain(value) || Object.keys(value).sort().join(',') !== 'generation,readings,revision,serviceId'
        || typeof value.serviceId !== 'string' || value.serviceId.length > 64 || !SERVICE_ID.test(value.serviceId)
        || typeof value.revision !== 'string' || !REVISION.test(value.revision)
        || typeof value.generation !== 'string' || !GENERATION.test(value.generation)
        || !Array.isArray(value.readings) || value.readings.length < 1 || value.readings.length > MAX_READINGS
        || new Set(value.readings).size !== value.readings.length
        || value.readings.some(id => typeof id !== 'string' || !READING_ID.test(id))) throw Error('invalid-query-grant')
      if (!active.has(value.serviceId) && active.size >= MAX_GRANTS) throw Error('query-grants-full')
      const record = { serviceId: value.serviceId, revision: value.revision, generation: value.generation,
        readings: new Set(value.readings), pending: new Set(), running: 0, requests: 0, windowStart: clock(), revoked: false }
      retire(active.get(value.serviceId))
      const capability = Object.freeze({ serviceId: record.serviceId, revision: record.revision, generation: record.generation })
      capabilities.set(capability, record)
      active.set(record.serviceId, record)
      return capability
    },
    async read(capability, request) {
      const record = capabilities.get(capability)
      if (!current(record)) return failure('capability-revoked')
      const readingId = plain(request) ? request.readingId : undefined
      if (!plain(request) || Object.keys(request).sort().join(',') !== 'operation,readingId'
        || request.operation !== 'read' || typeof readingId !== 'string' || !record.readings.has(readingId)) {
        return failure('read-not-granted')
      }
      let timestamp
      try { timestamp = clock() } catch { return failure('broker-unavailable') }
      if (timestamp - record.windowStart >= 60000) { record.windowStart = timestamp; record.requests = 0 }
      if (record.requests >= MAX_REQUESTS_PER_MINUTE) return failure('rate-limited')
      record.requests++
      if (running >= MAX_CONCURRENT || record.running >= MAX_SERVICE_CONCURRENT) return failure('broker-busy')
      running++
      record.running++
      let source
      try { source = Promise.resolve(registry.read(readingId)) } catch { source = Promise.reject(Error('reading-unavailable')) }
      const observed = source.then(value => ({ kind: 'result', value }), () => ({ kind: 'error' }))
      // A timeout releases the caller, not the source's resource reservation.
      void observed.then(() => { running--; record.running-- })
      let timer, cancel
      const revoked = new Promise(resolve => { cancel = resolve; record.pending.add(resolve) })
      if (!current(record)) cancel({ kind: 'revoked' })
      const deadline = new Promise(resolve => { timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs) })
      let outcome
      try { outcome = await Promise.race([observed, revoked, deadline]) }
      finally { clearTimeout(timer); record.pending.delete(cancel) }
      if (!current(record) || outcome.kind === 'revoked') return failure('capability-revoked')
      if (outcome.kind === 'timeout') return failure('reading-timeout')
      if (outcome.kind === 'error') return failure('reading-unavailable')
      const result = cloneReading(outcome.value, readingId)
      return current(record) ? result : failure('capability-revoked')
    },
    revoke(capability) {
      return retire(capabilities.get(capability))
    },
    close() {
      stopped = true
      for (const record of active.values()) retire(record)
      active.clear()
    },
  }
}

module.exports = { createServiceQueryBroker }
