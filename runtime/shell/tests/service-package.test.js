'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { startUserAppSystem } = require('../src/user-app-system')
const { setImmediate: settle } = require('node:timers/promises')

const identity = { appId: 'desk-note', revision: 'a'.repeat(32), frameToken: 'session-abc' }

async function runtime(t, read = async () => {}) {
  const handlers = new Map()
  const publications = []
  const changes = []
  let revision = identity.revision
  let stop
  const store = {
    async getContent(id) {
      await read()
      if (id !== identity.appId) return { ok: false }
      return { ok: true, app: { id, revision, kind: 'widget' }, html: '<main>Only the active revision</main>' }
    },
    async withCurrentRevision(id, expected, admit) {
      return id === identity.appId && revision === expected ? admit() : { ok: false, error: 'revision-changed' }
    },
  }
  const client = {}
  await startUserAppSystem({
    env: {}, store, isStopping: () => false,
    host: { platform: 'linux', stateDir: '/unused', provisionsUserAppControl: false },
    ipc: { handle: (name, handler) => handlers.set(name, handler), removeHandler: name => handlers.delete(name) },
    broadcast: name => changes.push(name),
    onCleanup: callback => { stop = callback },
    odkData: { registry: { publish: (id, data) => { publications.push([id, data]); return { ok: true } } } },
  })
  t.after(() => stop())
  return {
    publications, changes, handlers, replace: () => { revision = 'b'.repeat(32) },
    call: (method, args) => handlers.get('odk-user-apps-' + method)(client, args),
  }
}

test('a package document belongs to the verified, mounted revision and current token only', async t => {
  const { call, publications, replace } = await runtime(t)
  const publish = { ...identity, data: { minutes: 4 } }
  assert.equal((await call('publish', publish)).ok, false)
  for (const value of [{ frameToken: '' }, { appId: 'desk-note/../bad' }, { revision: 'b'.repeat(32) }]) {
    assert.equal((await call('mount', { ...identity, ...value })).ok, false)
  }
  const mount = await call('mount', { ...identity, theme: 'pixel', radius: 4 })
  assert.equal(mount.ok, true)
  assert.match(mount.html, /Only the active revision/)
  assert.match(mount.html, /data-theme="pixel"/)
  assert.match(mount.html, /--odk-radius-tile:4px/)
  assert.equal((await call('mount', identity)).ok, false)
  assert.equal((await call('publish', { ...publish, appId: 'other' })).ok, false)
  assert.equal((await call('publish', { ...publish, frameToken: 'unrelated' })).ok, false)
  assert.equal((await call('publish', publish)).ok, true)
  assert.equal((await call('unmount', { frameToken: identity.frameToken })).ok, true)
  assert.equal((await call('publish', publish)).ok, false)
  const next = { ...identity, frameToken: 'session-next' }
  assert.equal((await call('mount', next)).ok, true)
  replace()
  assert.equal((await call('publish', { ...publish, ...next })).ok, false)
  assert.deepEqual(publications, [[identity.appId, publish.data]])
})

test('unmount while loading invalidates a pending mount and late document', async t => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { call, publications } = await runtime(t, () => gate)
  const pending = call('mount', identity)
  await settle()
  try {
    assert.equal((await call('unmount', identity)).ok, true)
  } finally { release() }
  assert.equal((await pending).ok, false)
  for (const method of ['api', 'read-data', 'device', 'publish']) {
    const result = await call(method, { ...identity, sourceId: 'fixture', readingId: 'fixture', request: { type: 'read' }, data: {} })
    assert.equal(result.ok, false)
  }
  assert.deepEqual(publications, [])
})
