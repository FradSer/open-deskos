'use strict'

const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { resolveShellHost } = require('./platform')
const { createGeneratedPluginInstaller } = require('./generated-plugin-installer')
const { createGeneratedPluginComposition } = require('./generated-plugin-composition')
const { createServiceRuntimeClient } = require('./service-runtime-client')
const { readPrivateSelection } = require('./generated-service-platform')
const { reconcileServiceDataChannel } = require('./service-data-channel')
const { parseDataReads } = require('./user-app-data')

async function privateJson(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || await fs.realpath(file) !== file) throw Error('invalid-private-plan')
  const directory = await fs.lstat(path.dirname(file))
  if (!directory.isDirectory() || directory.uid !== process.getuid?.() || directory.mode & 0o077) throw Error('invalid-private-plan')
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.uid !== process.getuid?.() || before.mode & 0o077 || before.nlink !== 1 || before.size > 65536) throw Error('invalid-private-plan')
    const buffer = Buffer.alloc(65537)
    let bytesRead = 0
    while (bytesRead < buffer.length) {
      const chunk = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead)
      if (!chunk.bytesRead) break
      bytesRead += chunk.bytesRead
    }
    const after = await handle.stat(), current = await fs.lstat(file)
    if (bytesRead > 65536 || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || current.ino !== before.ino || current.dev !== before.dev) throw Error('invalid-private-plan')
    return JSON.parse(buffer.subarray(0, bytesRead))
  } finally { await handle.close() }
}

function serviceState(env) {
  return env.ODK_SERVICE_RUNTIME_STATE || path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'odk-service-runtime')
}

async function manageGeneratedPlugin(args, { env = process.env, requestApps, runtimeClient,
  output = value => console.log(JSON.stringify(value)), error = () => console.error('Generated plugin operation failed; check exact candidates, private approvals, and recovery state.') } = {}) {
  try {
    const command = args[1], host = resolveShellHost({ env }), stateDir = path.join(host.stateDir, 'plugin-compositions')
    const client = runtimeClient || createServiceRuntimeClient({ stateDir: serviceState(env), env })
    if (command === 'lock') {
      if (args.length !== 2) throw Error('invalid-command')
      const { inspectInstallerLock } = require('./generated-plugin-installer-lock')
      output({ ok: true, lock: await inspectInstallerLock(stateDir) })
      return 0
    }
    if (command === 'recover-lock') {
      if (args.length !== 4 || args[3] !== '--trust') throw Error('invalid-command')
      const receipt = await privateJson(args[2])
      if (!receipt || Object.keys(receipt).sort().join(',') !== 'ownerStopped,ownerToken,schemaVersion' || receipt.schemaVersion !== 1) throw Error('invalid-recovery-receipt')
      const { recoverInstallerLock } = require('./generated-plugin-installer-lock')
      output(await recoverInstallerLock({ stateDir, ownerToken: receipt.ownerToken, ownerStopped: receipt.ownerStopped }))
      return 0
    }
    if (args[0] === 'recover-generated-ipc') {
      if (args.length !== 3 || args[2] !== '--trust') throw Error('invalid-command')
      const config = await readPrivateSelection(env.ODK_GENERATED_PLUGIN_CONFIG)
      const record = config.services.find(item => item.serviceId === command)
      if (!record) throw Error('unknown-service')
      output(await reconcileServiceDataChannel({ directory: record.ipcDirectory, ...record, authorize: () => client.authorize(record) }))
      return 0
    }
    if (command === 'list' || command === 'inspect') {
      if (args.length !== (command === 'list' ? 2 : 3)) throw Error('invalid-command')
      const control = createGeneratedPluginComposition({ stateDir })
      output(await (command === 'list' ? control.list() : control.inspect(args[2])))
      return 0
    }
    if (!['install', 'rollback', 'remove'].includes(command) || args.length !== 6 || args[3] !== '--plan' || args[5] !== '--trust') throw Error('invalid-command')
    const planFile = args[4], plan = await privateJson(planFile)
    if (!plan || plan.schemaVersion !== 1 || Object.keys(plan).some(key => !['schemaVersion', 'approvalFile', 'bindings', 'queries', 'configurationFile'].includes(key))
      || !plan.bindings || typeof plan.bindings !== 'object' || Array.isArray(plan.bindings) || !plan.queries || typeof plan.queries !== 'object' || Array.isArray(plan.queries)
      || plan.configurationFile !== env.ODK_GENERATED_PLUGIN_CONFIG || !path.isAbsolute(plan.configurationFile || '') || !path.isAbsolute(plan.approvalFile || '')) throw Error('invalid-private-plan')
    if (typeof requestApps !== 'function') throw Error('application-control-unavailable')
    const serviceId = id => typeof id === 'string' && id.length <= 64 && /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/.test(id)
    for (const [id, binding] of Object.entries(plan.bindings)) {
      if (!serviceId(id) || typeof binding !== 'string' || !path.isAbsolute(binding)) throw Error('invalid-private-binding')
      if (command !== 'remove') {
        if (await fs.realpath(binding) !== binding) throw Error('invalid-private-binding')
        await privateJson(binding)
      }
    }
    for (const [id, readings] of Object.entries(plan.queries)) {
      if (!serviceId(id) || !Object.hasOwn(plan.bindings, id) || !Array.isArray(readings)) throw Error('invalid-private-queries')
      if (readings.length) parseDataReads(readings)
    }
    const configurationDirectory = path.dirname(plan.configurationFile)
    if (path.resolve(plan.configurationFile) !== plan.configurationFile || await fs.realpath(configurationDirectory) !== configurationDirectory) throw Error('invalid-private-plan')
    const configurationInfo = await fs.lstat(configurationDirectory)
    if (!configurationInfo.isDirectory() || configurationInfo.uid !== process.getuid?.() || configurationInfo.mode & 0o077) throw Error('invalid-private-plan')
    if (command === 'install') {
      const candidate = await fs.realpath(args[2])
      if (planFile === candidate || planFile.startsWith(candidate + path.sep)
        || plan.configurationFile === candidate || plan.configurationFile.startsWith(candidate + path.sep)
        || plan.approvalFile === candidate || plan.approvalFile.startsWith(candidate + path.sep)
        || Object.values(plan.bindings).some(file => file === candidate || file.startsWith(candidate + path.sep))) throw Error('private-plan-in-package')
    }
    const readSelection = async () => {
      try { return await readPrivateSelection(plan.configurationFile) }
      catch (failure) { if (failure.code === 'ENOENT') return { schemaVersion: 1, services: [], grants: [] }; throw failure }
    }
    async function writeSelection(previous, next) {
      if (!isDeepStrictEqual(plan, await privateJson(planFile)) || !isDeepStrictEqual(previous, await readSelection())) throw Error('private-plan-changed')
      const directory = path.dirname(plan.configurationFile)
      if (await fs.realpath(directory) !== directory) throw Error('unsafe-private-directory')
      const info = await fs.lstat(directory)
      if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o077) throw Error('unsafe-private-directory')
      const temporary = path.join(directory, '.plugin-selection-' + randomUUID())
      const file = await fs.open(temporary, 'wx', 0o600)
      try { await file.writeFile(JSON.stringify(next)); await file.sync() } finally { await file.close() }
      try {
        await readPrivateSelection(temporary)
        if (!isDeepStrictEqual(plan, await privateJson(planFile)) || !isDeepStrictEqual(previous, await readSelection())) throw Error('private-plan-changed')
        await fs.rename(temporary, plan.configurationFile)
        const parent = await fs.open(directory, 'r')
        try { await parent.sync() } finally { await parent.close() }
      } finally { await fs.unlink(temporary).catch(failure => { if (failure.code !== 'ENOENT') throw failure }) }
    }
    const catalog = {
      async getContent(id) {
        const result = await requestApps('list')
        if (result?.ok !== true || !Array.isArray(result.apps)) throw Error('application-control-unavailable')
        const app = result.apps.find(item => item.id === id)
        return app ? { ok: true, app } : { ok: false, error: 'not-found' }
      },
      addFromPath: (source, placement, expected) => requestApps('add', undefined, source, expected, placement),
      rollback: (id, expected) => requestApps('rollback', id, undefined, expected),
      remove: (id, expected) => requestApps('remove', id, undefined, expected),
    }
    const installer = createGeneratedPluginInstaller({ stateDir, catalog, serviceRuntime: client, capture: root => client.candidate(root),
      approvalFile: plan.approvalFile, bindings: plan.bindings,
      async admit(selected, context, report) {
        const previous = await readSelection(), next = structuredClone(previous)
        const selectedUi = new Map(selected.ui.map(ref => [ref.id, ref]))
        next.grants = next.grants.filter(grant => !selectedUi.has(grant.appId))
        for (const ui of report.ui) if (selectedUi.get(ui.id)?.revision === ui.revision && ui.readings.length) {
          next.grants.push({ appId: ui.id, revision: ui.revision, readings: ui.readings })
        }
        for (const service of selected.services) {
          const reference = report.services.find(ref => ref.id === service.id && ref.revision === service.revision)
          const contract = report.contracts.find(item => item.id === reference?.contract && item.revision === service.contractRevision)
          if (!contract) throw Error('data-contract-changed')
          const admission = await client.authorization({ serviceId: service.id, revision: service.revision })
          next.services = next.services.filter(record => record.serviceId !== service.id)
          next.services.push({ serviceId: service.id, revision: service.revision, generation: admission.generation,
            ipcDirectory: path.join(path.dirname(serviceState(env)), 'odk-service-ipc', admission.generation),
            readings: contract.readings, queryReadings: plan.queries[service.id] || [] })
        }
        await writeSelection(previous, next)
        return true
      },
      async revoke(selected, context) {
        const previous = await readSelection(), ui = new Map(selected?.ui?.map(ref => [ref.id, ref.revision]) || [])
        const preserved = new Set(context.preservedServices || [])
        const stops = new Set(context.reason === 'admission-recheck-failed'
          ? (selected?.services || []).filter(ref => !preserved.has(ref.id)).map(ref => ref.id) : context.stopServices || [])
        await writeSelection(previous, { schemaVersion: 1, services: previous.services.filter(record => !stops.has(record.serviceId)),
          grants: previous.grants.filter(grant => ui.get(grant.appId) !== grant.revision) })
        return true
      },
    })
    const result = await installer[command](args[2])
    output(result)
    return result.ok ? 0 : 1
  } catch { error(); return 1 }
}

module.exports = { manageGeneratedPlugin }
