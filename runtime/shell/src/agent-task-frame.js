const TASK = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const REVISION = /^[a-f0-9]{64}$/
const AVATARS = new Set(['agent', 'book', 'code', 'compass', 'spark'])
const STATES = new Set(['starting', 'running', 'cancelling'])
const BOT_STATES = new Set([...STATES, 'finished', 'failed', 'cancelled', 'interrupted'])
const unavailable = () => ({ state: 'unavailable', tasks: [] })
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value)
const validTime = value => typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value))
const text = (value, max) => typeof value === 'string' && Buffer.byteLength(value) <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)

const validBotId = id => matches(ID, id) && id.length <= 64
const validName = name => text(name, 120) && name.trim() && !/[\x00-\x1f]/.test(name)

function parseIdentity(saved) {
  if (!validBotId(saved?.id) || !validName(saved.name) || !AVATARS.has(saved.avatar) || !matches(REVISION, saved.revision)) return null
  return { id: saved.id, name: saved.name, avatar: saved.avatar, revision: saved.revision }
}

function parseAgentTasks(value) {
  if (value?.state !== 'live' || !Array.isArray(value.tasks) || value.tasks.length > 4) return unavailable()
  const tasks = [], seen = new Set()
  for (const item of value.tasks) {
    if (!matches(TASK, item?.taskId) || seen.has(item.taskId) || !STATES.has(item.state) || !validTime(item.updatedAt)) return unavailable()
    seen.add(item.taskId)
    const identity = parseIdentity(item.identity)
    if (item.identity !== null && !identity) return unavailable()
    tasks.push({ taskId: item.taskId, identity, state: item.state, updatedAt: item.updatedAt })
  }
  return { state: 'live', tasks, ...(matches(TASK, value.botRevision) ? { botRevision: value.botRevision } : {}) }
}

const validHandle = value => matches(TASK, value?.taskId) && Number.isSafeInteger(value.turn) && value.turn > 0

function parseSummary(item) {
  if (!validHandle(item) || !BOT_STATES.has(item.state) || !validTime(item.updatedAt)
    || !['not_run', 'passed', 'needs_review'].includes(item.verification)) return null
  const { taskId, turn, state, updatedAt, verification } = item
  return { taskId, turn, state, updatedAt, verification }
}

function parseRoom(entry) {
  const { id, name, members, cursor } = entry ?? {}
  if (!matches(TASK, id) || !validName(name) || !matches(REVISION, cursor)
    || !Array.isArray(members) || members.length < 2 || members.length > 4
    || !members.every(validBotId) || new Set(members).size !== members.length) return null
  const latest = parseSummary(entry.latest)
  if (entry.latest !== undefined && latest?.taskId !== id) return null
  return { id, name, members, cursor, ...(entry.unavailable === true ? { unavailable: true } : latest ? { latest } : {}) }
}

function parseTurns(items, profile) {
  if (!Array.isArray(items) || items.length > 32) return null
  const turns = [], seen = new Set()
  for (const item of items) {
    const summary = parseSummary(item), identity = parseIdentity(item?.identity)
    if (!summary || !identity || !text(item.request, 8192) || !item.request.trim() || !text(item.response, 16384)
      || (item.state === 'finished' ? !item.response.trim() : item.response !== '')) return null
    if (profile.members) {
      const prior = turns.at(-1)
      if (item.source !== 'room' || item.taskId !== profile.id || !profile.members.includes(identity.id)
        || prior?.turn > item.turn || (prior?.turn === item.turn && prior.request !== item.request)) return null
    } else if (identity.id !== profile.id || !['direct', 'delegated'].includes(item.source)) return null
    const key = item.taskId + '/' + item.turn + '/' + identity.id
    if (seen.has(key)) return null
    seen.add(key)
    const turn = { ...summary, identity, source: item.source, request: item.request, response: item.response }
    if (item.state === 'running' && item.source !== 'delegated' && item.preview !== undefined) {
      if (!text(item.preview, 4096)) return null
      turn.preview = item.preview
    }
    turns.push(turn)
  }
  return turns
}

// Only the requesting Shell frame may receive these fields. Do not merge them into activity.
function parseBotResult(command, result) {
  const unknown = { ok: false, reason: 'unknown' }
  if (result?.ok !== true) return result?.ok === false && ['busy', 'invalid', 'capacity', 'unavailable', 'stale'].includes(result.reason)
    ? { ok: false, reason: result.reason } : unknown
  if (command.action === 'list') {
    if (!Array.isArray(result.bots) || result.bots.length > 64) return unknown
    const bots = [], seen = new Set()
    for (const entry of result.bots) {
      const identity = parseIdentity(entry), latest = parseSummary(entry?.latest)
      if (!identity || !matches(REVISION, entry.cursor) || seen.has(identity.id) || (entry.latest !== undefined && !latest)) return unknown
      seen.add(identity.id)
      bots.push({ ...identity, cursor: entry.cursor, ...(entry.unavailable === true ? { unavailable: true } : latest ? { latest } : {}) })
    }
    if (result.rooms === undefined) return { ok: true, bots }
    if (!Array.isArray(result.rooms) || result.rooms.length > 16) return unknown
    const rooms = []
    for (const entry of result.rooms) {
      const room = parseRoom(entry)
      if (!room || !room.members.every(id => seen.has(id)) || rooms.some(other => other.id === room.id)) return unknown
      rooms.push(room)
    }
    return { ok: true, bots, rooms }
  }
  if (command.action === 'read' || command.action === 'room_read') {
    const { bot, omittedCount } = result
    const profile = command.action === 'read' ? parseIdentity(bot) : parseRoom(result.room)
    if (!profile || profile.id !== command.id || !Number.isSafeInteger(omittedCount) || omittedCount < 0) return unknown
    const turns = parseTurns(result.turns, profile)
    if (!turns) return unknown
    if (profile.members) return profile.unavailable ? { ok: false, reason: 'unavailable' }
      : { ok: true, room: profile, omittedCount, turns }
    if (!matches(REVISION, bot.cursor) || !text(bot.role, 4096) || !bot.role.trim()) return unknown
    return { ok: true, bot: { ...profile, cursor: bot.cursor, role: bot.role, ...(bot.unavailable === true ? { unavailable: true } : {}) }, omittedCount, turns }
  }
  if (command.action === 'room_create' && matches(TASK, result.id)) return { ok: true, id: result.id }
  if (command.action === 'save' && matches(ID, result.id) && result.id === command.id) return { ok: true, id: result.id }
  const cancelled = result.taskId === command.taskId && result.turn === command.turn
  if (validHandle(result) && (command.action === 'send' || (command.action === 'cancel' && cancelled)
    || (result.taskId === command.id && (command.action === 'room_send' || (command.action === 'room_cancel' && cancelled))))) {
    return { ok: true, taskId: result.taskId, turn: result.turn }
  }
  return unknown
}
module.exports = { parseAgentTasks, parseBotResult }
