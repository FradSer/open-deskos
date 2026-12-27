import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { Harness, MemoryStorage } from '@earendil-works/pi-durable'
import { checkJevAuthentication, createJevClient } from '../src/jev-client.mjs'
import { createJudgmentClient } from '../src/judgment-client.mjs'

const request = {
  state: { owner: 'private-owner@example.invalid', password: 'private-value' },
  questions: { check: { type: 'noul', instructions: 'Check the task.', criteria: { true: 'Yes', false: 'No' } } },
}
const answers = { check: { type: 'noul', noul: 0.85 } }
const createRuntime = ModelRuntime.create.bind(ModelRuntime)
const isolatedRuntime = () => createRuntime({
  modelsPath: null, allowModelNetwork: false, refreshOnCreate: false,
  credentials: {
    read: async id => id === 'typesafe' ? { type: 'api_key', key: 'synthetic-native-key' } : undefined,
    list: async () => [],
    modify: async () => { throw Error('Read-only test store') },
    delete: async () => { throw Error('Read-only test store') },
  },
})

// Observe real Pi commits, including intermediate records and startup checks.
function observe(t) {
  const opened = t.mock.method(Harness, 'open')
  const committed = t.mock.method(MemoryStorage.prototype, 'commit')
  const closed = t.mock.method(MemoryStorage.prototype, 'close')
  return count => {
    const stores = opened.mock.calls.map(call => call.arguments[0])
    assert.equal(stores.length, count)
    assert.equal(new Set(stores).size, count)
    assert.ok(stores.every(store => store instanceof MemoryStorage))
    assert.equal(closed.mock.callCount(), count)
    const writes = committed.mock.calls.flatMap(call => call.arguments[0].flat())
    const jobs = writes.filter(write => write.type === 'task' && write.value.state.status === 'running')
    assert.equal(jobs.length, count)
    assert.ok(jobs.every(job => job.value.abandonOnRestart === true))
    assert.ok(!writes.some(write => write.type === 'submission' || write.type === 'entry'))
    assert.doesNotMatch(JSON.stringify(writes), /private-owner|private-value|synthetic-native-key|private-diagnostic|Check the task/)
  }
}

test('a typed Jev batch and the public startup check run as separate single-use Durable tasks', async t => {
  const verify = observe(t)
  const batch = { ...request, questions: { ...request.questions,
    route: { type: 'choice', instructions: 'Select a route.', criteria: { chat: 'Chat', work: 'Task' } },
    priority: { type: 'score', instructions: 'Rate urgency.', criteria: ['Routine', 'Urgent'] },
  } }
  const reply = { ...answers,
    route: { type: 'choice', choice: 'chat', probabilities: { chat: 0.9, work: 0.1 }, confidence: 0.9 },
    priority: { type: 'score', score: 0.2, confidence: 0.8 },
  }
  const requests = []
  const server = createServer(async (req, res) => {
    let payload = ''
    for await (const chunk of req) payload += chunk
    requests.push({ url: req.url, headers: req.headers, payload })
    const result = JSON.parse(payload).questions.startup ? { startup: answers.check } : reply
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ model: 'jev-latest', answers: result, diagnostic: 'private-diagnostic' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const runtime = await isolatedRuntime()
  t.after(() => runtime.dispose())
  const classify = t.mock.method(runtime, 'classify')
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1/systemone'
  const options = {
    runtime, env: { ODK_JEV_BASE_URL: endpoint, TYPESAFE_API_KEY: 'synthetic-ambient' },
    fetchImpl(url, init) {
      assert.equal(String(url), endpoint)
      assert.equal(init.redirect, 'error')
      return fetch(url, init)
    },
  }
  assert.deepEqual(await createJevClient(options)(batch), { model: 'jev-latest', answers: reply })
  assert.deepEqual(await checkJevAuthentication(options), { status: 'verified' })
  assert.equal(classify.mock.callCount(), 2)
  assert.equal(requests.length, 2)
  assert.match(requests[0].payload, /ODK_.*_EMAIL_/)
  for (const { headers, payload } of requests) {
    assert.ok(headers['x-client-name'])
    assert.equal(headers.authorization, 'Bearer synthetic-native-key')
    assert.doesNotMatch(payload, /private-value|private-owner|synthetic-native-key/)
  }
  verify(2)
})

test('a replacement ModelRuntime supplies the next judgment and the client never disposes a host runtime', async t => {
  const first = await isolatedRuntime(), next = await isolatedRuntime()
  t.after(() => Promise.all([first.dispose(), next.dispose()]))
  const calls = [first, next].map(runtime => t.mock.method(runtime, 'classify'))
  const releases = [first, next].map(runtime => t.mock.method(runtime, 'dispose'))
  let active = first
  const ask = createJevClient({ env: {}, runtime: () => active, fetchImpl: async () => Response.json({ model: 'jev-latest', answers }) })
  await ask(request)
  active = next
  await ask(request)
  assert.deepEqual(calls.map(fn => fn.mock.callCount()), [1, 1])
  assert.deepEqual(releases.map(fn => fn.mock.callCount()), [0, 0])
})

test('owned runtimes close after a result or refusal and failure categories contain no provider detail', async t => {
  const verify = observe(t)
  const releases = []
  t.mock.method(ModelRuntime, 'create', async () => {
    const runtime = await isolatedRuntime()
    releases.push(t.mock.method(runtime, 'dispose'))
    return runtime
  })
  let status = 200, calls = 0
  const ask = createJevClient({ env: {}, fetchImpl: async () => {
    calls++
    return Response.json({ model: 'jev-latest', answers, diagnostic: 'private-diagnostic' }, { status })
  } })
  await ask(request)
  for (const [code, category] of [[401, 'auth_rejected'], [429, 'rate_limited'], [400, 'request_rejected'], [503, 'upstream']]) {
    status = code
    await assert.rejects(ask(request), error => error.code === category && !error.message.includes('private-diagnostic'))
  }
  assert.equal(calls, 5)
  assert.deepEqual(releases.map(fn => fn.mock.callCount()), [1, 1, 1, 1, 1])
  verify(5)
})

test('one failed Durable request selects the ordinary fallback and does not replay Jev', async t => {
  const verify = observe(t)
  const runtime = await isolatedRuntime()
  t.after(() => runtime.dispose())
  let primary = 0, fallback = 0
  const client = createJudgmentClient({
    env: {}, model: () => 'fixture/ordinary',
    createJev: () => createJevClient({ runtime, env: {}, fetchImpl: async () => {
      primary++
      return new Response('private-diagnostic', { status: 429 })
    } }),
    generate: async () => { fallback++; return { answers } },
  })
  for (let i = 0; i < 2; i++) assert.equal((await client.request(request)).model, 'fixture/ordinary')
  assert.equal(primary, 1)
  assert.equal(fallback, 2)
  verify(1)
})

test('cancellation drains the classifier without fallback and a deadline reports a timeout', { timeout: 5000 }, async t => {
  const runtime = await isolatedRuntime()
  t.after(() => runtime.dispose())
  const verify = observe(t)
  const started = Promise.withResolvers()
  const controller = new AbortController()
  let releases = 0, fallback = 0
  const options = {
    runtime, env: { ODK_JEV_TIMEOUT_MS: '1000' },
    fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
      started.resolve()
      signal.addEventListener('abort', () => { releases++; reject(signal.reason) }, { once: true })
    }),
  }
  const client = createJudgmentClient({ env: options.env, model: () => 'fixture/ordinary',
    createJev: () => createJevClient(options), generate: async () => { fallback++; return { answers } } })
  const pending = client.request({ ...request, signal: controller.signal })
  await started.promise
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(fallback, 0)
  assert.equal(releases, 1)
  assert.deepEqual(await checkJevAuthentication(options), { status: 'unavailable', reason: 'timeout' })
  assert.equal(releases, 2)
  verify(2)
})

test('the analysis deadline releases a non-cooperative runtime lookup and discards its late result', async t => {
  const late = Promise.withResolvers()
  const lookup = createJevClient({ env: { ODK_JEV_TIMEOUT_MS: '1000' }, runtime: () => late.promise })
  let fallback = false
  const delayed = setTimeout(() => { fallback = true; late.resolve(null) }, 3000)
  t.after(() => { clearTimeout(delayed); late.resolve(null) })
  await assert.rejects(lookup(request), { code: 'timeout' })
  assert.equal(fallback, false)
})

test('the analysis deadline closes the Durable classifier even when its provider ignores abort', async t => {
  const runtime = await isolatedRuntime()
  t.after(() => runtime.dispose())
  const verify = observe(t)
  const delayed = Promise.withResolvers()
  let fallback = false
  const release = setTimeout(() => { fallback = true; delayed.resolve(Response.json({ model: 'jev-latest', answers })) }, 3000)
  t.after(() => { clearTimeout(release); delayed.resolve(Response.json({ model: 'jev-latest', answers })) })
  const lookup = createJevClient({ env: { ODK_JEV_TIMEOUT_MS: '1000' }, runtime, fetchImpl: () => delayed.promise })
  await assert.rejects(lookup(request), { code: 'timeout' })
  assert.equal(fallback, false)
  verify(1)
})

test('a cancelled response releases even a stream that does not observe the fetch signal', async t => {
  const started = Promise.withResolvers()
  const controller = new AbortController()
  let pendingBody, cancelled = 0
  const runtime = await isolatedRuntime()
  t.after(() => runtime.dispose())
  const ask = createJevClient({ runtime, env: {}, fetchImpl: async () => new Response(new ReadableStream({
    pull(body) { pendingBody = body; started.resolve() },
    cancel() { cancelled++ },
  }, { highWaterMark: 0 })) })
  const pending = ask({ ...request, signal: controller.signal })
  await started.promise
  controller.abort()
  const release = setTimeout(() => { if (!cancelled) pendingBody.close() }, 150)
  t.after(() => clearTimeout(release))
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(cancelled, 1)
})

test('cancellation during owned runtime cleanup discards the completed answer', async t => {
  const controller = new AbortController()
  t.mock.method(ModelRuntime, 'create', async () => {
    const runtime = await isolatedRuntime()
    const dispose = runtime.dispose.bind(runtime)
    runtime.dispose = async () => { controller.abort(); await dispose() }
    return runtime
  })
  const ask = createJevClient({ env: {}, fetchImpl: async () => Response.json({ model: 'jev-latest', answers }) })
  await assert.rejects(ask({ ...request, signal: controller.signal }), { name: 'AbortError' })
})
