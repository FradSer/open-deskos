import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { createPersonalAgent } from '../src/agent.mjs'
import { createSAG2 } from '../src/sag2.mjs'
import { createHostedSession } from '../src/task-agent.mjs'
import { withOpenDeskOSClient } from '../src/model-client-identity.mjs'
import { guardDurableTurn } from '../src/alma/durable-turn.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'
import { until } from './helpers/pi-fixture.mjs'
import { ownerGenerationInput } from './helpers/owner-generation.mjs'
import { openuiBatch, openuiDocument } from './openui-fixtures.test.mjs'

const proposal = { topicId: 'owner', key: 'review', advice: 'The item is ready to review.',
  nextStep: 'Read the current status.', evidenceIds: ['e0'] }

test('model projections preserve the native provider receiver without changing shared methods', () => {
  class Provider {
    #source = 'private runtime'
    get provider() { return this.#source }
    getDefaultModelId() { return this.#source }
    streamSimple() { return this.#source }
  }
  const provider = new Provider()
  const client = withOpenDeskOSClient(provider)
  const guarded = guardDurableTurn(client).models
  assert.equal(guarded.provider, 'private runtime')
  const read = guarded.getDefaultModelId
  assert.equal(read(), 'private runtime')
  assert.equal(provider.streamSimple, Provider.prototype.streamSimple)
  assert.notEqual(guarded.streamSimple, client.streamSimple)
})

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'odk-native-provider-')))
  const received = []
  const server = createServer(async (request, response) => {
    const content = []
    for await (const part of request) content.push(part)
    const body = JSON.parse(Buffer.concat(content).toString())
    const messages = JSON.stringify(body.messages)
    const tools = (body.tools ?? []).map(tool => tool.function.name).sort()
    const authenticated = request.headers.authorization === 'Bearer fixture-auth'
    const identified = Boolean(request.headers['x-client-name']) && request.headers['user-agent'] === request.headers['x-client-name']
    received.push({ url: request.url, model: body.model, tools, messages, authenticated, identified })
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const text = messages.includes('MALFORMED_DOCUMENT') ? '[1,0]'
      : messages.includes('PROPOSAL_GOAL') ? openuiDocument(proposal) : 'Native reply ' + received.length
    const packet = { choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: 'stop' }] }
    response.end('data: ' + JSON.stringify(packet) + '\n\ndata: [DONE]\n\n')
  })
  const sessions = []
  t.after(async () => {
    try { for (const session of sessions) await session.close() }
    finally { server.closeAllConnections(); server.close(); await rm(root, { recursive: true, force: true }) }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const settings = { defaultProvider: 'desk-test', defaultModel: 'test-chat', enabledModels: ['desk-test/test-chat'] }
  const agentDir = await isolateAgentDirectory(t, root, settings)
  const modelsPath = join(agentDir, 'models.json')
  await writeFile(modelsPath, JSON.stringify({ providers: { 'desk-test': {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', api: 'openai-completions', apiKey: 'fixture-auth', authHeader: true,
    models: [{ id: 'test-chat', name: 'Test Chat', input: ['text'], reasoning: false, contextWindow: 128000, maxTokens: 8192 }],
  } } }), { mode: 0o600 })
  const create = ModelRuntime.create.bind(ModelRuntime)
  t.mock.method(ModelRuntime, 'create', options => create({
    ...options, modelsPath, env: {}, allowModelNetwork: false, refreshOnCreate: false,
    credentials: { read: async () => undefined, list: async () => [], modify: assert.fail, delete: assert.fail },
  }))
  const owner = await createPersonalAgent({
    model: 'desk-test/test-chat', stateDir: join(root, 'state'), env: {},
    personal: { profile: 'personal', skillPaths: [], memoryFile: join(root, 'notes.json'), agentPlugins: { enabled: ['subagents'] } },
  }, { createToolSelector: () => async () => ({ tools: [] }) })
  sessions.push(owner)
  return { root, received, owner }
}

test('native Pi HTTP transport keeps owner, bot, room, suggestion, and Hosted Pi grants separate', async t => {
  const { root, owner, received } = await fixture(t)
  assert.equal(await owner.prompt('OWNER_ONLY'), 'Native reply 1')
  const stateDir = join(root, 'state')
  const store = createSAG2({ stateDir })
  try { store.scope(stateDir, 'notes').put('DIRECT_ONLY', 'OWNER_NOTE_MARKER') }
  finally { store.close() }
  const tasks = owner.agentTasks
  const command = (action, data) => tasks.botCommand({ action, ...data })
  for (const id of ['first', 'second']) tasks.saveIdentity({ id, name: id, avatar: 'book', role: 'ROLE_' + id })
  const { bot } = command('read', { id: 'first' })
  assert.equal(command('send', { id: bot.id, revision: bot.revision, cursor: bot.cursor, text: 'DIRECT_ONLY' }).ok, true)
  await until(() => !tasks.busy, 'Direct reply did not finish')
  assert.equal(command('read', { id: bot.id }).turns[0].response, 'Native reply 2')
  const { id } = command('room_create', { name: 'Conference', members: ['first', 'second'] })
  const { room } = command('room_read', { id })
  assert.equal(command('room_send', { id, cursor: room.cursor, text: 'ROOM_ONLY' }).ok, true)
  await until(() => !tasks.busy, 'Room replies did not finish')
  assert.deepEqual(command('room_read', { id }).turns.map(item => item.response).sort(), ['Native reply 3', 'Native reply 4'])
  assert.deepEqual(await owner.generateProposals(ownerGenerationInput('PROPOSAL_GOAL')), openuiBatch([proposal]))
  const hosted = await createHostedSession({ task: { project: root }, sessionDir: join(root, 'hosted'), model: 'desk-test/test-chat' })
  try { assert.equal((await hosted.prompt('HOSTED_ONLY')).text, 'Native reply 6') }
  finally { await hosted.dispose() }
  assert.equal(received.length, 6)
  for (const call of received) {
    assert.equal(call.url, '/v1/chat/completions')
    assert.equal(call.model, 'test-chat')
    assert.equal(call.identified, true)
    assert.equal(call.authenticated, true)
  }
  assert.deepEqual(received[0].tools, ['codemode', 'widgetReadme', 'widgetRenderer'])
  assert.deepEqual(received[1].tools, ['codemode', 'odk_data', 'user_apps_list', 'user_apps_desktop', 'coding_targets', 'coding_tasks_list', 'coding_task_status', 'coding_task_history', 'skill_read', 'memory_read'].sort())
  assert.match(received[0].messages, /OWNER_ONLY/)
  assert.match(received[1].messages, /DIRECT_ONLY/)
  for (const call of received.slice(1)) assert.doesNotMatch(call.messages, /OWNER_ONLY|OWNER_NOTE_MARKER/)
  for (const call of received.slice(2)) assert.doesNotMatch(call.messages, /DIRECT_ONLY/)
  for (const call of received.slice(2, 5)) assert.deepEqual(call.tools, [])
  for (const call of received.slice(2, 4)) {
    assert.match(call.messages, /ROOM_ONLY/)
    assert.equal(/ROLE_first/.test(call.messages) !== /ROLE_second/.test(call.messages), true)
  }
  assert.match(received[4].messages, /ownerConditionMet/)
  assert.match(received[4].messages, /PROPOSAL_GOAL/)
  assert.doesNotMatch(received[4].messages, /ROOM_ONLY|ROLE_/)
  assert.deepEqual(received[5].tools, ['bash', 'codemode', 'edit', 'read', 'write'])
  assert.doesNotMatch(received[5].messages, /ROOM_ONLY|ROLE_|PROPOSAL_GOAL|The item is ready to review/)
})

test('owner generation cancels before transport and rejects a sentence order after one OpenUI correction', async t => {
  const { owner, received } = await fixture(t)
  await assert.rejects(owner.generateProposals({ ...ownerGenerationInput(), signal: AbortSignal.abort() }), { message: 'Suggestion generation cancelled' })
  assert.equal(received.length, 0)
  await assert.rejects(owner.generateProposals(ownerGenerationInput('MALFORMED_DOCUMENT')), /Invalid OpenUI/)
  assert.equal(received.length, 2)
  assert.match(received[1].messages, /formatCorrection/)
  assert.deepEqual(received.map(call => call.tools), [[], []])
  assert.equal(owner.configurationBusy, false)
})

test('a reply draft cannot run during model configuration or change models mid-request', async t => {
  const { owner, received } = await fixture(t)
  owner.setConfigurationHeld(true)
  await assert.rejects(owner.prepareReply({ source: 'PROTECTED' }), /Pi configuration is active/)
  assert.equal(received.length, 0)
  owner.setConfigurationHeld(false)
  const controller = new AbortController()
  const draft = owner.prepareReply({ source: 'PROTECTED', signal: controller.signal })
  assert.equal(owner.configurationBusy, true)
  await assert.rejects(owner.configureSelection({ thinkingLevel: 'off' }), /busy/)
  controller.abort()
  await assert.rejects(draft)
  assert.equal(owner.configurationBusy, false)
  assert.equal(received.length, 0)
})
