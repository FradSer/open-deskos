import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAgentTasks } from '../src/agent-tasks/runtime.mjs'

const profile = { id: 'reader', name: '阅读', role: 'PRIVATE_ROLE', avatar: 'book' }
const save = (runtime, fields = {}) => runtime.botCommand({ action: 'save', ...profile, ...fields })
const read = (runtime, id = 'reader') => runtime.botCommand({ action: 'read', id })
const send = ({ id, revision, cursor }, text) => ({ action: 'send', id, revision, cursor, text })
const list = runtime => runtime.botCommand({ action: 'list' })
const stop = (id, { taskId, turn }) => ({ action: 'cancel', id, taskId, turn })

async function fixture(t, answer = async spec => 'Answer to ' + spec.request) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'odk-bot-chats-')))
  const workers = [], updates = []
  let runtime
  const open = async () => {
    runtime = await openAgentTasks({ directory, onUpdate: tasks => updates.push(tasks), createWorker: async spec => {
      workers.push(spec)
      return { prompt: () => answer(spec), abort: async () => {}, close: async () => {} }
    } })
    return runtime
  }
  t.after(async () => { await runtime.close(); await rm(directory, { recursive: true, force: true }) })
  return { directory, workers, updates, open, runtime: await open() }
}

async function settled(runtime, id = 'reader') {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const turn = read(runtime, id).turns.at(-1)
    if (!['starting', 'running', 'cancelling'].includes(turn.state)) return turn
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('Bot did not settle')
}

test('direct messages use the selected profile and persist outside parent tools and task storage', async t => {
  const { runtime, directory, workers, updates, open } = await fixture(t)
  assert.deepEqual(list(runtime), { ok: true, bots: [], rooms: [] })
  assert.deepEqual(save(runtime), { ok: true, id: profile.id })
  const { bot } = read(runtime)
  assert.equal(bot.role, profile.role)
  const command = send(bot, 'PRIVATE_TURN 一')
  const receipt = runtime.botCommand(command)
  assert.equal(receipt.turn, 1)
  assert.equal(receipt.ok, true)
  const first = await settled(runtime)
  assert.equal(first.source, 'direct')
  assert.equal(first.response, 'Answer to PRIVATE_TURN 一')
  assert.equal(first.verification, 'not_run')
  assert.equal(list(runtime).bots[0].latest.state, 'finished')
  assert.doesNotMatch(JSON.stringify([list(runtime), updates, runtime.workReferences(), runtime.list()]), /PRIVATE_/)
  const db = new DatabaseSync(join(directory, 'bots.sqlite'), { readOnly: true })
  try { assert.deepEqual(db.prepare('SELECT * FROM tasks').all(), []) }
  finally { db.close() }
  assert.doesNotMatch(await readFile(join(directory, 'execution', 'main.jsonl'), 'utf8'), /PRIVATE_TURN/)
  assert.throws(() => runtime.status(receipt.taskId))
  assert.throws(() => runtime.input(receipt.taskId, 'Parent injection'))
  assert.throws(() => runtime.cancel(receipt.taskId))
  assert.equal(runtime.botCommand(command).reason, 'stale')
  assert.equal(save(runtime, { name: 'Changed' }).reason, 'stale')
  const beforeEdit = read(runtime).bot
  assert.equal(save(runtime, { name: 'Changed', role: 'New role', avatar: 'spark', expectedRevision: bot.revision }).ok, true)
  assert.equal(runtime.botCommand(send(beforeEdit, 'Wrong revision')).reason, 'stale')
  await runtime.close()
  const next = await open()
  assert.deepEqual(read(next).turns, [first])
  assert.equal(next.botCommand(command).reason, 'stale')
  const second = next.botCommand(send(read(next).bot, 'Continue'))
  assert.equal(second.taskId, receipt.taskId)
  assert.equal(second.turn, 2)
  await settled(next)
  assert.deepEqual(read(next).turns.map(x => x.identity.name), ['阅读', 'Changed'])
  assert.deepEqual(workers.map(x => x.role), [profile.role, 'New role'])
  assert.equal(workers[0].home, workers[1].home)
  assert.equal(workers.length, 2)
})

test('independent bots finish out of order and share limits with assigned work', async t => {
  const gates = new Map(['reader', 'writer', 'temporary'].map(id => [id, Promise.withResolvers()]))
  const { runtime, workers } = await fixture(t, spec => gates.get(spec.identity?.id ?? 'temporary').promise)
  save(runtime)
  save(runtime, { id: 'writer', name: 'Writer' })
  save(runtime, { id: 'other' })
  const reader = runtime.botCommand(send(read(runtime).bot, 'Read this.'))
  const writer = runtime.botCommand(send(read(runtime, 'writer').bot, 'Write this.'))
  runtime.start({ request: 'First task' })
  runtime.start({ request: 'Second task' })
  try {
    assert.equal(runtime.botCommand(send(read(runtime, 'other').bot, 'One more')).reason, 'capacity')
    assert.throws(() => runtime.start({ request: 'Excess' }), /capacity/)
    assert.equal(runtime.botCommand(stop('reader', writer)).ok, false)
    assert.equal(runtime.botCommand(stop('reader', { ...reader, turn: 2 })).ok, false)
    gates.get('writer').resolve('Written')
    assert.equal((await settled(runtime, 'writer')).response, 'Written')
    assert.notEqual(workers[0].home, workers[1].home)
    assert.throws(() => runtime.start({ request: 'Overlapping', identityId: 'reader' }), /already.*active/)
    assert.equal(runtime.botCommand(send(read(runtime).bot, 'Overlapping')).reason, 'busy')
    assert.equal(runtime.botCommand(stop('reader', reader)).ok, true)
    gates.get('reader').resolve('Late answer')
    const cancelled = await settled(runtime)
    assert.equal(cancelled.state, 'cancelled')
    assert.equal(cancelled.response, '')
    assert.equal(runtime.botCommand(stop('reader', reader)).ok, false)
    assert.equal(read(runtime, 'writer').turns.length, 1)
    assert.equal(list(runtime).bots.find(x => x.id === 'writer').latest.taskId, writer.taskId)
  } finally { for (const gate of gates.values()) gate.resolve('Done') }
})

test('assigned work keeps its source and does not share the private conversation home', async t => {
  const { runtime, workers } = await fixture(t)
  runtime.saveIdentity(profile)
  const old = read(runtime).bot
  const assigned = runtime.start({ identityId: profile.id, request: 'Parent request' })
  assert.equal(runtime.botCommand(send(read(runtime).bot, 'Overlap')).reason, 'busy')
  await runtime.wait(assigned.taskId)
  const view = read(runtime)
  assert.equal(view.turns[0].source, 'delegated')
  assert.equal(view.turns[0].response, 'Answer to Parent request')
  assert.equal(runtime.botCommand(send(old, 'Stale')).reason, 'stale')
  assert.equal(runtime.botCommand(send(view.bot, 'Private question')).ok, true)
  await settled(runtime)
  assert.notEqual(workers[0].home, workers[1].home)
  assert.equal(runtime.list().total, 1)
  assert.deepEqual(read(runtime).turns.map(x => x.source), ['delegated', 'direct'])
})

test('a follow-up refers only to the latest displayed answer, even for same-time assignments', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 9, 20) })
  const { runtime, workers } = await fixture(t, spec => spec.direct ? 'Direct reply' : 'Two links')
  save(runtime)
  runtime.botCommand(send(read(runtime).bot, 'Hello'))
  await settled(runtime)
  const task = runtime.start({ identityId: profile.id, request: 'Parent data' })
  await runtime.wait(task.taskId)
  runtime.input(task.taskId, 'Private parent context')
  await runtime.wait(task.taskId)
  const view = read(runtime)
  assert.equal(view.turns.at(-1).source, 'delegated')
  assert.equal(view.omittedCount, 1)
  const question = send(view.bot, 'Which links?')
  assert.equal(runtime.botCommand({ ...question, previousAnswer: 'forged' }).reason, 'invalid')
  assert.equal(runtime.botCommand(question).ok, true)
  await settled(runtime)
  assert.deepEqual(workers.at(-1).previousAnswer, { text: 'Two links', verification: 'not_run' })
  assert.equal(read(runtime).turns.at(-1).source, 'direct')
  runtime.botCommand(send(read(runtime).bot, 'Another question'))
  await settled(runtime)
  assert.equal(workers.at(-1).previousAnswer, undefined)
})

test('bot commands reject forged privileges and contain only bounded display text', async t => {
  const { runtime, directory, workers, open } = await fixture(t, () => '测'.repeat(5300))
  save(runtime)
  for (const command of [{ action: 'read', id: '../other' }, { action: 'list', role: 'override' },
    { ...send(read(runtime).bot, 'Question'), role: 'override' }, send(read(runtime).bot, 'x'.repeat(3001)),
    { action: 'save', ...profile, id: 'unsafe', module: 'arbitrary' }, { action: 'input' }, null]) {
    assert.equal(runtime.botCommand(command).ok, false)
  }
  assert.equal(workers.length, 0)
  for (let i = 0; i < 12; i++) {
    assert.equal(runtime.botCommand(send(read(runtime).bot, 'Message ' + i)).ok, true)
    await settled(runtime)
  }
  const snapshot = read(runtime)
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) < 120 * 1024)
  assert.equal(snapshot.omittedCount + snapshot.turns.length, 12)
  assert.ok(snapshot.omittedCount > 0)
  assert.equal(snapshot.turns.at(-1).response, '测'.repeat(5300))
  await runtime.close()
  function editLast(change) {
    const db = new DatabaseSync(join(directory, 'bots.sqlite'))
    try {
      const row = db.prepare('SELECT turn,record FROM direct_turns ORDER BY turn DESC LIMIT 1').get()
      const item = JSON.parse(row.record)
      change(item)
      db.prepare('UPDATE direct_turns SET record=? WHERE turn=?').run(JSON.stringify(item), row.turn)
    } finally { db.close() }
  }
  editLast(item => { item.state = 'running'; item.response = '' })
  const next = await open()
  assert.equal(read(next).turns.at(-1).state, 'interrupted')
  assert.equal(workers.length, 12)
  assert.equal(save(next, {id:'other'}).ok, true)
  await next.close()
  editLast(item => { item.identity.id = 'other' })
  const reopened = await open()
  assert.equal(read(reopened).reason, 'unavailable')
  assert.deepEqual(read(reopened, 'other').turns, [])
  assert.equal(workers.length, 12)
})
