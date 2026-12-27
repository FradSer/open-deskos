import {test} from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import {randomUUID} from 'node:crypto'
import {mkdtemp,realpath,writeFile,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {PersonalAgentService} from '../src/service.mjs'
import {listen} from '../src/socket.mjs'
import {createDisplayRelay} from '../src/display-relay.mjs'
import {createRemoteVoice} from '../src/remote-voice.mjs'
import {createDisplayVoice} from '../src/display-voice.mjs'
import {createConversationProjection} from '../src/conversation-projection.mjs'
import {readFrames,writeFrame} from '../src/channel-frames.mjs'
import {endpoint,fixtureToken} from './helpers/private-channel.mjs'

async function until(check){const deadline=Date.now()+2500;while(!check()){if(Date.now()>deadline)assert.fail('Central state did not arrive');await new Promise(r=>setTimeout(r,5))}}

test('a display relays only an exact generation stop and the resident rejects a stale ID', {
  timeout: 6000, skip: process.platform === 'win32' ? 'This fixture uses a POSIX hub socket.' : false,
}, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'odk-turn-stop-')))
  const local = endpoint(directory, 'display'), socket = endpoint(directory, 'hub')
  const stopped = [], clients = [], frames = []
  const id = randomUUID(), status = { v: 1, type: 'status', state: 'thinking', ownerTurnId: id, stopInput: true }
  const service = { status, subscribe: () => () => {}, stopTurn: value => { stopped.push(value); return true } }
  const hub = await listen(socket, service, { token: fixtureToken })
  const relay = await createDisplayRelay({ endpoint: local, stateDir: directory, alias: 'cm5-agent', token: fixtureToken,
    connect: () => net.connect(socket) })
  t.after(async () => {
    clients.forEach(client => client.destroy())
    await relay.close()
    await hub.close()
    await rm(directory, { recursive: true, force: true })
  })
  async function open(path) {
    const client = net.connect(path)
    clients.push(client)
    readFrames(client, frame => frames.push(frame))
    await once(client, 'connect')
    await writeFrame(client, { v: 1, type: 'status' })
    return client
  }
  const display = await open(local)
  await until(() => frames.some(frame => frame.stopInput))
  const stop = { v: 1, type: 'stop_turn', ownerTurnId: id }
  await writeFrame(display, stop)
  await until(() => stopped.length > 0 || display.destroyed)
  assert.deepEqual(stopped, [id])
  const direct = await open(socket)
  await writeFrame(direct, { ...stop, ownerTurnId: randomUUID() })
  await writeFrame(direct, { ...stop, text: 'invalid' })
  await until(() => direct.destroyed)
  const badDisplay = await open(local)
  await writeFrame(badDisplay, { ...stop, ownerTurnId: 'invalid' })
  await until(() => badDisplay.destroyed)
  assert.equal(display.destroyed, false)
  assert.deepEqual(stopped, [id])
})

test('a reconnected display can recover one admission receipt without repeating a turn', { skip: process.platform === 'win32' }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'odk-receipt-')))
  const socket = endpoint(directory, 'hub'), calls = [], clients = []
  const actionId = 'f'.repeat(64)
  let release
  const service = new PersonalAgentService({
    getReplyActions: () => [{ id: actionId, label: 'Run', text: 'run' }],
    prompt: async text => {
      calls.push(text)
      return text === 'first' ? new Promise(resolve => { release = resolve }) : 'answered'
    },
  })
  const hub = await listen(socket, service, { token: fixtureToken })
  t.after(async () => {
    release?.('done')
    clients.forEach(c => c.destroy())
    await hub.close()
    await service.close()
    await rm(directory, { recursive: true, force: true })
  })
  const connect = async host => {
    const client = net.connect(socket), receipts = []
    clients.push(client)
    readFrames(client, f => { if (f.type === 'text_receipt') receipts.push(f) })
    await once(client, 'connect')
    if (host) await writeFrame(client, { v: 1, type: 'host_apps_hello', host: { name: host, platform: 'win32' } })
    return async frame => {
      await writeFrame(client, { v: 1, type: 'text', ...frame })
      await until(() => receipts.length)
      return receipts.shift().accepted
    }
  }
  const first = { requestId: randomUUID(), text: 'first' }
  const follow = { requestId: randomUUID(), text: 'next' }
  const action = { requestId: randomUUID(), text: '', actionId }
  const send = await connect()
  assert.equal(await send(first), true)
  assert.equal(await send(first), true)
  assert.equal(await send(follow), false)
  release('done')
  await service.pending
  clients[0].destroy()
  const retry = await connect()
  assert.equal(await retry(first), true)
  assert.equal(await retry({ ...first, text: 'changed' }), false)
  assert.equal(await retry({ ...action, requestId: first.requestId }), false)
  assert.equal(await retry(follow), true)
  assert.equal(await retry(action), true)
  assert.equal(await retry(action), true)
  const remote = await connect('HANDHELD')
  assert.equal(await remote(follow), false)
  assert.deepEqual(calls, ['first', 'next', 'run'])
})
function wav(){const b=Buffer.alloc(44+640);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(640,40);return b}

test('actual channels admit Windows audio and CM5 audio through one resident and one public history', {timeout:5000,skip:process.platform==='win32'?'CM5 resident socket and remote recording require the Linux owner host':false},async t=>{
 const directory=await realpath(await mkdtemp(join(tmpdir(),'odk-central-'))),bytes=wav(),file=join(directory,'fixture.wav')
 await writeFile(file,bytes,{mode:0o600})
 let localRecords=0,displayRecords=0,prompts=0,transcriptions=0
 const capture=()=>({done:new Promise(()=>{}),stop:async()=>file,cleanup:async()=>{}})
 const service=new PersonalAgentService({record:async()=>{localRecords++;return capture()},transcribe:async path=>{assert.deepEqual(await readFile(path),bytes);transcriptions++;return '中文语音指令'},prompt:async text=>{assert.equal(text,'中文语音指令');return '中央回复 '+(++prompts)}})
 const history=await createConversationProjection({file:join(directory,'public.json')})
 const unsubscribe=service.subscribe(status=>{if(!service.closed)history.observe(status)})
 const voice=createRemoteVoice({service,directory})
 const hub=await listen(endpoint(directory,'hub'),service,{remoteVoice:voice,conversation:history,token:fixtureToken})
 const relay=await createDisplayRelay({endpoint:endpoint(directory,'display'),stateDir:directory,alias:'cm5-agent',token:fixtureToken,connect:()=>net.connect(endpoint(directory,'hub')),
  createVoice:({send})=>createDisplayVoice({send,record:async()=>{displayRecords++;return capture()}})})
 const client=net.connect(endpoint(directory,'display')),frames=[]
 readFrames(client,frame=>{frames.push(frame)},{maxFrame:131072,maxBatch:524288})
 t.after(async()=>{client.destroy();await relay.close();await hub.close();unsubscribe();await history.close();await service.close();await rm(directory,{recursive:true,force:true})})
 await once(client,'connect');await writeFrame(client,{v:1,type:'status'})
 await until(()=>frames.some(f=>f.state==='idle'))
 await writeFrame(client,{v:1,type:'toggle'});await until(()=>displayRecords===1)
 assert.equal(service.sendText('不得并发'),false)
 assert.equal(localRecords,0);assert.equal(prompts,0)
 // CM5 MIC can stop the recording owned by the Windows source.
 await service.toggle();await until(()=>prompts===1&&service.status.state==='idle')
 await until(()=>frames.some(f=>f.type==='conversation'&&f.conversation.turns.at(-1)?.message==='中央回复 1'))
 assert.equal(transcriptions,1);assert.equal(displayRecords,1)
 const firstId=history.snapshot().conversation.turns[0].id
 // A Windows MIC control can stop the recording owned by CM5.
 const recordingFrames=frames.filter(f=>f.state==='recording').length
 await service.toggle();await until(()=>localRecords===1&&frames.filter(f=>f.state==='recording').length>recordingFrames)
 await writeFrame(client,{v:1,type:'toggle'});await until(()=>prompts===2&&service.status.state==='idle')
 await until(()=>frames.some(f=>f.type==='conversation'&&f.conversation.turns.at(-1)?.message==='中央回复 2'))
 assert.equal(localRecords,1);assert.equal(displayRecords,1);assert.equal(transcriptions,2)
 assert.equal(history.snapshot().conversation.turns.length,2)
 assert.notEqual(history.snapshot().conversation.turns[1].id,firstId)
 // Cancelling from either display discards audio instead of creating another turn.
 const beforeCancel=frames.filter(f=>f.state==='recording').length
 await writeFrame(client,{v:1,type:'toggle'});await until(()=>displayRecords===2)
 await writeFrame(client,{v:1,type:'cancel_recording'});await until(()=>service.status.state==='idle')
 assert.equal(transcriptions,2);assert.equal(history.snapshot().conversation.turns.length,2)
 await service.toggle();await until(()=>localRecords===2&&frames.filter(f=>f.state==='recording').length>beforeCancel)
 await writeFrame(client,{v:1,type:'cancel_recording'});await until(()=>service.status.state==='idle')
 assert.equal(transcriptions,2);assert.equal(history.snapshot().conversation.turns.length,2)

})

test('the Windows display relay forwards the ride button to a private CM5 owner turn', { timeout: 5000, skip: process.platform === 'win32' ? 'The central resident uses a private Unix socket' : false }, async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'odk-ride-relay-')))
  const id = '11111111-1111-4111-8111-111111111111', frames = [], requests = []
  const service = new PersonalAgentService({ record: async () => assert.fail('No audio'), transcribe: async () => '', prompt: async text => { requests.push(text); return '本次路线已查询，请选择车型。' },
    projectReply: async text => ({ text: '本次行程', ui: { type: 'Text', props: { value: text }, children: [] } }) })
  service.attachWatch({ startRide: async selected => { assert.equal(selected, id); return '我要按本次提醒的计划路线打车，先查询当前价格。' }, setBusy() {}, interact() {}, close: async () => {} })
  service.setState('idle', 'Ride relay ready')
  const hub = await listen(endpoint(directory, 'hub'), service, { token: fixtureToken })
  const relay = await createDisplayRelay({ endpoint: endpoint(directory, 'display'), stateDir: directory, alias: 'cm5-agent', token: fixtureToken, connect: () => net.connect(endpoint(directory, 'hub')) })
  const client = net.connect(endpoint(directory, 'display'))
  readFrames(client, frame => frames.push(frame), { maxFrame: 131072, maxBatch: 524288 })
  t.after(async () => { client.destroy(); await relay.close(); await hub.close(); await service.close(); await rm(directory, { recursive: true, force: true }) })
  await once(client, 'connect'); await writeFrame(client, { v: 1, type: 'status' })
  await until(() => frames.some(frame => frame.message === 'Ride relay ready'))
  await writeFrame(client, { v: 1, type: 'proposal_respond', id, decision: 'ride_start' })
  await until(() => frames.some(frame => frame.ownerOnly && frame.state === 'idle' && frame.proposalReply?.id === id))
  const result = frames.findLast(frame => frame.ownerOnly && frame.state === 'idle')
  assert.equal(requests.length, 1)
  assert.match(result.message, /选择车型/)
  assert.ok(result.replyPresentation.ui)
})

test('the owner channel and relay send bot history only to the requesting display', { timeout: 8000 }, async t => {
  const { openAgentTasks } = await import('../src/agent-tasks/runtime.mjs')
  const { createPersonalAgentClient } = await import('../../../runtime/shell/src/personal-agent-client.js')
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'odk-bot-link-')))
  const hubPath = endpoint(directory, 'hub'), displayPath = endpoint(directory, 'display')
  let starts = 0
  const tasks = await openAgentTasks({ directory: join(directory, 'tasks'), onUpdate: value => service.publishAgents(value),
    createWorker: async () => ({ prompt: async text => { starts++; return 'Answer to ' + text }, close: async () => {} }) })
  const service = new PersonalAgentService({ getAgentTasks: () => tasks, prompt: () => assert.fail('Unexpected owner prompt') })
  service.publishAgents(tasks.activity())
  const history = await createConversationProjection({ file: join(directory, 'public.json') })
  service.subscribe(status => history.observe(status))
  const piConfig = { busy: false, disconnect() {} }
  const hub = await listen(hubPath, service, { conversation: history, piConfig, token: fixtureToken })
  const relay = await createDisplayRelay({ endpoint: displayPath, stateDir: directory, alias: 'cm5-agent', token: fixtureToken,
    connect: () => {
      const connection = net.connect(hubPath)
      if (process.platform === 'win32') connection.write(JSON.stringify({ v: 1, token: fixtureToken }) + '\n')
      return connection
    } })
  const client = createPersonalAgentClient({ socketPath: displayPath, token: fixtureToken, reconnectDelayMs: 20 })
  const observer = net.connect(displayPath), frames = []
  readFrames(observer, frame => { frames.push(frame) }, { maxFrame: 131072, maxBatch: 524288 })
  t.after(async () => {
    client.stop(); observer.destroy(); await relay.close(); await hub.close(); await tasks.close()
    await history.close(); await service.close(); await rm(directory, { recursive: true, force: true })
  })
  if (process.platform === 'win32') observer.write(JSON.stringify({ v: 1, token: fixtureToken }) + '\n')
  await writeFrame(observer, { v: 1, type: 'status' })
  client.start()
  await until(() => client.snapshot().state === 'idle')
  const initial = client.snapshot().agents.botRevision
  assert.ok(initial)
  const command = { action: 'save', id: 'reader', name: 'Reader', role: 'PRIVATE_ROLE', avatar: 'book' }
  piConfig.busy = true
  assert.equal((await client.botCommand(command)).reason, 'busy')
  piConfig.busy = false
  assert.equal((await client.botCommand(command)).ok, true)
  assert.notEqual(client.snapshot().agents.botRevision, initial)
  const { bot } = await client.botCommand({ action: 'read', id: 'reader' })
  assert.equal(bot.role, command.role)
  const send = { action: 'send', id: bot.id, revision: bot.revision, cursor: bot.cursor, text: 'PRIVATE_TEXT' }
  assert.equal((await client.botCommand({ ...send, text: '界'.repeat(2000) })).reason, 'invalid')
  assert.equal((await client.botCommand(send)).ok, true)
  await until(() => !tasks.busy)
  const reply = await client.botCommand({ action: 'read', id: 'reader' })
  assert.equal(reply.turns[0].response, 'Answer to PRIVATE_TEXT')
  assert.equal((await client.botCommand(send)).reason, 'stale')
  assert.equal(starts, 1)
  await until(() => frames.some(frame => frame.agents?.botRevision === client.snapshot().agents.botRevision))
  assert.doesNotMatch(JSON.stringify([client.snapshot(), frames, history.snapshot()]), /PRIVATE_|bot_result/)
  assert.deepEqual(history.snapshot().conversation.turns, [])
  await service.suspend()
  await until(() => !client.snapshot().agents?.botRevision)
  assert.equal((await client.botCommand(command)).reason, 'unavailable')
})
