const { test } = require('node:test')
const assert = require('node:assert/strict')
const { parseAgentTasks, parseBotResult } = require('../src/agent-task-frame')
const task = { taskId: '64a7f377-3169-447c-9b85-547a2454c28f', identity: { id: 'reporter', name: '<script>Reporter 中文</script>', avatar: 'book', revision: 'a'.repeat(64) }, state: 'running', updatedAt: '2026-10-16T00:00:00.000Z' }
test('child activity frames preserve only bounded identities and observed lifecycle metadata', () => {
  assert.deepEqual(parseAgentTasks({ state: 'live', tasks: [{ ...task, request: 'private input', memory: 'private note' }] }), { state: 'live', tasks: [task] })
  for (const invalid of [undefined, {}, { state: 'live', tasks: Array(5).fill(task) }, { state: 'live', tasks: [task, task] },
    ...[{ ...task, state: 'finished' }, { ...task, taskId: '../escape' }, { ...task, identity: { ...task.identity, avatar: 'https://example.invalid/avatar' } },
      { ...task, identity: { ...task.identity, name: 'x'.repeat(121) } }].map(value => ({ state: 'live', tasks: [value] }))]) {
    assert.deepEqual(parseAgentTasks(invalid), { state: 'unavailable', tasks: [] })
  }
})

test('bot capabilities and private results cannot cross identities or carry hidden model data', () => {
  assert.equal(parseAgentTasks({ state: 'live', tasks: [], botRevision: task.taskId }).botRevision, task.taskId)
  assert.equal(parseAgentTasks({ state: 'live', tasks: [], botRevision: false }).botRevision, undefined)
  const bot = { ...task.identity, role: 'Read reports.', cursor: 'b'.repeat(64) }
  const turn = { ...task, state: 'finished', turn: 1, request: 'Report', response: 'Ready', verification: 'not_run', source: 'direct' }
  const command = { action: 'read', id: bot.id }
  const result = { ok: true, bot, omittedCount: 0, turns: [turn] }
  assert.deepEqual(parseBotResult(command, { ...result, turns: [{ ...turn, memory: 'private' }] }), result)
  assert.equal(parseBotResult({ ...command, id: 'different' }, result).ok, false)
  assert.equal(parseBotResult(command, { ...result, turns: [{ ...turn, identity: { ...bot, id: 'different' } }] }).ok, false)
  assert.equal(parseBotResult(command, { ...result, turns: [turn, turn] }).ok, false)
  assert.equal(parseBotResult(command, { ...result, turns: [{ ...turn, verification: 'invented' }] }).ok, false)
  assert.equal(parseBotResult({ action: 'cancel', taskId: task.taskId, turn: 2 }, { ok: true, taskId: task.taskId, turn: 1 }).ok, false)
})

const room = { id: task.taskId, name: 'Planning', members: ['reporter', 'reviewer'], cursor: 'f'.repeat(64) }
const bots = room.members.map(id => ({ ...task.identity, id, name: id, cursor: 'b'.repeat(64) }))
const summary = { taskId: task.taskId, turn: 1, state: 'running', updatedAt: task.updatedAt, verification: 'not_run' }
const reply = { ...summary, source: 'room', identity: task.identity, request: 'Discuss the plan.', response: '' }

test('a bounded list separates saved bots and rooms without previews or private history', () => {
  const read = rooms => parseBotResult({ action: 'list' }, { ok: true, bots, rooms })
  assert.deepEqual(read(undefined), { ok: true, bots })
  assert.deepEqual(read([{ ...room, latest: { ...summary, preview: 'private' }, role: 'private' }]),
    { ok: true, bots, rooms: [{ ...room, latest: summary }] })
  assert.deepEqual(read([{ ...room, unavailable: true, preview: 'private' }]),
    { ok: true, bots, rooms: [{ ...room, unavailable: true }] })
  assert.deepEqual(parseAgentTasks({ state: 'live', tasks: [{ ...task, preview: 'private' }] }).tasks, [task])
  for (const rooms of [null, {}, [room, room], Array(17).fill(room), [{ ...room, id: 'reporter' }],
    [{ ...room, name: '稿'.repeat(41) }], [{ ...room, name: 'a\nb' }], [{ ...room, members: ['reporter'] }],
    [{ ...room, members: ['reporter', 'reporter'] }], [{ ...room, members: ['reporter', 'unknown'] }],
    [{ ...room, cursor: 'bad' }], [{ ...room, latest: { ...summary, taskId: 'a'.repeat(36) } }]]) {
    assert.equal(read(rooms).ok, false)
  }
})

test('a room read binds one question and each member reply to the room and round', () => {
  const other = { ...reply, identity: { ...task.identity, id: 'reviewer' } }
  const read = turns => parseBotResult({ action: 'room_read', id: room.id }, { ok: true, room, turns, omittedCount: 2 })
  const turns = [reply, other, { ...reply, turn: 2, request: '@reporter How?' }]
  assert.deepEqual(read(turns), { ok: true, room, turns, omittedCount: 2 })
  for (const invalid of [[reply, reply], [reply, { ...other, request: 'Different' }], [{ ...reply, source: 'direct' }],
    [{ ...reply, taskId: 'c' + task.taskId.slice(1) }], [{ ...reply, identity: { ...task.identity, id: 'absent' } }],
    [turns[2], reply], Array.from({ length: 33 }, (_, index) => ({ ...reply, turn: index + 1 }))]) {
    assert.equal(read(invalid).ok, false)
  }
})

test('only running direct and room replies can carry bounded draft text', () => {
  const bot = { ...bots[0], role: 'Read reports.' }
  const draft = '稿'.repeat(1365) + '!'
  for (const source of ['direct', 'room', 'delegated']) {
    const target = source === 'room' ? { room } : { bot }
    const read = changes => parseBotResult({ action: source === 'room' ? 'room_read' : 'read', id: (target.room ?? bot).id },
      { ok: true, ...target, turns: [{ ...reply, source, preview: draft, ...changes }], omittedCount: 0 })
    assert.equal(read({}).turns[0].preview, source === 'delegated' ? undefined : draft)
    assert.equal(read({ state: 'failed' }).turns[0].preview, undefined)
    assert.equal(read({ state: 'finished', response: 'Final.' }).turns[0].preview, undefined)
    if (source !== 'delegated') {
      assert.equal(read({ preview: draft + '!' }).ok, false)
      assert.equal(read({ preview: { text: 'invented' } }).ok, false)
    }
  }
})

test('room commands through the client retain only matching receipts', async t => {
  const { EventEmitter } = require('node:events')
  const { createPersonalAgentClient } = require('../src/personal-agent-client')
  const socket = new EventEmitter()
  const receipt = { ok: true, taskId: room.id, turn: 1 }
  const created = { ok: true, id: room.id }
  const conversation = { ok: true, room, turns: [reply], omittedCount: 0 }
  const responses = { room_create: created, room_read: conversation, room_send: receipt, room_cancel: receipt }
  const calls = []
  socket.setEncoding = () => {}
  socket.destroy = () => {}
  socket.write = value => {
    const { type, requestId, command } = JSON.parse(value)
    const send = result => socket.emit('data', JSON.stringify({ v: 1, ...result }) + '\n')
    if (type === 'status') return send({ type, state: 'idle', agents: { state: 'live', tasks: [], botRevision: task.taskId } })
    calls.push(command)
    send({ type: 'bot_result', requestId, result: responses[command.action] })
  }
  t.mock.method(require('node:net'), 'createConnection', () => socket)
  const client = createPersonalAgentClient({ socketPath: '/tmp/synthetic-bots', platform: 'linux' })
  t.after(() => client.stop())
  client.start()
  socket.emit('connect')
  await new Promise(resolve => setImmediate(resolve))
  const commands = [{ action: 'room_create', name: room.name, members: room.members }, { action: 'room_read', id: room.id },
    { action: 'room_send', id: room.id, cursor: room.cursor, text: '@all Discuss' },
    { action: 'room_cancel', id: room.id, taskId: room.id, turn: 1 }]
  for (const command of commands) assert.deepEqual(await client.botCommand(command), responses[command.action])
  assert.deepEqual(calls, commands)
  for (const command of commands.slice(1)) assert.equal(parseBotResult({ ...command, id: 'a' + room.id.slice(1) }, responses[command.action]).ok, false)
  assert.equal(parseBotResult({ ...commands[3], turn: 2 }, receipt).ok, false)
  assert.equal(parseBotResult(commands[0], { ok: true, id: 'reporter' }).ok, false)
})
