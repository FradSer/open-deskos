'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createSessionGateway } = require('../src/gateway.cjs')
const { startGatewayServer } = require('../src/server.cjs')
const { gatewaySubscribe } = require('../src/client.cjs')

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check) { const deadline = Date.now() + 2000; while (!check()) { if (Date.now() > deadline) throw Error('Gateway state timeout'); await delay(5) } }

function fixture(t, { piHistory = false, beforeReady, piRpc = false, maxRunning, receipt } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-session-gateway-'))
  const gateways = []
  t.after(async () => { for (const value of gateways.reverse()) await value.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const calls = [], runtimes = []
  const openNativeSession = async (agent, options) => {
    if (piRpc) return require('../src/native-session.cjs').openNativeSession('pi', {
      ...options, command: process.execPath, args: [path.join(__dirname, 'fixtures/native-cli.cjs'), 'pi'],
      protectCommand: (command, args) => ({ command, args }),
    })
    if (beforeReady) await beforeReady(options)
    let state = 'idle', nativeTurnId = null
    const nativeSessionId = options.nativeSessionId || randomUUID()
    const sessionFile = piHistory && agent === 'pi' ? path.join(options.sessionDirectory, nativeSessionId + '.jsonl') : undefined
    const value = {
      snapshot: () => ({ agent, nativeSessionId, nativeTurnId, state, requests: [], sessionFile }),
      prompt: async (text, { messageId }) => {
        calls.push({ agent, text, nativeSessionId })
        state = 'running'; nativeTurnId = messageId
        if (receipt) await receipt
        return { accepted: true, delivery: 'accepted', nativeSessionId, nativeTurnId }
      },
      cancel: async expected => { assert.equal(expected, nativeTurnId); state = 'idle'; nativeTurnId = null; options.onEvent({ type: 'turn-ended', outcome: 'cancelled' }); return { accepted: true } },
      close: async () => { state = 'ended' },
      emit: event => options.onEvent(event),
      complete(text, nativeMessageAt) { options.onEvent({ type: 'message', event: { kind: 'assistant', text, eventId: 'answer-' + nativeTurnId, stopReason: 'stop', ...(nativeMessageAt ? { nativeMessageAt } : {}) } }); state = 'idle'; nativeTurnId = null; options.onEvent({ type: 'turn-ended', outcome: 'finished' }) },
    }
    runtimes.push(value); options.onEvent({ type: 'ready', nativeSessionId }); return value
  }
  const inventory = { scan: async () => ({ ok: true, sessions: [], providers: [] }), history: async () => { throw Error('Unknown history') } }
  const settings = { stateDirectory: path.join(root, 'state'), inventory, openNativeSession, maxRunning }
  const gateway = createSessionGateway(settings)
  gateways.push(gateway)
  const request = data => gateway.handle({ version: 1, requestId: randomUUID(), ...data })
  return { root, settings, gateway, request, calls, runtimes, register: value => gateways.push(value) }
}

test('Pi history binds a completed journal event to its persisted message ID', async t => {
  const f = fixture(t, { piHistory: true })
  const start = await f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID() })
  const id = start.session.sessionId
  await until(() => f.gateway.snapshot(id)?.state === 'idle')
  const runtime = f.runtimes[0]
  const { sessionFile, nativeSessionId } = runtime.snapshot()
  const entries = [{ type: 'session', id: nativeSessionId, cwd: fs.realpathSync(f.root) }]
  let parentId = null
  for (const [index, prompt, nativeMessageAt] of [[1, 'Original prompt', undefined], [2, 'Same prompt', 20], [3, 'Same prompt', 30], [4, 'Same prompt', undefined]]) {
    const mutationId = randomUUID()
    await f.request({ command: 'prompt', sessionId: id, text: prompt, mutationId, expectedRevision: f.gateway.snapshot(id).revision })
    runtime.complete('Repeated answer', nativeMessageAt)
    const user = 'prompt-' + index, answer = 'persisted-' + index
    entries.push({ type: 'message', id: user, parentId, message: { role: 'user', content: prompt } },
      { type: 'message', id: answer, parentId: user, message: { role: 'assistant', timestamp: index * 10, content: [{ type: 'text', text: 'Repeated answer' }], stopReason: 'stop' } })
    parentId = answer
  }
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true })
  fs.writeFileSync(sessionFile, entries.map(entry => JSON.stringify(entry) + '\n').join(''))
  const original = fs.readFileSync(sessionFile)
  const events = (await f.request({ command: 'history', sessionId: id })).events.filter(event => event.kind === 'assistant')
  assert.deepEqual(events.map(event => event.nativeEventId), ['persisted-1', 'persisted-2', 'persisted-3', 'persisted-4'])
  assert.ok(events.every(event => event.eventId.startsWith('answer-')))
  assert.deepEqual(fs.readFileSync(sessionFile), original)
  fs.appendFileSync(sessionFile, [
    { type: 'message', id: 'only-native-prompt', parentId, message: { role: 'user', content: 'Same prompt' } },
    { type: 'message', id: 'only-native-answer', parentId: 'only-native-prompt', message: { role: 'assistant', content: [{ type: 'text', text: 'Repeated answer' }], stopReason: 'stop' } },
  ].map(entry => JSON.stringify(entry) + '\n').join(''))
  const unmatched = (await f.request({ command: 'history', sessionId: id })).events.filter(event => event.kind === 'assistant')
  assert.deepEqual(unmatched.map(event => event.nativeEventId), ['persisted-1', 'persisted-2', 'persisted-3', undefined])
})

test('all providers share durable reply, revision, cancellation, and event interfaces', async t => {
  const f = fixture(t)
  for (const agent of ['pi', 'codex', 'claude']) {
    const start = await f.request({ command: 'start', agent, project: f.root, mutationId: randomUUID() })
    assert.equal(start.ok, true)
    const id = start.session.sessionId
    await until(() => f.gateway.snapshot(id)?.state === 'idle')
    const session = f.gateway.snapshot(id), mutationId = randomUUID()
    const message = { command: 'prompt', sessionId: id, text: 'owner message', expectedRevision: session.revision, mutationId }
    assert.equal((await f.request(message)).accepted, true)
    assert.equal((await f.request(message)).accepted, true, 'a lost receipt returns the same admission')
    assert.equal(f.calls.filter(call => call.agent === agent).length, 1)
    assert.equal((await f.request({ ...message, text: 'changed content' })).ok, false)
    assert.equal((await f.request({ ...message, mutationId: randomUUID() })).ok, false, 'a stale revision cannot send again')
    const runtime = f.runtimes.at(-1)
    runtime.complete('native completion')
    const history = await f.request({ command: 'history', sessionId: id })
    assert.deepEqual(history.events.map(event => event.kind), ['user', 'assistant'])
    assert.equal(history.events[1].text, 'native completion')
    const oldPosition = history.position
    const next = f.gateway.snapshot(id)
    await f.request({ command: 'prompt', sessionId: id, text: 'second turn', mutationId: randomUUID(), expectedRevision: next.revision })
    const active = f.gateway.snapshot(id)
    f.runtimes.at(-1).emit({type:'message',event:{kind:'assistant',text:'An unfinished cancelled draft',eventId:'cancelled-draft-'+id,partial:true}})
    assert.equal((await f.request({ command: 'cancel', sessionId: id, nativeTurnId: 'another turn', mutationId: randomUUID(), expectedRevision: active.revision })).ok, false)
    assert.equal((await f.request({ command: 'cancel', sessionId: id, nativeTurnId: active.nativeTurnId, mutationId: randomUUID(), expectedRevision: active.revision })).accepted, true)
    const cancelledHistory = await f.request({ command: 'history', sessionId: id })
    assert.equal(cancelledHistory.events.some(event => event.eventId === 'cancelled-draft-' + id), false)
    const events = await f.request({ command: 'events', sessionId: id, after: oldPosition })
    assert.ok(events.records.every(record => record.position > oldPosition))
    assert.equal(f.calls.filter(call => call.agent === agent).length, 2)
    const nextMutation=randomUUID()
    await f.request({command:'prompt',sessionId:id,text:'A fresh completed owner turn',mutationId:nextMutation,expectedRevision:f.gateway.snapshot(id).revision})
    f.runtimes.at(-1).complete('Fresh completed answer')
    const resumedHistory=await f.request({command:'history',sessionId:id})
    assert.equal(resumedHistory.events.filter(event=>event.kind==='assistant').at(-1).text,'Fresh completed answer')
    assert.equal(resumedHistory.events.some(event=>event.eventId==='cancelled-draft-'+id),false)
    assert.equal(f.gateway.snapshot(id).lastTurnId,nextMutation)
  }
})

test('a known native refusal cannot claim a later owner response', async t=>{
  const f=fixture(t),start=await f.request({command:'start',agent:'pi',project:f.root,mutationId:randomUUID()})
  const id=start.session.sessionId
  await until(()=>f.gateway.snapshot(id)?.state==='idle')
  const native=f.runtimes[0],prompt=native.prompt
  native.prompt=async()=>{
    native.emit({type:'error',code:'native_request_refused'})
    throw Object.assign(Error('Known native refusal'),{code:'native_request_refused'})
  }
  const refused={command:'prompt',sessionId:id,text:'Refused owner instruction',mutationId:randomUUID(),expectedRevision:f.gateway.snapshot(id).revision}
  assert.equal((await f.request(refused)).accepted,false)
  assert.equal(f.gateway.snapshot(id).currentTurnId, null)
  assert.equal(f.gateway.snapshot(id).errorCode, 'native_request_refused')
  assert.equal((await f.request({command:'history', sessionId:id})).events.at(-1).delivery, 'refused')
  native.prompt=prompt
  const mutationId=randomUUID()
  assert.equal((await f.request({command:'prompt',sessionId:id,text:'A new valid owner instruction',mutationId,expectedRevision:f.gateway.snapshot(id).revision})).accepted,true)
  assert.equal(f.gateway.snapshot(id).errorCode, undefined)
  native.complete('A new completed answer')
  assert.equal(f.gateway.snapshot(id).lastTurnId,mutationId)
  assert.equal((await f.request(refused)).accepted,false,'the earlier refusal stays refused')
  assert.equal(f.calls.length,1)
})

test('a refused delivery during a running turn does not take its goal or completion', async t => {
  const f = fixture(t)
  const mutationId = randomUUID()
  const { session } = await f.request({ command: 'start', agent: 'pi', project: f.root, text: 'Original goal', mutationId })
  const { sessionId } = session
  await until(() => f.gateway.snapshot(sessionId).state === 'running')
  const native = f.runtimes[0]
  native.prompt = async () => { throw Object.assign(Error('Busy'), { code: 'native_turn_busy' }) }
  assert.equal((await f.request({ command: 'prompt', sessionId, text: 'Rejected', mutationId: randomUUID(),
    expectedRevision: f.gateway.snapshot(sessionId).revision })).accepted, false)
  assert.equal(f.gateway.snapshot(sessionId).currentTurnId, mutationId)
  assert.equal(f.gateway.snapshot(sessionId).latestGoal, 'Original goal')
  native.complete('Original answer')
  assert.equal(f.gateway.snapshot(sessionId).lastTurnId, mutationId)
})

for (const disposition of ['started', 'queued', 'queued-settled', 'refused', 'active']) test('Pi follow-up across settlement: ' + disposition, async t => {
  const f = fixture(t, { piRpc: true })
  const { session } = await f.request({ command: 'start', project: f.root, agent: 'pi', mutationId: randomUUID() })
  const { sessionId } = session
  const current = () => f.gateway.snapshot(sessionId)
  await until(() => current().isAlive)
  const submit = (mutationId, input) => f.request({ command: 'prompt', sessionId, mutationId,
    text: 'rpc:' + JSON.stringify(input), expectedRevision: current().revision, streamingBehavior: 'followUp' })
  const first = randomUUID(), second = randomUUID()
  const outcomes = []
  f.gateway.subscribe((value, cause) => { if (cause === 'turn-ended') outcomes.push([value.lastTurnId, value.lastTurnOutcome]) })
  const start = { type: 'agent_start' }
  const finish = text => {
    const message = { role: 'assistant', content: [{ type: 'text', text }], stopReason: 'stop' }
    return [{ type: 'message_end', message }, { type: 'agent_end', messages: [message], willRetry: false },
      { type: 'agent_settled', aborted: false }]
  }
  assert.equal((await submit(first, { disposition: 'started', events: [start] })).accepted, true)
  assert.equal(current().nativeTurnId, first)
  if (disposition === 'queued-settled') {
    assert.equal((await submit(second, { disposition: 'queued', events: finish('Combined') })).delivery, 'queued')
    await until(() => outcomes.length === 1)
    assert.deepEqual(outcomes, [[first, 'finished']])
    const { events } = await f.request({ command: 'history', sessionId })
    assert.deepEqual(events.filter(e => e.kind === 'user').map(e => [e.eventId, e.queuedFor]),
      [[first, undefined], [second, first]])
    assert.equal(events.at(-1).text, 'Combined')
    return
  }
  if (disposition === 'queued') {
    assert.equal((await submit(second, { disposition })).delivery, 'queued')
    assert.equal(current().nativeTurnId, first)
    assert.equal(current().currentTurnId, first)
    return
  }
  const response = await submit(second, { before: finish('First'), success: disposition !== 'refused',
    disposition: 'started', events: disposition === 'refused' ? [] : disposition === 'active' ? [start] : [start, ...finish('Second')] })
  if (disposition === 'refused') {
    assert.equal(response.errorCode, 'native_request_refused')
    assert.deepEqual(outcomes, [[first, 'finished']])
  } else {
    assert.equal(response.delivery, 'accepted')
    assert.equal(response.nativeTurnId, second)
    if (disposition === 'active') {
      assert.equal(current().currentTurnId, second)
      assert.equal(current().nativeTurnId, second)
      assert.equal((await f.request({ command: 'cancel', sessionId, mutationId: randomUUID(), nativeTurnId: second,
        expectedRevision: current().revision })).accepted, true)
    }
    await until(() => outcomes.length === 2)
    assert.deepEqual(outcomes, [[first, 'finished'], [second, disposition === 'active' ? 'cancelled' : 'finished']])
  }
  assert.equal(current().state, 'idle')
  assert.equal(current().nativeTurnId, null)
  const history = await f.request({ command: 'history', sessionId })
  assert.deepEqual(history.events.filter(e => e.kind === 'assistant').map(e => e.text),
    disposition === 'started' ? ['First', 'Second'] : ['First'])
})

test('a completion subscription starts at the next native turn end', async t => {
  const f = fixture(t)
  const { session } = await f.request({ command: 'start', agent: 'pi', project: f.root, text: 'First', mutationId: randomUUID() })
  const { sessionId } = session
  await until(() => f.gateway.snapshot(sessionId).state === 'running')
  f.runtimes[0].complete('Earlier')
  const server = await startGatewayServer({ stateDirectory: f.settings.stateDirectory, gateway: f.gateway })
  const records = []
  const subscription = await gatewaySubscribe({ command: 'subscribe_completions', version: 1, requestId: randomUUID(),
    projects: [f.root] }, { stateDirectory: f.settings.stateDirectory, onRecord: frame => records.push(frame) })
  try {
    await until(() => records.some(frame => frame.subscription === 'completions'))
    const mutationId = randomUUID()
    await f.request({ command: 'prompt', sessionId, text: 'Second', mutationId, expectedRevision: f.gateway.snapshot(sessionId).revision })
    f.runtimes[0].complete('Latest')
    await until(() => records.some(frame => frame.lastTurnId === mutationId))
    assert.deepEqual(records.filter(frame => frame.type === 'completion').map(frame => frame.lastTurnId), [mutationId])
  } finally {
    subscription.close()
    await server.close()
  }
})

test('a project alias selects only the same native session and its completion', async t => {
  const f = fixture(t)
  const project = path.join(f.root, 'desk')
  const sibling = project + '-other'
  const alias = path.join(f.root, 'shortcut')
  fs.mkdirSync(project)
  fs.mkdirSync(sibling)
  fs.symlinkSync(project, alias, 'junction')
  const start = async project => {
    const { session } = await f.request({ command: 'start', agent: 'pi', project, mutationId: randomUUID() })
    await until(() => f.gateway.snapshot(session.sessionId).state === 'idle')
    return session.sessionId
  }
  const sessionId = await start(alias)
  const otherId = await start(sibling)
  assert.equal(f.gateway.snapshot(sessionId).cwd, fs.realpathSync(project))
  const list = await f.request({ command: 'list', project: alias })
  assert.deepEqual(list.sessions.map(session => session.sessionId), [sessionId])
  assert.equal(list.resolvedProject, fs.realpathSync(project))
  const status = await f.request({ command: 'status', sessionId, project: alias })
  assert.equal(status.resolvedProject, list.resolvedProject)
  assert.equal(status.session.cwd, list.resolvedProject)
  assert.equal((await f.request({ command: 'status', sessionId, project: sibling })).errorCode, 'native_project_not_allowed')
  const history = await f.request({ command: 'history', sessionId, project: alias })
  assert.equal(history.ok, true)
  assert.equal(history.resolvedProject, list.resolvedProject)
  const send = (id, project) => f.request({ command: 'prompt', sessionId: id, project, text: 'Follow up',
    mutationId: randomUUID(), expectedRevision: f.gateway.snapshot(id).revision })
  assert.equal((await send(sessionId, sibling)).errorCode, 'native_project_not_allowed')
  const server = await startGatewayServer({ stateDirectory: f.settings.stateDirectory, gateway: f.gateway })
  t.after(() => server.close())
  const records = []
  const subscription = await gatewaySubscribe({ command: 'subscribe_completions', version: 1, requestId: randomUUID(),
    projects: [alias] }, { stateDirectory: f.settings.stateDirectory, onRecord: frame => records.push(frame) })
  try {
    await until(() => records.some(frame => frame.subscription === 'completions'))
    assert.equal((await send(otherId, sibling)).accepted, true)
    f.runtimes[1].complete('Other desk')
    const receipt = await send(sessionId, alias)
    assert.equal(receipt.accepted, true)
    assert.equal(receipt.resolvedProject, list.resolvedProject)
    f.runtimes[0].complete('Selected desk')
    await until(() => records.some(frame => frame.taskId === sessionId))
    assert.deepEqual(records.filter(frame => frame.type === 'completion').map(frame => frame.taskId), [sessionId])
  } finally {
    subscription.close()
  }
})

test('a pending first receipt uses one slot and a closed peer cannot publish again', async t => {
  const gate = Promise.withResolvers()
  const f = fixture(t, { maxRunning: 2, receipt: gate.promise })
  const start = text => f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID(), text })
  try {
    assert.equal((await start('First turn')).accepted, true)
    await until(() => f.calls.length === 1)
    const second = await start()
    assert.equal(second.accepted, true)
    const id = second.session.sessionId
    await until(() => f.gateway.snapshot(id).isAlive)
    assert.equal((await start()).errorCode, 'gateway_session_capacity')
    const peer = f.runtimes[1]
    peer.emit({ type: 'closed' })
    const ended = f.gateway.snapshot(id)
    assert.equal(ended.lifecycle, 'ended')
    peer.complete('Late answer')
    assert.deepEqual(f.gateway.snapshot(id), ended)
    assert.deepEqual((await f.request({ command: 'history', sessionId: id })).events, [])
    assert.equal((await start()).accepted, true)
  } finally {
    gate.resolve()
  }
})

for (const fails of [false, true]) test('end during startup ignores late ' + (fails ? 'failure' : 'readiness'), async t => {
  const gate = Promise.withResolvers()
  let signal
  const f = fixture(t, { beforeReady: async options => {
    signal = options.signal
    await gate.promise
    if (fails) throw Error('Opening stopped')
  } })
  const { session } = await f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID(), text: 'Never deliver' })
  const { sessionId } = session
  const end = await f.request({ command: 'end', sessionId, mutationId: randomUUID(), expectedRevision: session.revision })
  gate.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(end.accepted, true)
  assert.deepEqual(f.calls, [])
  assert.equal(signal.aborted, true)
  if (!fails) assert.equal(f.runtimes[0].snapshot().state, 'ended')
  const current = f.gateway.snapshot(sessionId)
  assert.equal(current.lifecycle, 'ended')
  assert.equal(current.revision, end.session.revision)
  assert.equal(current.isAlive, false)
  assert.equal(current.capabilities.resume, false)
})

test('resuming after startup failed does not deliver an earlier initial prompt', async t => {
  let attempt = 0
  const f = fixture(t, { beforeReady: () => { if (!attempt++) throw Error('Not ready') } })
  const { session } = await f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID(), text: 'Old prompt' })
  const { sessionId } = session
  await until(() => f.gateway.snapshot(sessionId).lifecycle === 'interrupted')
  const resumed = await f.request({ command: 'resume', sessionId, mutationId: randomUUID(), expectedRevision: f.gateway.snapshot(sessionId).revision })
  assert.equal(resumed.accepted, true)
  await until(() => f.gateway.snapshot(sessionId).isAlive)
  assert.deepEqual(f.calls, [])
})

test('two clients can read the same admission with different envelope key order', async t => {
  const f = fixture(t)
  const { session } = await f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID() })
  const { sessionId, cwd: project } = session
  await until(() => f.gateway.snapshot(sessionId)?.state === 'idle')
  const expectedRevision = f.gateway.snapshot(sessionId).revision
  const mutationId = randomUUID(), text = 'Owner follow-up'
  const original = await f.request({ command: 'prompt', project, sessionId, mutationId, text, expectedRevision })
  assert.equal(original.accepted, true)
  const retry = await f.gateway.handle({ command: 'prompt', sessionId, expectedRevision, project, mutationId, text, version: 1, requestId: randomUUID() })
  assert.equal(retry.accepted, true)
  assert.equal(retry.session.revision, original.session.revision)
  assert.notEqual(retry.requestId, original.requestId)
  assert.equal(f.calls.length, 1)
})

test('native decision receipts compare nested fields and preserve array order', async t => {
  const f = fixture(t)
  const { session } = await f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID() })
  await until(() => f.gateway.snapshot(session.sessionId)?.state === 'idle')
  let calls = 0
  f.runtimes[0].respond = async () => { calls++; return { accepted: true } }
  const identity = { command: 'respond', sessionId: session.sessionId, nativeRequestId: 'decision',
    expectedRevision: f.gateway.snapshot(session.sessionId).revision, mutationId: randomUUID() }
  const respond = response => f.request({ ...identity, response })
  assert.equal((await respond({ answers: ['first', 'second'], confirmed: true })).accepted, true)
  assert.equal((await respond({ confirmed: true, answers: ['first', 'second'] })).accepted, true)
  assert.equal((await respond({ confirmed: true, answers: ['second', 'first'] })).errorCode, 'mutation_identity_reused')
  assert.equal((await respond({ confirmed: false, answers: ['first', 'second'] })).errorCode, 'mutation_identity_reused')
  assert.equal(calls, 1)
})

test('a saved pre-upgrade receipt still matches its original request', async t => {
  const f = fixture(t)
  const saved = { version: 1, command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID() }
  const digest = require('node:crypto').createHash('sha256').update(JSON.stringify(saved)).digest('hex')
  const store = require('../src/state-store.cjs').createStateStore(f.settings.stateDirectory)
  store.write('mutations', saved.mutationId, { digest, state: 'started', at: Date.now() })
  assert.equal((await f.request(saved)).delivery, 'unconfirmed')
  assert.equal((await f.request({ ...saved, agent: 'codex' })).errorCode, 'mutation_identity_reused')
  assert.equal(f.runtimes.length, 0)
})

test('a gateway restart preserves receipts and never replays an owner prompt', async t => {
  const f = fixture(t), start = await f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID() })
  const id = start.session.sessionId
  await until(() => f.gateway.snapshot(id)?.state === 'idle')
  const message = { command: 'prompt', sessionId: id, text: 'once', mutationId: randomUUID(), expectedRevision: f.gateway.snapshot(id).revision }
  assert.equal((await f.request(message)).accepted, true)
  await f.gateway.close()
  const restored = createSessionGateway(f.settings)
  f.register(restored)
  const reply = await restored.handle({ version: 1, requestId: randomUUID(), ...message })
  assert.equal(reply.accepted, true)
  assert.equal(f.calls.length, 1)
  assert.equal(restored.snapshot(id).lifecycle, 'interrupted')
  const nativeId=restored.snapshot(id).nativeSessionId,mutationId=randomUUID()
  const resumed=await restored.handle({version:1,requestId:randomUUID(),command:'resume',sessionId:id,project:restored.snapshot(id).cwd,text:'A distinct owner turn',mutationId,expectedRevision:restored.snapshot(id).revision})
  assert.equal(resumed.accepted,true)
  await until(()=>f.calls.length===2)
  f.runtimes.at(-1).complete('The new owner result')
  assert.equal(restored.snapshot(id).lastTurnId,mutationId,'a resumed answer belongs to its own admitted mutation')
  assert.equal(restored.snapshot(id).nativeSessionId,nativeId)
  assert.equal((await restored.handle({version:1,requestId:randomUUID(),...message})).accepted,true,'the old admission receipt remains unchanged')
  assert.equal(f.calls.length,2,'recovery never replays the old instruction')
})

test('event paging advances only through delivered records', async t => {
  const f = fixture(t), start = await f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID() })
  const id = start.session.sessionId
  await until(() => f.gateway.snapshot(id)?.state === 'idle')
  const before = (await f.request({ command: 'history', sessionId: id })).position
  for (let index = 0; index < 5; index++) f.runtimes[0].emit({ type: 'message', event: { kind: 'assistant', text: String(index), eventId: 'message-' + index } })
  const received = []; let after = before
  do {
    const page = await f.request({ command: 'events', sessionId: id, after, limit: 2 })
    assert.equal(page.ok, true)
    received.push(...page.records)
    assert.equal(page.position, page.records.at(-1)?.position || after)
    after = page.position
    if (!page.hasMore) break
  } while (received.length < 10)
  assert.equal(received.length, 5)
  assert.equal(new Set(received.map(record => record.position)).size, 5)
})

test('continuing an imported history retains that native conversation before the new owner message', async t => {
  const f = fixture(t), sessionId = randomUUID(), nativeSessionId = randomUUID()
  const session = { sessionId, agent: 'codex', nativeSessionId, name: 'Original native title', cwd: f.root, isAlive: false, status: 'unknown', revision: 'a'.repeat(64) }
  f.settings.inventory.scan = async () => ({ sessions: [session], providers: [] })
  f.settings.inventory.source = () => ({ file: f.root + '/native.jsonl' })
  f.settings.inventory.history = async () => ({ events: [{ kind: 'assistant', text: 'Earlier native answer', eventId: 'earlier-native-answer' }] })
  const response = await f.request({ command: 'resume', sessionId, mutationId: randomUUID(), expectedRevision: session.revision, text: 'Continue the original work' })
  assert.equal(response.ok, true)
  await until(() => f.calls.length === 1)
  f.runtimes[0].complete('New native answer')
  const history = await f.request({ command: 'history', sessionId })
  assert.deepEqual(history.events.map(event => event.text), ['Earlier native answer', 'Continue the original work', 'New native answer'])
  assert.equal(f.gateway.snapshot(sessionId).nativeSessionId, nativeSessionId)
  assert.equal(f.gateway.snapshot(sessionId).name, session.name)
  const revision = f.gateway.snapshot(sessionId).revision
  session.name = 'Renamed from Codex'
  const [owned] = (await f.request({ command: 'list' })).sessions
  assert.equal(owned.name, session.name)
  assert.equal(owned.revision, revision)
})

test('the gateway reads names from its own persisted Pi session without changing the revision', async t => {
  const f = fixture(t), id = randomUUID(), nativeId = randomUUID()
  const state = fs.realpathSync(f.settings.stateDirectory)
  const pi = path.join(state, 'native', 'pi', 'sessions')
  fs.mkdirSync(pi, { recursive: true })
  const sessionFile = path.join(pi, 'owned.jsonl')
  const append = row => fs.appendFileSync(sessionFile, JSON.stringify(row) + '\n')
  append({ type: 'session', id: nativeId, cwd: f.root })
  append({ type: 'session_info', name: 'Owned Pi name' })
  fs.writeFileSync(path.join(state, 'sessions', id + '.json'), JSON.stringify({
    sessionId: id, nativeSessionId: nativeId, agent: 'pi', cwd: f.root, nativeSessionFile: sessionFile,
    state: 'ended', lifecycle: 'ended', controlEpoch: 1, position: 0,
  }))
  const recovered = createSessionGateway(f.settings)
  f.register(recovered)
  const first = recovered.snapshot(id)
  assert.equal(first.name, 'Owned Pi name')
  append({ type: 'session_info', name: 'Changed Pi name' })
  const second = recovered.snapshot(id)
  assert.equal(second.name, 'Changed Pi name')
  assert.equal(second.revision, first.revision)
  assert.equal(second.nativeSessionFile, undefined)
})

test('Pi recovery prefers the original native reason over a later synthetic stop in an older journal', async t => {
  const f = fixture(t, { piHistory: true })
  const start = await f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID() })
  const sessionId = start.session.sessionId
  await until(() => f.gateway.snapshot(sessionId)?.state === 'idle')
  const runtime = f.runtimes[0]
  const mutationId = randomUUID()
  await f.request({ command: 'prompt', text: 'New owner turn', sessionId, mutationId, expectedRevision: f.gateway.snapshot(sessionId).revision })
  const event = { kind: 'assistant', eventId: 'answer-' + mutationId, text: 'Cut short', partial: false }
  runtime.emit({ type: 'message', event: { ...event, stopReason: 'length' } })
  runtime.complete(event.text)
  await f.gateway.close()
  const journal = path.join(f.settings.stateDirectory, 'events', sessionId + '.jsonl')
  const original = fs.readFileSync(journal)
  const recovered = createSessionGateway(f.settings)
  f.register(recovered)
  const request = fields => recovered.handle({ version: 1, requestId: randomUUID(), sessionId, ...fields })
  const history = await request({ command: 'history' })
  assert.deepEqual(history.events.filter(item => item.kind === 'assistant').map(item => item.stopReason), ['length'])
  const page = await request({ command: 'events', after: 0 })
  assert.ok(!page.records.some(row => row.event.event?.stopReason === 'stop'))
  assert.equal(page.records.findLast(row => row.event.type === 'turn-ended').event.outcome, 'failed')
  assert.equal(recovered.snapshot(sessionId).lastTurnOutcome, 'failed')
  assert.equal(recovered.snapshot(sessionId).lastTurnId, mutationId)
  assert.deepEqual(fs.readFileSync(journal), original)
})

test('a Pi tool preamble cannot claim a matching persisted reply identity', async t => {
  const f = fixture(t, { piHistory: true })
  const start = await f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID() })
  const sessionId = start.session.sessionId
  await until(() => f.gateway.snapshot(sessionId)?.state === 'idle')
  const runtime = f.runtimes[0], { sessionFile, nativeSessionId } = runtime.snapshot()
  await f.request({ command: 'prompt', sessionId, text: 'Open', mutationId: randomUUID(), expectedRevision: f.gateway.snapshot(sessionId).revision })
  runtime.complete('Opening', 55)
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true })
  fs.writeFileSync(sessionFile, [
    { type: 'session', id: nativeSessionId, cwd: fs.realpathSync(f.root) },
    { type: 'message', id: 'prompt', message: { role: 'user', content: 'Open' } },
    { type: 'message', parentId: 'prompt', id: 'preamble', message: { role: 'assistant', timestamp: 55, stopReason: 'stop',
      content: [{ type: 'text', text: 'Opening' }, { type: 'toolCall', id: 'unresolved', name: 'read' }] } },
  ].map(entry => JSON.stringify(entry) + '\n').join(''))
  const { events } = await f.request({ command: 'history', sessionId })
  assert.equal(events.at(-1).nativeEventId, undefined)
})

test('a successful Pi retry cannot be hidden behind a silent failed attempt draft', async t => {
  const f = fixture(t)
  const first = await f.request({ command: 'start', agent: 'pi', project: f.root, mutationId: randomUUID(), text: 'Retry me' })
  const id = first.session.sessionId
  await until(() => f.calls.length === 1)
  const runtime = f.runtimes[0]
  runtime.emit({ type: 'message', event: { kind: 'assistant', partial: true, text: 'Retry draft', eventId: 'first-attempt' } })
  runtime.complete('Recovered')
  const { events } = await f.request({ command: 'history', sessionId: id })
  assert.deepEqual(events.map(event => event.text), ['Retry me', 'Recovered'])
  assert.equal(events.at(-1).stopReason, 'stop')
})
