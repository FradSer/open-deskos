import { checkedLivePayload } from '../tests/helpers/agent-live-contract.mjs'
// Explicit live-provider acceptance. No microphone, task submission, or owner-state writes.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPersonalAgent } from '../src/agent.mjs'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { createDurableAgentSession } from '../src/durable-agent-session.mjs'
import { HomeBriefing } from '../src/home-briefing.mjs'
import { homeFactVariables, normalizeHomeSelection, parseHomeSelection } from '../src/home-template.mjs'
import { withOpenDeskOSClient } from '../src/model-client-identity.mjs'
import { projectModelMethods } from '../src/durable-model.mjs'
import { createTaskReadings, createRemoteReadings } from '../src/producer-readings.mjs'
import { declaredSources } from '../tests/helpers/declared-sources.mjs'
import { odkDataRequest } from '../src/odk-data.mjs'
import { loadOwnerMarkdownPreferences, isExcludedOverviewSource, matchesOverviewSource } from '../src/overview-preferences.mjs'

const args = process.argv.slice(2)
const syntheticOnly = args.includes('--synthetic-only')
if (!args.includes('--run') || args.some(arg => !['--', '--run', '--synthetic-only'].includes(arg))) {
  console.log('Use --run --synthetic-only for live Pi acceptance with synthetic readings. Use --run for connected readings.')
  process.exit(args.length ? 1 : 0)
}
const output = process.env.ODK_OVERVIEW_LIVE_OUTPUT || await mkdtemp(join(tmpdir(), 'odk-overview-live-'))
await mkdir(output, { recursive: true, mode: 0o700 })
const stateDir = await realpath(await mkdtemp(join(tmpdir(), 'odk-overview-agent-')))
const shellPrefix = existsSync(new URL('../../../runtime/shell/src/odk-data.js', import.meta.url)) ? '../../../runtime/shell/' : '../../../'
const fingerprint = async () => Object.fromEntries(await Promise.all([
  ...['agent.mjs', 'home-briefing.mjs', 'home-template.mjs', 'producer-readings.mjs', 'overview-preferences.mjs', 'model-client-identity.mjs', 'durable-agent-session.mjs', 'durable-model.mjs'].map(name => `../src/${name}`),
  '../tests/helpers/declared-sources.mjs', ...['odk-data-registry.js', 'personal-agent-readings.js', 'odk-data.js'].map(name => `${shellPrefix}src/${name}`),
  './test-home-briefing-live.mjs',
].map(async name => [name, createHash('sha256').update(await readFile(new URL(name, import.meta.url))).digest('hex')])))
const report = { realModel: false, syntheticOnly, microphoneCapture: false, ownerTaskSubmission: false, sourceHashes: await fingerprint(), scenarios: [], passed: false }
let bot, current, requests = 0, providerRequests = 0
try {
  bot = await createPersonalAgent({ stateDir, model: process.env.ODK_PERSONAL_AGENT_MODEL,
    personal: { profile: 'personal', skillPaths: [], memoryFile: join(stateDir, 'memory.json') },
    env: { ...(syntheticOnly ? { ODK_PROACTIVE_GENERATION_TIMEOUT_MS: process.env.ODK_PROACTIVE_GENERATION_TIMEOUT_MS } : process.env), ODK_JEV_PROVIDER: 'disabled' },
  }, { createRuntime: async options => {
    const runtime = withOpenDeskOSClient(await ModelRuntime.create(options))
    return projectModelMethods(runtime, (key, stream) => {
      if (key !== 'streamSimple') return
      return (model, context, options = {}) => stream(model, context, {
        ...options, onPayload: async (payload, activeModel) => {
          const body = await checkedLivePayload(options.onPayload)(payload, activeModel)
          assert.ok(providerRequests < 24, 'Live request budget exceeded')
          providerRequests++
          current.controls.push({ model: model.id, provider: model.provider,
            maxTokens: body.max_tokens ?? body.max_completion_tokens ?? body.max_output_tokens })
          return body
        },
      })
    })
  }, createSession: async options => {
    if (options.ephemeral) {
      assert.deepEqual(options.tools, [])
      assert.deepEqual(options.customTools, [])
      assert.equal(options.thinkingLevel, bot.selection.thinkingLevel)
      assert.equal(options.model.provider, bot.selection.model.provider)
      assert.equal(options.model.id, bot.selection.model.id)
    }
    const result = await createDurableAgentSession(options)
    if (options.ephemeral) {
      let telemetry
      const prompt = result.session.prompt.bind(result.session)
      result.session.subscribe(event => {
        if (event.type === 'message_end' && event.message.role === 'assistant') {
          const row = telemetry
          if (!row) return
          row.elapsedMs = Date.now() - row.startedAt
          row.stopReason = event.message.stopReason
          row.usage = event.message.usage
          const text = event.message.content.filter(part => part.type === 'text').map(part => part.text).join('')
          try { row.selection = normalizeHomeSelection(parseHomeSelection(text), row.candidates) } catch {}
          console.log(JSON.stringify({ modelRequestFinished: row.stopReason, elapsedMs: row.elapsedMs }))
        }
      })
      result.session.prompt = async (text, ...args) => {
        assert.ok(++requests <= 24, 'Live request budget exceeded')
        const payload = JSON.parse(text.slice(text.indexOf('Personal Agent request:\n') + 'Personal Agent request:\n'.length))
        assert.ok(Array.isArray(payload.variables))
        current.requests++
        telemetry = { startedAt: Date.now(), facts: payload.variables.length,
          candidates: payload.variables.map(({ selector, id, factId, serviceId, displayable, characters }) => ({ selector, id, factId, serviceId, displayable, characters })) }
        current.telemetry.push(telemetry)
        console.log(JSON.stringify({ modelRequest: requests, facts: payload.variables.length }))
        for (const fact of payload.variables) {
          // Anonymized facts carry no source id; count distinct facts instead.
          if (fact.factId) current.seenFacts.add(fact.factId)
        }
        if (current.mutate) { const mutate = current.mutate; current.mutate = null; mutate() }
        return prompt(text, ...args)
      }
    }
    return result
  } })
  report.model = bot.generationModel
  report.thinkingLevel = bot.selection.thinkingLevel
  const ownerPreferences = syntheticOnly ? undefined : await loadOwnerMarkdownPreferences()
  async function check(name, access, synthetic, mutate, preferences = synthetic ? undefined : ownerPreferences, confirm) {
    current = { seenSources: new Set(), seenFacts: new Set(), requests: 0, telemetry: [], failures: [], controls: [], mutate: undefined }
    let sourceFacts
    const home = new HomeBriefing({ ...access, preferences,
      async generate(input) {
        sourceFacts = homeFactVariables(input.readings, input.now, input.preferences)
        for (const reading of input.readings) current.seenSources.add(reading.id)
        const selection = await bot.generateBriefing(input)
        current.abstained = !selection.items.length
        return selection
      },
      publish() {}, onFailure: failure => current.failures.push(failure) })
    const started = Date.now()
    if (mutate) current.mutate = () => { mutate(); home.invalidate() }
    try {
      await home.refresh()
      const row = { name, synthetic, state: home.frame.state, coverage: home.frame.coverage,
        requests: current.requests, abstained: current.abstained, controls: current.controls, telemetry: current.telemetry, failures: current.failures, elapsedMs: Date.now() - started,
        consideredSources: [...current.seenSources].sort(), consideredFacts: current.seenFacts.size,
        items: home.frame.items, passed: false }
      report.scenarios.push(row)
      assert.equal(current.failures.length, 0, 'A failed generation cannot establish acceptance')
      assert.ok(sourceFacts && current.requests > 0, 'The scenario needs an observed model request')
      assert.ok(home.frame.state === 'live' || home.frame.state === 'empty' && current.abstained, 'A current selection or explicit abstention is required')
      assert.ok(home.frame.generatedAt > 0)
      assert.equal(current.seenFacts.size, sourceFacts.length, 'Every current fact must reach the model for consideration')
      assert.equal(home.frame.omittedSources, 0)
      const selected = home.frame.items.flatMap(item => item.sources)
      const serviceBySource = new Map(sourceFacts.map(fact => [fact.id, fact.serviceId]))
      const services = selected.map(source => serviceBySource.get(source.id))
      if (!synthetic) {
        assert.ok(sourceFacts.every(fact => !isExcludedOverviewSource(fact, ownerPreferences)))
        for (const id of ownerPreferences.mustShow) {
          const candidates = sourceFacts.filter(fact => fact.displayable !== false && matchesOverviewSource(fact, id))
          if (candidates.length) assert.ok(selected.some(source => candidates.some(fact => fact.id === source.id)), 'Required owner source missing')
        }
      }
      assert.ok(services.every(Boolean), 'Each displayed source needs a current binding')
      row.selectedServices = services
      if (!synthetic) assert.ok(!current.seenSources.has('odk.data.connection'), 'The live source inventory must be reachable')
      assert.equal(current.controls.length, current.requests, 'Every prompt must reach the provider payload boundary')
      for (const control of current.controls) {
        assert.equal(control.provider + '/' + control.model, report.model)
        if (control.maxTokens !== undefined) assert.ok(control.maxTokens > 0 && control.maxTokens <= bot.selection.model.maxTokens,
          'Overview output must fit the active model')
      }
      if (mutate) {
        const task = home.frame.items.filter(item => item.sources.some(source => source.id === 'odk.agent.overview-acceptance-task'))
        assert.doesNotMatch(task.map(item => item.text).join(' '), /\bfailed\b/, 'A selected task cannot show its superseded state')
      }
      assert.equal(home.frame.coverage.readSources, home.frame.coverage.totalSources)
      if (confirm) {
        row.currentValueConfirmed = confirm(row.items)
        assert.ok(row.currentValueConfirmed, 'The displayed value must bind to the current measurement')
      }
      row.passed = true
      console.log(JSON.stringify({ scenario: name, passed: true, sources: row.coverage.readSources, facts: row.consideredFacts, requests: row.requests }))
    } finally { home.close() }
  }
  const makeReading = (id, label, icon, value) => ({ id, label, kind: 'app', state: 'live', updatedAt: Date.now(), value,
    home: { mode: 'required', priority: 99, icon, fields: Object.keys(value) } })
  const reportReading = makeReading('odk.remote.verification-regression', 'Remote Pi report', 'sessions', {
    report: '**Release audit** found a permission gap; waiting for repair.',
    verification: 'reported_unverified', execution: 'reported_unverified',
  })
  await check('pi-report-content', { list: async () => [reportReading], read: async () => reportReading }, true)
  if (report.scenarios.at(-1).items.length) assert.match(report.scenarios.at(-1).items.map(item => item.text).join(' '), /reported:.*Release audit/)
  assert.doesNotMatch(report.scenarios.at(-1).items.map(item => item.text).join(' '), /reported_unverified|verification:/)
  for (const state of (!syntheticOnly && process.env.ODK_OVERVIEW_LIVE_DEVICE_ONLY === '1' ? [] : ['failed', 'waiting', 'running'])) {
    const readings = [makeReading('portfolio', 'Portfolio', 'portfolio', { todayChangePercent: 0.1 }),
      makeReading('weather', 'Weather', 'weather', { temperatureC: 23, condition: 'clear' }),
      makeReading('odk.app.pi-sessions', 'Pi sessions', 'sessions', { total: 1, counts: { running: 1, waiting: 0 }, sessions: [{ id: 'live-test-session', project: 'Desk runtime', state: 'running', goal: 'Verify Overview', activity: 'Reading source inventory' }] }),
      ...Array.from({ length: state === 'failed' ? 70 : 2 }, (_, index) => makeReading(`connected.${index}`, `Reading ${index}`, 'tasks', { status: 'normal' }))]
    const task = { taskId: 'overview-acceptance-task', identity: { name: 'Release Agent' }, state,
      updatedAt: new Date().toISOString(), request: 'Verify release', verification: { status: 'not_run' }, learning: { status: 'not_run' } }
    const sibling = { ...task, taskId: 'overview-secondary-task', identity: { name: 'Background Agent' }, state: 'running', request: 'Observe background work' }
    const messages = Array.from({ length: 2 }, (_, index) => ({ id: `overview-report-${index}`, at: Date.now(), text: `Pi report ${index}`, verification: 'reported_unverified', sources: [{ sessionId: `remote-${index}`, taskName: 'Remote Pi task', state: 'settled' }] }))
    const access = await declaredSources({ readings, providers: [
      createTaskReadings({ list: () => ({ tasks: [task, sibling], total: 2 }), status: id => id === task.taskId ? task : sibling }),
      createRemoteReadings({ snapshot: () => ({ state: 'live', messages, nextOffset: null }) }),
    ] })
    try {
      await check(`agent-${state}`, access, true)
      if (state === 'failed') await check('agent-changing-during-generation', access, true, () => { task.state = 'finished' })
    } finally { access.close() }
  }
  if (syntheticOnly) {
    let temperatureC = 19
    const reading = () => makeReading('synthetic-weather', 'Weather', 'weather', { temperatureC })
    await check('required-measurement', { list: async () => [reading()], read: async () => reading() }, true,
      () => { temperatureC = 27 }, { version: 1, mustShow: ['synthetic-weather'], privateSources: [], excludedSources: [] },
      items => items.length === 1 && items[0].sources[0].id === 'synthetic-weather'
        && items[0].text.includes('27.00°C') && !items[0].text.includes('19.00°C'))
    const book = makeReading('odk.tile.weread', 'Reading', 'reading', { title: 'A'.repeat(258), progressPercent: 35 })
    await check('required-book-progress', { list: async () => [book], read: async () => book }, true, undefined,
      { version: 1, mustShow: [book.id], privateSources: [], excludedSources: [] },
      items => items.length === 1 && items[0].sources[0].id === book.id && items[0].text.includes('35.00%'))
  } else {
    const access = { list: async signal => (await odkDataRequest('list', { signal })).readings,
      read: async (id, signal) => (await odkDataRequest('read', { id, signal })).reading }
    await check('connected-device-readings', access, false)
  }
  report.passed = true
} catch (error) {
  report.failure = { name: error.name, message: !syntheticOnly && error.code === 'ERR_ASSERTION' ? error.message.slice(0, 250) : 'Live setup or generation failed; inspect safe scenario diagnostics.' }
  console.error(JSON.stringify(report.failure))
  process.exitCode = 1
} finally {
  try { await bot?.close() } finally { await rm(stateDir, { recursive: true, force: true }) }
  report.requests = requests
  report.providerRequests = providerRequests
  report.realModel = providerRequests > 0
  if (syntheticOnly) for (const row of report.scenarios) {
    row.selectedBindings = row.items.map(item => item.sources.map(source => source.id))
    delete row.items
  }
  if (JSON.stringify(report.sourceHashes) !== JSON.stringify(await fingerprint())) {
    report.passed = false
    report.failure = { name: 'SourceChanged', message: 'Live verification source changed during the run.' }
    process.exitCode = 1
  }
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  console.log(JSON.stringify({ passed: report.passed, requests, evidence: output }))
}
