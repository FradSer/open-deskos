'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { integrationPath } = require('./helpers/repo-root')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { createHash } = require('node:crypto')
const { createPersonalAgentClient } = require('../src/personal-agent-client')
const { personalAgentService, until } = require('./helpers/personal-agent-service')

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-child-flow-')))
const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\odk-child-flow-' + createHash('sha256').update(directory).digest('hex').slice(0, 24) : path.join(directory, 's')
let child, channel, result, exited = false, childExit, finishing, diagnostics = '', forcedCleanup = false
const messages = [], waiting = new Set()
function event(type) {
  const index = messages.findIndex(value => value.type === type)
  if (index >= 0) return Promise.resolve(messages.splice(index, 1)[0])
  if (exited) return Promise.reject(Error(`Resident terminated before ${type}: ${diagnostics}`))
  return new Promise((resolve, reject) => {
    const entry = { type, resolve: value => { clearTimeout(timer); waiting.delete(entry); resolve(value) },
      reject: error => { clearTimeout(timer); waiting.delete(entry); reject(error) } }
    const timer = setTimeout(() => entry.reject(Error(`Resident checkpoint ${type} timed out: ${diagnostics}`)), 15000)
    waiting.add(entry)
  })
}
const command = type => child.stdin.write(`${JSON.stringify({ type })}\n`)
const timer = setTimeout(() => finish(1, Error('Child pipeline deadline exceeded')), 60000)
async function bounded(promise, ms, label) {
  let limit
  try { return await Promise.race([promise, new Promise((_, reject) => { limit = setTimeout(() => reject(Error(label)), ms) })]) }
  finally { clearTimeout(limit) }
}
async function stopResident() {
  if (!child) return 0
  if (!exited) {
    command('close'); child.stdin.end()
    try { await bounded(childExit, 2500, 'Resident close deadline exceeded') }
    catch {
      forcedCleanup = true
      child.kill('SIGTERM')
      try { await bounded(childExit, 1000, 'Resident ignored SIGTERM') }
      catch { child.kill('SIGKILL'); await bounded(childExit, 2000, 'Resident did not exit after SIGKILL') }
    }
  }
  return childExit
}
async function finish(code, error) {
  if (finishing) return finishing
  finishing = (async () => {
    clearTimeout(timer)
    if (error) console.error(error)
    const cleanupErrors = []
    const attempt = async operation => { try { await operation() } catch (cleanup) { cleanupErrors.push(cleanup); console.error(cleanup) } }
    await attempt(() => bounded(channel?.close(), 2000, 'Channel cleanup deadline exceeded'))
    await attempt(async () => { const wasActive = child && !exited, status = await stopResident(); if (wasActive) assert.equal(status, 0, diagnostics); else if (status !== 0) code = 1 })
    await attempt(() => fs.promises.rm(directory, { recursive: true, force: true }))
    const cleanupPassed = cleanupErrors.length === 0 && !forcedCleanup
    console.log(JSON.stringify({ ...result, passed: code === 0 && cleanupPassed, cleanupPassed, forcedCleanup, directory }))
    process.exitCode = cleanupPassed ? code : 1
  })()
  return finishing
}

async function startResident(resume = false) {
  exited = false; diagnostics = ''; messages.length = 0
  child = spawn(process.execPath, [integrationPath('personal-agent/tests/helpers/agent-avatar-resident.mjs', __dirname), directory, socketPath,
    ...(resume ? ['--resume'] : []), ...(resume && process.argv.includes('--stall-resident-close') ? ['--stall-close'] : [])], {
    env: { PATH: process.env.PATH, HOME: directory, USERPROFILE: directory, TMPDIR: directory, TEMP: directory, TMP: directory,
      PI_CODING_AGENT_DIR: path.join(directory, 'agent-settings'),
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR } : {}) },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  childExit = new Promise(resolve => {
    child.once('error', error => { diagnostics += error.message; exited = true; for (const entry of waiting) entry.reject(error); resolve(1) })
    child.once('close', code => { exited = true; for (const entry of waiting) entry.reject(Error(`Resident exited ${code}: ${diagnostics}`)); resolve(code) })
  })
  child.stdin.on('error', () => {})
  child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-8192) })
  createInterface({ input: child.stdout }).on('line', line => {
    try {
      const value = JSON.parse(line), entry = [...waiting].find(item => item.type === value.type)
      if (entry) entry.resolve(value)
      else messages.push(value)
    } catch { diagnostics = (diagnostics + line).slice(-8192) }
  })
  const ready = await event('ready')
  assert.equal(ready.pid, child.pid)
  return ready
}

async function bot(action, args) {
  const result = await channel.call('bot', { action, ...args })
  assert.equal(result.ok, true, action + ' failed: ' + result.reason)
  return result
}

async function directMessage(text, expected) {
  const id = 'reporter'
  const { bot: profile, turns } = await bot('read', { id })
  assert.ok(turns.some(turn => turn.source === 'delegated' && turn.response.includes('Three synthetic measurements')))
  const sent = await bot('send', { id, revision: profile.revision, cursor: profile.cursor, text })
  await until(async () => (await bot('read', { id })).turns.some(turn => turn.taskId === sent.taskId
    && turn.turn === sent.turn && turn.source === 'direct' && turn.identity.name === 'Reporter 中文'
    && turn.state === 'finished' && turn.verification === 'not_run' && turn.response === expected),
  'Direct reply did not commit')
}

async function discussion(id) {
  const name = 'Private group'
  const members = ['reader', 'reporter']
  if (id) {
    const { rooms } = await bot('list')
    assert.ok(rooms.some(room => room.id === id && room.name === name))
  } else {
    id = (await bot('room_create', { name, members })).id
    const { room } = await bot('room_read', { id })
    await bot('room_send', { id, cursor: room.cursor, text: 'Discuss the review' })
  }
  await until(async () => {
    const { turns } = await bot('room_read', { id })
    return turns.length === 2 && members.every(member => turns.some(turn => turn.identity.id === member
      && turn.state === 'finished' && turn.verification === 'not_run'
      && turn.response === (member === 'reader' ? 'Reader room answer.' : 'Reporter room answer.')))
  }, 'Both room replies must commit')
  return id
}

async function run() {
  const initial = await startResident()
  const token = process.platform === 'win32' ? fs.readFileSync(path.join(directory, 'channel.token'), 'utf8').trim() : ''
  channel = personalAgentService(createPersonalAgentClient({ socketPath, token, reconnectDelayMs: 50 }))
  let leaked = false
  channel.subscribe(frame => {
    if (/Direct question|Direct answer|Private group|Discuss the review|room answer/.test(JSON.stringify(frame))) leaked = true
  })
  await channel.start()
  const ready = () => until(() => channel.snapshot().state === 'idle' && channel.snapshot().agents?.botRevision, 'Resident unavailable')
  const disconnected = () => until(() => channel.snapshot().state === 'unavailable', 'Disconnect not reported')
  const active = state => until(() => channel.snapshot().agents?.tasks.find(task => task.state === state), 'Child did not reach ' + state)
  const settled = () => until(() => channel.snapshot().agents?.state === 'live' && !channel.snapshot().agents.tasks.length, 'Task still active')
  async function submit() {
    assert.equal((await channel.call('text', 'Run the saved reporter.')).accepted, true)
    await event('child_started')
    await ready()
    const task = await active('running')
    assert.equal(task.identity.revision, initial.identity.revision)
    assert.equal(task.identity.name, initial.identity.name)
    assert.equal(task.identity.avatar, 'book')
    return task
  }
  await ready()
  const first = await submit()
  assert.equal(channel.snapshot().state, 'idle', 'The child must survive the completed parent admission')
  command('disconnect')
  await event('disconnected')
  await disconnected()
  command('connect')
  await event('connected')
  assert.equal((await active('running')).taskId, first.taskId)
  command('release')
  const completed = await event('child_finished')
  assert.equal(completed.task.state, 'finished')
  assert.equal(completed.task.verification.status, 'not_run')
  assert.match(completed.task.response, /Three synthetic measurements/)
  await settled()
  await directMessage('Direct question one', 'Direct answer one.')
  const room = await discussion()
  command('disconnect')
  await event('disconnected')
  await disconnected()
  assert.equal(await stopResident(), 0)
  assert.equal(forcedCleanup, false)
  if (process.argv.includes('--drop-saved-identity')) {
    const file = path.join(directory, 'state/personal-agent/children/bots.sqlite')
    fs.renameSync(file, file + '.missing')
  }
  const restarted = await startResident(true)
  assert.notEqual(restarted.pid, initial.pid)
  assert.deepEqual(restarted.identity, initial.identity)
  assert(restarted.tasks.some(task => task.taskId === first.taskId && task.state === 'finished'))
  await ready()
  await directMessage('Direct question follow up', 'Direct answer two.')
  await discussion(room)
  assert.equal(leaked, false, 'Public status cannot contain private bot conversations')
  const second = await submit()
  assert.notEqual(second.taskId, first.taskId)
  command('cancel')
  await event('cancelling')
  assert.equal((await active('cancelling')).taskId, second.taskId)
  command('release')
  const cancelled = await event('child_finished')
  assert.equal(cancelled.task.state, 'cancelled')
  assert.equal(cancelled.task.response, '')
  await settled()
  result = { scope: 'offline Durable resident, socket, Shell service and native protocol', transport: 'private-ndjson',
    starts: 2, directTurns: 2, roomReplies: 2, roomRestart: true, savedRestart: true,
    residentPids: [initial.pid, restarted.pid], reconnect: true, cancellation: true, externalModelCalls: 0, physicalInput: false }
}

run().then(() => finish(0), error => finish(1, error))
