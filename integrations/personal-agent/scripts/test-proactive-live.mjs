import { checkedLivePayload } from '../tests/helpers/agent-live-contract.mjs'
// Live Pi acceptance with a private, temporary resident and synthetic source ports.
// No microphone, real connector, owner file or execution tool is available here.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { createGmailTools } from '../../gmail/src/index.mjs'
import { createPersonalAgent } from '../src/agent.mjs'
import { generationDeadlineMs } from '../src/alma/isolated-generation.mjs'
import { createIntentJudge } from '../src/intent-judgment.mjs'
import { createDurableAgentSession } from '../src/durable-agent-session.mjs'
import { projectModelMethods } from '../src/durable-model.mjs'
import { withOpenDeskOSClient } from '../src/model-client-identity.mjs'
import { odkDataRequest } from '../src/odk-data.mjs'
import { PersonalAgentService } from '../src/service.mjs'
import { statusFrames } from '../src/socket.mjs'
import { ProactiveWatch, createConfiguredPrivateSources, createConfiguredScheduleConflict,
  defaultProactiveConfig, proposalStateStore } from '../src/recommendations/index.mjs'

// Reuse the resident, socket and validation gates for the Shell preview.
const samples = {
  'commute-anomaly': ['Tell me if my commute takes longer than usual.', 'commute.traffic',
    { minutes: 52, baselineMinutes: 24, delayMinutes: 28, rainChance: 80 }],
  'commitment-guard': ['Warn me if I cannot reach my next meeting on time.', 'calendar.next',
    { title: '产品评审', minutesUntilMeeting: 12, travelMinutes: 34, shortfallMinutes: 22 }],
  'commute-tradeoff': ['Compare the time and price of the two trips before I choose.', 'commute.options',
    { nowPrice: 32, nowDelay: 28, laterPrice: 58, laterDelay: 9, waitMinutes: 40, priceDelta: 26, delayDelta: 19 }],
  'release-pipeline': ['Tell me if the main build is ready for review.', 'ci.main',
    { passed: 116, failed: 0, target: 'CM5', reviewRequested: true }],
}
const args = process.argv.slice(2)
const corpus = args.includes('--corpus')
const frames = []
const cases = corpus ? Object.keys(samples) : ['owner', 'action', 'quiet', 'intent', 'gmail', 'conflict']
if (!args.includes('--run') || args.some(arg => arg !== '--run' && (corpus ? arg !== '--corpus' : !cases.some(name => arg === '--scenario=' + name)))) {
  console.log('Use --run to authorize real Pi model calls with synthetic sources. Optional --corpus or --scenario=' + cases.join('|'))
  process.exit(args.length ? 1 : 0)
}
const selected = args.filter(arg => arg.startsWith('--scenario=')).map(arg => arg.slice(11))
const pluginTimeoutMs = generationDeadlineMs(process.env.ODK_AGENT_PLUGIN_TIMEOUT_MS, 'plugin')
const output = process.env.ODK_PROACTIVE_LIVE_OUTPUT || await mkdtemp(join(tmpdir(), 'proactive-report-'))
await mkdir(output, { recursive: true, mode: 0o700 })
const stateDir = await realpath(await mkdtemp(join(tmpdir(), 'pa-')))
const socketPath = process.platform === 'win32' ? '\\\\.\\pipe\\odk-proactive-' + randomUUID() : join(stateDir, 'data.sock')
const ordinary = process.env.ODK_JEV_PROVIDER === 'disabled'
const env = { ODK_DATA_SOCKET: socketPath, ODK_JEV_PROVIDER: ordinary ? 'disabled' : 'typesafe', TYPESAFE_API_KEY: process.env.TYPESAFE_API_KEY,
  ODK_AGENT_PLUGIN_TIMEOUT_MS: String(pluginTimeoutMs),
  ODK_PROACTIVE_GENERATION_TIMEOUT_MS: process.env.ODK_PROACTIVE_GENERATION_TIMEOUT_MS ?? '60000' }
const report = { synthetic: true, pluginTimeoutMs, externalActions: 0, requests: 0, classifications: 0, scenarios: [], passed: false }
const started = Date.now()
const instant = hour => new Date(started + hour * 3600000).toISOString()
const account = 'owner@example.invalid', organizer = 'organizer@example.invalid', messageId = 'synthetic-message'
const calendar = 'synthetic-calendar'
const accountKey = createHash('sha256').update(JSON.stringify(['gmail-account', account])).digest('hex')
const event = (uid, start) => ({ uid, organizer, sequence: 0, startsAt: instant(start), endsAt: instant(start + 1), busy: true })
const readings = {
  ...(corpus && Object.fromEntries(Object.values(samples).map(([, id, value]) => [id, value]))),
  'local-only': { condition: 'sealed-local-value' },
  release: { code: 4, reviewRequested: true, codebook: { 4: 'Blocked pending release review' } },
  checks: { failures: 0, outstanding: false },
  weather: { temperatureC: 37 },
  [calendar]: { coverageStart: instant(-1), coverageEnd: instant(8), events: [event('meeting', 1), event('occupied', 2.5)] },
}
let row, agent, watch
const server = createServer(socket => {
  let data = ''
  socket.setEncoding('utf8')
  socket.on('error', () => {})
  socket.on('data', chunk => {
    data += chunk
    if (data.length > 4096) return socket.destroy()
    if (!data.includes('\n')) return
    try {
      const { command, id, readingId } = JSON.parse(data)
      if (command !== 'read' || !Object.hasOwn(readings, readingId)) return socket.destroy()
      row.readings++
      const reading = { id: readingId, kind: 'service', state: 'live', value: { ...readings[readingId], asOf: new Date().toISOString() } }
      socket.end(JSON.stringify({ v: 1, ok: true, id, reading }) + '\n')
    } catch { socket.destroy() }
  })
})

// The connector schema, private observer and proposal source are the production adapters.
const mail = createGmailTools({
  status: () => ({ state: 'connected', emailAddress: account }),
  search: () => ({ messages: [{ id: messageId }], untrusted: true, nextPageToken: null }),
  read: () => ({ id: messageId, subject: 'Review requested', body: 'Please reply to confirm receipt of the revised proposal.',
    internalDate: String(started), untrusted: true, truncated: false, attachmentsOmitted: true }),
  scheduleChanges: () => ({ cursor: 'resume', complete: true, untrusted: true, events: [
    { uid: 'meeting', messageId, organizer, sequence: 1, method: 'REQUEST', startsAt: instant(2), endsAt: instant(3), receivedAt: instant(0) },
  ] }),
})
const connector = {
  catalog: { package: async () => ({ revision: 'a'.repeat(64), snapshot: { schemaVersion: 1, kind: 'mcp', id: 'gmail', name: 'Gmail',
    policy: { privateData: true, ownerOnly: true }, transport: { type: 'stdio', command: process.execPath, args: [] } } }) },
  openSession: async () => ({
    tools: async () => mail, close: async () => {},
    async call(name, input) {
      assert.ok(['gmail_status', 'gmail_search', 'gmail_read', 'gmail_schedule_changes'].includes(name))
      if (name !== 'gmail_status') assert.equal(input.expectedAccountKey, accountKey)
      row.connectorReads.push(name)
      return mail.find(tool => tool.name === name).execute(undefined, input)
    },
  }),
  config: { version: 1, sources: [{ id: 'gmail', goal: 'When a reply is requested, suggest preparing an unsent reply draft.',
    replyLabel: 'Prepare an unsent reply draft' }], scheduleConflict: { gmailAccount: account, calendarReadingId: calendar, timeZone: 'UTC' } },
}

const action = { id: 'save', label: 'Save a review reminder', tool: 'memory_update', params: { category: 'note', value: 'synthetic-local-only' } }
const immediate = { delivery: 'immediate', urgent: false }
function ownerConfig(name) {
  if (name === 'owner') return { version: 1, pollMs: 1800000, maxAgeMs: 300000, cooldownMs: 60000, suppressed: [], snoozed: {},
    rules: [{ ...immediate, id: 'review', advice: 'Remind me to review the blocked release when the saved alert condition is met.',
      conditions: [{ readingId: 'local-only', field: 'condition', op: 'eq', value: readings['local-only'].condition }] }] }
  const config = defaultProactiveConfig()
  if (corpus) {
    const [goal, readingId, value] = samples[name]
    config.rules.push({ ...immediate, id: name, goal, observations: [{ readingId, fields: Object.keys(value) }] })
  }
  if (name === 'action') config.rules.push({ ...immediate, id: 'release', goal: 'Use proactive_read on release for its codebook before deciding. If blocked and a review is requested, offer to save a review reminder.',
    observations: [{ readingId: 'release', fields: ['code', 'reviewRequested'] }], actions: [action] })
  if (name === 'quiet') config.rules.push({ ...immediate, id: 'quiet', goal: 'Alert me only if a check fails.',
    observations: [{ readingId: 'checks', fields: ['failures', 'outstanding'] }] })
  return config
}

async function createRuntime(options) {
  const models = withOpenDeskOSClient(await ModelRuntime.create(options))
  return projectModelMethods(models, (key, method) => {
    if (key === 'classify') return async (...args) => {
      assert.ok(++report.classifications <= (ordinary ? 0 : 1))
      assert.equal(row.name, 'intent')
      return method(...args)
    }
    if (key !== 'streamSimple') return
    return (model, context, options = {}) => method(model, context, { ...options, maxRetries: 0,
      onPayload: async (request, selected) => {
        const body = await checkedLivePayload(options.onPayload)(request, selected)
        assert.ok(++report.requests <= 24)
        row.requests++
        assert.equal(model.provider + '/' + model.id, report.model)
        const text = JSON.stringify(body)
        for (const secret of [account, organizer, accountKey, messageId, 'synthetic-local-only', 'sealed-local-value']) assert.ok(!text.includes(secret))
        if (row.name === 'action' && text.includes(readings.release.codebook[4])) {
          assert.ok(row.tools.includes('proactive_read'))
          row.contextRead = true
        }
        if (row.name === 'conflict') assert.ok(![calendar, instant(2), instant(2.5)].some(value => text.includes(value)))
        return body
      },
    })
  })
}

async function createSession(options) {
  if (options.ephemeral) {
    assert.deepEqual(options.tools, [])
    assert.deepEqual(options.customTools.map(tool => tool.name), corpus || ['action', 'quiet'].includes(row.name) ? ['proactive_read'] : [])
    row.sessions++
  }
  const created = await createDurableAgentSession(options)
  if (options.ephemeral) created.session.subscribe(event => {
    if (event.type !== 'message_end' || event.message.role !== 'assistant') return
    for (const part of event.message.content) if (part.type === 'toolCall')
      row.tools.push(part.name === 'proactive_read' ? part.name : 'unexpected')
    const { stopReason, usage } = event.message
    row.turns.push({ stopReason, input: usage?.input, output: usage?.output })
  })
  return created
}

function components(node) {
  return [node.type, ...(node.children ?? []).flatMap(components)]
}

async function run(name) {
  row = { name, passed: false, requests: 0, sessions: 0, turns: [], tools: [], connectorReads: [], readings: 0, simulatedExecutions: 0 }
  report.scenarios.push(row)
  const state = proposalStateStore(join(stateDir, name, 'state.json'))
  let config = ownerConfig(name)
  const service = new PersonalAgentService({ record: assert.fail, transcribe: assert.fail, prompt: assert.fail,
    getJudgmentStatus: () => agent.judgmentStatus })
  service.setState('idle')
  if (name === 'intent') agent.intents.store.save({ wish: 'Remind me to take water before going outside.',
    condition: 'The measured temperature is above 30 degrees Celsius.', timeZone: 'UTC', windowMinutes: 10,
    memoryKeys: [], observations: [{ readingId: 'weather', fields: ['temperatureC'] }] })
  function boot() {
    watch = new ProactiveWatch({ config, loadState: state.load, saveState: state.save,
      intents: name === 'intent' ? agent.intents : undefined,
      privateSources: name === 'gmail' ? createConfiguredPrivateSources(connector) : undefined,
      scheduleConflict: name === 'conflict' ? createConfiguredScheduleConflict(connector) : undefined,
      read: async (id, signal) => (await odkDataRequest('read', { id, signal, env })).reading,
      generate: agent.generateProposals, prepareReply: agent.prepareReply,
      onGeneration: record => { if (record.phase === 'failed') row.failure = record.failure?.phase ?? 'generation' },
      canExecute: candidate => candidate.tool === action.tool && candidate.params.value === action.params.value,
      execute: async (tool, params, confirmation, { isCurrent }) => {
        assert.equal(name, 'action')
        assert.ok(isCurrent() && confirmation)
        assert.equal(tool, action.tool)
        assert.deepEqual(params, action.params)
        row.simulatedExecutions++
        return { outcome: 'completed', text: 'Synthetic receipt.' }
      },
      save: async value => { config = value },
      publish: frame => service.propose(frame),
    })
    service.attachWatch(watch)
    return watch
  }
  const step = async () => {
    await watch.tick()
    assert.ok(!watch.storageFailure && !service.status.proposalError)
    statusFrames(service.status)
    return service.status.proposals.filter(proposal => proposal.status === 'pending')
  }
  const respond = (proposal, decision, confirmation = '') => service.proposalCommand({ type: 'proposal_respond', id: proposal.id, decision, confirmation })
  try {
    boot()
    const pending = await step()
    row.selected = pending.length
    if (name === 'intent') {
      row.conditionModel = watch.intentClaims[0]?.model
      assert.equal(report.classifications, ordinary ? 0 : 1)
      assert.equal(agent.judgmentStatus.provider, ordinary ? 'model' : 'jev')
      if (ordinary) {
        assert.equal(row.conditionModel, report.model)
        assert.ok(row.conditionRequests > 0 && row.conditionRequests < row.requests)
      } else assert.match(row.conditionModel, /^jev-/)
      assert.equal(watch.intentClaims[0].status, 'ready')
    }
    assert.ok(row.requests > 0 && row.sessions > 0 && row.turns.some(turn => turn.stopReason === 'stop'))
    assert.ok(!row.tools.includes('unexpected'))
    if (name === 'quiet') assert.equal(pending.length, 0)
    else {
      assert.equal(pending.length, 1)
      const [proposal] = pending
      assert.ok(proposal.offered)
      await service.proposalCommand({ type: 'proposal_presented', ids: [proposal.id] })
      if (name === 'conflict') {
        assert.deepEqual(proposal.sources.map(source => source.kind), ['gmail', 'calendar'])
        assert.deepEqual(proposal.evidence.map(fact => fact.value), [instant(2.5), instant(3.5)])
        assert.equal(proposal.action, null)
        await assert.rejects(respond(proposal, 'accept'))
        const requests = report.requests
        await watch.close()
        boot()
        assert.deepEqual((await step()).map(p => p.id), [proposal.id])
        assert.equal(report.requests, requests)
        row.restoredPending = true
        await respond(proposal, 'ignore')
      } else {
        row.components = components(proposal.ui)
        assert.ok(row.components.includes('Advice'))
        if (corpus || name === 'intent' || name === 'owner') {
          assert.ok(row.components.includes('OwnerStep') && !row.components.includes('ApprovedAction'))
          assert.equal(proposal.action, null)
          if (corpus) {
            assert.ok(row.readings > 0 && !row.failure && proposal.evidence.length)
            frames.push({ name, status: JSON.parse(statusFrames(service.status)[0]) })
          }
          await assert.rejects(respond(proposal, 'accept'))
          await respond(proposal, 'done')
        } else {
          assert.ok(row.components.includes('ApprovedAction') && !row.components.includes('OwnerStep'))
          if (name === 'action') {
            assert.equal(row.contextRead, true)
            assert.equal(proposal.actionId, action.id)
            await assert.rejects(respond(proposal, 'accept', 'invalid'))
            assert.equal(row.simulatedExecutions, 0)
          } else {
            assert.equal(proposal.privateData, true)
            assert.equal(proposal.action.tool, 'private_source_prepare_reply')
          }
          await respond(proposal, 'accept', proposal.confirmation)
          const saved = state.load().proposals.find(p => p.id === proposal.id)
          assert.equal(saved.status, 'completed')
          if (name === 'action') assert.equal(row.simulatedExecutions, 1)
          else {
            row.unsent = saved.execution.receipt.unsent
            assert.equal(row.unsent, true)
            assert.ok(service.status.ownerOnly && service.status.message)
          }
        }
      }
    }
    if (['owner', 'action', 'quiet', 'conflict'].includes(name)) {
      const requests = report.requests
      await watch.close()
      boot()
      assert.deepEqual(await step(), [])
      assert.equal(report.requests, requests)
      if (name === 'action') assert.equal(row.simulatedExecutions, 1)
      row.restarted = true
    }
    row.passed = true
  } finally {
    await watch?.close()
    watch = undefined
    await service.close()
  }
}

try {
  await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve))
  agent = await createPersonalAgent({ stateDir, model: process.env.ODK_PERSONAL_AGENT_MODEL, env,
    personal: { profile: 'personal', skillPaths: [], memoryFile: join(stateDir, 'memory.json'),
      agentPlugins: { enabled: ['intent'], autoLearn: false } } }, { createRuntime, createSession,
      createIntentJudgment({ request }) {
        return createIntentJudge({ async request(input) {
          const first = row.requests
          const result = await request(input)
          row.conditionRequests = row.requests - first
          return result
        } })
      },
    })
  report.model = agent.generationModel
  report.thinkingLevel = agent.selection.thinkingLevel
  for (const name of cases.filter(value => !selected.length || selected.includes(value))) {
    try { await run(name) }
    catch (error) {
      const location = error.stack?.match(/test-proactive-live\.mjs:(\d+)/)
      row.failure ??= error.code === 'ERR_ASSERTION' ? 'verification' : 'resident'
      if (location) row.line = Number(location[1])
    }
    console.log(JSON.stringify({ name, passed: row.passed, requests: row.requests, failure: row.failure, line: row.line }))
  }
  report.passed = report.scenarios.length > 0 && report.scenarios.every(item => item.passed)
} catch { report.failure = 'setup' }
finally {
  try { await agent?.close() } finally {
    await new Promise(resolve => server.close(resolve))
    await rm(stateDir, { force: true, recursive: true })
  }
  if (corpus && report.passed && frames.length === cases.length) {
    await writeFile(join(output, 'corpus.json'), JSON.stringify({ frames }), { mode: 0o600, flag: 'wx' })
  }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  console.log(JSON.stringify({ passed: report.passed, requests: report.requests, output }))
  if (!report.passed) process.exitCode = 1
}
