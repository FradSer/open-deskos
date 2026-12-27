import { randomUUID } from 'node:crypto'
import { closeSync, lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { checkProactivePath, openProactiveTemporary } from '../proactive-private.mjs'
import { ACTIVE, TASK, boundedHistory, now, pendingVerification, privateDirectory,
  readLegacyDirect, readLegacyRegistry, validateHistory, validateState } from './records.mjs'

// Adapted from Alma's bot registry. Profiles, direct threads, and room
// membership have separate identities. Model context stays in Pi Durable.
function openDatabase(directory) {
  privateDirectory(directory)
  const file = join(directory, 'bots.sqlite')
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const path = file + suffix
    let info
    try { info = lstatSync(path) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      if (!suffix) closeSync(openProactiveTemporary(file))
      continue
    }
    if (!info.isFile() || info.nlink !== 1 || realpathSync(path) !== path || (process.platform !== 'win32'
      && (info.uid !== process.getuid() || (info.mode & 0o077)))) throw Error('Unsafe bot registry')
    checkProactivePath(path)
  }
  return new DatabaseSync(file)
}

function transaction(db, action) {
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

// Keep the old files inert. A failed import cannot publish a partial registry.
function install(db, directory) {
  const previous = readLegacyRegistry(directory)
  db.exec([
    'CREATE TABLE bots (id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar TEXT NOT NULL, role TEXT NOT NULL, revision TEXT NOT NULL, dm_thread_id TEXT NOT NULL UNIQUE, readable INTEGER NOT NULL DEFAULT 1) STRICT',
    'CREATE TABLE tasks (id TEXT PRIMARY KEY, record TEXT NOT NULL) STRICT',
    'CREATE TABLE direct_turns (thread_id TEXT REFERENCES bots(dm_thread_id), turn INTEGER NOT NULL, record TEXT NOT NULL, PRIMARY KEY(thread_id,turn)) STRICT',
    'CREATE TABLE rooms (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT',
    'CREATE TABLE members (room_id TEXT REFERENCES rooms(id), bot_id TEXT REFERENCES bots(id), PRIMARY KEY(room_id,bot_id)) STRICT',
    'CREATE TABLE rounds (room_id TEXT REFERENCES rooms(id), turn INTEGER NOT NULL, record TEXT NOT NULL, PRIMARY KEY(room_id,turn)) STRICT',
    'PRAGMA user_version=1',
  ].join(';\n'))
  for (const bot of previous.identities) {
    let history, readable = 1
    try { history = readLegacyDirect(directory, bot.id) }
    catch { history = []; readable = 0 }
    const thread = history[0]?.taskId ?? randomUUID()
    db.prepare('INSERT INTO bots VALUES (?,?,?,?,?,?,?)').run(bot.id, bot.name, bot.avatar, bot.role, bot.revision, thread, readable)
    for (const item of history) db.prepare('INSERT INTO direct_turns VALUES (?,?,?)').run(thread, item.turn, JSON.stringify(item))
  }
  for (const task of previous.tasks) db.prepare('INSERT INTO tasks VALUES (?,?)').run(task.taskId, JSON.stringify(task))
}

export function openBotRegistry(directory) {
  const db = openDatabase(directory)
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL')
    const version = db.prepare('PRAGMA user_version').get().user_version
    if (version === 0) transaction(db, () => install(db, directory))
    else if (version !== 1) throw Error('Unknown bot registry format')
    const profiles = db.prepare('SELECT id,name,avatar,role,revision FROM bots ORDER BY rowid')
    const tasks = db.prepare('SELECT id, record FROM tasks ORDER BY rowid')
    const thread = db.prepare('SELECT dm_thread_id AS id,readable FROM bots WHERE id=?')
    const messages = db.prepare('SELECT turn, record FROM direct_turns WHERE thread_id=? ORDER BY turn')
    const storeTask = db.prepare('INSERT INTO tasks VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record')
    const storeMessage = db.prepare('INSERT INTO direct_turns VALUES (?,?,?) ON CONFLICT(thread_id,turn) DO UPDATE SET record=excluded.record')
    const storeRound = db.prepare('INSERT INTO rounds VALUES (?,?,?) ON CONFLICT(room_id,turn) DO UPDATE SET record=excluded.record')
    const save = db.prepare('INSERT INTO bots (id,name,avatar,role,revision,dm_thread_id) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,avatar=excluded.avatar,role=excluded.role,revision=excluded.revision')
    const state = validateState({ version: 1, identities: profiles.all().map(row => ({ ...row })),
      tasks: tasks.all().map(row => {
        const task = JSON.parse(String(row.record))
        if (row.id !== task.taskId) throw Error('Mismatched agent task')
        return task
      }) })
    transaction(db, () => {
      for (const task of state.tasks) {
        if (!ACTIVE.has(task.state)) continue
        // Durable may have committed a private read before the final task write.
        Object.assign(task, { state: 'interrupted', privateData: true, response: '', verification: pendingVerification(), learning: 'skipped', updatedAt: now(task.updatedAt) })
        storeTask.run(task.taskId, JSON.stringify(task))
      }
    })
    function threadId(id) {
      const row = thread.get(id)
      if (!row?.readable || !TASK.test(String(row.id))) throw Error('Bot conversation is unavailable')
      return String(row.id)
    }
    return {
      state, threadId,
      saveIdentity(bot) {
        save.run(bot.id, bot.name, bot.avatar, bot.role, bot.revision, randomUUID())
      },
      saveTask(task) { storeTask.run(task.taskId, JSON.stringify(task)) },
      history(id) {
        const key = threadId(id)
        const turns = messages.all(key).map(row => {
          const item = JSON.parse(String(row.record))
          if (item.taskId !== key || item.turn !== row.turn) throw Error('Mismatched direct turn')
          return item
        })
        validateHistory(id, { version: 1, turns })
        const last = turns.at(-1)
        if (last && ACTIVE.has(last.state)) {
          Object.assign(last, { state: 'interrupted', verification: 'needs_review', updatedAt: now(last.updatedAt) })
          storeMessage.run(key, last.turn, JSON.stringify(last))
        }
        return turns
      },
      saveHistory(id, items) {
        const key = threadId(id)
        const turns = boundedHistory(id, items)
        const last = turns.at(-1)
        if (!last || last.taskId !== key) throw Error('Mismatched bot thread')
        transaction(db, () => {
          storeMessage.run(key, last.turn, JSON.stringify(last))
          db.prepare('DELETE FROM direct_turns WHERE thread_id=? AND turn<?').run(key, turns[0].turn)
        })
        return turns
      },
      rooms: db.prepare('SELECT id,name FROM rooms ORDER BY rowid LIMIT 16').all().map(row => ({
        id: String(row.id), name: String(row.name),
        members: db.prepare('SELECT bot_id FROM members WHERE room_id=? ORDER BY rowid LIMIT 5').all(row.id).map(member => String(member.bot_id)),
      })),
      createRoom({ id, name, members }) {
        transaction(db, () => {
          db.prepare('INSERT INTO rooms VALUES (?,?)').run(id, name)
          for (const bot of members) db.prepare('INSERT INTO members VALUES (?,?)').run(id, bot)
        })
      },
      rounds(id) {
        const records = db.prepare('SELECT turn,record FROM rounds WHERE room_id=? ORDER BY turn LIMIT 33').all(id)
        if (records.length > 32) throw Error('Invalid room history length')
        return records.map(row => {
          const round = JSON.parse(String(row.record))
          if (round.turn !== row.turn || round.taskId !== id) throw Error('Mismatched room round')
          return round
        })
      },
      saveRound(round, first) {
        transaction(db, () => {
          storeRound.run(round.taskId, round.turn, JSON.stringify(round))
          db.prepare('DELETE FROM rounds WHERE room_id=? AND turn<?').run(round.taskId, first)
        })
      },
      close() { db.close() },
    }
  } catch (error) {
    db.close()
    throw Error('Agent task records are unavailable or unsafe', { cause: error })
  }
}
