import { createHash, randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate } from 'node:timers/promises'
import { openPrivateDatabase, privateDirectory, transaction } from './private-sqlite.mjs'
import { readProactiveFile } from './proactive-private.mjs'

export const memoryDigest = text => createHash('sha256').update(text).digest('hex')

export class MemoryRevisionConflict extends Error {
  constructor() { super('Memory changed. Read its current revision.') }
}

export const NOTE_BYTES = 16 * 1024
export const ACTIVE_LESSONS = 256
export const TOTAL_LESSONS = 512
// Each property needs at least eight bytes, including the separator. Read one past the maximum.
const noteRows = Math.floor(NOTE_BYTES / 8)
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const common = new Set(('a an the of on to from by at in for and or is was are were be have has had do did does ' +
  'i my me our we your you they he she it what which when where how why can could would please ' +
  '了 的 我 你 他 她 吗 呢 和 有 在 是 我们 你们 我的 你的 什么 哪个 如何 怎么 能否 之前 请问 帮我 一下 现在').split(' '))

// Keep segmented words for names. Adjacent pairs also match across CJK transcription boundaries.
function terms(text) {
  const normalized = text.normalize('NFKC').toLowerCase()
  const result = []
  for (const part of segmenter.segment(normalized)) {
    if (!part.isWordLike) continue
    for (const word of part.segment.match(/[\p{L}\p{N}]+/gu) ?? []) {
      if (word.length <= 80 && !common.has(word)) result.push(word)
    }
  }
  const seen = new Set(result)
  for (const [run] of normalized.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{2,}/gu)) {
    const chars = [...run]
    for (let i = 1; i < chars.length; i++) {
      const pair = chars[i - 1] + chars[i]
      if (common.has(chars[i - 1]) || common.has(chars[i]) || common.has(pair) || seen.has(pair)) continue
      result.push(pair)
      seen.add(pair)
    }
  }
  return result
}

// One contentless index per request. A large journal must not block stop or socket handling.
export async function indexPassages(passages, signal = undefined) {
  signal?.throwIfAborted()
  const index = new DatabaseSync(':memory:')
  function close() {
    signal?.removeEventListener('abort', close)
    if (index.isOpen) index.close()
  }
  try {
    index.exec("CREATE VIRTUAL TABLE passages USING fts5(terms, content='', tokenize='porter unicode61')")
    const insert = index.prepare('INSERT INTO passages(rowid, terms) VALUES (?, ?)')
    index.exec('BEGIN')
    let start = performance.now()
    for (const [i, row] of passages.entries()) {
      signal?.throwIfAborted()
      insert.run(i + 1, terms(row.text).join(' '))
      if (performance.now() - start >= 8) {
        await setImmediate(undefined, { signal })
        start = performance.now()
      }
    }
    signal?.throwIfAborted()
    index.exec('COMMIT')
    const search = index.prepare('SELECT rowid FROM passages WHERE passages MATCH ? ORDER BY rank, rowid DESC')
    signal?.addEventListener('abort', close, { once: true })
    return {
      close,
      rank(query, limit, allowed = undefined, topic = undefined) {
        signal?.throwIfAborted()
        if (!Number.isSafeInteger(limit) || limit < 1) return []
        const focus = topic && topic !== query ? new Set(terms(topic)) : undefined
        // FTS5 adds each phrase's BM25 score. Give event words an extra vote
        // without removing time qualifiers or admitting new search terms.
        const match = [...new Set(terms(query))].slice(0, 40).map(word => {
          const phrase = '"' + word + '"'
          return focus?.has(word) ? phrase + ' OR ' + phrase : phrase
        }).join(' OR ')
        const hits = []
        if (!match) return hits
        for (const { rowid } of search.iterate(match)) {
          const row = passages[Number(rowid) - 1]
          if (!allowed || allowed(row)) hits.push(row)
          if (hits.length === limit) break
        }
        return hits
      },
    }
  } catch (error) { close(); throw error }
}

export async function rankPassages(query, passages, { limit = 12, signal = undefined } = {}) {
  const index = await indexPassages(passages, signal)
  try { return index.rank(query, limit) } finally { index.close() }
}

function openStore(stateDir) {
  const db = stateDir === ':memory:' ? new DatabaseSync(':memory:')
    : openPrivateDatabase(join(stateDir, 'personal-agent'), 'sag2.sqlite')
  try {
    db.exec("PRAGMA busy_timeout=1000; PRAGMA secure_delete=ON; PRAGMA trusted_schema=OFF")
    db.exec('CREATE TABLE IF NOT EXISTS records (' +
      'owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, text TEXT NOT NULL, metadata TEXT NOT NULL, revision TEXT NOT NULL,' +
      'PRIMARY KEY(owner, kind, id)) STRICT')
    db.exec('CREATE TABLE IF NOT EXISTS imports (owner TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(owner, kind)) STRICT')
    return db
  } catch (error) { db.close(); throw error }
}

/** Store named notes, verified lessons and scoped feedback. Only Pi Durable stores conversation originals. */
export function createSAG2({ stateDir }) {
  let database, closed = false
  function db() {
    if (closed) throw Error('Private memory is closed')
    return database ??= openStore(stateDir)
  }
  return {
    get available() {
      try { db(); return true } catch { return false }
    },
    close() {
      if (!closed) database?.close()
      closed = true
    },
    scope(owner, kind) {
      const key = owner === stateDir ? 'self' : memoryDigest(owner)
      function list(filters = {}, limit = kind === 'notes' ? noteRows : 513, signal = undefined) {
        signal?.throwIfAborted()
        let sql = 'SELECT id,text,metadata,revision FROM records WHERE owner=? AND kind=?'
        const args = [key, kind]
        if (filters.ids) {
          sql += ' AND id IN (SELECT value FROM json_each(?))'
          args.push(JSON.stringify(filters.ids))
        }
        if (filters.rule_id !== undefined) {
          sql += " AND json_extract(metadata, '$.rule_id')=? AND json_extract(metadata, '$.rule_version_key')=?"
          args.push(filters.rule_id, filters.rule_version_key)
        }
        const order = kind === 'feedback' ? ' DESC' : ' ASC'
        const rows = db().prepare(sql + ' ORDER BY rowid' + order + ' LIMIT ?').all(...args, limit)
          .map(row => ({ ...row, metadata: JSON.parse(String(row.metadata)) }))
        if (kind === 'notes' && rows.length >= noteRows) throw Error('Private notebook exceeds its limit')
        return rows
      }

      function put(id, text, metadata = {}, { replace = true, signal = undefined, expectedRevision = undefined } = {}) {
        signal?.throwIfAborted()
        // SQLite's UTF-8 binding replaces unpaired surrogates. Reject them before changing a record.
        if (!id.isWellFormed() || !text.isWellFormed()) throw Error('Invalid Unicode in private memory.')
        const store = db()
        const insert = () => {
          const current = store.prepare('SELECT revision FROM records WHERE owner=? AND kind=? AND id=?').get(key, kind, id)
          if (expectedRevision !== undefined && current?.revision !== expectedRevision) throw new MemoryRevisionConflict()
          if (current && !replace) return { id, created: false }
          const revision = randomUUID()
          if (current && kind !== 'feedback') {
            store.prepare('UPDATE records SET text=?, metadata=?, revision=? WHERE owner=? AND kind=? AND id=?')
              .run(text, JSON.stringify(metadata), revision, key, kind, id)
          } else {
            store.prepare('INSERT OR REPLACE INTO records VALUES (?, ?, ?, ?, ?, ?)')
              .run(key, kind, id, text, JSON.stringify(metadata), revision)
          }
          return { id, created: !current, revision }
        }
        if (store.isTransaction) return insert()
        return transaction(store, () => {
          const result = insert()
          checkSize()
          return result
        })
      }

      function checkSize() {
        if (kind === 'experience') {
          const counts = db().prepare("SELECT count(*) AS total, count(*) FILTER (WHERE json_type(metadata, '$.retired') IS NULL) AS active " +
            "FROM records WHERE owner=? AND kind=?").get(key, kind)
          if (counts.total > TOTAL_LESSONS || counts.active > ACTIVE_LESSONS) throw Error('Experience capacity reached')
        }
        if (kind !== 'notes') return
        const data = Object.fromEntries(list().map(row => [row.id, row.text]))
        if (Buffer.byteLength(JSON.stringify(data)) > NOTE_BYTES) throw Error('Private memory exceeds the 16 KiB limit.')
      }

      function current(items, signal = undefined) {
        if (!items.length) return []
        const rows = list({ ids: items.map(item => item.id) }, items.length, signal)
        const versions = new Map(rows.map(row => [row.id, row.revision]))
        return items.filter(row => versions.get(row.id) === row.revision)
      }

      return {
        list, put, current,
        async search(query, { limit = 32, signal = undefined } = {}) {
          const rows = list({}, undefined, signal)
          const passages = rows.map(row => ({ text: kind === 'notes' ? row.id + '\n' + row.text : row.text, row }))
          const hits = await rankPassages(query, passages, { limit, signal })
          return current(hits.map(hit => hit.row), signal)
        },
        remove(id, signal = undefined, expectedRevision = undefined) {
          signal?.throwIfAborted()
          const sql = 'DELETE FROM records WHERE owner=? AND kind=? AND id=? AND (? IS NULL OR revision=?)'
          return db().prepare(sql).run(key, kind, id, expectedRevision ?? null, expectedRevision ?? null).changes > 0
        },
        importOnce(read) {
          const store = db()
          transaction(store, () => {
            if (!store.prepare('INSERT OR IGNORE INTO imports VALUES (?, ?)').run(key, kind).changes) return
            for (const { id, text, metadata } of read()) put(id, text, metadata, { replace: false })
            checkSize()
          })
        },
      }
    },
  }
}

function exists(file) {
  try { lstatSync(file); return true } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

/** An old import receipt can cover a later deletion. Never replay its source into a new store. */
export function initialRecords(scope, stateDir, kind, file, bytes, decode) {
  let complete = !file
  return () => {
    if (complete) return
    scope.importOnce(() => {
      if (exists(join(stateDir, 'personal-agent', 'memory-migrations', kind)) || !exists(file)) return []
      privateDirectory(dirname(file))
      return decode(JSON.parse(readProactiveFile(file, bytes)))
    })
    complete = true
  }
}
