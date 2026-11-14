const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, rm, stat } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { connect } = require('node:net')
const { once } = require('node:events')
const { createUserAppControl, listenUserAppControl } = require('../src/user-app-control')
const { posixOnlyReason } = require('./not-ported')

test('desktop and socket share actual installer outcomes', { skip: posixOnlyReason('unix-socket') }, async t => {
  const calls = []
  const control = createUserAppControl({
    list: async () => [{ id: 'clock' }],
    install: async id => { calls.push(id); return { ok: false, error: 'verification-failed' } },
  })
  assert.deepEqual(await control.dispatch({ command: 'install', appId: 'clock' }), { ok: false, error: 'verification-failed' })
  const dir = await mkdtemp(join(tmpdir(), 'odk-apps-'))
  const path = join(dir, 'control.sock')
  const server = await listenUserAppControl({ socketPath: path, control })
  t.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }) })
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const socket = connect(path)
  t.after(() => socket.destroy())
  await once(socket, 'connect')
  const response = once(socket, 'data')
  socket.write(JSON.stringify({ v: 1, id: 'req-1', command: 'install', appId: 'clock' }) + '\n')
  assert.deepEqual(JSON.parse((await response)[0]), { v: 1, id: 'req-1', ok: false, error: 'verification-failed' })
  assert.deepEqual(calls, ['clock', 'clock'])
})

test('corrupt catalog cannot be reported as a successful list', async () => {
  const control = createUserAppControl({ list: async () => ({ ok: false, error: 'catalog-corrupt' }) })
  assert.deepEqual(await control.dispatch({ command: 'list' }), { ok: false, error: 'application-store-unavailable' })
})

test('invalid lifecycle intents cannot invoke store or become fake success', async () => {
  const control = createUserAppControl({})
  assert.deepEqual(await control.dispatch({ command: 'execute', appId: 'x' }), { ok: false, error: 'invalid-command' })
  assert.deepEqual(await control.dispatch({ command: 'install', appId: '../x' }), { ok: false, error: 'invalid-app-id' })
  for (const sourcePath of [undefined, 42, '../x', 'relative', '\0']) {
    assert.deepEqual(await control.dispatch({ command: 'add', sourcePath }), { ok: false, error: 'invalid-package-path' })
  }
})

test('lifecycle controls forward exact expected revisions and reject malformed admission', async () => {
  const revision = 'a'.repeat(32), calls = [], methods = ['install', 'updateInstalled', 'addFromPath', 'rollback']
  const store = Object.fromEntries(methods.map(method => [method, async (...args) => { calls.push([method, ...args]); return { ok: false, error: 'revision-changed' } }]))
  const control = createUserAppControl(store)
  for (const command of ['install', 'update', 'add', 'rollback']) {
    const request = { command, appId: 'exact-ui', sourcePath: join(tmpdir(), 'exact-ui'), expectedRevision: revision }
    assert.deepEqual(await control.dispatch(request), { ok: false, error: 'revision-changed' })
    const call = calls.at(-1)
    assert.equal(call[0], command === 'add' ? 'addFromPath' : command === 'update' ? 'updateInstalled' : command)
    assert.equal(command === 'rollback' ? call[2] : call[3], revision)
    const before = calls.length
    assert.deepEqual(await control.dispatch({ ...request, expectedRevision: 'invalid' }), { ok: false, error: 'revision-changed' })
    assert.equal(calls.length, before)
  }
})

test('remove forwards optional expected revision without admitting malformed selections', async () => {
  const revision = 'b'.repeat(32), calls = []
  const control = createUserAppControl({ remove: async (...args) => { calls.push(args); return { ok: true } } })
  assert.equal((await control.dispatch({ command: 'remove', appId: 'exact-ui', expectedRevision: revision })).ok, true)
  assert.deepEqual(calls, [['exact-ui', revision]])
  assert.deepEqual(await control.dispatch({ command: 'remove', appId: 'exact-ui', expectedRevision: 'invalid' }), { ok: false, error: 'revision-changed' })
  assert.equal(calls.length, 1)
})
