const test = require('node:test')
const { posixOnlyReason } = require('./not-ported')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createUserAppStore } = require('../src/user-app-store')
const { FUTU_DISPLAY_READING } = require('../src/plugins/readings/futu')

const roots = []
test.after(async () => { await Promise.all(roots.map(root => fs.rm(root, { recursive: true, force: true }))) })
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-store-'))
  roots.push(root)
  const workspace = path.join(root, 'workspace')
  const stateDir = path.join(root, 'state')
  await fs.mkdir(path.join(workspace, 'apps'), { recursive: true })
  return { root, workspace, stateDir }
}
async function draft(workspace, id, version, html = `<p>${version}</p>`) {
  const dir = path.join(workspace, 'apps', id)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ id, name: id, version, kind: 'app', schemaVersion: 1 }))
  await fs.writeFile(path.join(dir, 'index.html'), html)
}

test('device declarations persist exact metadata and invalid Widget writes cannot install', async () => {
  const f = await fixture(); await draft(f.workspace, 'sensor', '1')
  const manifestPath = path.join(f.workspace, 'apps/sensor/manifest.json')
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
  const devices = { gateway: true, read: ['02:11:22:33:44:55'], send: [] }
  await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, devices }))
  const store = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify: () => true })
  const installed = await store.install('sensor'); assert.equal(installed.ok, true); assert.deepEqual(installed.app.devices, devices)
  const restarted = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify: () => true })
  assert.deepEqual((await restarted.getContent('sensor')).app.devices, devices)
  await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, kind: 'widget', devices: { send: ['02:11:22:33:44:55'] } }))
  assert.equal((await store.update('sensor')).ok, false)
  assert.equal((await store.getContent('sensor')).app.revision, installed.app.revision)
})

test('packages with the Futu display reading cannot declare a registry publication', async () => {
  const f = await fixture()
  await draft(f.workspace, 'holdings', '1')
  const file = path.join(f.workspace, 'apps/holdings/manifest.json')
  const manifest = { ...JSON.parse(await fs.readFile(file, 'utf8')), dataReads: [FUTU_DISPLAY_READING] }
  const store = createUserAppStore({ ...f, verify: () => true })
  await fs.writeFile(file, JSON.stringify({ ...manifest, data: { fields: { ratio: { type: 'number' } } } }))
  assert.equal((await store.install('holdings')).error, 'invalid-manifest')
  await fs.writeFile(file, JSON.stringify(manifest))
  assert.equal((await store.install('holdings')).ok, true)
})

test('installs immutable content, updates, restarts, rolls back, and removes without user data loss', async () => {
  const f = await fixture(); await draft(f.workspace, 'notes', '1', '<p>one</p>')
  const store = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify: () => true })
  const first = await store.install('notes'); assert.equal(first.ok, true)
  const oldRevision = first.app.revision
  await draft(f.workspace, 'notes', '2', '<p>two</p>')
  const second = await store.update('notes'); assert.equal(second.ok, true); assert.notEqual(second.app.revision, oldRevision)
  const restarted = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify: () => true })
  assert.equal((await restarted.getContent('notes')).html, '<p>two</p>')
  assert.equal((await restarted.rollback('notes')).ok, true)
  assert.equal((await restarted.getContent('notes')).html, '<p>one</p>')
  assert.equal((await restarted.remove('notes')).ok, true)
  assert.equal((await restarted.list()).length, 0)
  assert.equal(await fs.readFile(path.join(f.workspace, 'apps/notes/index.html'), 'utf8'), '<p>two</p>')
})

test('failed verification preserves active revision and verifier cannot mutate bytes', async () => {
  const f = await fixture(); await draft(f.workspace, 'x', '1', '<p>one</p>')
  let reject = false
  const verify = ({ manifest, html, manifestBytes, htmlBytes }) => { manifest.version = 'mutated'; manifestBytes[0] = 0; htmlBytes[0] = 0; return !reject && html === '<p>one</p>' }
  const store = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify })
  await store.install('x'); await draft(f.workspace, 'x', '2', '<p>two</p>'); reject = true
  assert.deepEqual(await store.update('x'), { ok: false, error: 'verification-failed' })
  assert.equal((await store.getContent('x')).html, '<p>one</p>')
  const restarted = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify: () => true })
  assert.equal((await restarted.getContent('x')).html, '<p>one</p>')
})

test('rejects unconfigured, unsafe, malformed, symlink, and oversized packages', { skip: posixOnlyReason('symlinks') }, async () => {
  const f = await fixture(); const store = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify: () => true })
  assert.deepEqual(await store.install('x'), { ok: false, error: 'package-not-found' })
  assert.deepEqual(await store.install('../x'), { ok: false, error: 'invalid-identifier' })
  await fs.symlink('/tmp', path.join(f.workspace, 'apps', 'link')); assert.equal((await store.install('link')).error, 'unsafe-package')
  await draft(f.workspace, 'bad', '1'); await fs.writeFile(path.join(f.workspace, 'apps/bad/manifest.json'), '{'); assert.equal((await store.install('bad')).error, 'invalid-manifest')
  await draft(f.workspace, 'huge', '1', 'x'.repeat(2 * 1024 * 1024 + 1)); assert.equal((await store.install('huge')).error, 'package-too-large')
  const unconfigured = createUserAppStore({ workspace: path.join(f.root, 'missing'), stateDir: f.stateDir })
  assert.deepEqual(await unconfigured.install('x'), { ok: false, error: 'workspace-not-configured' })
})

test('fails closed on altered persisted entries after restart and enforces catalog limit', async () => {
  const f = await fixture(); const store = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify: () => true })
  for (let i = 0; i < 32; i++) { const id = `app-${i}`; await draft(f.workspace, id, '1'); assert.equal((await store.install(id)).ok, true) }
  await draft(f.workspace, 'overflow', '1'); assert.deepEqual(await store.install('overflow'), { ok: false, error: 'catalog-limit' })
  const catalog = JSON.parse(await fs.readFile(path.join(f.stateDir, 'user-apps.json')))
  catalog[0].revision = '../escape'; catalog[1].digest = 'altered'
  await fs.writeFile(path.join(f.stateDir, 'user-apps.json'), JSON.stringify(catalog))
  const restarted = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir })
  await assert.rejects(() => restarted.list(), /catalog-corrupt/)
  assert.deepEqual(await restarted.install('app-0'), { ok: false, error: 'catalog-corrupt' })
})

test('retains two revisions and removal works without the draft checkout', async () => {
  const f = await fixture()
  const store = createUserAppStore({ ...f, verify: () => true })
  for (const version of ['1', '2', '3']) {
    await draft(f.workspace, 'notes', version)
    assert.equal((await store.install('notes')).ok, true)
  }
  assert.equal((await fs.readdir(path.join(f.stateDir, 'apps/notes/revisions'))).length, 2)
  await fs.rm(f.workspace, { recursive: true })
  assert.equal((await store.list()).length, 1)
  assert.equal((await store.remove('notes')).ok, true)
  assert.equal((await fs.readdir(path.join(f.stateDir, 'apps/notes/revisions'))).length, 0)
})

test('catalog service and data declarations must match the verified snapshot', async () => {
  const f = await fixture()
  await draft(f.workspace, 'declared', '1')
  const manifestPath = path.join(f.workspace, 'apps/declared/manifest.json')
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
  manifest.service = { id: 'reader', exec: 'reader.js', version: '1', secrets: [], egress: [{ host: 'example.invalid', port: 443 }], socket: 'reader.sock' }
  manifest.data = { fields: { remaining_seconds: { type: 'number' }, available: { type: 'boolean' } } }
  await fs.writeFile(manifestPath, JSON.stringify(manifest))
  await draft(f.workspace, 'plain', '1')
  const store = createUserAppStore({ ...f, verify: () => true })
  assert.equal((await store.install('declared')).ok, true)
  assert.equal((await store.install('plain')).ok, true)
  const catalogPath = path.join(f.stateDir, 'user-apps.json')
  const original = JSON.parse(await fs.readFile(catalogPath, 'utf8'))
  const alterations = [
    ['added endpoint', entries => { entries[0].service.endpoint = { transport: 'tcp', host: '127.0.0.1', port: 9000 } }],
    ['changed egress', entries => { entries[0].service.egress[0].host = 'changed.invalid' }],
    ['removed service', entries => { delete entries[0].service }],
    ['changed field type', entries => { entries[0].data.fields.remaining_seconds.type = 'string' }],
    ['added field', entries => { entries[0].data.fields.additional = { type: 'number' } }],
    ['removed data', entries => { delete entries[0].data }],
    ['added service', entries => { entries[1].service = entries[0].service }],
    ['added data', entries => { entries[1].data = entries[0].data }],
    ['added API source', entries => { entries[0].api = { clock: { url: 'https://clock.example/', refreshMs: 10000 } } }],
  ]
  for (const [label, alter] of alterations) {
    const entries = structuredClone(original)
    alter(entries)
    await fs.writeFile(catalogPath, JSON.stringify(entries))
    const restarted = createUserAppStore({ ...f, verify: () => true })
    await assert.rejects(() => restarted.list(), /catalog-corrupt/, label)
    assert.deepEqual(await restarted.update('declared'), { ok: false, error: 'catalog-corrupt' }, label)
  }
  const reordered = structuredClone(original)
  reordered[0].service = Object.fromEntries(Object.entries(reordered[0].service).reverse())
  reordered[0].data.fields = Object.fromEntries(Object.entries(reordered[0].data.fields).reverse())
  await fs.writeFile(catalogPath, JSON.stringify(reordered))
  const listed = await store.list()
  assert.deepEqual(listed[0].service, original[0].service)
  assert.deepEqual(listed[0].data, original[0].data)
})

test('storage symlink cannot redirect snapshot writes', { skip: posixOnlyReason('symlinks') }, async () => {
  const f = await fixture()
  await draft(f.workspace, 'notes', '1')
  await fs.mkdir(f.stateDir)
  const outside = path.join(f.root, 'outside')
  await fs.mkdir(outside)
  await fs.symlink(outside, path.join(f.stateDir, 'apps'))
  const result = await createUserAppStore({ ...f, verify: () => true }).install('notes')
  assert.equal(result.ok, false)
  assert.deepEqual(await fs.readdir(outside), [])
})

test('failed atomic catalog persistence preserves the prior revision', async () => {
  const f = await fixture()
  await draft(f.workspace, 'notes', '1')
  const store = createUserAppStore({ ...f, verify: () => true })
  const first = await store.install('notes')
  const catalogPath = path.join(f.stateDir, 'user-apps.json')
  const original = await fs.readFile(catalogPath)
  await draft(f.workspace, 'notes', '2')
  const interrupted = createUserAppStore({ ...f, verify: async () => {
    await fs.unlink(catalogPath)
    await fs.mkdir(catalogPath)
    return true
  } })
  assert.equal((await interrupted.install('notes')).ok, false)
  await fs.rmdir(catalogPath)
  await fs.writeFile(catalogPath, original)
  assert.equal((await store.list())[0].revision, first.app.revision)
  assert.deepEqual(await fs.readdir(path.join(f.stateDir, 'apps/notes/revisions')), [first.app.revision])
})

test('serializes concurrent installs without losing catalog entries', async () => {
  const f = await fixture(); const ids = ['a', 'b', 'c', 'd']
  await Promise.all(ids.map((id) => draft(f.workspace, id, '1')))
  const store = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify: () => true })
  const results = await Promise.all(ids.map((id) => store.install(id)))
  assert.equal(results.every((r) => r.ok), true)
  assert.deepEqual((await store.list()).map((a) => a.id).sort(), ids)
})

test('a package declares the data it may publish and an invalid declaration is not installable', async () => {
  const f = await fixture()
  const declared = { schemaVersion: 1, id: 'pomodoro', name: 'Pomodoro', version: '1', kind: 'widget', data: { fields: { remaining_seconds: { type: 'number' } } } }
  const dir = path.join(f.workspace, 'apps', 'pomodoro')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'index.html'), '<p>timer</p>')
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(declared))
  const store = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify: () => true })
  assert.equal((await store.install('pomodoro')).ok, true)
  assert.deepEqual((await store.list())[0].data, { fields: { remaining_seconds: { type: 'number' } } })
  declared.home = { mode: 'optional', priority: 30, icon: 'tasks', fields: ['remaining_seconds'] }
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(declared))
  assert.equal((await store.install('pomodoro')).ok, true)
  assert.deepEqual((await store.list())[0].home, declared.home)
  const restarted = createUserAppStore({ workspace: f.workspace, stateDir: f.stateDir, verify: () => true })
  assert.deepEqual((await restarted.list())[0].home, declared.home)
  const withoutData = { ...declared }; delete withoutData.data
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(withoutData))
  assert.equal((await store.install('pomodoro')).error, 'invalid-manifest')
  declared.home.fields = ['unknown_field']
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(declared))
  assert.equal((await store.install('pomodoro')).error, 'invalid-manifest')


  const bad = path.join(f.workspace, 'apps', 'bad-data')
  await fs.mkdir(bad, { recursive: true })
  await fs.writeFile(path.join(bad, 'index.html'), '<p>x</p>')
  await fs.writeFile(path.join(bad, 'manifest.json'), JSON.stringify({ ...declared, id: 'bad-data', name: 'Bad', data: { fields: { remaining_seconds: { type: 'number', extra: true } } } }))
  assert.equal((await store.install('bad-data')).error, 'invalid-manifest')
})

test('imports local packages without a workspace and serializes their verified snapshots', async () => {
  const f = await fixture()
  await draft(f.workspace, 'one', '1', '<p>one</p>')
  await draft(f.workspace, 'two', '1', '<p>two</p>')
  const store = createUserAppStore({ stateDir: f.stateDir, verify: () => true })
  const results = await Promise.all(['one', 'two'].map(id => store.addFromPath(path.join(f.workspace, 'apps', id))))
  assert.ok(results.every(result => result.ok))
  assert.deepEqual((await store.list()).map(app => app.id).sort(), ['one', 'two'])
  await fs.rm(f.workspace, { recursive: true })
  const restarted = createUserAppStore({ stateDir: f.stateDir, verify: () => true })
  assert.equal((await restarted.getContent('one')).html, '<p>one</p>')
  assert.equal((await restarted.getContent('two')).html, '<p>two</p>')
  assert.deepEqual(await restarted.addFromPath('../relative'), { ok: false, error: 'unsafe-package' })
})

test('Service dependencies persist without grants and cannot share outbound APIs or device sends', async () => {
  const f = await fixture(); await draft(f.workspace, 'portfolio-ui', '1')
  const manifestPath = path.join(f.workspace, 'apps/portfolio-ui/manifest.json')
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
  const dataReads = ['portfolio.holdings']
  await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, dataReads }))
  const store = createUserAppStore({ ...f, verify: () => true })
  const installed = await store.install('portfolio-ui')
  assert.equal(installed.ok, true); assert.deepEqual(installed.app.dataReads, dataReads)
  const restarted = createUserAppStore({ ...f, verify: () => true })
  assert.deepEqual((await restarted.getContent('portfolio-ui')).app.dataReads, dataReads)
  for (const extra of [
    { dataReads: ['portfolio.holdings', 'portfolio.holdings'] },
    { api: { public: { url: 'https://example.com/', refreshMs: 10000 } } },
    { devices: { send: ['02:11:22:33:44:55'] } },
  ]) {
    await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, dataReads, ...extra }))
    assert.equal((await store.update('portfolio-ui')).ok, false)
    assert.equal((await store.getContent('portfolio-ui')).app.revision, installed.app.revision)
  }
})

test('expected revision admission refuses changed imports, drafts and rollback before verification', async () => {
  const f = await fixture(); let verifications = 0
  const store = createUserAppStore({ ...f, verify: () => { verifications++; return true } })
  await draft(f.workspace, 'exact-ui', '1')
  const first = await store.install('exact-ui')
  const pathToDraft = path.join(f.workspace, 'apps/exact-ui')
  assert.equal((await store.install('exact-ui', undefined, first.app.revision)).ok, true)
  await draft(f.workspace, 'exact-ui', '2')
  const catalogBefore = await fs.readFile(path.join(f.stateDir, 'user-apps.json'), 'utf8')
  const verifiedBefore = verifications
  for (const expected of [first.app.revision, 'invalid', '', null, 'a'.repeat(64)]) {
    assert.deepEqual(await store.install('exact-ui', undefined, expected), { ok: false, error: 'revision-changed' })
    assert.deepEqual(await store.addFromPath(pathToDraft, undefined, expected), { ok: false, error: 'revision-changed' })
    assert.deepEqual(await store.updateInstalled('exact-ui', undefined, expected), { ok: false, error: 'revision-changed' })
  }
  assert.equal(verifications, verifiedBefore)
  assert.equal(await fs.readFile(path.join(f.stateDir, 'user-apps.json'), 'utf8'), catalogBefore)
  const second = await store.addFromPath(pathToDraft)
  assert.equal(second.ok, true)
  assert.deepEqual(await store.rollback('exact-ui', second.app.revision), { ok: false, error: 'revision-changed' })
  assert.equal((await store.getContent('exact-ui')).app.revision, second.app.revision)
  assert.equal((await store.rollback('exact-ui', first.app.revision)).ok, true)
})

test('removal admits only the selected expected revision inside the catalog queue', async () => {
  const f = await fixture(); await draft(f.workspace, 'exact-remove', '1')
  const store = createUserAppStore({ ...f, verify: () => true })
  const first = await store.install('exact-remove')
  await draft(f.workspace, 'exact-remove', '2')
  const second = await store.update('exact-remove')
  for (const expected of [first.app.revision, 'invalid', null]) {
    assert.deepEqual(await store.remove('exact-remove', expected), { ok: false, error: 'revision-changed' })
    assert.equal((await store.getContent('exact-remove')).app.revision, second.app.revision)
  }
  assert.equal((await store.remove('exact-remove', second.app.revision)).ok, true)
})
