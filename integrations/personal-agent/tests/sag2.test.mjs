import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createSAG2, rankPassages } from '../src/sag2.mjs'
import { createMemoryStore } from '../src/memory.mjs'
import { createExperienceStore, experienceRevision, validateExperienceSnapshot } from '../src/agent-plugins/experience.mjs'
import { protectProactivePath } from '../src/proactive-private.mjs'

function sandbox(t) {
  const stateDir = realpathSync(mkdtempSync(join(tmpdir(), 'odk-sag2-')))
  const connections = []
  t.after(() => {
    for (const db of connections) db.close()
    rmSync(stateDir, { recursive: true, force: true })
  })
  const open = () => {
    const db = createSAG2({ stateDir })
    connections.push(db)
    return db
  }
  return { stateDir, open }
}

test('SAG2 ranks original passages across Chinese word boundaries, English inflection and Unicode forms', async () => {
  const rows = [{ id: 'a', text: '蓝舟项目组装了４７个零件' }, { id: 'b', text: 'Arranged two workshops' }]
  assert.equal((await rankPassages('我组装的蓝舟项目？47', rows))[0], rows[0])
  assert.equal((await rankPassages('workshop', rows))[0], rows[1])
  assert.deepEqual(await rankPassages('"* () - ^{}[]', rows), [])
  assert.deepEqual(await rankPassages('unmentioned', rows), [])
  await assert.rejects(rankPassages('workshop', rows, { signal: AbortSignal.abort() }), /abort/i)
})

test('owner, identity, and purpose isolate source records across edits, deletions and restart', async t => {
  const { open } = sandbox(t)
  const first = open(), reader = open().scope('owner', 'notes')
  const notes = first.scope('owner', 'notes')
  for (const [owner, kind] of [['owner', 'feedback'], ['child', 'notes'], ['other', 'notes'], ['owner', 'experience']]) {
    await first.scope(owner, kind).put('name', 'private marker')
  }
  await notes.put('name', 'copper marker')
  const [item] = await reader.search('marker')
  assert.equal(item.text, 'copper marker')
  assert.equal((await reader.list()).length, 1)
  await notes.put('name', 'violet marker')
  assert.deepEqual(await reader.search('copper'), [])
  await assert.rejects(async () => reader.put('name', 'old', {}, { expectedRevision: item.revision }), /changed/)
  first.close()
  assert.equal((await reader.search('violet'))[0].id, 'name')
  await reader.remove('name')
  assert.deepEqual(await open().scope('owner', 'notes').search('marker'), [])
})

test('ranked search checks its source revisions after an asynchronous yield', async t => {
  const { stateDir, open } = sandbox(t)
  const reader = open().scope(stateDir, 'notes')
  const writer = open().scope(stateDir, 'notes')
  writer.put('route', 'violet tram')
  writer.put('other', 'violet flower')
  const pending = reader.search('violet')
  writer.remove('route')
  writer.put('route', 'violet tram')
  assert.deepEqual((await pending).map(hit => hit.id), ['other'])
})

test('a valid notebook can exceed 513 entries without hiding a write or a removal', async t => {
  const { open, stateDir } = sandbox(t)
  const scope = open().scope(stateDir, 'notes')
  scope.importOnce(() => Array.from({ length: 513 }, (_, i) => ({ id: 'n' + i, text: 'x' })))
  const book = createMemoryStore({ scope, stateDir })
  book.beginTurn('remember test: orchid')
  await book.update({ category: 'test', value: 'orchid' })
  assert.equal((await book.search('orchid')).entries[0].category, 'test')
  book.beginTurn('forget test')
  await book.forget({ category: 'test' })
  assert.deepEqual((await book.readNamed(['test'])).notes, {})
  assert.equal(Object.keys(JSON.parse(await book.read())).length, 513)
})

test('another connection cannot reinstate a withdrawn recommendation by writing the old text', async t => {
  const { open, stateDir } = sandbox(t)
  const writer = open().scope(stateDir, 'notes')
  const reader = createMemoryStore({ stateDir, scope: open().scope(stateDir, 'notes') })
  await writer.put('transit', 'tram')
  const { version } = await reader.readNamed(['transit'])
  await writer.put('drink', 'tea')
  assert.equal(reader.version(['transit']), version)
  await writer.remove('transit')
  assert.notEqual(reader.version(['transit']), version)
  await writer.put('transit', 'tram')
  assert.notEqual(reader.version(['transit']), version)
  assert.equal((await reader.readNamed(['transit'])).version, reader.version(['transit']))
})

for (const operation of ['forget', 'create', 'update']) {
  test('a stale note command cannot undo a concurrent owner write: ' + operation, async t => {
    const { stateDir, open } = sandbox(t)
    const writer = open().scope(stateDir, 'notes')
    const notes = createMemoryStore({ stateDir, scope: open().scope(stateDir, 'notes') })
    if (operation !== 'create') writer.put('fixture', 'original')
    notes.beginTurn(operation === 'forget' ? 'forget fixture' : 'remember fixture: earlier')
    const pending = operation === 'forget' ? notes.forget({ category: 'fixture' })
      : notes.update({ category: 'fixture', value: 'earlier' })
    await Promise.resolve()
    if (operation === 'update') writer.remove('fixture')
    else writer.put('fixture', 'later')
    await assert.rejects(pending, /changed/i)
    assert.deepEqual(writer.list().map(row => row.text), operation === 'update' ? [] : ['later'])
  })
}

for (const action of ['append', 'restore']) {
  test('two connections share one owner experience quota: ' + action, async t => {
    const { stateDir, open } = sandbox(t)
    const scope = open().scope(stateDir, 'experience')
    const sources = [{ tool: 'check', digest: 'a'.repeat(64) }]
    const createdAt = new Date().toISOString()
    scope.importOnce(() => Array.from({ length: 257 }, (_, i) => ({
      id: String(i).padStart(32, '0'), text: 'Check\nResult ' + i,
      metadata: { title: 'Check', sources, createdAt, ...(i < 255 ? {} : { revision: 1, retired: { at: createdAt } }) },
    })))
    const stores = [scope, open().scope(stateDir, 'experience')].map(scope => createExperienceStore({ stateDir, scope }))
    const retired = (await stores[0].load()).entries.filter(entry => entry.retired)
    const results = await Promise.allSettled(stores.map((store, i) => action === 'append'
      ? store.append([{ title: 'Check', body: 'New result ' + i, sources }])
      : store.maintain({ action, id: retired[i].id, expectedRevision: experienceRevision(retired[i]) })))
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
    assert.match(results.find(result => result.status === 'rejected').reason.message, /capacity/)
    assert.equal(validateExperienceSnapshot(await stores[0].load()).entries.filter(entry => !entry.retired).length, 256)
  })
}

test('malformed Unicode cannot replace a saved note or change its revision', async t => {
  const { stateDir, open } = sandbox(t)
  const first = open(), scope = first.scope(stateDir, 'notes')
  const notes = createMemoryStore({ stateDir, scope })
  notes.beginTurn('remember route: 蓝舟 🚢')
  await notes.update({ category: 'route', value: '蓝舟 🚢' })
  const before = scope.list()
  for (const value of ['\ud800text', 'text\udc00']) {
    notes.beginTurn('remember route: ' + value)
    await assert.rejects(notes.update({ category: 'route', value }))
    assert.deepEqual(scope.list(), before)
  }
  first.close()
  assert.equal(open().scope(stateDir, 'notes').list()[0].text, '蓝舟 🚢')
})

test('a malformed Unicode import rolls back every note and can be retried', async t => {
  const { stateDir, open } = sandbox(t), legacyFile = join(stateDir, 'notes.json')
  protectProactivePath(stateDir)
  writeFileSync(legacyFile, JSON.stringify({ a: 'first', b: '\ud800' }), { mode: 0o600 })
  protectProactivePath(legacyFile)
  const scope = open().scope(stateDir, 'notes')
  const notes = createMemoryStore({ stateDir, scope, legacyFile })
  await assert.rejects(notes.read(), /unavailable/)
  assert.deepEqual(scope.list(), [])
  writeFileSync(legacyFile, Buffer.concat([Buffer.from('{"a":"first","b":"'), Buffer.of(0xc3), Buffer.from('"}')]))
  await assert.rejects(notes.read(), /unavailable/)
  assert.deepEqual(scope.list(), [])
  writeFileSync(legacyFile, '{"b":"🚢�"}')
  assert.deepEqual(JSON.parse(await notes.read()), { b: '🚢�' })
})

test('an earlier import receipt protects deleted notes on first use', async t => {
  const { stateDir, open } = sandbox(t), legacyFile = join(stateDir, 'notes.json')
  const receipts = join(stateDir, 'personal-agent', 'memory-migrations')
  mkdirSync(receipts, { mode: 0o700, recursive: true })
  protectProactivePath(join(stateDir, 'personal-agent'))
  writeFileSync(join(receipts, 'notes'), '1')
  writeFileSync(legacyFile, '{"fixture":"removed"}', { mode: 0o600 })
  const notes = createMemoryStore({ stateDir, scope: open().scope(stateDir, 'notes'), legacyFile })
  assert.equal(await notes.read(), '{}')
})

test('owner deletion never reimports a private source after reopening SQLite', async t => {
  const { stateDir, open } = sandbox(t), legacyFile = join(stateDir, 'notes.json')
  protectProactivePath(stateDir)
  writeFileSync(legacyFile, '{"茶饮":"乌龙茶"}', { mode: 0o600 })
  protectProactivePath(legacyFile)
  const store = db => createMemoryStore({ stateDir, scope: db.scope(stateDir, 'notes'), legacyFile })
  const first = open(), notes = store(first)
  assert.equal((await notes.search('乌龙茶')).entries[0].category, '茶饮')
  notes.beginTurn('忘记 茶饮')
  await notes.forget({ category: '茶饮' })
  first.close()
  assert.equal(await store(open()).read(), '{}')
  assert.equal(readFileSync(legacyFile, 'utf8'), '{"茶饮":"乌龙茶"}')
})

for (const suffix of ['', '-wal', '-shm', '-journal']) {
  test('SAG2 rejects multiply linked SQLite files including sidecar ' + suffix, t => {
    const { stateDir, open } = sandbox(t), dir = join(stateDir, 'personal-agent')
    mkdirSync(dir, { mode: 0o700 })
    protectProactivePath(dir)
    const other = join(stateDir, 'protected')
    writeFileSync(other, 'unchanged', { mode: 0o600 })
    linkSync(other, join(dir, 'sag2.sqlite' + suffix))
    assert.throws(() => open().scope('owner', 'notes').list(), /unsafe|private/i)
    assert.equal(readFileSync(other, 'utf8'), 'unchanged')
  })
}

test('SAG2 never repairs an overexposed database directory', t => {
  const { stateDir, open } = sandbox(t), dir = join(stateDir, 'personal-agent')
  mkdirSync(dir)
  if (process.platform === 'win32') {
    protectProactivePath(dir)
    execFileSync('icacls.exe', [dir, '/grant', '*S-1-1-0:(R)'], { windowsHide: true })
  } else chmodSync(dir, 0o755)
  const permissions = () => process.platform === 'win32'
    ? execFileSync('icacls.exe', [dir], { windowsHide: true }) : statSync(dir).mode
  const original = permissions()
  assert.throws(() => open().scope('owner', 'notes').list(), /unsafe|private/i)
  assert.deepEqual(permissions(), original)
})
