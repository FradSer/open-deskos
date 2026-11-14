'use strict'

const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const TOKEN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const same = (a, b) => a.dev === b.dev && a.ino === b.ino
async function root(stateDir, create = false) {
  if (typeof stateDir !== 'string' || !path.isAbsolute(stateDir) || path.resolve(stateDir) !== stateDir) throw Error('unsafe-installer-state')
  if (create) await fs.mkdir(stateDir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
  const info = await fs.lstat(stateDir)
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700 || await fs.realpath(stateDir) !== stateDir) throw Error('unsafe-installer-state')
}
async function syncDirectory(directory) {
  const handle = await fs.open(directory, 'r')
  try { await handle.sync() } finally { await handle.close() }
}
async function describe(file, recoverStaging = false) {
  try {
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o600 || (info.nlink !== 1 && !(recoverStaging && info.nlink === 2)) || info.size > 128) throw Error('unsafe-installer-lock')
      const bytes = Buffer.alloc(129)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      const after = await handle.stat(), current = await fs.lstat(file)
      if (bytesRead !== info.size || !same(info, current) || info.size !== after.size || info.mtimeMs !== after.mtimeMs || info.ctimeMs !== after.ctimeMs) throw Error('unsafe-installer-lock')
      const value = JSON.parse(bytes.subarray(0, bytesRead))
      if (!value || Object.keys(value).join(',') !== 'ownerToken' || !TOKEN.test(value.ownerToken)) throw Error('unsafe-installer-lock')
      let staging = null
      if (info.nlink === 2) {
        const directory = path.dirname(file), names = await fs.readdir(directory)
        if (names.length > 256) throw Error('unsafe-installer-lock')
        for (const name of names) {
          if (!name.startsWith('.installer-lock-') || !TOKEN.test(name.slice('.installer-lock-'.length))) continue
          const candidate = path.join(directory, name), entry = await fs.lstat(candidate)
          if (!same(info, entry)) continue
          if (staging || !entry.isFile() || entry.isSymbolicLink() || entry.uid !== process.getuid?.()
            || (entry.mode & 0o777) !== 0o600 || entry.nlink !== 2 || await fs.realpath(candidate) !== candidate) throw Error('unsafe-installer-lock')
          staging = candidate
        }
        if (!staging) throw Error('unsafe-installer-lock')
      }
      return { ownerToken: value.ownerToken, info, staging }
    } finally { await handle.close() }
  } catch (error) { if (error.code === 'ENOENT') return null; throw error }
}
async function exists(file) {
  return fs.lstat(file).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })
}
async function release(file, identity) {
  const current = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (!current) return
  if (!same(current, identity)) throw Error('installer-lock-ownership-changed')
  await fs.unlink(file)
}
async function publish(stateDir, file) {
  const temporary = path.join(stateDir, '.installer-lock-' + randomUUID())
  const ownerToken = randomUUID(), handle = await fs.open(temporary, 'wx', 0o600)
  let linked = false, identity
  try {
    await handle.writeFile(JSON.stringify({ ownerToken })); await handle.sync()
    identity = await handle.stat()
    try { await fs.link(temporary, file); linked = true } catch (error) { if (error.code === 'EEXIST') throw Error('installer-busy'); throw error }
  } finally {
    await handle.close()
    await fs.unlink(temporary)
  }
  try { await syncDirectory(stateDir) } catch (error) { if (linked) await release(file, identity); throw error }
  return { ownerToken, info: identity }
}

async function inspectInstallerLock(stateDir) {
  try { await root(stateDir) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  const record = await describe(path.join(stateDir, 'installer.lock'))
  return record ? { ownerToken: record.ownerToken } : null
}
async function withInstallerLock(stateDir, action) {
  if (typeof action !== 'function') throw Error('invalid-installer-action')
  await root(stateDir, true)
  const file = path.join(stateDir, 'installer.lock'), guard = path.join(stateDir, 'installer-recovery.lock')
  if (await exists(guard)) throw Error('installer-busy')
  const record = await publish(stateDir, file)
  try {
    if (await exists(guard)) throw Error('installer-busy')
    return await action({ ownerToken: record.ownerToken })
  } finally { await release(file, record.info); await syncDirectory(stateDir) }
}
async function recoverInstallerLock({ stateDir, ownerToken, ownerStopped } = {}) {
  if (ownerStopped !== true || !TOKEN.test(ownerToken || '')) throw Error('installer-recovery-unconfirmed')
  await root(stateDir)
  const file = path.join(stateDir, 'installer.lock'), guard = path.join(stateDir, 'installer-recovery.lock')
  const recovery = await publish(stateDir, guard)
  try {
    const record = await describe(file, true)
    if (!record || record.ownerToken !== ownerToken) throw Error('installer-recovery-unconfirmed')
    const current = await fs.lstat(file)
    if (!same(record.info, current)) throw Error('installer-lock-ownership-changed')
    const archive = path.join(stateDir, '.installer-recovered-' + randomUUID())
    if (record.staging) {
      const stage = await fs.lstat(record.staging)
      if (!same(record.info, stage) || stage.nlink !== 2 || current.nlink !== 2) throw Error('installer-lock-ownership-changed')
    } else if (current.nlink !== 1) throw Error('installer-lock-ownership-changed')
    await fs.rename(file, archive)
    if (record.staging) await fs.rename(record.staging, archive + '.staging')
    await syncDirectory(stateDir)
    return { ok: true, recovered: true, ownerToken }
  } finally { await release(guard, recovery.info); await syncDirectory(stateDir) }
}
module.exports = { withInstallerLock, inspectInstallerLock, recoverInstallerLock }
