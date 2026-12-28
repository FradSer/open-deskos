'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { createUserAppStore } = require('../src/user-app-store')
const { createGeneratedPluginInstaller } = require('../src/generated-plugin-installer')
const { integrationPath } = require('./helpers/repo-root')
const run = promisify(execFile), hash = bytes => createHash('sha256').update(bytes).digest('hex')
const launcher = integrationPath('service-runtime/service_runtime.py', __dirname)

async function setup(t, overrides = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'odk-inst-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const candidate = path.join(root, 'candidate'), privateDir = path.join(root, 'private'), ui = path.join(candidate, 'ui'), service = path.join(candidate, 'service')
  await fs.mkdir(ui, { recursive: true }); await fs.mkdir(service); await fs.mkdir(privateDir, { mode: 0o700 })
  await fs.writeFile(path.join(ui, 'manifest.json'), JSON.stringify({ schemaVersion: 1, id: 'portfolio-ui', name: 'Portfolio', version: '1', kind: 'app', dataReads: ['odk.portfolio.count'] }))
  await fs.writeFile(path.join(ui, 'index.html'), '<p>Revision one</p>')
  const worker = 'print("fixture only")'
  await fs.writeFile(path.join(service, 'worker.py'), worker)
  await fs.writeFile(path.join(service, 'service.json'), JSON.stringify({ schemaVersion: 1, id: 'odk.portfolio', name: 'Portfolio', version: '1', executionProfile: 'generated-v1', runtime: { kind: 'docker', image: 'sha256:' + 'a'.repeat(64), platform: 'linux/arm64' }, files: [{ path: 'worker.py', sha256: hash(worker) }], health: { kind: 'exec', argv: ['true'], timeoutSeconds: 1 } }))
  await fs.writeFile(path.join(candidate, 'plugin.json'), JSON.stringify({ schemaVersion: 1, id: 'portfolio', name: 'Portfolio', ui: [{ id: 'portfolio-ui', path: 'ui' }], services: [{ id: 'odk.portfolio', path: 'service', contract: 'count' }], contracts: [{ id: 'count', readings: [{ id: 'odk.portfolio.count', label: 'Count', schema: { type: 'object', properties: { count: { type: 'number' } } } }] }], dependencies: [] }))
  const approvalFile = path.join(privateDir, 'approval.json'), binding = path.join(privateDir, 'binding.json')
  await fs.writeFile(binding, JSON.stringify({ uid: process.getuid(), gid: process.getgid() }), { mode: 0o600 })
  const capture = async directory => JSON.parse((await run('python3', [launcher, 'candidate', directory], { timeout: 5000, maxBuffer: 65536 })).stdout)
  const calls = [], records = new Map()
  let verifications = 0
  const catalog = createUserAppStore({ stateDir: path.join(root, 'catalog'), verify: () => { verifications++; return true } })
  const serviceRuntime = {
    async prepare(source, configFile, revision) { calls.push(['prepare', revision]); assert.equal(source, service); assert.equal(configFile, binding); return { id: 'odk.portfolio', revision, prepared: true } },
    async activate(id, revision, expectedCurrentRevision) { calls.push(['activate', revision, expectedCurrentRevision]); const old = records.get(id); if (expectedCurrentRevision !== (old?.revision || 'none')) throw Error('revision-changed'); const record = { id, revision, previous: old?.revision === revision ? old.previous : old?.revision, enabled: true, state: 'running' }; records.set(id, record); return record },
    async inspect(id) { return records.get(id) || { id, revision: null, previous: null, enabled: false, state: 'unconfigured' } },
    async disable(id, expectedRevision) { calls.push(['disable', id, expectedRevision]); if (records.get(id)?.revision !== expectedRevision) throw Error('revision-changed'); const record = { ...records.get(id), enabled: false, state: 'disabled' }; records.set(id, record); return record },
  }
  const options = { stateDir: path.join(root, 'installer'), catalog, capture, serviceRuntime, approvalFile, bindings: { 'odk.portfolio': binding },
    admit: async () => { calls.push(['admit']); return true }, revoke: async () => { calls.push(['revoke']); return true }, ...overrides }
  const approve = async report => fs.writeFile(approvalFile, JSON.stringify({ schemaVersion: 1, candidateRevision: report.revision, expiresAt: Math.floor(Date.now() / 1000) + 3600, revoked: false }), { mode: 0o600 })
  return { root, candidate, ui, service, capture, calls, records, catalog, approvalFile, binding, options, approve, verifications: () => verifications, installer: createGeneratedPluginInstaller(options) }
}

test('concrete owners install, update, restart, roll back retained bytes, and remove', async t => {
  const f = await setup(t), first = await f.capture(f.candidate)
  await f.approve(first)
  const installed = await f.installer.install(f.candidate)
  assert.equal(installed.ok, true, JSON.stringify(installed))
  assert.equal((await f.catalog.getContent('portfolio-ui')).app.revision, first.ui[0].revision)
  assert.equal(f.verifications(), 1)
  assert.equal(f.calls.filter(call => call[0] === 'activate').length, 1)
  await fs.writeFile(path.join(f.ui, 'index.html'), '<p>Revision two</p>')
  const second = await f.capture(f.candidate); await f.approve(second)
  assert.equal((await f.installer.install(f.candidate)).ok, true)
  assert.equal(f.calls.filter(call => call[0] === 'activate').length, 1, 'UI changes must retain the Service')
  const restarted = createGeneratedPluginInstaller(f.options)
  await f.approve(first)
  assert.equal((await restarted.rollback('portfolio')).ok, true)
  assert.equal((await f.catalog.getContent('portfolio-ui')).html, '<p>Revision one</p>')
  assert.equal((await restarted.remove('portfolio')).ok, true)
  assert.equal((await f.catalog.getContent('portfolio-ui')).ok, false)
  assert.equal(f.records.get('odk.portfolio').enabled, false)
})

test('missing, expired and revoked approval or missing host admission cannot run owners', async t => {
  const f = await setup(t), report = await f.capture(f.candidate)
  assert.equal((await f.installer.install(f.candidate)).ok, false)
  for (const approval of [
    { schemaVersion: 1, candidateRevision: report.revision, expiresAt: 1, revoked: false },
    { schemaVersion: 1, candidateRevision: report.revision, expiresAt: Math.floor(Date.now() / 1000) + 3600, revoked: true },
  ]) {
    await fs.writeFile(f.approvalFile, JSON.stringify(approval), { mode: 0o600 })
    assert.equal((await f.installer.install(f.candidate)).ok, false)
  }
  await f.approve(report)
  assert.equal((await createGeneratedPluginInstaller({ ...f.options, admit: undefined }).install(f.candidate)).ok, false)
  assert.deepEqual(f.calls, []); assert.equal(f.verifications(), 0)
})

test('candidate changes after Service preparation cannot install different UI bytes or grant authority', async t => {
  const f = await setup(t), report = await f.capture(f.candidate)
  await f.approve(report)
  const prepare = f.options.serviceRuntime.prepare
  f.options.serviceRuntime.prepare = async (...args) => { const result = await prepare(...args); await fs.writeFile(path.join(f.ui, 'index.html'), '<p>Changed after capture</p>'); return result }
  const result = await f.installer.install(f.candidate)
  assert.equal(result.ok, false)
  assert.equal((await f.catalog.getContent('portfolio-ui')).ok, false)
  assert.equal(f.calls.some(call => ['activate', 'admit'].includes(call[0])), false)
  assert.ok(!JSON.stringify(result).includes(f.root))
})

test('host admission receives captured metadata and is revoked when approval changes while admitting', async t => {
  const f = await setup(t), report = await f.capture(f.candidate)
  await f.approve(report)
  let granted = false, seenReport
  const installer = createGeneratedPluginInstaller({ ...f.options,
    admit: async (_selection, _context, captured) => { granted = true; seenReport = captured; const approval = JSON.parse(await fs.readFile(f.approvalFile)); approval.revoked = true; await fs.writeFile(f.approvalFile, JSON.stringify(approval), { mode: 0o600 }); return true },
    revoke: async (_selection, context, captured) => { assert.equal(context.reason, 'admission-recheck-failed'); assert.equal(captured.revision, report.revision); granted = false; return true },
  })
  assert.equal((await installer.install(f.candidate)).ok, false)
  assert.equal(granted, false)
  assert.deepEqual(seenReport.contracts, report.contracts)
  assert.equal(seenReport.ui[0].readings[0], 'odk.portfolio.count')
  assert.ok(!JSON.stringify(seenReport).includes(f.root))
})

test('changed private bindings cannot acquire Service or data authority', async t => {
  const f = await setup(t), report = await f.capture(f.candidate)
  await f.approve(report)
  const prepare = f.options.serviceRuntime.prepare
  f.options.serviceRuntime.prepare = async (...args) => { const result = await prepare(...args); await fs.writeFile(f.binding, '{"uid":123,"gid":123}', { mode: 0o600 }); return result }
  assert.equal((await f.installer.install(f.candidate)).ok, false)
  assert.equal(f.calls.some(call => ['activate', 'admit'].includes(call[0])), false)
  assert.equal(f.verifications(), 0)
})

test('ambiguous host admission is revoked and cannot report a selected active composition', async t => {
  const f = await setup(t), report = await f.capture(f.candidate)
  await f.approve(report)
  let granted = false
  const installer = createGeneratedPluginInstaller({ ...f.options,
    admit: async () => { granted = true; throw Error('private detail must remain hidden') },
    revoke: async () => { granted = false; return true },
  })
  const result = await installer.install(f.candidate)
  assert.equal(result.ok, false); assert.equal(granted, false)
  assert.equal((await installer.inspect('portfolio')).selection?.active, false)
  assert.ok(!JSON.stringify(result).includes('private detail'))
})

test('a selection changed after preparation cannot be overwritten during activation', async t => {
  const f = await setup(t), report = await f.capture(f.candidate)
  await f.approve(report)
  const prepare = f.options.serviceRuntime.prepare, replacement = 'f'.repeat(64)
  f.options.serviceRuntime.prepare = async (...args) => {
    const result = await prepare(...args)
    f.records.set('odk.portfolio', { id: 'odk.portfolio', revision: replacement, enabled: true, state: 'running' })
    return result
  }
  assert.equal((await f.installer.install(f.candidate)).ok, false)
  assert.deepEqual(f.calls.find(call => call[0] === 'activate'), ['activate', report.services[0].revision, 'none'])
  assert.equal(f.records.get('odk.portfolio').revision, replacement)
  assert.equal(f.calls.some(call => call[0] === 'admit'), false)
  assert.equal((await f.catalog.getContent('portfolio-ui')).ok, false)
})

test('Service revision replacement and rollback use captured selection comparisons', async t => {
  const f = await setup(t), first = await f.capture(f.candidate)
  await f.approve(first); assert.equal((await f.installer.install(f.candidate)).ok, true)
  const worker = 'print("fixture revision two")'
  await fs.writeFile(path.join(f.service, 'worker.py'), worker)
  const manifestPath = path.join(f.service, 'service.json'), manifest = JSON.parse(await fs.readFile(manifestPath))
  manifest.files[0].sha256 = hash(worker)
  await fs.writeFile(manifestPath, JSON.stringify(manifest))
  const second = await f.capture(f.candidate)
  await f.approve(second); assert.equal((await f.installer.install(f.candidate)).ok, true)
  await f.approve(first); assert.equal((await f.installer.rollback('portfolio')).ok, true)
  assert.deepEqual(f.calls.filter(call => call[0] === 'activate'), [
    ['activate', first.services[0].revision, 'none'],
    ['activate', second.services[0].revision, first.services[0].revision],
    ['activate', first.services[0].revision, second.services[0].revision],
  ])
  assert.deepEqual(f.calls.filter(call => call[0] === 'disable').map(call => call[2]), [first.services[0].revision, second.services[0].revision])
})

test('explicit exact removal remains available after approval expires or bindings disappear', async t => {
  for (const condition of ['revoked', 'expired', 'missing']) {
    const f = await setup(t), report = await f.capture(f.candidate)
    await f.approve(report); assert.equal((await f.installer.install(f.candidate)).ok, true)
    if (condition === 'missing') {
      await fs.unlink(f.approvalFile); await fs.unlink(f.binding)
    } else {
      const value = JSON.parse(await fs.readFile(f.approvalFile))
      if (condition === 'revoked') value.revoked = true
      else value.expiresAt = 1
      await fs.writeFile(f.approvalFile, JSON.stringify(value), { mode: 0o600 })
    }
    const before = f.calls.length
    assert.equal((await f.installer.remove('portfolio')).ok, true, condition)
    assert.equal((await f.catalog.getContent('portfolio-ui')).ok, false)
    assert.equal(f.records.get('odk.portfolio').enabled, false)
    assert.ok(f.calls.slice(before).some(call => call[0] === 'revoke'))
    assert.equal(f.calls.slice(before).some(call => ['prepare', 'activate', 'admit'].includes(call[0])), false)
  }
})
