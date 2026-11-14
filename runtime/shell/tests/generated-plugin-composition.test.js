'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createGeneratedPluginComposition } = require('../src/generated-plugin-composition')

const UI = 'a'.repeat(32)
const SERVICE = 'b'.repeat(64)
const CONTRACT = 'c'.repeat(64)
const nextUI = 'd'.repeat(32)
const spec = (fields = {}) => ({ schemaVersion: 1, id: 'portfolio', ui: [{ id: 'portfolio-widget', revision: UI }],
  services: [{ id: 'odk.portfolio.worker', revision: SERVICE, contractRevision: CONTRACT }], contractRevision: CONTRACT, ...fields })

async function setup(t, overrides = {}) {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-composition-'))
  const root = await fs.realpath(temporary)
  await fs.chmod(root, 0o700)
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const calls = []
  const receipt = (kind, method) => async (ref, context) => {
    calls.push([kind, method, ref.id, ref.revision, context.generation])
    return { ok: true, id: ref.id, revision: ref.revision }
  }
  const options = {
    stateDir: root,
    catalog: { prepare: receipt('ui', 'prepare'), install: receipt('ui', 'install'), remove: receipt('ui', 'remove') },
    services: { prepare: receipt('service', 'prepare'), activate: receipt('service', 'activate'), stop: receipt('service', 'stop') },
    approve: async (_selection, context) => { calls.push(['approve', context.operation]); return true },
    verify: async (_selection, context) => { calls.push(['verify', context.operation]); return true },
    admit: async (selection) => {
      const state = JSON.parse(await fs.readFile(path.join(root, 'compositions.json'), 'utf8'))
      assert.equal(state.selections[selection.id].selected.generation, selection.generation)
      calls.push(['admit', selection.generation])
      return true
    },
    revoke: async (_selection, context) => { calls.push(['revoke', context.stopServices]); return true },
    ...overrides,
  }
  return { root, calls, options, coordinator: createGeneratedPluginComposition(options) }
}

test('exact lifecycle receipts commit before admission and persist private metadata', async t => {
  const { root, calls, coordinator } = await setup(t)
  const installed = await coordinator.install(spec())
  assert.equal(installed.ok, true)
  assert.equal(installed.selection.active, true)
  assert.match(installed.selection.revision, /^[a-f0-9]{64}$/)
  assert.match(installed.selection.generation, /^[a-f0-9-]{36}$/)
  assert.ok(calls.findIndex(call => call[0] === 'verify') < calls.findIndex(call => call[0] === 'admit'))
  assert.equal((await fs.stat(path.join(root, 'compositions.json'))).mode & 0o777, 0o600)
  const before = calls.length
  assert.equal((await coordinator.list()).compositions.length, 1)
  assert.equal((await coordinator.inspect('portfolio')).selection.ui[0].revision, UI)
  assert.equal(calls.length, before, 'metadata inspection must not contact providers or run lifecycle work')
})

test('UI-only updates preserve Service generation and never restart its process', async t => {
  const { calls, coordinator } = await setup(t)
  const first = await coordinator.install(spec())
  const updated = await coordinator.install(spec({ ui: [{ id: 'portfolio-widget', revision: nextUI }] }))
  assert.equal(updated.ok, true)
  assert.notEqual(updated.selection.generation, first.selection.generation)
  assert.equal(updated.selection.services[0].generation, first.selection.services[0].generation)
  assert.equal(calls.filter(call => call[0] === 'service' && call[1] === 'activate').length, 1)
})

test('a lifecycle exception persists unknown outcome and restart never replays it', async t => {
  const fixture = await setup(t)
  fixture.options.services.activate = async () => { throw Error('secret provider failure') }
  const result = await fixture.coordinator.install(spec())
  assert.deepEqual(result, { ok: false, error: 'composition-outcome-unknown' })
  const saved = await fixture.coordinator.inspect('portfolio')
  assert.equal(saved.operation.phase, 'unknown')
  const restarted = createGeneratedPluginComposition(fixture.options)
  const before = fixture.calls.length
  assert.equal((await restarted.install(spec())).error, 'composition-reconciliation-required')
  assert.equal(fixture.calls.length, before)
  const restored = await restarted.reconcile('portfolio', async operation => ({
    operationId: operation.operationId, ownerStopped: true, resourcesSettled: true, selected: 'previous', active: false,
  }))
  assert.equal(restored.ok, true)
  assert.equal(fixture.calls.filter(call => call[0] === 'service' && call[1] === 'activate').length, 0)
})

test('a definite not-applied preparation failure is not an unknown activation', async t => {
  const fixture = await setup(t)
  fixture.options.catalog.prepare = async () => ({ ok: false, outcome: 'not-applied' })
  const result = await fixture.coordinator.install(spec())
  assert.deepEqual(result, { ok: false, error: 'composition-operation-failed' })
  assert.equal((await fixture.coordinator.inspect('portfolio')).operation.phase, 'failed')
  assert.equal(fixture.calls.some(call => call[1] === 'activate'), false)
})

test('missing approval, verification, or admission rejects all lifecycle work', async t => {
  for (const missing of ['approve', 'verify', 'admit', 'revoke']) {
    const fixture = await setup(t, { [missing]: undefined })
    assert.equal((await fixture.coordinator.install(spec())).error, 'composition-host-capability-unavailable')
    assert.equal(fixture.calls.length, 0)
  }
})

test('denied rollback leaves current code selected without restoring revoked authority', async t => {
  const fixture = await setup(t)
  await fixture.coordinator.install(spec())
  await fixture.coordinator.install(spec({ ui: [{ id: 'portfolio-widget', revision: nextUI }] }))
  fixture.options.approve = async (_selection, context) => context.operation !== 'rollback'
  const before = fixture.calls.length
  const result = await fixture.coordinator.rollback('portfolio')
  assert.equal(result.error, 'needs-operator-trust')
  assert.equal((await fixture.coordinator.inspect('portfolio')).selection.ui[0].revision, nextUI)
  assert.equal(fixture.calls.length, before)
})

test('shared updates validate every reference and removal stops only the last owner', async t => {
  const fixture = await setup(t)
  const shared = [{ id: 'odk.portfolio.worker', revision: SERVICE, contractRevision: CONTRACT, shared: true }]
  assert.equal((await fixture.coordinator.install(spec({ services: shared }))).ok, true)
  const second = spec({ id: 'portfolio-two', ui: [{ id: 'portfolio-two-widget', revision: UI }], services: shared })
  assert.equal((await fixture.coordinator.install(second)).ok, true)
  assert.equal(fixture.calls.filter(call => call[0] === 'service' && call[1] === 'activate').length, 1)
  const conflict = { ...second, services: [{ ...shared[0], revision: 'e'.repeat(64) }] }
  assert.equal((await fixture.coordinator.install(conflict)).error, 'incompatible-shared-service')
  assert.equal((await fixture.coordinator.remove('portfolio')).ok, true)
  assert.equal(fixture.calls.filter(call => call[0] === 'service' && call[1] === 'stop').length, 0)
  assert.deepEqual(fixture.calls.findLast(call => call[0] === 'revoke')[1], [])
  assert.equal((await fixture.coordinator.remove('portfolio-two')).ok, true)
  assert.equal(fixture.calls.filter(call => call[0] === 'service' && call[1] === 'stop').length, 1)
})

test('a retained shared owner grant is checked before adding another consumer', async t => {
  const fixture = await setup(t)
  const services = [{ id: 'odk.portfolio.worker', revision: SERVICE, contractRevision: CONTRACT, shared: true }]
  await fixture.coordinator.install(spec({ services }))
  fixture.options.approve = async (_selection, context) => context.operation !== 'retain'
  const second = spec({ id: 'portfolio-two', ui: [{ id: 'portfolio-two-widget', revision: UI }], services })
  assert.equal((await fixture.coordinator.install(second)).error, 'needs-operator-trust')
  assert.equal(fixture.calls.filter(call => call[0] === 'service' && call[1] === 'activate').length, 1)
})

test('incorrect adapter revision receipts never become a selected composition', async t => {
  const fixture = await setup(t)
  fixture.options.services.activate = async ref => ({ ok: true, id: ref.id, revision: 'f'.repeat(64) })
  assert.equal((await fixture.coordinator.install(spec())).error, 'composition-outcome-unknown')
  assert.equal((await fixture.coordinator.inspect('portfolio')).selection, null)
})

test('an admission failure after commit stays inactive and needs observed recovery', async t => {
  const fixture = await setup(t, { admit: async () => { throw Error('private admission failure') } })
  assert.equal((await fixture.coordinator.install(spec())).error, 'composition-outcome-unknown')
  const current = await fixture.coordinator.inspect('portfolio')
  assert.equal(current.selection.active, false)
  assert.equal(current.operation.phase, 'unknown')
  assert.equal((await fixture.coordinator.remove('portfolio')).error, 'composition-reconciliation-required')
})

test('unsafe storage and private fields fail closed without permission repair', async t => {
  const fixture = await setup(t)
  assert.equal((await fixture.coordinator.install({ ...spec(), endpoint: 'private-nas' })).error, 'invalid-composition')
  await fs.chmod(fixture.root, 0o755)
  assert.equal((await fixture.coordinator.install(spec())).error, 'composition-state-unavailable')
  assert.equal((await fs.stat(fixture.root)).mode & 0o777, 0o755)
  assert.equal(fixture.calls.length, 0)
})

test('concurrent mutations serialize and cross-instance locks refuse duplicate work', async t => {
  const fixture = await setup(t)
  let enter, finish
  const entered = new Promise(resolve => { enter = resolve })
  const released = new Promise(resolve => { finish = resolve })
  fixture.options.services.activate = async (ref) => { enter(); await released; return { ok: true, id: ref.id, revision: ref.revision } }
  const pending = fixture.coordinator.install(spec())
  await entered
  const another = createGeneratedPluginComposition(fixture.options)
  assert.equal((await another.install(spec())).error, 'composition-busy')
  finish()
  assert.equal((await pending).ok, true)
})

test('positive host observation archives an abandoned exact lock without replaying effects', async t => {
  const fixture = await setup(t)
  fixture.options.services.activate = async () => { throw Error('unknown activation') }
  await fixture.coordinator.install(spec())
  const token = 'observed-abandoned-owner'
  await fs.writeFile(path.join(fixture.root, 'composition.lock'), JSON.stringify({ token }), { mode: 0o600 })
  const before = fixture.calls.filter(call => ['ui', 'service'].includes(call[0])).length
  const result = await fixture.coordinator.reconcile('portfolio', async (operation, owner) => ({
    operationId: operation.operationId, ownerStopped: true, resourcesSettled: true,
    selected: 'previous', active: false, ownerToken: owner.ownerToken,
  }))
  assert.equal(result.ok, true)
  assert.equal(fixture.calls.filter(call => ['ui', 'service'].includes(call[0])).length, before)
  const archived = (await fs.readdir(fixture.root)).find(name => name.startsWith('.composition-recovery-'))
  assert.equal(JSON.parse(await fs.readFile(path.join(fixture.root, archived), 'utf8')).token, token)
})

test('reconciliation excludes concurrent writers and requires confirmed resource settlement', async t => {
  const fixture = await setup(t)
  fixture.options.services.activate = async () => { throw Error('unknown activation') }
  await fixture.coordinator.install(spec())
  const denied = await fixture.coordinator.reconcile('portfolio', async operation => ({
    operationId: operation.operationId, ownerStopped: true, resourcesSettled: false, selected: 'previous', active: false,
  }))
  assert.equal(denied.error, 'composition-reconciliation-unconfirmed')
  let entered, finish
  const started = new Promise(resolve => { entered = resolve })
  const hold = new Promise(resolve => { finish = resolve })
  const pending = fixture.coordinator.reconcile('portfolio', async operation => {
    entered(); await hold
    return { operationId: operation.operationId, ownerStopped: true, resourcesSettled: true, selected: 'previous', active: false }
  })
  await started
  const other = createGeneratedPluginComposition(fixture.options)
  assert.equal((await other.install(spec())).error, 'composition-busy')
  assert.equal((await other.reconcile('portfolio', async () => {})).error, 'composition-busy')
  finish()
  assert.equal((await pending).ok, true)
})

test('source error codes and invalid persisted metadata never enter public results', async t => {
  const fixture = await setup(t)
  fixture.options.services.activate = async () => { throw Object.assign(Error('secret'), { code: 'PRIVATE_SECRET' }) }
  assert.equal((await fixture.coordinator.install(spec())).error, 'composition-outcome-unknown')
  assert.equal((await fixture.coordinator.reconcile('portfolio', async () => {
    throw Object.assign(Error('secret'), { code: 'PRIVATE_SECRET' })
  })).error, 'composition-reconciliation-unconfirmed')
  await fs.writeFile(path.join(fixture.root, 'compositions.json'), JSON.stringify({ schemaVersion: 1, credential: 'secret' }), { mode: 0o600 })
  assert.deepEqual(await fixture.coordinator.list(), { ok: false, error: 'composition-state-unavailable' })
})
