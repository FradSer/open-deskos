import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PersonalAgentService } from '../src/service.mjs'
import { sessionAdapter } from '../src/agent.mjs'
import { transcribe } from '../src/transcribe.mjs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fixture(overrides = {}) {
  const calls = []
  const recording = { stop: async () => 'audio.wav', cleanup: async () => calls.push('cleanup'), done: new Promise(() => {}) }
  const service = new PersonalAgentService({ record: async () => recording, transcribe: async () => 'hello', prompt: async text => { calls.push(text) }, ...overrides })
  service.subscribe(s => calls.push(s.state))
  return { service, calls }
}

for (const source of ['text', 'voice']) test('stop only the active ' + source + ' generation and drain it before another turn', async () => {
  const pending = Promise.withResolvers(), started = Promise.withResolvers()
  let stops = 0, drafts, projections = 0, turns = 0
  const { service } = fixture({
    prompt: async (_text, emit, _reply, owner) => {
      if (++turns > 1) return 'current'
      drafts = emit
      emit('partial reply')
      started.resolve(owner.id)
      return pending.promise
    },
    stopTurn: () => { stops++; return true },
    projectReply: async () => { projections++ },
  })
  if (source === 'text') service.sendText('first')
  else {
    await service.toggle()
    assert.equal(service.status.stopInput, undefined)
    void service.toggle()
  }
  const id = await started.promise
  assert.equal(service.status.stopInput, true)
  assert.equal(service.stopTurn('previous'), false)
  assert.equal(service.stopTurn(id), true)
  assert.equal(service.stopTurn(id), false)
  assert.equal(service.status.stopInput, undefined)
  assert.equal(service.sendText('too early'), false)
  assert.equal(stops, 1)
  drafts('late draft')
  pending.resolve('late answer')
  await service.pending
  assert.equal(service.status.state, 'idle')
  assert.match(service.status.message, /已停止生成/)
  assert.equal(service.status.ownerTurnId, id)
  assert.equal(projections, 0)
  assert.equal(service.sendText('second'), true)
  assert.equal(service.stopTurn(id), false)
  await service.pending
  assert.equal(service.status.message, 'current')
  assert.equal(projections, 1)
  await service.close()
})

for (const source of ['text', 'voice']) test('first visible ' + source + ' draft can stop a short stream before its terminal event', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const ready = Promise.withResolvers(), response = Promise.withResolvers()
  let terminal, stopped, emit
  const finish = reason => { terminal ??= reason; response.resolve('finished') }
  const { service } = fixture({
    prompt: (_text, snapshot) => {
      emit = snapshot
      snapshot('partial')
      setTimeout(() => finish('stop'), 60)
      ready.resolve()
      return response.promise
    },
    stopTurn: () => { finish('aborted'); return true },
  })
  service.subscribe(status => {
    if (status.stopInput && status.message) stopped = service.stopTurn(status.ownerTurnId)
  })
  if (source === 'text') service.sendText('first')
  else { await service.toggle(); void service.toggle() }
  await ready.promise
  assert.equal(stopped, undefined, 'publishing a draft must not reenter the prompt callback')
  t.mock.timers.tick(100)
  assert.equal(terminal, 'aborted')
  assert.equal(stopped, true)
  emit('late')
  t.mock.timers.tick(100)
  assert.equal(service.status.message, '')
  await service.pending
  assert.match(service.status.message, /已停止生成/)
  await service.close()
})

test('only the first stoppable draft bypasses the update interval', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const done = Promise.withResolvers()
  let emit
  const { service } = fixture({
    prompt: (_text, snapshot) => { emit = snapshot; return done.promise },
    stopTurn: () => true,
  })
  service.sendText('stream')
  emit('first')
  t.mock.timers.tick(0)
  assert.equal(service.status.message, 'first')
  emit('second')
  emit('third')
  t.mock.timers.tick(99)
  assert.equal(service.status.message, 'first')
  t.mock.timers.tick(1)
  assert.equal(service.status.message, 'third')
  emit('pending')
  assert.equal(service.stopTurn(service.status.ownerTurnId), true)
  t.mock.timers.tick(100)
  assert.equal(service.status.message, '')
  done.resolve('late')
  await service.pending
  await service.close()
})

test('the display withdraws Stop before asynchronous completion cleanup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const cleanup = Promise.withResolvers(), release = Promise.withResolvers()
  let notify
  const adapter = sessionAdapter({
    subscribe(fn) { notify = fn; return () => {} },
    async prompt() { notify({ type: 'message_end', message: {
      role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Final only' }],
    } }) },
    abort() { assert.fail('A terminal answer cannot be cancelled') },
  }, { async beginTurn(text) {
    if (!text) { cleanup.resolve(); await release.promise }
  } })
  const { service } = fixture(adapter)
  t.after(() => service.close())
  service.sendText('short reply')
  await cleanup.promise
  const id = service.status.ownerTurnId
  try {
    t.mock.timers.tick(100)
    assert.equal(service.status.stopInput, undefined)
    assert.equal(service.status.message, '', 'a completed answer cannot appear as a stoppable draft')
    assert.equal(service.stopTurn(id), false)
    assert.equal(service.sendText('too early'), false)
  } finally {
    release.resolve()
    await service.pending
  }
  assert.equal(service.status.message, 'Final only')
  assert.equal(service.status.state, 'idle')
})

test('a failed delegation stop cannot reverse the owner stop or republish its control', async t => {
  const log = t.mock.method(console, 'warn', () => {})
  const ready = Promise.withResolvers(), release = Promise.withResolvers()
  let advertised
  const adapter = sessionAdapter({ abort() {} }, {
    beginTurn() {},
    async prepareTurn() { ready.resolve(); await release.promise },
    stopThreadSubagents() {
      advertised = service.status.stopInput
      throw Error('private-task')
    },
  })
  const { service } = fixture(adapter)
  t.after(() => service.close())
  service.sendText('hello')
  await ready.promise
  try {
    assert.equal(service.stopTurn(service.status.ownerTurnId), true)
    assert.equal(advertised, undefined)
    assert.equal(service.status.stopInput, undefined)
    assert.equal(log.mock.callCount(), 1)
    assert.doesNotMatch(JSON.stringify(log.mock.calls[0].arguments), /private-task/)
  } finally {
    release.resolve()
    await service.pending
  }
  assert.match(service.status.message, /已停止生成/)
})

test('a delivery acknowledgment revokes the ordinary stop control and queued first draft', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let owner, complete
  const { service } = fixture({
    prompt: (_text, emit, _reply, current) => { owner = current; emit('draft'); return new Promise(resolve => { complete = resolve }) },
    stopTurn: () => assert.fail('delivery cannot be undone by a generation stop'),
  })
  service.sendText('follow up')
  assert.equal(service.status.stopInput, true)
  owner.requireDeliveryAcknowledgement()
  t.mock.timers.tick(100)
  assert.equal(service.status.message, '')
  assert.equal(service.status.stopInput, undefined)
  assert.equal(service.stopTurn(owner.id), false)
  complete('delivery tracked')
  await service.pending
  await service.close()
})

test('capture completion releases the same foreground watch as typed input', async () => {
  for (const failure of ['none', 'microphone', 'transcribe', 'prompt']) {
    let busy, fail
    const { service } = fixture({
      record: async () => ({
        done: new Promise((_resolve, reject) => { fail = reject }), stop: async () => 'audio.wav',
        async cleanup() { assert.equal(busy, true) },
      }),
      transcribe: async () => { if (failure === 'transcribe') throw Error('unavailable'); return 'speech' },
      prompt: async () => { if (failure === 'prompt') throw Error('failed'); return 'answer' },
    })
    service.attachWatch({ setBusy(value) { busy = value }, interact() {} })
    await service.toggle()
    if (failure === 'microphone') {
      fail(Error('unavailable'))
      await new Promise(resolve => setImmediate(resolve))
    } else await service.toggle()
    await service.pending
    assert.equal(service.status.state, failure === 'none' ? 'idle' : 'error')
    assert.equal(busy, false, failure)
    assert.equal(service.sendText('next'), true)
    await service.pending
    assert.equal(busy, false)
    await service.close()
  }
})

test('a synchronous follow-up at completion keeps the new turn busy', async () => {
  let busy, release, next
  const { service } = fixture({
    prompt: async text => text === 'hello' ? 'first' : new Promise(resolve => { release = resolve }),
  })
  service.attachWatch({ setBusy(value) { busy = value }, interact() {} })
  service.subscribe(status => {
    if (status.state === 'idle' && status.message === 'first') next = service.sendText('second')
  })
  service.sendText('hello')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(next, true)
  assert.equal(busy, true)
  release('done')
  await service.pending
  assert.equal(busy, false)
  await service.close()
})

test('reply actions revalidate current host identity and start separate owner turns',async()=>{
 let actions=[{id:'a'.repeat(64),label:'确认叫车',text:'确认叫车 快车 123456',context:'A → B · 快车 · 20元',expiresAt:Date.now()+60000}];
 const requests=[];let finish;
 const {service}=fixture({getReplyActions:()=>actions,prompt:async(text,_snapshot,_reply,owner)=>{requests.push({text,owner});return new Promise(resolve=>{finish=resolve})}});
 service.setState('idle','等待确认');assert.equal(service.status.replyActions[0].label,'确认叫车');
 assert.equal(Object.hasOwn(service.status.replyActions[0],'text'),false,'commands stay on the resident host');
 assert.equal(service.sendReplyAction('b'.repeat(64)),false);
 const applications={host:{name:'WIN',platform:'win32'}};
 assert.equal(service.sendReplyAction(actions[0].id,applications),true);
 assert.equal(service.sendReplyAction(actions[0].id,applications),false,'a second click cannot start another turn');
 assert.deepEqual(service.status.replyActions,[]);assert.equal(requests[0].text,'确认叫车 快车 123456');
 assert.equal(requests[0].owner.applications,applications);
 actions=[];finish('订单状态');await service.pending;
 assert.equal(service.sendReplyAction('a'.repeat(64)),false,'an old rendered control cannot return');
 await service.close();
});

test('a remote recording reserves the shared turn and stop requests do not wait for upload',async()=>{
 let ready,stops=0,cleanups=0,transcriptions=0,prompts=0,localRecords=0
 const recording={done:new Promise(resolve=>{ready=resolve}),stop:async()=> 'remote.wav',cleanup:async()=>{cleanups++}}
 const {service}=fixture({record:async()=>{localRecords++;throw Error('No local capture')},transcribe:async()=>{transcriptions++;return 'Remote speech'},prompt:async()=>{prompts++;return 'Central answer'}})
 assert.equal(service.reserveRemoteRecording(recording,()=>{stops++}),true)
 assert.equal(service.status.state,'recording');assert.equal(service.sendText('Concurrent input'),false)
 assert.equal(service.reserveRemoteRecording(recording,()=>{}),false)
 await service.toggle();assert.equal(stops,1);assert.equal(transcriptions,0);assert.equal(service.status.state,'recording');assert.equal(localRecords,0)
 ready();await new Promise(resolve=>setImmediate(resolve));await service.pending
 assert.equal(transcriptions,1);assert.equal(prompts,1);assert.equal(cleanups,1);assert.equal(service.status.state,'idle');assert.equal(service.status.message,'Central answer');await service.close()
})

test('typed and synthetic remote voice turns retain only their own originating applications', async () => {
  const contexts = []
  let ready
  const applications = Object.freeze({ host: { name: 'WIN', platform: 'win32' }, request: async () => ({ ok: true }) })
  const recording = { done: new Promise(resolve => { ready = resolve }), stop: async () => 'synthetic.wav', cleanup: async () => {} }
  const { service } = fixture({ transcribe: async () => 'Synthetic speech', prompt: async (_text, _snapshot, _reply, owner) => { contexts.push(owner.applications); return 'Done' } })
  service.sendText('On this desk', undefined, applications)
  await service.pending
  assert.equal(contexts[0], applications)
  assert.equal(service.reserveRemoteRecording(recording, () => {}, applications), true)
  ready(); await new Promise(resolve => setImmediate(resolve)); await service.pending
  assert.equal(contexts[1], applications)
  service.sendText('Central desk')
  await service.pending
  assert.equal(contexts[2], undefined)
  await service.close()
})

test('remote capture cancellation rejects stale identities and prevents late transcription',async()=>{
 let ready,cleanups=0,transcriptions=0
 const recording={done:new Promise(resolve=>{ready=resolve}),stop:async()=> 'cancelled.wav',cleanup:async()=>{cleanups++}}
 const {service}=fixture({transcribe:async()=>{transcriptions++;return 'must not run'}})
 service.reserveRemoteRecording(recording,()=>{})
 assert.equal(await service.cancelRemoteRecording({}),false);assert.equal(service.status.state,'recording')
 assert.equal(await service.cancelRemoteRecording(recording),true);assert.equal(cleanups,1)
 assert.equal(service.status.state,'idle');assert.equal(service.status.message,'');assert.equal(service.status.voiceFailure,undefined)
 assert.equal(service.sendText('Continue after cancellation'),true);await service.pending;assert.equal(service.status.state,'idle')
 ready();await new Promise(resolve=>setImmediate(resolve));assert.equal(transcriptions,0)
 await service.toggle();assert.equal(service.status.state,'recording');assert.equal(await service.cancelRemoteRecording(recording),false)
 await service.close()
})

test('child activity stays separate from conversation state and clears during service shutdown', async () => {
  const { service } = fixture()
  service.setState('thinking', 'Current reply', 'Current request')
  const tasks = [{ taskId: '64a7f377-3169-447c-9b85-547a2454c28f', identity: { id: 'reporter', name: 'Reporter', avatar: 'book', revision: 'a'.repeat(64) }, state: 'running', updatedAt: new Date().toISOString() }]
  service.publishAgents(tasks)
  assert.equal(service.status.state, 'thinking')
  assert.equal(service.status.message, 'Current reply')
  assert.deepEqual(service.status.agents, { state: 'live', tasks })
  service.setState('idle', 'Final reply')
  assert.deepEqual(service.status.agents.tasks, tasks)
  await service.close()
  assert.deepEqual(service.status.agents, { state: 'unavailable', tasks: [] })
  service.publishAgents(tasks)
  assert.deepEqual(service.status.agents.tasks, [])
})

test('recording cleanup failure remains an error and blocks a later input until release',async()=>{
 let failed=true
 const recording={done:new Promise(()=>{}),stop:async()=>'',cleanup:async()=>{if(failed)throw Error('private cleanup')}}
 const {service}=fixture();service.reserveRemoteRecording(recording,()=>{})
 assert.equal(await service.cancelRemoteRecording(recording),false)
 assert.equal(service.status.state,'error');assert.equal(service.status.message,'Recording cleanup failed');assert.equal(service.status.voiceFailure,'cleanup')
 assert.equal(service.sendText('Must not race cleanup'),false)
 failed=false;await service.close()
})

test('successful suggestion snapshots clear old errors without hiding later failures', () => {
  const { service } = fixture(), statuses = []
  service.subscribe(status => statuses.push(status))
  service.setState('idle', 'Current reply', 'Current request')
  const briefing = { state: 'live', items: [], generatedAt: 1, omittedSources: 0 }
  for (const proposals of [[], [{ id: 'current-advice', advice: 'Current advice' }]]) {
    service.propose({ proposals: [], popup: false, error: 'generation_unavailable', partialFailure: true })
    const failure = statuses.at(-1)
    assert.equal(service.status.proposalError, 'generation_unavailable')
    assert.equal(failure.proposalError, 'generation_unavailable')
    assert.equal(failure.proposalPartialFailure, true)
    service.publishAgents([]); service.publishBriefing(briefing)
    assert.equal(statuses.at(-1).proposalError, 'generation_unavailable')

    service.propose({ proposals, popup: true, interaction: true })
    const recovered = statuses.at(-1)
    assert.equal(Object.hasOwn(service.status, 'proposalError'), false)
    assert.equal(Object.hasOwn(recovered, 'proposalError'), false)
    assert.equal(Object.hasOwn(recovered, 'proposalPartialFailure'), false)
    assert.deepEqual(recovered.proposals, proposals)
    assert.equal(recovered.proposalPopup, true); assert.equal(recovered.proposalInteraction, true)
    assert.equal(service.status.proposalPopup, false); assert.equal(service.status.proposalInteraction, false)
    assert.equal(service.status.message, 'Current reply'); assert.equal(service.status.transcript, 'Current request')
    assert.equal(failure.proposalError, 'generation_unavailable', 'earlier emitted errors remain truthful')
    const beforePublish = statuses.length
    service.publishAgents([]); service.publishBriefing(briefing); service.setState('idle', 'Current reply')
    for (const status of [service.status, ...statuses.slice(beforePublish)]) assert.equal(Object.hasOwn(status, 'proposalError'), false)
  }
  service.propose({ proposals: [], popup: false, error: 'generation_unavailable' })
  assert.equal(service.status.proposalError, 'generation_unavailable')
  assert.equal(statuses.at(-1).proposalError, 'generation_unavailable')
  service.setState('thinking', 'Current reply')
  assert.equal(service.status.proposalError, 'generation_unavailable')
})

test('a Link completion wakes Intents that observe the Pi sessions reading', () => {
  const { service } = fixture()
  const pushed = []
  service.attachWatch({ push: ids => { pushed.push(ids); return true } })
  assert.equal(service.servicePush(['odk.app.pi-sessions.completed', 'odk.tile.hydra']), true)
  assert.deepEqual(pushed, [['odk.app.pi-sessions', 'odk.tile.hydra']])
})

test('notifications stay separate from replies and flush one message per event', () => {
  const { service } = fixture()
  service.setState('thinking', 'Partial answer', 'Ride status?')
  service.notify('订单状态仍待确认')
  service.notify('订单状态已更新')
  service.setState('idle', 'Final answer', 'Ride status?')

  assert.equal(service.status.message, 'Final answer')
  assert.equal(service.status.notifications.length, 2)
  assert.deepEqual(service.status.notifications.map(item => item.message), ['订单状态仍待确认', '订单状态已更新'])
  assert.equal(new Set(service.status.notifications.map(item => item.id)).size, 2)

  service.notify('后续状态')
  assert.equal(service.status.message, 'Final answer')
  assert.equal(service.status.notifications.length, 1)
  assert.equal(service.status.notifications[0].message, '后续状态')
})

test('service suspension drains capture and restores work without accepting late recording completion', async () => {
  let done
  let cleaned = 0
  let transcribed = 0
  let records = 0
  const oldDone = new Promise(resolve => { done = resolve })
  const service = new PersonalAgentService({
    record: async () => ({ done: ++records === 1 ? oldDone : new Promise(() => {}),
      stop: async () => 'fixture.wav', cleanup: async () => { cleaned++ } }),
    transcribe: async () => { transcribed++; return 'fixture' }, prompt: async () => '',
  })
  await service.toggle()
  const oldSignal = service.controller.signal
  await service.suspend()
  assert.equal(oldSignal.aborted, true)
  assert.equal(cleaned, 1)
  await service.toggle()
  assert.equal(records, 1)
  await service.resume()
  assert.notEqual(service.controller.signal, oldSignal)
  assert.equal(service.controller.signal.aborted, false)
  await service.toggle()
  done()
  await new Promise(setImmediate)
  assert.equal(service.status.state, 'recording')
  assert.equal(transcribed, 0)
  await service.toggle()
  assert.equal(transcribed, 1)
  await service.close()
  await service.resume()
  await service.toggle()
  assert.equal(records, 2)
})

test('failed suspension retains recording ownership until cleanup retry succeeds', async () => {
  let fail = true
  const recording = { done: new Promise(() => {}), stop: async () => 'fixture', cleanup: async () => { if (fail) throw Error('private cleanup') } }
  const service = new PersonalAgentService({ record: async () => recording, transcribe: async () => '', prompt: async () => '' })
  await service.toggle()
  await assert.rejects(service.suspend(), /Recording cleanup failed/)
  assert.equal(service.recording, recording)
  await service.resume()
  assert.equal(service.closed, true)
  fail = false
  await service.suspend()
  assert.equal(service.recording, undefined)
  await service.resume()
  assert.equal(service.closed, false)
  await service.close()
})

test('late capture cleanup failure retains suspension ownership and close can retry', async () => {
  let acquire
  let fail = true
  const recording = { done: new Promise(() => {}), stop: async () => 'fixture', cleanup: async () => { if (fail) throw Error('private cleanup') } }
  const service = new PersonalAgentService({ record: () => new Promise(resolve => { acquire = resolve }), transcribe: async () => '', prompt: async () => '' })
  const starting = service.toggle()
  const stopping = service.suspend()
  acquire(recording)
  await starting
  await assert.rejects(stopping, /Recording cleanup failed/)
  assert.equal(service.recording, recording)
  await assert.rejects(service.close(), /Recording cleanup failed/)
  assert.equal(service.recording, recording)
  fail = false
  await service.close()
  assert.equal(service.recording, undefined)
})

test('permanent close during failed suspension retries its retained capture', async () => {
  let release
  let entered
  let calls = 0
  const ready = new Promise(resolve => { entered = resolve })
  const cleanup = new Promise((_, reject) => { release = reject })
  const service = new PersonalAgentService({ record: async () => ({ done: new Promise(() => {}), stop: async () => 'fixture',
    cleanup: () => { if (++calls === 1) { entered(); return cleanup } return Promise.resolve() } }),
    transcribe: async () => '', prompt: async () => '' })
  await service.toggle()
  const suspended = assert.rejects(service.suspend(), /Recording cleanup failed/)
  await ready
  const closing = service.close()
  release(Error('private fixture cleanup'))
  await Promise.all([suspended, closing])
  assert.equal(calls, 2)
  assert.equal(service.recording, undefined)
  await service.resume()
  assert.equal(service.closed, true)
})

test('late submission cannot discard recording ownership after suspension failure', async () => {
  let respond
  let entered
  let fail = true
  const ready = new Promise(resolve => { entered = resolve })
  const response = new Promise(resolve => { respond = resolve })
  const recording = { done: new Promise(() => {}), stop: async () => 'fixture', cleanup: async () => { if (fail) throw Error('private cleanup') } }
  const service = new PersonalAgentService({ record: async () => recording, transcribe: async () => 'fixture',
    prompt: () => { entered(); return response } })
  await service.toggle()
  const turn = service.toggle()
  await ready
  await assert.rejects(service.suspend(), /Recording cleanup failed/)
  respond('late')
  await turn
  assert.equal(service.recording, recording)
  await assert.rejects(service.suspend(), /Recording cleanup failed/)
  await service.resume()
  assert.equal(service.closed, true)
  fail = false
  await service.suspend()
  await service.resume()
  assert.equal(service.closed, false)
  await service.close()
})

test('cleanup that started before suspension retains ownership when it later fails', async () => {
  let entered
  let rejectCleanup
  let fail = true
  const ready = new Promise(resolve => { entered = resolve })
  const cleanup = new Promise((_, reject) => { rejectCleanup = reject })
  const recording = { done: new Promise(() => {}), stop: async () => 'fixture',
    cleanup: () => { if (fail) { entered(); return cleanup } return Promise.resolve() } }
  const service = new PersonalAgentService({ record: async () => recording, transcribe: async () => 'fixture', prompt: async () => '' })
  await service.toggle()
  const turn = service.toggle()
  await ready
  const suspended = assert.rejects(service.suspend(), /Recording cleanup failed/)
  rejectCleanup(Error('private cleanup'))
  await Promise.all([turn, suspended])
  assert.equal(service.recording, recording)
  fail = false
  await service.suspend()
  await service.resume()
  assert.equal(service.closed, false)
  await service.close()
})

test('toggle capture sends transcript once and removes audio', async () => {
  const { service, calls } = fixture()
  await service.toggle()
  assert.equal(service.status.state, 'recording')
  await service.toggle()
  assert.deepEqual(calls, ['recording', 'transcribing', 'thinking', 'hello', 'cleanup', 'idle'])
})

test('busy toggle ignored; provider failure safely retryable', async () => {
  let finish
  const { service, calls } = fixture({ transcribe: () => new Promise(resolve => { finish = resolve }) })
  await service.toggle()
  const turn = service.toggle()
  await new Promise(resolve => setImmediate(resolve))
  await service.toggle()
  finish('hello')
  await turn
  assert.equal(calls.filter(x => x === 'recording').length, 1)
  const failed = fixture({ transcribe: async () => { throw Error('secret') } })
  await failed.service.toggle()
  await failed.service.toggle()
  assert.equal(failed.service.status.state, 'error')
  assert.ok(!JSON.stringify(failed.service.status).includes('secret'))
  assert.ok(failed.calls.includes('cleanup'))
  await failed.service.toggle()
  assert.equal(failed.service.status.state, 'recording')
  await failed.service.close()
  let acquired
  const retry=fixture({record:()=>new Promise(resolve=>{acquired=resolve})}).service
  retry.setState('error','Microphone unavailable','','microphone')
  const attempt=retry.toggle()
  const published=[];retry.subscribe(status=>published.push(status));retry.publishAgents([])
  assert.equal(published.at(-1).voiceFailure,undefined,'new capture clears the old cause before microphone acquisition')
  acquired({done:new Promise(()=>{}),stop:async()=>'',cleanup:async()=>{}})
  await attempt;assert.equal(retry.status.state,'recording');await retry.close()
})

test('cleanup failure is contained and produces safe error', async () => {
  const { service } = fixture({ record: async () => ({ done: new Promise(() => {}), stop: async () => 'audio', cleanup: async () => { throw Error('private-path') } }) })
  await service.toggle()
  await service.toggle()
  assert.equal(service.status.state, 'error')
  assert.ok(!service.status.message.includes('private-path'))
  assert.equal(service.status.voiceFailure, 'cleanup')
  assert.equal(service.sendText('must wait for cleanup'), false)
})

test('reply presentation belongs only to its completed turn and preserves failed projections', async () => {
  const original = 'The report is available. It contains the exact result and its limits.'
  const presentation = { text: 'Report available.', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Text', props: { value: 'The report is available.' }, children: [] },
  ] } }
  let attempts = 0
  const { service } = fixture({
    prompt: async () => original,
    projectReply: async (answer, signal) => {
      assert.equal(answer, original)
      assert.equal(signal.aborted, false)
      if (++attempts === 1) return presentation
      throw Error('Projection unavailable')
    },
  })

  assert.equal(service.sendText('Show the report'), true)
  await service.pending
  assert.equal(service.status.message, original)
  assert.deepEqual(service.status.replyPresentation, presentation)
  service.notify('Notification')
  assert.deepEqual(service.status.replyPresentation, presentation)

  await service.toggle()
  assert.equal(await service.cancelRecording(), true)
  assert.equal(service.status.replyPresentation, undefined)

  await service.toggle()
  await service.toggle()
  assert.equal(service.status.state, 'idle')
  assert.equal(service.status.message, original)
  assert.equal(service.status.replyPresentation, undefined)
  assert.equal(attempts, 2)
  await service.close()
})

test('a plain presentation choice stays plain through service publication', async () => {
  const { service } = fixture({ prompt: async () => '验证场', projectReply: async answer => ({ text: answer, ui: undefined }) })
  assert.equal(service.sendText('以后请回复验证场。'), true)
  await service.pending
  assert.equal(service.status.message, '验证场')
  assert.equal(service.status.replyPresentation, undefined)
  await service.close()
})

test('final Markdown response is preserved up to 16384 characters', async () => {
  for (const length of [2048, 16384, 20000]) {
    const { service } = fixture({ prompt: async () => '# Result\n' + 'x'.repeat(length) })
    await service.toggle()
    await service.toggle()
    const response = '# Result\n' + 'x'.repeat(length)
    const notice = '\n\n[Response truncated]'
    assert.equal(service.status.message, response.length <= 16384 ? response : response.slice(0, 16384 - notice.length) + notice)
  }
})

test('transcript is published before prompting and pending text snapshots coalesce every 100ms', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let complete
  let snapshot
  const statuses = []
  const transcript = '请检查 **plain input**'
  const { service } = fixture({
    transcribe: async () => transcript,
    prompt: (text, onSnapshot) => {
      assert.equal(text, transcript)
      assert.equal(service.status.state, 'thinking')
      assert.equal(service.status.transcript, transcript)
      assert.equal(statuses.at(-1).transcript, transcript)
      snapshot = onSnapshot
      return new Promise(resolve => { complete = resolve })
    },
  })
  service.subscribe(status => statuses.push(status))
  await service.toggle()
  const turn = service.toggle()
  await new Promise(resolve => setImmediate(resolve))
  snapshot('a')
  snapshot('ab')
  t.mock.timers.tick(99)
  assert.equal(service.status.message, '')
  t.mock.timers.tick(1)
  assert.equal(service.status.state, 'thinking')
  assert.equal(service.status.message, 'ab')
  const count = statuses.length
  snapshot('ab')
  t.mock.timers.tick(100)
  assert.equal(statuses.length, count)
  snapshot('abc')
  t.mock.timers.tick(100)
  assert.equal(service.status.message, 'abc')
  snapshot('pending')
  complete('authoritative final')
  await turn
  assert.equal(service.status.state, 'idle')
  assert.equal(service.status.message, 'authoritative final')
  assert.equal(service.status.transcript, transcript)
  const finalCount = statuses.length
  snapshot('late')
  t.mock.timers.tick(1000)
  assert.equal(statuses.length, finalCount)
  await service.toggle()
  assert.equal(service.status.transcript, '')
  assert.equal(service.status.message, '')
  snapshot('old request')
  t.mock.timers.tick(1000)
  assert.equal(service.status.message, '')
  await service.close()
})

test('transcript and partial reply have visible in-bound truncation without truncating the prompt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const text = '中'.repeat(5000)
  let complete
  let snapshot
  const { service } = fixture({
    transcribe: async () => text,
    prompt: (received, callback) => {
      assert.equal(received, text)
      snapshot = callback
      return new Promise(resolve => { complete = resolve })
    },
  })
  await service.toggle()
  const turn = service.toggle()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(service.status.transcript.length, 4096)
  assert.match(service.status.transcript, /\[Transcript truncated\]$/)
  snapshot('x'.repeat(20_000))
  t.mock.timers.tick(100)
  assert.equal(service.status.message.length, 16384)
  assert.match(service.status.message, /\[Response truncated\]$/)
  complete('done')
  await turn
  await service.close()
  assert.equal(service.status.transcript, '')
  assert.equal(service.status.message, '')
})

test('failed prompt retains input, replaces partial reply safely and stops callbacks before cleanup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let rejectPrompt
  let snapshot
  let cleanup
  const { service } = fixture({
    record: async () => ({ stop: async () => 'audio.wav', cleanup: () => new Promise(resolve => { cleanup = resolve }), done: new Promise(() => {}) }),
    prompt: (_text, callback) => { snapshot = callback; return new Promise((_resolve, reject) => { rejectPrompt = reject }) },
  })
  const statuses = []
  service.subscribe(status => statuses.push(status))
  await service.toggle()
  const turn = service.toggle()
  await new Promise(resolve => setImmediate(resolve))
  snapshot('partial')
  t.mock.timers.tick(100)
  assert.equal(service.status.message, 'partial')
  snapshot('queued private data')
  rejectPrompt(Error('private provider details'))
  await new Promise(resolve => setImmediate(resolve))
  const count = statuses.length
  snapshot('late during cleanup')
  t.mock.timers.tick(1000)
  assert.equal(statuses.length, count)
  cleanup()
  await turn
  assert.equal(service.status.state, 'error')
  assert.equal(service.status.transcript, 'hello')
  assert.equal(service.status.message, 'Personal Agent request failed; try again')
  snapshot('late after error')
  t.mock.timers.tick(1000)
  assert.equal(service.status.state, 'error')
})

test('Durable rejects incomplete attempts and shows a safe service error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const outcome of [
    { aborted: false, errorMessage: 'private provider error' },
    { aborted: true },
    { aborted: false, errorMessage: 'private exhausted recovery', retried: true },
  ]) {
    let emit
    let unsubscribed = 0
    const assistantEnd = (text, stopReason) => emit({ type: 'message_end', message: {
      role: 'assistant', stopReason, content: [{ type: 'text', text }],
    } })
    const adapter = sessionAdapter({
      subscribe: callback => { emit = callback; return () => { unsubscribed++ } },
      prompt: async () => {
        assistantEnd('Plan', 'toolUse')
        assistantEnd('truncated', 'length')
        t.mock.timers.tick(100)
        assert.equal(service.status.message, 'Plan')
        if (outcome.retried) {
          assistantEnd('still truncated', 'length')
        }
        if (outcome.aborted) assistantEnd('', 'aborted')
        else if (outcome.errorMessage) assistantEnd(outcome.errorMessage, 'error')
      },
    })
    const { service, calls } = fixture({ prompt: adapter.prompt })
    const statuses = []
    service.subscribe(status => statuses.push(status))
    await service.toggle()
    await service.toggle()
    assert.equal(service.status.state, 'error')
    assert.equal(service.status.transcript, 'hello')
    assert.equal(service.status.message, 'Personal Agent request failed; try again')
    assert.equal(statuses.some(status => status.state === 'idle'), false)
    assert.equal(JSON.stringify(statuses).includes('private'), false)
    assert.equal(unsubscribed, 1)
    assert.ok(calls.includes('cleanup'))
    const count = statuses.length
    assistantEnd('late private reply', 'stop')
    t.mock.timers.tick(1000)
    assert.equal(statuses.length, count)
    await service.close()
  }
})

test('shutdown cancels pending text timers and callbacks while prompt is unresolved', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let snapshot
  let complete
  const { service } = fixture({ prompt: (_text, callback) => { snapshot = callback; return new Promise(resolve => { complete = resolve }) } })
  const statuses = []
  service.subscribe(status => statuses.push(status))
  await service.toggle()
  const turn = service.toggle()
  await new Promise(resolve => setImmediate(resolve))
  snapshot('pending')
  const closing = service.close()
  const count = statuses.length
  snapshot('late')
  t.mock.timers.tick(1000)
  assert.equal(statuses.length, count)
  assert.equal(service.status.transcript, '')
  complete('late final')
  await Promise.all([turn, closing])
  assert.equal(statuses.length, count)
  assert.equal(service.status.message, '')
})

test('old text callback cannot contaminate a later thinking request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const callbacks = []
  const resolvers = []
  const { service } = fixture({ prompt: (_text, callback) => { callbacks.push(callback); return new Promise(resolve => resolvers.push(resolve)) } })
  for (let index = 0; index < 2; index++) {
    await service.toggle()
    const turn = service.toggle()
    await new Promise(resolve => setImmediate(resolve))
    if (index) callbacks[0]('old private output')
    callbacks[index]('current')
    t.mock.timers.tick(100)
    assert.equal(service.status.message, 'current')
    resolvers[index]('done')
    await turn
  }
})

test('listening has no deadline and repeated shutdown discards capture once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { service, calls } = fixture()
  await service.toggle()
  t.mock.timers.tick(120_000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(service.status.state, 'recording')
  await Promise.all([service.close(), service.close()])
  assert.equal(calls.filter(x => x === 'hello').length, 0)
  assert.equal(calls.filter(x => x === 'cleanup').length, 1)
  assert.equal(service.status.level, 0)
})

test('levels are recording-only and old capture callbacks cannot update a new turn', async () => {
  const callbacks = []
  const { service } = fixture({ record: async onLevel => {
    callbacks.push(onLevel)
    return { stop: async () => 'audio.wav', cleanup: async () => {}, done: new Promise(() => {}) }
  } })
  assert.equal(service.status.level, 0)
  await service.toggle()
  callbacks[0](0.5)
  assert.equal(service.status.level, 0.5)
  await service.toggle()
  assert.equal(service.status.level, 0)
  callbacks[0](0.8)
  assert.equal(service.status.level, 0)
  await service.toggle()
  callbacks[0](0.9)
  assert.equal(service.status.level, 0)
  callbacks[1](0.25)
  assert.equal(service.status.level, 0.25)
  await service.close()
  assert.equal(service.status.level, 0)
})

test('shutdown during startup waits for late capture cleanup without submitting', async () => {
  let started
  let cleaned = 0
  let transcribed = false
  const { service } = fixture({
    record: () => new Promise(resolve => { started = resolve }),
    transcribe: async () => { transcribed = true; return 'hello' },
  })
  const starting = service.toggle()
  const closing = service.close()
  started({ stop: async () => 'audio.wav', cleanup: async () => { cleaned++ }, done: new Promise(() => {}) })
  await Promise.all([starting, closing, service.close()])
  assert.equal(cleaned, 1)
  assert.equal(transcribed, false)
  assert.equal(service.status.level, 0)
})

test('shutdown while stop is pending does not start transcription', async () => {
  let stopped
  let transcribed = false
  const { service } = fixture({
    record: async () => ({ stop: () => new Promise(resolve => { stopped = resolve }), cleanup: async () => {}, done: new Promise(() => {}) }),
    transcribe: async () => { transcribed = true; return 'hello' },
  })
  await service.toggle()
  const turn = service.toggle()
  const closing = service.close()
  stopped('audio.wav')
  await Promise.all([turn, closing])
  assert.equal(transcribed, false)
})

test('oversize upload status explains the resource limit', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'voice-limit-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, 'audio.wav')
  const file = await open(path, 'w')
  await file.truncate(25_000_001)
  await file.close()
  const { service } = fixture({ transcribe: async () => transcribe(path, { url: 'https://example.com', model: 'whisper-1', keyFile: '/missing' }) })
  await service.toggle()
  await service.toggle()
  assert.equal(service.status.state, 'error')
  assert.match(service.status.message, /25,000,000-byte upload limit/)
})

test('automatic recorder endpoint submits once even alongside manual MIC', async () => {
  let endpoint
  const { service, calls } = fixture({ record: async () => ({
    stop: async () => 'audio.wav', cleanup: async () => calls.push('cleanup'),
    done: new Promise(resolve => { endpoint = resolve }),
  }) })
  await service.toggle()
  endpoint()
  await service.toggle()
  assert.equal(calls.filter(x => x === 'hello').length, 1)
  assert.equal(calls.filter(x => x === 'cleanup').length, 1)
})


test('one startup Jev check survives status updates and subscriptions without retry', async () => {
  let release, signal, requests = 0
  const gate = new Promise(resolve => { release = resolve })
  const {service} = fixture({checkJev: async input => { requests++; signal = input; await gate; return {status:'verified'} }})
  assert.deepEqual(service.status.jev, {status:'checking'})
  const frames = []; const unsubscribe = service.subscribe(frame => frames.push(frame))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests,1); assert.equal(signal.aborted,false)
  release(); await service.jevCheck
  assert.deepEqual(service.status.jev,{status:'verified'})
  service.setState('thinking','A reply'); service.publishAgents([]); service.publishBriefing({state:'unavailable',items:[]})
  service.propose({proposals:[],popup:false}); service.setState('idle')
  assert.ok(frames.every(frame=>frame.jev.status==='verified'))
  unsubscribe(); service.subscribe(()=>{})
  assert.equal(requests,1); await service.close()
})

test('startup Jev failure is durable safe status and a disposed check cannot publish late success', async () => {
  for (const jev of [{status:'missing_credential'},{status:'auth_rejected'},{status:'unavailable',reason:'network'}]) {
    const {service}=fixture({checkJev:async()=>jev})
    await service.jevCheck; service.setState('idle'); assert.deepEqual(service.status.jev,jev)
    await service.close()
  }
  let release, signal
  const {service}=fixture({checkJev:async input=>{signal=input;await new Promise(resolve=>{release=resolve});return {status:'verified'}}})
  await new Promise(resolve=>setImmediate(resolve))
  await service.suspend(); assert.equal(signal.aborted,true)
  await service.resume(); release(); await service.jevCheck
  assert.equal(service.status.jev.status,'unavailable'); await service.close()
})


test('an AI-bound owner turn keeps one host identity and persists its answer in the same reply',async()=>{
 const reference={messageId:'a'.repeat(64),sourceKey:'retained-source',sourceRevision:'b'.repeat(64)},threadId='c'.repeat(64),updates=[];let ownerId,lateBind,lateAcknowledgement
 const service=new PersonalAgentService({record:async()=>{throw Error('unused')},transcribe:async()=>'',prompt:async(text,_snapshot,reply,owner)=>{
  assert.equal(reply,undefined);assert.match(owner.id,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);ownerId=owner.id;assert.equal(service.status.ownerTurnId,ownerId)
  lateBind=owner.bind;lateAcknowledgement=owner.requireDeliveryAcknowledgement;owner.requireDeliveryAcknowledgement();owner.bind({id:ownerId,text,replyTo:reference,threadId,source:{}})
  service.publishRemote({state:'live',messages:[],replies:[{id:ownerId,status:'unknown'}]})
  assert.equal(service.status.ownerTurnId,ownerId);assert.deepEqual(service.status.replyTo,reference);return 'The task instruction has a delivery receipt.'
 }})
 service.attachRemoteUpdates({snapshot:()=>({state:'live',messages:[]}),poll:async()=>{},completeReply:(id,patch)=>updates.push({id,...patch})})
 assert.equal(service.sendText('Continue the displayed task.'),true);await service.pending
 assert.equal(service.status.ownerTurnId,ownerId);assert.equal(service.status.threadId,threadId);assert.equal(service.status.state,'idle')
 assert.deepEqual(updates,[{id:ownerId,status:'answered',answer:'暂不能确认原会话是否收到指令。'}])
 const finished=service.status;assert.throws(()=>lateAcknowledgement(),/owner/i);assert.equal(service.status,finished)
 assert.throws(()=>lateBind({id:ownerId,replyTo:reference,threadId}),/owner/i);await service.close()
})

test('typed and voice acknowledgements use only their current host receipt',async t=>{
 const cases=[
  ['unknown',{status:'unknown',receipt:{accepted:false,delivery:'unknown'}},'暂不能确认原会话是否收到指令。'],
  ['dispatching',{status:'dispatching'},'暂不能确认原会话是否收到指令。'],
  ['not dispatched',{status:'queued'},'这条指令未发送到原会话。'],
  ['refused before sending',{status:'failed'},'这条指令未发送到原会话。'],
  ['failed with an uncertain receipt',{status:'failed',receipt:{delivery:'unknown'}},'暂不能确认原会话是否收到指令。'],
  ['missing receipt',{status:'delivered'},'暂不能确认原会话是否收到指令。'],
  ['queued',{status:'delivered',receipt:{accepted:true,delivery:'queued'}},'指令已进入原会话队列，尚不代表任务完成。'],
  ['ran',{status:'delivered',receipt:{accepted:true,delivery:'ran'}},'原会话已受理指令并开始本轮处理，尚不代表任务完成。'],
 ]
 for(const input of ['typed','voice'])for(const [name,outcome,answer]of cases)await t.test(`${input} ${name}`,async()=>{
  const reference={messageId:'a'.repeat(64),sourceKey:'retained-source',sourceRevision:'b'.repeat(64)},threadId='c'.repeat(64),updates=[],frames=[];let currentId, projections = 0
  const {service}=fixture({prompt:async(text,snapshot,_reply,owner)=>{
   currentId=owner.id;owner.requireDeliveryAcknowledgement();owner.bind({id:owner.id,text,replyTo:reference,threadId,source:{}})
   snapshot('已发送并已完成。');await new Promise(resolve=>setTimeout(resolve,120));return '已发送并已完成。'
  },projectReply:async()=>{projections++;return { text: 'Projected' }}})
  service.subscribe(frame=>frames.push(frame))
  service.attachRemoteUpdates({snapshot:()=>({state:'live',messages:[]}),poll:async()=>{},replyOutcome:id=>{assert.equal(id,currentId);return{id,...outcome}},completeReply:(id,patch)=>updates.push({id,...patch})})
  if(input==='typed'){assert.equal(service.sendText('继续原任务'),true);await service.pending}else{await service.toggle();await service.toggle()}
  assert.equal(service.status.state,'idle');assert.equal(service.status.message,answer)
  assert.equal(projections,0,'bound acknowledgements skip projection');assert.deepEqual(updates,[{id:currentId,status:'answered',answer}]);assert.ok(frames.every(frame=>!frame.message.includes('已发送并已完成')))
  await service.close()
 })
 await t.test('a different receipt identity cannot certify this owner turn',async()=>{
  const reference={messageId:'a'.repeat(64),sourceKey:'retained-source',sourceRevision:'b'.repeat(64)}
  const {service}=fixture({prompt:async(text,_snapshot,_reply,owner)=>{owner.requireDeliveryAcknowledgement();owner.bind({id:owner.id,text,replyTo:reference,threadId:'c'.repeat(64),source:{}});return '已发送'}})
  service.attachRemoteUpdates({snapshot:()=>({state:'live',messages:[]}),poll:async()=>{},replyOutcome:()=>({id:'other-turn',status:'delivered',receipt:{accepted:true,delivery:'ran'}}),completeReply:()=>{}})
  service.sendText('继续');await service.pending;assert.equal(service.status.message,'暂不能确认原会话是否收到指令。');await service.close()
 })
 await t.test('an explicit Reply without dispatch cannot become answered',async()=>{
  const reference={messageId:'a'.repeat(64),sourceKey:'retained-source',sourceRevision:'b'.repeat(64)},updates=[];let currentId
  const {service}=fixture({prompt:async()=> '请指出任务或会话名称。'})
  service.attachRemoteUpdates({snapshot:()=>({state:'live',messages:[]}),poll:async()=>{},
   beginReply:(_reference,text)=>{currentId='00000000-0000-4000-8000-000000000001';return {id:currentId,text,replyTo:reference,threadId:'c'.repeat(64),source:{}}},
   replyOutcome:id=>({id,status:'queued'}),completeReply:(id,patch)=>updates.push({id,...patch})})
  assert.equal(service.sendText('只回复正常',reference),true);await service.pending
  assert.equal(service.status.message,'这条指令未发送到原会话。');assert.deepEqual(updates,[{id:currentId,status:'failed',answer:service.status.message}]);await service.close()
 })
 await t.test('a bound read-only answer keeps its text and streaming without a continuation workflow',async()=>{
  const reference={messageId:'a'.repeat(64),sourceKey:'retained-source',sourceRevision:'b'.repeat(64)},frames=[],writes=[]
  const {service}=fixture({prompt:async(text,snapshot,_reply,owner)=>{owner.bind({id:owner.id,text,replyTo:reference,threadId:'c'.repeat(64),source:{}});snapshot('原报告的结论');await new Promise(resolve=>setTimeout(resolve,120));return '原报告的结论是仍需试装。'}})
  service.subscribe(frame=>frames.push(frame))
  service.attachRemoteUpdates({snapshot:()=>({state:'live',messages:[]}),poll:async()=>{},replyOutcome:()=>{throw Error('A query must not read an admission receipt')},completeReply:(_id,patch)=>writes.push(patch)})
  service.sendText('这个报告结论是什么？');await service.pending
  assert.equal(service.status.message,'原报告的结论是仍需试装。');assert.ok(frames.some(frame=>frame.message==='原报告的结论'));assert.equal(writes[0].answer,service.status.message);await service.close()
 })
})


test('typed and voice turns contain reply persistence failures without rejecting their pending turn',async t=>{
 for(const input of ['typed','voice'])for(const promptFails of [false,true])await t.test(`${input} ${promptFails?'prompt failure':'final persistence failure'}`,async()=>{
  const reference={messageId:'a'.repeat(64),sourceKey:'retained-source',sourceRevision:'b'.repeat(64)},threadId='c'.repeat(64),writes=[],busy=[]
  const {service,calls}=fixture({prompt:async(text,_snapshot,_reply,owner)=>{owner.bind({id:owner.id,text,replyTo:reference,threadId,source:{}});if(promptFails)throw Error('private prompt error');return 'Original answer'}})
  service.attachWatch({setBusy:value=>busy.push(value),interact:()=>{}})
  service.attachRemoteUpdates({snapshot:()=>({state:'live',messages:[]}),poll:async()=>{},completeReply:(_id,patch)=>{writes.push(patch);throw Error('private checkpoint path')}})
  if(input==='typed'){assert.equal(service.sendText('Continue the original task.'),true);await assert.doesNotReject(service.pending)}
  else{await service.toggle();await assert.doesNotReject(service.toggle());assert.ok(calls.includes('cleanup'))}
  assert.equal(service.status.state,'error');assert.match(service.status.message,/Reply status could not be saved/);assert.ok(!JSON.stringify(service.status).includes('private'))
  assert.deepEqual(writes.map(p=>p.status),promptFails?['failed']:['answered','failed']);if(input==='typed')assert.equal(busy.at(-1),false);await service.close()
 })
})

test('proposal capabilities follow the selected Watch without granting an action', async () => {
  const { service } = fixture()
  assert.deepEqual(service.status.proposalCapabilities, { read: false, respond: false, acknowledge: false })
  let actions = 0
  service.attachWatch({ interact() {}, respond() { actions++ } })
  assert.deepEqual(service.status.proposalCapabilities, { read: true, respond: true, acknowledge: true })
  service.setState('idle')
  assert.equal(actions, 0)
  service.attachWatch(undefined)
  assert.deepEqual(service.status.proposalCapabilities, { read: false, respond: false, acknowledge: false })
  await assert.rejects(service.proposalCommand({ type: 'proposal_list' }), /unavailable/)
})

test('reply preparation publishes one owner-only conversation response and blocks concurrent turns', async t => {
  const { service } = fixture()
  let finish, calls = 0
  const gate = new Promise(resolve => { finish = resolve })
  t.after(() => finish())
  const proposal = { id: '11111111-1111-4111-8111-111111111111', status: 'pending', nextStep: '准备回复',
    privateData: true, action: { tool: 'private_source_prepare_reply' } }
  service.attachWatch({ list: () => [proposal], setBusy() {}, interact() {}, respond: async () => {
    calls++
    await gate
    return { ...proposal, status: 'completed', result: '未发送草稿\n\n感谢面试邀请，我会核对时间后回复。',
      execution: { outcome: 'completed', receipt: { tool: 'private_source_prepare_reply', readOnly: true, unsent: true, presentation: 'conversation' } } }
  } })
  const preparing = service.proposalCommand({ type: 'proposal_respond', id: proposal.id, decision: 'accept', confirmation: 'confirm' })
  assert.equal(service.status.state, 'thinking')
  assert.equal(service.status.ownerOnly, true)
  assert.equal(service.sendText('a concurrent request'), false)
  await assert.rejects(service.proposalCommand({ type: 'proposal_respond', id: proposal.id, decision: 'accept' }), /in progress/)
  finish(); await preparing
  assert.equal(calls, 1)
  assert.equal(service.status.state, 'idle')
  assert.equal(service.status.transcript, '准备回复')
  assert.match(service.status.message, /未发送草稿/)
  assert.equal(service.status.ownerOnly, true)
  assert.match(service.status.ownerTurnId, /^[0-9a-f-]{36}$/)
  service.attachWatch(undefined)
  assert.equal(service.sendText('new public turn'), true)
  await service.pending
  assert.equal(service.status.ownerOnly, undefined)
  await service.close()
})

test('reply preparation never presents uncertain or late results as a draft', async () => {
  for (const mode of ['failed', 'no-receipt', 'closed']) {
    const { service } = fixture()
    const proposal = { id: '11111111-1111-4111-8111-111111111111', privateData: true, action: { tool: 'private_source_prepare_reply' } }
    const frames = []
    service.subscribe(frame => frames.push(frame))
    service.attachWatch({ list: () => [proposal], respond: async () => {
      if (mode === 'failed') throw Error('private source changed')
      if (mode === 'closed') void service.close()
      return { ...proposal, status: 'completed', result: 'must not publish this draft' }
    } })
    await assert.rejects(service.proposalCommand({ type: 'proposal_respond', id: proposal.id, decision: 'accept' }))
    assert.ok(frames.every(frame => !frame.message.includes('must not publish')))
    await service.close()
  }
})

test('a ride estimate request returns an owner-only reply and never runs a proposal action', async () => {
  const { service } = fixture()
  const id = '11111111-1111-4111-8111-111111111111'
  let fail = true
  service.attachWatch({
    respond: () => assert.fail('Estimate cannot respond to or execute the proposal'),
    estimateRide: async (selected, signal, ownsAgentTurn) => {
      assert.equal(selected, id)
      assert.equal(signal.aborted, false)
      assert.equal(ownsAgentTurn, true)
      if (fail) throw Object.assign(Error('private provider failure detail'),fail==='limited'?{code:-32001,retryAfterMs:60000}:{})
      return { status: 'quoted', expiresAt: Date.parse('2026-10-17T03:42:00Z'), timeZone: 'Asia/Shanghai',
        items: [{ productName: 'Fixture ride', priceText: '20' }] }
    },
  })
  const command = { type: 'proposal_respond', id, decision: 'ride_estimate' }
  await service.proposalCommand(command)
  assert.equal(service.status.state, 'error')
  assert.doesNotMatch(service.status.message, /private provider failure detail/)
  fail = 'limited'
  await service.proposalCommand(command)
  assert.match(service.status.message, /一分钟/)
  assert.doesNotMatch(service.status.message, /查询状态/)
  fail = false
  const estimating = service.proposalCommand(command)
  assert.equal(service.status.state, 'thinking')
  assert.equal(service.sendText('Concurrent input'), false)
  await estimating
  assert.equal(service.status.state, 'idle')
  assert.equal(service.status.ownerOnly, true)
  assert.match(service.status.message, /滴滴预估价 · 11:42:00 前有效/)
  assert.match(service.status.message, /Fixture ride.*20/)
  assert.deepEqual(service.status.proposalReply, { id, expiresAt: Date.parse('2026-10-17T03:42:00Z'), validUntil: '11:42:00 前有效' })
  assert.deepEqual(service.status.replyPresentation.ui.children[0].children[0].props, { label: 'Fixture ride', value: '20' })
  await service.close()
})


test('explicit local cancellation waits for cleanup and ignores late capture completion', async () => {
  let done, release, cleaned = 0, transcribed = 0
  const recording = { done: new Promise(resolve => { done = resolve }), stop: async () => 'cancelled.wav',
    cleanup: () => new Promise(resolve => { cleaned++; release = resolve }) }
  const { service } = fixture({ record: async () => recording, transcribe: async () => { transcribed++; return 'never' } })
  assert.equal(await service.cancelRecording(), false)
  await service.toggle()
  const cancellation = service.cancelRecording()
  await new Promise(setImmediate)
  assert.equal(cleaned, 1)
  assert.equal(service.sendText('blocked during cleanup'), false)
  assert.equal(await service.cancelRecording(), false)
  done(); await new Promise(setImmediate)
  assert.equal(transcribed, 0)
  release(); assert.equal(await cancellation, true)
  assert.equal(service.status.state, 'idle')
  assert.equal(service.status.transcript, '')
  assert.equal(service.status.cancelInput, undefined)
  await service.close()
})

test('failed local cancellation retains capture ownership and cannot start another input', async () => {
  let failed = true
  const recording = { done: new Promise(() => {}), stop: async () => '', cleanup: async () => { if (failed) throw Error('private') } }
  const { service } = fixture({ record: async () => recording })
  await service.toggle()
  assert.equal(await service.cancelRecording(), false)
  assert.equal(service.status.voiceFailure, 'cleanup')
  assert.equal(service.sendText('blocked'), false)
  failed = false; await service.close()
})

test('explicit authentication refresh follows the startup check and publishes only the newer health',async()=>{
 let release,calls=0
 const gate=new Promise(resolve=>{release=resolve})
 const {service}=fixture({checkJev:async()=>{if(++calls===1){await gate;return {status:'missing_credential'}}return {status:'verified'}}})
 await new Promise(resolve=>setImmediate(resolve))
 const refresh=service.refreshJevAuthentication()
 assert.equal(calls,1)
 release();assert.deepEqual(await refresh,{status:'verified'})
 assert.equal(service.status.jev.status,'verified');assert.equal(calls,2)
 await service.close()
 await assert.rejects(service.refreshJevAuthentication())
 assert.equal(calls,2)
})

test('a current route action is the only entry for the same reminder route', async t => {
  const route = 'Fixture pickup → Fixture destination'
  let actions = [{ id: 'a'.repeat(64), label: '重新查价', text: 'Check the current quote.', context: route, rideRoute: route }]
  const { service } = fixture({ getReplyActions: () => actions })
  t.after(() => service.close())
  service.attachWatch({ close: async () => {} })
  const reminder = (id, label) => ({
    id, ruleId: 'intent-' + id, ruleVersion: JSON.stringify({ scheduledRide: true }),
    action: null, advice: 'Gym reminder', offered: true, status: 'expired',
    rideStartAvailable: true, rideEstimateAvailable: true, evidence: [{ field: 'route', state: 'live', value: label }],
  })
  const same = reminder('11111111-1111-4111-8111-111111111111', route)
  const other = reminder('22222222-2222-4222-8222-222222222222', 'Fixture pickup → Another destination')
  service.setState('idle')
  service.propose({ proposals: [same, other] })
  assert.deepEqual(service.status.proposals, [
    { ...same, rideStartAvailable: false, rideEstimateAvailable: false, rideContinued: true }, other,
  ])
  assert.equal(service.status.replyActions[0].label, '重新查价')
  assert.equal(Object.hasOwn(service.status.replyActions[0], 'rideRoute'), false)
  await assert.rejects(service.proposalCommand({ type: 'proposal_respond', id: same.id, decision: 'ride_start' }), /current ride action/)
  await assert.rejects(service.proposalCommand({ type: 'proposal_respond', id: same.id, decision: 'ride_estimate' }), /current ride action/)
  service.setState('idle')
  assert.equal(service.status.proposals[0].rideContinued, true)
  actions = []
  service.setState('idle')
  assert.deepEqual(service.status.proposals, [same, other])
})

test('the reminder ride entry reaches the existing order engine only after a separate exact owner confirmation', async t => {
  const { createRideEngine } = await import('../src/didi/engine.mjs')
  const directory = await mkdtemp(join(tmpdir(), 'odk-ride-entry-'))
  const providerCalls = []
  const engine = await createRideEngine({ stateFile: join(directory, 'ride.json'), sandbox: false, call: async (name, args) => {
    providerCalls.push({ name, args })
    if (name === 'maps_textsearch') return [{ display_name: args.keywords, city: '测试市', location: { lng: 114, lat: 22 } }]
    if (name === 'taxi_estimate') return { traceId: 'fixture-only-trace', items: [{ productName: '测试车型', productCategory: 'standard', priceText: '20元' }] }
    assert.equal(name, 'taxi_create_order')
    return { orderId: 'fixture-only-order', statusCode: 0 }
  } })
  const id = '11111111-1111-4111-8111-111111111111', request = '我要按本次计划路线打车：测试市，测试起点到测试终点。先查价，再选择车型和确认。'
  let confirmation, ownerScope, projections = 0
  const { service } = fixture({ getReplyActions: engine.replyActions, projectReply: async answer => { projections++; return { text: '行程', ui: { type: 'Text', props: { value: answer }, children: [] } } }, prompt: async (text, _stream, _reply, owner) => {
    engine.beginTurn(text)
    if (text === request) {
      ownerScope = owner
      assert.equal(owner.readOnly, true)
      for (const keywords of ['测试起点', '测试终点']) await engine.search({ keywords, city: '测试市' })
      const quote = await engine.estimate({ from_name: '测试起点', from_lng: '114', from_lat: '22', to_name: '测试终点', to_lng: '114', to_lat: '22' })
      return `测试起点 → 测试终点\n${quote.items[0].productName} ${quote.items[0].priceText}。请选择本次车型。`
    }
    assert.notEqual(owner.readOnly, true)
    if (text === '选择测试车型') { const proposal = await engine.propose({ productCategory: 'standard' }); confirmation = proposal.confirmationPhrase; return confirmation }
    assert.equal(text, confirmation)
    const result = await engine.submit()
    return result.phase === 'active' ? '测试适配器已确认订单。' : '订单结果尚未核实。'
  } })
  service.attachWatch({ startRide: async (selected, _signal, ownsTurn) => { assert.equal(selected, id); assert.equal(ownsTurn, true); return request }, setBusy() {}, interact() {}, close: async () => {} })
  t.after(async () => { await service.close(); await engine.close(); await rm(directory, { recursive: true, force: true }) })
  service.propose({ proposals: [{
    id, ruleId: 'intent-' + id, ruleVersion: JSON.stringify({ scheduledRide: true }),
    advice: '测试路线提醒', action: null, status: 'expired', rideStartAvailable: true,
    evidence: [{ field: 'route', state: 'live', value: '测试起点 → 测试终点' }],
  }] })
  const started = service.proposalCommand({ type: 'proposal_respond', id, decision: 'ride_start' })
  assert.equal(service.status.state, 'thinking')
  await assert.rejects(service.proposalCommand({ type: 'proposal_respond', id, decision: 'ride_start' }), /progress/)
  await started
  assert.equal(service.status.ownerOnly, true)
  assert.deepEqual(service.status.proposalReply, { id })
  assert.ok(service.status.replyPresentation.ui)
  assert.match(service.status.message, /测试车型.*20元/)
  assert.equal(service.status.proposals[0].rideContinued, true)
  assert.deepEqual(service.status.replyActions.map(action => action.label), ['选择测试车型 · 20元'])
  assert.throws(() => ownerScope.bind({ id: service.status.ownerTurnId }), /private/i)
  assert.equal(providerCalls.filter(call => call.name === 'taxi_create_order').length, 0)
  assert.equal(service.sendText('选择测试车型'), true); await service.pending
  assert.match(confirmation, /^确认叫车 测试车型 \d{6}$/)
  assert.deepEqual(service.status.replyActions.map(action => action.label), ['确认叫车'])
  assert.equal(providerCalls.filter(call => call.name === 'taxi_create_order').length, 0)
  assert.equal(service.sendText(confirmation), true); await service.pending
  assert.equal(providerCalls.filter(call => call.name === 'taxi_create_order').length, 1)
  assert.equal(engine.snapshot().phase, 'active')
  assert.equal(projections, 3)
})


test('host action results publish OpenUI immediately without prompt or projection',async()=>{
 let release,performed=0;const gate=new Promise(resolve=>{release=resolve})
 const action={id:'c'.repeat(64),label:'Confirm',text:'private canonical command',context:'Current operation',perform:async()=>{performed++;await gate;return {message:'Confirmed',presentation:{text:'',ui:{type:'Suggestion',props:{},children:[{type:'Text',props:{value:'Confirmed'},children:[]}]}}}}}
 const {service}=fixture({getReplyActions:()=>[action],prompt:async()=>assert.fail('host action must not wait for a model'),projectReply:async()=>assert.fail('host result already has shared OpenUI')})
 service.setState('idle','Ready');assert.equal(Object.hasOwn(service.status.replyActions[0],'perform'),false)
 assert.equal(service.sendReplyAction(action.id),true);const owner=service.status.ownerTurnId
 assert.ok(owner);assert.equal(service.status.transcript,'Confirm');assert.equal(service.sendReplyAction(action.id),false)
 release();await service.pending;assert.equal(performed,1);assert.equal(service.status.state,'idle');assert.equal(service.status.message,'Confirmed');assert.equal(service.status.replyPresentation.ui.type,'Suggestion');await service.close()
})
