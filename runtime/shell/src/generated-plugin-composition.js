'use strict'

const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')

const ID = /^[a-z][a-z0-9-]{0,63}$/
const SERVICE_ID = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const REVISION = /^[a-f0-9]{64}$/
const UI_REVISION = /^[a-f0-9]{32}$/
const GENERATION = /^[A-Za-z0-9_-]{1,128}$/
const MAX_BYTES = 1024 * 1024
const FINISHED = new Set(['complete', 'failed', 'reconciled'])
const PHASES = new Set(['prepared', 'preparing', 'applying', 'verifying', 'committed', 'granting', 'unknown', ...FINISHED])
const SAFE_FAILURES = new Set(['invalid-composition', 'composition-busy', 'composition-host-capability-unavailable',
  'composition-reconciliation-required', 'composition-capacity', 'composition-ui-already-owned', 'incompatible-shared-service',
  'needs-operator-trust', 'composition-rollback-unavailable', 'unknown-composition', 'composition-reconciliation-unavailable',
  'composition-reconciliation-unconfirmed'])
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value))
const copy = value => JSON.parse(JSON.stringify(value))
const keys = (value, allowed) => plain(value) && Object.keys(value).every(key => allowed.includes(key))
const fail = error => ({ ok: false, error })
const good = value => value === true || value?.ok === true
const problem = code => Object.assign(Error(code), { code })
const entry = (object, key) => Object.hasOwn(object, key) ? object[key] : undefined
const sameService = (a, b) => a?.id === b?.id && a?.revision === b?.revision && a?.contractRevision === b?.contractRevision
const sameUI = (a, b) => a?.id === b?.id && a?.revision === b?.revision
const order = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0

function specification(value) {
  if (!keys(value, ['schemaVersion', 'id', 'ui', 'services', 'contractRevision']) || value.schemaVersion !== 1
    || typeof value.id !== 'string' || !ID.test(value.id) || typeof value.contractRevision !== 'string'
    || !REVISION.test(value.contractRevision) || !Array.isArray(value.ui) || !value.ui.length || value.ui.length > 8
    || !Array.isArray(value.services) || value.services.length > 8) throw problem('invalid-composition')
  const ui = value.ui.map(ref => {
    if (!keys(ref, ['id', 'revision']) || typeof ref.id !== 'string' || !ID.test(ref.id)
      || typeof ref.revision !== 'string' || !UI_REVISION.test(ref.revision)) throw problem('invalid-composition')
    return { id: ref.id, revision: ref.revision }
  }).sort(order)
  const services = value.services.map(ref => {
    if (!keys(ref, ['id', 'revision', 'contractRevision', 'shared']) || typeof ref.id !== 'string'
      || ref.id.length > 64 || !SERVICE_ID.test(ref.id) || typeof ref.revision !== 'string' || !REVISION.test(ref.revision)
      || typeof ref.contractRevision !== 'string' || !REVISION.test(ref.contractRevision)
      || (ref.shared !== undefined && typeof ref.shared !== 'boolean')) throw problem('invalid-composition')
    return { id: ref.id, revision: ref.revision, contractRevision: ref.contractRevision, shared: ref.shared === true }
  }).sort(order)
  if (new Set(ui.map(ref => ref.id)).size !== ui.length || new Set(services.map(ref => ref.id)).size !== services.length) {
    throw problem('invalid-composition')
  }
  return { schemaVersion: 1, id: value.id, ui, services, contractRevision: value.contractRevision }
}

function selectionSpec(selection) {
  return specification({ schemaVersion: selection.schemaVersion, id: selection.id, ui: selection.ui,
    services: selection.services.map(({ id, revision, contractRevision, shared }) => ({ id, revision, contractRevision, shared })),
    contractRevision: selection.contractRevision })
}

function digest(spec) {
  return createHash('sha256').update(JSON.stringify(spec)).digest('hex')
}

function validSelection(value) {
  if (value === null) return true
  try {
    return keys(value, ['schemaVersion', 'id', 'ui', 'services', 'contractRevision', 'revision', 'generation', 'active'])
      && value.revision === digest(selectionSpec(value)) && typeof value.generation === 'string' && GENERATION.test(value.generation)
      && typeof value.active === 'boolean' && value.services.every(ref => keys(ref, ['id', 'revision', 'contractRevision', 'shared', 'generation'])
        && typeof ref.generation === 'string' && GENERATION.test(ref.generation))
  } catch { return false }
}

/** Coordinate existing catalog and Service owners; store metadata, never source values. */
function createGeneratedPluginComposition(options = {}) {
  const stateDir = options.stateDir
  if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir) || path.resolve(stateDir) !== stateDir) {
    throw Error('invalid-composition-root')
  }
  const file = path.join(stateDir, 'compositions.json')
  const lockFile = path.join(stateDir, 'composition.lock')
  const recoveryFile = path.join(stateDir, 'composition-reconcile.lock')
  let pending = Promise.resolve()

  async function privateRoot(create = false) {
    try {
      if (create) await fs.mkdir(stateDir, { mode: 0o700 })
    } catch (error) { if (error.code !== 'EEXIST') throw error }
    const info = await fs.lstat(stateDir)
    if (!info.isDirectory() || info.isSymbolicLink() || await fs.realpath(stateDir) !== stateDir
      || typeof process.getuid !== 'function' || info.uid !== process.getuid() || info.mode & 0o077) throw Error('unsafe-state')
  }

  async function readPrivate(location, maximum = MAX_BYTES) {
    const handle = await fs.open(location, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
    try {
      const before = await handle.stat()
      if (!before.isFile() || before.uid !== process.getuid() || before.mode & 0o077 || before.nlink !== 1
        || before.size > maximum) throw Error('unsafe-state')
      const buffer = Buffer.alloc(maximum + 1)
      let offset = 0
      while (offset < buffer.length) {
        const result = await handle.read(buffer, offset, buffer.length - offset, offset)
        if (!result.bytesRead) break
        offset += result.bytesRead
      }
      const after = await handle.stat(), current = await fs.lstat(location)
      if (offset > maximum || after.size !== before.size || after.mtimeMs !== before.mtimeMs
        || current.dev !== before.dev || current.ino !== before.ino || current.isSymbolicLink()) throw Error('unsafe-state')
      return JSON.parse(buffer.subarray(0, offset).toString('utf8'))
    } finally { await handle.close() }
  }

  async function readLock() {
    const value = await readPrivate(lockFile, 4096)
    if (!keys(value, ['token']) || typeof value.token !== 'string' || !GENERATION.test(value.token)) throw Error('unsafe-state')
    return value
  }

  function validateState(state) {
    if (!keys(state, ['schemaVersion', 'selections', 'operations']) || state.schemaVersion !== 1
      || !plain(state.selections) || !plain(state.operations) || Object.keys(state.selections).length > 32
      || Object.keys(state.operations).length > 64) throw Error('unsafe-state')
    for (const [id, record] of Object.entries(state.selections)) {
      if (!ID.test(id) || !keys(record, ['selected', 'previous']) || !Object.hasOwn(record, 'selected')
        || !Object.hasOwn(record, 'previous') || !validSelection(record.selected) || !validSelection(record.previous)
        || [record.selected, record.previous].some(value => value && value.id !== id)) throw Error('unsafe-state')
    }
    for (const [id, operation] of Object.entries(state.operations)) {
      if (!ID.test(id) || !keys(operation, ['operationId', 'kind', 'phase', 'candidate', 'previous', 'previousRollback', 'lastAction'])
        || typeof operation.operationId !== 'string' || !GENERATION.test(operation.operationId)
        || !['install', 'rollback', 'remove'].includes(operation.kind) || !PHASES.has(operation.phase)
        || typeof operation.lastAction !== 'string' || operation.lastAction.length > 160
        || [operation.candidate, operation.previous, operation.previousRollback].some(value => !validSelection(value) || value && value.id !== id)) {
        throw Error('unsafe-state')
      }
    }
    return state
  }

  async function load() {
    try { await privateRoot() } catch (error) {
      if (error.code === 'ENOENT') return { schemaVersion: 1, selections: {}, operations: {} }
      throw error
    }
    try { return validateState(await readPrivate(file)) } catch (error) {
      if (error.code === 'ENOENT') return { schemaVersion: 1, selections: {}, operations: {} }
      throw error
    }
  }

  async function save(state) {
    validateState(state)
    const bytes = Buffer.from(JSON.stringify(state))
    if (bytes.length > MAX_BYTES) throw Error('state-too-large')
    const temporary = path.join(stateDir, `.composition-${randomUUID()}`)
    const handle = await fs.open(temporary, 'wx', 0o600)
    try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
    try {
      await fs.rename(temporary, file)
      const directory = await fs.open(stateDir, 'r')
      try { await directory.sync() } finally { await directory.close() }
    } finally { await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error }) }
  }

  async function locked(action, recovering = false) {
    await privateRoot(true)
    if (!recovering && await fs.lstat(recoveryFile).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })) {
      throw problem('composition-busy')
    }
    let handle
    try { handle = await fs.open(lockFile, 'wx', 0o600) } catch (error) {
      if (error.code === 'EEXIST') throw problem('composition-busy')
      throw error
    }
    const token = randomUUID()
    await handle.writeFile(JSON.stringify({ token }))
    await handle.sync()
    const owned = await handle.stat()
    try {
      if (!recovering && await fs.lstat(recoveryFile).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })) {
        throw problem('composition-busy')
      }
      return await action()
    } finally {
      await handle.close()
      const current = await fs.lstat(lockFile).catch(error => { if (error.code !== 'ENOENT') throw error })
      if (current && current.dev === owned.dev && current.ino === owned.ino) await fs.unlink(lockFile)
    }
  }

  async function recovering(action) {
    let handle
    try { handle = await fs.open(recoveryFile, 'wx', 0o600) } catch (error) {
      if (error.code === 'EEXIST') throw problem('composition-busy')
      throw error
    }
    const owned = await handle.stat()
    try { return await action() } finally {
      await handle.close()
      const current = await fs.lstat(recoveryFile).catch(error => { if (error.code !== 'ENOENT') throw error })
      if (current && current.dev === owned.dev && current.ino === owned.ino) await fs.unlink(recoveryFile)
    }
  }

  function serial(action) {
    const result = pending.then(action, action)
    pending = result.catch(() => {})
    return result.catch(error => fail(SAFE_FAILURES.has(error?.code) ? error.code : 'composition-state-unavailable'))
  }

  function hostCapabilities() {
    if (['approve', 'verify', 'admit', 'revoke'].some(name => typeof options[name] !== 'function')
      || ['prepare', 'install', 'remove'].some(name => typeof options.catalog?.[name] !== 'function')
      || ['prepare', 'activate', 'stop'].some(name => typeof options.services?.[name] !== 'function')) {
      throw problem('composition-host-capability-unavailable')
    }
  }

  function references(state, id) {
    return Object.entries(state.selections).filter(([key, record]) => key !== id && record.selected)
      .map(([, record]) => record.selected)
  }

  async function approved(selection, context) {
    try { if (good(await options.approve(copy(selection), copy(context)))) return } catch {}
    throw problem('needs-operator-trust')
  }

  async function change(state, spec, kind) {
    if (Object.values(state.operations).some(operation => !FINISHED.has(operation.phase))) {
      throw problem('composition-reconciliation-required')
    }
    if (!Object.hasOwn(state.selections, spec.id) && Object.keys(state.selections).length >= 32) throw problem('composition-capacity')
    const record = entry(state.selections, spec.id) || { selected: null, previous: null }
    const previous = record.selected
    const others = references(state, spec.id)
    for (const other of others) {
      if (spec.ui.some(ref => other.ui.some(existing => existing.id === ref.id))) throw problem('composition-ui-already-owned')
      for (const ref of spec.services) {
        const shared = other.services.find(existing => existing.id === ref.id)
        if (shared && (!ref.shared || !shared.shared || !sameService(ref, shared) || !other.active)) {
          throw problem('incompatible-shared-service')
        }
      }
    }
    await approved(spec, { operation: kind })
    for (const other of others.filter(other => spec.services.some(ref => other.services.some(shared => shared.id === ref.id)))) {
      await approved(selectionSpec(other), { operation: 'retain', requestedBy: spec.id })
    }
    const reusable = ref => [previous?.active ? previous : null, ...others].filter(Boolean)
      .flatMap(selection => selection.services).find(existing => sameService(ref, existing))
    const candidate = { ...spec, revision: digest(spec), generation: randomUUID(), active: false,
      services: spec.services.map(ref => ({ ...ref, generation: reusable(ref)?.generation || randomUUID() })) }
    const activate = candidate.services.filter(ref => !reusable(ref))
    const installUI = candidate.ui.filter(ref => !previous?.ui.some(existing => sameUI(ref, existing)))
    const stop = (previous?.services || []).filter(ref => !candidate.services.some(next => sameService(ref, next))
      && !others.some(other => other.services.some(shared => shared.id === ref.id)))
    const removeUI = (previous?.ui || []).filter(ref => !candidate.ui.some(next => next.id === ref.id))
    const operation = { operationId: randomUUID(), kind, phase: 'prepared', candidate, previous,
      previousRollback: record.previous, lastAction: '' }
    state.selections[spec.id] = record
    state.operations[spec.id] = operation
    await save(state)
    let applied = false
    const context = { operation: kind, operationId: operation.operationId, generation: candidate.generation,
      previous, stopServices: stop.map(ref => ref.id), preservedServices: candidate.services.filter(ref => reusable(ref)).map(ref => ref.id) }
    async function step(owner, name, ref, mutating = false) {
      operation.phase = name === 'prepare' ? 'preparing' : 'applying'
      operation.lastAction = `${owner}.${name}:${ref.id}`
      await save(state)
      let result
      try { result = await options[owner][name](copy(ref), { ...copy(context), generation: ref.generation || context.generation }) }
      catch { throw problem('composition-outcome-unknown') }
      if (result?.ok !== true || result.id !== ref.id || result.revision !== ref.revision) {
        if (!applied && result?.ok === false && result.outcome === 'not-applied') throw problem('composition-operation-failed')
        throw problem('composition-outcome-unknown')
      }
      if (mutating) applied = true
    }
    try {
      for (const ref of installUI) await step('catalog', 'prepare', ref)
      for (const ref of activate) await step('services', 'prepare', ref)
      if (previous) {
        operation.phase = 'applying'; operation.lastAction = 'revoke'; await save(state)
        if (!good(await options.revoke(copy(previous), copy(context)))) throw problem('composition-outcome-unknown')
        applied = true
      }
      for (const ref of stop) await step('services', 'stop', ref, true)
      for (const ref of activate) await step('services', 'activate', ref, true)
      for (const ref of installUI) await step('catalog', 'install', ref, true)
      for (const ref of removeUI) await step('catalog', 'remove', ref, true)
      operation.phase = 'verifying'; operation.lastAction = 'verify'; await save(state)
      if (!good(await options.verify(copy(candidate), copy(context)))) throw problem('composition-outcome-unknown')
      record.previous = previous; record.selected = candidate
      operation.phase = 'committed'; operation.lastAction = ''; await save(state)
      operation.phase = 'granting'; operation.lastAction = 'admit'; await save(state)
      if (!good(await options.admit(copy(candidate), copy(context)))) throw problem('composition-outcome-unknown')
      candidate.active = true; operation.phase = 'complete'; operation.lastAction = ''; await save(state)
      return { ok: true, selection: copy(candidate) }
    } catch (error) {
      operation.phase = error?.code === 'composition-operation-failed' ? 'failed' : 'unknown'
      await save(state)
      return fail(operation.phase === 'failed' ? 'composition-operation-failed' : 'composition-outcome-unknown')
    }
  }

  return {
    install(value) {
      let spec
      try { spec = specification(value) } catch { return Promise.resolve(fail('invalid-composition')) }
      return serial(() => locked(async () => { hostCapabilities(); return change(await load(), spec, 'install') }))
    },
    rollback(id) {
      return serial(() => locked(async () => {
        hostCapabilities()
        const state = await load(), record = entry(state.selections, id)
        if (!record?.selected || !record.previous) throw problem('composition-rollback-unavailable')
        return change(state, selectionSpec(record.previous), 'rollback')
      }))
    },
    remove(id) {
      return serial(() => locked(async () => {
        hostCapabilities()
        const state = await load(), record = entry(state.selections, id)
        if (Object.values(state.operations).some(operation => !FINISHED.has(operation.phase))) throw problem('composition-reconciliation-required')
        if (!record?.selected) throw problem('unknown-composition')
        const previous = record.selected, others = references(state, id)
        await approved(selectionSpec(previous), { operation: 'remove' })
        const stop = previous.services.filter(ref => !others.some(other => other.services.some(shared => shared.id === ref.id)))
        const operation = { operationId: randomUUID(), kind: 'remove', phase: 'prepared', candidate: null,
          previous, previousRollback: record.previous, lastAction: '' }
        state.operations[id] = operation; await save(state)
        const context = { operation: 'remove', operationId: operation.operationId, generation: previous.generation,
          stopServices: stop.map(ref => ref.id), preservedServices: previous.services.filter(ref => !stop.includes(ref)).map(ref => ref.id) }
        try {
          operation.phase = 'applying'; operation.lastAction = 'revoke'; await save(state)
          if (!good(await options.revoke(copy(previous), copy(context)))) throw Error('unconfirmed-revocation')
          for (const [owner, name, ref] of [...previous.ui.map(ref => ['catalog', 'remove', ref]), ...stop.map(ref => ['services', 'stop', ref])]) {
            operation.lastAction = `${owner}.${name}:${ref.id}`; await save(state)
            const result = await options[owner][name](copy(ref), copy(context))
            if (result?.ok !== true || result.id !== ref.id || result.revision !== ref.revision) throw Error('unconfirmed-removal')
          }
          operation.phase = 'verifying'; operation.lastAction = 'verify'; await save(state)
          if (!good(await options.verify(null, { ...copy(context), previous: copy(previous) }))) throw Error('unconfirmed-removal')
          record.previous = previous; record.selected = null
          operation.phase = 'complete'; operation.lastAction = ''; await save(state)
          return { ok: true, removed: true, id }
        } catch {
          operation.phase = 'unknown'; await save(state)
          return fail('composition-outcome-unknown')
        }
      }))
    },
    async list() {
      try { return { ok: true, compositions: Object.values((await load()).selections).filter(record => record.selected).map(record => copy(record.selected)) } }
      catch { return fail('composition-state-unavailable') }
    },
    async inspect(id) {
      try {
        const state = await load()
        return { ok: true, selection: copy(entry(state.selections, id)?.selected || null),
          previous: copy(entry(state.selections, id)?.previous || null), operation: copy(entry(state.operations, id) || null) }
      } catch { return fail('composition-state-unavailable') }
    },
    reconcile(id, observe) {
      return serial(async () => {
        hostCapabilities()
        await privateRoot()
        return recovering(async () => {
          const state = await load(), operation = entry(state.operations, id)
          if (!operation || FINISHED.has(operation.phase) || typeof observe !== 'function') throw problem('composition-reconciliation-unavailable')
          let originalLock = null
          try { originalLock = await readLock() } catch (error) { if (error.code !== 'ENOENT') throw error }
          let observation
          try { observation = await observe(copy(operation), { ownerToken: originalLock?.token || null }) }
          catch { throw problem('composition-reconciliation-unconfirmed') }
          if (!keys(observation, ['operationId', 'ownerStopped', 'resourcesSettled', 'selected', 'active', 'ownerToken'])
            || observation.operationId !== operation.operationId || observation.ownerStopped !== true
            || observation.resourcesSettled !== true || !['candidate', 'previous', 'removed'].includes(observation.selected)
            || typeof observation.active !== 'boolean' || originalLock && observation.ownerToken !== originalLock.token) {
            throw problem('composition-reconciliation-unconfirmed')
          }
          const selected = observation.selected === 'candidate' ? operation.candidate : observation.selected === 'previous' ? operation.previous : null
          if (selected) await approved(selectionSpec(selected), { operation: 'reconcile', operationId: operation.operationId })
          if (!good(await options.verify(copy(selected), { operation: 'reconcile', observation: copy(observation) }))) {
            throw problem('composition-reconciliation-unconfirmed')
          }
          // Only positive host observation permits archiving an abandoned lock.
          try {
            const currentLock = await readLock()
            if (!originalLock || currentLock.token !== originalLock.token) throw problem('composition-reconciliation-unconfirmed')
            await fs.rename(lockFile, path.join(stateDir, `.composition-recovery-${randomUUID()}`))
          } catch (error) { if (error.code !== 'ENOENT') throw error }
          return locked(async () => {
            const latest = await load()
            if (entry(latest.operations, id)?.operationId !== operation.operationId || FINISHED.has(latest.operations[id].phase)) {
              throw problem('composition-reconciliation-unconfirmed')
            }
            const record = entry(latest.selections, id) || { selected: null, previous: null }
            record.selected = selected ? { ...copy(selected), active: observation.active } : null
            record.previous = observation.selected === 'candidate' ? copy(operation.previous) : copy(operation.previousRollback)
            latest.selections[id] = record
            latest.operations[id].phase = 'reconciled'; latest.operations[id].lastAction = ''
            await save(latest)
            return { ok: true, selection: copy(record.selected) }
          }, true)
        })
      })
    },
  }
}

module.exports = { createGeneratedPluginComposition }
