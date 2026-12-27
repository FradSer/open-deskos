import { test } from 'node:test'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { openBotScheduler } from '../src/agent-tasks/scheduler.mjs'
import { openAgentTasks } from '../src/agent-tasks/runtime.mjs'
import { validateIdentity } from '../src/agent-tasks/records.mjs'
import { protectProactivePath } from '../src/proactive-private.mjs'
import { until } from './helpers/pi-fixture.mjs'

const profile = { id: 'reader', name: '阅读', avatar: 'book', role: 'PRIVATE ROLE' }
const members = ['reader', 'reader-pro', 'writer']
const other = { id: 'writer', name: '🖋 Writer', avatar: 'agent', role: 'SECOND ROLE' }
const profiles = [profile, { ...profile, id: 'reader-pro', name: '阅读助手' }, other]
const command = (runtime, action, args = {}) => runtime.botCommand({ action, ...args })
const view = (runtime, id) => command(runtime, 'room_read', { id })
const post = (runtime, { id, cursor }, text) => command(runtime, 'room_send', { id, cursor, text })
const stop = (runtime, id, turn) => command(runtime, 'room_cancel', { id, taskId: id, turn })
const direct = (runtime, id) => command(runtime, 'read', { id })
const send = (runtime, id, text) => {
  const { revision, cursor } = direct(runtime, id).bot
  return command(runtime, 'send', { id, revision, cursor, text })
}
async function fixture(t, respond = spec => 'Answer from ' + spec.identity.id) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'odk-rooms-')))
  protectProactivePath(directory)
  const calls = [], updates = []
  let runtime
  async function open() {
    runtime = await openAgentTasks({ directory, onUpdate: value => updates.push(value), createWorker: async spec => {
      calls.push(spec)
      return { prompt: (text, onSnapshot) => respond(spec, onSnapshot, text), abort: async () => {}, close: async () => {} }
    } })
    return runtime
  }
  t.after(async () => { await runtime?.close(); await rm(directory, { recursive: true, force: true }) })
  async function setup() {
    await open()
    for (const value of profiles) runtime.saveIdentity(value)
    const result = command(runtime, 'room_create', { name: '读书会', members })
    assert.equal(result.ok, true)
    return { runtime, id: result.id }
  }
  const idle = () => until(() => !runtime.busy, 'Room did not settle')
  return { directory, calls, updates, open, setup, idle }
}

test('a killed process cannot replay any private, delegated, or room work when its leases expire', async t => {
  const f = await fixture(t)
  const child = fork(new URL('./fixtures/interrupted-bots.mjs', import.meta.url), [f.directory], { execArgv: [] })
  const exited = once(child, 'exit')
  let interrupted
  try {
    const result = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(15000) }),
      exited.then(() => { throw Error('Worker stopped too early') })])
    interrupted = result[0]
  } finally {
    if (child.exitCode == null) child.kill('SIGKILL')
    await exited
  }
  const { id, delegated } = interrupted
  const stale = new Date(Date.now() - 300000)
  for (const lock of ['owner.lock', 'execution/.writer.lock']) await utimes(join(f.directory, lock), stale, stale)
  const resumed = await f.open()
  assert.equal(resumed.status(delegated).state, 'interrupted')
  assert.equal(direct(resumed, 'third').turns[0].state, 'interrupted')
  const prior = view(resumed, id)
  assert.deepEqual(prior.turns.map(item => item.state), ['interrupted', 'interrupted'])
  assert.equal(resumed.busy, false)
  assert.equal(f.calls.length, 0)
  assert.equal(post(resumed, prior.room, '@second answer').turn, 2)
  await f.idle()
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.calls[0].room.history, [])
  assert.equal(view(resumed, id).turns.at(-1).state, 'finished')
  assert.doesNotMatch(await readFile(join(f.directory, 'execution/main.jsonl'), 'utf8'), /PRIVATE/)
})

test('Pi task outcomes match actual bot results and never persist private worker errors', async t => {
  const { directory } = await fixture(t)
  const scheduler = await openBotScheduler(join(directory, 'execution'))
  const signal = new AbortController().signal
  try {
    for (const outcome of ['finished', 'failed', 'cancelled']) {
      assert.equal(await scheduler.schedule(outcome, signal, async () => outcome), outcome)
    }
    assert.equal(await scheduler.schedule('closed', signal, async () => { throw Error('PRIVATE CLEANUP') }), 'failed')
  } finally { await scheduler.close() }
  const journal = await readFile(join(directory, 'execution', 'main.jsonl'), 'utf8')
  assert.doesNotMatch(journal, /PRIVATE CLEANUP/)
  const tasks = journal.trim().split('\n').flatMap(line => JSON.parse(line).writes ?? [])
    .filter(write => write.type === 'task').map(write => write.value)
  assert.deepEqual(tasks.map(task => task.state.outcome.status), ['completed', 'failed', 'aborted', 'failed'])
})

test('a broken round isolates that room without losing access to the roster or private threads', async t => {
  const f = await fixture(t)
  const { runtime, id } = await f.setup()
  const other = command(runtime, 'room_create', { name: 'Other', members }).id
  assert.equal(post(runtime, view(runtime, id).room, 'first').ok, true)
  await f.idle()
  await runtime.close()
  const db = new DatabaseSync(join(f.directory, 'bots.sqlite'))
  try { db.prepare('UPDATE rounds SET record=? WHERE room_id=?').run('damaged', id) }
  finally { db.close() }
  const resumed = await f.open()
  const roster = command(resumed, 'list')
  assert.equal(roster.ok, true)
  assert.equal(roster.rooms.find(item => item.id === id).unavailable, true)
  assert.equal(view(resumed, id).reason, 'unavailable')
  assert.equal(post(resumed, roster.rooms[0], 'ignored').reason, 'unavailable')
  assert.equal(direct(resumed, 'reader').ok, true)
  assert.equal(post(resumed, view(resumed, other).room, '@writer continue').ok, true)
  await f.idle()
  await resumed.close()
  const check = new DatabaseSync(join(f.directory, 'bots.sqlite'), { readOnly: true })
  try { assert.equal(check.prepare('SELECT record FROM rounds WHERE room_id=?').get(id).record, 'damaged') }
  finally { check.close() }
})

test('a failed room write does not suppress Stop or let the cache publish abandoned replies', async t => {
  const gate = Promise.withResolvers()
  const f = await fixture(t, spec => spec.room && spec.identity.id !== 'writer' ? gate.promise : 'Early answer')
  const { runtime, id } = await f.setup()
  try {
    assert.equal(post(runtime, view(runtime, id).room, 'Everyone').ok, true)
    await until(() => view(runtime, id).turns.map(row => row.state).join() === 'running,running,finished', 'Round did not start')
    const db = new DatabaseSync(join(f.directory, 'bots.sqlite'))
    try { db.exec("CREATE TRIGGER fail_round BEFORE UPDATE ON rounds BEGIN SELECT RAISE(FAIL, 'unavailable'); END") }
    finally { db.close() }
    assert.equal(stop(runtime, id, 1).reason, 'unavailable')
    for (const spec of f.calls) if (spec.identity.id !== 'writer') assert.equal(spec.signal.aborted, true)
    assert.equal(view(runtime, id).reason, 'unavailable')
    assert.equal(command(runtime, 'list').rooms[0].unavailable, true)
  } finally { gate.resolve('Late reply') }
  await f.idle()
  assert.equal(send(runtime, 'reader', 'Private').ok, true)
  await f.idle()
  await runtime.close()
  const db = new DatabaseSync(join(f.directory, 'bots.sqlite'))
  try { db.exec('DROP TRIGGER fail_round') }
  finally { db.close() }
  const resumed = await f.open()
  assert.deepEqual(view(resumed, id).turns.map(row => row.state), ['interrupted', 'interrupted', 'finished'])
  assert.equal(view(resumed, id).turns[2].response, 'Early answer')
  assert.equal(f.calls.length, 4)
})

test('the registry imports private threads once and preserves the original bot and thread', async t => {
  const { directory, open, idle, calls } = await fixture(t)
  const saved = validateIdentity(profile)
  const { role, ...author } = saved
  const threadId = 'fa75e810-752b-4530-9b09-a59de3b9dc22'
  const updatedAt = new Date().toISOString()
  const turn = { taskId: threadId, identity: author, turn: 1, state: 'finished', updatedAt, verification: 'not_run',
    request: 'Earlier question', response: 'Earlier answer' }
  const taskId = '67f12559-d803-4e51-a226-69f3cd9f672f'
  const old = { version: 1, identities: [saved], tasks: [{ ...turn, taskId, createdAt: updatedAt, role, learning: 'skipped',
    verification: { status: 'passed', summary: 'Originally checked.' }, request: 'Earlier assignment', response: 'Earlier work' }] }
  const original = JSON.stringify(old)
  for (const [name, value] of [['state.json', original], ['direct-reader.json', JSON.stringify({ version: 1, turns: [turn] })]]) {
    const file = join(directory, name)
    await writeFile(file, value, { mode: 0o600 })
    protectProactivePath(file)
  }
  let runtime = await open()
  assert.equal(runtime.status(taskId).response, 'Earlier work')
  assert.equal(calls.length, 0)
  runtime.saveIdentity({ ...profile, name: 'New name', expectedRevision: saved.revision })
  const receipt = send(runtime, 'reader', 'Continue')
  assert.deepEqual(receipt, { ok: true, taskId: threadId, turn: 2 })
  await idle()
  assert.equal(calls[0].requestId, 'direct/' + threadId + '/2')
  await runtime.close()
  assert.equal(await readFile(join(directory, 'state.json'), 'utf8'), original)
  await writeFile(join(directory, 'state.json'), '{"version":1,"identities":[],"tasks":[]}')
  runtime = await open()
  const history = direct(runtime, 'reader')
  assert.equal(history.bot.name, 'New name')
  assert.deepEqual(history.turns.filter(item => item.source === 'direct').map(item => item.identity.name), ['阅读', 'New name'])
  assert.equal(runtime.status(taskId).response, 'Earlier work')
  assert.equal(calls.length, 1)
  const db = await stat(join(directory, 'bots.sqlite'))
  if (process.platform !== 'win32') assert.equal(db.mode & 0o777, 0o600)
})

test('room participants have separate homes, snapshots, mentions, and private discussion history', async t => {
  const f = await fixture(t)
  const { runtime, id } = await f.setup()
  const room = view(runtime, id).room
  assert.deepEqual(room.members, members)
  assert.equal(post(runtime, room, 'PRIVATE ROOM QUESTION').ok, true)
  assert.equal(post(runtime, room, 'Duplicate').reason, 'stale')
  await f.idle()
  const first = view(runtime, id)
  assert.equal(first.turns.length, 3)
  assert.deepEqual(first.turns.map(item => item.identity.id), members)
  assert(first.turns.every(item => item.source === 'room' && item.taskId === id && item.turn === 1 && item.state === 'finished'))
  assert.equal(new Set(f.calls.map(item => item.home)).size, 3)
  assert(f.calls.every(item => item.room.id === id && item.requestId === 'room/' + id + '/1/' + item.identity.id))
  assert.equal(runtime.list().total, 0)
  assert.deepEqual(direct(runtime, 'reader').turns, [])
  assert.doesNotMatch(JSON.stringify([command(runtime, 'list'), f.updates, runtime.activity(), runtime.workReferences()]), /PRIVATE|Answer from|ROLE/)
  const directed = post(runtime, first.room, '请＠阅读助手 看看，@reader-pro')
  assert.equal(directed.ok, true)
  await f.idle()
  assert.equal(f.calls.length, 4)
  assert.equal(f.calls.at(-1).identity.id, 'reader-pro')
  assert.match(JSON.stringify(f.calls.at(-1).room), /Answer from writer/)
  assert.doesNotMatch(JSON.stringify(f.calls.at(-1).room), /PRIVATE ROLE|SECOND ROLE/)
  const last = view(runtime, id)
  assert.equal(post(runtime, last.room, '@missing please read').reason, 'invalid')
  assert.equal(post(runtime, last.room, '@writer @read').reason, 'invalid')
  assert.equal(f.calls.length, 4)
  assert.equal(post(runtime, last.room, 'mail reader@example.com, @WRITER @阅读').ok, true)
  await f.idle()
  assert.deepEqual(view(runtime, id).turns.slice(-2).map(item => item.identity.id), ['writer', 'reader'])
  const old = view(runtime, id).room
  const saved = runtime.identities().find(item => item.id === 'reader')
  runtime.saveIdentity({ ...profile, name: 'New name', expectedRevision: saved.revision })
  assert.equal(post(runtime, old, 'This view is stale').reason, 'stale')
  assert.equal(post(runtime, view(runtime, id).room, '@all finish').ok, true)
  await f.idle()
  await runtime.close()
  const reopened = await f.open()
  const history = view(reopened, id)
  assert.equal(history.turns.length, 9)
  assert.equal(history.turns[0].identity.name, profile.name)
  assert.equal(history.turns.at(-3).identity.name, 'New name')
  assert.equal(f.calls.length, 9)
  const journal = await readFile(join(f.directory, 'execution', 'main.jsonl'), 'utf8')
  assert.match(journal, /odk\.bot-turn/)
  assert.doesNotMatch(journal, /PRIVATE|Answer from|ROLE|reader@example/)
})

test('an ambiguous bot name or insufficient capacity never starts a partial room round', async t => {
  const gate = Promise.withResolvers()
  const f = await fixture(t, async () => { await gate.promise; return 'done' })
  const { runtime, id } = await f.setup()
  const previous = direct(runtime, other.id).bot
  runtime.saveIdentity({ ...other, name: profile.name, expectedRevision: previous.revision })
  const { room } = view(runtime, id)
  assert.equal(post(runtime, room, '@阅读 please').reason, 'invalid')
  assert.equal(post(runtime, room, '@all @absent').reason, 'invalid')
  try {
    runtime.start({ request: 'Independent first worker' })
    runtime.start({ request: 'Independent second worker' })
    assert.equal(post(runtime, room, '@all please').reason, 'capacity')
    assert.equal(view(runtime, id).turns.length, 0)
    assert.equal(post(runtime, room, '@writer please').ok, true)
  } finally { gate.resolve() }
  await f.idle()
  assert.equal(f.calls.length, 3)
  assert.deepEqual(view(runtime, id).turns.map(item => item.identity.id), ['writer'])
})

test('bounded room reads retain whole rounds and continue the sequence after a restart', async t => {
  const f = await fixture(t)
  const { runtime, id } = await f.setup()
  for (let turn = 1; turn <= 33; turn++) {
    const text = (turn === 33 ? '@all ' : '@writer ') + turn
    assert.equal(post(runtime, view(runtime, id).room, text).turn, turn)
    await f.idle()
  }
  await runtime.close()
  const resumed = await f.open()
  const page = view(resumed, id)
  assert.equal(page.omittedCount, 3)
  assert.equal(page.turns[0].turn, 4)
  assert.deepEqual(page.turns.slice(-3).map(item => item.turn), [33, 33, 33])
  assert.equal(post(resumed, page.room, '@writer more').turn, 34)
  await f.idle()
  const context = f.calls.at(-1).room.history
  assert.equal(context.length, 8)
  assert.equal(context[0].request, '@writer 26')
  assert.equal(context.at(-1).answers.length, 3)
})

test('the newest room round keeps every speaker and marks the reader even when 2000 runes per reply exceed 32 KiB', async t => {
  const answer = '🎯'.repeat(2048)
  const f = await fixture(t, () => answer)
  const { runtime } = await f.setup()
  runtime.saveIdentity({ ...profile, id: 'fourth', name: 'Fourth' })
  const all = [...members, 'fourth']
  const { id } = command(runtime, 'room_create', { name: 'Wide round', members: all })
  const request = 'Question ' + '"'.repeat(2800)
  assert.equal(post(runtime, view(runtime, id).room, request).ok, true)
  await f.idle()
  const previous = view(runtime, id)
  assert.ok(previous.turns.every(row => row.response === answer && row.request === request))
  assert.equal(post(runtime, previous.room, 'Follow up').ok, true)
  await f.idle()
  assert.equal(f.calls.length, 8)
  for (const { room, identity } of f.calls.slice(4)) {
    assert.ok(Buffer.byteLength(JSON.stringify({ room: room.history })) <= 32768)
    assert.equal(room.history.length, 1)
    const [round] = room.history
    assert.equal(round.request, request.slice(0, 2000) + '…')
    assert.deepEqual(round.answers.map(row => row.id), all)
    assert.deepEqual(round.answers.filter(row => row.you).map(row => row.id), [identity.id])
    for (const row of round.answers) assert.match(row.response, /^🎯{1,2000}…$/u)
  }
})

test('atomic room admission and cancellation fence late drafts and preserve finished replies', async t => {
  const gate = Promise.withResolvers()
  const f = await fixture(t, async (spec, onSnapshot) => {
    if (spec.identity?.id === 'writer') return 'Early answer'
    onSnapshot?.('DRAFT ONLY')
    await gate.promise
    onSnapshot?.('Late draft')
    return 'Late answer'
  })
  const { runtime, id } = await f.setup()
  try {
    for (const bad of [['reader'], ['writer','writer'], ['reader', 'unknown']]) {
      assert.equal(command(runtime, 'room_create', { name: 'Invalid', members: bad }).reason, 'invalid')
    }
    const privateTurn = send(runtime, 'reader', 'Direct request')
    await until(() => direct(runtime, 'reader').turns[0]?.preview === 'DRAFT ONLY', 'Missing direct draft')
    const room = view(runtime, id).room
    assert.equal(post(runtime, room, 'Everyone').reason, 'busy')
    assert.equal(view(runtime, id).turns.length, 0)
    assert.equal(command(runtime, 'cancel', { id: 'reader', taskId: privateTurn.taskId, turn: 1 }).ok, true)
    assert(!direct(runtime, 'reader').turns[0].preview)
    assert.equal(post(runtime, room, '@writer @reader-pro').ok, true)
    await until(() => view(runtime, id).turns[0]?.state === 'finished' && view(runtime, id).turns[1]?.preview === 'DRAFT ONLY', 'Missing room draft')
    assert.doesNotMatch(JSON.stringify([command(runtime, 'list'), f.updates]), /DRAFT|Early answer/)
    assert.equal(stop(runtime, id, 2).reason, 'stale')
    assert.equal(stop(runtime, id, 1).ok, true)
    assert.equal(stop(runtime, id, 1).reason, 'stale')
    gate.resolve()
    await f.idle()
    assert.deepEqual(view(runtime, id).turns.map(item => item.state), ['finished', 'cancelled'])
    assert.equal(view(runtime, id).turns[0].response, 'Early answer')
    assert.equal(direct(runtime, 'reader').turns[0].state, 'cancelled')
    assert.doesNotMatch(JSON.stringify([view(runtime, id), direct(runtime, 'reader')]), /DRAFT|Late/)
  } finally { gate.resolve() }
})
