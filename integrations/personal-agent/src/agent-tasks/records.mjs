import { lstatSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { validSubagentMaxSteps } from '../alma/subagent-budget.mjs'
import { checkProactivePath, createProactiveDirectory, readProactiveFile } from '../proactive-private.mjs'

const LIMIT = 4 * 1024 * 1024
export const ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
export const TASK = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const REVISION = /^[a-f0-9]{64}$/
export const AGENT_AVATARS = Object.freeze(['agent', 'book', 'code', 'compass', 'spark'])
export const ACTIVE = new Set(['starting', 'running', 'cancelling'])
export const STATES = [...ACTIVE, 'finished', 'failed', 'cancelled', 'interrupted']
export const VERIFICATION = ['not_run', 'passed', 'needs_review']
export const LEARNING = ['skipped', 'disabled', 'applied', 'needs_review']
export const object = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key))
export const text = (value, limit, empty = false) => typeof value === 'string' && (empty || value.trim().length > 0)
  && Buffer.byteLength(value) <= limit && Buffer.from(value).toString('utf8') === value && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)
export const revision = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const pendingVerification = () => ({ status: 'needs_review', summary: 'Execution did not establish verified completion.' })
// Legacy records have no source flag. The final verification status cannot
// establish whether a transcript contains a private tool result.
export const privateTaskHistory = task => task.privateData !== false || task.state === 'interrupted'
// A saved bot has one worker. Preserve its turn order even if the clock repeats a millisecond.
export const now = (after = undefined) => new Date(after ? Math.max(Date.now(), Date.parse(after) + 1) : Date.now()).toISOString()

export function validateIdentity(value, stored = false) {
  if (!object(value, ['id', 'name', 'role', 'avatar', ...(stored ? ['revision'] : ['expectedRevision'])])
    || !text(value.id, 64) || !ID.test(value.id) || !text(value.name, 120) || /[\x00-\x1f]/.test(value.name)
    || !text(value.role, 4096) || !AGENT_AVATARS.includes(value.avatar)
    || (value.expectedRevision !== undefined && !REVISION.test(value.expectedRevision))) throw Error('Invalid saved agent identity')
  const definition = { id: value.id, name: value.name, role: value.role, avatar: value.avatar }
  if (stored && value.revision !== revision(definition)) throw Error('Invalid saved agent revision')
  return { ...definition, revision: revision(definition) }
}

export function validSnapshot(value) {
  return object(value, ['id', 'name', 'avatar', 'revision']) && text(value.id, 64) && ID.test(value.id)
    && text(value.name, 120) && !/[\x00-\x1f]/.test(value.name) && AGENT_AVATARS.includes(value.avatar)
    && typeof value.revision === 'string' && REVISION.test(value.revision)
}

export function validateState(state) {
  if (!object(state, ['version', 'identities', 'tasks']) || state.version !== 1 || !Array.isArray(state.identities) || state.identities.length > 64
    || !Array.isArray(state.tasks) || state.tasks.length > 128) throw Error('Invalid private agent task state')
  for (const identity of state.identities) validateIdentity(identity, true)
  if (new Set(state.identities.map(item => item.id)).size !== state.identities.length) throw Error('Duplicate saved agent identity')
  for (const task of state.tasks) {
    if (!object(task, ['taskId', 'identity', 'role', 'request', 'state', 'response', 'verification', 'learning', 'createdAt', 'updatedAt', 'turn', 'privateData', 'maxSteps'])
      || (task.maxSteps !== undefined && !validSubagentMaxSteps(task.maxSteps))
      || (task.privateData !== undefined && typeof task.privateData !== 'boolean')
      || !TASK.test(task.taskId) || !STATES.includes(task.state) || !text(task.role, 4096, true) || !text(task.request, 8192)
      || !text(task.response, 16384, true) || !Number.isSafeInteger(task.turn) || task.turn < 1
      || !Number.isFinite(Date.parse(task.createdAt)) || !Number.isFinite(Date.parse(task.updatedAt))
      || !object(task.verification, ['status', 'summary']) || !VERIFICATION.includes(task.verification.status) || !text(task.verification.summary, 1024)
      || !LEARNING.includes(task.learning)
      || (task.identity !== null && !validSnapshot(task.identity))) throw Error('Invalid private agent task record')
  }
  if (new Set(state.tasks.map(item => item.taskId)).size !== state.tasks.length) throw Error('Duplicate agent task handle')
  if (Buffer.byteLength(JSON.stringify(state)) > LIMIT) throw Error('Agent task storage capacity reached')
  return state
}

export function privateDirectory(directory) {
  createProactiveDirectory(directory)
  const info = lstatSync(directory)
  if (!info.isDirectory() || realpathSync(directory) !== directory || (process.platform !== 'win32'
    && (info.uid !== process.getuid?.() || info.mode & 0o077))) throw Error('Agent task storage is unavailable or unsafe')
  checkProactivePath(directory)
}

function readRecord(directory, name, limit, empty) {
  const file = join(directory, name)
  try { lstatSync(file) } catch (error) {
    if (error.code === 'ENOENT') return empty
    throw error
  }
  return JSON.parse(readProactiveFile(file, limit))
}

export function readLegacyRegistry(directory) {
  try { return validateState(readRecord(directory, 'state.json', LIMIT, { version: 1, identities: [], tasks: [] })) }
  catch { throw Error('Agent task records are unavailable or unsafe') }
}

// A direct conversation has one stable handle. Only the latest turn can be active.
// Keep the public text for the display, never the model context or role instructions.
const HISTORY_LIMIT = 96 * 1024
const MAX_TURNS = 32
export function validateHistory(id, history) {
  if (!object(history, ['version', 'turns']) || history.version !== 1 || !Array.isArray(history.turns)
    || history.turns.length > MAX_TURNS) throw Error('Invalid bot conversation')
  const first = history.turns[0]
  for (const [index, item] of history.turns.entries()) {
    if (!object(item, ['taskId', 'turn', 'identity', 'request', 'response', 'state', 'updatedAt', 'verification'])
      || typeof item.taskId !== 'string' || !TASK.test(item.taskId) || item.taskId !== first.taskId
      || !Number.isSafeInteger(item.turn) || item.turn < 1 || item.turn !== first.turn + index
      || !validSnapshot(item.identity) || item.identity.id !== id || !text(item.request, 3000)
      || !text(item.response, 16384, true) || (item.state === 'finished' ? !item.response.trim() : item.response !== '')
      || !STATES.includes(item.state) || (ACTIVE.has(item.state) && index !== history.turns.length - 1)
      || !VERIFICATION.includes(item.verification) || !text(item.updatedAt, 32) || !Number.isFinite(Date.parse(item.updatedAt))) {
      throw Error('Invalid bot turn')
    }
  }
  return history
}

export function readLegacyDirect(directory, id) {
  const history = readRecord(directory, `direct-${id}.json`, HISTORY_LIMIT, { version: 1, turns: [] })
  return validateHistory(id, history).turns
}

export function boundedHistory(id, items) {
  const turns = items.slice(-MAX_TURNS)
  const history = { version: 1, turns }
  while (turns.length > 1 && Buffer.byteLength(JSON.stringify(history)) > HISTORY_LIMIT) turns.shift()
  return validateHistory(id, history).turns
}

// An answer keeps the author's identity from admission, even if the profile changes.
export function authorOf({ id, name, avatar, revision }) {
  return { id, name, avatar, revision }
}
