const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { posixOnlyReason } = require('./not-ported')
const { createBackup, verifyBackup, restoreBackup, pruneLegacyBackups } = require('../scripts/lib/deployment-backup')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-backup-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const source = path.join(root, 'release')
  fs.mkdirSync(source)
  fs.writeFileSync(path.join(source, 'private.env'), 'PRIVATE_FIXTURE=not-a-real-key\n')
  fs.writeFileSync(path.join(source, 'run.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o750 })
  fs.mkdirSync(path.join(source, 'library'))
  fs.writeFileSync(path.join(source, 'library', 'value'), 'LINKED_CONTENT')
  fs.symlinkSync(path.join(source, 'library'), path.join(source, 'linked-library'), process.platform === 'win32' ? 'junction' : 'dir')
  fs.symlinkSync('library', path.join(source, 'relative-library'), 'dir')
  const storageRoot = path.join(root, 'ssd')
  fs.mkdirSync(storageRoot)
  return { root, source, config: { schemaVersion: 1, storageRoot, backupRoot: path.join(storageRoot, 'odk-backup'),
    keyFile: path.join(root, 'private', 'key'), sources: [source] }, verifyStorage: () => {} }
}

test('one SSD backup restores contents and executable mode before replacing its predecessor', async t => {
  const f = fixture(t)
  const linkMode = fs.lstatSync(path.join(f.source, 'relative-library')).mode & 0o777
  if (!posixOnlyReason('posix-modes')) {
    fs.chmodSync(path.join(f.source, 'run.sh'), 0o750)
    const previousMask = process.umask(0o077)
    t.after(() => process.umask(previousMask))
  }
  const first = await createBackup(f.config, f)
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.config.backupRoot, 'current.json'))).owner,
    'open-deskos-deployment-backup', 'Released archive authentication must remain recoverable')
  assert.equal((await verifyBackup(f.config)).ok, true)
  fs.writeFileSync(path.join(f.source, 'private.env'), 'PRIVATE_FIXTURE=updated\n')
  const second = await createBackup(f.config, f)
  assert.notEqual(first.archive, second.archive)
  assert.deepEqual(fs.readdirSync(f.config.backupRoot).sort(), ['current.json', second.archive].sort())
  assert.equal(fs.readFileSync(path.join(f.config.backupRoot, second.archive)).includes('PRIVATE_FIXTURE'), false)
  fs.rmSync(f.source, { recursive: true })
  assert.equal((await verifyBackup(f.config)).ok, true, 'Recovery must not require the deleted source')
  const destination = path.join(f.root, 'restored')
  await restoreBackup(f.config, destination)
  assert.equal(fs.readFileSync(path.join(destination, 'release', 'private.env'), 'utf8'), 'PRIVATE_FIXTURE=updated\n')
  assert.equal(fs.lstatSync(path.join(destination, 'release', 'linked-library')).isSymbolicLink(), true)
  assert.equal(fs.readlinkSync(path.join(destination, 'release', 'relative-library')), 'library')
  if (!posixOnlyReason('posix-modes')) {
    assert.equal(fs.statSync(destination).mode & 0o777, 0o700)
    assert.equal(fs.statSync(path.join(destination, 'release', 'run.sh')).mode & 0o777, 0o750)
    assert.equal(fs.lstatSync(path.join(destination, 'release', 'relative-library')).mode & 0o777, linkMode)
  }
  await assert.rejects(restoreBackup(f.config, destination), /destination exists/)
})

test('missing SSD, failed archive verification and concurrent work preserve the selected backup', async t => {
  const f = fixture(t)
  await createBackup(f.config, f)
  const before = fs.readFileSync(path.join(f.config.backupRoot, 'current.json'))
  await assert.rejects(createBackup(f.config, { verifyStorage() { throw Error('SSD unavailable') } }), /SSD unavailable/)
  await assert.rejects(createBackup(f.config, { ...f, beforeVerify(archive) { fs.appendFileSync(archive, 'corrupt') } }), /archive|authenticat|Unsupported/i)
  assert.deepEqual(fs.readFileSync(path.join(f.config.backupRoot, 'current.json')), before)
  await assert.rejects(createBackup(f.config, { ...f, beforeVerify() { fs.writeFileSync(path.join(f.source, 'private.env'), 'CHANGED_DURING_BACKUP') } }), /source changed/)
  assert.deepEqual(fs.readFileSync(path.join(f.config.backupRoot, 'current.json')), before)
  assert.equal((await verifyBackup(f.config)).ok, true)
  const lock = path.join(path.dirname(f.config.keyFile), 'operation.lock')
  fs.writeFileSync(lock, 'another operation')
  await assert.rejects(createBackup(f.config, f), /operation.*running/)
  assert.equal(fs.readFileSync(lock, 'utf8'), 'another operation')
})

test('keys and unknown files cannot be absorbed into backup retention', async t => {
  const f = fixture(t)
  await assert.rejects(createBackup({ ...f.config, keyFile: path.join(f.config.backupRoot, 'key') }, f), /key.*outside/)
  fs.mkdirSync(f.config.backupRoot)
  fs.writeFileSync(path.join(f.config.backupRoot, 'unrelated.txt'), 'KEEP')
  await assert.rejects(createBackup(f.config, f), /unmanaged/)
  assert.equal(fs.readFileSync(path.join(f.config.backupRoot, 'unrelated.txt'), 'utf8'), 'KEEP')
})

test('legacy cleanup requires a valid SSD backup, excludes runtime releases and preserves live references', async t => {
  const f = fixture(t), legacy = path.join(f.root, 'deployment-backups'), releases = path.join(f.root, 'releases')
  fs.mkdirSync(legacy); fs.mkdirSync(releases)
  fs.writeFileSync(path.join(legacy, 'old-backup'), 'OLD')
  fs.writeFileSync(path.join(releases, 'active'), 'PRESERVE')
  await createBackup(f.config, f)
  await assert.rejects(pruneLegacyBackups(f.config, releases, f), /deployment-backups/)
  await assert.rejects(pruneLegacyBackups(f.config, legacy, { ...f, references: () => ['process:fixture'] }), /still referenced/)
  assert.equal(fs.readFileSync(path.join(legacy, 'old-backup'), 'utf8'), 'OLD')
  await assert.rejects(pruneLegacyBackups(f.config, legacy, { ...f, verifyStorage() { throw Error('SSD missing') } }), /SSD missing/)
  const index = JSON.parse(fs.readFileSync(path.join(f.config.backupRoot, 'current.json')))
  const filename = path.join(f.config.backupRoot, index.archive), encrypted = fs.readFileSync(filename)
  fs.appendFileSync(filename, 'corrupt')
  await assert.rejects(pruneLegacyBackups(f.config, legacy, { ...f, references: () => [] }), /hash mismatch/)
  assert.equal(fs.readFileSync(path.join(legacy, 'old-backup'), 'utf8'), 'OLD')
  fs.writeFileSync(filename, encrypted)
  const result = await pruneLegacyBackups(f.config, legacy, { ...f, references: () => [] })
  assert.deepEqual(result.removed, ['old-backup'])
  assert.equal(fs.readFileSync(path.join(releases, 'active'), 'utf8'), 'PRESERVE')
})

test('native legacy reference inspection excludes its own inspection process', {
  skip: !['win32', 'linux'].includes(process.platform) ? 'Legacy process inspection is available on Windows and Linux' : false,
}, async t => {
  const f = fixture(t), legacy = path.join(f.root, 'deployment-backups')
  fs.mkdirSync(legacy); fs.writeFileSync(path.join(legacy, 'old'), 'OLD')
  await createBackup(f.config, f)
  const prune = () => pruneLegacyBackups(f.config, legacy, { verifyStorage: f.verifyStorage })
  if (process.platform === 'linux') {
    // Keep a real reference in this process. Other users' processes and units are outside the fixture.
    const fd = fs.openSync(legacy, 'r')
    t.after(() => fs.closeSync(fd))
    const pids = [String(process.pid), '99999999']
    const { readdirSync, readFileSync, existsSync } = fs
    t.mock.method(fs, 'readdirSync', (dir, ...args) => {
      if (dir === '/proc') return pids
      if (dir === '/home') return []
      return readdirSync(dir, ...args)
    })
    t.mock.method(fs, 'existsSync', file => file !== '/root/.config/systemd/user' && existsSync(file))
    t.mock.method(fs, 'readFileSync', (file, ...args) => {
      if (file === '/proc/99999999/cmdline') throw Object.assign(Error('unreadable process'), { code: 'EACCES' })
      return readFileSync(file, ...args)
    })
    await assert.rejects(prune(), /Incomplete process references/)
    assert.equal(fs.readFileSync(path.join(legacy, 'old'), 'utf8'), 'OLD')
    pids.pop()
  }
  const result = await prune()
  assert.deepEqual(result.removed, ['old'])
})
