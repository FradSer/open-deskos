import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createJudgmentClient } from '../src/judgment-client.mjs'
import { createJevClient } from '../src/jev-client.mjs'
import { generateHomeSelection, resolveHomeTemplate } from '../src/home-template.mjs'
import { HomeBriefing } from '../src/home-briefing.mjs'

const source = (id, icon, value, fields = Object.keys(value)) => ({
  id, label: id, kind: 'service', state: 'live',
  home: { mode: 'optional', priority: 50, icon, fields },
  value,
})
const boundText = (selection, readings) => resolveHomeTemplate(selection, readings).items.map(item => item.text).join(' ')

test('Overview uses no retired judgment module or Jev wiring', () => {
  assert.equal(existsSync(new URL('../src/overview-jev.mjs', import.meta.url)), false)
  const agent = readFileSync(new URL('../src/agent.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(agent, /createOverviewJevJudge|overviewJudge|Overview judgment unavailable/)
  const template = readFileSync(new URL('../src/home-template.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(template, /onJudgmentFailure|judgmentSucceeded|Invalid Overview judgment/)
})

test('a configured Jev provider cannot intercept Overview generation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'odk-no-jev-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }))
  const { createPersonalAgent } = await import('../src/agent.mjs')
  let classifications = 0, generatorPrompts = 0
  const runtime = {
    getAvailable: async () => [{ provider: 'fixture', id: 'model' }],
    getModel: () => ({ provider: 'fixture', id: 'model' }),
    getModelOfType: () => ({ api: 'typesafe-system-one', id: 'jev-latest', provider: 'typesafe' }),
    getAuth: async () => ({ auth: { apiKey: 'synthetic' } }),
    classify: async (_model, { questions }) => {
      classifications++
      return { model: 'jev-latest', stopReason: 'stop',
        answers: Object.fromEntries(Object.keys(questions).map(id => [id, { type: 'noul', noul: 0.9 }])) }
    },
  }
  let listener
  const session = generator => ({
    model: { provider: 'fixture', id: 'model' }, isStreaming: false, messages: [],
    bindExtensions: async () => {}, setActiveToolsByName: () => {},
    subscribe: callback => { listener = callback; return () => { listener = undefined } },
    prompt: generator ? async () => {
      generatorPrompts++
      listener?.({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '{"items":[{"sources":[0]}]}' }], stopReason: 'stop' } })
    } : async () => {},
    setModel: async () => {}, setThinkingLevel: async () => {}, getThinkingLevel: () => 'off',
    abort: async () => {}, dispose: () => {},
  })
  let count = 0
  const bot = await createPersonalAgent({ stateDir: join(dir, 'state'), personal: { profile: 'personal', memoryFile: join(dir, 'memory.json'), skillPaths: [] }, env: { ODK_JEV_PROVIDER: 'typesafe' } }, {
    createRuntime: async () => runtime,
    createToolSelector: () => async () => ({ tools: [] }),
    createSession: async () => ({ session: session(++count > 1) }),
  })
  try {
    const readings = [source('weather', 'weather', { temperatureC: 24 })]
    const selection = await bot.generateBriefing({ readings })
    assert.equal(classifications, 0, 'Overview makes no Jev classification request')
    assert.ok(generatorPrompts > 0, 'the generation model selects facts')
    assert.match(boundText(selection, readings), /24\.00°C/)
  } finally { await bot.close() }
})

test('a cancelled judgment leaves Overview generation and future requests independent', async () => {
  let first = true
  const client = createJudgmentClient({ env: {}, model: () => 'fixture/model', createJev: () => async ({ questions, signal }) => {
    if (first) { first = false; return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) }
    return { model: 'jev-latest', answers: Object.fromEntries(Object.keys(questions).map(id => [id, { type: 'noul', noul: 0.9 }])) }
  }, generate: async () => { throw Error('ordinary model should not be needed') } })
  const questions = { q: { type: 'noul', instructions: 'Check' } }
  assert.equal('requestJevOnly' in client, false)
  const control = new AbortController()
  const pending = client.request({ state: {}, questions, signal: control.signal })
  control.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  const result = await client.request({ state: {}, questions })
  assert.equal(result.model, 'jev-latest')
  const readings = [source('weather', 'weather', { temperatureC: 24 })]
  const selection = await generateHomeSelection(readings, { choose: async () => ({ items: [{ sources: [0] }] }) })
  assert.match(boundText(selection, readings), /24\.00°C/)
})

test('the model can select a fact from every service within the display budget', async () => {
  const readings = [
    source('quota', 'quota', { accounts: [{ name: 'Main', remainingPercent: 6 }] }),
    source('hydra', 'plants', { plants: [{ id: 1, name: 'Plant 1', soilPercent: 8, online: true, stale: false, soilStale: false, measuredAt: new Date().toISOString() }] }),
    source('weather', 'weather', { temperatureC: 23, condition: 'clear', place: 'Hangzhou' }),
    source('pi', 'sessions', { total: 1, sessions: [{ id: 's1', project: 'Desk', state: 'running' }] }),
    source('futu', 'portfolio', { todayChangePercent: 0.3 }),
  ]
  const result = await generateHomeSelection(readings, {
    choose: async request => {
      const services = new Set()
      return { items: [{ sources: request.variables.filter(variable => {
        if (!variable.displayable || services.has(variable.serviceId)) return false
        services.add(variable.serviceId)
        return true
      }).map(variable => variable.selector) }] }
    },
  })
  assert.deepEqual(new Set(result.items.flatMap(item => item.readingIds)), new Set(readings.map(reading => reading.id)))
  assert.ok(boundText(result, readings).length <= 240)
})

test('Overview leaves unselected services out even with spare display space', async () => {
  const readings = [
    source('quota', 'quota', { accounts: [{ name: 'Main', remainingPercent: 6 }] }),
    source('weather', 'weather', { temperatureC: 23, condition: 'clear', place: 'Hangzhou' }),
    source('futu', 'portfolio', { todayChangePercent: 0.3 }),
  ]
  const result = await generateHomeSelection(readings, { choose: async () => ({ items: [{ sources: [0] }] }) })
  assert.deepEqual(result.items.map(item => item.readingIds), [['quota']])
})

test('Overview preserves distinct selectors, order and groups within a single service', async () => {
  const readings = [source('desk', 'status', { speed: 2, pressureHpa: 4 }),
    { ...source('desk.secondary', 'status', { state: 'running' }), serviceId: 'desk' }]
  const result = await generateHomeSelection(readings, {
    choose: async () => ({ items: [{ sources: [1, 0] }, { sources: [2] }] }),
  })
  assert.deepEqual(result.items.map(item => item.readingIds), [['desk'], ['desk.secondary']])
  assert.match(boundText(result, readings), /4\.00.*2\.00.*running/)
})

test('an over-budget fact cannot hide a later complete fact', async () => {
  const readings = [
    source('mail', 'mail', { subject: 'A'.repeat(300) }),
    source('hydra', 'plants', { plants: [{ id: 1, name: 'Plant 1', soilPercent: 58, online: true, stale: false, soilStale: false, measuredAt: new Date().toISOString() }] }),
    source('quota', 'quota', { accounts: [{ name: 'Main', remainingPercent: 4 }] }),
    source('weather', 'weather', { temperatureC: 23, condition: 'clear' }),
  ]
  const result = await generateHomeSelection(readings, { choose: async ({ variables }, facts) => {
    assert.equal(variables[0].displayable, false)
    return { items: [{ sources: ['hydra', 'quota', 'weather'].map(id => facts.findIndex(f => f.id === id)) }] }
  } })
  assert.deepEqual(result.items.flatMap(item => item.readingIds), ['hydra', 'quota', 'weather'])
  assert.ok(boundText(result, readings).length <= 240)
})

test('Overview batch reduction cannot add omitted facts back', async () => {
  const mail = source('mail', 'mail', Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`field${index}`, `message ${index}`])))
  const weather = source('weather', 'weather', { temperatureC: 24 })
  const holdings = source('holdings', 'portfolio', { todayChangePercent: 0 })
  const readings = [mail, weather, holdings]
  let calls = 0
  const result = await generateHomeSelection(readings, { choose: async (_request, batch) => {
    calls++
    const selected = batch.findIndex(fact => fact.id === 'mail')
    return { items: selected < 0 ? [] : [{ sources: [selected] }] }
  } })
  assert.ok(calls > 1, 'the catalog needs batch reduction')
  assert.deepEqual(result.items.flatMap(item => item.readingIds), ['mail'])
  assert.doesNotMatch(boundText(result, readings), /0\.00%|24\.00°C/)
  assert.ok(boundText(result, readings).length <= 240)
})

test('a failed generation batch cancels siblings and reaches the source recovery boundary', async () => {
  const readings = Array.from({ length: 300 }, (_, index) => source(`source-${index}`, 'mail', { subject: `Fixture ${index}` }))
  let release, entered, calls = 0, siblingAborted = false
  const siblingStarted = new Promise(resolve => { entered = resolve })
  const failure = new Promise((_resolve, reject) => { release = () => reject(Error('synthetic selector failure')) })
  const pending = generateHomeSelection(readings, { choose: async (_request, _batch, signal) => {
    if (++calls === 1) { await siblingStarted; return failure }
    entered()
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => { siblingAborted = true; reject(signal.reason) }, { once: true }))
  } })
  await siblingStarted
  release()
  await assert.rejects(pending, /synthetic selector failure/)
  assert.equal(siblingAborted, true, 'sibling selection is cancelled')
})

test('a minimum token length bucket remains bounded for empty local text', async () => {
  const readings = [source('empty', 'mail', { subject: '' })]
  let request
  await generateHomeSelection(readings, { choose: async value => { request = value; return { items: [{ sources: [0] }] } } })
  assert.ok(request.variables[0].characters >= 32)
})

test('Overview respects an empty model selection despite live facts', async () => {
  const readings = [source('weather', 'weather', { temperatureC: 24 })]
  const result = await generateHomeSelection(readings, { choose: async () => ({ items: [] }) })
  assert.deepEqual(result, { items: [] })
})

test('a complete model selection keeps short facts within the display budget', async () => {
  const readings = Array.from({ length: 8 }, (_, index) => source(`s${index}`, 'mail', { subject: `F${index}` }))
  const result = await generateHomeSelection(readings, { choose: async () => ({ items: [{ sources: readings.map((_, i) => i) }] }) })
  assert.deepEqual(result.items.flatMap(item => item.readingIds), readings.map(reading => reading.id))
  assert.ok(boundText(result, readings).length <= 240)
})

test('Overview reports a provider error without selecting local facts', async t => {
  const readings = [source('weather', 'weather', { temperatureC: 24 })]
  const home = new HomeBriefing({ list: async () => readings, read: async id => readings.find(reading => reading.id === id),
    generate: async () => { throw Error('synthetic generation outage') }, publish() {} })
  t.after(() => home.close())
  await home.refresh()
  assert.equal(home.frame.state, 'error')
  assert.deepEqual(home.frame.items, [])
  assert.equal(home.frame.generatedAt, 0)
})

test('Jev client still supports an OpenCode Zen provider and jev-free model alias', async () => {
  const { ModelRuntime } = await import('@earendil-works/pi-coding-agent')
  const runtime = await ModelRuntime.create({ modelsPath: null, allowModelNetwork: false, refreshOnCreate: false,
    credentials: { read: async () => undefined, list: async () => [], modify: async () => { throw Error('Read only fixture') }, delete: async () => { throw Error('Read only fixture') } } })
  runtime.registerProvider('opencode', { baseUrl: 'https://magpie.local/v1/systemone' })
  let requestedUrl = null
  const fetchImpl = async (url) => {
    requestedUrl = String(url)
    return Response.json({ model: 'jev-1.13-free', answers: { test: { type: 'noul', noul: 0.85 } } })
  }
  const client = createJevClient({ runtime, env: {
    ODK_JEV_PROVIDER: 'opencode-zen', ODK_JEV_MODEL: 'jev-free',
    ODK_JEV_BASE_URL: 'https://magpie.local/v1/systemone', OPENCODE_API_KEY: 'test-zen-key',
  }, fetchImpl })
  const result = await client({ state: {}, questions: { test: { type: 'noul', instructions: 'Is this important?', criteria: { true: 'yes', false: 'no' } } } })
  assert.equal(requestedUrl, 'https://magpie.local/v1/systemone')
  assert.equal(result.answers.test.noul, 0.85)
})
