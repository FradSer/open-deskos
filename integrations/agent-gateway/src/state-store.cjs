'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { ensureStateDirectory } = require('./config-protection.cjs')

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const KINDS = new Set(['sessions', 'mutations', 'events'])

function createStateStore(directory) {
  const root = ensureStateDirectory(directory)
  for (const kind of KINDS) fs.mkdirSync(path.join(root, kind), { recursive: true, mode: 0o700 })
  const file = (kind, id, extension = 'json') => {
    if (!KINDS.has(kind) || !UUID.test(id) || fs.realpathSync(root) !== root || fs.realpathSync(path.join(root, kind)) !== path.join(root, kind)) throw Error('Invalid private gateway state identity')
    return path.join(root, kind, id + '.' + extension)
  }
  const read = (kind, id) => {
    let fd
    try { fd = fs.openSync(file(kind, id), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)); const stat = fs.fstatSync(fd); if (!stat.isFile() || stat.size > 1024 * 1024) throw Error('Invalid private state file'); return JSON.parse(fs.readFileSync(fd, 'utf8')) }
    catch (error) { if (error.code === 'ENOENT') return null; throw error }
    finally { if (fd !== undefined) fs.closeSync(fd) }
  }
  const appendBatch = (id, values) => {
    if (!values.length) return
    const target = file('events', id, 'jsonl')
    const fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0), 0o600)
    try { fs.writeFileSync(fd, values.map(value => JSON.stringify(value) + '\n').join('')); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  }
  return {
    root,
    read,
    list(kind) { return fs.readdirSync(path.join(root, kind)).filter(name => name.endsWith('.json') && UUID.test(name.slice(0, -5))).map(name => read(kind, name.slice(0, -5))) },
    write(kind, id, value) {
      const target = file(kind, id), temporary = file(kind, randomUUID(), 'tmp')
      const body = JSON.stringify(value) + '\n'
      if (Buffer.byteLength(body) > 1024 * 1024) throw Error('Private gateway state exceeds its budget')
      const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600)
      try { fs.writeFileSync(fd, body); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      try {
        fs.renameSync(temporary, target)
        const parent = fs.openSync(path.dirname(target), 'r')
        try { fs.fsyncSync(parent) } finally { fs.closeSync(parent) }
      } catch (error) { try { fs.unlinkSync(temporary) } catch {}; throw error }
    },
    appendBatch,
    append(id, value) { appendBatch(id, [value]) },
    events(id) {
      let fd
      try {
        fd = fs.openSync(file('events', id, 'jsonl'), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
        const stat = fs.fstatSync(fd), size = Math.min(stat.size, 2 * 1024 * 1024), start = stat.size - size
        const bytes = Buffer.alloc(size); fs.readSync(fd, bytes, 0, size, start)
        const lines = bytes.toString('utf8').split('\n'); if (start) lines.shift()
        return lines.flatMap(line => { try { const row = JSON.parse(line); return Number.isSafeInteger(row.position) ? [row] : [] } catch { return [] } })
      } catch (error) { if (error.code === 'ENOENT') return []; throw error }
      finally { if (fd !== undefined) fs.closeSync(fd) }
    },
  }
}

module.exports = { createStateStore }
