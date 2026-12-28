'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createPluginHost } = require('../src/plugin-host')
const { selectIndependentCoordinators } = require('./fixtures/service-coordinator-replacements')
const { createSystemChannelPlugins, SYSTEM_PORTS } = require('../src/plugins/system-channels')

function fixture({ smokeMode = false, independent = false, isClient, openExternal } = {}) {
  const handlers = new Map()
  const broadcasts = []
  const callbacks = new Map()
  const calls = []
  const frames = new Set()
  let state = 'idle'
  let connected = true
  const bot = {
    subscribe: cb => { callbacks.set('bot', cb); return () => callbacks.delete('bot') },
    snapshot: () => ({ state }),
    servicePush: ids => { calls.push(ids); return true },
    toggle: () => { calls.push('toggle'); return connected },
    proposalCommand: request => { calls.push(request); return connected },
    start: () => calls.push('bot:start'), stop: () => calls.push('bot:stop'),
  }
  let currentBot = bot
  const instances = { bot: [], remote: [] }
  const remote = {
    onLinkState: cb => { callbacks.set('link', cb); cb('disconnected'); return () => callbacks.delete('link') },
    onNavigation: cb => { callbacks.set('navigation', cb); return () => callbacks.delete('navigation') },
    onInput: cb => { callbacks.set('input', cb); return () => callbacks.delete('input') },
    getLinkState: () => 'disconnected',
    publishPageState: value => { calls.push(value); return true },
    start: () => calls.push('remote:start'), stop: () => calls.push('remote:stop'),
  }
  let currentRemote = remote
  const apps = { list: () => [{ appId: 'calendar' }], get: id => ({ appId: id }), dispatch: intent => ({ ok: true, intent }) }
  const host = createPluginHost({ capabilities: {
    ipc: { handle: (name, handler) => handlers.set(name, handler), removeHandler: name => handlers.delete(name) },
    'shell.frames': { subscribe: callback => { frames.add(callback); return () => frames.delete(callback) } },
    broadcast: (name, value) => broadcasts.push([name, value]),
    'system.personal-agent': { isClient, openExternal, create: () => { instances.bot.push(currentBot); return currentBot }, options: { socketPath: null }, smokeMode },
    'system.remote-link': { create: options => { callbacks.set('mic', options.onRemoteMic); instances.remote.push(currentRemote); return currentRemote }, options: { socketPath: null }, smokeMode },
    'system.app-manager': { create: () => apps },
  } })
  const definitions = createSystemChannelPlugins()
  for (const plugin of independent ? selectIndependentCoordinators(definitions) : definitions) host.register(plugin)
  return { host, handlers, broadcasts, callbacks, calls, bot, remote, instances, apps, frames, setBot: value => { currentBot = value }, setRemote: value => { currentRemote = value }, setState: value => { state = value }, setConnected: value => { connected = value } }
}

test('source notifications refresh local surfaces even when Personal Agent cannot receive them', async t => {
  const f = fixture()
  t.after(() => f.host.stop())
  await f.host.start()
  f.bot.servicePush = () => false
  f.broadcasts.length = 0
  const ids = ['futu-poller', 'odk.page.quota']
  const notifications = f.host.get(SYSTEM_PORTS.serviceNotifications)
  assert.equal(notifications.publish(ids), false)
  assert.deepEqual(f.broadcasts, [['odk-data-changed', ids]])
  await f.host.setEnabled('odk.system.service-notifications', false)
  notifications.publish(ids)
  assert.equal(f.broadcasts.length, 1)
})

test('new resident measurements refresh display widgets without waiting for their timers', async t => {
  const f = fixture()
  t.after(() => f.host.stop())
  await f.host.start()
  f.broadcasts.length = 0
  const status = { state: 'idle', briefing: { items: [{ sources: [{ id: 'futu-poller' }] }] }, hydra: { updatedAt: 1 } }
  f.callbacks.get('bot')(status)
  assert.deepEqual(f.broadcasts.filter(([channel]) => channel === 'odk-data-changed'), [
    ['odk-data-changed', ['futu-poller', 'odk.tile.hydra']],
  ])
  f.callbacks.get('bot')({ ...status, state: 'thinking' })
  assert.equal(f.broadcasts.filter(([channel]) => channel === 'odk-data-changed').length, 1)
  f.callbacks.get('bot')({ ...status, hydra: { updatedAt: 2 } })
  assert.equal(f.broadcasts.filter(([channel]) => channel === 'odk-data-changed').length, 2)
})

for (const [kind, id] of [['bot', 'odk.system.personal-agent'], ['remote', 'odk.transport.remote-link']]) {
  for (const asynchronous of [false, true]) {
    test(`${kind} retries ${asynchronous ? 'rejected' : 'throwing'} client stop before replacement`, async t => {
      const f = fixture()
      t.after(() => f.host.stop())
      let failed = true
      let attempts = 0
      const stop = () => { attempts++; if (failed) throw Error('controlled stop failure') }
      f[kind].stop = asynchronous ? async () => stop() : stop
      await f.host.start()
      const replacement = { ...f[kind], stop() {} }
      if (kind === 'bot') f.setBot(replacement)
      else f.setRemote(replacement)
      await f.host.setEnabled(id, false)
      assert.equal(f.host.list().find(record => record.manifest.id === id).state, 'cleanup-failed')
      await f.host.setEnabled(id, true)
      assert.equal(attempts, 2, 'cleanup must retry the actual client operation')
      assert.equal(f.instances[kind].length, 1, 'retained client must prevent replacement')
      const independent = kind === 'bot' ? 'odk.transport.remote-link' : 'odk.system.personal-agent'
      assert.equal(f.host.list().find(record => record.manifest.id === independent).state, 'running')
      failed = false
      await f.host.setEnabled(id, true)
      assert.equal(attempts, 3)
      assert.equal(f.instances[kind].length, 2)
      await f.host.stop()
      assert.equal(attempts, 3, 'registered cleanup must not repeat successful client stop')
    })
  }
}

test('default system plugins preserve Remote events and App manager endpoints', async () => {
  const f = fixture()
  await f.host.start()
  assert.equal(f.host.get(SYSTEM_PORTS.personalAgent), f.bot)
  assert.equal(f.host.get(SYSTEM_PORTS.appManager), f.apps)
  f.callbacks.get('navigation')('right')
  f.callbacks.get('input')('primary')
  f.callbacks.get('mic')()
  assert.deepEqual(f.broadcasts, [
    ['odk-remote-link-state', { state: 'disconnected', sequence: 1 }],
    ['odk-personal-agent-status', { state: 'unavailable' }],
    ['odk-personal-agent-status', { state: 'idle' }],
    ['odk-remote-navigation', { direction: 'right' }], ['odk-remote-input', { input: 'primary' }],
    ['odk-personal-agent-mic', undefined],
  ])
  assert.deepEqual(f.handlers.get('odk-remote-link-state')(), { state: 'disconnected', sequence: 1 })
  assert.equal(f.handlers.get('odk-remote-publish-page-state')(null, { page: 'home' }), true)
  assert.deepEqual(f.handlers.get('odk-app-manager-list')(), [{ appId: 'calendar' }])
  assert.deepEqual(f.handlers.get('odk-app-manager-state')(null, 'calendar'), { appId: 'calendar' })
  assert.deepEqual(f.handlers.get('odk-app-manager-intent')(null, { type: 'open-app' }), { ok: true, intent: { type: 'open-app' } })
  await f.host.stop()
  assert.equal(f.handlers.size, 0)
  assert.deepEqual([...f.callbacks.keys()], ['mic'])
  assert.deepEqual(f.calls.filter(value => typeof value === 'string'), ['bot:start', 'remote:start', 'remote:stop', 'bot:stop'])
})

test('Personal Agent preserves busy, pending, and stale acknowledgement guards', async () => {
  const f = fixture()
  const current = { agents: { state: 'live', tasks: [{ taskId: 'fixture-child', state: 'running' }] }, transcript: 'Current input', activated: true }
  f.bot.snapshot = () => ({ ...current, state: 'idle' })
  await f.host.start()
  f.broadcasts.length = 0
  const toggle = f.handlers.get('odk-personal-agent-toggle')
  assert.deepEqual(toggle(), { accepted: true })
  assert.equal(f.broadcasts[0][1].state, 'starting')
  assert.deepEqual(f.broadcasts[0][1].agents, current.agents)
  assert.equal(f.broadcasts[0][1].transcript, current.transcript)
  assert.equal(f.broadcasts[0][1].activated, true)
  f.bot.snapshot = () => ({ ...current, state: 'recording' })
  assert.deepEqual(toggle(), { accepted: false })
  f.callbacks.get('bot')({ state: 'idle' })
  assert.equal(f.broadcasts.length, 1)
  f.setState('recording')
  f.callbacks.get('bot')({ state: 'recording' })
  assert.deepEqual(toggle(), { accepted: true })
  assert.equal(f.broadcasts.at(-1)[1].state, 'sending')
  assert.deepEqual(f.broadcasts.at(-1)[1].agents, current.agents)
  f.bot.snapshot = () => ({ ...current, state: 'thinking' })
  const count = f.broadcasts.length
  f.callbacks.get('bot')({ state: 'recording' })
  assert.equal(f.broadcasts.length, count)
  f.setState('thinking')
  f.callbacks.get('bot')({ state: 'thinking' })
  assert.deepEqual(toggle(), { accepted: false })
  f.setState('unavailable')
  f.bot.snapshot = () => ({ state: 'unavailable', agents: { state: 'unavailable', tasks: [] } })
  f.setConnected(false)
  f.callbacks.get('bot')({ state: 'unavailable' })
  assert.deepEqual(toggle(), { accepted: false })
  assert.equal(f.broadcasts.at(-1)[1].activated, true)
  await f.host.stop()
})

test('proposal validation remains bounded at the same IPC boundary', async () => {
  const f = fixture()
  await f.host.start()
  const proposal = f.handlers.get('odk-personal-agent-proposal')
  for (const request of [null, { type: 'unknown' }, { type: 'proposal_respond', id: 'short', decision: 'accept' }, { type: 'proposal_presented', ids: ['short'] }, { type: 'proposal_list', text: 'x'.repeat(4096) }]) {
    assert.deepEqual(proposal(null, request), { accepted: false })
  }
  assert.deepEqual(proposal(null, { type: 'proposal_list' }), { accepted: true })
  assert.deepEqual(proposal(null, { type: 'proposal_respond', id: 'a'.repeat(36), decision: 'ignore' }), { accepted: true })
  assert.deepEqual(f.calls.filter(value => typeof value === 'object'), [{ type: 'proposal_list' }, { type: 'proposal_respond', id: 'a'.repeat(36), decision: 'ignore' }])
  for (const decision of ['done', 'snooze', 'useful', 'irrelevant', 'incorrect']) assert.deepEqual(proposal(null, { type: 'proposal_respond', id: 'a'.repeat(36), decision }), { accepted: true })
  for (const decision of ['ride_estimate', 'ride_start']) {
    const request = { type: 'proposal_respond', id: 'a'.repeat(36), decision }
    assert.deepEqual(proposal(null, request), { accepted: true })
    assert.deepEqual(f.calls.at(-1), request)
    assert.deepEqual(proposal(null, { ...request, confirmation: 'confirm' }), { accepted: false })
  }
  await f.host.stop()
})

test('smoke composition does not start optional clients', async () => {
  const f = fixture({ smokeMode: true })
  await f.host.start()
  assert.deepEqual(f.calls, [])
  assert.equal(f.handlers.has('odk-personal-agent-status'), true)
  assert.equal(f.handlers.has('odk-remote-link-state'), true)
  await f.host.stop()
})


for (const independent of [false, true]) {
test(`${independent ? 'independent' : 'default'} frame status revokes an atomically replaced provider without resetting unrelated providers`, async t => {
  const f = fixture({ independent })
  t.after(() => f.host.stop())
  await f.host.start()
  f.callbacks.get('bot')({ state: 'idle', proposals: [{ id: '00000000-0000-0000-0000-000000000001', status: 'pending', offered: true }] })
  f.broadcasts.length = 0
  f.setBot({ ...f.bot, snapshot: () => ({ state: 'idle' }) })
  const botDefinition = f.host.definition('odk.system.personal-agent')
  await f.host.replace({ ...botDefinition, manifest: { ...botDefinition.manifest, version: '2.0.0' } })
  const replacementStates = f.broadcasts.filter(([channel]) => channel === 'odk-personal-agent-status').map(([, status]) => status.state)
  assert.deepEqual(replacementStates, ['unavailable', 'idle'])
  f.broadcasts.length = 0
  for (const callback of f.frames) callback({ send() {} })
  assert.deepEqual(f.broadcasts.filter(([channel]) => channel === 'odk-personal-agent-status').map(([, status]) => status.state), ['idle'])
  f.broadcasts.length = 0
  f.setRemote({ ...f.remote })
  const remoteDefinition = f.host.definition('odk.transport.remote-link')
  await f.host.replace({ ...remoteDefinition, manifest: { ...remoteDefinition.manifest, version: '2.0.0' } })
  assert.deepEqual(f.broadcasts.filter(([channel]) => channel === 'odk-personal-agent-status').map(([, status]) => status.state), ['idle'])
})

test(`${independent ? 'independent' : 'default'} frame status updates the current UI after provider withdrawal and replacement`, async t => {
  const f = fixture({ independent })
  t.after(() => f.host.stop())
  const pending = { state: 'idle', proposals: [{ id: '00000000-0000-0000-0000-000000000001', status: 'pending', offered: true }] }
  f.bot.snapshot = () => pending
  await f.host.start()
  f.broadcasts.length = 0
  f.callbacks.get('bot')(pending)
  await f.host.setEnabled('odk.system.personal-agent', false)
  assert.equal(f.host.get(SYSTEM_PORTS.personalAgent), null)
  assert.deepEqual(f.broadcasts.filter(([channel]) => channel === 'odk-personal-agent-status').at(-1)?.[1], { state: 'unavailable' })
  assert.equal(f.handlers.has('odk-personal-agent-proposal'), false)
  f.broadcasts.length = 0
  const replacement = { ...f.bot, snapshot: () => ({ state: 'idle' }) }
  f.setBot(replacement)
  await f.host.setEnabled('odk.system.personal-agent', true)
  assert.deepEqual(f.broadcasts.filter(([channel]) => channel === 'odk-personal-agent-status').at(-1)?.[1], { state: 'idle' })
})

test(`${independent ? 'independent' : 'default'} notification plugin forwards unchanged identities and becomes inert on disable`, async () => {
  const f = fixture({ independent })
  await f.host.start()
  const forwarder = f.host.get(SYSTEM_PORTS.serviceNotifications)
  const ids = ['odk.tile.weather']
  assert.equal(forwarder.publish(ids), true)
  assert.equal(f.calls.at(-1), ids)
  await f.host.setEnabled('odk.system.service-notifications', false)
  assert.equal(f.host.get(SYSTEM_PORTS.personalAgent), f.bot)
  const count = f.calls.length
  assert.equal(forwarder.publish(ids), undefined)
  assert.equal(f.calls.length, count)
  await f.host.setEnabled('odk.system.service-notifications', true)
  assert.notEqual(f.host.get(SYSTEM_PORTS.serviceNotifications), forwarder)
  assert.equal(f.host.get(SYSTEM_PORTS.serviceNotifications).publish(ids), true)
  await f.host.setEnabled('odk.system.personal-agent', false)
  assert.equal(f.host.get(SYSTEM_PORTS.serviceNotifications).publish(ids), undefined)
  const replacement = { ...f.bot, servicePush: values => { f.calls.push(['replacement', values]); return false } }
  f.setBot(replacement)
  await f.host.setEnabled('odk.system.personal-agent', true)
  assert.equal(f.host.get(SYSTEM_PORTS.personalAgent), replacement)
  assert.equal(f.host.get(SYSTEM_PORTS.serviceNotifications).publish(ids), false)
  await f.host.stop()
})

test(`${independent ? 'independent' : 'default'} frame status preserves broadcast destinations, fallbacks, and cleanup`, async () => {
  const f = fixture({ independent })
  await f.host.start()
  const sends = []
  const frame = { send: (channel, payload) => sends.push([channel, payload]) }
  f.broadcasts.length = 0
  assert.equal(f.frames.size, 1)
  const initial = [...f.frames][0]
  initial(frame)
  assert.deepEqual(f.broadcasts, [['odk-personal-agent-status', { state: 'idle' }]])
  assert.deepEqual(sends, [['odk-remote-link-state', { state: 'disconnected', sequence: 1 }]])
  await f.host.setEnabled('odk.system.personal-agent', false)
  await f.host.setEnabled('odk.transport.remote-link', false)
  f.broadcasts.length = 0
  sends.length = 0
  for (const callback of f.frames) callback(frame)
  assert.deepEqual(f.broadcasts, [['odk-personal-agent-status', { state: 'unavailable' }]])
  assert.deepEqual(sends, [['odk-remote-link-state', { state: 'disconnected', sequence: 0 }]])
  await f.host.setEnabled('odk.system.personal-agent', true)
  f.setState('thinking')
  f.broadcasts.length = 0
  for (const callback of f.frames) callback(frame)
  assert.deepEqual(f.broadcasts, [['odk-personal-agent-status', { state: 'thinking' }]])
  await f.host.setEnabled('odk.transport.remote-link', true)
  sends.length = 0
  for (const callback of f.frames) callback(frame)
  assert.deepEqual(sends, [['odk-remote-link-state', { state: 'disconnected', sequence: 1 }]])
  await f.host.setEnabled('odk.system.frame-status', false)
  assert.equal(f.frames.size, 0)
  const count = f.broadcasts.length
  initial(frame)
  assert.equal(f.broadcasts.length, count)
  await f.host.setEnabled('odk.system.frame-status', true)
  assert.equal(f.frames.size, 1)
  await f.host.stop()
  assert.equal(f.frames.size, 0)
})

}


test('session replies retain exact references across the system channel and refuse extra authority',async()=>{
 const f=fixture();const sent=[]
 f.bot.sendText=async(...args)=>{sent.push(args);return true}
 await f.host.start()
 try {
  const send=f.handlers.get('odk-personal-agent-text')
  const reference={messageId:'a'.repeat(64),sourceKey:'b'.repeat(64),sourceRevision:'c'.repeat(64)}
  assert.deepEqual(await send(null,'继续',reference),{accepted:true})
  assert.deepEqual(sent,[['继续',reference]])
  assert.deepEqual(await send(null,'Untrusted',{...reference,target:'mac'}),{accepted:false})
  assert.equal(sent.length,1)
  assert.deepEqual(await send(null,'Ordinary'),{accepted:true})
  assert.deepEqual(sent.at(-1),['Ordinary'])
 } finally {await f.host.stop()}
})

test('consumer recovery requires the configured Shell client and optional client method', async t => {
  const trusted = {}, f = fixture({ isClient: event => event === trusted })
  t.after(() => f.host.stop())
  f.bot.consumerReady = id => { f.calls.push(id); return true }
  await f.host.start()
  const ready = f.handlers.get('odk-personal-agent-consumer-ready'), id = '11111111-1111-4111-8111-111111111111'
  assert.deepEqual(ready({}, id), { accepted: false })
  assert.deepEqual(ready(trusted, id), { accepted: true })
  assert.equal(f.calls.filter(call => call === id).length, 1)
  delete f.bot.consumerReady
  assert.deepEqual(ready(trusted, id), { accepted: false }, 'legacy replacement clients remain supported')
  await f.host.setEnabled('odk.system.personal-agent', false)
  assert.equal(f.handlers.has('odk-personal-agent-consumer-ready'), false)
})
test('legacy composition cannot admit a consumer readiness request without a client check', async t => {
  const f = fixture(); t.after(() => f.host.stop()); f.bot.consumerReady = () => { throw Error('Must not dispatch') }
  await f.host.start()
  assert.deepEqual(f.handlers.get('odk-personal-agent-consumer-ready')({}, '11111111-1111-4111-8111-111111111111'), { accepted: false })
})


test('Stop can only send for a trusted consumer and an exact active owner turn', async t => {
  const trusted = {}, f = fixture({ isClient: event => event === trusted })
  t.after(() => f.host.stop())
  const id = '473ff80b-3f0a-44f7-a474-fe7526bb4f98'
  const calls = []
  f.bot.stopTurn = turnId => { calls.push(turnId); return true }
  const active = { state: 'thinking', stopInput: true, ownerTurnId: id }
  f.bot.snapshot = () => active
  await f.host.start()
  const stop = f.handlers.get('odk-personal-agent-stop-turn')
  assert.equal(typeof stop, 'function')
  assert.deepEqual(stop({}, id), { sent: false })
  assert.deepEqual(stop(trusted, id.toUpperCase()), { sent: false })
  assert.deepEqual(stop(trusted, [id]), { sent: false })
  for (const invalid of [{ stopInput: false }, { ownerOnly: true }, { replyTo: {} }, { state: 'recording' },
    { state: 'unavailable' }, { ownerTurnId: 'ed951197-7200-4cab-8828-9f4f33a48556' }]) {
    f.bot.snapshot = () => ({ ...active, ...invalid })
    assert.deepEqual(stop(trusted, id), { sent: false })
  }
  f.bot.snapshot = () => active
  const count = f.broadcasts.length
  assert.deepEqual(stop(trusted, id), { sent: true })
  assert.deepEqual(calls, [id])
  assert.equal(f.broadcasts.length, count, 'transport cannot publish a completed turn')
  await f.host.stop()
  assert.deepEqual(stop(trusted, id), { sent: false })
})

test('recording cancellation blocks duplicate input until cleanup acknowledgement', async () => {
  const trusted = {}, f = fixture({ isClient: event => event === trusted })
  f.bot.cancelRecording = () => { f.calls.push('cancel'); return true }
  f.bot.snapshot = () => ({state:'recording',cancelInput:true})
  await f.host.start()
  const cancel = f.handlers.get('odk-personal-agent-cancel')
  assert.equal(typeof cancel, 'function')
  assert.deepEqual(cancel({}), {accepted:false}, 'foreign clients cannot cancel recording')
  assert.deepEqual(cancel(trusted), {accepted:true})
  assert.deepEqual(cancel(trusted), {accepted:false})
  assert.deepEqual(f.handlers.get('odk-personal-agent-toggle')(), {accepted:false})
  const count = f.broadcasts.length
  f.callbacks.get('bot')({state:'recording',cancelInput:true})
  assert.equal(f.broadcasts.length, count, 'stale recording cannot clear cancellation')
  f.bot.snapshot = () => ({state:'idle',cancelInput:true})
  f.callbacks.get('bot')({state:'idle',cancelInput:true})
  assert.deepEqual(cancel(trusted), {accepted:false})
  assert.deepEqual(f.handlers.get('odk-personal-agent-toggle')(), {accepted:true})
  assert.equal(f.calls.filter(x => x === 'cancel').length, 1)
  await f.host.stop()
})


test('native Pi configuration and auth links remain scoped to the trusted Shell client', async t => {
  const trusted = {}, foreign = {}
  const opened = [], commands = []
  const f = fixture({ isClient: event => event === trusted, openExternal: async url => opened.push(url) })
  t.after(() => f.host.stop())
  let result = { login: { event: { url: 'https://provider.example/login' } } }
  f.bot.configure = async command => { commands.push(command); return result }
  await f.host.start()
  const configure = f.handlers.get('odk-personal-agent-config'), open = f.handlers.get('odk-personal-agent-auth-open')
  await assert.rejects(configure(foreign, { action: 'status' }), /client/)
  assert.equal(commands.length, 0)
  assert.deepEqual(await configure(trusted, { action: 'status' }), result)
  assert.equal(await open(foreign, result.login.event.url), false)
  assert.equal(await open(trusted, 'https://other.example/'), false)
  assert.equal(await open(trusted, result.login.event.url), true)
  assert.deepEqual(opened, ['https://provider.example/login'])
  for (const url of ['http://provider.example/login', 'https://user:secret@provider.example/login', 'not a URL']) {
    result = { login: { event: { url } } }
    await configure(trusted, { action: 'status' })
    assert.equal(await open(trusted, url), false)
    assert.equal(await open(trusted, 'https://provider.example/login'), false, 'new configuration invalidates an old login URL')
  }
  let finish
  f.bot.configure = () => new Promise(resolve => { finish = resolve })
  const stale = configure(trusted, { action: 'login_start' })
  f.bot.configure = async () => ({ state: 'ready' })
  await configure(trusted, { action: 'status' })
  finish({ login: { event: { url: 'https://provider.example/stale' } } })
  assert.equal(await stale, null, 'a superseded response cannot return an old auth link')
  assert.equal(await open(trusted, 'https://provider.example/stale'), false)
})


test('native Gmail source navigation only opens a currently offered message from the trusted Shell', async t => {
  const trusted = {}, opened = []
  const f = fixture({ isClient: event => event === trusted, openExternal: async url => opened.push(url) })
  t.after(() => f.host.stop())
  const p = { id: 'e311a280-c0b9-4411-96cd-4e1e92385349', status: 'pending', offered: true, action: null,
    sources: [{ kind: 'gmail', label: 'Gmail', messageId: '18b123abcd' },
      { kind: 'gmail', label: 'Gmail', messageId: '18b456ef' }] }
  let status = { state: 'idle', proposals: [p] }
  f.bot.snapshot = () => status
  await f.host.start()
  const open = f.handlers.get('odk-personal-agent-gmail-open')
  assert.equal(await open({}, p.id, '18b123abcd'), false)
  assert.equal(await open(trusted, p.id, '18b123abcd?x=y'), false)
  assert.equal(await open(trusted, p.id, '18b456ef'), false)
  assert.equal(await open(trusted, 'different-proposal', '18b123abcd'), false)
  assert.equal(await open(trusted, p.id, '18b123abcd'), true)
  status = { ...status, proposals: [{ ...p, status: 'expired' }] }
  assert.equal(await open(trusted, p.id, '18b123abcd'), false)
  assert.deepEqual(opened, ['https://mail.google.com/mail/#all/18b123abcd'])
})

test('only the current trusted Shell client can request and receive a private bot conversation', async t => {
  const trusted = {}
  let current = trusted, calls = 0
  const f = fixture({ isClient: event => event === current })
  t.after(() => f.host.stop())
  const privateRead = Promise.withResolvers()
  f.bot.botCommand = () => { calls++; return privateRead.promise }
  await f.host.start()
  const request = f.handlers.get('odk-personal-agent-bot')
  const command = { action: 'read', id: 'reader' }
  assert.deepEqual(await request({}, command), { ok: false, reason: 'unavailable' })
  assert.equal(calls, 0)
  const reply = request(trusted, command)
  current = {}
  privateRead.resolve({ ok: true, role: 'PRIVATE_ROLE' })
  assert.equal((await reply).ok, false)
  assert.equal(calls, 1)
  assert.doesNotMatch(JSON.stringify(f.broadcasts), /PRIVATE_ROLE/)
})

test('Pi configuration cannot leave a pending microphone transition across cancellation or reconnect', async t => {
  const trusted = {}
  const f = fixture({ isClient: event => event === trusted })
  t.after(() => f.host.stop())
  await f.host.start()
  const configure = f.handlers.get('odk-personal-agent-config')
  const toggle = f.handlers.get('odk-personal-agent-toggle')
  const text = f.handlers.get('odk-personal-agent-text')
  const login = Promise.withResolvers()
  f.bot.configure = () => login.promise
  const request = configure(trusted, { action: 'login' })
  assert.deepEqual(toggle(), { accepted: false })
  login.resolve({ login: { state: 'prompt' } })
  await request
  assert.deepEqual(toggle(), { accepted: false })
  assert.deepEqual(await text(trusted, 'Keep my draft'), { accepted: false, delivery: 'refused' })
  assert.equal(f.calls.includes('toggle'), false)
  f.bot.configure = async () => ({})
  await configure(trusted, { action: 'cancel' })
  assert.deepEqual(toggle(), { accepted: true })
  f.callbacks.get('bot')({ state: 'error' })
  f.bot.configure = async () => ({ login: { state: 'working' } })
  await configure(trusted, { action: 'login' })
  assert.deepEqual(toggle(), { accepted: false })
  f.callbacks.get('bot')({ state: 'unavailable' })
  f.callbacks.get('bot')({ state: 'idle' })
  assert.deepEqual(toggle(), { accepted: true })
})

test('a late toggle refusal cannot release a later request', async t => {
  const f = fixture()
  t.after(() => f.host.stop())
  await f.host.start()
  const toggle = f.handlers.get('odk-personal-agent-toggle')
  const commands = []
  f.bot.toggle = id => { commands.push(id); return true }
  assert.equal(toggle().accepted, true)
  f.callbacks.get('bot')({ state: 'error' })
  assert.equal(toggle().accepted, true)
  assert.notEqual(commands[0], commands[1])
  f.callbacks.get('bot')({ state: 'idle', toggleRefusal: { requestId: commands[0], reason: 'configuration' } })
  assert.equal(toggle().accepted, false)
  f.callbacks.get('bot')({ state: 'idle', toggleRefusal: { requestId: commands[1], reason: 'configuration' } })
  assert.deepEqual(f.broadcasts.at(-1)[1], { state: 'idle', voiceFailure: 'configuration' })
  assert.equal(toggle().accepted, true)
})

test('pending microphone transitions refuse only competing input and keep status consistent', async t => {
  const trusted = {}, f = fixture({ isClient: event => event === trusted })
  t.after(() => f.host.stop())
  const sent = [], delivery = Promise.withResolvers()
  f.bot.sendTextReceipt = text => { sent.push(text); return delivery.promise }
  f.bot.replyActionReceipt = id => { sent.push(id); return { accepted: true, delivery: 'accepted' } }
  f.bot.cancelRecording = () => true
  f.bot.snapshot = () => ({ state: 'idle' })
  await f.host.start()
  const command = type => f.handlers.get('odk-personal-agent-' + type)
  const id = 'e'.repeat(64)
  const inFlight = command('text')(trusted, 'Already sent')
  const check = async (operation, state) => {
    assert.equal(command(operation)(trusted).accepted, true)
    const refused = { accepted: false, delivery: 'refused' }
    assert.deepEqual([
      command('status')(trusted).state,
      await command('text')(trusted, 'Keep my draft'),
      await command('reply-action')(trusted, id),
    ], [state, refused, refused])
    assert.deepEqual(sent, ['Already sent'])
  }
  await check('toggle', 'starting')
  delivery.resolve({ accepted: false, delivery: 'unknown' })
  assert.deepEqual(await inFlight, { accepted: false, delivery: 'unknown' })
  f.bot.snapshot = () => ({ state: 'recording', cancelInput: true })
  f.callbacks.get('bot')(f.bot.snapshot())
  await check('toggle', 'sending')
  f.callbacks.get('bot')({ state: 'idle' })
  f.callbacks.get('bot')(f.bot.snapshot())
  await check('cancel', 'sending')
  f.bot.snapshot = () => ({ state: 'idle' })
  f.callbacks.get('bot')(f.bot.snapshot())
  assert.equal(command('status')(trusted).state, 'idle')
  assert.deepEqual(await command('reply-action')(trusted, id), { accepted: true, delivery: 'accepted' })
  assert.deepEqual(sent, ['Already sent', id])
})
