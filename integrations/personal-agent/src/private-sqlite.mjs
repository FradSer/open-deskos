import { closeSync, lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { checkProactivePath, createProactiveDirectory, openProactiveTemporary } from './proactive-private.mjs'

export function privateDirectory(directory) {
  createProactiveDirectory(directory)
  const info = lstatSync(directory)
  if (!info.isDirectory() || realpathSync(directory) !== directory || (process.platform !== 'win32'
    && (info.uid !== process.getuid?.() || info.mode & 0o077))) throw Error('Private storage is unavailable or unsafe')
  checkProactivePath(directory)
}

export function openPrivateDatabase(directory, name) {
  privateDirectory(directory)
  const file = join(directory, name)
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const path = file + suffix
    let info
    try { info = lstatSync(path) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      if (!suffix) closeSync(openProactiveTemporary(file))
      continue
    }
    if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path || (process.platform !== 'win32'
      && (info.uid !== process.getuid() || (info.mode & 0o077)))) throw Error('Unsafe private database')
    checkProactivePath(path)
  }
  return new DatabaseSync(file)
}

export function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
