'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const net = require('node:net')
const { once } = require('node:events')
const { createGeneratedServicePlatform } = require('../src/generated-service-platform')
const { createOdkDataRegistry } = require('../src/odk-data-registry')
const { createServiceRuntimeClient } = require('../src/service-runtime-client')

test('lifecycle client requires and forwards the preparation selection without refreshing it', async () => {
  const calls = []
  const client = createServiceRuntimeClient({ stateDir: '/private/state', launcher: '/release/service_runtime.py',
    run: async (executable, args, options) => { calls.push({ args, options }); return { stdout: '{}' } } })
  await assert.rejects(client.activate('odk.worker', 'b'.repeat(64)), /invalid-service-activation/)
  await assert.rejects(client.disable('odk.worker'), /invalid-service-id/)
  assert.equal(calls.length, 0)
  await client.activate('odk.worker', 'b'.repeat(64), 'a'.repeat(64))
  assert.deepEqual(calls[0].args.slice(3), ['activate-prepared', 'odk.worker', '--revision', 'b'.repeat(64), '--expected-current-revision', 'a'.repeat(64)])
  await client.activate('odk.worker', 'b'.repeat(64), 'none')
  assert.equal(calls[1].args.at(-1), 'none')
  await client.disable('odk.worker', 'b'.repeat(64))
  assert.deepEqual(calls[2].args.slice(3), ['disable', 'odk.worker', '--expected-revision', 'b'.repeat(64)])
  assert.equal(calls.every(value => value.options.shell === false), true)
})

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'odk-gr-')))
  const generation = 'generation-review-12345', serviceId = 'odk.review', readingId = 'odk.review.count'
  const ipcDirectory = path.join(root, generation), configFile = path.join(root, 'selection.json')
  await fs.mkdir(ipcDirectory, { mode: 0o700 })
  const record = { serviceId, revision: 'a'.repeat(64), generation, ipcDirectory, readings: [{ id: readingId, label: 'Count', schema: { type: 'object', properties: { count: { type: 'number' } } } }], queryReadings: [] }
  const config = { schemaVersion: 1, services: [record], grants: [] }
  await fs.writeFile(configFile, JSON.stringify(config), { mode: 0o600 })
  const registry = createOdkDataRegistry()
  let authorize = async () => true
  const platform = createGeneratedServicePlatform({ registry, configFile, authorize: (...args) => authorize(...args) })
  t.after(async () => { await platform.close(); await fs.rm(root, { recursive: true, force: true }) })
  await platform.refresh()
  const grant = JSON.parse(await fs.readFile(path.join(ipcDirectory, 'grant.json')))
  async function connection() {
    const socket = net.connect(path.join(ipcDirectory, 'data.sock'))
    t.after(() => socket.destroy())
    await once(socket, 'connect')
    async function request(value) {
      const response = once(socket, 'data')
      socket.write(JSON.stringify(value) + '\n')
      return JSON.parse((await response)[0])
    }
    assert.equal((await request({ v: 1, token: grant.token })).ok, true)
    return { socket, publish: () => request({ v: 1, id: 'count', operation: 'publish', publication: { readingId, state: 'live', value: { count: 5 }, measuredAt: Date.now() } }) }
  }
  return { root, configFile, config, platform, registry, readingId, connection, setAuthorize: value => { authorize = value } }
}

test('a currently authorized Service can republish after transport disconnection', async t => {
  const f = await fixture(t)
  const first = await f.connection()
  assert.equal((await first.publish()).ok, true)
  first.socket.destroy()
  await once(first.socket, 'close')
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal((await f.registry.read(f.readingId)).reading.value, null)
  const second = await f.connection()
  assert.equal((await second.publish()).ok, true)
  assert.equal((await f.registry.read(f.readingId)).reading.value.count, 5)
})

test('selection revocation during asynchronous runtime authorization cannot release a private reading', async t => {
  const f = await fixture(t)
  const client = await f.connection()
  assert.equal((await client.publish()).ok, true)
  let entered, release
  const started = new Promise(resolve => { entered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  f.setAuthorize(async () => { entered(); await gate; return true })
  const pending = f.registry.read(f.readingId)
  await started
  await fs.writeFile(f.configFile, JSON.stringify({ schemaVersion: 1, services: [], grants: [] }), { mode: 0o600 })
  release()
  assert.equal((await pending).reading.value, null)
})

test('a killed installer owner requires exact explicit recovery before another acquisition', async t => {
  const { spawn } = require('node:child_process')
  const { inspectInstallerLock, recoverInstallerLock, withInstallerLock } = require('../src/generated-plugin-installer-lock')
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'odk-inst-lock-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const journal = path.join(root, 'compositions.json')
  await fs.writeFile(journal, '{"unknown":"preserve"}', { mode: 0o600 })
  const moduleFile = require.resolve('../src/generated-plugin-installer-lock')
  const script = `require(${JSON.stringify(moduleFile)}).withInstallerLock(${JSON.stringify(root)}, async ({ownerToken}) => { process.send({ownerToken}); await new Promise(() => setInterval(() => {},1000)); }).catch(() => process.exit(2))`
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') })
  const [message] = await once(child, 'message')
  const exit = once(child, 'exit'); child.kill('SIGKILL'); await exit
  assert.deepEqual(await inspectInstallerLock(root), { ownerToken: message.ownerToken })
  await assert.rejects(withInstallerLock(root, async () => assert.fail('must remain locked')), /installer-busy/)
  for (const proof of [{ ownerToken: message.ownerToken }, { ownerToken: '00000000-0000-4000-8000-000000000000', ownerStopped: true }]) {
    await assert.rejects(recoverInstallerLock({ stateDir: root, ...proof }), /installer-recovery-unconfirmed/)
    assert.deepEqual(await inspectInstallerLock(root), { ownerToken: message.ownerToken })
  }
  assert.deepEqual(await recoverInstallerLock({ stateDir: root, ownerToken: message.ownerToken, ownerStopped: true }), { ok: true, recovered: true, ownerToken: message.ownerToken })
  assert.equal(await inspectInstallerLock(root), null)
  assert.equal(await withInstallerLock(root, async ({ ownerToken }) => ownerToken !== message.ownerToken), true)
  assert.equal(await fs.readFile(journal, 'utf8'), '{"unknown":"preserve"}')
  const archives = (await fs.readdir(root)).filter(name => name.startsWith('.installer-recovered-'))
  assert.equal(archives.length, 1)
  assert.equal(JSON.parse(await fs.readFile(path.join(root, archives[0]))).ownerToken, message.ownerToken)
})

test('installer locking excludes recovery races and refuses linked or public state', async t => {
  const { inspectInstallerLock, recoverInstallerLock, withInstallerLock } = require('../src/generated-plugin-installer-lock')
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'odk-inst-boundary-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const guard = path.join(root, 'installer-recovery.lock'), lock = path.join(root, 'installer.lock')
  await fs.writeFile(guard, '{}', { mode: 0o600 })
  await assert.rejects(withInstallerLock(root, async () => assert.fail('recovery owns acquisition')), /installer-busy/)
  await fs.unlink(guard)
  const token = '00000000-0000-4000-8000-000000000000'
  await fs.writeFile(lock, JSON.stringify({ ownerToken: token }), { mode: 0o600 })
  await fs.link(lock, path.join(root, 'foreign-link'))
  await assert.rejects(inspectInstallerLock(root), /unsafe-installer-lock/)
  await assert.rejects(recoverInstallerLock({ stateDir: root, ownerToken: token, ownerStopped: true }), /unsafe-installer-lock/)
  assert.equal((await fs.lstat(lock)).nlink, 2)
  await fs.unlink(path.join(root, 'foreign-link')); await fs.unlink(lock)
  const linkedRoot = path.join(root, 'alias')
  await fs.symlink(root, linkedRoot)
  await assert.rejects(withInstallerLock(linkedRoot, async () => {}), /unsafe-installer-state/)
  await fs.chmod(root, 0o755)
  await assert.rejects(withInstallerLock(root, async () => {}), /unsafe-installer-state/)
  await fs.chmod(root, 0o700)
})

test('explicit lock recovery archives only the exact interrupted publication links', async t => {
  const { randomUUID } = require('node:crypto')
  const { inspectInstallerLock, recoverInstallerLock, withInstallerLock } = require('../src/generated-plugin-installer-lock')
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'odk-inst-publication-')))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const stateDir = path.join(root, 'state'), outside = path.join(root, 'outside')
  await fs.mkdir(stateDir, { mode: 0o700 }); await fs.mkdir(outside, { mode: 0o700 })
  const ownerToken = randomUUID(), lock = path.join(stateDir, 'installer.lock')
  const staging = path.join(stateDir, '.installer-lock-' + randomUUID())
  await fs.writeFile(staging, JSON.stringify({ ownerToken }), { mode: 0o600 })
  await fs.link(staging, lock)
  await assert.rejects(inspectInstallerLock(stateDir), /unsafe-installer-lock/)
  await assert.rejects(withInstallerLock(stateDir, async () => {}), /installer-busy/)
  await assert.rejects(recoverInstallerLock({ stateDir, ownerToken, ownerStopped: false }), /installer-recovery-unconfirmed/)
  const third = path.join(outside, 'foreign')
  await fs.link(lock, third)
  await assert.rejects(recoverInstallerLock({ stateDir, ownerToken, ownerStopped: true }), /unsafe-installer-lock/)
  await fs.unlink(staging)
  await assert.rejects(recoverInstallerLock({ stateDir, ownerToken, ownerStopped: true }), /unsafe-installer-lock/)
  await fs.link(lock, staging); await fs.unlink(third)
  assert.equal((await recoverInstallerLock({ stateDir, ownerToken, ownerStopped: true })).recovered, true)
  assert.equal(await inspectInstallerLock(stateDir), null)
  const archives = (await fs.readdir(stateDir)).filter(name => name.startsWith('.installer-recovered-'))
  assert.equal(archives.length, 2)
  const entries = await Promise.all(archives.map(name => fs.lstat(path.join(stateDir, name))))
  assert.equal(entries[0].ino, entries[1].ino)
  assert.equal(entries[0].nlink, 2)
  assert.equal(await withInstallerLock(stateDir, async () => 'acquired'), 'acquired')
})
