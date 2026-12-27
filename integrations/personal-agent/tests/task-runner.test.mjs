import { hostedSession } from './helpers/hosted-session.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile, chmod, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { ProactiveWatch } from '../src/recommendations/index.mjs'
import { suggestForOwner } from './helpers/owner-generation.mjs'
import { createRemotePiReader } from '../src/remote-pi-reader.mjs'
import { createTaskService, goalPreviews, reserveTaskRecord } from '../src/task-service.mjs'

async function fixture(t, reply = async () => ({ text: '完成', stopReason: 'stop' })) {
  const dir = await mkdtemp(join(tmpdir(), 'managed-task-'))
  const root = join(await realpath(dir), 'dev')
  await mkdir(root)
  const config = { roots: [root], stateDir: join(dir, 'state'), socketPath: join(dir, 'socket', 'task.sock') }
  const service = await createTaskService({ ...config, idleMs: 0 }, hostedSession(reply))
  t.after(async () => {
    await service.close()
    for (let attempt = 0; attempt < 5; attempt++) {
      try { await rm(dir, { recursive: true, force: true }); break }
      catch (error) {
        if (error.code !== 'ENOTEMPTY' || attempt === 4) throw error
        await new Promise(resolve => setTimeout(resolve, 20))
      }
    }
  })
  return { dir, root, config, service }
}
const request = (command, data = {}) => ({ version: 1, requestId: randomUUID(), command, ...data })
const start = (project, data = {}) => request('start', { taskId: randomUUID(), project, prompt: '修复测试，不提交', ...data })
async function settled(service, taskId) {
  for (let i = 0; i < 100; i++) {
    const result = await service.handle(request('status', { taskId }))
    if (result.task.state !== 'running') return result.task
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('Task did not settle')
}

test('durable receipt precedes job, same ID is idempotent and conflicting payload fails', async t => {
  let calls = 0
  let config
  const f = await fixture(t, async ({ task }) => {
    calls++
    const record = JSON.parse(await readFile(join(config.stateDir, `${task.taskId}.json`), 'utf8'))
    assert.equal(record.state, 'running')
    return { text: '完成', stopReason: 'stop' }
  })
  config = f.config
  const req = start(f.root)
  assert.equal((await f.service.handle(req)).ok, true)
  const result = await settled(f.service, req.taskId)
  assert.equal(result.state, 'finished')
  assert.equal(result.verification, 'not_run')
  assert.equal((await f.service.handle(req)).task.taskId, req.taskId)
  assert.equal((await f.service.handle({ ...req, prompt: 'different' })).ok, false)
  assert.equal(calls, 1)
})

test('realpath admission and host/project active limits', async t => {
  const f = await fixture(t, ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => resolve({ text: '', stopReason: 'aborted' }))))
  await symlink(f.dir, join(f.root, 'escape'))
  assert.equal((await f.service.handle(start(join(f.root, 'escape')))).ok, false)
  assert.equal((await f.service.handle(start('/opt/odk'))).ok, false)
  const busy = join(f.root, 'busy')
  await mkdir(busy)
  assert.equal((await f.service.handle(start(busy))).ok, true)
  assert.equal((await f.service.handle(start(busy))).ok, false)
  for (let i = 0; i < 4; i++) {
    const project = join(f.root, `project${i}`)
    await mkdir(project)
    assert.equal((await f.service.handle(start(project))).ok, i < 3)
  }
})

test('canonical ancestor and descendant projects stay locked while unrelated siblings run', async t => {
  for (const childFirst of [false, true]) {
    const f = await fixture(t, ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => resolve({ text: '', stopReason: 'aborted' }))))
    const parent = join(f.root, 'project')
    const child = join(parent, 'child')
    const sibling = join(f.root, 'project-other')
    const alias = join(f.root, 'alias')
    await mkdir(child, { recursive: true })
    await mkdir(sibling)
    await symlink(child, alias)
    assert.equal((await f.service.handle(start(childFirst ? alias : parent))).ok, true)
    assert.equal((await f.service.handle(start(childFirst ? parent : alias))).ok, false)
    assert.equal((await f.service.handle(start(childFirst ? parent : child))).ok, false)
    assert.equal((await f.service.handle(start(sibling))).ok, true)
  }
})

function receipt(project, changes = {}) {
  return { taskId: randomUUID(), project, requestedProject: project, prompt: '修复测试', response: '', state: 'running', verification: 'not_run', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...changes }
}

test('malformed persisted receipts fail closed without rewriting or replay', async t => {
  const invalid = [
    { state: 'success' }, { state: null }, { verification: 'passed' },
    { project: 'relative' }, { project: '/tmp/../dev' }, { project: '/dev\u0000bad' },
    { requestedProject: 'relative' }, { project: null },
    { prompt: '' }, { prompt: ' ' }, { prompt: 4 }, { prompt: '汉'.repeat(22000) },
    { lastTurnId: null }, { lastTurnId: 'not-a-turn' },
    { response: null }, { response: '汉'.repeat(5500) }, { response: '\ud800' },
    { createdAt: 'yesterday' }, { updatedAt: '2026-02-30T00:00:00.000Z' },
    { updatedAt: '2025-01-01T00:00:00.000Z' }, { response: undefined },
    { extra: 'x'.repeat(80 * 1024) },
  ]
  for (const changes of invalid) {
    await t.test(JSON.stringify(changes).slice(0, 100), async t => {
      const f = await fixture(t)
      const record = receipt(f.root, changes)
      const file = join(f.config.stateDir, `${record.taskId}.json`)
      const original = JSON.stringify(record)
      await writeFile(file, original)
      await assert.rejects(createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay'); })), /任务记录损坏/)
      assert.equal(await readFile(file, 'utf8'), original)
    })
  }
})

test('invalid UTF-8 and non-object records fail closed', async t => {
  for (const content of ['null', '[]', '{', Buffer.concat([Buffer.from('{"bad":"'), Buffer.from([0xff]), Buffer.from('"}')])]) {
    const f = await fixture(t)
    await writeFile(join(f.config.stateDir, `${randomUUID()}.json`), content)
    await assert.rejects(createTaskService(f.config, hostedSession(async () => ({ text: '', stopReason: 'stop' }))), /任务记录损坏/)
  }
})

test('valid persisted states and UTF-8 boundaries survive restart', async t => {
  const f = await fixture(t)
  const records = ['pending', 'running', 'finished', 'failed', 'cancelled', 'interrupted'].map(state => receipt(f.root, { state }))
  records[2].prompt = '汉'.repeat(21845) + 'a'
  records[3].response = '汉'.repeat(5461) + 'a'
  for (const record of records) await writeFile(join(f.config.stateDir, `${record.taskId}.json`), JSON.stringify(record))
  const restarted = await createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay') }))
  t.after(() => restarted.close())
  for (const record of records) {
    const { task } = await restarted.handle(request('status', { taskId: record.taskId }))
    assert.equal(task.state, ['pending', 'running'].includes(record.state) ? 'interrupted' : record.state)
    assert.equal(task.prompt, record.prompt)
    assert.equal(task.response, record.response)
  }
})

test('all receipts validate before recovery mutates any of them', async t => {
  const f = await fixture(t)
  const record = receipt(f.root, { taskId: '00000000-0000-0000-0000-000000000000' })
  const file = join(f.config.stateDir, `${record.taskId}.json`)
  const original = JSON.stringify(record)
  await writeFile(file, original)
  await writeFile(join(f.config.stateDir, 'ffffffff-ffff-ffff-ffff-ffffffffffff.json'), '{}')
  await assert.rejects(createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay') })), /任务记录损坏/)
  assert.equal(await readFile(file, 'utf8'), original)
})

test('restart interrupts an idle live Hosted Pi that lost its control lease', async t => {
  const f = await fixture(t)
  const req = receipt(f.root, { state: 'settled', lifecycle: 'live', activity: 'idle', turnOutcome: 'finished' })
  await writeFile(join(f.config.stateDir, `${req.taskId}.json`), JSON.stringify(req))
  const restarted = await createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay') }))
  t.after(() => restarted.close())
  const task = (await restarted.handle(request('status', { taskId: req.taskId }))).task
  assert.equal(task.lifecycle, 'interrupted')
  assert.equal(task.state, 'interrupted')
  assert.equal(task.turnOutcome, 'finished', 'an idle session keeps the outcome of the turn that already finished')
})

test('restart marks a turn that was in flight as interrupted', async t => {
  const f = await fixture(t)
  const req = receipt(f.root, { state: 'running', lifecycle: 'live', activity: 'working' })
  await writeFile(join(f.config.stateDir, `${req.taskId}.json`), JSON.stringify(req))
  const restarted = await createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay') }))
  t.after(() => restarted.close())
  const task = (await restarted.handle(request('status', { taskId: req.taskId }))).task
  assert.equal(task.lifecycle, 'interrupted')
  assert.equal(task.turnOutcome, 'interrupted', 'a turn interrupted mid-flight is recorded as such')
})

test('restart interrupts receipts without replay', async t => {
  const f = await fixture(t)
  const req = receipt(f.root)
  await writeFile(join(f.config.stateDir, `${req.taskId}.json`), JSON.stringify(req))
  let replayed = false
  const restarted = await createTaskService(f.config, hostedSession(async () => { replayed = true; return { text: '', stopReason: 'stop' }; }))
  assert.equal((await restarted.handle(request('status', { taskId: req.taskId }))).task.state, 'interrupted')
  assert.equal(replayed, false)
  await restarted.close()
})

test('non-stop results never succeed and UTF8 response stays bounded', async t => {
  for (const reason of ['stop', 'length', 'error', 'aborted', undefined]) {
    const f = await fixture(t, async () => ({ text: '汉'.repeat(20000), stopReason: reason }))
    const req = start(f.root)
    await f.service.handle(req)
    const task = await settled(f.service, req.taskId)
    assert.equal(task.state, reason === 'stop' ? 'finished' : reason === 'aborted' ? 'cancelled' : 'failed')
    assert.ok(Buffer.byteLength(task.response) <= 16384)
    assert.equal(task.verification, 'not_run')
  }
})

test('escaped terminal responses fit complete receipts and survive restart without disabling tasks', async t => {
  for (const text of ['\n'.repeat(16000), ('汉\u{1f600}\u0000"\\\n').repeat(4000)]) {
    const f = await fixture(t, async () => ({ text, stopReason: 'stop' }))
    const req = start(f.root, { prompt: 'a'.repeat(64000) })
    assert.equal((await f.service.handle(req)).ok, true)
    await settled(f.service, req.taskId)
    assert.equal((await f.service.handle(request('list'))).ok, true)
    await f.service.close()
    const bytes = await readFile(join(f.config.stateDir, `${req.taskId}.json`))
    assert.ok(bytes.length <= 80 * 1024)
    const record = JSON.parse(bytes.toString('utf8'))
    assert.equal(record.state, 'finished')
    assert.equal(record.prompt, req.prompt)
    assert.ok(record.response.length > 0)
    assert.ok(text.startsWith(record.response))
    assert.equal(Buffer.from(record.response).toString('utf8'), record.response)
    assert.ok(Buffer.byteLength(record.response) <= 16 * 1024)
    const restarted = await createTaskService(f.config, hostedSession(async () => ({ text: 'next', stopReason: 'stop' })))
    try {
      const {revision,...restored}=(await restarted.handle(request('status', { taskId: req.taskId }))).task
      assert.deepEqual(restored, record)
      assert.equal(revision,createHash('sha256').update(JSON.stringify(record)).digest('hex'))
      assert.equal((await restarted.handle(start(f.root))).ok, true)
    } finally {
      await restarted.close()
    }
  }
})

test('admission reserves terminal metadata and failure explanation before saving', () => {
  const record = receipt('/dev/' + 'a'.repeat(18000), { requestedProject: '/dev/alias', prompt: '' })
  record.prompt = 'a'.repeat(80 * 1024 - Buffer.byteLength(JSON.stringify(record)))
  assert.equal(Buffer.byteLength(JSON.stringify(record)), 80 * 1024)
  assert.throws(() => reserveTaskRecord(record), /任务记录过大/)
  record.prompt = record.prompt.slice(0, -128)
  assert.doesNotThrow(() => reserveTaskRecord(record))
})

test('malformed prompt Unicode is rejected before receipt or adapter execution', async t => {
  let calls = 0
  const f = await fixture(t, async () => { calls++; return { text: 'ok', stopReason: 'stop' }; })
  const req = start(f.root, { prompt: JSON.parse('"bad\\ud800"') })
  assert.equal((await f.service.handle(req)).ok, false)
  await assert.rejects(readFile(join(f.config.stateDir, `${req.taskId}.json`)), { code: 'ENOENT' })
  assert.equal(calls, 0)
  const valid = start(f.root)
  assert.equal((await f.service.handle(valid)).ok, true)
  await settled(f.service, valid.taskId)
  await f.service.close()
  const restarted = await createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay'); }))
  t.after(() => restarted.close())
  assert.equal((await restarted.handle(request('status', { taskId: valid.taskId }))).task.state, 'finished')
})

test('malformed adapter Unicode is normalized before persistence and restart', async t => {
  const f = await fixture(t, async () => ({ text: 'bad\ud800汉\udfff\u{1f600}', stopReason: 'stop' }))
  const req = start(f.root)
  assert.equal((await f.service.handle(req)).ok, true)
  const task = await settled(f.service, req.taskId)
  assert.equal(task.response, 'bad\ufffd汉\ufffd\u{1f600}')
  await f.service.close()
  const restarted = await createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay'); }))
  t.after(() => restarted.close())
  assert.deepEqual((await restarted.handle(request('status', { taskId: req.taskId }))).task, JSON.parse(JSON.stringify(task)))
})

test('status and cancel use recorded identities after a project is removed', async t => {
  const f = await fixture(t, ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => resolve({ text: '', stopReason: 'aborted' }))))
  const project = join(f.root, 'project')
  const alias = join(f.root, 'alias')
  await mkdir(project)
  await symlink(project, alias)
  const req = start(alias)
  await f.service.handle(req)
  await new Promise(resolve => setImmediate(resolve))
  await rm(project, { recursive: true })
  for (const identity of [alias, project]) {
    assert.equal((await f.service.handle(request('status', { taskId: req.taskId, project: identity }))).ok, true)
  }
  assert.equal((await f.service.handle(request('cancel', { taskId: req.taskId, project: f.root }))).ok, false)
  assert.equal((await f.service.handle(request('cancel', { taskId: req.taskId, project: alias }))).ok, true)
  assert.equal((await settled(f.service, req.taskId)).state, 'cancelled')
})

test('empty non-stop outcomes carry safe generic explanations', async t => {
  for (const stopReason of ['error', 'length', 'aborted', undefined]) {
    const f = await fixture(t, async () => ({ text: '', stopReason, errorMessage: 'provider-private-detail' }))
    const req = start(f.root)
    await f.service.handle(req)
    const task = await settled(f.service, req.taskId)
    assert.ok(task.response.trim())
    assert.doesNotMatch(task.response, /provider-private-detail/)
  }
})

test('cancel aborts adapter and holds project until it exits', async t => {
  let release
  let signal
  const f = await fixture(t, input => { signal = input.signal; return new Promise(resolve => { release = resolve; }); })
  const req = start(f.root)
  await f.service.handle(req)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await f.service.handle(request('cancel', { taskId: req.taskId }))).ok, true)
  assert.equal(signal.aborted, true)
  assert.equal((await f.service.handle(start(f.root))).ok, false)
  release({ text: 'cancel', stopReason: 'stop' })
  assert.equal((await settled(f.service, req.taskId)).state, 'cancelled')
  const list = await f.service.handle(request('list'))
  assert.equal('prompt' in list.tasks[0], false)
  assert.equal('response' in list.tasks[0], false)
})

test('list carries a bounded goal without carrying the full prompt', async t => {
  const f = await fixture(t, async () => ({ text: '完成', stopReason: 'stop' }))
  const prompt = '整理'.repeat(600)
  const req = start(f.root, { prompt })
  assert.equal((await f.service.handle(req)).ok, true)
  const [listed] = (await f.service.handle(request('list'))).tasks
  assert.equal(listed.taskId, req.taskId)
  assert.equal(typeof listed.goal, 'string')
  assert.equal(prompt.startsWith(listed.goal), true)
  assert.equal(Buffer.byteLength(listed.goal) <= 1024, true)
  assert.equal(Buffer.from(listed.goal).toString('utf8'), listed.goal)
})


test('private socket preserves jobs across helper exit and rejects oversized frames', { skip: process.platform === 'win32' ? 'Unix Hosted Pi server fixture; Windows agent clients run separately' : false }, async t => {
  const { serveTasks, requestTask, readFrame } = await import('../src/task-protocol.mjs')
  const { stat, writeFile } = await import('node:fs/promises')
  const { spawn } = await import('node:child_process')
  const { PassThrough } = await import('node:stream')
  let release
  const f = await fixture(t, () => new Promise(resolve => { release = resolve; }))
  const server = await serveTasks(f.config.socketPath, req => f.service.handle(req))
  t.after(() => server.close())
  assert.equal((await stat(f.config.socketPath)).mode & 0o777, 0o600)
  await assert.rejects(serveTasks(f.config.socketPath, req => f.service.handle(req)), /已运行/)
  const file = join(f.dir, 'config.json')
  await writeFile(file, JSON.stringify(f.config), { mode: 0o600 })
  const req = start(f.root)
  const child = spawn(process.execPath, ['src/task-cli.mjs'], { env: { ...process.env, ODK_TASK_CONFIG: file }, stdio: ['pipe', 'pipe', 'pipe'] })
  const reply = readFrame(child.stdout, 256 * 1024)
  child.stdin.end(JSON.stringify(req) + '\n')
  assert.equal((await reply).task.state, 'running')
  assert.equal(await new Promise(resolve => child.on('close', resolve)), 0)
  assert.equal((await requestTask(f.config.socketPath, request('status', { taskId: req.taskId }))).task.state, 'running')
  release({ text: '完成', stopReason: 'stop' })
  assert.equal((await settled(f.service, req.taskId)).state, 'finished')
  const oversized = new PassThrough()
  const rejected = assert.rejects(readFrame(oversized, 10), /过大/)
  oversized.end('x'.repeat(11))
  await rejected
  const silent = new PassThrough()
  await assert.rejects(readFrame(silent, 10, 10), /超时/)
})


test('Hosted Pi keeps project context and aborts a real Durable request before shutdown', async t => {
  const { createHostedSession } = await import('../src/task-agent.mjs')
  const { assistant, offlineRuntime, visibleTools } = await import('./helpers/pi-fixture.mjs')
  const { isolateAgentDirectory } = await import('./helpers/agent-directory.mjs')
  const f = await fixture(t)
  await isolateAgentDirectory(t, f.root)
  await writeFile(join(f.root, 'AGENTS.md'), 'Managed test context')
  const entered = Promise.withResolvers()
  const runtime = offlineRuntime(() => assert.fail('Unexpected generation'))
  const seen = []
  let cancelled = false
  runtime.streamSimple = (_model, context, { signal }) => offlineRuntime(async () => {
    seen.push(context)
    if (seen.length > 1) return assistant('fresh result', 'length')
    entered.resolve()
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    cancelled = true
    return assistant('interrupted', 'aborted')
  }).streamSimple(_model, context)
  const sessionDir = join(await realpath(f.config.stateDir), 'sessions', randomUUID())
  const hosted = await createHostedSession({ task: { project: f.root }, sessionDir }, { createRuntime: async () => runtime })
  try {
    const job = hosted.prompt('/literal-template exact prompt')
    await entered.promise
    await hosted.deliver('do not run this', 'followUp')
    await hosted.abort()
    assert.equal((await job).stopReason, 'aborted')
    assert.equal(cancelled, true)
    assert.equal(seen.length, 1)
    assert.equal(hosted.isStreaming, false)
    assert.match(JSON.stringify(seen[0]), /Managed test context/)
    assert.match(JSON.stringify(seen[0]), /coding_check/)
    assert.match(JSON.stringify(seen[0]), /\/literal-template exact prompt/)
    assert.deepEqual(visibleTools(seen[0]).map(tool => tool.name).sort(), ['bash', 'codemode', 'edit', 'read', 'write'])
  } finally { await hosted.dispose() }
  const reopened = await createHostedSession({ task: { project: f.root, sessionFile: hosted.sessionFile }, sessionDir, resume: true },
    { createRuntime: async () => runtime })
  try {
    assert.deepEqual(await reopened.prompt('fresh prompt'), { text: 'fresh result', stopReason: 'length' })
    assert.equal(seen.length, 2)
    assert.doesNotMatch(JSON.stringify(seen.at(-1)), /do not run this/)
  } finally { await reopened.dispose() }
})

test('malformed submitted project Unicode is rejected before persistence', async t => {
  const f = await fixture(t)
  await mkdir(join(f.root, 'project\ufffd'))
  const response = await f.service.handle(start(join(f.root, 'project\ud800')))
  assert.equal(response.ok, false)
  await f.service.close()
  const restarted = await createTaskService(f.config, hostedSession(async () => ({ text: 'ok', stopReason: 'stop' })))
  await restarted.close()
})

function persistentAdapter() {
  const sessions = []
  return {
    sessions,
    async createSession({ onEvent }) {
      let streaming = false
      let disposed = false
      let aborted = false
      let abortCalls = 0
      let disposeCalls = 0
      let release
      const prompts = []
      const session = {
        get isStreaming() { return streaming },
        get disposed() { return disposed },
        get prompts() { return prompts },
        get aborted() { return aborted },
        get abortCalls() { return abortCalls },
        get disposeCalls() { return disposeCalls },
        sessionFile: undefined,
        async prompt(text, options = {}) {
          const wasStreaming = streaming
          prompts.push({ text, options })
          if (wasStreaming) return { text: '', stopReason: undefined }
          streaming = true
          if (prompts.length === 1) await new Promise(resolve => { release = resolve })
          streaming = false
          onEvent?.({ position: prompts.length, entry: { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: `reply ${prompts.length}` }], stopReason: aborted ? 'aborted' : 'stop' } } })
          return { text: `reply ${prompts.length}`, stopReason: aborted ? 'aborted' : 'stop' }
        },
        deliver(text, streamingBehavior) { return session.prompt(text, { streamingBehavior }) },
        release() { release?.() },
        async abort() { abortCalls++; aborted = true; release?.() },
        dispose() { disposeCalls++; disposed = true },
        history(position = 0) {
          return { entries: prompts.slice(position).map((prompt, index) => ({ position: position + index + 1, entry: prompt })), boundary: prompts.length, continuation: null }
        },
      }
      sessions.push(session)
      return session
    },
  }
}

async function waitState(service, taskId, expected) {
  for (let index = 0; index < 100; index++) {
    const response = await service.handle(request('status', { taskId }))
    if (response.task.state === expected) return response.task
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error(`Task did not reach ${expected}`)
}

async function streamingFixture(t) {
  const adapter = persistentAdapter()
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 60_000 }, adapter)
  t.after(() => service.close())
  const launched = start(f.root)
  await service.handle(launched)
  while (!adapter.sessions[0]?.isStreaming) await new Promise(resolve => setImmediate(resolve))
  return { adapter, f, service, launched }
}

test('persistent host retains one Pi session across turns and steers while streaming', async t => {
  const adapter = persistentAdapter()
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 60_000 }, adapter)
  t.after(() => service.close())
  const launched = start(f.root)
  assert.equal((await service.handle(launched)).task.lifecycle, 'launching')
  while (!adapter.sessions[0]?.isStreaming) await new Promise(resolve => setImmediate(resolve))
  assert.equal((await service.handle(request('prompt', { taskId: launched.taskId, prompt: 'redirect' }))).ok, false)
  assert.equal((await service.handle(request('prompt', { taskId: launched.taskId, prompt: 'redirect', streamingBehavior: 'steer' }))).ok, true)
  assert.equal(adapter.sessions[0].prompts[1].options.streamingBehavior, 'steer')
  adapter.sessions[0].release()
  const task = await waitState(service, launched.taskId, 'settled')
  assert.equal(task.turnOutcome, 'finished')
  assert.equal(adapter.sessions.length, 1)
  assert.equal(adapter.sessions[0].disposed, false)
  assert.equal((await service.handle(request('prompt', { taskId: launched.taskId, prompt: 'next turn' }))).ok, true)
  await waitState(service, launched.taskId, 'settled')
  assert.equal(adapter.sessions.length, 1)
})

test('cancel retains identity, end disposes, and idle unattached sessions release locks', async t => {
  const adapter = persistentAdapter()
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 30 }, adapter)
  t.after(() => service.close())
  const first = start(f.root)
  await service.handle(first)
  while (!adapter.sessions[0]?.isStreaming) await new Promise(resolve => setImmediate(resolve))
  await service.handle(request('cancel', { taskId: first.taskId }))
  const cancelled = await waitState(service, first.taskId, 'settled')
  assert.equal(cancelled.turnOutcome, 'cancelled')
  assert.equal(adapter.sessions[0].disposed, false)
  const second = start(f.root)
  assert.equal((await service.handle(second)).ok, true)
  while (!adapter.sessions[1]?.isStreaming) await new Promise(resolve => setImmediate(resolve))
  adapter.sessions[1].release()
  await waitState(service, second.taskId, 'settled')
  assert.equal((await service.handle(request('end', { taskId: first.taskId }))).ok, true)
  assert.equal(adapter.sessions[0].disposed, true)
  assert.equal((await service.handle(request('status', { taskId: first.taskId }))).task.lifecycle, 'ended')
})

test('an abandoned idle Hosted Pi expires after the bounded period without replay', async t => {
  const adapter = persistentAdapter()
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 20 }, adapter)
  t.after(() => service.close())
  const launched = start(f.root)
  await service.handle(launched)
  while (!adapter.sessions[0]?.isStreaming) await new Promise(resolve => setImmediate(resolve))
  adapter.sessions[0].release()
  await waitState(service, launched.taskId, 'settled')

  // Left idle and unattached, the bounded idle period must end it and free its slot.
  const expired = await waitState(service, launched.taskId, 'finished')
  assert.equal(expired.endedReason, 'idle_expired')
  assert.equal(expired.lifecycle, 'ended')
  assert.equal(adapter.sessions[0].disposed, true)
  assert.equal(adapter.sessions.length, 1, 'expiry must not start another turn')
  assert.equal(adapter.sessions[0].prompts.length, 1, 'expiry must not replay the prompt')

  // The released slot lets the same project launch again, and the receipt stays readable.
  assert.equal((await service.handle(start(f.root))).ok, true)
  assert.equal((await service.handle(request('status', { taskId: launched.taskId }))).task.endedReason, 'idle_expired')
})

test('goal previews stay inside their escaped-cost ceiling', () => {
  // Control characters escape to six bytes each, so the source bound alone is not a wire bound.
  const hostile = Array.from({ length: 100 }, (_, index) => ({ taskId: `task-${index}`, prompt: '\u0001'.repeat(1024) }))
  const previews = goalPreviews(hostile)
  const escaped = previews.reduce((total, task) => total + Buffer.byteLength(JSON.stringify(task.goal)) - 2, 0)
  assert.equal(escaped <= 128 * 1024, true, 'the preview set never crosses its escaped-cost ceiling')
  assert.equal(previews.length, 100, 'every record survives; only previews are dropped')
  assert.equal(previews.some((task) => task.goal === ''), true, 'shedding starts once the ceiling is reached')
  assert.equal(previews.every((task) => typeof task.taskId === 'string'), true, 'records keep their identity')

  const typical = Array.from({ length: 100 }, (_, index) => ({ taskId: `t${index}`, prompt: '\u6574\u7406'.repeat(300) }))
  assert.equal(goalPreviews(typical).every((task) => task.goal.length > 0), true, 'typical previews are not shed')
})

test('ending a running turn leaves a terminal state, never running', async t => {
  const { service, launched } = await streamingFixture(t)
  assert.equal((await service.handle(request('end', { taskId: launched.taskId }))).ok, true)
  const ended = (await service.handle(request('status', { taskId: launched.taskId }))).task
  assert.equal(ended.lifecycle, 'ended')
  assert.equal(ended.state, 'cancelled', 'the receipt must not stay running after the turn was aborted')
  assert.equal(ended.turnOutcome, 'cancelled')
  assert.equal(ended.endedReason, 'explicit')
})

test('accepted launch receipt without a task record reconciles as pending after restart', async t => {
  const f = await fixture(t)
  await f.service.close()
  const mutationId = 'crash-window-launch'
  const taskId = randomUUID()
  const requestValue = start(f.root, { taskId, mutationId })
  const payload = JSON.stringify({ command: 'launch', taskId, project: requestValue.project, prompt: requestValue.prompt })
  const receipt = { taskId, command: 'launch', mutationId, payloadDigest: createHash('sha256').update(payload).digest('hex'), status: 'accepted' }
  const mutationDir = join(f.config.stateDir, 'mutations', 'launch')
  await mkdir(mutationDir, { recursive: true })
  const name = createHash('sha256').update(`launch\0${mutationId}`).digest('hex')
  await writeFile(join(mutationDir, `${name}.json`), JSON.stringify(receipt))
  const restarted = await createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay') }))
  t.after(() => restarted.close())
  for (const mutationId of [randomUUID(), undefined]) {
    const reused = await restarted.handle(start(f.root, { taskId, mutationId, prompt: 'Another job' }))
    assert.equal(reused.ok, false, 'a recovered launch owns its task ID before its task record exists')
  }
  const result = await restarted.handle(requestValue)
  assert.equal(result.ok, true)
  assert.equal(result.pending, true)
  assert.equal(result.task.taskId, taskId)
  assert.equal(result.task.lifecycle, 'launching')
})

for (const field of ['requestedProject', 'prompt']) test('a duplicate launch refuses a mismatched recovered ' + field, async t => {
  const f = await fixture(t)
  const original = start(f.root, { mutationId: randomUUID() })
  assert.equal((await f.service.handle(original)).ok, true)
  await settled(f.service, original.taskId)
  await f.service.close()
  const file = join(f.config.stateDir, original.taskId + '.json')
  const record = JSON.parse(await readFile(file, 'utf8'))
  record[field] = field === 'requestedProject' ? join(f.root, 'alias') : 'Different prompt'
  await writeFile(file, JSON.stringify(record))
  const restarted = await createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay') }))
  t.after(() => restarted.close())
  const duplicate = await restarted.handle({ ...original, requestId: randomUUID() })
  assert.equal(duplicate.ok, false)
  assert.equal(duplicate.task, undefined)
})

test('launch mutation identity reconciles independently from Hosted Pi identity', async t => {
  const adapter = persistentAdapter()
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 60_000 }, adapter)
  t.after(() => service.close())
  const first = start(f.root, { mutationId: 'launch-once' })
  const accepted = await service.handle(first)
  assert.equal(accepted.ok, true)
  const duplicate = await service.handle({ ...first, requestId: randomUUID() })
  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.task.taskId, first.taskId)
  const conflicting = await service.handle({ ...first, requestId: randomUUID(), taskId: randomUUID() })
  assert.equal(conflicting.ok, false)
  assert.match(conflicting.error, /different|不同/)
})

test('mutation receipt is durable before a Hosted Pi side effect begins', async t => {
  const { adapter, f, service, launched } = await streamingFixture(t)
  let sawReceipt = false
  const originalPrompt = adapter.sessions[0].prompt.bind(adapter.sessions[0])
  adapter.sessions[0].prompt = async (text, options) => {
    const mutationDir = join(f.config.stateDir, 'mutations', launched.taskId)
    const receipts = await readdir(mutationDir)
    sawReceipt = receipts.length === 1 && JSON.parse(await readFile(join(mutationDir, receipts[0]), 'utf8')).mutationId === 'durable-steer'
    return originalPrompt(text, options)
  }
  const response = await service.handle(request('prompt', { taskId: launched.taskId, mutationId: 'durable-steer', prompt: 'redirect', streamingBehavior: 'steer' }))
  assert.equal(response.ok, true)
  assert.equal(sawReceipt, true, 'the mutation receipt must be on disk before prompt delivery')
})

test('a failed mutation retry reports the recorded failure instead of accepted', async t => {
  const { adapter, service, launched } = await streamingFixture(t)
  adapter.sessions[0].deliver = async () => { throw new Error('delivery failed') }
  const failed = request('prompt', { taskId: launched.taskId, mutationId: 'failed-steer', prompt: 'redirect', streamingBehavior: 'steer' })
  assert.equal((await service.handle(failed)).ok, false)
  const duplicate = await service.handle({ ...failed, requestId: randomUUID() })
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.error, /delivery failed/)
})

test('mutation identities make prompt, cancel and end exact-retry safe', async t => {
  const { adapter, service, launched } = await streamingFixture(t)
  const steer = request('prompt', { taskId: launched.taskId, mutationId: 'steer-1', prompt: 'redirect', streamingBehavior: 'steer' })
  assert.equal((await service.handle(steer)).ok, true)
  assert.equal((await service.handle({ ...steer, requestId: randomUUID() })).ok, true)
  assert.equal(adapter.sessions[0].prompts.filter(item => item.text === 'redirect').length, 1)
  assert.equal((await service.handle({ ...steer, requestId: randomUUID(), prompt: 'different' })).ok, false)
  const cancel = request('cancel', { taskId: launched.taskId, mutationId: 'cancel-1' })
  assert.equal((await service.handle(cancel)).ok, true)
  assert.equal((await service.handle({ ...cancel, requestId: randomUUID() })).ok, true)
  assert.equal(adapter.sessions[0].abortCalls, 1)
  await waitState(service, launched.taskId, 'settled')
  const end = request('end', { taskId: launched.taskId, mutationId: 'end-1' })
  assert.equal((await service.handle(end)).ok, true)
  assert.equal((await service.handle({ ...end, requestId: randomUUID() })).ok, true)
  assert.equal(adapter.sessions[0].disposeCalls, 1)
})

test('mutation receipts remain durable beyond thirty-two operations', async t => {
  const adapter = persistentAdapter()
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 60_000 }, adapter)
  const launched = start(f.root)
  await service.handle(launched)
  while (!adapter.sessions[0]?.isStreaming) await new Promise(resolve => setImmediate(resolve))
  for (let index = 0; index < 40; index++) {
    assert.equal((await service.handle(request('prompt', { taskId: launched.taskId, mutationId: `steer-${index}`, prompt: `redirect ${index}`, streamingBehavior: 'steer' }))).ok, true)
  }
  await service.close()
  const restarted = await createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay') }))
  t.after(() => restarted.close())
  const duplicate = await restarted.handle(request('prompt', { taskId: launched.taskId, mutationId: 'steer-0', prompt: 'redirect 0', streamingBehavior: 'steer' }))
  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.duplicate, true)
})

test('a failed End stays failed after restart and pending while the worker closes', async t => {
  const { adapter, service, launched, f } = await streamingFixture(t)
  const worker = adapter.sessions[0]
  worker.release()
  await waitState(service, launched.taskId, 'settled')
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  let disposals = 0
  worker.dispose = async () => { disposals++; entered.resolve(); await release.promise; throw Error('disposal failed') }
  const end = request('end', { taskId: launched.taskId, mutationId: 'failed-end' })
  const result = service.handle(end)
  await entered.promise
  const file = createHash('sha256').update('end\0failed-end').digest('hex') + '.json'
  const readReceipt = async () => JSON.parse(await readFile(join(f.config.stateDir, 'mutations', launched.taskId, file), 'utf8'))
  await service.handle(request('status', { taskId: launched.taskId }))
  const inflight = await readReceipt()
  const retry = await service.handle({ ...end, requestId: randomUUID() })
  release.resolve()
  const failed = await result
  assert.equal(failed.ok, false)
  await service.close()
  const restarted = await createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay') }))
  t.after(() => restarted.close())
  const duplicate = await restarted.handle({ ...end, requestId: randomUUID() })
  assert.equal(duplicate.ok, false)
  assert.equal(duplicate.error, failed.error)
  assert.equal(inflight.status, 'accepted')
  assert.equal(retry.pending, true)
  assert.equal(retry.duplicate, true)
  assert.equal(retry.task.lifecycle, 'ended')
  assert.equal((await readReceipt()).status, 'failed')
  assert.equal(disposals, 1)
})

test('mutation receipts survive host restart for terminal end reconciliation', async t => {
  const adapter = persistentAdapter()
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 60_000 }, adapter)
  const launched = start(f.root)
  await service.handle(launched)
  while (!adapter.sessions[0]?.isStreaming) await new Promise(resolve => setImmediate(resolve))
  adapter.sessions[0].release()
  await waitState(service, launched.taskId, 'settled')
  const end = request('end', { taskId: launched.taskId, mutationId: 'durable-end' })
  assert.equal((await service.handle(end)).ok, true)
  await service.close()
  const restarted = await createTaskService(f.config, hostedSession(async () => { assert.fail('must not replay') }))
  t.after(() => restarted.close())
  const duplicate = await restarted.handle({ ...end, requestId: randomUUID() })
  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.task.lifecycle, 'ended')
  assert.equal((await restarted.handle({ ...end, requestId: randomUUID(), expectedTurnId: 'different' })).ok, false)
})

test('four abandoned sessions never block all further work', async t => {
  const adapter = persistentAdapter()
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 60_000 }, adapter)
  t.after(() => service.close())
  const abandoned = []
  for (const name of ['a', 'b', 'c', 'd']) {
    const project = join(f.root, name)
    await mkdir(project, { recursive: true })
    const launched = start(project)
    assert.equal((await service.handle(launched)).ok, true)
    while (!adapter.sessions.at(-1)?.isStreaming) await new Promise(resolve => setImmediate(resolve))
    adapter.sessions.at(-1).release()
    await waitState(service, launched.taskId, 'settled')
    abandoned.push(launched.taskId)
  }
  const fresh = join(f.root, 'e')
  await mkdir(fresh, { recursive: true })
  assert.equal((await service.handle(start(fresh))).ok, true, 'an abandoned session is reclaimed instead of blocking every launch')
  const reclaimed = (await service.handle(request('status', { taskId: abandoned[0] }))).task
  assert.equal(reclaimed.lifecycle, 'ended')
  assert.equal(reclaimed.endedReason, 'evicted')
})

test('attach catch-up pages to its boundary before reporting caught up', async t => {
  const { adapter, service, launched } = await streamingFixture(t)
  adapter.sessions[0].history = position => position === 0
    ? { events: [{ position: 1, events: [{ kind: 'assistant', text: 'one' }] }], boundary: 2, continuation: 1 }
    : { events: [{ position: 2, events: [{ kind: 'assistant', text: 'two' }] }], boundary: 2, continuation: null }
  adapter.sessions[0].boundary = () => 2
  const sent = []
  const response = await service.handle(request('attach', { taskId: launched.taskId, after: 0, attachmentId: 'paged', console: { machineName: 'Mac', sessionId: 'console' } }), { connectionId: 'paged', send: event => sent.push(event) })
  assert.equal(response.ok, true)
  assert.deepEqual(sent.map(event => event.position), [1, 2])
})

for (const failure of ['overflow', 'a stalled page', 'a full socket', 'a failed send']) test('a rejected Console catch-up preserves the current owner after ' + failure, async t => {
  const { adapter, service, launched, f } = await streamingFixture(t)
  const first = [], owner = { machineName: 'Mac', sessionId: 'console-1' }
  adapter.sessions[0].boundary = () => 0
  const accepted = await service.handle(request('attach', { taskId: launched.taskId, console: owner }),
    { connectionId: 'c1', send: event => first.push(event) })
  assert.equal(accepted.ok, true)
  const total = failure === 'a full socket' ? 5 : failure === 'a failed send' ? 1 : 30_000
  adapter.sessions[0].boundary = () => total
  adapter.sessions[0].history = (position = 0, limit = 100) => {
    if (failure === 'a stalled page' && position) return { events: [], boundary: total, continuation: position }
    const end = Math.min(total, position + Math.min(limit, 100))
    const events = []
    for (let point = position + 1; point <= end; point += 1) {
      const text = failure === 'a full socket' ? 'x'.repeat(60 * 1024) : `event ${point}`
      events.push({ position: point, events: [{ kind: 'assistant', text }] })
    }
    return { events, boundary: total, continuation: end < total ? end : null }
  }
  const sent = []
  const response = await service.handle(
    request('attach', { taskId: launched.taskId, after: 0, attachmentId: 'huge', console: { machineName: 'Mac', sessionId: 'console-2' } }),
    { connectionId: 'c2', send: event => {
      if (failure === 'a failed send' && event.position) throw Error('Disconnected')
      sent.push(event)
    } },
  )
  assert.equal(response.ok, false)
  assert.match(response.error, failure === 'a stalled page' ? /incomplete/ : failure === 'a failed send' ? /Disconnected/ : /有界预算/)
  const current = (await service.handle(request('status', { taskId: launched.taskId }))).task
  assert.deepEqual(current.controlledBy, owner)
  assert.deepEqual(current.controlAudit, accepted.task.controlAudit)
  assert.equal(current.revision, accepted.task.revision)
  const stored = JSON.parse(await readFile(join(f.config.stateDir, launched.taskId + '.json'), 'utf8'))
  assert.deepEqual(stored.controlledBy, owner)
  assert.deepEqual(stored.controlAudit, accepted.task.controlAudit)
  adapter.sessions[0].release()
  await waitState(service, launched.taskId, 'settled')
  assert.equal(first.some(event => event.type === 'replaced'), false)
  assert.ok(first.some(event => event.type === 'event' && event.position === 1))
  assert.ok(first.some(event => event.type === 'state' && event.state === 'settled'))
  assert.deepEqual(sent, [])
})

test('attach catch-up advances across a page containing only non-message entries', async t => {
  const { adapter, service, launched } = await streamingFixture(t)
  adapter.sessions[0].history = () => ({ events: [], boundary: 3, continuation: null })
  adapter.sessions[0].boundary = () => 3
  const response = await service.handle(request('attach', { taskId: launched.taskId, after: 0, attachmentId: 'empty-page', console: { machineName: 'Mac', sessionId: 'console' } }), { connectionId: 'empty-page', send() {} })
  assert.equal(response.ok, true)
  assert.equal(response.boundary, 3)
})

test('attach replacement, disconnect, positioned history and audit identity are explicit', async t => {
  const { adapter, service, launched } = await streamingFixture(t)
  const firstEvents = []
  const secondEvents = []
  const firstContext = { connectionId: 'one', send: value => firstEvents.push(value) }
  const secondContext = { connectionId: 'two', send: value => secondEvents.push(value) }
  assert.equal((await service.handle(request('attach', { taskId: launched.taskId, position: 0, console: { machineName: 'Mac', sessionId: 'console-1' } }), firstContext)).ok, true)
  assert.equal((await service.handle(request('attach', { taskId: launched.taskId, position: 0, console: { machineName: 'Mac', sessionId: 'console-2' } }), secondContext)).ok, true)
  assert.equal(firstEvents.at(-1).type, 'replaced')
  adapter.sessions[0].release()
  await waitState(service, launched.taskId, 'settled')
  assert.equal(secondEvents.some(event => event.type === 'event' && event.position <= 0), false)
  const history = await service.handle(request('history', { taskId: launched.taskId, position: 0, limit: 1 }))
  assert.equal(history.history.boundary, 1)
  assert.equal(history.history.entries[0].position, 1)
  const record = (await service.handle(request('status', { taskId: launched.taskId }))).task
  assert.deepEqual(record.controlledBy, { machineName: 'Mac', sessionId: 'console-2' })
  await service.disconnect('two')
  assert.equal((await service.handle(request('status', { taskId: launched.taskId }))).task.controlledBy, undefined)
})

test('a project scope lists its own subtree', async t => {
  const adapter = persistentAdapter()
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 60_000 }, adapter)
  t.after(() => service.close())
  const first = join(f.root, 'one')
  const second = join(f.root, 'one', 'nested')
  const unrelated = join(f.root, 'unrelated')
  for (const path of [first, second, unrelated]) await mkdir(path, { recursive: true })
  const older = start(first)
  assert.equal((await service.handle(older)).ok, true)
  while (!adapter.sessions[0]?.isStreaming) await new Promise(resolve => setImmediate(resolve))
  adapter.sessions[0].release()
  await waitState(service, older.taskId, 'settled')
  const newer = start(second)
  assert.equal((await service.handle(newer)).ok, true)
  while (!adapter.sessions[1]?.isStreaming) await new Promise(resolve => setImmediate(resolve))
  adapter.sessions[1].release()
  await waitState(service, newer.taskId, 'settled')
  const ids = tasks => tasks.map(task => task.taskId).sort()
  assert.deepEqual(ids((await service.handle(request('list', { project: f.root }))).tasks), [older.taskId, newer.taskId].sort())
  assert.deepEqual(ids((await service.handle(request('list', { project: first }))).tasks), [older.taskId, newer.taskId].sort())
  assert.deepEqual(ids((await service.handle(request('list', { project: second }))).tasks), [newer.taskId])
  assert.deepEqual((await service.handle(request('list', { project: unrelated }))).tasks, [])
  // The session's own project is an identity; the root it was found under is not.
  assert.equal((await service.handle(request('status', { taskId: newer.taskId, project: second }))).ok, true)
  assert.equal((await service.handle(request('status', { taskId: newer.taskId, project: first }))).ok, false)
})

test('list orders by most recent update rather than by the order the store enumerates', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hosted-order-'))
  const root = join(await realpath(dir), 'dev')
  const stateDir = join(dir, 'state')
  await mkdir(root)
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333']
  const receiptFor = (taskId, updatedAt) => ({
    taskId, project: root, requestedProject: root, prompt: '整理项目', response: '完成',
    state: 'finished', lifecycle: 'ended', turnOutcome: 'finished', endedReason: 'explicit',
    verification: 'not_run', createdAt: '2026-01-01T00:00:00.000Z', updatedAt,
  })
  for (const id of ids) await writeFile(join(stateDir, `${id}.json`), `${JSON.stringify(receiptFor(id, '2026-01-01T00:00:00.000Z'))}\n`)
  // The store inserts records in directory order. Timestamp them newest-first along that same
  // order, so the answer the contract asks for is directory order itself and differs by
  // construction from the reverse of enumeration order, whichever order this file system chose.
  const enumeration = (await readdir(stateDir)).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5))
  for (const [index, id] of enumeration.entries()) {
    const seconds = String(enumeration.length - index).padStart(2, '0')
    await writeFile(join(stateDir, `${id}.json`), `${JSON.stringify(receiptFor(id, `2026-01-01T00:00:${seconds}.000Z`))}\n`)
  }
  const service = await createTaskService({ roots: [root], stateDir, socketPath: join(dir, 'socket', 'task.sock') }, hostedSession(async () => ({ text: '', stopReason: 'stop' })))
  t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }) })
  assert.deepEqual((await service.handle(request('list', { project: root }))).tasks.map(task => task.taskId), enumeration)
})

test('repeating an end never rewrites a terminal receipt', async t => {
  const { adapter, service, launched } = await streamingFixture(t)
  adapter.sessions[0].release()
  await waitState(service, launched.taskId, 'settled')
  const first = await service.handle(request('end', { taskId: launched.taskId }))
  assert.equal(first.task.state, 'finished')
  assert.equal(first.task.turnOutcome, 'finished')
  const second = await service.handle(request('end', { taskId: launched.taskId }))
  assert.equal(second.ok, true)
  assert.equal(second.task.state, 'finished')
  assert.equal(second.task.turnOutcome, 'finished')
  assert.equal(second.task.endedReason, 'explicit')
})

test('prompting an ended session is refused as ended rather than as a malformed prompt', async t => {
  const f = await fixture(t)
  const launched = start(f.root)
  assert.equal((await f.service.handle(launched)).ok, true)
  await settled(f.service, launched.taskId)
  assert.equal((await f.service.handle(request('end', { taskId: launched.taskId }))).ok, true)
  // The voice client always carries a mutation identity, so the mutation pre-check is the path a
  // spoken request actually takes and the one this assertion has to cover.
  const refused = await f.service.handle(request('prompt', { taskId: launched.taskId, prompt: '继续完成测试', mutationId: randomUUID() }))
  assert.equal(refused.ok, false)
  assert.equal(refused.error, 'Hosted Pi 已结束')
  assert.equal((await f.service.handle(request('status', { taskId: launched.taskId }))).task.lifecycle, 'ended')
})

test('a launch in flight is refused as starting, not as ended', async t => {
  let reject
  const adapter = { async createSession() { await new Promise((_resolve, fail) => { reject = fail }) } }
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 60_000 }, adapter)
  t.after(() => service.close())
  const launched = start(f.root)
  assert.equal((await service.handle(launched)).task.lifecycle, 'launching')
  // createHosted runs on setImmediate, so wait for the adapter call before refusing it.
  await new Promise(resolve => setImmediate(resolve))
  for (const command of ['prompt', 'attach', 'history']) {
    const refused = await service.handle(request(command, { taskId: launched.taskId, prompt: '继续', mutationId: randomUUID(), console: { machineName: 'Mac', sessionId: 'console-1' } }), { connectionId: 'one', send: () => {} })
    assert.equal(refused.ok, false, `${command} must not be accepted while the session is starting`)
    assert.equal(refused.error, 'Hosted Pi 正在启动', `${command} leaked an unusable refusal`)
  }
  reject(new Error('no session for you'))
  const failed = await waitState(service, launched.taskId, 'failed')
  assert.equal(failed.turnOutcome, 'failed')
})

test('ending a session during its launch keeps the terminal receipt when the build fails', async t => {
  let reject
  const adapter = { async createSession() { await new Promise((_resolve, fail) => { reject = fail }) } }
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 60_000 }, adapter)
  t.after(() => service.close())
  const launched = start(f.root)
  assert.equal((await service.handle(launched)).task.lifecycle, 'launching')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await service.handle(request('end', { taskId: launched.taskId, mutationId: randomUUID() }))).ok, true)
  reject(new Error('no session for you'))
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  const record = (await service.handle(request('status', { taskId: launched.taskId }))).task
  assert.equal(record.lifecycle, 'ended')
  assert.equal(record.state, 'cancelled')
  assert.equal(record.turnOutcome, 'cancelled')
  assert.equal(record.endedReason, 'explicit')
})

test('ending a Console-attached session clears attribution and tells that Console', async t => {
  const { adapter, service, launched } = await streamingFixture(t)
  const events = []
  assert.equal((await service.handle(request('attach', { taskId: launched.taskId, position: 0, console: { machineName: 'Mac', sessionId: 'console-1' } }), { connectionId: 'one', send: value => events.push(value) })).ok, true)
  adapter.sessions[0].release()
  await waitState(service, launched.taskId, 'settled')
  const ended = await service.handle(request('end', { taskId: launched.taskId }), { connectionId: 'one', send: () => {} })
  assert.equal(ended.ok, true)
  assert.equal(ended.task.lifecycle, 'ended')
  assert.equal(ended.task.controlledBy, undefined)
  assert.equal(events.at(-1).type, 'state')
  assert.equal(events.at(-1).lifecycle, 'ended')
  assert.equal((await service.handle(request('status', { taskId: launched.taskId }))).task.controlledBy, undefined)
})

test('ending a session whose launch is still in flight settles instead of failing', async t => {
  let release
  let disposed = false
  const adapter = {
    async createSession() {
      await new Promise(resolve => { release = resolve })
      return { isStreaming: false, async prompt() { return { text: '', stopReason: undefined } }, async abort() {}, dispose() { disposed = true }, history() { return { entries: [], boundary: 0, continuation: null } } }
    },
  }
  const f = await fixture(t)
  await f.service.close()
  const service = await createTaskService({ ...f.config, idleMs: 60_000 }, adapter)
  t.after(() => service.close())
  const launched = start(f.root)
  assert.equal((await service.handle(launched)).task.lifecycle, 'launching')
  const ended = await service.handle(request('end', { taskId: launched.taskId }))
  assert.equal(ended.ok, true)
  assert.equal(ended.task.lifecycle, 'ended')
  assert.equal(ended.task.state, 'cancelled')
  release()
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(disposed, true)
  assert.equal((await service.handle(request('status', { taskId: launched.taskId }))).task.activity, undefined)
})

test('held attach socket accepts further correlated commands and streams events until disconnect', { skip: process.platform === 'win32' ? 'Unix Hosted Pi server fixture; Windows agent clients run separately' : false }, async t => {
  const { serveTasks } = await import('../src/task-protocol.mjs')
  const { connect } = await import('node:net')
  const dir = await mkdtemp(join(tmpdir(), 'hosted-socket-'))
  const socketPath = join(dir, 'run', 'host.sock')
  let context
  const server = await serveTasks(socketPath, async (record, nextContext) => {
    context = nextContext
    return { version: 1, requestId: record.requestId, ok: true, command: record.command }
  })
  t.after(async () => { await server.close(); await rm(dir, { recursive: true, force: true }) })
  const socket = connect(socketPath)
  t.after(() => socket.destroy())
  let pending = ''
  const records = []
  socket.setEncoding('utf8')
  socket.on('data', chunk => { pending += chunk; const lines = pending.split('\n'); pending = lines.pop() ?? ''; records.push(...lines.filter(Boolean).map(JSON.parse)) })
  await new Promise(resolve => socket.once('connect', resolve))
  socket.write(JSON.stringify(request('attach', { taskId: randomUUID(), console: { machineName: 'Mac', sessionId: 'console' } })) + '\n')
  while (!records.some(record => record.command === 'attach')) await new Promise(resolve => setImmediate(resolve))
  assert.equal(socket.destroyed, false)
  const status = request('status', { taskId: randomUUID() })
  socket.write(JSON.stringify(status) + '\n')
  while (!records.some(record => record.requestId === status.requestId)) await new Promise(resolve => setImmediate(resolve))
  context.send({ version: 1, type: 'event', position: 3, entry: { kind: 'assistant', text: 'live' } })
  while (!records.some(record => record.type === 'event')) await new Promise(resolve => setImmediate(resolve))
  assert.equal(records.at(-1).position, 3)
})

test('real persisted history uses physical log positions, skips non-message entries and pages explicitly', async t => {
  const { readHostedHistory } = await import('../src/task-agent.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'hosted-history-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'session.jsonl')
  const header = { type: 'session', version: 3, id: randomUUID(), timestamp: '2026-01-01T00:00:00.000Z', cwd: dir }
  const user = { type: 'message', id: 'u', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: 1 } }
  const model = { type: 'model_change', id: 'm', parentId: 'u', timestamp: '2026-01-01T00:00:02.000Z', provider: 'p', modelId: 'm' }
  const assistant = { type: 'message', id: 'a', parentId: 'm', timestamp: '2026-01-01T00:00:03.000Z', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'reason' }, { type: 'text', text: 'answer' }], stopReason: 'stop', timestamp: 2 } }
  await writeFile(file, [header, user, model, assistant].map(JSON.stringify).join('\n') + '\n{"type":"message"')
  const first = readHostedHistory(file, 0, 1)
  assert.equal(first.boundary, 3)
  assert.equal(first.events[0].position, 1)
  assert.equal(first.events[0].events[0].kind, 'user')
  assert.equal(first.continuation, 1)
  const second = readHostedHistory(file, first.continuation, 10)
  assert.deepEqual(second.events.map(item => item.position), [3])
  assert.deepEqual(second.events[0].events.map(event => event.kind), ['thinking', 'assistant'])
  assert.equal(second.continuation, null)
})

test('atomic task records remain readable after replacement on the current host', async t => {
  const { atomicRecord } = await import('../src/task-store.mjs')
  const root = await mkdtemp(join(tmpdir(), 'bot-atomic-record-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'record.json')
  await atomicRecord(file, { identity: 'same-task', state: 'pending' })
  await atomicRecord(file, { identity: 'same-task', state: 'settled' })
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { identity: 'same-task', state: 'settled' })
})

test('a remote follow-up refuses a stale Hosted Pi turn before admitting a mutation', async t => {
  const { adapter, f, service, launched: initial } = await streamingFixture(t)
  adapter.sessions[0].release();const original=await waitState(service,initial.taskId,'settled')
  assert.equal((await service.handle(request('prompt',{taskId:initial.taskId,project:f.root,mutationId:randomUUID(),prompt:'new owner turn'}))).ok,true)
  await waitState(service,initial.taskId,'settled')
  const before=adapter.sessions[0].prompts.length
  const stale=await service.handle(request('prompt',{taskId:initial.taskId,project:f.root,mutationId:randomUUID(),prompt:'late follow-up',expectedRevision:original.revision}))
  assert.equal(stale.ok,false);assert.match(stale.error,/Task revision/);assert.equal(adapter.sessions[0].prompts.length,before)
})

async function originalSessionFixture(t,reason='idle_expired') {
 const f=await fixture(t);await f.service.close()
 const stateDir=await realpath(f.config.stateDir),taskId=randomUUID(),sessionId=randomUUID(),sessionDir=join(stateDir,'sessions',taskId)
 await mkdir(sessionDir,{recursive:true,mode:0o700})
 const sessionFile=join(sessionDir,`2026-01-01T00-00-00-000Z_${sessionId}.jsonl`),prefix=JSON.stringify({type:'session',version:3,id:sessionId,cwd:f.root,timestamp:'2026-01-01T00:00:00.000Z'})+'\n'
 await writeFile(sessionFile,prefix,{mode:0o600})
 const task=receipt(f.root,{taskId,sessionFile,state:reason==='host_restart'?'interrupted':'finished',lifecycle:reason==='host_restart'?'interrupted':'ended',turnOutcome:'finished',endedReason:reason,response:'original answer',lastTurnId:randomUUID()})
 await writeFile(join(stateDir,taskId+'.json'),JSON.stringify(task),{mode:0o600})
 return {...f,config:{...f.config,stateDir},task,sessionFile,prefix}
}

test('new owner prompt restores only the expired original task and never replays its old prompt',async t=>{
 const f=await originalSessionFixture(t);const calls=[]
 const service=await createTaskService(f.config,{createSession:async input=>{calls.push(input);return {sessionFile:f.sessionFile,isStreaming:false,prompt:async text=>{calls.push(text);return {text:'new answer',stopReason:'stop'}},dispose(){},abort:async()=>{}}}});t.after(()=>service.close())
 const before=(await service.handle(request('status',{taskId:f.task.taskId}))).task
 assert.equal(calls.length,0)
 const req=request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'new owner instruction',expectedRevision:before.revision,mutationId:randomUUID()})
 const accepted=await service.handle(req);assert.equal(accepted.ok,true,accepted.error);assert.equal(accepted.task.lifecycle,'launching')
 const done=await waitState(service,f.task.taskId,'settled');assert.equal(done.taskId,f.task.taskId);assert.equal(done.sessionFile,f.sessionFile)
 assert.equal(calls[0].resume,true);assert.equal(calls[0].task.sessionFile,f.sessionFile);assert.equal(calls[1],'new owner instruction');assert.equal(calls.length,2)
 assert.equal((await service.handle(req)).duplicate,true);assert.equal(calls.length,2);assert.equal(await readFile(f.sessionFile,'utf8'),f.prefix)
})

test('eviction and restart restore only after a new prompt; explicit end never restores',async t=>{
 for(const reason of ['evicted','host_restart','explicit']) {
  const f=await originalSessionFixture(t,reason),seen=[]
  const service=await createTaskService(f.config,{createSession:async input=>{seen.push(input);return {sessionFile:f.sessionFile,prompt:async text=>{seen.push(text);return {text:'done',stopReason:'stop'}},dispose(){},abort:async()=>{}}}});t.after(()=>service.close())
  assert.equal(seen.length,0)
  const result=await service.handle(request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'new only',mutationId:randomUUID()}))
  assert.equal(result.ok,reason!=='explicit');if(result.ok){await waitState(service,f.task.taskId,'settled');assert.equal(seen[1],'new only')}else assert.equal(seen.length,0)
 }
})

test('unsafe, missing, wrong-project or stale original session refuses before admission and provider creation',async t=>{
 for(const kind of ['missing','header','project','version','bom','alias','hardlink','mode','revision','mutation']) {
  if(process.platform==='win32' && ['alias','hardlink','mode'].includes(kind))continue
  const f=await originalSessionFixture(t);let providers=0
  if(kind==='missing')await rm(f.sessionFile)
  if(kind==='bom')await writeFile(f.sessionFile,'\ufeff'+f.prefix)
  if(['header','project','version'].includes(kind)){const header=JSON.parse(f.prefix);if(kind==='header')header.id=randomUUID();if(kind==='project')header.cwd=f.root+'/other';if(kind==='version')header.version=2;await writeFile(f.sessionFile,JSON.stringify(header)+'\n')}
  if(kind==='alias'){const backup=f.sessionFile+'.original';await writeFile(backup,f.prefix,{mode:0o600});await rm(f.sessionFile);await symlink(backup,f.sessionFile)}
  if(kind==='hardlink')await link(f.sessionFile,f.sessionFile+'.other')
  if(kind==='mode')await chmod(f.sessionFile,0o666)
  const service=await createTaskService(f.config,{createSession:async()=>{providers++;throw Error('must not open')}});t.after(()=>service.close())
  const before=await readFile(join(f.config.stateDir,f.task.taskId+'.json'),'utf8'),result=await service.handle(request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'new',...(kind==='mutation'?{}:{mutationId:randomUUID()}),...(kind==='revision'?{expectedRevision:'0'.repeat(64)}:{})}))
  assert.equal(result.ok,false,kind);assert.equal(providers,0,kind);assert.equal(await readFile(join(f.config.stateDir,f.task.taskId+'.json'),'utf8'),before,kind)
  assert.deepEqual(await readdir(join(f.config.stateDir,'mutations')),[],kind)
 }
})

test('a pending reopen reports launching, rejects overlaps, and end fences its late callback',async t=>{
 const f=await originalSessionFixture(t);let finish,opened,disposed=0,prompts=0
 const ready=new Promise(resolve=>{opened=resolve})
 const service=await createTaskService(f.config,{createSession:async()=>{opened();await new Promise(resolve=>{finish=resolve});return {sessionFile:f.sessionFile,prompt:async()=>{prompts++;return {text:'bad',stopReason:'stop'}},dispose(){disposed++},abort:async()=>{}}}});t.after(()=>service.close())
 const accepted=await service.handle(request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'new',mutationId:randomUUID()}));assert.equal(accepted.task.lifecycle,'launching');await ready
 assert.match((await service.handle(request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'second',mutationId:randomUUID()}))).error,/正在启动/)
 assert.equal((await service.handle(start(f.root))).ok,false)
 assert.equal((await service.handle(request('end',{project:f.root,taskId:f.task.taskId,mutationId:randomUUID()}))).ok,true)
 finish();await service.close();assert.equal(prompts,0);assert.equal(disposed,1)
 const record=JSON.parse(await readFile(join(f.config.stateDir,f.task.taskId+'.json'),'utf8'));assert.equal(record.endedReason,'explicit');assert.equal(record.sessionFile,f.sessionFile);assert.equal(record.state,f.task.state);assert.equal(record.turnOutcome,f.task.turnOutcome);assert.equal(record.response,f.task.response);assert.equal(record.lastTurnId,f.task.lastTurnId)
})

test('reopen failure releases its slot and preserves the original identity and bytes',async t=>{
 const f=await originalSessionFixture(t);let opens=0
 const service=await createTaskService(f.config,{createSession:async()=>{opens++;throw Error('synthetic reopen failure')}});t.after(()=>service.close())
 const req=request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'new',mutationId:randomUUID()});assert.equal((await service.handle(req)).ok,true)
 const failed=await waitState(service,f.task.taskId,f.task.state);assert.equal(failed.turnOutcome,f.task.turnOutcome);assert.equal(failed.response,f.task.response);assert.equal(failed.lastTurnId,f.task.lastTurnId);assert.equal(failed.lifecycle,'ended');assert.equal(failed.endedReason,'idle_expired');assert.equal(failed.sessionFile,f.sessionFile);assert.equal(await readFile(f.sessionFile,'utf8'),f.prefix)
 await service.handle(req);assert.equal(opens,1);assert.equal((await service.handle(start(f.root))).ok,true)
})


test('explicit end closes even an already expired original session to future prompts',async t=>{
 const f=await originalSessionFixture(t);let opens=0
 const service=await createTaskService(f.config,{createSession:async()=>{opens++;throw Error('must not open')}});t.after(()=>service.close())
 assert.equal((await service.handle(request('end',{project:f.root,taskId:f.task.taskId,mutationId:randomUUID()}))).task.endedReason,'explicit')
 assert.equal((await service.handle(request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'new',mutationId:randomUUID()}))).ok,false);assert.equal(opens,0)
 assert.equal(await readFile(f.sessionFile,'utf8'),f.prefix)
})


test('cancelled reopen holds its project and host slot until its initializer exits',async t=>{
 const f=await originalSessionFixture(t);let release,opened,prompts=0,disposed=0,closed;const ready=new Promise(resolve=>{opened=resolve}),disposedReady=new Promise(resolve=>{closed=resolve})
 const service=await createTaskService(f.config,{createSession:async()=>{opened();if(!disposed)await new Promise(resolve=>{release=resolve});return {sessionFile:f.sessionFile,prompt:async()=>{prompts++;return {text:'bad',stopReason:'stop'}},dispose(){disposed++;closed()},abort:async()=>{}}}});t.after(()=>service.close())
 assert.equal((await service.handle(request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'new',mutationId:randomUUID()}))).ok,true);await ready
 const cancelled=await service.handle(request('cancel',{project:f.root,taskId:f.task.taskId,mutationId:randomUUID()}));assert.equal(cancelled.ok,true)
 assert.equal((await service.handle(start(f.root))).ok,false)
 assert.equal((await service.handle(request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'another',mutationId:randomUUID()}))).ok,false)
 release();await disposedReady;await service.handle(request('status',{taskId:f.task.taskId}));assert.equal(prompts,0);assert.equal(disposed,1);assert.equal(cancelled.task.state,f.task.state);assert.equal(cancelled.task.turnOutcome,f.task.turnOutcome);assert.equal(cancelled.task.response,f.task.response);assert.equal(cancelled.task.lastTurnId,f.task.lastTurnId)
 assert.equal((await service.handle(request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'fresh after disposal',mutationId:randomUUID()}))).ok,true);await waitState(service,f.task.taskId,'settled');assert.equal(prompts,1);assert.equal(await readFile(f.sessionFile,'utf8'),f.prefix)
})


test('actual launch and restored fast turns notify once without observing working', async t => {
 for (const restored of [false,true]) for (const ingress of ['event','poll']) for(const terminal of ['settled','ended','host_restart']) {
  const f = restored ? await originalSessionFixture(t) : await fixture(t)
  await f.service.close()
  const adapter = { createSession: async () => ({
   ...(restored ? { sessionFile:f.sessionFile } : {}), prompt:async()=>({text:'same result',stopReason:'stop'}), dispose(){}, abort:async()=>{}
  }) }; let service = await createTaskService(f.config,adapter); t.after(()=>service.close())
  let clock=Date.now()
  const config={version:1,pollMs:60000,maxAgeMs:86400000,cooldownMs:3600000,quietHours:{start:'22:00',end:'08:00',timeZone:'UTC'},rules:[{id:'coding-complete',delivery:'immediate',urgent:true,advice:'View the completed turn.',coding:{target:'cm5',project:f.root}}],suppressed:[],snoozed:{}}
  const generations=[]
  const options={config,now:()=>clock,read:async()=>null,publish(){},save:async()=>{},
   generate(input){generations.push(input);return suggestForOwner(input)},
   codingList:async()=>(await service.handle(request('list'))).tasks,codingStatus:async identity=>(await service.handle(request('status',{taskId:identity.taskId}))).task}
  const watch=new ProactiveWatch(options);t.after(()=>watch.close())
  const accepted=await service.handle(restored ? request('prompt',{project:f.root,taskId:f.task.taskId,prompt:'new owner instruction',mutationId:randomUUID()}) : start(f.root))
  assert.equal(accepted.ok,true,accepted.error);assert.equal(accepted.task.lifecycle,'launching')
  // The actual launch response, rather than a fabricated live/working snapshot, establishes the baseline.
  if(ingress==='event')watch.observeTask('cm5',accepted.task)
  else { const status=watch.codingStatus;watch.codingStatus=async()=>accepted.task;await watch.tick();watch.codingStatus=status }
  const done=await waitState(service,accepted.task.taskId,'settled')
  if(terminal==='ended'){
   clock=Date.now();await watch.tick();assert.equal(watch.list().length,1,'the model selected the observed terminal turn')
   assert.equal((await service.handle(request('end',{taskId:done.taskId,mutationId:randomUUID()}))).ok,true)
  }
  if(terminal==='host_restart'){await service.close();service=await createTaskService(f.config,adapter);assert.equal((await service.handle(request('status',{taskId:done.taskId}))).task.endedReason,'host_restart')}
  clock=Date.now()
  await watch.tick();assert.equal(watch.list().length,1,`${restored}:${ingress}`)
  assert.match(done.lastTurnId,/^[0-9a-f-]{36}$/);assert.equal(done.currentTurnId,undefined)
  assert.equal(JSON.parse(await readFile(join(f.config.stateDir,done.taskId+'.json'),'utf8')).lastTurnId,done.lastTurnId)
  assert.equal(generations.length,1)
  assert.equal(generations[0].topics[0].intentPreview,true)
  assert.equal(generations[0].topics[0].ownerConditionMet,true)
  const payload=JSON.stringify(generations[0])
  for(const secret of [done.taskId,done.lastTurnId,f.root,'new owner instruction','same result'])assert.equal(payload.includes(secret),false)
  const proposal=watch.list()[0]
  assert.equal(proposal.action,null)
  assert.equal(proposal.status,'pending')
  assert.ok(proposal.evidence.some(e=>e.field==='turnOutcome'&&e.value==='finished'))
  await watch.presented([proposal.id]);await watch.respond(proposal.id,'ignore')
  clock+=3600001
  watch.observeTask('cm5',accepted.task);await watch.tick()
  assert.equal(watch.list().filter(p=>p.status==='pending').length,0,'a stale launch receipt cannot announce the same terminal turn twice')
  const historical=new ProactiveWatch(options);t.after(()=>historical.close());await historical.tick()
  assert.deepEqual(historical.list(),[],'a historical terminal identity alone is not a completion transition')
  assert.equal(generations.length,1)
  if(restored && terminal!=='ended'){
   const reader=await createRemotePiReader({link:{stop(){}},backfill:async()=>null,targets:[{id:'cm5',roots:[f.root]}],request:async(_target,payload)=>service.handle(request(payload.command,{...payload,...(payload.command==='prompt'?{mutationId:randomUUID()}:{})}))});t.after(()=>reader.close())
   const source=(await reader.read('hosted:0')).records.find(record=>record.taskId===done.taskId)
   // Both real prompt surfaces bypass the agent's observeTask wrapper.
   const again=terminal==='host_restart'
    ? await reader.followup(source,{sourceRevision:source.revision,prompt:'another owner instruction'})
    : await service.handle(request('prompt',{taskId:done.taskId,project:f.root,prompt:'another owner instruction',mutationId:randomUUID()}))
   assert.equal(again.ok,true,again.error)
   const next=await waitState(service,done.taskId,'settled');assert.notEqual(next.lastTurnId,done.lastTurnId)
   await watch.tick();assert.equal(watch.list().filter(p=>p.status==='pending').length,1,'a distinct real turn can notify again without a wrapped launch receipt')
   await historical.tick();assert.equal(historical.list().length,1,'an observed historical identity is a baseline for a later real turn')
  }
 }
})


test('explicit Hosted replies use actual status revisions and daemon CAS after list previews',async t=>{
 for(const drift of [false,true])await t.test(drift?'status changes before dispatch':'same original session',async t=>{
  const f=await fixture(t);await f.service.close();const prompts=[]
  const service=await createTaskService(f.config,{createSession:async()=>({prompt:async text=>{prompts.push(text);return {text:'Hosted result',stopReason:'stop'}},dispose(){},abort:async()=>{}})})
  t.after(()=>service.close())
  const started=await service.handle(start(f.root));assert.equal(started.ok,true,started.error)
  const original=await waitState(service,started.task.taskId,'settled')
  let statusRevision,previewChecked=false,sentRevision
  const reader=await createRemotePiReader({targets:[{id:'cm5',roots:[f.root]}],link:{stop(){}},backfill:async()=>null,request:async(_target,payload)=>{
   if(payload.command==='prompt'){
    sentRevision=payload.expectedRevision
    if(drift){assert.equal((await service.handle(request('prompt',{project:f.root,taskId:original.taskId,prompt:'Different owner operation',mutationId:randomUUID()}))).ok,true);await waitState(service,original.taskId,'settled')}
   }
   const result=await service.handle(request(payload.command,{...payload,...(payload.command==='prompt'?{mutationId:randomUUID()}:{})}))
   if(payload.command==='list'){assert.equal(result.tasks[0].revision,undefined);assert.equal(result.tasks[0].response,undefined);previewChecked=true}
   if(payload.command==='status')statusRevision=result.task.revision
   return result
  }})
  t.after(()=>reader.close())
  const source=(await reader.read('hosted:0')).records[0],immutable=structuredClone(source)
  const result=await reader.followup(source,{sourceRevision:source.revision,prompt:'Continue original Hosted session'},undefined,{explicitReply:true})
  assert.equal(previewChecked,true);assert.equal(sentRevision,statusRevision);assert.match(sentRevision,/^[a-f0-9]{64}$/);assert.deepEqual(source,immutable)
  if(drift){assert.equal(result.ok,false);assert.match(result.error,/Task revision/);assert.equal(prompts.includes('Continue original Hosted session'),false)}
  else {assert.equal(result.ok,true,result.error);await waitState(service,original.taskId,'settled');assert.equal(prompts.filter(text=>text==='Continue original Hosted session').length,1)}
 })
})

test('a read-only socket observer receives only a durably completed turn without claiming Console ownership', {timeout:5000}, async t=>{
 const {serveTasks,streamTaskCompletions}=await import('../src/task-protocol.mjs')
 let finish;const f=await fixture(t,async({signal})=>new Promise(resolve=>{finish=resolve;signal.addEventListener('abort',()=>resolve({text:'cancelled',stopReason:'aborted'}),{once:true})}))
 const server=await serveTasks(f.config.socketPath,(r,c)=>f.service.handle(r,c),id=>f.service.disconnect(id))
 t.after(()=>server.close());const controller=new AbortController(),frames=[]
 const watched=streamTaskCompletions(f.config.socketPath,request('subscribe_completions',{projects:[f.root]}),frame=>frames.push(frame),controller.signal)
 t.after(async()=>{controller.abort();await watched.catch(()=>{})})
 for(let n=0;n<100&&!frames.length;n++)await new Promise(resolve=>setTimeout(resolve,5))
 assert.equal(frames[0]?.subscription,'completions')
 const launched=await f.service.handle(start(f.root));assert.equal(launched.ok,true)
 for(let n=0;n<100&&!finish;n++)await new Promise(resolve=>setTimeout(resolve,5))
 assert.equal(frames.length,1,'running is not a completion event')
 finish({text:'Final owned result',stopReason:'stop'});const task=await settled(f.service,launched.task.taskId)
 for(let n=0;n<100&&frames.length<2;n++)await new Promise(resolve=>setTimeout(resolve,5))
 assert.equal(frames.length,2);assert.equal(frames[1].type,'completion');assert.equal(frames[1].lastTurnId,task.lastTurnId)
 const disk=JSON.parse(await readFile(join(f.config.stateDir,task.taskId+'.json'),'utf8'))
 assert.equal(disk.lastTurnId,frames[1].lastTurnId);assert.equal(disk.currentTurnId,undefined)
 assert.equal(JSON.stringify(frames).includes('Final owned result'),false);assert.equal(task.controlledBy,undefined)
 controller.abort();await watched
})


test('configured completion travels through the actual CLI subscription without stealing a Console', {timeout:7000}, async t=>{
 const {serveTasks}=await import('../src/task-protocol.mjs')
 const {watchTaskCompletions}=await import('../src/task-client.mjs')
 const {nodeExecutable}=await import('./helpers/node-executable.mjs')
 const dir=await realpath(await mkdtemp(join(tmpdir(),'odk-terminal-stream-'))),root=join(dir,'project')
 await mkdir(root);const config={roots:[root],stateDir:join(dir,'state'),socketPath:join(dir,'socket','tasks.sock')}
 const adapter=persistentAdapter(),service=await createTaskService(config,adapter)
 const server=await serveTasks(config.socketPath,(r,c)=>service.handle(r,c),id=>service.disconnect(id))
 let subscription
 t.after(async()=>{await subscription?.close();await server.close();await service.close();await rm(dir,{recursive:true,force:true})})
 const configFile=join(dir,'config.json');await writeFile(configFile,JSON.stringify(config),{mode:0o600})
 const helper=join(dir,'helper');await writeFile(helper,`#!/usr/bin/env node
process.getBuiltinModule("node:module").registerHooks({ load(url, context, next) {
  if (url.endsWith('/personal-config.mjs') || url.endsWith('/reviewed-capabilities.mjs')) throw Error('Resident modules unavailable')
  return next(url, context)
} })
process.env.ODK_TASK_CONFIG=${JSON.stringify(configFile)};import(${JSON.stringify(new URL('../src/task-cli.mjs',import.meta.url).href)});`,{mode:0o700})
 const first=Promise.withResolvers(),completed=Promise.withResolvers()
 let hints=0
 subscription=watchTaskCompletions({id:'cm5',executable:await nodeExecutable(t,helper),roots:[root]},{
   onCompletion:hint=>{hints++; if(hint)completed.resolve(hint);else first.resolve()},
   onState:state=>{if(state==='unavailable')first.reject(Error('Hosted Pi subscriber unavailable'))}
 })
 await first.promise
 assert.equal(hints,1,'subscription acknowledgement requests one catchup')
 const launched=await service.handle(start(root));assert.equal(launched.ok,true)
 await waitState(service,launched.task.taskId,'running')
 for(let n=0;n<100&&!adapter.sessions[0]?.isStreaming;n++)await new Promise(resolve=>setTimeout(resolve,5))
 const owner={machineName:'owned-console',sessionId:'owned-console-session'}
 const attached=await service.handle(request('attach',{project:root,taskId:launched.task.taskId,console:owner}),{connectionId:'exclusive-console',send:()=>{}})
 assert.equal(attached.ok,true);assert.equal(hints,1)
 adapter.sessions[0].release();const task=await waitState(service,launched.task.taskId,'settled')
 assert.equal((await completed.promise).taskId,task.taskId)
 assert.equal(hints,2);assert.deepEqual(task.controlledBy,owner)
 await subscription.close()
 const after=(await service.handle(request('status',{taskId:task.taskId}))).task
 assert.deepEqual(after.controlledBy,owner,'observer disconnect does not detach the Console')
})


test('a completion subscription rejects subsequent mutation frames and scopes roots before registration', {timeout:4000},async t=>{
 const {serveTasks}=await import('../src/task-protocol.mjs');const {createConnection}=await import('node:net');const {once}=await import('node:events')
 const f=await fixture(t),server=await serveTasks(f.config.socketPath,(r,c)=>f.service.handle(r,c),id=>f.service.disconnect(id))
 t.after(()=>server.close())
 const refused=await f.service.handle(request('subscribe_completions',{projects:[join(f.dir,'outside')]}),{connectionId:'outside',send:()=>{}})
 assert.equal(refused.ok,false)
 const socket=createConnection(f.config.socketPath);t.after(()=>socket.destroy());await once(socket,'connect');socket.resume()
 const closed=once(socket,'close')
 socket.write(JSON.stringify(request('subscribe_completions',{projects:[f.root]}))+'\n'+JSON.stringify(start(f.root))+'\n')
 await closed
 assert.equal((await f.service.handle(request('list',{project:f.root}))).tasks.length,0)
})


test('actual completion CLI exits and disconnects when its idle stdout consumer closes', {timeout:4000},async t=>{
 const {spawn}=await import('node:child_process'),{openSync,closeSync}=await import('node:fs'),{once}=await import('node:events')
 const {serveTasks,readFrame}=await import('../src/task-protocol.mjs')
 const f=await fixture(t);let disconnected=0
 const server=await serveTasks(f.config.socketPath,(r,c)=>f.service.handle(r,c),async id=>{disconnected++;await f.service.disconnect(id)})
 let child
 t.after(async()=>{if(child?.exitCode===null&&child?.signalCode===null){child.kill('SIGKILL');await once(child,'close')}await server.close()})
 const config=join(f.dir,'watch-config.json'),input=join(f.dir,'watch-request.json')
 await writeFile(config,JSON.stringify(f.config),{mode:0o600})
 await writeFile(input,JSON.stringify(request('subscribe_completions',{projects:[f.root]}))+'\n',{mode:0o600})
 // Scale only the production transport heartbeat in this child, preserving the exact CLI and IPC path.
 const prelude=`const interval=globalThis.setInterval;globalThis.setInterval=(fn,ms,...args)=>interval(fn,ms===15000?20:ms,...args);import(${JSON.stringify(new URL('../src/task-cli.mjs',import.meta.url).href)});`
 const fd=openSync(input,'r')
 child=spawn(process.execPath,['--input-type=module','-e',prelude],{stdio:[fd,'pipe','pipe'],env:{PATH:process.env.PATH,HOME:f.dir,ODK_TASK_CONFIG:config}});closeSync(fd)
 let diagnostics='';child.stderr.on('data',chunk=>{diagnostics=(diagnostics+chunk).slice(0,4096)})
 let ack
 try{ack=await readFrame(child.stdout,4096,2000)}catch(error){throw Error(error.message+'; synthetic CLI stderr: '+diagnostics)}
 assert.equal(ack.subscription,'completions')
 const closed=once(child,'close');child.stdout.destroy()
 let timer
 const exit=await Promise.race([closed.then(result=>result),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),500)})]).finally(()=>clearTimeout(timer))
 assert.notEqual(exit,null,'idle helper must detect lost stdout without another completion')
 assert.equal(exit[0],0)
 for(let n=0;n<50&&!disconnected;n++)await new Promise(resolve=>setTimeout(resolve,5))
 assert.equal(disconnected,1)
})
