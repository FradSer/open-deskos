'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const execute = promisify(execFile)
const script = path.join(__dirname, 'acceptance/ride-recommendation-live.cjs')

async function observeGate(t, flags, expectedCode, expectedPhase) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-live-ride-gate-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const token = path.join(directory, 'fixture-channel.token')
  const endpoint = path.join(directory, 'fixture-forward.sock')
  const output = path.join(directory, 'receipts')
  const report = path.join(directory, 'gate.json')
  const preload = path.join(directory, 'observe.cjs')
  const credential = 'fixture-only-do-not-expose-this-value'
  await fs.writeFile(token, credential, { mode: 0o600 })
  await fs.writeFile(preload, `
    const fs = require('node:fs'), Module = require('node:module')
    const net = require('node:net'), http = require('node:http'), https = require('node:https'), tls = require('node:tls')
    const childProcess = require('node:child_process')
    const report = ${JSON.stringify(report)}
    const targets = ${JSON.stringify([token, endpoint, output])}
    const counts = { io: 0, client: 0, network: 0, child: 0 }
    const write = fs.writeFileSync.bind(fs)
    const watched = value => typeof value === 'string' && targets.some(target => value === target || value.startsWith(target + '/'))
    for (const method of ['openSync', 'readFileSync', 'lstatSync', 'statSync', 'realpathSync', 'mkdirSync', 'readdirSync', 'writeFileSync']) {
      const original = fs[method].bind(fs)
      fs[method] = (target, ...args) => {
        if (watched(target)) { counts.io++; throw Error('Live gate crossed a fixture path') }
        return original(target, ...args)
      }
    }
    for (const method of ['open', 'readFile', 'lstat', 'stat', 'realpath', 'mkdir', 'readdir', 'writeFile']) {
      const original = fs.promises[method].bind(fs.promises)
      fs.promises[method] = async (target, ...args) => {
        if (watched(target)) { counts.io++; throw Error('Live gate crossed a fixture path') }
        return original(target, ...args)
      }
    }
    const network = () => { counts.network++; throw Error('Live gate attempted network access') }
    net.Socket.prototype.connect = network
    http.request = network; http.get = network; https.request = network; https.get = network; tls.connect = network
    globalThis.fetch = network
    for (const method of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync']) childProcess[method] = () => { counts.child++; throw Error('Live gate attempted a child process') }
    const load = Module._load
    Module._load = function (name, ...args) {
      if (String(name).endsWith('/src/personal-agent-client.js')) { counts.client++; throw Error('Live gate loaded the channel client') }
      return load.call(this, name, ...args)
    }
    process.on('exit', () => write(report, JSON.stringify(counts), { mode: 0o600 }))
  `, { mode: 0o600 })
  const args = flags({ token, endpoint, output })
  let result
  try {
    result = await execute(process.execPath, ['--require', preload, script, ...args], { timeout: 3000, maxBuffer: 32768 })
  } catch (error) { result = error }
  assert.equal(result.code ?? 0, expectedCode, result.stderr)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, `LIVE_SERVICE phase=${expectedPhase}\n`)
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(credential))
  assert.deepEqual(JSON.parse(await fs.readFile(report, 'utf8')), { io: 0, client: 0, network: 0, child: 0 })
  await assert.rejects(fs.stat(output), { code: 'ENOENT' })
  assert.equal(await fs.readFile(token, 'utf8'), credential)
}

const fixtureFlags = ({ token, endpoint, output }) => ['--endpoint', endpoint, '--token-file', token, '--out', output]

test('live ride acceptance requires explicit --live before any fixture access or native/service startup', async t => {
  await observeGate(t, fixtureFlags, 2, 'authorization_required')
})

test('missing --live takes precedence over an invalid live scope', async t => {
  await observeGate(t, paths => ['--scope', 'production', ...fixtureFlags(paths)], 2, 'authorization_required')
})

test('an unsupported live scope cannot access fixture credentials or start a service', async t => {
  await observeGate(t, paths => ['--live', '--scope', 'production', ...fixtureFlags(paths)], 1, 'initialization_failed')
})

test('live ride acceptance has no default production endpoint or credential path', async t => {
  await observeGate(t, () => ['--live'], 1, 'initialization_failed')
})

test('a missing explicit endpoint fails before reading the supplied fixture token', async t => {
  await observeGate(t, ({ token, output }) => ['--live', '--token-file', token, '--out', output], 1, 'initialization_failed')
})

test('a second live flag cannot bypass the gate', async t => {
  await observeGate(t, paths => ['--live', '--live', ...fixtureFlags(paths)], 1, 'initialization_failed')
})

// A short-lived, private socket supplies the entire exchange. No production
// endpoint, model, payment service or operator configuration is available.
async function runFixture(t, mode) {
  const { createServer } = require('node:net')
  const { createInterface } = require('node:readline')
  const { once } = require('node:events')
  const { randomUUID } = require('node:crypto')
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-ride-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const endpoint = path.join(directory, 'fixture.sock')
  const token = path.join(directory, 'fixture.token')
  const output = path.join(directory, 'receipts')
  const secret = randomUUID()
  const id = randomUUID()
  await fs.writeFile(token, secret, { mode: 0o600 })
  const from = [{ handle: 'from-a', name: 'Office' }]
  if (mode === 'ambiguous') from.push({ handle: 'from-b', name: 'Other office' })
  const ridePreview = { handle: 'preview', expiresAt: Date.now() + 60000, from, to: [{ handle: 'to-a', name: 'Gym' }] }
  const proposal = { id, status: 'pending', offered: true, action: null, advice: 'Take a ride.', ridePreview }
  const requests = []
  let authenticated = false
  const server = createServer(socket => {
    const send = frame => socket.write(JSON.stringify({ v: 1, ...frame }) + '\n')
    const status = fields => send({ type: 'status', state: 'idle', proposals: [proposal], textInput: true,
      proposalCapabilities: { read: true, respond: true, acknowledge: true }, ...fields })
    createInterface({ input: socket }).on('line', line => {
      const request = JSON.parse(line)
      if (!authenticated) {
        authenticated = request.token === secret
        if (!authenticated) socket.destroy()
        return
      }
      if (request.type === 'status') return status()
      requests.push(request)
      if (request.type === 'proposal_respond') {
        // Neither an unrelated operation nor another request can resolve this receipt.
        send({ type: 'text_receipt', requestId: request.requestId, accepted: false })
        send({ type: 'proposal_receipt', requestId: randomUUID(), accepted: false })
        send({ type: 'proposal_receipt', requestId: request.requestId, accepted: true })
        proposal.feedback = request.decision
        if (mode === 'changed') ridePreview.from[0].handle = 'new-location'
        status()
      } else if (request.type === 'text') {
        send({ type: 'text_receipt', requestId: request.requestId, accepted: true })
        const ownerTurnId = randomUUID()
        status({ state: 'thinking', transcript: request.text, ownerTurnId })
        status({ transcript: request.text, ownerTurnId, message: 'Synthetic quote reply.' })
      }
    })
  })
  server.listen(endpoint)
  await once(server, 'listening')
  t.after(() => server.close())
  let result
  try {
    result = await execute(process.execPath, [script, '--live', ...fixtureFlags({ endpoint, token, output }), '--theme', 'pixel'], {
      timeout: 5000, maxBuffer: 32768, env: { HOME: directory, PATH: process.env.PATH },
    })
  } catch (error) { result = error }
  assert.equal(authenticated, true, result.stderr)
  assert.equal((result.stderr + result.stdout).includes(secret), false)
  const files = {}
  for (const name of await fs.readdir(output)) {
    const file = path.join(output, name)
    assert.equal((await fs.stat(file)).mode & 0o077, 0)
    const source = await fs.readFile(file, 'utf8')
    assert.equal(source.includes(secret), false)
    files[name] = JSON.parse(source)
  }
  const { requestId, ...decision } = requests[0]
  assert.match(requestId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
  assert.deepEqual(decision, { v: 1, type: 'proposal_respond', id, decision: 'useful' })
  return { code: result.code ?? 0, requests, files }
}

const unixOnly = { skip: process.platform === 'win32' && 'The explicit live socket check uses Unix owner permissions' }
test('one useful command and one ordinary quote cross the private service bridge', unixOnly, async t => {
  const { code, requests, files } = await runFixture(t, 'single')
  assert.equal(code, 0)
  assert.equal(requests.length, 2)
  assert.equal(requests[1].type, 'text')
  assert.equal(requests[1].text, '查看报价 preview from-a to-a')
  assert.equal(files['reply.json'].message, 'Synthetic quote reply.')
  const receipt = files['result.json']
  assert.equal(receipt.passed, true)
  assert.equal(receipt.providerReceiptVerified, false)
  assert.equal(receipt.ownerTurnCount, 1)
  assert.equal(receipt.feedbackCommandCount, 1)
  assert.equal(receipt.noOrderConfirmationSent, true)
  assert.equal(receipt.transport, 'private-ndjson')
  assert.equal(receipt.screenshotFiles, undefined)
})

test('the quote waits for a choice when a place name is ambiguous', unixOnly, async t => {
  const { code, requests, files } = await runFixture(t, 'ambiguous')
  assert.equal(code, 3)
  assert.equal(requests.length, 1)
  assert.equal(files['result.json'].endpointChoiceRequired, true)
})

test('a changed route cannot receive the original quote request', unixOnly, async t => {
  const { code, requests, files } = await runFixture(t, 'changed')
  assert.equal(code, 1)
  assert.equal(requests.length, 1)
  assert.equal(files['failure.json'].ownerTurnCount, 0)
  assert.equal(files['failure.json'].phase, 'route_changed')
})
