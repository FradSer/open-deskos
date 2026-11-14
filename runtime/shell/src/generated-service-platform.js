'use strict'

const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { createServiceData, parseServiceSchema } = require('./service-data')
const { createServiceQueryBroker } = require('./service-query-broker')
const { listenServiceDataChannel } = require('./service-data-channel')
const { parseDataReads } = require('./user-app-data')

async function readPrivateSelection(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || await fs.realpath(file) !== file) throw Error('private-selection-unavailable')
  const parent = await fs.lstat(path.dirname(file))
  if (!parent.isDirectory() || parent.mode & 0o077 || parent.uid !== process.getuid?.()) throw Error('private-selection-unavailable')
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.nlink !== 1 || before.mode & 0o077 || before.uid !== process.getuid?.() || before.size > 65536) throw Error('private-selection-unavailable')
    const bytes = await handle.readFile()
    const after = await handle.stat(), current = await fs.lstat(file)
    if (bytes.length > 65536 || before.ino !== current.ino || before.dev !== current.dev || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw Error('private-selection-unavailable')
    const value = JSON.parse(bytes)
    if (!value || value.schemaVersion !== 1 || Object.keys(value).some(key => !['schemaVersion', 'services', 'grants'].includes(key))
      || !Array.isArray(value.services) || value.services.length > 4 || !Array.isArray(value.grants) || value.grants.length > 32) throw Error('invalid-private-selection')
    const ids = new Set(), readingIds = new Set(), uiIds = new Set()
    for (const service of value.services) {
      if (!service || Object.keys(service).some(key => !['serviceId', 'revision', 'generation', 'ipcDirectory', 'readings', 'queryReadings', 'maxAgeMs'].includes(key))
        || !/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(service.serviceId || '') || service.serviceId.length > 64 || ids.has(service.serviceId)
        || !/^[a-f0-9]{64}$/.test(service.revision || '') || !/^[A-Za-z0-9_-]{16,128}$/.test(service.generation || '')
        || typeof service.ipcDirectory !== 'string' || !path.isAbsolute(service.ipcDirectory)
        || path.basename(service.ipcDirectory) !== service.generation || !Array.isArray(service.readings) || !service.readings.length || service.readings.length > 16
        || !Array.isArray(service.queryReadings) || service.queryReadings.length > 16) throw Error('invalid-private-service')
      if (service.maxAgeMs !== undefined && (!Number.isInteger(service.maxAgeMs) || service.maxAgeMs < 100 || service.maxAgeMs > 86400000)) throw Error('invalid-private-service')
      if (service.queryReadings.length) parseDataReads(service.queryReadings)
      for (const reading of service.readings) {
        if (!reading || !reading.id?.startsWith(service.serviceId + '.') || readingIds.has(reading.id)) throw Error('conflicting-private-reading')
        parseServiceSchema(reading.schema)
        readingIds.add(reading.id)
      }
      ids.add(service.serviceId)
    }
    for (const grant of value.grants) {
      if (!grant || Object.keys(grant).sort().join(',') !== 'appId,readings,revision' || !/^[a-z][a-z0-9-]{0,63}$/.test(grant.appId || '')
        || !/^[a-f0-9]{32}$/.test(grant.revision || '') || uiIds.has(grant.appId)) throw Error('invalid-private-ui-grant')
      parseDataReads(grant.readings)
      if (grant.readings.some(id => !readingIds.has(id))) throw Error('private-reading-not-owned')
      uiIds.add(grant.appId)
    }
    return value
  } finally { await handle.close() }
}

/** Explicit private selection joins existing lifecycle authority to the single registry. */
function createGeneratedServicePlatform({ registry, configFile, authorize = async () => false, onUpdate, report = () => {} } = {}) {
  const source = createServiceData({ onUpdate }), queryBroker = createServiceQueryBroker({ registry })
  const active = new Map(), owned = new Set(), used = new Set()
  let stopped = false, timer, refreshing = null
  async function selection() {
    try { return await readPrivateSelection(configFile) } catch { return { services: [], grants: [] } }
  }
  async function approved(record) {
    if (stopped) return false
    const latest = (await selection()).services.find(item => item.serviceId === record.serviceId)
    try {
      if (stopped || !isDeepStrictEqual(latest, record) || await authorize(record) !== true || stopped) return false
      const current = (await selection()).services.find(item => item.serviceId === record.serviceId)
      return !stopped && isDeepStrictEqual(current, record)
    } catch { return false }
  }
  async function retire(id) {
    const entry = active.get(id)
    if (!entry) return
    await entry.channel.close()
    active.delete(id)
    source.remove(id)
    for (const reading of entry.record.readings) { registry.unregister(reading.id); owned.delete(reading.id) }
  }
  async function synchronize() {
    const selected = await selection()
    if (stopped) return
    for (const [id, entry] of active) {
      const next = selected.services.find(item => item.serviceId === id)
      if (!isDeepStrictEqual(next, entry.record) || !await approved(entry.record)) await retire(id)
    }
    for (const record of selected.services) {
      if (stopped || active.has(record.serviceId) || !await approved(record)) continue
      try {
        if (used.has(record.generation) || record.readings.some(reading => registry.has(reading.id) && !owned.has(reading.id))) throw Error('service-selection-conflict')
        const channel = await listenServiceDataChannel({ directory: record.ipcDirectory, ...record, source, queryBroker,
          authorize: () => approved(record) })
        if (stopped) { await channel.close(); break }
        used.add(record.generation)
        active.set(record.serviceId, { record, channel })
        for (const reading of source.readings().filter(item => record.readings.some(declared => declared.id === item.id))) {
          const read = reading.read
          registry.register({ ...reading, async read() { return await approved(record) ? read() : { state: 'unavailable', value: null } } })
          owned.add(reading.id)
        }
      } catch {
        if (active.has(record.serviceId)) await retire(record.serviceId)
        report('generated-service-unavailable')
      }
    }
  }
  return {
    refresh() {
      if (stopped) return Promise.resolve()
      if (refreshing) return refreshing
      const operation = Promise.resolve().then(synchronize)
      refreshing = operation
      void operation.finally(() => { if (refreshing === operation) refreshing = null }).catch(() => {})
      return operation
    },
    start() {
      if (!configFile || stopped || timer) return
      void this.refresh().catch(() => report('generated-service-unavailable'))
      timer = setInterval(() => { void this.refresh().catch(() => report('generated-service-unavailable')) }, 1000)
      timer.unref?.()
    },
    async dataGrants() {
      const config = await selection(), approvedServices = new Map()
      for (const record of config.services) if (active.has(record.serviceId) && await approved(record)) {
        approvedServices.set(record.serviceId, record)
      }
      const latest = await selection(), permitted = new Set()
      for (const record of latest.services) if (isDeepStrictEqual(approvedServices.get(record.serviceId), record)
        && isDeepStrictEqual(active.get(record.serviceId)?.record, record)) for (const reading of record.readings) permitted.add(reading.id)
      if (stopped) return []
      return latest.grants.filter(grant => grant.readings.every(id => permitted.has(id)))
    },
    async close() {
      stopped = true
      clearInterval(timer)
      await refreshing?.catch(() => {})
      const results = await Promise.allSettled([...active.keys()].map(retire))
      queryBroker.close(); source.close()
      const failures = results.filter(result => result.status === 'rejected')
      if (failures.length) throw new AggregateError(failures.map(result => result.reason), 'Generated Service cleanup failed')
    },
  }
}

module.exports = { createGeneratedServicePlatform, readPrivateSelection }
