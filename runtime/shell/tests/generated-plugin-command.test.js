'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { createUserAppStore } = require('../src/user-app-store')
const { createUserAppControl } = require('../src/user-app-control')
const { manageGeneratedPlugin } = require('../src/generated-plugin-command')
const hash = value => createHash('sha256').update(value).digest('hex')
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value)

async function setup(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'odk-cmd-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const candidate = path.join(root, 'candidate'), ui = path.join(candidate, 'ui'), service = path.join(candidate, 'service'), privateDir = path.join(root, 'private')
  await fs.mkdir(ui, { recursive: true }); await fs.mkdir(service); await fs.mkdir(privateDir, { mode: 0o700 })
  await fs.writeFile(path.join(ui, 'manifest.json'), JSON.stringify({ schemaVersion: 1, id: 'portfolio-ui', name: 'Portfolio', version: '1', kind: 'app', dataReads: ['odk.portfolio.count'] }))
  await fs.writeFile(path.join(ui, 'index.html'), '<p>One</p>')
  const contract = { id: 'count', readings: [{ id: 'odk.portfolio.count', label: 'Count', schema: { type: 'object', properties: { count: { type: 'number' } } } }] }
  const descriptor = { schemaVersion: 1, id: 'portfolio', name: 'Portfolio', ui: [{ id: 'portfolio-ui', path: 'ui' }], services: [{ id: 'odk.portfolio', path: 'service', contract: 'count' }], contracts: [contract], dependencies: [] }
  await fs.writeFile(path.join(candidate, 'plugin.json'), JSON.stringify(descriptor))
  const approvalFile = path.join(privateDir, 'approval.json'), binding = path.join(privateDir, 'binding.json'), configurationFile = path.join(privateDir, 'selection.json'), planFile = path.join(privateDir, 'plan.json')
  await fs.writeFile(binding, '{"uid":1000,"gid":1000}', { mode: 0o600 })
  await fs.writeFile(configurationFile, JSON.stringify({ schemaVersion: 1, services: [], grants: [] }), { mode: 0o600 })
  const plan = { schemaVersion: 1, approvalFile, configurationFile, bindings: { 'odk.portfolio': binding }, queries: { 'odk.portfolio': [] } }
  const savePlan = () => fs.writeFile(planFile, JSON.stringify(plan), { mode: 0o600 })
  await savePlan()
  const calls = [], records = new Map(), fault = {}
  const catalog = createUserAppStore({ stateDir: path.join(root, 'catalog'), verify: () => true }), control = createUserAppControl(catalog)
  const requestApps = async (command, appId, sourcePath, expectedRevision, placement) => {
    calls.push(['apps', command, appId, sourcePath, expectedRevision, placement])
    if (command === 'list' && fault.list) return { ok: false, error: 'application-control-unavailable' }
    const result = await control.dispatch({ command, appId, sourcePath, expectedRevision, placement })
    if (command === 'remove' && fault.afterRemove) fault.list = true
    return result
  }
  const client = {
    async candidate(directory) {
      assert.equal(directory, candidate)
      const report = { schemaVersion: 1, id: 'portfolio', name: 'Portfolio', ui: [{ id: 'portfolio-ui', kind: 'app', revision: hash(Buffer.concat([await fs.readFile(path.join(ui, 'manifest.json')), await fs.readFile(path.join(ui, 'index.html'))])).slice(0, 32), readings: ['odk.portfolio.count'] }],
        services: [{ id: 'odk.portfolio', revision: 'a'.repeat(64), executionProfile: 'generated-v1', contract: 'count', image: 'sha256:' + 'b'.repeat(64), platform: 'linux/arm64' }], contracts: [{ ...contract, revision: hash(canonical(contract.readings)) }], dependencies: [] }
      return { ...report, revision: hash(canonical(report)), state: 'needs-operator-trust', verification: 'not_run' }
    },
    async prepare(_source, _binding, revision) { calls.push(['prepare', revision]); return { id: 'odk.portfolio', revision, prepared: true } },
    async activate(id, revision, expectedCurrentRevision) { calls.push(['activate', revision, expectedCurrentRevision]); const previous = records.get(id); if (expectedCurrentRevision !== (previous?.revision || 'none')) throw Error('revision-changed'); const record = { id, revision, previous: previous?.revision, enabled: true, state: 'running' }; records.set(id, record); return record },
    async inspect(id) { calls.push(['inspect-service', id]); return records.get(id) || { id, revision: null, previous: null } },
    async disable(id, expectedRevision) { calls.push(['disable', id, expectedRevision]); if (records.get(id)?.revision !== expectedRevision) throw Error('revision-changed'); const record = { ...records.get(id), enabled: false, state: 'disabled' }; records.set(id, record); return record },
    async authorization({ serviceId, revision }) { calls.push(['authorization']); return { approved: true, id: serviceId, revision, generation: 'odk-service-' + 'c'.repeat(32) } },
  }
  const env = { XDG_STATE_HOME: path.join(root, 'state'), ODK_GENERATED_PLUGIN_CONFIG: configurationFile, ODK_SERVICE_RUNTIME_STATE: path.join(privateDir, 'service-state') }
  await fs.mkdir(require('../src/platform').resolveShellHost({ env }).stateDir, { recursive: true, mode: 0o700 })
  const outputs = [], errors = []
  const invoke = args => manageGeneratedPlugin(args, { env, requestApps, runtimeClient: client, output: value => outputs.push(value), error: () => errors.push('sanitized-error') })
  const approve = async report => fs.writeFile(approvalFile, JSON.stringify({ schemaVersion: 1, candidateRevision: report.revision, expiresAt: Math.floor(Date.now() / 1000) + 3600, revoked: false }), { mode: 0o600 })
  return { root, candidate, ui, privateDir, approvalFile, binding, configurationFile, planFile, plan, savePlan, calls, records, client, catalog, outputs, errors, invoke, approve, fault }
}

const mutate = (f, command, target) => f.invoke(['compose', command, target, '--plan', f.planFile, '--trust'])

test('operator command invokes the installer and existing catalog with exact RPC revisions', async t => {
  const f = await setup(t), first = await f.client.candidate(f.candidate)
  await f.approve(first)
  assert.equal(await mutate(f, 'install', f.candidate), 0, JSON.stringify(f.outputs))
  assert.equal((await f.catalog.getContent('portfolio-ui')).app.revision, first.ui[0].revision)
  let selection = JSON.parse(await fs.readFile(f.configurationFile))
  assert.equal(selection.grants[0].revision, first.ui[0].revision)
  assert.equal(selection.services[0].generation, 'odk-service-' + 'c'.repeat(32))
  assert.equal(f.calls.find(call => call[0] === 'apps' && call[1] === 'add')[4], first.ui[0].revision)
  await fs.writeFile(path.join(f.ui, 'index.html'), '<p>Two</p>')
  const second = await f.client.candidate(f.candidate); await f.approve(second)
  assert.equal(await mutate(f, 'install', f.candidate), 0)
  const before = f.calls.length
  assert.equal(await f.invoke(['compose', 'list']), 0)
  assert.equal(await f.invoke(['compose', 'inspect', 'portfolio']), 0)
  assert.equal(f.calls.length, before, 'metadata commands cannot contact either lifecycle owner')
  await f.approve(first)
  assert.equal(await mutate(f, 'rollback', 'portfolio'), 0)
  assert.equal(f.calls.find(call => call[0] === 'apps' && call[1] === 'rollback')[4], first.ui[0].revision)
  assert.equal(await mutate(f, 'remove', 'portfolio'), 0)
  assert.equal(f.calls.find(call => call[0] === 'apps' && call[1] === 'remove')[4], first.ui[0].revision)
  selection = JSON.parse(await fs.readFile(f.configurationFile))
  assert.deepEqual(selection.services, []); assert.deepEqual(selection.grants, [])
})

test('no trust or malformed query plans refuse every lifecycle effect', async t => {
  const f = await setup(t); await f.approve(await f.client.candidate(f.candidate))
  assert.equal(await f.invoke(['compose', 'install', f.candidate, '--plan', f.planFile]), 1)
  assert.deepEqual(f.calls, [])
  for (const queries of [{ 'odk.portfolio': {} }, { 'odk.portfolio': '' }, { unknown: [] }]) {
    f.plan.queries = queries; await f.savePlan()
    const before = f.calls.length
    assert.equal(await mutate(f, 'install', f.candidate), 1)
    assert.equal(f.calls.length, before, 'invalid plans must be rejected before owner calls')
  }
})

test('private bindings cannot reside inside candidate bytes', async t => {
  const f = await setup(t); await f.approve(await f.client.candidate(f.candidate))
  const directory = path.join(f.candidate, 'private'); await fs.mkdir(directory, { mode: 0o700 })
  const binding = path.join(directory, 'binding.json'); await fs.writeFile(binding, '{"uid":1000,"gid":1000}', { mode: 0o600 })
  f.plan.bindings['odk.portfolio'] = binding; await f.savePlan()
  assert.equal(await mutate(f, 'install', f.candidate), 1)
  assert.deepEqual(f.calls, [])
})

test('partial admission is revoked and unrelated configured readings remain owned', async t => {
  const f = await setup(t), report = await f.client.candidate(f.candidate)
  const other = { serviceId: 'odk.other', revision: 'd'.repeat(64), generation: 'other-generation-12345', ipcDirectory: path.join(f.privateDir, 'other-generation-12345'), readings: [{ id: 'odk.other.count', label: 'Other', schema: { type: 'object', properties: { count: { type: 'number' } } } }], queryReadings: [] }
  const otherGrant = { appId: 'other-ui', revision: 'e'.repeat(32), readings: ['odk.other.count'] }
  await fs.writeFile(f.configurationFile, JSON.stringify({ schemaVersion: 1, services: [other], grants: [otherGrant] }), { mode: 0o600 })
  await f.approve(report)
  const authorization = f.client.authorization
  f.client.authorization = async request => {
    const result = await authorization(request)
    const approval = JSON.parse(await fs.readFile(f.approvalFile)); approval.revoked = true
    await fs.writeFile(f.approvalFile, JSON.stringify(approval), { mode: 0o600 })
    return result
  }
  assert.equal(await mutate(f, 'install', f.candidate), 1)
  const selected = JSON.parse(await fs.readFile(f.configurationFile))
  assert.deepEqual(selected.services, [other]); assert.deepEqual(selected.grants, [otherGrant])
  assert.equal(f.outputs.at(-1).error, 'composition-outcome-unknown')
  assert.ok(!JSON.stringify(f.outputs).includes(f.root))
})

test('an unavailable catalog cannot prove successful removal', async t => {
  const f = await setup(t); await f.approve(await f.client.candidate(f.candidate))
  assert.equal(await mutate(f, 'install', f.candidate), 0)
  f.fault.afterRemove = true
  assert.equal(await mutate(f, 'remove', 'portfolio'), 1)
  assert.equal(f.outputs.at(-1).ok, false)
  assert.equal(f.outputs.at(-1).error, 'composition-outcome-unknown')
})

test('operator lock recovery requires exact private proof and never invokes a lifecycle owner', async t => {
  const f = await setup(t), stateDir = path.join(require('../src/platform').resolveShellHost({ env: {
    XDG_STATE_HOME: path.join(f.root, 'state'),
  } }).stateDir, 'plugin-compositions')
  await fs.mkdir(stateDir, { mode: 0o700 })
  const ownerToken = '12345678-1234-4234-9234-123456789abc'
  await fs.writeFile(path.join(stateDir, 'installer.lock'), JSON.stringify({ ownerToken }), { mode: 0o600 })
  assert.equal(await f.invoke(['compose', 'lock']), 0)
  assert.equal(f.outputs.at(-1).lock.ownerToken, ownerToken)
  const proof = path.join(f.privateDir, 'recovery.json')
  await fs.writeFile(proof, JSON.stringify({ schemaVersion: 1, ownerToken, ownerStopped: true }), { mode: 0o600 })
  assert.equal(await f.invoke(['compose', 'recover-lock', proof]), 1)
  assert.equal(await f.invoke(['compose', 'recover-lock', proof, '--trust']), 0)
  assert.equal(f.outputs.at(-1).recovered, true)
  await assert.rejects(fs.lstat(path.join(stateDir, 'installer.lock')), { code: 'ENOENT' })
  assert.deepEqual(f.calls, [])
})

test('operator removal can clean exact resources after approval and bindings are removed', async t => {
  const f = await setup(t)
  await f.approve(await f.client.candidate(f.candidate))
  assert.equal(await mutate(f, 'install', f.candidate), 0)
  await fs.unlink(f.approvalFile); await fs.unlink(f.binding)
  assert.equal(await mutate(f, 'remove', 'portfolio'), 0, JSON.stringify(f.outputs.at(-1)))
  assert.equal(f.records.get('odk.portfolio').enabled, false)
  assert.deepEqual(JSON.parse(await fs.readFile(f.configurationFile)), { schemaVersion: 1, services: [], grants: [] })
})
