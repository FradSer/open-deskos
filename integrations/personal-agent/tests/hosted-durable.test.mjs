import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, readFile, mkdir, rename, stat, truncate } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { openDurableRuntime } from '../src/durable-runtime.mjs'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import { createHostedSession, readHostedHistory } from '../src/task-agent.mjs'
import { assistant, fixtureModel, offlineRuntime, until } from './helpers/pi-fixture.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'

function texts(context) {
  return context.messages.filter(message => message.role === 'user').map(message => typeof message.content === 'string' ? message.content : message.content.map(part => part.text).join(''))
}

async function worker(t, reply) {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'hosted-durable-')))
  t.after(() => rm(project, { recursive: true, force: true }))
  await isolateAgentDirectory(t, project)
  const sessionDir = join(project, 'sessions', randomUUID())
  await mkdir(sessionDir, { recursive: true, mode: 0o700 })
  const seen = [], events = []
  const dependencies = { createRuntime: async () => offlineRuntime(async context => {
    seen.push(texts(context))
    return reply(context, seen.length)
  }) }
  const open = async sessionFile => {
    const hosted = await createHostedSession({ task: { project, sessionFile }, sessionDir, model: 'offline-fixture/fixture',
      resume: !!sessionFile, onEvent: event => events.push(event) }, dependencies)
    t.after(() => hosted.dispose())
    return hosted
  }
  return { project, sessionDir, seen, events, open }
}

test('Hosted Pi disposes its provider once on close and on failed startup', async t => {
  const { project, sessionDir } = await worker(t, () => assistant('Unused'))
  const disposed = []
  const start = (id, valid) => createHostedSession({ task: { project }, sessionDir, model: 'offline-fixture/fixture' }, {
    createRuntime: async () => ({
      ...offlineRuntime(() => assistant('ok')),
      getModel: () => valid ? fixtureModel : undefined,
      async dispose() { disposed.push(id) },
    }),
  })
  const session = await start('live', true)
  assert.equal((await session.prompt('ready')).text, 'ok')
  assert.deepEqual(disposed, [])
  await Promise.all([session.dispose(), session.dispose()])
  await assert.rejects(start('failed', false), /未找到配置的模型/)
  assert.deepEqual(disposed, ['live', 'failed'])
})

test('Hosted Pi commits one Durable submission per owner turn and refuses a missing journal', async t => {
  const { open, events, seen, sessionDir } = await worker(t, (_, call) => assistant('answer ' + call))
  const first = await open()
  const requestId = randomUUID()
  assert.deepEqual(await first.prompt('original', { requestId }), { text: 'answer 1', stopReason: 'stop' })
  const { sessionFile } = first
  const before = await readFile(sessionFile)
  const header = JSON.parse(before.toString().split('\n')[0])
  const directory = join(sessionDir, header.id + '.durable')
  assert.match(await readFile(join(directory, 'main.jsonl'), 'utf8'), new RegExp(requestId))
  assert.deepEqual(first.history(0).events, events)
  assert.deepEqual(readHostedHistory(sessionFile).events, events)
  await first.dispose()
  const next = await open(sessionFile)
  assert.equal(seen.length, 1)
  assert.equal(next.sessionFile, sessionFile)
  assert.deepEqual(await next.prompt('next'), { text: 'answer 2', stopReason: 'stop' })
  await next.dispose()
  assert.deepEqual(seen, [['original'], ['original', 'next']])
  assert.deepEqual(readHostedHistory(sessionFile).events, events)
  assert.ok((await readFile(sessionFile)).subarray(0, before.length).equals(before))
  await rename(directory, directory + '.moved')
  await assert.rejects(open(sessionFile), /原会话/)
  await assert.rejects(stat(directory), { code: 'ENOENT' })
  assert.equal(seen.length, 2)
})

test('Hosted delivery joins the current run and the next run without resolving the owner turn early', async t => {
  const release = Promise.withResolvers(), finish = Promise.withResolvers()
  const { open, seen } = await worker(t, async (_, call) => {
    if (call === 1) {
      await release.promise
      return assistant([{ type: 'toolCall', id: 'inspect', name: 'codemode', arguments: { code: 'text("first")' } }], 'toolUse')
    }
    if (call === 3) await finish.promise
    return assistant('answer ' + call)
  })
  const session = await open()
  const turn = session.prompt('start')
  await until(() => seen.length === 1, 'The first request did not start')
  await session.deliver('steer', 'steer')
  await session.deliver('later', 'followUp')
  release.resolve()
  await until(() => seen.length === 3, 'The follow-up did not start')
  assert.equal(session.isStreaming, true)
  finish.resolve()
  assert.deepEqual(await turn, { text: 'answer 3', stopReason: 'stop' })
  assert.deepEqual(seen, [['start'], ['start', 'steer'], ['start', 'steer', 'later']])
  await assert.rejects(session.deliver('orphan', 'steer'))
  assert.equal(seen.length, 3)
})

test('the legacy branch imports only once and cannot execute a pending tool', async t => {
  const { open, seen, project, sessionDir } = await worker(t, () => assistant('current reply'))
  const manager = SessionManager.create(project, sessionDir)
  manager.appendMessage({ role: 'user', content: 'prior request', timestamp: 1 })
  const leaf = manager.appendMessage(assistant('prior reply'))
  manager.appendMessage({ role: 'user', content: 'abandoned', timestamp: 2 })
  manager.branch(leaf)
  manager.appendMessage(assistant([{ type: 'toolCall', id: 'old', name: 'write', arguments: {
    path: 'must-not-exist', content: 'never execute',
  } }], 'toolUse'))
  const sessionFile = manager.getSessionFile()
  const before = await readFile(sessionFile), old = readHostedHistory(sessionFile)
  for (const prompt of ['one', 'two']) {
    const session = await open(sessionFile)
    await session.prompt(prompt)
    await session.dispose()
  }
  await assert.rejects(stat(join(project, 'must-not-exist')), { code: 'ENOENT' })
  assert.deepEqual(seen, [['prior request', 'one'], ['prior request', 'one', 'two']])
  assert.ok((await readFile(sessionFile)).subarray(0, before.length).equals(before))
  assert.deepEqual(readHostedHistory(sessionFile, 0, old.boundary).events, old.events)
  const directory = join(sessionDir, manager.getSessionId() + '.durable')
  await rename(directory, directory + '.moved')
  await assert.rejects(open(sessionFile), /原会话/)
  await assert.rejects(stat(directory), { code: 'ENOENT' })
})

test('reopen withdraws unstarted and queued work and recovers a torn Console projection', async t => {
  const { open, sessionDir, seen, project } = await worker(t, () => assistant('current result'))
  const first = await open()
  await first.prompt('first')
  await first.dispose()
  const { sessionFile } = first
  const content = await readFile(sessionFile)
  const original = readHostedHistory(sessionFile)
  const { id } = JSON.parse(content.toString().split('\n')[0])
  const directory = join(sessionDir, id + '.durable')
  await truncate(sessionFile, content.length - 4)

  // Persist the admissions, without ever enabling scheduling. These are the
  // records a host crash can leave after accepting, but before dispatching.
  const runtime = await openDurableRuntime({ directory, models: offlineRuntime(() => assert.fail('Unexpected model call')),
    cwd: project, model: { provider: fixtureModel.provider, modelId: fixtureModel.id } })
  const admit = (text, whenBusy) => runtime.conversation.commit(tx =>
    runtime.conversation.admit(tx, { type: 'input', content: text, requestId: randomUUID(), whenBusy }), BACKGROUND_CONTEXT)
  await admit('interrupted', 'reject')
  await admit('withdraw me', 'followUp')
  await runtime.close()
  const session = await open(sessionFile)
  assert.equal(seen.length, 1)
  assert.deepEqual(session.history(0, original.boundary).events, original.events)
  assert.deepEqual(readHostedHistory(sessionFile, 0, original.boundary).events, original.events)
  await session.prompt('new request')
  assert.equal(seen.length, 2, 'Only the new request can call the provider')
  assert.equal(seen[1].at(-1), 'new request')
  assert.ok(!seen[1].includes('withdraw me'))
  await session.dispose()
})

test('native read, write, edit and shell tools use the admitted project in Code Mode', async t => {
  const { open, project } = await worker(t, (context, call) => {
    if (call === 1) return assistant([{ type: 'toolCall', id: 'native-tools', name: 'codemode', arguments: {
      code: [
        'await tools.write({path:"probe.txt",content:"initial"});',
        'await tools.edit({path:"probe.txt",edits:[{oldText:"initial",newText:"updated"}]});',
        'text(await tools.read({path:"probe.txt"}));',
        'text(await tools.bash({command:"echo shell-verified"}));',
      ].join('\n'),
    } }], 'toolUse')
    const result = context.messages.at(-1)
    assert.equal(result.isError, false, JSON.stringify(result))
    assert.match(JSON.stringify(result.content), /updated/)
    assert.match(JSON.stringify(result.content), /shell-verified/)
    return assistant('checked')
  })
  const session = await open()
  assert.deepEqual(await session.prompt('Exercise native tools'), { text: 'checked', stopReason: 'stop' })
  assert.equal(await readFile(join(project, 'probe.txt'), 'utf8'), 'updated')
  const history = session.history()
  const result = history.events.flatMap(entry => entry.events).find(event => event.kind === 'result')
  assert.deepEqual(result.nestedCalls.calls.map(call => call.name), ['write', 'edit', 'read', 'bash'])
  await session.dispose()
  const reopened = await open(session.sessionFile)
  assert.deepEqual(reopened.history(), history)
})

test('a journal from another Hosted identity is rejected before generation or configuration', async t => {
  const owner = await worker(t, () => assistant('owner result'))
  const other = await worker(t, () => assistant('other result'))
  const seed = async (fixture, text) => {
    const hosted = await fixture.open()
    await hosted.prompt(text)
    await hosted.dispose()
    const { id } = JSON.parse((await readFile(hosted.sessionFile, 'utf8')).split('\n')[0])
    return { directory: join(fixture.sessionDir, id + '.durable'), file: hosted.sessionFile }
  }
  const primary = await seed(owner, 'owner request')
  const foreign = await seed(other, 'other request')
  const before = await readFile(join(foreign.directory, 'main.jsonl'))
  await rename(primary.directory, primary.directory + '.moved')
  await rename(foreign.directory, primary.directory)
  await assert.rejects(owner.open(primary.file), /原会话/)
  assert.deepEqual(owner.seen, [['owner request']])
  const after = await readFile(join(primary.directory, 'main.jsonl'))
  assert.equal(after.equals(before), true, 'Rejection must not write another project into the foreign journal')
})
