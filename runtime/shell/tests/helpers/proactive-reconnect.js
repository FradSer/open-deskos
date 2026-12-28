'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { integrationURL } = require('./repo-root')

const { randomUUID } = require('node:crypto')
const { personalAgentService, until } = require('./personal-agent-service')

/** Actual channel/client/Watch; only the observation and inference responses are fixtures. */
async function verifyProactiveReconnect() {
  const [{ PersonalAgentService }, { ProactiveWatch }, { proposalStateStore }, { listen }] = await Promise.all([
    import(integrationURL('personal-agent/src/service.mjs')),
    import(integrationURL('personal-agent/src/recommendations/index.mjs')),
    import(integrationURL('personal-agent/src/recommendations/index.mjs')),
    import(integrationURL('personal-agent/src/socket.mjs')),
  ])
  const { createPersonalAgentClient } = require('../../src/personal-agent-client')
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'odk-rc-')))
  const endpoint = process.platform === 'win32' ? `\\\\.\\pipe\\odk-reconnect-fixture-${process.pid}` : path.join(directory, 'pa.sock')
  const token = 'synthetic-reconnect-fixture-token-not-a-credential'
  const checkpoint = proposalStateStore(path.join(directory, 'checkpoint', 'proposals.json'))
  const measuredAt = new Date().toISOString()
  const memoryFile = path.join(directory, 'memory', 'notes.json')
  const [{ fixtureNotes }, { createPersonalTools }] = await Promise.all([import(integrationURL('personal-agent/tests/fixtures/mem0.mjs')), import(integrationURL('personal-agent/src/personal-tools.mjs'))])
  const memory = fixtureNotes(memoryFile)
  const memoryTool = createPersonalTools({ memory, skillPaths: [] }).find(tool => tool.name === 'memory_update')
  const action = { id: 'save-reconnect-note', label: 'Save reconnect test note', tool: 'memory_update', params: { category: 'reconnect', value: 'The recovered suggestion was confirmed.' } }
  let executions = 0
  const forbidden = async () => { throw Error('Reconnect fixture forbids owner turns, recording, models and execution') }
  const service = new PersonalAgentService({ record: forbidden, transcribe: forbidden, prompt: forbidden })
  const received = [], completedFeedback = [], committedUseful = []
  let releaseLearning, learningReleased = false, learningCalls = 0
  const learningGate = new Promise(resolve => { releaseLearning = () => { learningReleased = true; resolve() } })
  const proposalCommand = service.proposalCommand.bind(service)
  service.proposalCommand = async command => {
    received.push(structuredClone(command))
    const result = await proposalCommand(command)
    if (command.type === 'proposal_respond') completedFeedback.push(structuredClone(command))
    return result
  }
  const { fixtureMem0 } = await import(integrationURL('personal-agent/tests/fixtures/mem0.mjs'))
  const feedbackStore = fixtureMem0({ beforePut: async ({ metadata, signal }) => {
    learningCalls++
    assert.equal(signal.aborted, false)
    const feedback = metadata.signals[0]
    assert.ok(['useful', 'snooze', 'done'].includes(feedback.decision))
    if (feedback.decision === 'useful') await learningGate
  } }).scope('reconnect-fixture', 'feedback')
  let generations = 0
  const watch = new ProactiveWatch({
    config: { version: 2, pollMs: 3600000, maxAgeMs: 300000, cooldownMs: 60000,
      maxCandidates: 1, maxPush: 1, maxGenerationCalls: 1, generationIntervalMs: 3600000, attentionCooldownMs: 60000,
      suppressed: [], snoozed: {}, rules: [{ id: 'reconnect-fixture', delivery: 'immediate', urgent: false,
        goal: 'Save the synthetic reconnect fixture note.', actions: [action], observations: [{ readingId: 'fixture.reconnect', fields: ['status'] }] }] },
    loadState: checkpoint.load,
    saveState: state => {
      checkpoint.save(state)
      if (state.feedbackMemory?.jobs.some(job => job.decision === 'useful' && job.status === 'queued')) committedUseful.push(checkpoint.load())
    },
    feedbackMemoryEnabled: true,
    feedbackStore,
    read: async () => ({ id: 'fixture.reconnect', label: 'Synthetic reconnect fixture', state: 'live', value: { status: 'Unread fixture note', measured_at: measuredAt } }),
    generate: async ({ topics }) => {
      generations++
      return { suggestions: topics.map(topic => ({ topicId: topic.id, key: 'inspect-reconnect-fixture',
        advice: 'Synthetic fixture: save a note confirming this recovered suggestion.', actionId: action.id, evidenceIds: [topic.evidence[0].id] })) }
    },
    canExecute: candidate => candidate.tool === memoryTool.name,
    execute: async (name, params, confirmation) => {
      assert.equal(name, memoryTool.name)
      assert.equal(confirmation, `记住 ${params.category}：${params.value}`)
      executions++
      memory.beginTurn(confirmation)
      try {
        const result = await memoryTool.execute('reconnect-fixture-execution', params)
        assert.equal(JSON.parse(await memory.read())[params.category], params.value)
        return { outcome: 'completed', text: result.content[0].text, receipt: { category: params.category } }
      } finally { memory.beginTurn('') }
    }, save: async () => {}, publish: frame => service.propose(frame),
  })
  service.attachWatch(watch)
  service.setState('idle')
  let listener = await listen(endpoint, service, { token })
  const client = createPersonalAgentClient({ socketPath: endpoint, token, reconnectDelayMs: 25 })
  const channel = personalAgentService(client)
  async function disconnect() {
    await listener.close(); listener = undefined
    await until(() => channel.snapshot().state === 'unavailable', 'The real client must observe transport loss')
  }
  async function reconnect() {
    listener = await listen(endpoint, service, { token })
    await until(() => channel.snapshot().state === 'idle', 'The real client must reconnect to the restored listener')
  }
  try {
    await channel.start()
    await until(() => channel.snapshot().state === 'idle', 'Resident unavailable')
    assert.equal((await channel.call('consumer-ready', randomUUID())).accepted, true)
    await disconnect()
    assert.equal(channel.snapshot().proposals?.length || 0, 0)
    await watch.tick()
    const qualified = watch.list()
    assert.equal(qualified.length, 1, 'Offline generation must qualify exactly one suggestion')
    const proposal = qualified[0]
    assert.ok(proposal, 'Offline generation must produce one supported fixture suggestion')
    assert.equal(proposal.offered, true); assert.equal(proposal.presented, false)
    const id = proposal.id
    assert.equal(received.filter(command => command.type === 'proposal_presented').length, 0)
    await reconnect()
    async function acknowledgeRecovered() {
      const received = await until(() => channel.snapshot().proposals?.find(p => p.id === id && p.offered && !p.presented),
        'Missed offer did not reach the native consumer after reconnect')
      assert.equal(received.advice, proposal.advice)
      assert.equal((await channel.call('proposal', { type: 'proposal_presented', ids: [id] })).accepted, true)
      await until(() => watch.list()[0].presented, 'Presentation acknowledgement missing')
      assert.equal(checkpoint.load().proposals[0].presented, true)
      return received
    }
    await acknowledgeRecovered()
    async function respond(decision, confirmation) {
      const result = await channel.call('proposal', { type: 'proposal_respond', id, decision, confirmation })
      assert.equal(result.accepted, true)
    }
    await respond('useful')
    await until(() => completedFeedback.some(command => command.id === id && command.decision === 'useful'), 'Conversational useful feedback must reach the resident before learning resolves')
    await until(() => learningCalls === 1, 'Committed feedback must start its asynchronous learning port')
    assert.equal(learningReleased, false, 'The learner remains gated after the durable feedback receipt')
    assert.equal(executions, 0, 'Useful must never execute the recommendation action')
    assert.ok(committedUseful.some(state => state.proposals[0].id === id && state.proposals[0].feedback === 'useful' && state.proposals[0].feedbackLearning.status === 'queued'), 'The actual checkpoint must contain queued feedback before refinement')
    const running = checkpoint.load()
    assert.equal(running.proposals[0].feedback, 'useful')
    assert.equal(running.feedbackMemory.jobs[0].proposalId, id)
    assert.equal(running.feedbackMemory.jobs[0].status, 'running')
    assert.deepEqual(running.feedbackMemory.entries, [])
    assert.equal((await channel.call('status')).state, 'idle', 'Learning must not block service requests')
    releaseLearning()
    await until(() => checkpoint.load().proposals[0].feedbackLearning.status === 'applied', 'Related memory must apply through the actual persisted learning outbox')
    const applied = checkpoint.load()
    assert.deepEqual(applied.feedbackMemory.jobs, [])
    assert.deepEqual(applied.feedbackMemory.entries, [], 'Mem0 owns new feedback; the checkpoint keeps only the durable job')
    const learned = await feedbackStore.list({ proposal_id: id })
    assert.equal(learned.length, 1)
    assert.equal(learned[0].metadata.rule_id, proposal.ruleId)
    assert.deepEqual(learned[0].metadata.signals.map(({ decision, dimension, subject }) => ({ decision, dimension, subject })), [{ decision: 'useful', dimension: 'utility', subject: proposal.advice.slice(0, 120) }])
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'checkpoint', 'proposals.json'), 'utf8')).feedbackMemory, applied.feedbackMemory)
    assert.equal(applied.proposals[0].feedback, 'useful')
    assert.equal(learningCalls, 1)
    await respond('snooze')
    await until(() => checkpoint.load().proposals[0].feedback === 'snooze', 'Later must persist on the same proposal')
    const due = watch.list()[0].snoozedUntil
    assert.ok(due > Date.now() + 59000, 'Later retains the full production minute')
    assert.equal(watch.list()[0].id, id); assert.equal(watch.list()[0].presented, false)
    // Keep the production duration and reconnect without a list request.
    await new Promise(resolve => setTimeout(resolve, Math.max(0, due - Date.now()) + 50))
    await disconnect(); await reconnect()
    const recovered = await acknowledgeRecovered()
    assert.equal(executions, 0)
    assert.ok(recovered.confirmation)
    assert.equal(recovered.confirmation, proposal.confirmation)
    await respond('accept', recovered.confirmation)
    await until(() => checkpoint.load().proposals[0].status === 'completed', 'Confirmed action did not complete')
    assert.equal(executions, 1)
    assert.equal(JSON.parse(await memory.read()).reconnect, action.params.value)
    assert.equal(received.filter(command => command.type === 'proposal_presented' && command.ids.includes(id)).length, 2)
    assert.equal(checkpoint.load().proposals[0].id, id)
    assert.equal(generations, 1)
    assert.equal(received.some(command => command.type === 'proposal_list'), false, 'The test must not mask recovery with an explicit list request')
    const decisions = received.filter(command => command.type === 'proposal_respond')
    assert.deepEqual(decisions.map(value => [value.id, value.decision]), ['useful', 'snooze', 'accept'].map(decision => [id, decision]))
    console.log('PROACTIVE_RECONNECT_E2E_PASS real service bridge, resident and Watch, offline generation, feedback, snooze, confirmation and readback')
  } finally {
    releaseLearning()
    await channel.close()
    if (listener) await listener.close()
    await watch.close(); await service.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

module.exports = { verifyProactiveReconnect }
