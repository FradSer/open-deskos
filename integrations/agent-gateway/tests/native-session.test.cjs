'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { openNativeSession } = require('../src/native-session.cjs')

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check) { const end = Date.now() + 5000; while (!check()) { if (Date.now() > end) throw Error('Native event timeout'); await delay(10) } }

for (const agent of ['pi', 'codex']) test(agent + ' keeps one native session across replies and cancels only its current turn', async t => {
  const events = []
  const runtime = await openNativeSession(agent, { cwd: process.cwd(), command: process.execPath,
    args: [path.join(__dirname, 'fixtures/native-cli.cjs'), agent],
    protectCommand: (command, args) => ({ command, args }), spawnProcess: spawn,
    onEvent: event => events.push(event) })
  t.after(() => runtime.close())
  const initial = runtime.snapshot()
  assert.equal(initial.state, 'idle')
  assert.equal(initial.nativeSessionId, '12345678-1234-4123-8123-123456789abc')
  const receipt = await runtime.prompt('first')
  assert.equal(receipt.accepted, true)
  assert.equal(events.some(event => event.type === 'turn-ended'), false, 'an admission receipt is not completion')
  await until(() => runtime.snapshot().state === 'idle')
  assert.ok(events.some(event => event.type === 'message' && event.event.text === 'Native answer: first'))
  assert.equal(new Set(events.filter(event => event.type === 'message' && event.event.kind === 'assistant').map(event => event.event.eventId)).size, 1, 'streaming and final output update the same message')
  await runtime.prompt('hold')
  const active = runtime.snapshot().nativeTurnId
  await assert.rejects(runtime.cancel('different-turn'), /turn/i)
  assert.equal(runtime.snapshot().state, 'running')
  await runtime.cancel(active)
  await until(() => runtime.snapshot().state === 'idle')
  assert.ok(events.some(event => event.type === 'turn-ended' && event.outcome === 'cancelled'))
  assert.equal(runtime.snapshot().nativeSessionId, initial.nativeSessionId)
})

test('Codex live updates omit hidden text and cannot cross a turn boundary', async t => {
  const events = []
  const runtime = await openNativeSession('codex', { cwd: process.cwd(), command: process.execPath,
    args: [path.join(__dirname, 'fixtures/native-cli.cjs'), 'codex'],
    protectCommand: (command, args) => ({ command, args }), spawnProcess: spawn,
    onEvent: event => events.push(event) })
  t.after(() => runtime.close())
  await runtime.prompt('projection')
  await until(() => events.some(event => event.type === 'turn-ended'))
  const messages = events.filter(event => event.type === 'message').map(event => event.event)
  assert.ok(messages.some(m => m.partial), 'public text still streams')
  assert.deepEqual([...new Set(messages.map(m => m.text.trim()))], ['Visible'])
  assert.deepEqual(messages.filter(m => m.stopReason === 'stop').map(m => m.text), ['Visible'])
  assert.equal(events.some(event => event.type === 'request'), false)
})

for(const api of [undefined,{baseUrl:'https://api.example.test',model:'chosen-model',credential:{service:'odk-test',account:'claude'}}])test('Claude uses one SDK input stream and preserves native identity for the next reply'+(api?' with API authentication':''), async t => {
  const events = [], input = [], nativeSessionId = '12345678-1234-4123-8123-123456789abc'
  let release, sdkOptions
  const claudeSdk = { query({ prompt, options }) {
    sdkOptions = options
    return {
      initializationResult: async () => ({}),
      interrupt: async () => release?.(),
      close() { release?.() },
      async *[Symbol.asyncIterator]() {
        for await (const value of prompt) {
          input.push(value)
          const held = value.message.content === 'hold'
          if (held) await new Promise(resolve => { release = resolve })
          else await delay(20)
          yield { type: 'assistant', session_id: nativeSessionId, message: { role: 'assistant', content: [{ type: 'text', text: 'Native answer: ' + value.message.content }], stop_reason: 'end_turn' } }
          yield { type: 'result', session_id: nativeSessionId, subtype: 'success', is_error: false }
        }
      },
    }
  } }
  const runtime = await openNativeSession('claude', { cwd: process.cwd(), command: process.execPath, nativeSessionId, claudeSdk,
    env:{PATH:process.env.PATH,CLAUDE_CODE_OAUTH_TOKEN:'old-test-login'},api,readApiCredential:async()=> 'native-test-secret',onEvent: event => events.push(event) })
  t.after(() => runtime.close())
  assert.deepEqual(sdkOptions.settingSources, ['user', 'project', 'local'])
  assert.equal(sdkOptions.resume, nativeSessionId)
  assert.equal(Object.hasOwn(sdkOptions, 'model'), Boolean(api))
  if(api){assert.equal(sdkOptions.model,api.model);assert.equal(sdkOptions.env.ANTHROPIC_BASE_URL,api.baseUrl);assert.equal(sdkOptions.env.ANTHROPIC_API_KEY,'native-test-secret');assert.equal(sdkOptions.env.CLAUDE_CODE_OAUTH_TOKEN,undefined)}
  assert.equal(Object.hasOwn(sdkOptions, 'permissionMode'), false)
  const accepted = await runtime.prompt('first')
  assert.equal(accepted.delivery, 'queued')
  await until(() => runtime.snapshot().state === 'idle')
  assert.equal(input[0].session_id, nativeSessionId)
  await runtime.prompt('hold')
  await until(() => Boolean(release))
  await runtime.cancel(runtime.snapshot().nativeTurnId)
  await until(() => runtime.snapshot().state === 'idle')
  assert.ok(events.some(event => event.type === 'turn-ended' && event.outcome === 'cancelled'))
  assert.equal(input.length, 2)
})

test('a native approval withdrawn during a live turn is no longer in the snapshot', async t => {
  const nativeSessionId = '12345678-1234-4123-8123-123456789abc'
  let canUseTool
  const claudeSdk = { query({ prompt, options }) {
    canUseTool = options.canUseTool
    return { initializationResult: async () => ({}), close() {}, async *[Symbol.asyncIterator]() {
      for await (const _value of prompt) { /* Keep the native turn open. */ }
    } }
  } }
  const runtime = await openNativeSession('claude', { cwd: process.cwd(), command: process.execPath, nativeSessionId, claudeSdk })
  t.after(() => runtime.close())
  const { nativeTurnId } = await runtime.prompt('Wait for approval')
  const controller = new AbortController()
  const decision = canUseTool('AskUserQuestion', {}, { toolUseID: 'test-approval', signal: controller.signal })
  assert.equal(runtime.snapshot().requests[0].requestId, 'test-approval')
  controller.abort()
  assert.equal((await decision).behavior, 'deny')
  assert.deepEqual(runtime.snapshot().requests, [])
  assert.equal(runtime.snapshot().nativeTurnId, nativeTurnId)
})

test('Claude resumed SDK answers never reuse an earlier journal message identity',async()=>{
 const events=[],nativeSessionId='12345678-1234-4123-8123-123456789abc'
 const claudeSdk={query({prompt}){return{
  initializationResult:async()=>({}),close(){},
  async *[Symbol.asyncIterator](){for await(const value of prompt){
   yield {type:'assistant',session_id:nativeSessionId,uuid:'provider-message',message:{role:'assistant',content:[{type:'text',text:value.message.content}],stop_reason:'end_turn'}}
   yield {type:'result',session_id:nativeSessionId,subtype:'success',is_error:false}
  }}
 }}}
 for(const text of ['Before resident restart','After resident restart']){
  const runtime=await openNativeSession('claude',{cwd:process.cwd(),command:process.execPath,nativeSessionId,claudeSdk,onEvent:event=>events.push(event)})
  try{await runtime.prompt(text);await until(()=>runtime.snapshot().state==='idle')}
  finally{await runtime.close()}
 }
 const journal=new Map(events.filter(event=>event.type==='message'&&event.event.kind==='assistant').map(event=>[event.event.eventId,event.event.text]))
 assert.deepEqual([...journal.values()],['Before resident restart','After resident restart'])
})

test('Claude API options use a Keychain reference without inheriting another login or changing permissions',async()=>{
  const {claudeApiOptions,validateClaudeApi}=require('../src/claude-api.cjs')
  const api={baseUrl:'https://api.example.test',model:'chosen-model',credential:{service:'odk-test',account:'claude'}}
  const inherited={PATH:'/usr/bin',ANTHROPIC_AUTH_TOKEN:'old-api-token',CLAUDE_CODE_OAUTH_TOKEN:'old-login',CLAUDE_CODE_USE_BEDROCK:'1',CLAUDE_CODE_USE_VERTEX:'1',CLAUDE_CODE_USE_FOUNDRY:'1',CLAUDE_CODE_USE_ANTHROPIC_AWS:'1'}
  let references=[]
  const result=await claudeApiOptions(api,{env:inherited,readCredential:async reference=>{references.push(reference);return 'native-test-secret'}})
  assert.deepEqual(references,[api.credential]);assert.equal(result.model,api.model)
  assert.equal(result.env.PATH,inherited.PATH);assert.equal(result.env.ANTHROPIC_API_KEY,'native-test-secret');assert.equal(result.env.ANTHROPIC_BASE_URL,api.baseUrl)
  for(const key of ['ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN','CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_USE_FOUNDRY','CLAUDE_CODE_USE_ANTHROPIC_AWS'])assert.equal(result.env[key],undefined)
  assert.equal(inherited.CLAUDE_CODE_OAUTH_TOKEN,'old-login','caller environment is unchanged')
  assert.equal(Object.hasOwn(result,'permissionMode'),false)
  assert.equal(JSON.stringify(api).includes('native-test-secret'),false)
  const bearer=await claudeApiOptions({...api,authMode:'bearer'},{env:{ANTHROPIC_API_KEY:'old-key'},readCredential:async()=> 'native-test-secret'})
  assert.equal(bearer.env.ANTHROPIC_AUTH_TOKEN,'native-test-secret');assert.equal(bearer.env.ANTHROPIC_API_KEY,undefined)
  for(const change of [{baseUrl:'https://user:secret@api.example.test'},{baseUrl:'file:///tmp/key'},{baseUrl:'https://api.example.test?key=secret'},{apiKey:'plaintext'},{credential:{service:'',account:'claude'}},{credential:{service:'odk-test',account:'claude',value:'secret'}},{model:'bad\nmodel'}])assert.throws(()=>validateClaudeApi({...api,...change}),/API settings/)
  for(const readCredential of [async()=>{throw Error('provider-secret-must-not-escape')},async()=>'',async()=> 'secret\nmore'])await assert.rejects(claudeApiOptions(api,{env:{},readCredential}),error=>error.code==='native_api_credential_unavailable'&&!error.message.includes('provider-secret'))
  let spawned=false
  await assert.rejects(openNativeSession('claude',{cwd:process.cwd(),command:process.execPath,api,readApiCredential:async()=>{throw Error('private-secret')},claudeSdk:{query(){spawned=true}}}),error=>error.code==='native_api_credential_unavailable')
  assert.equal(spawned,false,'missing credentials cannot start a native session')
  const controller=new AbortController();controller.abort()
  await assert.rejects(claudeApiOptions(api,{signal:controller.signal,readCredential:async()=>{throw Error('An aborted request must not read credentials')}}),error=>error.name==='AbortError')
})
test('Claude reads the existing provider environment without copying configuration or accepting unrelated overrides',async()=>{
  const {claudeApiOptions,validateClaudeApi}=require('../src/claude-api.cjs')
  const api={credential:{service:'odk-test',account:'magpie'},environment:{interpreter:'/usr/bin/python3',module:'/synthetic/provider.py',file:'/synthetic/providers.toml',provider:'magpie'}}
  const mapped={ANTHROPIC_BASE_URL:'https://api.example.test',ANTHROPIC_AUTH_TOKEN:'test-only-key',ANTHROPIC_DEFAULT_SONNET_MODEL:'group/flash',CLAUDE_CODE_MAX_CONTEXT_TOKENS:'200000',CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT:'1'}
  let called=0
  const result=await claudeApiOptions(api,{env:{PATH:'/usr/bin',ANTHROPIC_DEFAULT_OPUS_MODEL:'old-model',CLAUDE_CODE_OAUTH_TOKEN:'old-login'},readCredential:async()=> 'test-only-key',readEnvironment:async(source,key)=>{called++;assert.deepEqual(source,api.environment);assert.equal(key,'test-only-key');return mapped}})
  assert.equal(called,1);assert.equal(result.model,undefined);assert.equal(result.env.PATH,'/usr/bin')
  for(const [key,value]of Object.entries(mapped))assert.equal(result.env[key],value)
  assert.equal(result.env.ANTHROPIC_DEFAULT_OPUS_MODEL,undefined);assert.equal(result.env.CLAUDE_CODE_OAUTH_TOKEN,undefined)
  for(const patch of [{baseUrl:'https://another.example.test'},{model:'other-model'},{environment:{...api.environment,module:'relative.py'}},{environment:{...api.environment,provider:'bad\nname'}}])assert.throws(()=>validateClaudeApi({...api,...patch}),/API settings/)
  for(const patch of [{HOME:'/tmp/other'},{CLAUDE_CONFIG_DIR:'/tmp/other'},{ANTHROPIC_AUTH_TOKEN:'wrong-credential'},{ANTHROPIC_BASE_URL:'file:///tmp/other'}])await assert.rejects(claudeApiOptions(api,{readCredential:async()=> 'test-only-key',readEnvironment:async()=>({...mapped,...patch})}),error=>error.code==='native_api_environment_unavailable')
})
test('Claude reads only the named variable from a private environment file without changing the caller or source',{skip:process.platform==='win32'?'Unix file privacy applies on the resident Mac':false},async t=>{
  const {claudeApiOptions}=require('../src/claude-api.cjs')
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'odk-api-secret-')),file=path.join(root,'secrets')
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const body='export MAGPIE_API_KEY="TEST_FILE_KEY"\nOTHER_PRIVATE_VALUE="do-not-forward"\n'
  fs.writeFileSync(file,body,{mode:0o600})
  const api={baseUrl:'https://api.example.test',credential:{file,variable:'MAGPIE_API_KEY'}}
  const result=await claudeApiOptions(api,{env:{PATH:'/usr/bin'}})
  assert.equal(result.env.ANTHROPIC_API_KEY,'TEST_FILE_KEY');assert.equal(result.env.OTHER_PRIVATE_VALUE,undefined)
  assert.equal(fs.readFileSync(file,'utf8'),body)
  assert.equal(process.env.ANTHROPIC_API_KEY===result.env.ANTHROPIC_API_KEY,false)
  for(const patch of [{file:path.join(root,'missing')},{variable:'MISSING_KEY'}])await assert.rejects(claudeApiOptions({...api,credential:{...api.credential,...patch}}),error=>error.code==='native_api_credential_unavailable')
  fs.chmodSync(file,0o644)
  await assert.rejects(claudeApiOptions(api),error=>error.code==='native_api_credential_unavailable')
})
test('the native provider environment reader cannot write its source or bytecode',{skip:process.platform!=='darwin'},async t=>{
  const {claudeApiOptions}=require('../src/claude-api.cjs')
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'odk-provider-readonly-'))),file=path.join(root,'providers.toml'),module=path.join(root,'provider.py')
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  fs.writeFileSync(file,'original source',{mode:0o600})
  fs.writeFileSync(module,`import os\ndef load(path):\n try:\n  path.write_text('changed')\n except PermissionError:\n  pass\n else:\n  raise RuntimeError('source write was allowed')\n return {'test':{'token_var':'SELECTED_KEY'}}\ndef environment(fields):\n return {'ANTHROPIC_BASE_URL':'https://api.example.test','ANTHROPIC_AUTH_TOKEN':os.environ[fields['token_var']]}\n`,{mode:0o600})
  const api={credential:{service:'test',account:'test'},environment:{interpreter:'/usr/bin/python3',module,file,provider:'test'}}
  const result=await claudeApiOptions(api,{env:{HOME:root,PATH:'/usr/bin:/bin'},readCredential:async()=> 'test-only-key'})
  assert.equal(result.env.ANTHROPIC_AUTH_TOKEN,'test-only-key');assert.equal(fs.readFileSync(file,'utf8'),'original source');assert.equal(fs.existsSync(path.join(root,'__pycache__')),false)
})
test('native Claude also protects the referenced provider and credential files',{skip:process.platform!=='darwin'},async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'odk-native-api-readonly-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const files=['secret','provider.py','providers.toml'].map(name=>path.join(root,name))
  for(const file of files)fs.writeFileSync(file,'original',{mode:0o600})
  let sdkOptions
  const claudeSdk={query({prompt,options}){sdkOptions=options;return {initializationResult:async()=>({}),close(){},async *[Symbol.asyncIterator](){for await(const _value of prompt){}}}}}
  const runtime=await openNativeSession('claude',{cwd:root,command:process.execPath,claudeSdk,
    api:{credential:{file:files[0],variable:'KEY'},environment:{interpreter:'/usr/bin/python3',module:files[1],file:files[2],provider:'test'}},
    readApiCredential:async()=> 'test-only-key',readApiEnvironment:async()=>({ANTHROPIC_BASE_URL:'https://api.example.test',ANTHROPIC_AUTH_TOKEN:'test-only-key'})})
  t.after(()=>runtime.close())
  const program=`const fs=require('node:fs');let denied=0;for(const file of ${JSON.stringify(files)})try{fs.writeFileSync(file,'changed')}catch(e){if(['EPERM','EACCES'].includes(e.code))denied++;else throw e}if(denied!==3)process.exit(8)`
  const child=sdkOptions.spawnClaudeCodeProcess({command:process.execPath,args:['-e',program],cwd:root,env:{PATH:process.env.PATH},signal:new AbortController().signal})
  const status=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)})
  assert.equal(status,0)
  for(const file of files)assert.equal(fs.readFileSync(file,'utf8'),'original')
})
test('an additional ACP provider uses the same reply and cancellation contract', async t => {
  const events = []
  const runtime = await openNativeSession('additional-agent', { protocol: 'acp', cwd: process.cwd(), command: process.execPath,
    args: [path.join(__dirname, 'fixtures/native-cli.cjs'), 'acp'],
    protectCommand: (command, args) => ({ command, args }), onEvent: event => events.push(event) })
  t.after(() => runtime.close())
  const id = runtime.snapshot().nativeSessionId
  assert.equal((await runtime.prompt('first')).delivery, 'queued')
  await until(() => runtime.snapshot().state === 'idle')
  const output = events.filter(event => event.type === 'message' && event.event.kind === 'assistant')
  assert.equal(output.at(-1).event.text, 'Native answer: first')
  assert.equal(new Set(output.map(event => event.event.eventId)).size, 1)
  await runtime.prompt('hold')
  await assert.rejects(runtime.cancel('another-turn'), /turn/i)
  await runtime.cancel(runtime.snapshot().nativeTurnId)
  await until(() => runtime.snapshot().state === 'idle')
  assert.equal(runtime.snapshot().nativeSessionId, id)
  assert.equal(events.at(-1).outcome, 'cancelled')
})

for (const rejected of [false, true]) test('ACP settles before reading later records in the same frame' + (rejected ? ' after rejection' : ''), async t => {
  const events = []
  const runtime = await openNativeSession('additional-agent', { protocol: 'acp', cwd: process.cwd(), command: process.execPath,
    args: [path.join(__dirname, 'fixtures/native-cli.cjs'), 'acp'],
    protectCommand: (command, args) => ({ command, args }), onEvent: event => events.push(event) })
  t.after(() => runtime.close())
  await runtime.prompt(rejected ? 'same frame rejection' : 'same frame')
  await until(() => events.some(event => event.type === 'turn-ended'))
  assert.equal(events.some(event => event.type === 'request' || event.event?.text === 'late'), false)
  assert.deepEqual(events.filter(event => event.event?.stopReason === 'stop').map(event => event.event.text), rejected ? [] : ['answer'])
  assert.equal(runtime.snapshot().state, rejected ? 'error' : 'idle')
})

test('ACP prompt timeout cannot make an uncertain worker reusable', async t => {
  const events = []
  const runtime = await openNativeSession('additional-agent', { protocol: 'acp', cwd: process.cwd(), command: process.execPath,
    args: [path.join(__dirname, 'fixtures/native-cli.cjs'), 'acp'], turnTimeoutMs: 80,
    protectCommand: (command, args) => ({ command, args }), onEvent: event => events.push(event) })
  t.after(() => runtime.close())
  await runtime.prompt('hold')
  await until(() => events.some(event => event.type === 'turn-ended'))
  assert.equal(runtime.snapshot().state, 'ended')
  assert.equal(events.some(event => event.event?.stopReason === 'stop'), false)
  await assert.rejects(runtime.prompt('again'))
})

test('ACP cancellation grace closes only the unsettled prompt', async t => {
  const events = []
  const runtime = await openNativeSession('additional-agent', { protocol: 'acp', cwd: process.cwd(), command: process.execPath,
    args: [path.join(__dirname, 'fixtures/native-cli.cjs'), 'acp'], cancelGraceMs: 70,
    protectCommand: (command, args) => ({ command, args }), onEvent: event => events.push(event) })
  t.after(() => runtime.close())
  const first = await runtime.prompt('hold')
  await runtime.cancel(first.nativeTurnId)
  await until(() => runtime.snapshot().state === 'idle')
  const second = await runtime.prompt('hold-ignore')
  await delay(150)
  assert.equal(runtime.snapshot().nativeTurnId, second.nativeTurnId, 'settled timer cannot close the next prompt')
  await runtime.cancel(second.nativeTurnId)
  await until(() => events.some(event => event.type === 'closed'))
  assert.deepEqual(events.filter(event => event.type === 'turn-ended').map(event => [event.nativeTurnId, event.outcome]), [
    [first.nativeTurnId, 'cancelled'], [second.nativeTurnId, 'cancelled'],
  ])
})

test('ACP limit and refusal responses cannot certify a completed answer', async t => {
  const events=[]
  const runtime=await openNativeSession('additional-agent',{protocol:'acp',cwd:process.cwd(),command:process.execPath,
    args:[path.join(__dirname,'fixtures/native-cli.cjs'),'acp'],protectCommand:(command,args)=>({command,args}),onEvent:event=>events.push(event)})
  t.after(()=>runtime.close())
  for(const reason of ['max_tokens','max_turn_requests','refusal','unrecognized']) {
    const start=events.length
    await runtime.prompt('stop:'+reason)
    await until(()=>['idle','error'].includes(runtime.snapshot().state))
    const turn=events.slice(start)
    assert.equal(turn.findLast(event=>event.type==='turn-ended')?.outcome,'failed',reason)
    assert.equal(turn.some(event=>event.type==='message'&&event.event.stopReason==='stop'),false,reason)
    assert(turn.some(event=>event.type==='message'&&event.event.partial===false),'retain the native response without a false success marker')
  }
  const completed = await runtime.prompt('first')
  await until(() => runtime.snapshot().state === 'idle')
  await assert.rejects(runtime.cancel(completed.nativeTurnId), /turn/i)
  assert.equal(events.findLast(event=>event.type==='turn-ended').outcome,'finished')
  await runtime.prompt('hold-complete');await runtime.cancel(runtime.snapshot().nativeTurnId)
  await until(()=>runtime.snapshot().state==='idle')
  assert.equal(events.findLast(event=>event.type==='turn-ended').outcome,'finished','the native end_turn takes precedence over a requested cancellation')
})

test('ACP Stop preserves a native end_turn receipt and cannot overwrite synchronous settlement', async t => {
  const { EventEmitter } = require('node:events')
  const spawnProcess = () => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.stdin = Object.assign(new EventEmitter(), { writable: true, end() {}, write(line) {
      const { id, method } = JSON.parse(line)
      if (method === 'session/prompt') { child.prompt = id; return }
      const result = method === 'initialize' ? { protocolVersion: 1 }
        : method === 'session/new' ? { sessionId: 'native' } : { stopReason: 'end_turn' }
      child.stdout.emit('data', Buffer.from(JSON.stringify({ id: id ?? child.prompt, result }) + '\n'))
    } })
    child.kill = () => child.emit('close', 0)
    return child
  }
  const events = []
  const runtime = await openNativeSession('additional-agent', { protocol: 'acp', cwd: process.cwd(), command: process.execPath,
    args: [], spawnProcess, protectCommand: (command, args) => ({ command, args }), onEvent: event => events.push(event) })
  t.after(() => runtime.close())
  const turn = await runtime.prompt('pending')
  await runtime.cancel(turn.nativeTurnId)
  assert.equal(runtime.snapshot().state, 'idle')
  assert.equal(runtime.snapshot().nativeTurnId, null)
  assert.equal(events.at(-1).outcome, 'finished')
})

for (const status of ['failed', 'completed']) test('ACP records one initial terminal tool call and splits text blocks for ' + status, async t => {
  const events = []
  const runtime = await openNativeSession('additional-agent', { protocol: 'acp', cwd: process.cwd(), command: process.execPath,
    args: [path.join(__dirname, 'fixtures/native-cli.cjs'), 'acp'],
    protectCommand: (command, args) => ({ command, args }), onEvent: event => events.push(event) })
  t.after(() => runtime.close())
  await runtime.prompt('terminal-tool:' + status)
  await until(() => runtime.snapshot().state === 'idle')
  const committed = events.filter(event => event.type === 'message' && !event.event.partial).map(event => event.event)
  assert.deepEqual(committed.map(event => [event.kind, event.text]), [
    ['assistant', 'checking'], ['tool', 'read'], ['result', 'read ' + status], ['assistant', 'answer'],
  ])
  assert.notEqual(committed[0].eventId, committed[3].eventId)
  assert.equal(committed[1].toolCallId, 'r1')
  assert.equal(committed[2].toolCallId, 'r1')
  assert.equal(Boolean(committed[2].isError), status === 'failed')
  assert.equal(committed[0].stopReason, undefined)
  assert.equal(committed[3].stopReason, 'stop')
})

test('an ACP provider maps only declared storage into its private native directory', async t=>{
  const state=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'odk-acp-storage-')))
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}))
  let environment
  const env={...process.env,XDG_CONFIG_HOME:path.join(state,'original-config')}
  const runtime=await openNativeSession('additional-agent',{protocol:'acp',cwd:state,stateDirectory:state,command:process.execPath,
    args:[path.join(__dirname,'fixtures/native-cli.cjs'),'acp'],env,stateEnvironment:{OPENCODE_DB:'agent.db',XDG_DATA_HOME:'data',XDG_CACHE_HOME:'cache'},
    protectCommand:(command,args)=>({command,args}),spawnProcess:(command,args,options)=>{environment=options.env;return spawn(command,args,options)}})
  t.after(()=>runtime.close())
  assert.equal(environment.OPENCODE_DB,path.join(state,'native','additional-agent','agent.db'))
  assert.equal(environment.XDG_DATA_HOME,path.join(state,'native','additional-agent','data'))
  assert.equal(environment.XDG_CACHE_HOME,path.join(state,'native','additional-agent','cache'))
  assert.equal(environment.XDG_CONFIG_HOME,env.XDG_CONFIG_HOME)
  assert.equal(environment.HOME,env.HOME)
  assert.equal(fs.existsSync(path.join(state,'native','additional-agent')),true)
})

test('ACP load replay cannot replace retained completed answers with partial drafts', async t=>{
  const events=[]
  const runtime=await openNativeSession('additional-agent',{protocol:'acp',cwd:process.cwd(),command:process.execPath,nativeSessionId:'12345678-1234-4123-8123-123456789abc',
    args:[path.join(__dirname,'fixtures/native-cli.cjs'),'acp'],protectCommand:(command,args)=>({command,args}),onEvent:event=>events.push(event)})
  t.after(()=>runtime.close())
  assert.equal(events.some(event=>event.type==='message'),false,'the gateway already owns its retained history; replay cannot downgrade it')
  await runtime.prompt('first');await until(()=>runtime.snapshot().state==='idle')
  const output=events.filter(event=>event.type==='message'&&event.event.kind==='assistant')
  assert.equal(output.at(-1).event.text,'Native answer: first')
  assert.equal(output.at(-1).event.stopReason,'stop')
  assert.equal(new Set(output.map(event=>event.event.eventId)).size,1)
})

const piAssistant = (stopReason, text = '', extra = []) => ({
  role: 'assistant', stopReason, content: [...(text ? [{ type: 'text', text }] : []), ...extra],
})
const piRun = (messages, willRetry = false) => [
  { type: 'agent_start' },
  ...messages.map(message => ({ type: 'message_end', message })),
  { type: 'agent_end', messages, willRetry },
]
const piSettled = { type: 'agent_settled', aborted: false }
const piDraft = { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Draft' } }

async function piPeer(t) {
  const records = []
  const runtime = await openNativeSession('pi', { cwd: process.cwd(), command: process.execPath,
    args: [path.join(__dirname, 'fixtures/native-cli.cjs'), 'pi'],
    protectCommand: (command, args) => ({ command, args }), onEvent: event => records.push(event) })
  t.after(() => runtime.close())
  return async (events, disposition = 'started') => {
    records.length = 0
    const receipt = await runtime.prompt('rpc:' + JSON.stringify({ events, disposition }))
    assert.equal(receipt.accepted, true)
    if (disposition !== 'handled') await until(() => records.some(record => record.type === 'turn-ended'))
    assert.equal(runtime.snapshot().nativeTurnId, null)
    return {
      outcomes: records.filter(record => record.type === 'turn-ended').map(record => record.outcome),
      messages: records.filter(record => record.type === 'message').map(record => record.event),
    }
  }
}

test('Pi keeps native nonterminal reasons and never promotes a draft or prior answer', async t => {
  const prompt = await piPeer(t)
  const cases = [
    ...['length', 'toolUse', 'error', 'aborted', 'pending', 'deferred', undefined].map(reason => [
      String(reason), piRun([piAssistant(reason, 'Visible')]), reason === 'aborted' ? 'cancelled' : 'failed', reason,
    ]),
    ['draft only', [piDraft, { type: 'agent_end', messages: [], willRetry: false }], 'failed'],
    ['no response', piRun([]), 'failed'],
    ['silent error', piRun([piAssistant('stop', 'Earlier'), { ...piAssistant('error'), errorMessage: 'private-failure' }]), 'failed'],
    ['silent abort', piRun([piAssistant('aborted')]), 'cancelled'],
    ['empty stop', piRun([piAssistant('stop', '  ')]), 'failed'],
    ['summary missing tool result', [{ type: 'message_end', message: piAssistant('stop', 'Earlier') },
      { type: 'agent_end', messages: [piAssistant('toolUse', '', [{ type: 'toolCall', id: 'missing' }]), piAssistant('stop', 'Earlier')], willRetry: false }], 'failed'],
    ['summary error', [{ type: 'message_end', message: piAssistant('stop', 'Earlier') },
      { type: 'agent_end', messages: [piAssistant('error')], willRetry: false }], 'failed'],
  ]
  for (const [name, events, outcome, reason] of cases) {
    await t.test(name, async () => {
      const result = await prompt([...events, piSettled])
      assert.deepEqual(result.outcomes, [outcome])
      assert.ok(result.messages.every(message => message.stopReason !== 'stop'))
      if (reason) assert.deepEqual(result.messages.map(message => message.stopReason), [reason])
      if (name === 'draft only') assert.equal(result.messages[0].partial, true)
      assert.ok(!JSON.stringify(result).includes('private-failure'))
    })
  }
  const next = await prompt([...piRun([piAssistant('stop', 'New answer')]), piSettled])
  assert.deepEqual(next.outcomes, ['finished'])
  assert.deepEqual(next.messages.map(message => message.stopReason), ['stop'])
})

test('Pi waits for settlement across retries and continuations and honors the final abort', async t => {
  const prompt = await piPeer(t)
  const retry = await prompt([...piRun([piAssistant('error', 'Retrying')], true),
    ...piRun([piAssistant('stop', 'Recovered')]), piSettled])
  assert.deepEqual(retry.outcomes, ['finished'])
  assert.deepEqual(retry.messages.map(message => message.stopReason), ['error', 'stop'])
  const failed = await prompt([...piRun([piAssistant('stop', 'First step')]), ...piRun([piAssistant('error')]), piSettled])
  assert.deepEqual(failed.outcomes, ['failed'])
  assert.ok(!failed.messages.some(message => message.stopReason === 'stop'))
  const aborted = await prompt([...piRun([piAssistant('stop', 'Interrupted')]), { ...piSettled, aborted: true }])
  assert.deepEqual(aborted.outcomes, ['cancelled'])
  assert.ok(!aborted.messages.some(message => message.stopReason === 'stop'))
})

test('Pi requires all native tool results before a terminal assistant stop', async t => {
  const prompt = await piPeer(t)
  const tool = piAssistant('stop', 'Calling', [{ type: 'toolCall', id: 'one', name: 'read' }, { type: 'toolCall', id: 'two', name: 'read' }])
  const answer = piAssistant('stop', 'Finished')
  const result = toolCallId => ({ role: 'toolResult', toolCallId, content: [] })
  for (const [messages, expected] of [[[tool], 'failed'], [[tool, result('one'), answer], 'failed'],
    [[tool, result('one'), result('two')], 'failed'], [[tool, result('one'), result('two'), answer], 'finished']]) {
    const turn = await prompt([...piRun(messages), piSettled])
    assert.deepEqual(turn.outcomes, [expected])
    assert.deepEqual(turn.messages.filter(message => message.stopReason === 'stop').map(message => message.text),
      expected === 'finished' ? ['Finished'] : [])
  }
})

test('a Pi input handled without a run releases admission and claims no answer', async t => {
  const prompt = await piPeer(t)
  const handled = await prompt([], 'handled')
  assert.equal(handled.outcomes.length, 1)
  assert.notEqual(handled.outcomes[0], 'finished')
  assert.deepEqual(handled.messages, [])
  assert.deepEqual((await prompt([...piRun([piAssistant('stop', 'Next')]), piSettled])).outcomes, ['finished'])
})
