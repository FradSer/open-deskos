import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentOptions, sessionAdapter, createResourceLoader, personalInstructions } from '../src/agent.mjs'
import { PersonalAgentService } from '../src/service.mjs'

test('personal SDK options exclude builtin tools and isolate persisted sessions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'personal-integration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const options = agentOptions(dir, dir, [{ name: 'ride_status' }], 'personal')
  assert.deepEqual(options.tools, ['codemode'])
  assert.equal(options.customTools[0].name, 'ride_status')
  assert.equal(options.sessionManager, undefined)
  assert.equal(options.durableDirectory, join(dir, 'durable', 'personal'))
  assert.equal(options.legacyDirectory, join(dir, 'personal', 'sessions'))
})

test('personal resource context excludes inherited coding instructions', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'personal-loader-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'APPEND_SYSTEM.md'), 'OLD_CODING_CONTEXT_MARKER')
  const loader = await createResourceLoader(process.cwd(), dir, { profile: 'personal', skillPaths: [] })
  assert.deepEqual(loader.getAppendSystemPrompt(), [])
  assert.deepEqual(loader.getAgentsFiles().agentsFiles, [])
  assert.deepEqual(loader.getSkills().skills, [])
  assert.equal(loader.getSystemPrompt(), personalInstructions)
  assert.match(loader.getSystemPrompt(), /When asked for your name, use "Open DeskOS Personal Agent"/)
  assert.match(loader.getSystemPrompt(), /without introducing yourself/)
  const child = await createResourceLoader(dir, dir, {
    profile: 'personal', skillPaths: [], childRole: 'Reporter', childIdentity: { id: 'news', name: 'Atlas' },
  })
  assert.match(child.getSystemPrompt(), /"name":"Atlas"/)
  const temporary = await createResourceLoader(dir, dir, { profile: 'personal', skillPaths: [], childRole: 'Analyze the source.' })
  for (const worker of [child, temporary]) {
    assert.match(worker.getSystemPrompt(), /only the requested output/)
    assert.match(worker.getSystemPrompt(), /do not echo the template/i)
  }
  assert.doesNotMatch(child.getSystemPrompt(), /When asked for your name/)
  assert.doesNotMatch(loader.getSystemPrompt(), /OLD_CODING_CONTEXT_MARKER/)
  assert.doesNotMatch(loader.getAppendSystemPrompt().join('\n'), /coding coordinator/)
})

test('ride updates defer during a request and cannot overwrite it or publish after shutdown', async () => {
  const service = new PersonalAgentService({ record: async () => { throw Error('unused') }, transcribe: async () => '', prompt: async () => '' })
  service.setState('thinking', 'current answer', 'my question')
  service.notify('司机已接单')
  assert.equal(service.status.message, 'current answer')
  service.setState('idle', 'answer done')
  assert.equal(service.status.message, 'answer done')
  assert.equal(service.status.notifications.length, 1)
  assert.match(service.status.notifications[0].message, /司机已接单/)
  assert.equal(service.status.transcript, 'my question')
  await service.close()
  service.notify('late driver update')
  assert.equal(service.status.message, '')
})

test('failure text asks for verification before a possible repeat', async () => {
  const service = new PersonalAgentService({ record: async () => ({ stop: async () => '/unused', cleanup: async () => {}, done: new Promise(() => {}) }), transcribe: async () => '确认', prompt: async () => { throw Error('timeout') }, failureMessage: '请求未完成。若涉及操作，请先核实结果，不要重复执行。' })
  await service.toggle()
  await service.toggle()
  assert.match(service.status.message, /先核实结果/)
  assert.doesNotMatch(service.status.message, /try again/)
  await service.close()
})

test('adapter grants only the accepted transcript and clears on completion, rejection and failure', async () => {
  const turns = []
  let resolve, entered
  const started = new Promise(r => { entered = r })
  const session = { isStreaming: false, subscribe: () => () => {},
    prompt: () => new Promise(r => { resolve = r; entered() }), dispose() {}, abort() {} }
  const adapter = sessionAdapter(session, { beginTurn: text => turns.push(text) })
  const pending = adapter.prompt('确认叫车')
  await started
  await assert.rejects(adapter.prompt('other'), /progress/)
  assert.deepEqual(turns, ['确认叫车'])
  resolve()
  await pending
  assert.deepEqual(turns, ['确认叫车', ''])
  session.prompt = async () => { throw Error('model failed') }
  await assert.rejects(adapter.prompt('next'), /model failed/)
  assert.deepEqual(turns.slice(-2), ['next', ''])
})
