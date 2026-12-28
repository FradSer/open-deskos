const { notPortedOnWindows } = require("./not-ported")
// A Windows Shell Host does not port this capability; the reference host runs it.
if (notPortedOnWindows(require("node:test").test, "posix-ownership")) return

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createPersonalAgentClient } = require('../src/personal-agent-client')
const { pathToFileURL } = require('node:url')
const { findRepositoryRoot } = require('./helpers/repo-root')

function waitFor(client, predicate) {
  if (predicate(client.snapshot())) return Promise.resolve(client.snapshot())
  return new Promise((resolve) => {
    const unsubscribe = client.subscribe((status) => {
      if (!predicate(status)) return
      unsubscribe()
      resolve(status)
    })
  })
}

test('resident transcription and partial reply reach the Shell before completion over the real socket', { timeout: 5000 }, async (t) => {
  const backend = path.join(findRepositoryRoot(__dirname), 'integrations', 'personal-agent', 'src')
  const { PersonalAgentService } = await import(pathToFileURL(path.join(backend, 'service.mjs')).href)
  const { listen } = await import(pathToFileURL(path.join(backend, 'socket.mjs')).href)
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-stream-'))
  const socketPath = path.join(directory, 'voice.sock')
  const transcript = '帮我总结这个项目'
  let emitText
  let complete
  const service = new PersonalAgentService({
    record: async () => ({ done: new Promise(() => {}), stop: async () => 'fixture.wav', cleanup: async () => {} }),
    transcribe: async () => transcript,
    prompt: async (_text, onText) => {
      emitText = onText
      return new Promise((resolve) => { complete = resolve })
    },
  })
  const server = await listen(socketPath, service)
  const client = createPersonalAgentClient({ socketPath })
  t.after(async () => {
    complete?.('')
    client.stop()
    await server.close()
    await service.close()
    await fs.rm(directory, { recursive: true, force: true })
  })
  client.start()
  await waitFor(client, (status) => status.state === 'idle')
  assert.equal(client.toggle(), true)
  await waitFor(client, (status) => status.state === 'recording')
  assert.equal(client.toggle(), true)
  const working = await waitFor(client, (status) => status.state === 'thinking')
  assert.equal(working.transcript, transcript)
  assert.equal(working.message, '')
  emitText('## 项目\n正在整理')
  const partial = await waitFor(client, (status) => status.message === '## 项目\n正在整理')
  assert.equal(partial.state, 'thinking')
  assert.equal(partial.transcript, transcript)
  complete('## 项目\n整理完成')
  const final = await waitFor(client, (status) => status.state === 'idle')
  assert.equal(final.transcript, transcript)
  assert.equal(final.message, '## 项目\n整理完成')
})

for (const relay of [false, true]) test(`busy resident refuses ${relay ? 'relayed' : 'direct'} microphone and approval requests before dispatch`, { timeout: 5000 }, async t => {
  const { personalAgentService, until } = require('./helpers/personal-agent-service')
  const { integrationURL } = require('./helpers/repo-root')
  const load = file => import(integrationURL('personal-agent/src/' + file, __dirname))
  const { listen } = await load('socket.mjs')
  const { PersonalAgentService } = await load('service.mjs')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-mic-busy-'))
  const hub = path.join(dir, 'hub.sock'), local = path.join(dir, 'relay.sock')
  const piConfig = { busy: false, disconnect() {}, request(command) {
    this.busy = command.action === 'login'
    return this.busy ? { login: { state: 'prompt' } } : {}
  } }
  let captures = 0
  const decisions = []
  const service = new PersonalAgentService({
    record: async () => { captures++; throw Error('No capture') },
    prompt: async () => 'Next answer',
  })
  const watch = {
    responding: false, interact() {},
    async respond(id, decision, confirmation) { decisions.push({ id, decision, confirmation }) },
  }
  service.attachWatch(watch)
  service.setState('idle', 'Existing answer')
  const server = await listen(hub, service, { piConfig })
  const owner = createPersonalAgentClient({ socketPath: hub })
  const client = createPersonalAgentClient({ socketPath: relay ? local : hub })
  const channel = personalAgentService(client)
  let display
  t.after(async () => {
    owner.stop()
    await channel.close()
    await display?.close()
    await server.close()
    await service.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  if (relay) {
    const { connect } = require('node:net')
    const { createDisplayRelay } = await load('display-relay.mjs')
    const { createDisplayVoice } = await load('display-voice.mjs')
    display = await createDisplayRelay({ endpoint: local, stateDir: dir, alias: 'fixture',
      connect: () => connect(hub),
      createVoice: options => createDisplayVoice({ ...options, record: async () => { captures++; throw Error('No capture') } }),
    })
  }
  owner.start()
  await waitFor(owner, state => state.state === 'idle')
  await channel.start()
  await until(() => channel.snapshot().state === 'idle', 'Initial status missing', 1000)
  await owner.configure({ action: 'login' })
  assert.equal((await channel.call('toggle')).accepted, true)
  await until(() => channel.snapshot().voiceFailure === 'configuration', 'Missing configuration refusal', 1000)
  assert.equal(channel.snapshot().state, 'idle')
  assert.equal(channel.snapshot().message, 'Existing answer')
  assert.equal(captures, 0)
  assert.equal(owner.snapshot().voiceFailure, undefined)
  assert.equal(client.snapshot().toggleRefusal, undefined)
  const decision = { type: 'proposal_respond', id: require('node:crypto').randomUUID(), decision: 'accept', confirmation: 'Confirm' }
  const refused = { accepted: false, delivery: 'refused' }
  assert.deepEqual(await channel.call('proposal', decision), refused)
  await owner.configure({ action: 'cancel' })
  watch.responding = true
  assert.equal((await channel.call('toggle')).accepted, true)
  await until(() => channel.snapshot().voiceFailure === 'busy', 'Missing active suggestion refusal', 1000)
  assert.equal(captures, 0)
  assert.deepEqual(await channel.call('proposal', decision), refused)
  watch.responding = false
  service.setState('thinking')
  assert.deepEqual(await channel.call('proposal', decision), refused)
  service.setState('idle')
  assert.deepEqual(decisions, [])
  assert.deepEqual(await channel.call('proposal', decision), { accepted: true, delivery: 'accepted' })
  assert.deepEqual(decisions, [{ id: decision.id, decision: decision.decision, confirmation: decision.confirmation }])
  assert.equal((await channel.call('text', 'Next turn')).accepted, true)
  await until(() => channel.snapshot().message === 'Next answer', 'The next turn remained blocked', 1000)
})
