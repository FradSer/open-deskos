const { notPortedOnWindows } = require("./not-ported")
// A Windows Shell Host does not port this capability; the reference host runs it.
if (notPortedOnWindows(require("node:test").test, "unix-socket")) return

const { test } = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')
const { integrationURL } = require('./helpers/repo-root')
const { createPersonalAgentClient, resolvePersonalAgentSocketPath } = require('../src/personal-agent-client')
const { parseRemoteConversation } = require('../src/remote-conversation-frame')

test('Stop requires an advertised owner turn and never targets a new turn or replays on reconnect', { timeout: 5000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-stop-'))
  const socketPath = path.join(dir, 'a.sock')
  const peers = new Set(), commands = []
  const server = net.createServer(peer => {
    peers.add(peer)
    peer.on('error', () => {})
    let pending = ''
    peer.on('data', chunk => {
      const lines = (pending + chunk).split('\n')
      pending = lines.pop()
      for (const line of lines) commands.push(JSON.parse(line))
    })
  })
  const client = createPersonalAgentClient({ socketPath, reconnectDelayMs: 5 })
  t.after(async () => {
    client.stop()
    for (const peer of peers) peer.destroy()
    await new Promise(resolve => server.close(resolve))
    await fs.rm(dir, { recursive: true, force: true })
  })
  const first = 'adfc8c09-471c-4801-840d-3542b3d75530'
  const active = { state: 'thinking', stopInput: true, ownerTurnId: first }
  server.listen(socketPath)
  await once(server, 'listening')
  const connected = once(server, 'connection')
  client.start()
  let [peer] = await connected
  await once(peer, 'data')
  let step = 0
  async function frame(change) {
    const message = String(++step)
    const next = new Promise(resolve => {
      const release = client.subscribe(status => { if (status.message === message) { release(); resolve(status) } })
    })
    peer.write(JSON.stringify({ v: 1, type: 'status', ...active, ...change, message }) + '\n')
    return next
  }
  for (const invalid of [{ stopInput: undefined }, { stopInput: 1 }, { ownerOnly: true }, { ownerOnly: 'true' },
    { replyTo: {} }, { state: 'recording' }, { state: 'idle' }, { state: 'unavailable' }, { ownerTurnId: first.toUpperCase() }]) {
    assert.notEqual((await frame(invalid)).stopInput, true)
    assert.equal(client.stopTurn(first), false)
  }
  const announced = await frame({})
  assert.equal(announced.stopInput, true)
  const { projectPersonalAgentFrame } = require('../src/personal-agent-frame')
  assert.equal(Object.hasOwn(projectPersonalAgentFrame(announced), 'stopInput'), false, 'the Link projection has no Stop command')
  assert.equal(client.stopTurn([first]), false)
  const received = once(peer, 'data')
  assert.equal(client.stopTurn(first), true)
  assert.equal(client.stopTurn(first), false)
  assert.equal(client.snapshot().state, 'thinking')
  await received
  const reconnected = once(server, 'connection')
  peer.destroy()
  ;[peer] = await reconnected
  await once(peer, 'data')
  assert.equal(client.stopTurn(first), false)
  await frame({})
  assert.equal(client.stopTurn(first), false)
  const second = 'bf010814-4acb-4e49-921d-db646041523d'
  await frame({ ownerTurnId: second })
  assert.equal(client.stopTurn(first), false)
  const stopped = once(peer, 'data')
  assert.equal(client.stopTurn(second), true)
  await stopped
  assert.deepEqual(commands.filter(command => command.type !== 'status'),
    [first, second].map(ownerTurnId => ({ v: 1, type: 'stop_turn', ownerTurnId })))
})

test('Gateway decisions project one read-only reminder without changing ordinary conversation records', () => {
  const decision = { id: 'a'.repeat(64), threadId: 'b'.repeat(64), sessionId: '64a7f377-3169-447c-9b85-547a2454c28f',
    at: 1, kind: 'approval', taskName: 'Agent task', label: 'Review a sample' }
  const completion = { id: 'c'.repeat(64), text: 'Task finished.', sources: [],
    verification: 'reported_unverified', synthesisVerification: 'passed', omittedSources: 0 }
  const projected = parseRemoteConversation({ state: 'live', messages: [completion],
    decisions: [{ ...decision, options: ['approve'], action: 'respond' }, decision, { ...decision, id: 'd'.repeat(64), kind: 'finished' }] })
  assert.deepEqual(projected.messages, [completion])
  assert.deepEqual(projected.decisions, [decision])
  assert.deepEqual(parseRemoteConversation({ state: 'live', messages: [], decisions: [] }).decisions, [])
})

test('separate home frames preserve voice replies and stale content across reconnect', { timeout: 3000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-home-channel-'))
  const endpoint = path.join(dir, 'a.sock')
  const server = net.createServer()
  const peers = new Set()
  server.on('connection', peer => { peers.add(peer); peer.on('error', () => {}) })
  t.after(async () => { for (const peer of peers) peer.destroy(); await new Promise(r => server.close(r)); await fs.rm(dir, { recursive: true, force: true }) })
  server.listen(endpoint)
  await once(server, 'listening')
  const client = createPersonalAgentClient({ socketPath: endpoint, reconnectDelayMs: 1 })
  t.after(() => client.stop())
  function next(predicate) {
    return new Promise(resolve => {
      let unsubscribe = () => {}
      unsubscribe = client.subscribe(frame => { if (predicate(frame)) { unsubscribe(); resolve(frame) } })
    })
  }
  let connection = once(server, 'connection')
  client.start()
  let [peer] = await connection
  await once(peer, 'data')
  const reply = '\u0000'.repeat(16384)
  const agents = { state: 'live', tasks: [{ taskId: '64a7f377-3169-447c-9b85-547a2454c28f', identity: { id: 'reporter', name: 'Reporter', avatar: 'book', revision: 'a'.repeat(64) }, state: 'running', updatedAt: '2026-10-16T00:00:00.000Z' }] }
  const remote={state:'partial',messages:[{id:'a'.repeat(64),text:'Pi reports a result.',presentation:'assistant_update',sources:[],verification:'reported_unverified',synthesisVerification:'passed'}],total:1,omitted:8,hasMore:true,heldCount:0}
  const briefing = { state: 'live', generatedAt: 1000, omittedSources: 0, items: [{ text: 'Mail content', sources: [{ id: 'mail', label: 'Mail', state: 'live' }] }] }
  let update = next(frame => frame.briefing?.state === 'live')
  peer.write(JSON.stringify({ v: 1, type: 'status', state: 'idle', ownerTurnId:'11111111-1111-4111-8111-111111111111', message: reply, agents, jev: { status: 'checking', key: 'must-not-project' }, judgment:{status:'ready',provider:'model',model:'synthetic/model-v1',body:'must-not-project'} }) + '\n' + JSON.stringify({v:1,type:'remote_conversation',remote}) + '\n' + JSON.stringify({ v: 1, type: 'briefing', briefing }) + '\n')
  assert.equal((await update).message, reply)
  assert.equal(client.snapshot().ownerTurnId,'11111111-1111-4111-8111-111111111111','owner identity projects before a session is selected')
  assert.deepEqual(client.snapshot().agents, agents)
  assert.deepEqual(client.snapshot().jev, {status:'checking'})
  assert.deepEqual(client.snapshot().judgment,{status:'ready',provider:'model',model:'synthetic/model-v1'})
  const notice = { id: 'a6ac55a6-35b6-4747-96a4-7d31b7828934', message: 'Independent notice' }
  update = next(frame => frame.message === 'New answer')
  peer.write(JSON.stringify({ v: 1, type: 'status', state: 'idle', message: 'New answer',
    notifications: [{ ...notice, secret: 'drop' }, null, { id: 7 }, { id: notice.id, message: 99 }] }) + '\n')
  assert.deepEqual((await update).notifications, [notice])
  update = next(frame => frame.message === 'PRIVATE_DRAFT')
  peer.write(JSON.stringify({ v: 1, type: 'status', state: 'idle', ownerOnly: true, message: 'PRIVATE_DRAFT', transcript: '准备回复' }) + '\n')
  assert.equal((await update).ownerOnly, true, 'the local client preserves host privacy for remote projection')
  assert.equal(client.snapshot().notifications, undefined, 'a later status does not reuse an old notification')
  const { projectPersonalAgentFrame } = require('../src/personal-agent-frame')
  assert.doesNotMatch(JSON.stringify(projectPersonalAgentFrame(client.snapshot())), /PRIVATE_DRAFT/)
  const quote = { text: 'PRIVATE_QUOTE', ui: { type: 'Suggestion', props: {}, children: [] } }
  const proposalReply = { id: 'e311a280-c0b9-4411-96cd-4e1e92385349', expiresAt: Date.now() + 30000, validUntil: 'Valid until 12:00' }
  update = next(frame => frame.message === 'PRIVATE_QUOTE')
  peer.write(JSON.stringify({ v: 1, type: 'status', state: 'idle', ownerOnly: true, ownerTurnId: '11111111-1111-4111-8111-111111111111',
    message: 'PRIVATE_QUOTE', proposalReply, replyPresentation: quote }) + '\n')
  const privateReply = await update
  assert.deepEqual(privateReply.proposalReply, proposalReply)
  assert.deepEqual(privateReply.replyPresentation, quote)
  assert.doesNotMatch(JSON.stringify(projectPersonalAgentFrame(privateReply)), /PRIVATE_QUOTE|e311a280/)
  update = next(frame => frame.message === reply)
  peer.write(JSON.stringify({ v: 1, type: 'status', state: 'idle', message: reply, agents }) + '\n')
  assert.equal((await update).ownerOnly, undefined, 'a new public turn clears the previous privacy marker')
  assert.equal(client.snapshot().proposalReply, undefined)
  const replyPresentation={text:'Earlier result',ui:{type:'Suggestion',props:{},children:[{type:'Text',props:{value:'Earlier answer detail'},children:[]}]}}
  let history={revision:2,turns:[{id:'11111111-1111-4111-8111-111111111111',at:10,transcript:'Earlier owner input',message:'Earlier answer',state:'idle',replyPresentation}],omittedCount:0}
  update=next(frame=>frame.conversation?.revision===2)
  peer.write(JSON.stringify({v:1,type:'conversation',conversation:history})+'\n')
  const historical=await update
  assert.deepEqual(historical.conversation,history)
  assert.equal(historical.message,reply,'history cannot replace current status text')
  peer.write(JSON.stringify({v:1,type:'conversation',conversation:{...history,revision:1,turns:[]}})+'\n')
  await new Promise(resolve=>setTimeout(resolve,10))
  assert.deepEqual(client.snapshot().conversation,history,'older history cannot replace a newer projection')
  assert.equal(client.snapshot().remote.messages[0].presentation,'assistant_update');assert.equal(client.snapshot().remote.state,'partial');assert.equal(client.snapshot().remote.messages[0].text,remote.messages[0].text)
  update=next(frame=>frame.state==='unavailable')
  peer.write(JSON.stringify({v:1,type:'status',state:'unavailable',textInput:false,replyInput:false,message:'Central agent disconnected'})+'\n')
  const disconnected=await update
  assert.equal(disconnected.textInput,false);assert.equal(disconnected.replyInput,false)
  assert.equal(disconnected.message,'Central agent disconnected')
  assert.deepEqual(disconnected.conversation,history,'an unavailable upstream retains history while the local pipe remains open')
  assert.equal(await client.sendText('Must not dispatch'),false)
  history={...history,revision:0}
  update=next(frame=>frame.conversation?.revision===0)
  peer.write(JSON.stringify({v:1,type:'conversation',conversation:history})+'\n')
  assert.deepEqual((await update).conversation,history,'upstream reconnect accepts a new epoch without closing the local pipe')
  update = next(frame => frame.state === 'recording')
  peer.write('{"v":1,"type":"status","state":"recording","ownerTurnId":"invalid-id","message":"","jev":{"status":"verified","body":"must-not-project"}}\n')
  assert.equal((await update).briefing.items[0].text, 'Mail content')
  assert.equal(client.snapshot().ownerTurnId,undefined,'invalid identity is rejected and does not retain the previous owner')
  assert.equal(client.snapshot().remote.messages.length,1)
  assert.deepEqual(client.snapshot().conversation,history,'live state frames retain independent history')
  assert.deepEqual(client.snapshot().jev,{status:'verified'})
  update = next(frame => frame.state === 'unavailable')
  connection = once(server, 'connection')
  peer.destroy()
  assert.equal((await update).briefing.state, 'stale')
  assert.deepEqual(client.snapshot().conversation,history,'disconnect retains visible history')
  assert.deepEqual(client.snapshot().jev,{status:'unavailable'})
  assert.equal(client.snapshot().agents.state, 'unavailable')
  ;[peer] = await connection
  await once(peer, 'data')
  update = next(frame => frame.state === 'idle')
  peer.write('{"v":1,"type":"status","state":"idle","message":""}\n')
  assert.equal((await update).briefing.state, 'stale')
  assert.equal(client.snapshot().jev,undefined,'old service does not retain earlier verified authentication')
  assert.equal(client.snapshot().judgment,undefined,'old service cannot retain an earlier ready judgment')
  update=next(frame=>frame.conversation?.revision===0)
  peer.write(JSON.stringify({v:1,type:'conversation',conversation:{...history,revision:0}})+'\n')
  assert.equal((await update).conversation.revision,0,'the first valid history of a new transport epoch replaces the cache')
})

test('microphone toggles a resident service and receives truthful status', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-v-'))
  const socketPath = path.join(dir, 'v.sock')
  const server = net.createServer()
  t.after(async () => { server.close(); await fs.rm(dir, { recursive: true, force: true }) })
  server.listen(socketPath)
  await once(server, 'listening')
  const client = createPersonalAgentClient({ socketPath })
  t.after(() => client.stop())
  const connection = once(server, 'connection')
  client.start()
  const [peer] = await connection
  t.after(() => peer.destroy())
  peer.setEncoding('utf8')
  const [request] = await once(peer, 'data')
  assert.equal(JSON.parse(request).type, 'status')
  const recording = new Promise((resolve) => client.subscribe((state) => {
    if (state.state === 'recording') resolve(state)
  }))
  peer.write('{"v":1,"type":"status","state":"recording"}\n')
  assert.equal((await recording).state, 'recording')
  peer.write('{"v":2,"type":"status","state":"thinking"}\nnot-json\n')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(client.snapshot().state, 'recording')
  const nextRequest = once(peer, 'data')
  assert.equal(client.toggle(), true)
  const [toggle] = await nextRequest
  assert.deepEqual(JSON.parse(toggle), { v: 1, type: 'toggle' })
})

test('voice levels and long Markdown replies cross the socket with validated bounds', { timeout: 3000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-v-level-'))
  const socketPath = path.join(dir, 'v.sock')
  const server = net.createServer()
  t.after(async () => { server.close(); await fs.rm(dir, { recursive: true, force: true }) })
  server.listen(socketPath)
  await once(server, 'listening')
  const client = createPersonalAgentClient({ socketPath, reconnectDelayMs: 60_000 })
  t.after(() => client.stop())
  const connection = once(server, 'connection')
  client.start()
  const [peer] = await connection
  t.after(() => peer.destroy())
  await once(peer, 'data')
  async function send(record) {
    const next = new Promise((resolve) => {
      const unsubscribe = client.subscribe((status) => {
        if (status.message !== record.message) return
        unsubscribe()
        resolve(status)
      })
    })
    peer.write(`${JSON.stringify({ v: 1, type: 'status', ...record })}\n`)
    return next
  }
  for (const [index, level] of [0, 0.25, 1, -1, 2, null, '0.5', undefined].entries()) {
    const status = await send({ state: 'recording', level, message: `level-${index}` })
    assert.equal(status.level, typeof level === 'number' && level >= 0 && level <= 1 ? level : 0)
  }
  assert.equal((await send({ state: 'thinking', level: 0.5, message: 'working' })).level, 0)
  const transcript = '请帮我整理任务 <script>literal</script>'
  for (const [state, message] of [['thinking', ''], ['thinking', '# Reply'], ['idle', '# Reply\nComplete']]) {
    const status = await send({ state, message, transcript })
    assert.equal(status.transcript, transcript)
    assert.equal(status.message, message)
  }
  assert.equal((await send({ state: 'thinking', message: 'invalid', transcript: { text: 'bad' } })).transcript, '')
  assert.equal((await send({ state: 'thinking', message: 'bounded', transcript: 'x'.repeat(5000) })).transcript.length, 4096)
  assert.equal((await send({ state: 'recording', message: 'new recording', transcript })).transcript, '')
  const message = '\u0001'.repeat(16384)
  const full = await send({ state: 'idle', message, transcript: '\u0002'.repeat(4096) })
  assert.equal(full.message, message)
  assert.equal(full.transcript, '\u0002'.repeat(4096))
  const {PersonalAgentService}=await import(integrationURL('personal-agent/src/service.mjs', __dirname))
  for(const reason of ['microphone','timeout','unavailable','protocol','invalid_audio','cancelled']) {
    const service=new PersonalAgentService({record:async()=>{throw Error('unused')},transcribe:async()=>'',prompt:async()=>''})
    const recording={done:new Promise(()=>{}),stop:async()=>'',cleanup:async()=>{}}
    service.reserveRemoteRecording(recording,()=>{})
    await service.cancelRemoteRecording(recording,reason)
    const status=await send({...service.status,message:'Updated owner wording '+reason})
    assert.equal(status.voiceFailure,reason==='cancelled'?undefined:reason,'producer cause survives without matching message text')
    service.setState('thinking','Next turn')
    assert.equal((await send(service.status)).voiceFailure,undefined,'next turn clears the old cause')
    await service.close()
  }
  for(const voiceFailure of ['unknown',{code:'microphone'},'microphone']) {
    const status=await send({state:voiceFailure==='microphone'?'idle':'error',voiceFailure,message:'Rejected cause '+JSON.stringify(voiceFailure)})
    assert.equal(status.voiceFailure,undefined,'unknown causes and causes on a nonerror state are dropped')
  }
  const disconnected = new Promise((resolve) => client.subscribe((status) => {
    if (status.state === 'unavailable') resolve(status)
  }))
  peer.write(`${'x'.repeat(131073)}\n`)
  assert.equal((await disconnected).state, 'unavailable')
})

test('missing runtime path never queues a microphone toggle', () => {
  assert.equal(resolvePersonalAgentSocketPath({}), null)
  assert.equal(resolvePersonalAgentSocketPath({ XDG_RUNTIME_DIR: 'relative' }), null)
  assert.equal(resolvePersonalAgentSocketPath({ XDG_RUNTIME_DIR: '/run/user/1000' }), '/run/user/1000/odk-personal-agent/agent.sock')
  const client = createPersonalAgentClient({ socketPath: null })
  client.start()
  assert.equal(client.toggle(), false)
  assert.equal(client.snapshot().state, 'unavailable')
  client.stop()
})

test('proposals cross the existing private voice link and decisions return on it', { timeout: 5000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-proposal-'))
  const socketPath = path.join(dir, 'v.sock')
  const server = net.createServer()
  server.listen(socketPath); await once(server, 'listening')
  const client = createPersonalAgentClient({ socketPath })
  let peer
  t.after(async () => { client.stop(); peer?.destroy(); server.close(); await fs.rm(dir, { recursive: true, force: true }) })
  const connection = once(server, 'connection'); client.start(); [peer] = await connection; await once(peer, 'data')
  const proposal = { id: 'e311a280-c0b9-4411-96cd-4e1e92385349', ruleId: 'dry', status: 'pending', advice: '检查盆土', evidence: [], confirmation: '记住 watering：检查盆土' }
  const received = new Promise(resolve => { const off = client.subscribe(status => { if (status.proposals?.length) { off(); resolve(status) } }) })
  peer.write(JSON.stringify({ v: 1, type: 'status', state: 'idle', proposals: [proposal], proposalPopup: true,
    proposalError: 'Some suggestions could not be generated', proposalPartialFailure: true,
    proposalCapabilities: { read: true, respond: false, acknowledge: false } }) + '\n')
  const frame = await received
  assert.equal(frame.proposalPopup, true); assert.deepEqual(frame.proposals, [proposal]); assert.deepEqual(frame.proposalCapabilities, { read: true, respond: false, acknowledge: false })
  assert.equal(frame.proposalError, 'Some suggestions could not be generated')
  assert.equal(frame.proposalPartialFailure, true)
  const command = once(peer, 'data'); assert.equal(client.proposalCommand({ type: 'proposal_respond', id: proposal.id, decision: 'accept', confirmation: proposal.confirmation }), true)
  assert.deepEqual(JSON.parse((await command)[0]), { v: 1, type: 'proposal_respond', id: proposal.id, decision: 'accept', confirmation: proposal.confirmation })
})

test('completion hints coalesce until the authenticated Bot connection is ready', {timeout:3000}, async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'odk-completion-queue-')),endpoint=path.join(dir,'a.sock')
  const server=net.createServer(),peers=new Set(),records=[]
  server.on('connection',peer=>{peers.add(peer);let buffer='';peer.on('error',()=>{});peer.on('data',chunk=>{buffer+=chunk;const lines=buffer.split('\n');buffer=lines.pop();for(const line of lines)records.push(JSON.parse(line))})})
  server.listen(endpoint);await once(server,'listening')
  const client=createPersonalAgentClient({socketPath:endpoint,reconnectDelayMs:1})
  t.after(async()=>{client.stop();for(const peer of peers)peer.destroy();await new Promise(r=>server.close(r));await fs.rm(dir,{recursive:true,force:true})})
  const completed=['odk.app.pi-sessions.completed']
  assert.equal(client.servicePush(completed),false);assert.equal(client.servicePush(completed),false)
  client.start()
  const end=Date.now()+1000;while(records.length<2&&Date.now()<end)await new Promise(r=>setTimeout(r,5))
  assert.deepEqual(records.map(record=>record.type),['status','proactive_event'])
  assert.deepEqual(records[1].readingIds,completed)
  assert.equal(records.filter(record=>record.type==='proactive_event').length,1)
  // The old peer can close after receiving bytes but before handling the hint.
  const reconnected=once(server,'connection')
  for(const peer of peers)peer.destroy()
  await reconnected
  const retryEnd=Date.now()+1000;while(records.length<4&&Date.now()<retryEnd)await new Promise(r=>setTimeout(r,5))
  assert.deepEqual(records.map(record=>record.type),['status','proactive_event','status','proactive_event'])
  assert.deepEqual(records[3].readingIds,completed,'reconnection catches up without replaying any owner command')
})

test('judgment status projects fixed safe readiness independently from optional Jev', () => {
  const {parseJudgmentStatus}=require('../src/judgment-status-frame')
  const {parseJevStatus}=require('../src/jev-status-frame')
  assert.deepEqual(parseJevStatus({status:'disabled',body:'secret'}),{status:'disabled'})
  assert.deepEqual(parseJudgmentStatus({status:'ready',provider:'model',model:'synthetic/model-v1',body:'secret'}),{status:'ready',provider:'model',model:'synthetic/model-v1'})
  for(const value of [{status:'ready',provider:'other'},{status:'ready',provider:'model',model:'https://user:secret@host'},{status:'ready',provider:'jev',model:'synthetic/model-v1'},{status:'ready',provider:'model',model:'jev-test'},null])assert.deepEqual(parseJudgmentStatus(value),{status:'unavailable',provider:'model'})
  assert.equal(parseJudgmentStatus(undefined),undefined)
})

test('a ready renderer survives socket reconnect while diagnostics alone remain read-only', { timeout: 5000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-ready-client-')), endpoint = path.join(dir, 'a.sock')
  const server = net.createServer(), peers = []
  server.on('connection', peer => { peers.push(peer); peer.on('error', () => {}) })
  await new Promise(resolve => server.listen(endpoint, resolve))
  const client = createPersonalAgentClient({ socketPath: endpoint, reconnectDelayMs: 1 })
  t.after(async () => { await client.stop(); peers.forEach(peer => peer.destroy()); await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true }) })
  let connection = once(server, 'connection'); client.start(); let [peer] = await connection
  let [bytes] = await once(peer, 'data')
  assert.equal(JSON.parse(bytes.toString().trim()).proposalConsumerReady, undefined)
  assert.equal(client.consumerReady('invalid'), false)
  const id = '11111111-1111-4111-8111-111111111111', ready = once(peer, 'data')
  assert.equal(client.consumerReady(id), true)
  assert.equal(JSON.parse((await ready)[0].toString()).proposalConsumerReady, id)
  connection = once(server, 'connection'); peer.destroy(); [peer] = await connection
  ;[bytes] = await once(peer, 'data')
  assert.equal(JSON.parse(bytes.toString()).proposalConsumerReady, id)
  const update = new Promise(resolve => { const off = client.subscribe(frame => { if (frame.proposalRecovery) { off(); resolve(frame) } }) })
  peer.write(JSON.stringify({ v: 1, type: 'status', state: 'idle', proposals: [], proposalPopup: true, proposalRecovery: true }) + '\n')
  assert.equal((await update).proposalRecovery, true)
})


test('text receipts distinguish an explicit refusal from a lost connection and gate recording cancellation', {timeout:3000}, async t => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'odk-input-receipt-')),socketPath=path.join(dir,'bot.sock')
  const peers=new Set(),commands=[]
  const malformed=new Map([['missing',undefined],['null',null],['zero',0],['string','false'],['object',{}]])
  const server=net.createServer(peer=>{
    peers.add(peer);peer.on('error',()=>{})
    let buffer=''
    peer.on('data',chunk=>{
      buffer+=chunk;const lines=buffer.split('\n');buffer=lines.pop()
      for(const line of lines){const frame=JSON.parse(line);commands.push(frame)
        if(frame.type==='text'&&frame.text.startsWith('malformed-'))peer.write(JSON.stringify({v:1,type:'text_receipt',requestId:frame.requestId,accepted:malformed.get(frame.text.slice(10))})+'\n')
        if(frame.type==='text'&&frame.text==='accepted')peer.write(JSON.stringify({v:1,type:'text_receipt',requestId:frame.requestId,accepted:true})+'\n')
        if(frame.type==='text'&&frame.text==='refused')peer.write(JSON.stringify({v:1,type:'text_receipt',requestId:frame.requestId,accepted:false})+'\n')
        if(frame.type==='text'&&frame.text==='lost')peer.destroy()
      }
    })
  })
  const client=createPersonalAgentClient({socketPath,reconnectDelayMs:60000})
  t.after(async()=>{client.stop();for(const peer of peers)peer.destroy();await new Promise(r=>server.close(r));await fs.rm(dir,{recursive:true,force:true})})
  server.listen(socketPath);await once(server,'listening')
  const connected=once(server,'connection');client.start();const [peer]=await connected;await once(peer,'data')
  async function status(record){
    const next=new Promise(resolve=>{const unsubscribe=client.subscribe(frame=>{if(frame.message===record.message){unsubscribe();resolve(frame)}})})
    peer.write(JSON.stringify({v:1,type:'status',...record})+'\n');await next
  }
  await status({state:'recording',message:'legacy'})
  assert.equal(client.cancelRecording(),false,'an older resident never receives an unsupported command')
  await status({state:'recording',message:'supported',cancelInput:true})
  const received=once(peer,'data');assert.equal(client.cancelRecording(),true);await received
  assert.ok(commands.some(frame=>frame.type==='cancel_recording'))
  await status({state:'idle',message:'ready',textInput:true})
  for(const name of malformed.keys())assert.deepEqual(await client.sendTextReceipt('malformed-'+name),{accepted:false,delivery:'unknown'},name+' acceptance does not prove refusal')
  assert.deepEqual(await client.sendTextReceipt('accepted'),{accepted:true,delivery:'accepted'})
  assert.deepEqual(await client.sendTextReceipt('refused'),{accepted:false,delivery:'refused'})
  assert.deepEqual(await client.sendTextReceipt('lost'),{accepted:false,delivery:'unknown'})
  assert.equal(commands.filter(frame=>frame.type==='text').length,8)
})


test('native Pi requests correlate replies and reject a disconnect without replay', { timeout: 3000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-pi-config-'))
  const socketPath = path.join(dir, 'a.sock'), server = net.createServer(), peers = new Set(), commands = []
  server.on('connection', peer => {
    peers.add(peer); peer.on('error', () => {})
    let remainder = ''
    peer.on('data', data => {
      remainder += data
      const lines = remainder.split('\n'); remainder = lines.pop()
      for (const line of lines) {
        const command = JSON.parse(line)
        if (command.type !== 'pi_config') continue
        commands.push(command)
        if (command.command.action === 'status') {
          peer.write(JSON.stringify({ v: 1, type: 'pi_config_result', requestId: 'foreign', result: { wrong: true } }) + '\n')
          peer.write(JSON.stringify({ v: 1, type: 'pi_config_result', requestId: command.requestId, result: { state: 'ready' } }) + '\n')
        } else peer.destroy()
      }
    })
  })
  const client = createPersonalAgentClient({ socketPath, reconnectDelayMs: 60000 })
  t.after(async () => { client.stop(); for (const peer of peers) peer.destroy(); await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true }) })
  server.listen(socketPath); await once(server, 'listening')
  const connection = once(server, 'connection'); client.start(); const [peer] = await connection; await once(peer, 'data')
  assert.deepEqual(await client.configure({ action: 'status' }), { state: 'ready' })
  await assert.rejects(client.configure({ action: 'login_start' }), /disconnected/)
  assert.equal(commands.length, 2, 'a lost reply never repeats the command')
  await assert.rejects(client.configure({ action: 'status' }), /disconnected/)
  assert.equal(commands.length, 2)
})

test('a resident Hydra projection crosses the display status frame and stays bounded', { timeout: 3000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-hydra-frame-'))
  const endpoint = path.join(dir, 'a.sock')
  const server = net.createServer()
  const peers = new Set()
  server.on('connection', peer => { peers.add(peer); peer.on('error', () => {}) })
  t.after(async () => { for (const peer of peers) peer.destroy(); await new Promise(r => server.close(r)); await fs.rm(dir, { recursive: true, force: true }) })
  server.listen(endpoint)
  await once(server, 'listening')
  const client = createPersonalAgentClient({ socketPath: endpoint, reconnectDelayMs: 1 })
  t.after(() => client.stop())
  let connection = once(server, 'connection')
  client.start()
  let [peer] = await connection
  await once(peer, 'data')
  const hydra = { configured: true, connected: true, mainOnline: true,
    env: { tempC: 27.1, humidity: 74, pressureHpa: 1015, lux: 0, stale: false, updatedAt: 1000 },
    nodes: [{ id: 1, soilPercent: 49, pump: false, online: true, stale: false, soilStale: false, soilUpdatedAt: 900 }], updatedAt: 1000 }
  const frame = { state: 'live', generatedAt: 1000, omittedSources: 0, items: [{ text: 'Hydra plants humidity: 74%.', sources: [{ id: 'odk.tile.hydra', label: 'Hydra plants', state: 'live' }] }], hydra }
  peer.write(JSON.stringify({ v: 1, type: 'briefing', briefing: frame }) + '\n')
  await new Promise(r => setTimeout(r, 50))
  assert.equal(client.snapshot().hydra.env.humidity, 74)
  assert.equal(client.snapshot().hydra.nodes[0].soilPercent, 49)
  peer.write(JSON.stringify({ v: 1, type: 'briefing', briefing: { ...frame, hydra: { ...hydra, connected: false } } }) + '\n')
  await new Promise(r => setTimeout(r, 50))
  assert.equal(client.snapshot().hydra, undefined)
})

test('an owner-only notice stays off the display link', () => {
  const { projectPersonalAgentFrame } = require('../src/personal-agent-frame')
  const status = { state: 'idle', notifications: [{ id: 'notice', message: 'Update', secret: 'drop' }] }
  assert.deepEqual(projectPersonalAgentFrame(status).notifications, [{ id: 'notice', message: 'Update' }])
  assert.equal(projectPersonalAgentFrame({ ...status, ownerOnly: true }).notifications, undefined)
})
