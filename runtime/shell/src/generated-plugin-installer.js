'use strict'

const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { createGeneratedPluginComposition } = require('./generated-plugin-composition')
const { withInstallerLock } = require('./generated-plugin-installer-lock')

const MAX_BYTES = 1024 * 1024
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const hash = value => createHash('sha256').update(value).digest('hex')
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' : plain(value)
  ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value)
const failure = error => ({ ok: false, error })
const notApplied = (ref, error) => ({ ...failure(error), id: ref.id, revision: ref.revision, outcome: 'not-applied' })
const receipt = ref => ({ ok: true, id: ref.id, revision: ref.revision })
const sort = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
const same = (a, b) => canonical(a) === canonical(b)

async function readFile(location, maximum, privateFile = false) {
  if (typeof location !== 'string' || !path.isAbsolute(location) || await fs.realpath(location) !== location) throw Error('unsafe-file')
  if (privateFile) {
    const parent = await fs.lstat(path.dirname(location))
    if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid?.() || parent.mode & 0o077) throw Error('unsafe-file')
  }
  const handle = await fs.open(location, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.nlink !== 1 || before.size > maximum || privateFile && (before.uid !== process.getuid?.() || before.mode & 0o077)) throw Error('unsafe-file')
    const buffer = Buffer.alloc(maximum + 1)
    let size = 0
    while (size < buffer.length) {
      const result = await handle.read(buffer, size, buffer.length - size, size)
      if (!result.bytesRead) break
      size += result.bytesRead
    }
    const after = await handle.stat(), current = await fs.lstat(location)
    if (size > maximum || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || before.dev !== current.dev || before.ino !== current.ino || current.isSymbolicLink()) throw Error('unsafe-file')
    return buffer.subarray(0, size)
  } finally { await handle.close() }
}

function specification(report) {
  if (!plain(report) || !/^[a-f0-9]{64}$/.test(report.revision || '') || !Array.isArray(report.ui) || !Array.isArray(report.services) || !Array.isArray(report.contracts)) throw Error('invalid-candidate')
  const captured = Object.fromEntries(Object.entries(report).filter(([key]) => !['revision', 'state', 'verification'].includes(key)))
  if (hash(canonical(captured)) !== report.revision) throw Error('invalid-candidate')
  const contracts = new Map(report.contracts.map(contract => [contract.id, contract]))
  const spec = { schemaVersion: 1, id: report.id, ui: report.ui.map(ref => ({ id: ref.id, revision: ref.revision })).sort(sort),
    services: report.services.map(ref => {
      const contract = contracts.get(ref.contract)
      if (!contract || hash(canonical(contract.readings)) !== contract.revision) throw Error('invalid-candidate')
      return { id: ref.id, revision: ref.revision, contractRevision: contract.revision, shared: false }
    }).sort(sort), contractRevision: hash(canonical(report.contracts)) }
  return spec
}

/** Compose existing lifecycle owners. Private approval never becomes package authority. */
function createGeneratedPluginInstaller({ stateDir, catalog, serviceRuntime, capture, approvalFile, bindings = {}, admit, revoke } = {}) {
  if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir) || path.resolve(stateDir) !== stateDir) throw Error('invalid-installer-root')
  const ledgerFile = path.join(stateDir, 'installer-candidates.json')
  let pending = Promise.resolve(), operation = null, preparedSelections = null
  const capable = () => typeof capture === 'function' && typeof admit === 'function' && typeof revoke === 'function'
    && ['addFromPath', 'rollback', 'remove', 'getContent'].every(name => typeof catalog?.[name] === 'function')
    && ['prepare', 'activate', 'inspect', 'disable'].every(name => typeof serviceRuntime?.[name] === 'function')
  async function privateRoot(create = false) {
    if (create) await fs.mkdir(stateDir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
    const info = await fs.lstat(stateDir)
    if (!info.isDirectory() || info.isSymbolicLink() || await fs.realpath(stateDir) !== stateDir || info.uid !== process.getuid?.() || info.mode & 0o077) throw Error('unsafe-state')
  }
  async function ledger() {
    try {
      await privateRoot()
      const value = JSON.parse(await readFile(ledgerFile, MAX_BYTES, true))
      if (!plain(value) || value.schemaVersion !== 1 || !plain(value.candidates) || Object.keys(value.candidates).length > 64) throw Error('unsafe-state')
      for (const [revision, record] of Object.entries(value.candidates)) {
        if (!plain(record) || !same(specification(record.report), record.spec) || hash(JSON.stringify(record.spec)) !== revision
          || typeof record.root !== 'string' || !path.isAbsolute(record.root) || !plain(record.bindings) || !plain(record.sources)) throw Error('unsafe-state')
      }
      return value
    } catch (error) { if (error.code === 'ENOENT') return { schemaVersion: 1, candidates: {} }; throw error }
  }
  async function save(value) {
    const bytes = Buffer.from(JSON.stringify(value))
    if (bytes.length > MAX_BYTES) throw Error('unsafe-state')
    const temporary = path.join(stateDir, '.installer-' + randomUUID())
    const handle = await fs.open(temporary, 'wx', 0o600)
    try { await handle.writeFile(bytes); await handle.sync() } finally { await handle.close() }
    try {
      await fs.rename(temporary, ledgerFile)
      const directory = await fs.open(stateDir, 'r')
      try { await directory.sync() } finally { await directory.close() }
    } finally { await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error }) }
  }
  async function approval(record) {
    try {
      const value = JSON.parse(await readFile(approvalFile, 16384, true))
      return plain(value) && Object.keys(value).sort().join(',') === 'candidateRevision,expiresAt,revoked,schemaVersion'
        && value.schemaVersion === 1 && value.candidateRevision === record.report.revision && value.revoked === false
        && Number.isSafeInteger(value.expiresAt) && value.expiresAt > Math.floor(Date.now() / 1000)
    } catch { return false }
  }
  async function checkedBindings(record) {
    for (const ref of record.spec.services) {
      const file = Object.hasOwn(bindings, ref.id) ? bindings[ref.id] : undefined
      const expected = record.bindings[ref.id]
      if (!expected || file !== expected.file || hash(await readFile(file, 16384, true)) !== expected.digest) throw Error('needs-operator-trust')
    }
  }
  async function check(record = operation) {
    if (!record) throw Error('needs-operator-trust')
    // Explicit removal only reduces authority retained by this exact composition.
    if (record.mode === 'remove') return
    if (!await approval(record)) throw Error('needs-operator-trust')
    if (record.mode === 'install') {
      const report = await capture(record.root)
      if (report.revision !== record.report.revision || !same(report, record.report)
        || hash(await readFile(path.join(record.root, 'plugin.json'), 32768)) !== record.descriptorDigest) throw Error('candidate-changed')
    }
    await checkedBindings(record)
    if (!await approval(record)) throw Error('needs-operator-trust')
  }
  async function fromCandidate(root) {
    if (typeof root !== 'string' || !path.isAbsolute(root) || await fs.realpath(root) !== root) throw Error('invalid-candidate')
    const descriptorBytes = await readFile(path.join(root, 'plugin.json'), 32768), descriptor = JSON.parse(descriptorBytes)
    const report = await capture(root), spec = specification(report), sources = { ui: {}, services: {} }
    for (const kind of ['ui', 'services']) {
      if (!Array.isArray(descriptor[kind]) || descriptor[kind].length !== report[kind].length) throw Error('invalid-candidate')
      for (const ref of descriptor[kind]) {
        if (typeof ref.path !== 'string' || ref.path.length > 256 || ref.path.includes('\\') || /[\x00-\x1f\x7f]/.test(ref.path)
          || ref.path.split('/').some(part => !part || ['.', '..', '.venv'].includes(part)) || !report[kind].some(item => item.id === ref.id)) throw Error('invalid-candidate')
        const location = path.join(root, ref.path)
        if (await fs.realpath(location) !== location || !(await fs.lstat(location)).isDirectory()) throw Error('invalid-candidate')
        sources[kind][ref.id] = ref.path
      }
    }
    const record = { root, report, spec, sources, descriptorDigest: hash(descriptorBytes), bindings: {}, mode: 'install' }
    for (const ref of spec.services) {
      const file = Object.hasOwn(bindings, ref.id) ? bindings[ref.id] : undefined
      record.bindings[ref.id] = { file, digest: hash(await readFile(file, 16384, true)) }
    }
    await check(record)
    return record
  }
  function wrap(action) {
    const result = pending.then(async () => {
      if (!capable()) return failure('installer-host-capability-unavailable')
      preparedSelections = new Map()
      try { return await action() } catch (error) {
        return failure(['needs-operator-trust', 'candidate-changed', 'installer-busy', 'installer-plan-unavailable'].includes(error.message) ? error.message : 'installer-unavailable')
      } finally { operation = null; preparedSelections = null }
    })
    pending = result.catch(() => {})
    return result
  }
  async function locked(action) {
    return withInstallerLock(stateDir, action)
  }
  async function currentService(ref) {
    const value = await serviceRuntime.inspect(ref.id)
    return value?.id === ref.id ? value : null
  }
  async function serviceStop(ref) {
    await check()
    const before = await currentService(ref)
    if (before?.revision !== ref.revision) return notApplied(ref, 'revision-changed')
    const result = await serviceRuntime.disable(ref.id, ref.revision)
    const after = await currentService(ref)
    return result?.id === ref.id && result.revision === ref.revision && after?.revision === ref.revision && after.enabled === false ? receipt(ref) : failure('service-stop-unconfirmed')
  }
  const coordinator = createGeneratedPluginComposition({ stateDir,
    async approve(spec) { try { await check(); return same(operation.spec, spec) } catch { return false } },
    catalog: {
      async prepare(ref) {
        try { await check(); return receipt(ref) } catch { return notApplied(ref, 'revision-changed') }
      },
      async install(ref, context) {
        await check()
        const result = context.operation === 'rollback'
          ? (await catalog.getContent(ref.id)).app?.revision === ref.revision ? { ok: true, app: { id: ref.id, revision: ref.revision } } : await catalog.rollback(ref.id, ref.revision)
          : await catalog.addFromPath(path.join(operation.root, operation.sources.ui[ref.id]), undefined, ref.revision)
        return result?.ok === true && result.app?.id === ref.id && result.app.revision === ref.revision ? receipt(ref) : notApplied(ref, 'revision-changed')
      },
      async remove(ref) {
        await check()
        if ((await catalog.getContent(ref.id)).app?.revision !== ref.revision) return notApplied(ref, 'revision-changed')
        const result = await catalog.remove(ref.id, ref.revision)
        return result?.ok === true ? receipt(ref) : failure('ui-remove-unconfirmed')
      },
    },
    services: {
      async prepare(ref, context) {
        try {
          await check()
          const current = await currentService(ref)
          if (!current || current.revision !== null && !/^[a-f0-9]{64}$/.test(current.revision || '')) return notApplied(ref, 'service-selection-unavailable')
          preparedSelections.set(ref.id, current.revision === null ? 'none' : current.revision)
          if (context.operation === 'rollback') {
            return [current.revision, current.previous].includes(ref.revision) ? receipt(ref) : notApplied(ref, 'revision-changed')
          }
          const result = await serviceRuntime.prepare(path.join(operation.root, operation.sources.services[ref.id]), operation.bindings[ref.id].file, ref.revision)
          return result?.id === ref.id && result.revision === ref.revision && result.prepared === true ? receipt(ref) : notApplied(ref, 'revision-changed')
        } catch { return notApplied(ref, 'service-prepare-unavailable') }
      },
      async activate(ref) {
        await check()
        if (!preparedSelections?.has(ref.id)) return failure('service-selection-not-prepared')
        const result = await serviceRuntime.activate(ref.id, ref.revision, preparedSelections.get(ref.id)), current = await currentService(ref)
        return result?.id === ref.id && result.revision === ref.revision && current?.revision === ref.revision && current.enabled === true && current.state === 'running' ? receipt(ref) : failure('service-activation-unconfirmed')
      },
      stop: serviceStop,
    },
    async verify(selected, context) {
      await check()
      if (!selected) {
        for (const ref of context.previous.ui) if ((await catalog.getContent(ref.id)).ok) return false
        for (const ref of context.previous.services.filter(ref => context.stopServices.includes(ref.id))) if ((await currentService(ref))?.enabled !== false) return false
        return true
      }
      for (const ref of selected.ui) if ((await catalog.getContent(ref.id)).app?.revision !== ref.revision) return false
      for (const ref of selected.services) {
        const current = await currentService(ref)
        if (current?.revision !== ref.revision || current.enabled !== true || current.state !== 'running') return false
      }
      return true
    },
    async admit(selected, context) {
      await check()
      const report = JSON.parse(JSON.stringify(operation.report))
      try {
        const result = await admit(selected, context, report)
        if (result !== true && result?.ok !== true) throw Error('admission-unconfirmed')
        await check()
        return result
      } catch (error) {
        await revoke(selected, { ...context, reason: 'admission-recheck-failed' }, report)
        throw error
      }
    },
    async revoke(selected, context) {
      await check()
      const result = await revoke(selected, context, JSON.parse(JSON.stringify(operation.report)))
      await check()
      return result
    },
  })
  return {
    install(candidateRoot) { return wrap(async () => {
      const record = await fromCandidate(candidateRoot)
      return locked(async () => {
        const state = await ledger(), revision = hash(JSON.stringify(record.spec))
        if (!Object.hasOwn(state.candidates, revision) && Object.keys(state.candidates).length >= 64) throw Error('installer-plan-unavailable')
        state.candidates[revision] = record
        await save(state); operation = record
        return coordinator.install(record.spec)
      })
    }) },
    rollback(id) { return wrap(() => locked(async () => {
      const selection = await coordinator.inspect(id), state = await ledger()
      const record = state.candidates[selection.previous?.revision]
      if (!record) throw Error('installer-plan-unavailable')
      operation = { ...record, mode: 'rollback' }; await check()
      return coordinator.rollback(id)
    })) },
    remove(id) { return wrap(() => locked(async () => {
      const selection = await coordinator.inspect(id), state = await ledger()
      const record = state.candidates[selection.selection?.revision]
      if (!record) throw Error('installer-plan-unavailable')
      operation = { ...record, mode: 'remove' }; await check()
      return coordinator.remove(id)
    })) },
    inspect: id => coordinator.inspect(id),
    list: () => coordinator.list(),
  }
}

module.exports = { createGeneratedPluginInstaller }
