'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { inspectNativeProcesses, nativeTurnState } = require('./native-status.cjs')

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const AGENTS = ['pi', 'codex', 'claude']
const BODY_LIMITS = { user: 8192, assistant: 16384, tool: 4096, result: 65536 }
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const inside = (root, file) => file === root || file.startsWith(root + path.sep)
const cleanName = value => typeof value === 'string'
  ? value.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ' ').trim().slice(0, 160).replace(/[\uD800-\uDBFF]$/, '').trimEnd() : ''

function sessionIdentity(agent, nativeSessionId) {
  // Preserve existing Pi references during migration. Other drivers have their
  // own namespace even when two native providers happen to reuse an identity.
  if (agent === 'pi' && UUID.test(nativeSessionId)) return nativeSessionId.toLowerCase()
  const bytes = Buffer.from(hash([agent, nativeSessionId]).slice(0, 32), 'hex')
  bytes[6] = bytes[6] & 15 | 80
  bytes[8] = bytes[8] & 63 | 128
  const value = bytes.toString('hex')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

function bounded(value, limit) {
  if (typeof value !== 'string') return ''
  const bytes = Buffer.from(value)
  if (bytes.length <= limit) return value
  let end = limit
  while (end && (bytes[end] & 192) === 128) end--
  return bytes.subarray(0, end).toString('utf8')
}

/** Open native history for reading only, including after a path was replaced. */
function openHistory(root, file) {
  const canonical = fs.realpathSync(file)
  if (!inside(root, canonical) || canonical !== file) throw Error('Unsafe session history path')
  const expected = fs.lstatSync(canonical)
  if (!expected.isFile()) throw Error('Invalid session history file')
  const fd = fs.openSync(canonical, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const actual = fs.fstatSync(fd)
    if (expected.dev !== actual.dev || expected.ino !== actual.ino || fs.realpathSync(file) !== canonical) throw Error('Session history changed identity')
    return { fd, stat: actual }
  } catch (error) { fs.closeSync(fd); throw error }
}

function readRange(fd, start, length) {
  const buffer = Buffer.alloc(length)
  const read = fs.readSync(fd, buffer, 0, length, start)
  return buffer.subarray(0, read)
}

function records(buffer, start = 0) {
  const rows = []
  let offset = 0
  // A bounded tail may start in the middle of JSON or a UTF-8 code point.
  if (start) { offset = buffer.indexOf(10) + 1; if (!offset) return rows }
  while (offset < buffer.length) {
    const newline = buffer.indexOf(10, offset)
    const end = newline < 0 ? buffer.length : newline
    try {
      const row = JSON.parse(buffer.subarray(offset, end).toString('utf8'))
      if (row && typeof row === 'object') rows.push({ row, offset: start + offset })
    } catch { /* A writer may still be appending its last record. */ }
    offset = end + 1
  }
  return rows
}

function readHistory(root, file, maxBytes, readNames) {
  const { fd, stat } = openHistory(root, file)
  try {
    const head = records(readRange(fd, 0, Math.min(stat.size, 65536)))
    const start = Math.max(0, stat.size - maxBytes)
    const tail = records(readRange(fd, start, Math.min(stat.size, maxBytes)), start)
    return { stat, head, tail, truncated: start > 0, ...(readNames ? { names: readNames(fd, stat, head) } : {}) }
  } finally { fs.closeSync(fd) }
}

function historyNames(fd, stat, agent, identity, previous) {
  // Most updates append records. Recheck the previous boundary because Pi may rewrite a session.
  const anchor = position => readRange(fd, Math.max(0, position - 128), Math.min(position, 128))
  const prior = previous?.dev === stat.dev && previous.ino === stat.ino && previous.size < stat.size
    && previous.anchor.equals(anchor(previous.position)) ? previous : undefined
  const state = { dev: stat.dev, ino: stat.ino, size: stat.size, position: prior?.position ?? 0,
    name: prior?.name ?? '', custom: prior?.custom ?? '' }
  const tag = agent === 'pi' ? /"session_info"/u : /"(?:custom-title|ai-title)"/u
  const limit = 64 * 1024
  let carried = Buffer.alloc(0)
  let oversized = false
  for (let offset = state.position; offset < stat.size;) {
    const chunk = readRange(fd, offset, Math.min(128 * 1024, stat.size - offset))
    if (!chunk.length) break
    let start = 0
    for (let end; (end = chunk.indexOf(10, start)) !== -1; start = end + 1) {
      if (!oversized && carried.length + end - start <= limit) {
        const part = chunk.subarray(start, end)
        const line = (carried.length ? Buffer.concat([carried, part]) : part).toString('utf8')
        if (tag.test(line)) {
          try {
            const row = JSON.parse(line)
            if (agent === 'pi' && row?.type === 'session_info' && typeof row.name === 'string') state.name = cleanName(row.name)
            if (agent === 'claude' && row?.sessionId === identity.nativeSessionId) {
              if (row.type === 'custom-title' && typeof row.customTitle === 'string') state.custom = cleanName(row.customTitle)
              if (row.type === 'ai-title' && typeof row.aiTitle === 'string') state.name = cleanName(row.aiTitle)
            }
          } catch { /* An invalid title record cannot discard the history. */ }
        }
      }
      carried = Buffer.alloc(0)
      oversized = false
      state.position = offset + end + 1
    }
    if (carried.length + chunk.length - start > limit) oversized = true
    if (!oversized && start < chunk.length) carried = Buffer.concat([carried, chunk.subarray(start)])
    offset += chunk.length
  }
  return { ...state, anchor: anchor(state.position) }
}

function createOwnedPiNameReader(root) {
  const cache = new Map()
  return ({ nativeSessionFile: file, nativeSessionId, cwd }) => {
    if (typeof file !== 'string' || !inside(root, file) || !file.endsWith('.jsonl')) return undefined
    let opened
    try {
      opened = openHistory(root, file)
      const { fd, stat } = opened
      const key = [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':')
      const previous = cache.get(file)
      const same = previous && previous.nativeSessionId === nativeSessionId && previous.cwd === cwd
      if (same && previous.key === key) return previous.names.name
      const identity = sourceIdentity('pi', records(readRange(fd, 0, Math.min(stat.size, 65536))))
      if (!identity || identity.nativeSessionId !== nativeSessionId || identity.cwd !== cwd) return undefined
      const names = historyNames(fd, stat, 'pi', identity, same ? previous.names : undefined)
      cache.set(file, { key, nativeSessionId, cwd, names })
      if (cache.size > 128) cache.delete(cache.keys().next().value)
      return names.name
    } catch { return undefined } finally { if (opened) fs.closeSync(opened.fd) }
  }
}

function codexNames(root) {
  const indexed = new Map()
  let opened
  try {
    opened = openHistory(root, path.join(root, 'session_index.jsonl'))
    const start = Math.max(0, opened.stat.size - 1024 * 1024)
    for (const { row } of records(readRange(opened.fd, start, opened.stat.size - start), start)) {
      if (typeof row.id === 'string' && typeof row.thread_name === 'string') indexed.set(row.id, cleanName(row.thread_name))
    }
  } catch {} finally { if (opened) fs.closeSync(opened.fd) }
  let db, lookup
  return {
    name(id) {
      if (indexed.has(id)) return indexed.get(id)
      if (lookup === undefined) {
        lookup = null
        try {
          const states = fs.readdirSync(root).filter(name => /^state_\d+\.sqlite$/.test(name))
            .sort((a, b) => Number(b.slice(6, -7)) - Number(a.slice(6, -7)))
          const file = states.length && path.join(root, states[0])
          if (file && fs.realpathSync(file) === file && fs.lstatSync(file).isFile()) {
            const { DatabaseSync } = require('node:sqlite')
            // Immutable mode also avoids writing WAL or shared-memory files.
            db = new DatabaseSync(pathToFileURL(file).href + '?mode=ro&immutable=1', { readOnly: true, allowExtension: false })
            lookup = db.prepare('SELECT name FROM threads WHERE id = ?')
          }
        } catch { /* Some Codex versions only provide a JSONL index. */ }
      }
      try { return cleanName(lookup?.get(id)?.name) } catch { return '' }
    },
    close() { db?.close() },
  }
}

function sourceIdentity(agent, rows) {
  for (const { row } of rows) {
    const data = agent === 'pi' && row.type === 'session' ? row
      : agent === 'codex' && row.type === 'session_meta' ? row.payload
        : agent === 'claude' && row.sessionId ? row : null
    const nativeSessionId = agent === 'claude' ? data?.sessionId : data?.id
    if (typeof nativeSessionId !== 'string' || !nativeSessionId || nativeSessionId.length > 256) continue
    if (typeof data.cwd !== 'string' || !path.isAbsolute(data.cwd) || /[\x00-\x1f]/.test(data.cwd)) continue
    const startedAt = typeof data.timestamp === 'string' ? Date.parse(data.timestamp) : Number(data.startedAt)
    return { nativeSessionId, cwd: data.cwd, startedAt: Number.isFinite(startedAt) ? startedAt : 0 }
  }
  return null
}

function messageText(content) {
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.filter(part => ['text', 'input_text', 'output_text'].includes(part?.type) && typeof part.text === 'string').map(part => part.text).join('\n') : ''
}

// A successful model step can still request tools. Match results by Pi's IDs,
// including messages with no displayable text, before considering a final answer.
function trackPiMessage(pending, message) {
  if (!message) return false
  if (message.role === 'toolResult' || message.role === 'tool') {
    const id = message.toolCallId || message.tool_call_id
    if (id) pending.delete(id)
    return false
  }
  if (message.role !== 'assistant') return false
  if (Array.isArray(message.content)) for (const part of message.content) {
    if (part?.type === 'toolCall' || part?.type === 'tool_use') pending.add(part.id)
  }
  return !pending.size && message.stopReason === 'stop' && !message.partial
    && message.channel !== 'analysis' && Boolean(messageText(message.content).trim())
}

function completedPiReplies(rows) {
  const completed = new Set(), pending = new Set()
  let answer
  for (const { row } of rows) {
    const message = row.type === 'message' ? row.message : undefined
    if (!message) continue
    if (message.role === 'user') {
      if (answer) completed.add(answer)
      pending.clear()
      answer = undefined
    } else if (['assistant', 'toolResult', 'tool'].includes(message.role)) {
      answer = trackPiMessage(pending, message) ? message : undefined
    }
  }
  if (answer) completed.add(answer)
  return completed
}

function uniqueReplies(replies, keyFor) {
  const entries = new Map()
  for (const reply of replies) {
    const key = keyFor(reply)
    if (key !== undefined) entries.set(key, entries.has(key) ? null : reply)
  }
  return entries
}

function linkPersistedPiReplies(root, record, events, completeJournal) {
  const native = readHistory(root, record.nativeSessionFile, 2 * 1024 * 1024)
  const identity = sourceIdentity('pi', native.head)
  if (identity?.nativeSessionId !== record.nativeSessionId || identity.cwd !== record.cwd) return events
  const prompts = new Map(), persisted = [], journal = []
  const completed = completedPiReplies(native.tail)
  for (const { row } of native.tail) {
    if (typeof row.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(row.id)) continue
    const message = row.type === 'message' ? row.message : undefined
    const prompt = message?.role === 'user' ? messageText(message.content) : prompts.get(row.parentId)
    if (prompt) prompts.set(row.id, prompt)
    if (completed.has(message)) {
      persisted.push({ id: row.id, text: messageText(message.content), prompt, nativeMessageAt: message.timestamp })
    }
  }
  let prompt
  for (const event of events) {
    if (event.kind === 'user') prompt = ['accepted', 'queued'].includes(event.delivery) ? event.text : undefined
    if (event.kind === 'assistant' && event.stopReason === 'stop' && !event.partial) journal.push({ event, ...event, prompt })
  }
  const byTime = answer => Number.isSafeInteger(answer.nativeMessageAt) ? JSON.stringify([answer.nativeMessageAt, answer.text]) : undefined
  const byTurn = answer => answer.prompt ? JSON.stringify([answer.prompt, answer.text]) : undefined
  const nativeTimes = uniqueReplies(persisted, byTime), journalTimes = uniqueReplies(journal, byTime)
  // Older journals have no native timestamp. Use a unique complete turn from both full histories.
  const comparable = completeJournal && !native.truncated
  const nativeTurns = comparable ? uniqueReplies(persisted, byTurn) : new Map()
  const journalTurns = comparable ? uniqueReplies(journal, byTurn) : new Map()
  const aligned = comparable && persisted.length === journal.length && journal.every((answer,index) => {
    const turn = byTurn(answer)
    return turn && turn === byTurn(persisted[index]) && (byTime(answer) === undefined || byTime(answer) === byTime(persisted[index]))
  })
  const matches = []
  for (const [index, answer] of journal.entries()) {
    const time = byTime(answer), turn = byTurn(answer)
    const match = time !== undefined ? journalTimes.get(time) && nativeTimes.get(time)
      : aligned ? persisted[index] : journalTurns.get(turn) && nativeTurns.get(turn)
    if (match) matches.push({ event: answer.event, id: match.id })
  }
  const unique = uniqueReplies(matches, match => match.id)
  const aliases = new Map([...unique.values()].filter(Boolean).map(match => [match.event, match.id]))
  return events.map(event => aliases.has(event) ? { ...event, nativeEventId: aliases.get(event) } : event)
}

function normalizeEvents(agent, identity, rows) {
  const result = [], fallback = []
  const piReplies = agent === 'pi' ? completedPiReplies(rows) : null
  const emit = (kind, text, position, index = 0, extra = {}) => {
    if (typeof text !== 'string' || !text.trim()) return
    const body = bounded(text, BODY_LIMITS[kind])
    result.push({ kind, text: body, position, part: index, eventId: hash([agent, identity.nativeSessionId, position, kind, index]),
      ...(Buffer.byteLength(body) < Buffer.byteLength(text) ? { truncated: true } : {}), ...extra })
  }
  for (const { row, offset } of rows) {
    if (agent === 'codex' && row.type === 'event_msg' && ['agent_message', 'user_message'].includes(row.payload?.type)) {
      fallback.push({ row, offset }); continue
    }
    const message = agent === 'codex' && row.type === 'response_item' ? row.payload
      : agent === 'pi' && row.type === 'message' ? row.message
        : agent === 'claude' && ['user', 'assistant'].includes(row.type) ? row.message : null
    if (!message || typeof message !== 'object') continue
    if (agent === 'codex' && ['function_call', 'custom_tool_call'].includes(message.type)) {
      emit('tool', message.arguments ?? message.input ?? message.name, offset, 0, { toolName: bounded(message.name || 'Tool', 200), toolCallId: bounded(message.call_id || '', 200) }); continue
    }
    if (agent === 'codex' && ['function_call_output', 'custom_tool_call_output'].includes(message.type)) {
      emit('result', typeof message.output === 'string' ? message.output : JSON.stringify(message.output), offset, 0, { toolCallId: bounded(message.call_id || '', 200) }); continue
    }
    const role = message.role
    const text = messageText(message.content)
    if (role === 'user') emit('user', text, offset)
    if (role === 'assistant' && message.channel !== 'analysis') {
      let stopReason = message.stopReason ?? message.stop_reason
      if (piReplies) {
        if (!piReplies.has(message) && !['length', 'toolUse', 'error', 'aborted', 'deferred', 'pending'].includes(message.stopReason)) stopReason = undefined
      } else {
        stopReason = ['stop', 'end_turn'].includes(stopReason) ? 'stop'
          : ['length', 'max_tokens'].includes(stopReason) ? 'length'
            : ['toolUse', 'tool_use'].includes(stopReason) ? 'toolUse'
              : ['error', 'aborted'].includes(stopReason) ? stopReason : undefined
      }
      emit('assistant', text, offset, 0, {
        ...(stopReason ? { stopReason } : {}), ...(piReplies && message.partial === true ? { partial: true } : {}),
      })
    }
    if (['toolResult', 'tool'].includes(role)) {
      const toolCallId = bounded(message.toolCallId || message.tool_call_id || '', 200)
      // The desk accepts text events. Preserve the native result envelope
      // for empty or image-only results without forwarding binary content.
      const body = agent === 'pi' && toolCallId && !text.trim()
        ? JSON.stringify({ role, toolCallId, ...(typeof message.isError === 'boolean' ? { isError: message.isError } : {}) })
        : text
      emit('result', body, offset, 0, { toolCallId, ...(message.isError ? { isError: true } : {}) })
    }
    for (const [index, part] of (Array.isArray(message.content) ? message.content : []).entries()) {
      if (['toolCall', 'tool_use'].includes(part?.type)) emit('tool', JSON.stringify(part.arguments ?? part.input ?? {}), offset, index + 1, { toolName: bounded(part.name || 'Tool', 200), toolCallId: bounded(part.id || '', 200) })
      if (part?.type === 'tool_result') emit('result', messageText(part.content), offset, index + 1, { toolCallId: bounded(part.tool_use_id || '', 200), ...(part.is_error ? { isError: true } : {}) })
    }
  }
  // Codex records public messages twice in some versions. Prefer response_item;
  // event_msg is a fallback for versions that have no corresponding records.
  for (const kind of ['user', 'assistant']) {
    if (result.some(event => event.kind === kind)) continue
    for (const { row, offset } of fallback) if (row.payload.type === (kind === 'assistant' ? 'agent_message' : 'user_message')) emit(kind, row.payload.message, offset)
  }
  result.sort((a, b) => a.position - b.position || a.part - b.part)
  if (agent === 'codex') {
    const latest = result.findLast(event => event.kind === 'assistant')
    if (latest && rows.some(({ row, offset }) => offset > latest.position && row.type === 'event_msg' && row.payload?.type === 'task_complete')) latest.stopReason = 'stop'
  }
  const retained = []; let bytes = 0
  for (let i = result.length - 1; i >= 0 && retained.length < 300; i--) {
    const size = Buffer.byteLength(result[i].text)
    if (bytes + size > 1024 * 1024) break
    const { position, part, ...event } = result[i]
    retained.push(event); bytes += size
  }
  return retained.reverse()
}

function metadataFiles(root, relative) {
  const result = [], pending = [path.join(root, relative)]
  let remaining = 4096
  while (pending.length && remaining > 0) {
    const directory = pending.pop()
    try {
      if (fs.realpathSync(directory) !== directory || !inside(root, directory)) continue
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (--remaining < 0) break
        const file = path.join(directory, entry.name)
        if (entry.isDirectory() && relative === 'directory-sessions') pending.push(file)
        else if (entry.isFile() && entry.name.endsWith('.json')) result.push(file)
      }
    } catch {}
  }
  return result
}

function liveMetadata(agent, root, processes) {
  if (!['pi', 'claude'].includes(agent)) return new Map()
  const bindings = new Map()
  for (const file of metadataFiles(root, agent === 'pi' ? 'directory-sessions' : 'sessions')) {
    let opened
    try {
      opened = openHistory(root, file)
      if (opened.stat.size > 65536) continue
      const data = JSON.parse(readRange(opened.fd, 0, opened.stat.size).toString('utf8'))
      const id = typeof data.sessionId === 'string' ? data.sessionId.match(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/i)?.[0]?.toLowerCase() : null
      const processInfo = processes.find(info => info.agent === agent && info.pid === data.pid)
      // A reused PID must not make an old session look alive. The native
      // session may begin after its long-lived process, but never before it.
      if (!id || !processInfo || !Number.isFinite(data.startedAt) || data.startedAt + 2000 < processInfo.startedAt || data.startedAt > Date.now() + 60000) continue
      bindings.set(id, { cwd: data.cwd, pid: data.pid, status: ['running', 'working'].includes(data.status) ? 'running'
        : ['idle', 'settled', 'waiting_for_input'].includes(data.status) ? 'settled' : 'unknown',
        processStartedAt: processInfo.startedAt, sessionFile: data.sessionFile })
    } catch {} finally { if (opened) fs.closeSync(opened.fd) }
  }
  return bindings
}

function historyFiles(root, relative, budget) {
  const files = [], pending = [path.join(root, relative)]
  while (pending.length && budget.remaining > 0) {
    const directory = pending.pop()
    let entries
    try { if (fs.realpathSync(directory) !== directory || !inside(root, directory)) continue; entries = fs.readdirSync(directory, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (--budget.remaining < 0) { budget.truncated = true; break }
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) pending.push(file)
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try { files.push({ file, mtime: fs.statSync(file).mtimeMs }) } catch {}
      }
    }
  }
  if (pending.length) budget.truncated = true
  return files.sort((a, b) => b.mtime - a.mtime)
}

function createSessionInventory({ roots, env = process.env, home = os.homedir(), maxSessions = 96, perProvider = 32, inspectProcesses = inspectNativeProcesses } = {}) {
  if (!Number.isSafeInteger(maxSessions) || maxSessions < 1 || maxSessions > 256 || !Number.isSafeInteger(perProvider) || perProvider < 1 || perProvider > 128) throw Error('Invalid inventory limit')
  roots ??= { pi: env.PI_CODING_AGENT_DIR || env.PI_AGENT_DIR || path.join(home, '.pi', 'agent'),
    codex: env.CODEX_HOME || path.join(home, '.codex'), claude: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude') }
  const known = new Map(), cache = new Map()
  let last = { ok: true, sessions: [], providers: [] }
  return {
    async scan() {
      const sessions = [], providers = [], nextKnown = new Map()
      let inspection
      try { inspection = await inspectProcesses() } catch { inspection = { available: false, processes: [] } }
      const processes = Array.isArray(inspection) ? inspection : inspection?.processes || []
      const matchedProcesses = new Set()
      for (const agent of AGENTS) {
        const selected = roots[agent]
        if (!selected) { providers.push({ agent, state: 'unconfigured' }); continue }
        let root
        try { root = fs.realpathSync(selected); if (!fs.statSync(root).isDirectory()) throw Error('Not a directory') } catch (error) { providers.push({ agent, state: error.code === 'ENOENT' ? 'unconfigured' : 'unavailable' }); continue }
        const budget = { remaining: 16384, truncated: false }
        const codex = agent === 'codex' ? codexNames(root) : undefined
        const files = historyFiles(root, agent === 'claude' ? 'projects' : 'sessions', budget)
        const live = liveMetadata(agent, root, Array.isArray(processes) ? processes : [])
        const writerFor = file => {
          const stat = fs.lstatSync(file)
          return stat.isFile() && fs.realpathSync(file) === file ? processes.find(info => info.agent === agent
            && info.files?.some(handle => handle.path === file && handle.dev === stat.dev && handle.ino === stat.ino)) : null
        }
        const writers = new Map()
        for (const { file } of files) { try { const writer = writerFor(file); if (writer) writers.set(file, writer) } catch {} }
        const isLiveFile = file => writers.has(file) || [...live].some(([id, metadata]) => metadata.sessionFile === file || path.basename(file).includes(id))
        files.sort((a, b) => Number(isLiveFile(b.file)) - Number(isLiveFile(a.file)) || b.mtime - a.mtime)
        let read = 0, failed = 0
        for (const { file } of files) {
          if (read >= perProvider) break
          try {
            const stat = fs.lstatSync(file), key = [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':')
            let entry = cache.get(file)
            if (!entry || entry.key !== key) {
              const raw = readHistory(root, file, 65536, agent === 'codex' ? undefined : (fd, info, head) => {
                const identity = sourceIdentity(agent, head)
                if (!identity) return undefined
                return historyNames(fd, info, agent, identity, entry?.nativeSessionId === identity.nativeSessionId ? entry.names : undefined)
              }), identity = sourceIdentity(agent, raw.head)
              if (!identity) { failed++; continue }
              const sessionId = sessionIdentity(agent, identity.nativeSessionId)
              const events = normalizeEvents(agent, identity, raw.tail)
              const answer = events.findLast(event => event.kind === 'assistant')
              const goal = events.findLast(event => event.kind === 'user')
              const session = { sessionId, uuid: sessionId, agent, nativeSessionId: identity.nativeSessionId,
                cwd: identity.cwd, workspaceName: path.basename(identity.cwd) || identity.cwd,
                status: 'unknown', isAlive: false, pid: null, lifecycle: 'unknown', historyOnly: true,
                startedAt: identity.startedAt, updatedAt: stat.mtimeMs, latestGoal: bounded(goal?.text || '', 8192),
                activity: bounded(answer?.text || '', 4096), revision: hash([agent, identity.nativeSessionId, key]),
                capabilities: { read: true, reply: false, cancel: false }, historyTruncated: raw.truncated }
              entry = { key, session, root, file, nativeSessionId: identity.nativeSessionId, names: raw.names,
                nativeState: entry?.nativeSessionId === identity.nativeSessionId && entry.session.cwd === identity.cwd ? entry.nativeState : null }
              cache.set(file, entry)
            }
            if (nextKnown.has(entry.session.sessionId)) continue
            const metadata = live.get(entry.nativeSessionId.toLowerCase())
            const writer = writers.has(file) ? writerFor(file) : null
            let binding = metadata?.cwd === entry.session.cwd ? metadata : null
            if (writer) {
              const raw = readHistory(root, file, 1024 * 1024), identity = sourceIdentity(agent, raw.head)
              if (identity?.nativeSessionId !== entry.nativeSessionId || identity.cwd !== entry.session.cwd
                || !writer.files.some(handle => handle.path === file && handle.dev === raw.stat.dev && handle.ino === raw.stat.ino)) throw Error('Live history changed identity')
              const previous = entry.nativeState
              const retained = previous?.pid === writer.pid && previous.startedAt === writer.startedAt && previous.dev === raw.stat.dev
                && previous.ino === raw.stat.ino && previous.position <= raw.stat.size ? previous.status : 'unknown'
              const status = nativeTurnState(agent, raw.tail, retained)
              entry.nativeState = { pid: writer.pid, startedAt: writer.startedAt, dev: raw.stat.dev, ino: raw.stat.ino, position: raw.stat.size, status }
              binding = { ...writer, processStartedAt: writer.startedAt, status }
            }
            else entry.nativeState = null
            const observed = binding ? { ...entry.session, status: binding.status, isAlive: true, lifecycle: 'live', pid: binding.pid, historyOnly: false,
              revision: hash([entry.key, binding.pid, binding.processStartedAt, binding.status]) } : entry.session
            const session = { ...observed, name: codex?.name(entry.nativeSessionId) ?? (entry.names?.custom || entry.names?.name || '') }
            if (binding) matchedProcesses.add(binding.pid)
            sessions.push(session); nextKnown.set(session.sessionId, entry); read++
          } catch { failed++ }
        }
        codex?.close()
        providers.push({ agent, state: failed && !read ? 'unavailable' : 'available', read, failed,
          omitted: Math.max(0, files.length - read), truncated: budget.truncated || files.length > perProvider })
      }
      known.clear()
      // Provider quotas prevent a large Codex archive from hiding Pi or Claude.
      const buckets = AGENTS.map(agent => sessions.filter(session => session.agent === agent))
      const boundedSessions = []
      for (let index = 0; boundedSessions.length < maxSessions && buckets.some(bucket => bucket[index]); index++) {
        for (const bucket of buckets) if (bucket[index] && boundedSessions.length < maxSessions) boundedSessions.push(bucket[index])
      }
      for (const session of boundedSessions) known.set(session.sessionId, nextKnown.get(session.sessionId))
      for (const file of cache.keys()) if (![...known.values()].some(entry => entry.file === file)) cache.delete(file)
      last = { ok: true, scannedAt: Date.now(), sessions: boundedSessions, providers,
        observation: { available: Array.isArray(inspection) || inspection?.available === true,
          unboundProcesses: processes.filter(info => !matchedProcesses.has(info.pid)).length },
        omittedSessions: providers.reduce((n, provider) => n + (provider.omitted || 0), 0) + Math.max(0, sessions.length - maxSessions) }
      return structuredClone(last)
    },
    async history(sessionId) {
      if (typeof sessionId !== 'string' || !UUID.test(sessionId)) throw Error('Invalid session identity')
      const entry = known.get(sessionId)
      if (!entry) throw Error('Unknown session identity')
      const raw = readHistory(entry.root, entry.file, 2 * 1024 * 1024)
      const identity = sourceIdentity(entry.session.agent, raw.head)
      if (identity?.nativeSessionId !== entry.nativeSessionId || identity.cwd !== entry.session.cwd) throw Error('Session history changed identity')
      return { ok: true, sessionId, agent: entry.session.agent, nativeSessionId: identity.nativeSessionId,
        events: normalizeEvents(entry.session.agent, identity, raw.tail), position: raw.stat.size, truncated: raw.truncated }
    },
    snapshot() { return structuredClone(last) },
    source(sessionId) {
      const entry = known.get(sessionId)
      if (!entry) throw Error('Unknown session identity')
      return { agent: entry.session.agent, nativeSessionId: entry.nativeSessionId, cwd: entry.session.cwd, file: entry.file,
        session: structuredClone(last.sessions.find(session => session.sessionId === sessionId)) }
    },
  }
}

module.exports = { trackPiMessage, createSessionInventory, createOwnedPiNameReader, sessionIdentity, normalizeEvents, linkPersistedPiReplies, bounded }
