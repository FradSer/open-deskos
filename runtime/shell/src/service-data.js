'use strict'

const { randomUUID } = require('node:crypto')
const { parseHome, READING_ID, MAX_READING_BYTES } = require('./odk-data-registry')
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))
const exact = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key))
const bytes = value => Buffer.byteLength(JSON.stringify(value) || '')

function parseServiceSchema(input) {
  if (bytes(input) > 8192) throw Error('invalid-service-schema')
  let nodes = 0
  function parse(schema, depth) {
    if (++nodes > 128 || depth > 4 || !object(schema)) throw Error('invalid-service-schema')
    if (['number', 'boolean'].includes(schema.type) && exact(schema, ['type'])) return { type: schema.type }
    if (schema.type === 'string' && exact(schema, ['type', 'maxLength']) && Number.isInteger(schema.maxLength) && schema.maxLength >= 1 && schema.maxLength <= 4096) return { type: 'string', maxLength: schema.maxLength }
    if (schema.type === 'array' && exact(schema, ['type', 'maxItems', 'items']) && Number.isInteger(schema.maxItems) && schema.maxItems >= 1 && schema.maxItems <= 128) return { type: 'array', maxItems: schema.maxItems, items: parse(schema.items, depth + 1) }
    if (schema.type === 'object' && exact(schema, ['type', 'properties']) && object(schema.properties) && Object.keys(schema.properties).length <= 32) {
      const properties = {}
      for (const [key, value] of Object.entries(schema.properties)) {
        if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(key) || forbidden.has(key)) throw Error('invalid-service-schema')
        properties[key] = parse(value, depth + 1)
      }
      return { type: 'object', properties }
    }
    throw Error('invalid-service-schema')
  }
  const schema = parse(input, 0)
  if (schema.type !== 'object') throw Error('invalid-service-schema')
  return schema
}

function matches(schema, value) {
  if (schema.type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (schema.type === 'boolean') return typeof value === 'boolean'
  if (schema.type === 'string') return typeof value === 'string' && Buffer.byteLength(value) <= schema.maxLength
  if (schema.type === 'array') return Array.isArray(value) && value.length <= schema.maxItems && value.every(item => matches(schema.items, item))
  return object(value) && Object.entries(value).every(([key, item]) => Object.hasOwn(schema.properties, key) && matches(schema.properties[key], item))
}

const PORTFOLIO_DIRECTIONS = new Set(['up', 'down', 'flat'])

function matchesPortfolioSummary(value) {
  if (!exact(value, ['todayDirection', 'hasHoldings', 'mixedCurrencies'])
      || typeof value.hasHoldings !== 'boolean' || typeof value.mixedCurrencies !== 'boolean'
      || (value.mixedCurrencies && !value.hasHoldings)) return false
  return !Object.hasOwn(value, 'todayDirection')
    || (value.hasHoldings && !value.mixedCurrencies && PORTFOLIO_DIRECTIONS.has(value.todayDirection))
}

// The host supplies declarations and retains capabilities. Package bytes never select code.
function createServiceData({ now = Date.now, onUpdate = () => {} } = {}) {
  const services = new Map(), usedGenerations = new Set()
  let closed = false
  const notify = id => { try { onUpdate(id) } catch {} }
  function active(capability) {
    const service = services.get(capability?.serviceId)
    return service?.capability === capability && service.connected ? service : null
  }
  return {
    activate({ serviceId, revision, generation = randomUUID(), readings, maxAgeMs = 60000 } = {}) {
      if (closed || typeof serviceId !== 'string' || serviceId.length > 64 || !/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(serviceId) || !/^[a-f0-9]{64}$/.test(revision || '')
        || typeof generation !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(generation) || usedGenerations.has(generation)
        || !Array.isArray(readings) || readings.length < 1 || readings.length > 16
        || !Number.isInteger(maxAgeMs) || maxAgeMs < 100 || maxAgeMs > 86400000) throw Error('invalid-service-declaration')
      const entries = new Map()
      for (const entry of readings) {
        if (!exact(entry, ['id', 'label', 'schema', 'home']) || !READING_ID.test(entry.id || '') || !entry.id.startsWith(`${serviceId}.`)
          || entries.has(entry.id) || typeof entry.label !== 'string' || !entry.label.trim() || entry.label.length > 128 || /[\x00-\x1f]/.test(entry.label)) throw Error('invalid-service-reading')
        const schema = parseServiceSchema(entry.schema), home = parseHome(entry.home)
        if (home && (home.mode === 'required' || home.priority !== 0 || home.fields.some(field => !Object.hasOwn(schema.properties, field) || !['number', 'string', 'boolean'].includes(schema.properties[field].type)))) throw Error('invalid-service-home')
        entries.set(entry.id, { id: entry.id, label: entry.label, schema, home })
      }
      usedGenerations.add(generation)
      const capability = Object.freeze({ serviceId, revision, generation })
      services.set(serviceId, { capability, entries, values: new Map(), connected: true, maxAgeMs })
      for (const id of entries.keys()) notify(id)
      return capability
    },
    publish(capability, publication) {
      const service = active(capability)
      if (closed || !service) return { ok: false, error: 'publisher-revoked' }
      try {
        if (!exact(publication, ['readingId', 'state', 'value', 'measuredAt']) || bytes(publication) > MAX_READING_BYTES) throw Error()
        const entry = service.entries.get(publication.readingId), receivedAt = now()
        if (!entry || !['live', 'unavailable', 'unconfigured', 'error'].includes(publication.state)
          || !Number.isFinite(publication.measuredAt) || publication.measuredAt < 0 || publication.measuredAt > receivedAt
          || publication.measuredAt < (service.values.get(entry.id)?.measuredAt ?? 0)
          || (publication.state === 'live' ? !matches(entry.schema, publication.value) : publication.value !== null)) throw Error()
        if (publication.state === 'live' && entry.home?.icon === 'portfolio' && !matchesPortfolioSummary(publication.value)) throw Error()
        service.values.set(entry.id, { state: publication.state, value: structuredClone(publication.value), measuredAt: publication.measuredAt, receivedAt })
        notify(entry.id)
        return { ok: true }
      } catch { return { ok: false, error: 'invalid-service-publication' } }
    },
    invalidate(capability) {
      const service = active(capability)
      if (closed || !service) return false
      service.values.clear()
      for (const id of service.entries.keys()) notify(id)
      return true
    },
    disconnect(capability) {
      const service = active(capability)
      if (!service) return false
      service.connected = false; service.values.clear()
      for (const id of service.entries.keys()) notify(id)
      return true
    },
    remove(serviceId) {
      const service = services.get(serviceId)
      if (!service) return false
      services.delete(serviceId)
      for (const id of service.entries.keys()) notify(id)
      return true
    },
    readings() {
      return [...services.values()].flatMap(service => [...service.entries.values()].map(entry => ({
        id: entry.id, label: entry.label, home: entry.home, kind: 'service', untrusted: true,
        provenance: { serviceId: service.capability.serviceId, revision: service.capability.revision, generation: service.capability.generation },
        read() {
          const current = services.get(service.capability.serviceId), value = service.values.get(entry.id)
          if (closed || current !== service || !service.connected || !value || now() - value.receivedAt > service.maxAgeMs || now() - value.measuredAt > service.maxAgeMs) return { state: 'unavailable', value: null }
          return { state: value.state, value: structuredClone(value.value), updatedAt: value.receivedAt, measuredAt: value.measuredAt }
        },
      })))
    },
    close() { closed = true; services.clear() },
  }
}

module.exports = { createServiceData, parseServiceSchema }
