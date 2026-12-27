import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, realpath, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAgentTasks } from '../src/agent-tasks/runtime.mjs'
import { createAgentTaskTools } from '../src/agent-tasks/tools.mjs'
import { mutationKey } from '../src/turn-tools.mjs'
import { until } from './helpers/pi-fixture.mjs'

const prefix = 'A new message for you, sent while you were working on this task (from the agent that started you, or the user). Take it into account from here on; it does not end the task:\n\n'

async function fixture(t, { startup, teardown } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-subagent-')))
  const directory = join(root, 'tasks')
  const workers = [], updates = []
  const runtime = await openAgentTasks({ directory, onUpdate: value => updates.push(value), async createWorker(spec) {
    const reply = Promise.withResolvers()
    const run = { spec, aborts: 0, reply, prompts: [], closing: false }
    workers.push(run)
    await startup?.promise
    return {
      async prompt(text) { run.prompts.push(text); return reply.promise },
      async abort() { run.aborts++; reply.resolve('Answer after abort') },
      async close() { run.closing = true; await teardown?.promise },
    }
  } })
  t.after(async () => {
    startup?.resolve()
    teardown?.resolve()
    for (const worker of workers) worker.reply.resolve('Answer')
    try { await runtime.close() } finally { await rm(root, { recursive: true, force: true }) }
  })
  const tools = new Map(createAgentTaskTools(runtime).map(tool => [tool.name, tool]))
  const call = async (name, args, signal) => (await tools.get(name).execute('fixture', args, signal)).structuredContent.value
  const steer = ({ taskId, turn }, request, signal = undefined) => call('agent_input', { mode: 'steer', taskId, turn, request }, signal)
  const running = async index => {
    await until(() => workers[index]?.prompts.length, 'Delegated child did not start')
    return workers[index]
  }
  return { runtime, workers, updates, call, steer, running, directory }
}

function records(directory) {
  const db = new DatabaseSync(join(directory, 'bots.sqlite'), { readOnly: true })
  try { return db.prepare('SELECT record FROM tasks').all().map(row => row.record) }
  finally { db.close() }
}

test('delegated budgets count the final fifth once per generation and reserve the report step', async () => {
  const { budgetStep, DEFAULT_SUBAGENT_MAX_STEPS } = await import('../src/alma/subagent-budget.mjs')
  assert.equal(DEFAULT_SUBAGENT_MAX_STEPS, 100)
  for (const max of [10, 11, 100, 500]) {
    const first = max - Math.ceil(max / 5)
    const history = [{ role: 'user', content: 'Assignment' }]
    assert.equal(budgetStep(first - 1, max, history), null)
    for (const i of [first, max - 2]) {
      const step = budgetStep(i, max, history)
      assert.equal(step.messages.length, 2)
      assert.ok(step.messages[1].content.includes('step ' + (i + 1) + ' of ' + max))
      assert.equal(step.toolChoice, undefined)
    }
    assert.equal(budgetStep(max - 1, max, history).toolChoice, 'none')
    assert.equal(history.length, 1)
  }
})

test('a child keeps its step limit on resume and rejects budget changes while running', async t => {
  const { runtime, call, running, directory } = await fixture(t)
  for (const max_steps of [9, 10.5, 501, null]) {
    await assert.rejects(call('agent_start', { request: 'Measure.', max_steps, run_in_background: true }))
  }
  assert.equal(runtime.list().total, 0)
  const { taskId } = await call('agent_start', { request: 'Measure.', max_steps: 10, run_in_background: true })
  const first = await running(0)
  assert.equal(first.spec.maxSteps, 10)
  await assert.rejects(call('agent_input', { taskId, request: 'Check.', mode: 'steer', turn: 1, max_steps: 50 }))
  assert.deepEqual(first.spec.takeSteers(), [])
  first.reply.resolve('First')
  await runtime.wait(taskId)
  assert.equal(JSON.parse(records(directory)[0]).maxSteps, 10)
  for (const [index, limit] of [[1, undefined], [2, 500]]) {
    await call('agent_input', { taskId, request: 'Continue.', run_in_background: true, ...(limit ? { max_steps: limit } : {}) })
    const next = await running(index)
    assert.equal(next.spec.maxSteps, limit ?? 10)
    next.reply.resolve('Next')
    await runtime.wait(taskId)
  }
  assert.equal(JSON.parse(records(directory)[0]).maxSteps, 500)
})

test('only changing the step budget cannot duplicate a delegation', () => {
  for (const tool of ['agent_start', 'agent_input']) {
    const args = { request: 'Measure.', ...(tool === 'agent_input' ? { taskId: 'abc' } : {}) }
    assert.equal(mutationKey(tool, args), mutationKey(tool, { ...args, max_steps: 10 }))
  }
})

test('agent_input queues for the next step once and leaves plain input and the child prompt unchanged', async t => {
  const { runtime, workers, updates, call, steer, running, directory } = await fixture(t)
  const task = await call('agent_start', { request: 'Prepare the draft.', run_in_background: true })
  const run = await running(0)
  const { taskId } = task
  const status = await call('agent_status', { taskId, block: false })
  assert.equal(status.turn, 1)
  await assert.rejects(call('agent_input', { taskId, request: 'No implicit steer' }), /already active/)
  const receipt = await steer(status, 'PRIVATE_FIRST')
  assert.deepEqual(receipt, { taskId, turn: 1, state: 'queued' })
  await steer(status, 'PRIVATE_SECOND')
  assert.deepEqual(run.spec.takeSteers(), [prefix + 'PRIVATE_FIRST', prefix + 'PRIVATE_SECOND'])
  assert.deepEqual(run.spec.takeSteers(), [])
  await steer(status, 'PRIVATE_THIRD')
  assert.deepEqual(run.spec.takeSteers(), [prefix + 'PRIVATE_THIRD'])
  assert.deepEqual(run.prompts, ['Prepare the draft.'])
  assert.equal(run.spec.signal.aborted, false)
  assert.equal(workers.length, 1)
  await steer(status, 'PRIVATE_NOT_CONSUMED')
  assert.doesNotMatch(JSON.stringify([runtime.status(taskId), runtime.activity(), runtime.list(), runtime.workReferences(), updates, records(directory)]), /PRIVATE_/)
  run.reply.resolve('Done')
  const finished = await runtime.wait(taskId)
  assert.equal(finished.state, 'finished')
  assert.equal(finished.turn, 1)
  assert.deepEqual(run.spec.takeSteers(), [])
  await assert.rejects(steer(status, 'Too late'))
  assert.equal(workers.length, 1)
  await runtime.close()
  assert.doesNotMatch(await readFile(join(directory, 'execution', 'main.jsonl'), 'utf8'), /PRIVATE_/)
  assert.doesNotMatch(JSON.stringify(records(directory)), /PRIVATE_/)
})

test('stopping discards pending steers and an old callback or turn cannot reach the resumed child', async t => {
  const { runtime, workers, call, steer, running } = await fixture(t)
  const first = runtime.start({ request: 'First' })
  const one = await running(0)
  await steer(first, 'queued before stop')
  await call('agent_stop', { taskId: first.taskId })
  await assert.rejects(steer(first, 'after stop'))
  assert.equal(one.spec.signal.aborted, true)
  assert.deepEqual(one.spec.takeSteers(), [])
  assert.equal((await runtime.wait(first.taskId)).state, 'cancelled')
  assert.equal(one.aborts, 1)
  const second = await call('agent_input', { taskId: first.taskId, request: 'Second', run_in_background: true })
  assert.equal(second.turn, 2)
  const two = await running(1)
  await assert.rejects(steer(first, 'old generation'))
  await steer(second, 'fresh')
  one.spec.touchActivity()
  assert.deepEqual(one.spec.takeSteers(), [])
  assert.deepEqual(two.spec.takeSteers(), [prefix + 'fresh'])
  two.reply.resolve('Done')
  assert.equal((await runtime.wait(first.taskId)).state, 'finished')
  assert.equal(workers.length, 2)
})

test('a steer requires a running prompt, including before worker creation and during teardown', async t => {
  const startup = Promise.withResolvers(), teardown = Promise.withResolvers()
  const { runtime, workers, steer, running } = await fixture(t, { startup, teardown })
  const task = runtime.start({ request: 'First' })
  await until(() => workers.length > 0, 'Worker was never created')
  await assert.rejects(steer(task, 'before start'))
  startup.resolve()
  const run = await running(0)
  await steer(task, 'last update')
  run.reply.resolve('No further step')
  await until(() => run.closing, 'Worker did not close')
  await assert.rejects(steer(task, 'during close'))
  assert.deepEqual(run.spec.takeSteers(), [])
  teardown.resolve()
  assert.equal((await runtime.wait(task.taskId)).state, 'finished')
  assert.equal(workers.length, 1)
})

for (const scope of ['task', 'parent', 'resident']) {
  test(`a ${scope} stop cannot cancel a settled prompt during worker cleanup`, async t => {
    const teardown = Promise.withResolvers()
    const { runtime, running, updates } = await fixture(t, { teardown })
    runtime.saveIdentity({ id: 'one', name: 'One', role: 'Reader', avatar: 'book' })
    const { taskId } = runtime.start({ request: 'Finish', identityId: 'one' })
    const run = await running(0)
    run.reply.resolve('Completed before Stop')
    await until(() => run.closing, 'Cleanup did not start')
    assert.throws(() => runtime.start({ request: 'Overlap', identityId: 'one' }), /active/)
    let shutdown
    if (scope === 'task') assert.notEqual(runtime.cancel(taskId).state, 'cancelling')
    if (scope === 'parent') assert.deepEqual(runtime.stopThreadSubagents(), [])
    if (scope === 'resident') shutdown = runtime.close()
    assert.equal(runtime.busy, true)
    assert.equal(run.spec.signal.aborted, false)
    teardown.resolve()
    await shutdown
    const result = await runtime.wait(taskId)
    assert.equal(result.state, 'finished')
    assert.equal(result.response, 'Completed before Stop')
    assert.equal(run.aborts, 0)
    assert.ok(!updates.flat().some(item => item.state === 'cancelling'))
  })
}

test('a room Stop cancels only unfinished prompts and a completed direct reply rejects Stop during cleanup', async t => {
  const teardown = Promise.withResolvers()
  const { runtime, workers, running } = await fixture(t, { teardown })
  const command = (action, args) => runtime.botCommand({ action, ...args })
  for (const id of ['one', 'two', 'three']) runtime.saveIdentity({ id, name: id, role: id, avatar: 'book' })
  const { revision, cursor } = command('read', { id: 'one' }).bot
  const direct = command('send', { id: 'one', revision, cursor, text: 'First' })
  const { id } = command('room_create', { name: 'Room', members: ['two', 'three'] })
  const room = () => command('room_read', { id })
  const turn = command('room_send', { id, cursor: room().room.cursor, text: 'Everyone' })
  await running(2)
  const worker = id => workers.find(item => item.spec.identity.id === id)
  worker('one').reply.resolve('Direct answer')
  worker('two').reply.resolve('Public answer')
  await until(() => worker('one').closing && worker('two').closing, 'Cleanup did not start')
  assert.equal(command('cancel', { id: 'one', taskId: direct.taskId, turn: direct.turn }).reason, 'stale')
  assert.ok(command('room_cancel', { id, taskId: id, turn: turn.turn }).ok)
  assert.equal(worker('one').spec.signal.aborted, false)
  assert.equal(worker('two').spec.signal.aborted, false)
  assert.equal(worker('three').spec.signal.aborted, true)
  assert.equal(command('room_cancel', { id, taskId: id, turn: turn.turn }).reason, 'stale')
  teardown.resolve()
  await until(() => !runtime.busy, 'Workers did not close')
  assert.equal(command('read', { id: 'one' }).turns[0].response, 'Direct answer')
  assert.deepEqual(room().turns.map(item => [item.state, item.response]), [['finished', 'Public answer'], ['cancelled', '']])
})

test('the pending queue is bounded by count and UTF-8 bytes and failed sends cannot displace earlier inputs', async t => {
  const { runtime, call, steer, running } = await fixture(t)
  const task = runtime.start({ request: 'First' })
  const { taskId } = task
  const run = await running(0)
  const messages = Array.from({ length: 8 }, (_, index) => String(index))
  for (const message of messages) await steer(task, message)
  await assert.rejects(steer(task, 'overflow'), /capacity/)
  assert.deepEqual(run.spec.takeSteers(), messages.map(text => prefix + text))
  const large = '界'.repeat(2730)
  await steer(task, large)
  await assert.rejects(steer(task, '界'), /capacity/)
  await steer(task, 'ok')
  assert.deepEqual(run.spec.takeSteers(), [prefix + large, prefix + 'ok'])
  await assert.rejects(steer(task, '界'.repeat(2731)))
  await assert.rejects(steer(task, ' \n '))
  await assert.rejects(steer(task, 'aborted', AbortSignal.abort()))
  await assert.rejects(call('agent_input', { taskId, request: 'missing turn', mode: 'steer' }))
  await assert.rejects(call('agent_input', { ...task, request: 'extra fields', mode: 'steer' }))
  await assert.rejects(call('agent_input', { taskId, request: 'invalid mode', mode: 'resume' }))
  assert.deepEqual(run.spec.takeSteers(), [])
})

test('delegation tools cannot steer private messages or room workers', async t => {
  const { runtime, workers, steer, running } = await fixture(t)
  const command = (action, args) => runtime.botCommand({ action, ...args })
  for (const id of ['one', 'two', 'three']) runtime.saveIdentity({ id, name: id, role: id, avatar: 'book' })
  const { revision, cursor } = command('read', { id: 'one' }).bot
  const direct = command('send', { id: 'one', revision, cursor, text: 'Private message' })
  const { id } = command('room_create', { name: 'Room', members: ['two', 'three'] })
  const room = command('room_send', { id, cursor: command('room_read', { id }).room.cursor, text: 'Room message' })
  assert.ok(direct.ok && room.ok)
  const task = runtime.start({ request: 'Public assignment' })
  await running(3)
  await assert.rejects(steer(direct, 'Private injection'), /unavailable/)
  await assert.rejects(steer(room, 'Room injection'), /unavailable/)
  await steer(task, 'Valid assignment change')
  for (const { spec } of workers) {
    if (spec.direct || spec.room) assert.equal(spec.takeSteers, undefined)
    else assert.deepEqual(spec.takeSteers(), [prefix + 'Valid assignment change'])
  }
})

test('live timestamps advance monotonically in status and list without rewriting task records', async t => {
  const { runtime, directory, call, running } = await fixture(t)
  const { taskId } = runtime.start({ request: 'Work' })
  const run = await running(0)
  const before = records(directory)
  const current = await call('agent_status', { taskId, block: false })
  assert.ok(Number.isFinite(Date.parse(current.startedAt)))
  assert.ok(current.lastActivityAt >= current.startedAt)
  const now = Date.parse(current.lastActivityAt) + 10000
  t.mock.timers.enable({ apis: ['Date'], now })
  try {
    run.spec.touchActivity()
    t.mock.timers.setTime(now - 5000)
    run.spec.touchActivity()
    const status = await call('agent_status', { taskId, block: false })
    const list = (await call('agent_list', {})).tasks[0]
    assert.equal(status.startedAt, current.startedAt)
    assert.equal(status.lastActivityAt, new Date(now).toISOString())
    assert.equal(list.lastActivityAt, status.lastActivityAt)
    assert.equal(list.startedAt, status.startedAt)
  } finally { t.mock.timers.reset() }
  assert.deepEqual(records(directory), before)
  run.reply.resolve('Done')
  await runtime.wait(taskId)
  assert.equal(Object.hasOwn(runtime.status(taskId), 'lastActivityAt'), false)
})

test('a stop is scoped to one task and resident shutdown drains the rest without replay', async t => {
  const { runtime, directory, steer, running } = await fixture(t)
  const first = runtime.start({ request: 'First' })
  const one = await running(0)
  const second = runtime.start({ request: 'Second' })
  const two = await running(1)
  await steer(first, 'PRIVATE_ONE')
  await steer(second, 'PRIVATE_TWO')
  runtime.cancel(first.taskId)
  runtime.cancel(first.taskId)
  assert.equal((await runtime.wait(first.taskId)).state, 'cancelled')
  assert.equal(two.spec.signal.aborted, false)
  assert.deepEqual(two.spec.takeSteers(), [prefix + 'PRIVATE_TWO'])
  await steer(second, 'PRIVATE_ABANDONED')
  await runtime.close()
  for (const run of [one, two]) {
    assert.equal(run.aborts, 1)
    assert.equal(run.spec.signal.aborted, true)
    assert.deepEqual(run.spec.takeSteers(), [])
  }
  let starts = 0
  const next = await openAgentTasks({ directory, async createWorker() { starts++; throw Error('Unexpected replay') } })
  try {
    assert.equal(starts, 0)
    assert.equal(next.busy, false)
    assert.equal(next.status(second.taskId).state, 'cancelled')
    assert.doesNotMatch(JSON.stringify(records(directory)), /PRIVATE_/)
    assert.doesNotMatch(await readFile(join(directory, 'execution', 'main.jsonl'), 'utf8'), /PRIVATE_/)
  } finally { await next.close() }
})

test('user Stop cancels only current delegations, including a background run and an undispatched turn', async t => {
  const { runtime, workers, call, steer, running } = await fixture(t)
  const background = await call('agent_start', { request: 'First', run_in_background: true })
  const first = await running(0)
  await steer(background, 'Queued change')
  let next
  const admit = () => { next = runtime.start({ request: 'After Stop' }) }
  first.spec.signal.addEventListener('abort', admit, { once: true })
  const pending = runtime.start({ request: 'Pending' })
  const stopped = [background.taskId, pending.taskId].sort()
  try { assert.deepEqual(runtime.stopThreadSubagents(), stopped) }
  finally { first.spec.signal.removeEventListener('abort', admit) }
  assert.deepEqual(first.spec.takeSteers(), [])
  assert.equal(runtime.status(pending.taskId).state, 'cancelling')
  for (const taskId of stopped) assert.equal((await runtime.wait(taskId)).state, 'cancelled')
  assert.equal(first.aborts, 1)
  const latest = await running(1)
  assert.equal(latest.spec.taskId, next.taskId)
  assert.equal(latest.spec.signal.aborted, false)
  assert.equal(workers.length, 2)
  latest.reply.resolve('New reply')
  assert.equal((await runtime.wait(next.taskId)).response, 'New reply')
  assert.deepEqual(runtime.stopThreadSubagents(), [])
})

test('a failed cancelling write cannot hide stopped IDs or skip the other child records', async t => {
  const teardown = Promise.withResolvers()
  const { runtime, running, workers, directory, updates } = await fixture(t, { teardown })
  const ids = ['First', 'Second', 'Third'].map(request => runtime.start({ request }).taskId).sort()
  await running(2)
  const db = new DatabaseSync(join(directory, 'bots.sqlite'))
  try {
    db.exec(`CREATE TRIGGER fail_first_stop BEFORE UPDATE ON tasks
      WHEN NEW.id = (SELECT MIN(id) FROM tasks) AND instr(NEW.record, '"state":"cancelling"')
      BEGIN SELECT RAISE(FAIL, 'Private write failure'); END`)
  } finally { db.close() }
  assert.deepEqual(runtime.stopThreadSubagents(), ids)
  assert.deepEqual(runtime.stopThreadSubagents(), [])
  assert.ok(workers.every(run => run.spec.signal.aborted))
  assert.deepEqual(updates.at(-1).filter(item => item.state === 'cancelling').map(item => item.taskId).sort(), ids)
  const stored = () => records(directory).map(row => JSON.parse(row)).sort((a, b) => a.taskId.localeCompare(b.taskId))
  assert.deepEqual(stored().map(item => item.state), ['running', 'cancelling', 'cancelling'])
  teardown.resolve()
  for (const taskId of ids) assert.equal((await runtime.wait(taskId)).state, 'cancelled')
  assert.ok(workers.every(run => run.aborts === 1))
  assert.deepEqual(stored().map(item => item.state), ['cancelled', 'cancelled', 'cancelled'])
})

test('a parent Stop leaves direct and room workers running', async t => {
  const { runtime, workers, running } = await fixture(t)
  const command = (action, args) => runtime.botCommand({ action, ...args })
  for (const id of ['one', 'two', 'three']) runtime.saveIdentity({ id, name: id, role: id, avatar: 'book' })
  const { revision, cursor } = command('read', { id: 'one' }).bot
  assert.ok(command('send', { id: 'one', revision, cursor, text: 'Private' }).ok)
  const { id } = command('room_create', { name: 'Room', members: ['two', 'three'] })
  assert.ok(command('room_send', { id, cursor: command('room_read', { id }).room.cursor, text: 'Room' }).ok)
  const task = runtime.start({ request: 'Assignment' })
  await running(3)
  assert.deepEqual(runtime.stopThreadSubagents(), [task.taskId])
  assert.deepEqual(runtime.stopThreadSubagents(), [])
  assert.equal((await runtime.wait(task.taskId)).state, 'cancelled')
  for (const { spec } of workers) assert.equal(spec.signal.aborted, spec.taskId === task.taskId)
})

test('a compacted step leaves its steer before the first retained step and never restores discarded messages', async () => {
  const { subagentProjection } = await import('../src/alma/steer-fold.mjs')
  const pending = []
  const project = subagentProjection({ takeSteers: () => pending.splice(0) })
  const step = (timestamp, id, count = 1) => {
    const calls = Array.from({ length: count }, (_, i) => ({ type: 'toolCall', id: id + i }))
    return [{ role: 'assistant', content: calls, timestamp },
      ...calls.map(call => ({ role: 'toolResult', toolCallId: call.id, content: id, timestamp }))]
  }
  const old = { role: 'user', content: 'LONG_HISTORY' }
  const summary = { role: 'user', content: 'SUMMARY' }
  const first = step(1, 'shared', 2), second = step(2, 'shared', 2), third = step(3, 'last')
  pending.push('one')
  project([old, ...first])
  pending.push('two')
  project([old, ...first, ...second])
  pending.push('three')
  const tail = [summary, ...second, ...third]
  const projected = project(tail)
  const user = content => ({ role: 'user', content })
  const visible = messages => messages.map(({ role, content, toolCallId }) => toolCallId ?? (role === 'assistant' ? role : content))
  assert.deepEqual(visible(projected), visible([summary, user('one'), ...second, user('two'), ...third, user('three')]))
  assert.deepEqual(project(tail), projected)
  assert.deepEqual(tail, [summary, ...second, ...third])
  assert.deepEqual(visible(project([summary])), ['SUMMARY', 'one', 'two', 'three'])
})

test('foreground start and resume return one completed child result for each turn', async t => {
  const { call, running, runtime } = await fixture(t)
  const first = call('agent_start', { request: 'Measure.' })
  const worker = await running(0)
  worker.reply.resolve('Measured 23.')
  const receipt = await first
  assert.equal(receipt.state, 'finished')
  assert.equal(receipt.verification.status, 'not_run')
  assert.equal(receipt.response, 'Measured 23.')
  const second = call('agent_input', { request: 'Measure again.', taskId: receipt.taskId })
  const next = await running(1)
  next.reply.resolve('Measured 34.')
  const continued = await second
  assert.equal(continued.turn, 2)
  assert.equal(continued.taskId, receipt.taskId)
  assert.equal(continued.response, 'Measured 34.')
  assert.equal(runtime.list().total, 1)
})

test('TaskOutput keeps the assignment and verification prose private across all child tools', async t => {
  const { call, running, runtime } = await fixture(t)
  const first = call('agent_start', { role: 'Only the child needs this role', request: 'First private input' })
  const worker = await running(0)
  worker.reply.resolve('Child response 1')
  const started = await first
  const { taskId } = started
  const saved = runtime.status(taskId)
  assert.equal(saved.request, 'First private input')
  assert.equal(saved.role, 'Only the child needs this role')
  assert.ok(saved.verification.summary)
  const next = call('agent_input', { taskId, request: 'Second private input' })
  const child = await running(1)
  child.reply.resolve('Child response 2')
  const resumed = await next
  const inspected = await call('agent_status', { taskId })
  const [listed] = (await call('agent_list', {})).tasks
  const stopped = await call('agent_stop', { taskId })
  for (const task of [started, resumed, inspected, listed, stopped]) {
    assert.equal(task.taskId, taskId)
    assert.equal(task.turn, task === started ? 1 : 2)
    assert.equal(task.state, 'finished')
    assert.deepEqual(task.verification, { status: 'not_run' })
    assert.equal(Object.hasOwn(task, 'request'), false)
    assert.equal(Object.hasOwn(task, 'role'), false)
    if (task === listed || task === stopped) assert.equal(Object.hasOwn(task, 'response'), false)
    else assert.equal(task.response, `Child response ${task.turn}`)
  }
  assert.equal(runtime.status(taskId).request, 'Second private input')
})

test('foreground start and resume keep waiting after the status read expires', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const name of ['agent_start', 'agent_input']) {
    const taskId = 'e9193093-a351-4407-a142-82632f9d8c97'
    const running = { taskId, state: 'running', turn: 2, verification: { status: 'not_run' } }
    const finished = { ...running, state: 'finished', verification: { status: 'passed' }, response: 'Final answer' }
    const done = Promise.withResolvers()
    let current = running, starts = 0
    const start = () => { starts++; return current }
    const tools = createAgentTaskTools({ start, input: start, wait: () => done.promise, status: () => current })
    const call = (name, params) => tools.find(tool => tool.name === name).execute('fixture', params)
    const result = call(name, { request: 'Read the result', ...(name === 'agent_input' ? { taskId } : {}) })
    const status = call('agent_status', { taskId })
    t.mock.timers.tick(30001)
    assert.equal((await status).structuredContent.value.state, 'running')
    current = finished
    done.resolve(finished)
    const receipt = (await result).structuredContent.value
    assert.equal(receipt.response, 'Final answer', name)
    assert.equal(receipt.verification.status, 'passed')
    assert.equal(starts, 1)
  }
})

test('ending only the foreground wait leaves the task available by its original ID', async t => {
  const { call, running, workers } = await fixture(t)
  const controller = new AbortController()
  const pending = call('agent_start', { request: 'Keep working.' }, controller.signal)
  const worker = await running(0)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(worker.spec.signal.aborted, false)
  worker.reply.resolve('Returned once.')
  const delivered = await call('agent_status', { taskId: worker.spec.taskId })
  assert.equal(delivered.response, 'Returned once.')
  assert.equal(workers.length, 1)
})

test('a bounded TaskOutput wait never cancels the child or loses its result', async t => {
  const { call, running, workers } = await fixture(t)
  const { taskId } = await call('agent_start', { request: 'Measure.', run_in_background: true })
  const worker = await running(0)
  assert.equal((await call('agent_status', { taskId, block: false })).state, 'running')
  assert.equal((await call('agent_status', { taskId, timeout: 0 })).response, '')
  assert.equal((await call('agent_status', { taskId, timeout: 5 })).state, 'running')
  await assert.rejects(call('agent_status', { taskId, timeout: 600001 }), /Invalid/)
  const abort = new AbortController()
  const cancelled = call('agent_status', { taskId }, abort.signal)
  abort.abort()
  await assert.rejects(cancelled, { name: 'AbortError' })
  assert.equal(worker.spec.signal.aborted, false)
  const status = call('agent_status', { taskId })
  worker.reply.resolve('Measured 9.')
  assert.equal((await status).response, 'Measured 9.')
  assert.equal(workers.length, 1)
})

test('changing the waiting mode cannot duplicate a child launch or continuation', async () => {
  const { createMutationReservation } = await import('../src/turn-tools.mjs')
  const reserve = createMutationReservation(() => 1)
  for (const name of ['agent_start', 'agent_input']) {
    reserve({ name }, { request: 'Run once' })
    assert.throws(() => reserve({ name }, { request: 'Run once', run_in_background: true }), /already attempted/)
  }
})
