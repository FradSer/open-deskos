import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ConversationIdle } from '@earendil-works/pi-durable'
import { GenerationRegistry } from '../src/alma/generation-registry.mjs'
import { HostedSteering } from '../src/alma/hosted-steering.mjs'
import { HostedTurnGuard } from '../src/alma/hosted-sessions.mjs'
import { createHostedSession } from '../src/task-agent.mjs'
import { createTaskService } from '../src/task-service.mjs'
import { taskRequest } from '../src/task-client.mjs'
import { serveTasks } from '../src/task-protocol.mjs'
import { nodeExecutable } from './helpers/node-executable.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'
import { assistant, offlineRuntime, until } from './helpers/pi-fixture.mjs'

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hosted-alma-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const a = join(root, 'a'), b = join(root, 'b')
  await Promise.all([mkdir(a), mkdir(b)])
  const config = { roots: [a, b], stateDir: join(root, 'state'), socketPath: join(root, 'control.sock') }
  return { root, a, b, config }
}

const request = (command, taskId, data = {}) => ({ version: 1, requestId: randomUUID(), command, taskId, ...data })
const start = (taskId, project) => request('start', taskId, { project, prompt: 'start' })
const status = async (service, id) => (await service.handle(request('status', id))).task

for (const extra of [false, true]) test('a late steer claims a follow-up on the same Hosted turn' + (extra ? ' before the next input' : ''), async t => {
  const { root, a } = await fixture(t)
  await isolateAgentDirectory(t, root)
  const seen = []
  let steered
  const session = await createHostedSession({ task: { taskId: randomUUID(), project: a }, sessionDir: join(root, 'sessions', randomUUID()),
    onEvent({ events }) {
      if (!events.some(event => event.kind === 'assistant' && event.text === 'first answer')) return
      const deliveries = [session.deliver('late steer', 'steer')]
      if (extra) deliveries.push(session.deliver('another request', 'followUp'))
      steered = Promise.all(deliveries).then(() => 'accepted', () => 'lost')
    } }, {
    createRuntime: async () => offlineRuntime(context => {
      seen.push(context.messages.filter(message => message.role === 'user').map(message => message.content))
      return assistant(seen.length === 1 ? 'first answer' : seen.length === 2 ? 'answer to steer' : 'follow-up answer')
    }),
  })
  try {
    const outcome = await session.prompt('first request')
    assert.equal(await steered, 'accepted')
    assert.deepEqual(outcome, { text: extra ? 'follow-up answer' : 'answer to steer', stopReason: 'stop' })
    const expected = [['first request'], ['first request', 'late steer']]
    if (extra) expected.push(['first request', 'late steer', 'another request'])
    assert.deepEqual(seen, expected)
    assert.equal(session.isStreaming, false)
    await assert.rejects(session.deliver('orphan', 'steer'))
  } finally { await session.dispose() }
})

test('a refused launch cannot leave a mutation that breaks host recovery', async t => {
  const { a, config } = await fixture(t)
  const adapter = { async createSession() { return { async prompt() { return { text: 'ok', stopReason: 'stop' } }, dispose() {} } } }
  const service = await createTaskService(config, adapter)
  const mutationId = randomUUID()
  try {
    const rejected = await service.handle({ ...start('bad-id', a), mutationId })
    assert.equal(rejected.ok, false)
  } finally { await service.close() }
  const restarted = await createTaskService(config, adapter)
  try {
    assert.equal((await restarted.handle({ ...start([randomUUID()], a), mutationId })).ok, false)
    const corrected = { ...start(randomUUID(), a), mutationId }
    assert.equal((await restarted.handle(corrected)).ok, true)
    assert.equal((await restarted.handle(corrected)).duplicate, true)
  } finally { await restarted.close() }
})

test('a live idle session must reacquire the project before a prompt or Console attach', async t => {
  const { a, config } = await fixture(t)
  const child = join(a, 'child')
  await mkdir(child)
  const idle = randomUUID(), working = randomUUID()
  const held = Promise.withResolvers(), release = Promise.withResolvers(), calls = []
  const service = await createTaskService(config, {
    async createSession({ task }) {
      return {
        async prompt(text) {
          calls.push(text)
          if (task.taskId === working) { held.resolve(); await release.promise }
          return { text: 'answer', stopReason: 'stop' }
        },
        boundary: () => 0, dispose() {},
      }
    },
  })
  try {
    await service.handle(start(idle, a))
    await until(async () => (await status(service, idle)).activity === 'idle')
    await service.handle(start(working, child))
    await held.promise
    const retry = request('prompt', idle, { mutationId: randomUUID(), prompt: 'follow-up' })
    const attach = request('attach', idle, { console: { machineName: 'test', sessionId: 'console' } })
    const results = await Promise.all([service.handle(retry), service.handle(attach, { connectionId: 'console' })])
    assert.deepEqual(results.map(r => r.ok), [false, false])
    assert.deepEqual(calls, ['start', 'start'])
    release.resolve()
    await until(async () => (await status(service, working)).activity === 'idle')
    assert.equal((await service.handle(retry)).ok, true)
    assert.equal((await service.handle(retry)).duplicate, true)
    assert.deepEqual(calls, ['start', 'start', 'follow-up'])
  } finally { release.resolve(); await service.close() }
})

for (const mode of ['immediate', 'expiry', 'capacity']) test('slow idle disposal keeps controls responsive during ' + mode, async t => {
  const { a, b, config } = await fixture(t)
  const disposing = Promise.withResolvers(), release = Promise.withResolvers()
  const opened = [], retired = []
  const service = await createTaskService({ ...config, idleMs: mode === 'capacity' ? 60000 : mode === 'expiry' ? 30 : 0 }, {
    async createSession({ task }) {
      opened.push(task.taskId)
      return {
        async prompt() { return { text: 'answer', stopReason: 'stop' } },
        async dispose() { retired.push(task.taskId); disposing.resolve(task); await release.promise },
      }
    },
  })
  try {
    for (let i = 0; i < (mode === 'capacity' ? 4 : 1); i++) {
      const id = randomUUID(), project = join(a, String(i))
      await mkdir(project)
      assert.equal((await service.handle(start(id, project))).ok, true)
      if (mode === 'capacity') await until(async () => (await status(service, id)).activity === 'idle')
    }
    const next = { ...start(randomUUID(), b), mutationId: randomUUID() }
    const launch = mode === 'capacity' ? service.handle(next) : undefined
    const worker = await disposing.promise
    const duplicate = launch && service.handle({ ...next, requestId: randomUUID() })
    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), 1000) })
    const observed = await Promise.race([status(service, worker.taskId), timeout]).finally(() => clearTimeout(timer))
    assert.ok(observed, 'global control queue blocked on idle disposal')
    assert.equal(observed.lifecycle, 'ended')
    if (!launch) assert.equal((await service.handle(start(randomUUID(), worker.project))).ok, false)
    assert.equal(opened.includes(next.taskId), false)
    assert.deepEqual(retired, [worker.taskId])
    release.resolve()
    if (launch) {
      const replies = await Promise.all([launch, duplicate])
      assert.deepEqual(replies.map(r => r.ok), [true, true])
      assert.equal(replies.filter(r => r.duplicate).length, 1)
      await until(async () => (await status(service, next.taskId)).activity === 'idle')
      assert.equal(opened.filter(id => id === next.taskId).length, 1)
      assert.deepEqual(retired, [worker.taskId])
    }
  } finally { release.resolve(); await service.close() }
})

test('a slow stop cannot monopolize host control or duplicate an in-flight cancel', async t => {
  const { a, b, config } = await fixture(t)
  const first = randomUUID(), other = randomUUID()
  const entered = Promise.withResolvers(), stopping = Promise.withResolvers(), release = Promise.withResolvers()
  let cancellations = 0
  const service = await createTaskService(config, {
    async createSession({ task }) {
      return {
        async prompt() {
          if (task.taskId === first) { entered.resolve(); await release.promise }
          return { text: 'answer', stopReason: 'stop' }
        },
        async abort() { cancellations++; stopping.resolve(); await release.promise },
        dispose() {},
      }
    },
  })
  try {
    await service.handle(start(first, a))
    await entered.promise
    const turnId = (await status(service, first)).currentTurnId
    const stop = () => service.handle(request('cancel', first, { expectedTurnId: turnId, mutationId: randomUUID() }))
    const pending = stop()
    await stopping.promise
    const competing = Promise.all([pending, stop(), service.handle(start(other, b)), service.handle(start(randomUUID(), a))])
    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000) })
    const replies = await Promise.race([competing, timeout]).finally(() => clearTimeout(timer))
    assert.ok(replies, 'The host serialized all control requests behind an unresponsive provider')
    assert.deepEqual(replies.map(reply => reply.ok), [true, true, true, false])
    assert.equal(cancellations, 1)
    assert.equal((await status(service, first)).activity, 'working')
    assert.equal((await service.handle(request('prompt', first, { prompt: 'too late', streamingBehavior: 'steer' }))).ok, false)
    release.resolve()
    await until(async () => (await status(service, first)).turnOutcome === 'cancelled', 'The cancelled turn did not settle')
    assert.equal((await status(service, first)).lastTurnId, turnId)
  } finally { release.resolve(); await service.close() }
})

test('a stop during the initial claim cannot start a prompt when the initializer returns', async t => {
  const { a, config } = await fixture(t)
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), disposed = Promise.withResolvers()
  const id = randomUUID()
  let prompts = 0
  const service = await createTaskService(config, {
    async createSession({ signal }) {
      entered.resolve(signal)
      await release.promise
      return { async prompt() { prompts++; return { text: 'late', stopReason: 'stop' } }, dispose() { disposed.resolve() } }
    },
  })
  try {
    await service.handle(start(id, a))
    const signal = await entered.promise
    const response = await service.handle(request('cancel', id, { mutationId: randomUUID() }))
    assert.equal(response.ok, true)
    assert.equal(signal.aborted, true)
    assert.equal((await service.handle(start(randomUUID(), a))).ok, false)
    release.resolve()
    await disposed.promise
    assert.equal((await status(service, id)).turnOutcome, 'cancelled')
    assert.equal(prompts, 0)
  } finally { release.resolve(); await service.close() }
})

test('a stale idle callback cannot close a worker after a more recent turn', async t => {
  const { a, config } = await fixture(t)
  const callbacks = []
  const timeout = globalThis.setTimeout
  const idleMs = 654321
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms === idleMs) callbacks.push(callback)
    return timeout(callback, ms, ...args)
  })
  let closes = 0
  const service = await createTaskService({ ...config, idleMs }, {
    async createSession() {
      return { async prompt(text) { return { text, stopReason: 'stop' } }, dispose() { closes++ } }
    },
  })
  const id = randomUUID()
  try {
    await service.handle(start(id, a))
    await until(() => callbacks.length === 1, 'The first prompt did not settle')
    await service.handle(request('prompt', id, { prompt: 'second' }))
    await until(() => callbacks.length === 2, 'The second prompt did not settle')
    callbacks[0]()
    assert.equal((await status(service, id)).lifecycle, 'live')
    assert.equal(closes, 0)
  } finally { await service.close() }
})

test('a steer whose receipt races an ending turn keeps one follow-up and fences the earlier completion', async t => {
  const { a, config } = await fixture(t)
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const id = randomUUID(), prompts = []
  const service = await createTaskService(config, {
    async createSession() {
      return {
        async prompt(text, { requestId }) {
          prompts.push([text, requestId])
          if (text === 'start') { entered.resolve(); await release.promise }
          return { text: text + ' answer', stopReason: 'stop' }
        },
        async deliver() { throw Error('Already idle') },
        dispose() {},
      }
    },
  })
  try {
    await service.handle(start(id, a))
    await entered.promise
    const first = await status(service, id)
    const instruction = request('prompt', id, { prompt: 'next', streamingBehavior: 'steer', mutationId: randomUUID(), expectedRevision: first.revision })
    const delivered = service.handle(instruction)
    queueMicrotask(() => release.resolve())
    assert.equal((await delivered).ok, true)
    await until(async () => (await status(service, id)).activity === 'idle', 'Follow-up did not settle')
    const last = await status(service, id)
    assert.equal(last.response, 'next answer')
    assert.notEqual(last.lastTurnId, first.currentTurnId)
    assert.equal((await service.handle({ ...instruction, requestId: randomUUID() })).duplicate, true)
    assert.deepEqual(prompts, [['start', first.currentTurnId], ['next', last.lastTurnId]])
  } finally { release.resolve(); await service.close() }
})

for (const reason of ['stopped', 'taken over', 'retaken', 'ambiguous']) {
  test('the settle decision suppresses an unsafe late follow-up when ' + reason, async () => {
    const registry = new GenerationRegistry()
    const gate = Promise.withResolvers(), queued = Promise.withResolvers()
    const sent = []
    let delivery, successor
    const runtime = {
      submit: async text => { sent.push(text); return { id: 1, text, stopReason: 'stop' } },
      abort: async () => gate.resolve(),
      conversation: { async submit() {
        queued.resolve()
        await gate.promise
        if (reason === 'ambiguous') throw Error('private transport detail')
        throw new ConversationIdle()
      } },
    }
    const steering = new HostedSteering({
      registry, threadId: 'thread', runtime, answer: async (_runtime, submission) => submission,
      sync: async () => { delivery ??= steering.deliver('late', 'steer', 'late-id').then(() => 'accepted', error => error.message) },
    })
    const pending = steering.prompt('original', 'same-id')
    await queued.promise
    if (reason === 'taken over') {
      registry.end('thread', 'same-id')
      assert.equal(registry.claimIdle('thread', 'other-claim'), true)
      successor = registry.own('thread', 'other-claim', 'same-id')
    }
    if (reason === 'retaken') successor = registry.retake('thread', 'same-id', 'new-id')
    if (reason === 'stopped') await steering.abort()
    else gate.resolve()
    assert.equal((await pending).stopReason, reason === 'ambiguous' ? 'stop' : 'aborted')
    assert.match(await delivery, /无法接收提示/)
    assert.deepEqual(sent, ['original'])
    assert.equal(registry.current('thread'), successor)
  })
}

test('a cancellation grace applies only to the same unsettled prompt', async t => {
  const guard = new HostedTurnGuard(23456)
  const timeout = globalThis.setTimeout, callbacks = []
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms === 23456) callbacks.push(callback)
    return timeout(callback, ms, ...args)
  })
  const ignored = []
  let stops = 0
  const session = { abort() { stops++ }, cancelIgnored(id) { ignored.push(id) } }
  const controller = new AbortController()
  const first = Promise.withResolvers()
  const one = guard.prompt(session, 'one', controller.signal, () => first.promise)
  controller.abort()
  assert.equal(guard.cancel(), false)
  await guard.stopping
  first.resolve()
  await one
  assert.equal(guard.hasInflight, false)
  const second = Promise.withResolvers()
  const two = guard.prompt(session, 'two', new AbortController().signal, () => second.promise)
  callbacks[0]()
  assert.equal(guard.cancel(), true)
  await guard.stopping
  callbacks[1]()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(ignored, ['two'])
  assert.equal(stops, 2)
  second.resolve()
  await two
  assert.equal(guard.cancel(), false)
  await assert.rejects(guard.prompt(session, 'error', new AbortController().signal, () => { throw Error('fixture') }))
  assert.equal(guard.hasInflight, false)
})

test('Hosted Cancel and End preserve the client control identities through the real CLI', { timeout: 15000 }, async t => {
  const { root, a, config } = await fixture(t)
  const id = randomUUID()
  let running, cancellations = 0, disposals = 0
  const service = await createTaskService(config, {
    async createSession() {
      return {
        async prompt(text) {
          if (text === 'start') return { text: 'first', stopReason: 'stop' }
          running = Promise.withResolvers()
          return running.promise
        },
        async abort() { cancellations++; running?.resolve({ text: '', stopReason: 'aborted' }) },
        dispose() { disposals++ },
      }
    },
  })
  const server = await serveTasks(config.socketPath, (r, c) => service.handle(r, c), id => service.disconnect(id))
  try {
    const file = join(root, 'config.json'), helper = join(root, 'helper')
    await writeFile(file, JSON.stringify(config), { mode: 0o600 })
    await writeFile(helper, '#!/usr/bin/env node\nprocess.env.ODK_TASK_CONFIG=' + JSON.stringify(file)
      + ';import(' + JSON.stringify(new URL('../src/task-cli.mjs', import.meta.url).href) + ')', { mode: 0o700 })
    const target = { id: 'mac', executable: await nodeExecutable(t, helper), roots: [a] }
    const send = (command, data = {}) => taskRequest(target, { command, project: a, taskId: id, ...data })
    await send('start', { prompt: 'start' })
    await until(async () => (await status(service, id)).activity === 'idle', 'First prompt did not settle')
    const first = (await send('status')).task
    const current = (await send('prompt', { prompt: 'second', expectedRevision: first.revision })).task
    const mutationId = randomUUID()
    await assert.rejects(send('cancel', { expectedTurnId: first.lastTurnId, mutationId }), /Turn identity/)
    for (const command of ['cancel', 'end']) await assert.rejects(send(command, { expectedRevision: first.revision }), /revision/)
    assert.equal(cancellations, 0)
    assert.equal(disposals, 0)
    assert.equal((await send('status')).task.currentTurnId, current.currentTurnId)
    const stop = { expectedTurnId: current.currentTurnId, expectedRevision: current.revision, mutationId }
    await send('cancel', stop)
    await until(async () => (await status(service, id)).turnOutcome === 'cancelled', 'Current prompt not cancelled')
    const third = (await send('prompt', { prompt: 'third' })).task
    assert.equal((await send('cancel', stop)).duplicate, true)
    assert.equal((await send('status')).task.currentTurnId, third.currentTurnId)
    assert.equal(cancellations, 1)
    const ended = await send('end', { expectedRevision: third.revision })
    assert.equal(ended.task.endedReason, 'explicit')
    assert.equal(disposals, 1)
  } finally { running?.resolve({ stopReason: 'aborted' }); await server.close(); await service.close() }
})

async function whileClosing(promise) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('End blocked the host control queue')), 1500)
    })])
  } finally { clearTimeout(timer) }
}

test('End after a slow Stop releases the host queue but retains the task slot through disposal', async t => {
  const { a, b, config } = await fixture(t)
  const id = randomUUID(), entered = Promise.withResolvers(), stopped = Promise.withResolvers(), release = Promise.withResolvers()
  const disposing = Promise.withResolvers(), finish = Promise.withResolvers()
  let cancellations = 0, disposals = 0
  const service = await createTaskService(config, {
    async createSession({ task }) {
      return {
        async prompt() {
          if (task.taskId === id) { entered.resolve(); await release.promise }
          return { text: 'answer', stopReason: 'stop' }
        },
        async abort() { cancellations++; stopped.resolve(); await release.promise },
        async dispose() { if (task.taskId === id) { disposals++; disposing.resolve(); await finish.promise } },
      }
    },
  })
  try {
    await service.handle(start(id, a))
    await entered.promise
    const { currentTurnId } = await status(service, id)
    await service.handle(request('cancel', id, { expectedTurnId: currentTurnId }))
    await stopped.promise
    const end = service.handle(request('end', id, { mutationId: randomUUID() }))
    const duplicate = service.handle(request('end', id))
    const other = randomUUID()
    assert.equal((await whileClosing(service.handle(start(other, b)))).ok, true)
    assert.equal((await whileClosing(service.handle(start(randomUUID(), a)))).ok, false)
    assert.equal((await whileClosing(service.handle(request('prompt', id, { prompt: 'late' })))).ok, false)
    release.resolve()
    await whileClosing(disposing.promise)
    await whileClosing(until(async () => (await status(service, other)).turnOutcome === 'finished', 'Sibling did not settle'))
    assert.equal((await whileClosing(service.handle(start(randomUUID(), a)))).ok, false)
    finish.resolve()
    for (const reply of await whileClosing(Promise.all([end, duplicate]))) {
      assert.equal(reply.task.lifecycle, 'ended')
      assert.equal(reply.task.turnOutcome, 'cancelled')
      assert.equal(reply.task.lastTurnId, currentTurnId)
      assert.equal(reply.task.currentTurnId, undefined)
    }
    assert.equal(cancellations, 1)
    assert.equal(disposals, 1)
    assert.equal((await service.handle(start(randomUUID(), a))).ok, true)
  } finally { release.resolve(); finish.resolve(); await service.close() }
})

test('a late initializer can close without blocking the control queue after End', async t => {
  const { a, b, config } = await fixture(t)
  const id = randomUUID(), opening = Promise.withResolvers(), ready = Promise.withResolvers()
  const disposing = Promise.withResolvers(), finish = Promise.withResolvers()
  let prompts = 0, disposals = 0
  const service = await createTaskService(config, {
    async createSession({ task }) {
      if (task.taskId === id) { opening.resolve(); await ready.promise }
      return {
        async prompt() {
          if (task.taskId === id) prompts++
          return { text: 'answer', stopReason: 'stop' }
        },
        async dispose() { if (task.taskId === id) { disposals++; disposing.resolve(); await finish.promise } },
      }
    },
  })
  try {
    await service.handle(start(id, a))
    await opening.promise
    assert.equal((await service.handle(request('end', id))).task.lifecycle, 'ended')
    ready.resolve()
    await whileClosing(disposing.promise)
    assert.equal((await whileClosing(service.handle(start(randomUUID(), b)))).ok, true)
    assert.equal((await whileClosing(service.handle(start(randomUUID(), a)))).ok, false)
    assert.equal(prompts, 0)
    assert.equal(disposals, 1)
  } finally { ready.resolve(); finish.resolve(); await service.close() }
})

test('End preserves the settled prompt while its completion is queued', async t => {
  const { a, config } = await fixture(t)
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const id = randomUUID()
  let cancellations = 0
  const adapter = { async createSession() { return {
    async prompt() { entered.resolve(); await release.promise; return { text: 'committed', stopReason: 'stop' } },
    async abort() { cancellations++ }, dispose() {},
  } } }
  let service = await createTaskService(config, adapter)
  try {
    await service.handle(start(id, a))
    await entered.promise
    const { currentTurnId, revision } = await status(service, id)
    const end = service.handle(request('end', id, { mutationId: randomUUID(), expectedRevision: revision }))
    release.resolve()
    const receipt = await end
    assert.equal(receipt.ok, true)
    assert.equal(receipt.task.state, 'finished')
    assert.equal(receipt.task.turnOutcome, 'finished')
    assert.equal(receipt.task.response, 'committed')
    assert.equal(receipt.task.currentTurnId, undefined)
    assert.equal(receipt.task.lastTurnId, currentTurnId)
    assert.equal(cancellations, 0)
    await service.close()
    service = await createTaskService(config, adapter)
    assert.deepEqual(await status(service, id), receipt.task)
  } finally { release.resolve(); await service.close() }
})

test('a stop arriving after prompt settlement preserves the committed outcome', async t => {
  const { a, config } = await fixture(t)
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const id = randomUUID()
  let cancellations = 0
  const service = await createTaskService(config, {
    async createSession() {
      return {
        async prompt() { entered.resolve(); await release.promise; return { text: 'committed', stopReason: 'stop' } },
        async abort() { cancellations++ },
        dispose() {},
      }
    },
  })
  try {
    await service.handle(start(id, a))
    await entered.promise
    const { currentTurnId } = await status(service, id)
    const cancellation = service.handle(request('cancel', id, { expectedTurnId: currentTurnId, mutationId: randomUUID() }))
    queueMicrotask(() => release.resolve())
    assert.equal((await cancellation).ok, true)
    await until(async () => (await status(service, id)).activity === 'idle', 'The original prompt did not settle')
    const saved = await status(service, id)
    assert.equal(saved.turnOutcome, 'finished')
    assert.equal(saved.response, 'committed')
    assert.equal(cancellations, 0)
  } finally { release.resolve(); await service.close() }
})

test('a fresh send after Stop waits for the same session without holding the shared queue', async t => {
  const { a, b, config } = await fixture(t)
  const first = randomUUID(), other = randomUUID()
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const prompts = []
  let opens = 0
  const service = await createTaskService(config, {
    async createSession({ task }) {
      if (task.taskId === first) opens++
      return {
        async prompt(text, { requestId }) {
          if (task.taskId === first) {
            prompts.push([text, requestId])
            if (text === 'start') { entered.resolve(); await release.promise }
          }
          return { text: text + ' answer', stopReason: 'stop' }
        },
        async abort() {},
        dispose() {},
      }
    },
  })
  try {
    await service.handle(start(first, a))
    await entered.promise
    const { currentTurnId, revision } = await status(service, first)
    const cancel = service.handle(request('cancel', first, { expectedTurnId: currentTurnId }))
    const next = request('prompt', first, { prompt: 'fresh', mutationId: randomUUID() })
    const admitted = service.handle(next)
    const duplicate = service.handle({ ...next, requestId: randomUUID() })
    const competing = service.handle(request('prompt', first, { prompt: 'competing' }))
    assert.equal((await cancel).ok, true)
    const stale = await service.handle(request('prompt', first, { prompt: 'old', expectedRevision: revision }))
    assert.equal(stale.ok, false)
    const steer = await service.handle(request('prompt', first, { prompt: 'steer', streamingBehavior: 'steer' }))
    assert.equal(steer.ok, false)
    assert.equal((await service.handle(start(other, b))).ok, true)
    await until(async () => (await status(service, other)).turnOutcome === 'finished', 'A stopped turn blocked another project')
    assert.equal(prompts.length, 1)
    release.resolve()
    assert.equal((await admitted).ok, true)
    assert.equal((await duplicate).duplicate, true)
    assert.equal((await competing).ok, false)
    await until(async () => (await status(service, first)).activity === 'idle', 'Second turn did not finish')
    const latest = await status(service, first)
    assert.equal(latest.turnOutcome, 'finished')
    assert.equal(latest.response, 'fresh answer')
    assert.notEqual(latest.lastTurnId, currentTurnId)
    assert.deepEqual(prompts, [['start', currentTurnId], ['fresh', latest.lastTurnId]])
    assert.equal(opens, 1)
  } finally { release.resolve(); await service.close() }
})

for (const reason of ['timeout', 'end']) test('a post-Stop send never replays after ' + reason, async t => {
  const { a, config } = await fixture(t)
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), waiting = Promise.withResolvers()
  const timeout = globalThis.setTimeout
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    if (ms === 3000) waiting.resolve(callback)
    return timeout(callback, ms, ...args)
  })
  const id = randomUUID()
  let prompts = 0
  const service = await createTaskService(config, {
    async createSession() {
      return {
        async prompt() { prompts++; entered.resolve(); await release.promise; return { text: 'late', stopReason: 'stop' } },
        async abort() {},
        dispose() {},
      }
    },
  })
  try {
    await service.handle(start(id, a))
    await entered.promise
    await service.handle(request('cancel', id))
    const next = service.handle(request('prompt', id, { prompt: 'after stop', mutationId: randomUUID() }))
    const expire = await waiting.promise
    if (reason === 'timeout') {
      expire()
      assert.equal((await next).ok, false)
      assert.equal((await service.handle(start(randomUUID(), a))).ok, false)
    } else {
      assert.equal((await service.handle(request('end', id))).ok, true)
    }
    release.resolve()
    assert.equal((await next).ok, false)
    await until(async () => (await status(service, id)).turnOutcome === 'cancelled', 'Cancellation was lost')
    assert.equal(prompts, 1)
  } finally { release.resolve(); await service.close() }
})
