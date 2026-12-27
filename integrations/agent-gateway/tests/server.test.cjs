'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { startGatewayServer } = require('../src/server.cjs')
const { gatewayRequest } = require('../src/client.cjs')
const { createDeskReporter } = require('../src/reporter.cjs')
const { startDaemon, configuredProviders } = require('../src/daemon.cjs')

test('Claude API configuration accepts credential references and refuses embedded secrets or another provider',()=>{
  const api={baseUrl:'https://api.example.test',credential:{service:'odk-test',account:'claude'}}
  assert.deepEqual(configuredProviders({claude:{api}}).claude.api,api)
  for(const provider of [{api:{...api,apiKey:'secret'}},{api:{...api,baseUrl:'https://user:secret@api.example.test'}},{api:[]},{api,protocol:'acp'}])assert.throws(()=>configuredProviders({claude:provider}),/settings/i)
  assert.throws(()=>configuredProviders({pi:{api}}),/provider settings/i)
})

test('configured provider paths are protected before the daemon creates any state', async t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'odk-provider-boundary-')))
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
  const directory=path.join(home,'.config','odk'),original=path.join(home,'additional-agent')
  fs.mkdirSync(directory,{recursive:true,mode:0o700})
  fs.writeFileSync(path.join(directory,'agent-gateway.json'),JSON.stringify({roots:[home],providers:{extra:{protocol:'acp',command:process.execPath,readOnlyPaths:[original]}}}),{mode:0o600})
  await assert.rejects(startDaemon({home,env:{},stateDirectory:path.join(original,'gateway')}),/agent root/i)
  assert.equal(fs.existsSync(original),false)
  for(const value of [['relative-path'],[42],'not-an-array']) {
    fs.writeFileSync(path.join(directory,'agent-gateway.json'),JSON.stringify({roots:[home],providers:{extra:{protocol:'acp',readOnlyPaths:value}}}))
    await assert.rejects(startDaemon({home,env:{},stateDirectory:path.join(home,'safe-state')}),/provider settings/i)
    assert.equal(fs.existsSync(path.join(home,'safe-state')),false)
  }
  for(const value of [{HOME:'home'},{OPENCODE_DB:'../original.db'},{OPENCODE_DB:'/absolute.db'},['data']]) {
    fs.writeFileSync(path.join(directory,'agent-gateway.json'),JSON.stringify({roots:[home],providers:{extra:{protocol:'acp',stateEnvironment:value}}}))
    await assert.rejects(startDaemon({home,env:{},stateDirectory:path.join(home,'safe-state')}),/provider settings/i)
    assert.equal(fs.existsSync(path.join(home,'safe-state')),false)
  }
})

test('the private gateway correlates responses and finishes an admitted request after a client disconnects', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-gw-wire-'))
  let completed = false
  const gateway = { async handle(request) {
    if (request.command === 'prompt') { await new Promise(resolve => setTimeout(resolve, 50)); completed = true }
    return { version: 1, requestId: request.requestId, ok: true, completed }
  }, subscribe: () => () => {}, close: async () => {} }
  const server = await startGatewayServer({ stateDirectory: root, gateway })
  t.after(async () => { await server.close(); fs.rmSync(root, { recursive: true, force: true }) })
  assert.equal(fs.statSync(server.socketPath).mode & 0o777, 0o600)
  const first = await gatewayRequest({ command: 'health' }, { stateDirectory: root })
  assert.equal(first.ok, true)
  await assert.rejects(startGatewayServer({ stateDirectory: root, gateway }), /already_running/)
  const client = net.connect(server.socketPath)
  await new Promise(resolve => client.once('connect', resolve))
  client.end(JSON.stringify({ version: 1, requestId: randomUUID(), command: 'prompt' }) + '\n')
  await new Promise(resolve => client.once('close', resolve))
  await new Promise(resolve => setTimeout(resolve, 70))
  assert.equal((await gatewayRequest({ command: 'health' }, { stateDirectory: root })).completed, true)
})

test('a gateway client refuses a public state directory or a replaced socket', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-gw-unsafe-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.chmodSync(root, 0o755)
  await assert.rejects(gatewayRequest({ command: 'health' }, { stateDirectory: root }), /private/)
  fs.chmodSync(root, 0o700)
  fs.writeFileSync(path.join(root, 'gateway.sock'), 'not a socket')
  await assert.rejects(gatewayRequest({ command: 'health' }, { stateDirectory: root }), /socket/)
})

test('one gateway publishes authoritative provider histories only after the desk accepts the shared protocol', async t => {
  const frames = [], sockets = new Set()
  const receiver = net.createServer(socket => {
    sockets.add(socket); let input = ''
    socket.on('data', bytes => {
      input += bytes.toString('utf8'); const rows = input.split('\n'); input = rows.pop()
      for (const line of rows.filter(Boolean)) {
        const record = JSON.parse(line); frames.push(record)
        if (record.type === 'hello') socket.write(JSON.stringify({ v: 1, type: 'ack', capabilities: ['agent-sessions-v1'] }) + '\n')
      }
    })
    socket.on('error', () => {}); socket.on('close', () => sockets.delete(socket))
  })
  await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve))
  let publish, text = 'first'
  const id = randomUUID()
  const gateway = { subscribe(listener) { publish = listener; return () => {} }, async handle(request) {
    return request.command === 'list' ? { ok: true, sessions: [{ sessionId: id, agent: 'codex', nativeSessionId: 'native', status: 'unknown', revision: text, cwd: '/workspace' },
        { sessionId: 'pi-native', agent: 'pi', nativeSessionId: 'pi-native', status: 'running', revision: text, cwd: '/workspace' }] }
      : request.sessionId === 'pi-native' ? { ok: true, events: [
          { kind: 'assistant', text: 'Limited', eventId: 'one', stopReason: 'length' },
          { kind: 'assistant', text: 'Draft', eventId: 'two', partial: true, stopReason: 'stop' },
        ] }
        : { ok: true, events: [{ kind: 'assistant', text, eventId: 'message', stopReason: 'stop' }] }
  } }
  const reporter = createDeskReporter({ gateway, desks: [{ address: '127.0.0.1:' + receiver.address().port, machine: 'Mac', token: 'test-token' }], intervalMs: 100000 })
  t.after(async () => { await reporter.close(); for (const socket of sockets) socket.destroy(); await new Promise(resolve => receiver.close(resolve)) })
  reporter.start()
  const until = async check => { const deadline = Date.now() + 2000; while (!check()) { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 10)) } }
  await until(() => frames.some(frame => frame.type === 'events' && frame.sessionId === 'pi-native'))
  text = 'second'; publish()
  await until(() => frames.filter(frame => frame.type === 'events').length === 4)
  const histories = frames.filter(frame => frame.type === 'events' && frame.sessionId === id)
  const pi = frames.filter(frame => frame.type === 'events' && frame.sessionId === 'pi-native')
  assert.equal(pi.length, 2)
  for (const frame of pi) {
    assert.deepEqual(frame.events.map(event => event.stopReason), ['length', undefined])
    assert.equal(frame.events.at(-1).partial, true)
  }
  assert.deepEqual(histories.map(frame => frame.events[0].text), ['first', 'second'])
  assert.ok(histories.every(frame => frame.replace === true))
  assert.ok(frames.filter(frame => frame.type === 'sessions').every(frame => frame.sessions[0].gateway === true))
  assert.equal(frames.some(frame => ['prompt', 'cancel', 'end'].includes(frame.type)), false)
})

test('the gateway helper reads a file on standard input and returns one correlated frame', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-file-'))
  const request = { version: 1, requestId: randomUUID(), command: 'list', project: root }
  const calls = []
  const server = await startGatewayServer({ stateDirectory: root, gateway: {
    async close() {},
    async handle(frame) {
      calls.push(frame)
      return { version: 1, requestId: frame.requestId, ok: true, sessions: [] }
    },
  } })
  t.after(async () => { await server.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const file = path.join(root, 'request.json')
  fs.writeFileSync(file, JSON.stringify(request) + '\n', { mode: 0o600 })
  const fd = fs.openSync(file, 'r')
  const child = spawn(process.execPath, [path.join(__dirname, '../src/cli.cjs'), '--allow-root', root],
    { env: { ...process.env, ODK_AGENT_GATEWAY_STATE: root }, stdio: [fd, 'pipe', 'pipe'], timeout: 5000 })
  fs.closeSync(fd)
  let output = '', stderr = ''
  child.stdout.on('data', bytes => { output += bytes })
  child.stderr.on('data', bytes => { stderr += bytes })
  assert.equal(await new Promise(resolve => child.once('close', resolve)), 0, stderr)
  assert.deepEqual(calls, [request])
  assert.deepEqual(JSON.parse(output), { version: 1, requestId: request.requestId, ok: true, sessions: [] })
})

test('the SSH helper preserves a split Chinese message and enforces its fixed project boundary', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-cli-'))
  fs.mkdirSync(path.join(root, 'allowed'))
  const calls = []
  const server = await startGatewayServer({ stateDirectory: root, gateway: { subscribe: () => () => {}, close: async () => {}, async handle(request) {
    calls.push(request.command)
    return { version: 1, requestId: request.requestId, ok: true, text: request.text, session: { cwd: '/outside-allowed-root' } }
  } } })
  t.after(async () => { await server.close(); fs.rmSync(root, { recursive: true, force: true }) })
  async function run(args, request, split = false) {
    const child = spawn(process.execPath, [path.join(__dirname, '../src/cli.cjs'), ...args], { env: { ...process.env, ODK_AGENT_GATEWAY_STATE: root }, stdio: ['pipe', 'pipe', 'pipe'] })
    let output = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', text => { output += text })
    const body = Buffer.from(JSON.stringify({ version: 1, requestId: randomUUID(), ...request }) + '\n')
    if (split) { const at = body.indexOf(Buffer.from('中')) + 1; child.stdin.write(body.subarray(0, at)); await new Promise(resolve => setTimeout(resolve, 80)); child.stdin.end(body.subarray(at)) }
    else child.stdin.end(body)
    await new Promise(resolve => child.once('close', resolve))
    return JSON.parse(output)
  }
  assert.equal((await run([], { command: 'prompt', text: '保留中文回复' }, true)).text, '保留中文回复')
  calls.length = 0
  const refused = await run(['--allow-root', path.join(root, 'allowed')], { command: 'prompt', sessionId: randomUUID(), project: path.join(root, 'allowed'), text: 'do not send' })
  assert.equal(refused.ok, false)
  assert.equal(refused.errorCode, 'native_project_not_allowed')
  assert.deepEqual(calls, ['status'])
})
