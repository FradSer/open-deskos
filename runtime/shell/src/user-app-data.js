'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { READING_ID, MAX_READING_BYTES } = require('./odk-data-registry')
const { FUTU_DISPLAY_READING } = require('./plugins/readings/futu')
const { readBoundedFile } = require('./user-app-files')
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
const ID = /^[a-z][a-z0-9-]{0,63}$/
const REVISION = /^[a-f0-9]{32}$/
function parseDataReads(value) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length < 1 || value.length > 16 || new Set(value).size !== value.length
    || value.some(id => typeof id !== 'string' || !READING_ID.test(id) || forbidden.has(id))) throw Error('invalid-data-reads')
  return [...value]
}

async function loadFutuDisplayGrants(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw Error('invalid-data-grants')
  const directory = path.dirname(file)
  const checkFile = async () => {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw Error('invalid-data-grants')
    return stat
  }
  const root = await fs.lstat(directory)
  if (!root.isDirectory() || (process.platform !== 'win32' && (root.uid !== process.getuid() || (root.mode & 0o077)))) throw Error('invalid-data-grants')
  const before = await checkFile()
  const config = JSON.parse(await readBoundedFile(directory, path.basename(file), 16384))
  const after = await checkFile()
  if (before.dev !== after.dev || before.ino !== after.ino || before.ctimeMs !== after.ctimeMs
    || config?.schemaVersion !== 1 || Object.keys(config).length !== 2 || !Array.isArray(config.grants)) throw Error('invalid-data-grants')
  return config.grants
}

// Grants enter only through this host-owned object, never through manifest bytes or IPC.
function createUserAppData({ store, registry, readFutuDisplay, timeoutMs = 2000 } = {}) {
  const grants = new Map()
  const futuGrants = new Map()
  let closed = false, pending = 0
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) throw Error('invalid-data-timeout')
  const failure = error => ({ ok: false, state: 'unavailable', error })
  function grantRecord({ appId, revision, readings } = {}) {
    if (typeof appId !== 'string' || !ID.test(appId) || typeof revision !== 'string' || !REVISION.test(revision)) throw Error('invalid-data-grant')
    return { appId, revision, readings: (parseDataReads(readings) || []).sort() }
  }
  function putGrant(target, record) {
    const previous = target.get(record.appId)
    if (previous?.revision === record.revision && JSON.stringify(previous.readings) === JSON.stringify(record.readings)) return
    target.set(record.appId, { revision: record.revision, readings: record.readings })
  }
  function replace(target, records, parse) {
    if (closed) throw Error('runtime-stopped')
    if (!Array.isArray(records) || records.length > 32) throw Error('invalid-data-grants')
    const next = records.map(parse)
    const appIds = new Set(next.map(record => record.appId))
    if (appIds.size !== next.length) throw Error('invalid-data-grants')
    for (const appId of target.keys()) if (!appIds.has(appId)) target.delete(appId)
    for (const record of next) putGrant(target, record)
  }
  async function current(appId, revision, readingId, selectedGrants, grant) {
    if (closed) return 'runtime-stopped'
    const result = await store.getContent(appId)
    if (closed) return 'runtime-stopped'
    if (!result?.ok || result.app?.revision !== revision) return 'revision-changed'
    const app = result.app
    if (app.api && Object.keys(app.api).length) return 'private-data-public-api-conflict'
    if (app.devices?.send?.length) return 'private-data-device-send-conflict'
    if (readingId === FUTU_DISPLAY_READING && app.data) return 'private-display-publication-conflict'
    if (!parseDataReads(app.dataReads)?.includes(readingId)) return 'data-not-declared'
    const selected = selectedGrants.get(appId)
    if (!selected || selected.revision !== revision || !selected.readings.includes(readingId) || grant !== selected) return 'data-not-granted'
    return null
  }
  return {
    setGrants({ appId, revision, readings } = {}) {
      if (closed) throw Error('runtime-stopped')
      putGrant(grants, grantRecord({ appId, revision, readings }))
    },
    replaceGrants(records) { replace(grants, records, grantRecord) },
    replaceFutuDisplayGrants(records) {
      replace(futuGrants, records, record => {
        if (!record || Object.keys(record).length !== 2) throw Error('invalid-data-grants')
        return grantRecord({ ...record, readings: [FUTU_DISPLAY_READING] })
      })
    },
    revoke(appId) {
      const revoked = grants.delete(appId)
      return futuGrants.delete(appId) || revoked
    },
    async read(appId, revision, readingId, { refreshGrants = async () => true, isActive = () => true } = {}) {
      if (typeof appId !== 'string' || !ID.test(appId) || typeof revision !== 'string' || !REVISION.test(revision) || typeof readingId !== 'string' || !READING_ID.test(readingId)) return failure('invalid-data-request')
      if (closed) return failure('runtime-stopped')
      if (pending >= 8) return failure('data-busy')
      const futuDisplay = readingId === FUTU_DISPLAY_READING
      const selectedGrants = futuDisplay ? futuGrants : grants
      pending++
      let timer, expired = false
      try {
        const operation = async () => {
          if (!isActive() || !await refreshGrants()) return failure('data-not-granted')
          if (expired || closed || !isActive()) return failure('data-unavailable')
          const grant = selectedGrants.get(appId)
          const denied = await current(appId, revision, readingId, selectedGrants, grant)
          if (expired) return failure('data-timeout')
          if (denied) return failure(denied)
          const result = futuDisplay ? await readFutuDisplay?.() : await registry?.read(readingId)
          if (!result) return failure('data-unavailable')
          if (expired) return failure('data-timeout')
          if (!isActive() || !await refreshGrants()) return failure('data-not-granted')
          if (expired || closed || !isActive()) return failure('data-unavailable')
          const changed = await current(appId, revision, readingId, selectedGrants, grant)
          if (expired) return failure('data-timeout')
          if (changed) return failure(changed)
          if (Buffer.byteLength(JSON.stringify(result) || '') > MAX_READING_BYTES + 4096) return failure('reading-too-large')
          return structuredClone(result)
        }
        return await Promise.race([operation(), new Promise(resolve => { timer = setTimeout(() => { expired = true; resolve(failure('data-timeout')) }, timeoutMs) })])
      } catch { return failure('data-unavailable') }
      finally { clearTimeout(timer); pending-- }
    },
    close() { closed = true; grants.clear(); futuGrants.clear() },
  }
}

module.exports = { createUserAppData, parseDataReads, loadFutuDisplayGrants }
