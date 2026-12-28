const test = require('node:test')
const assert = require('node:assert/strict')
const { createPiSessionsSource, dedupeSnapshot } = require('../src/pi-sessions-source')
const { scanPiSessions } = require('../src/pi-sessions')
const fs = require('node:fs')
const os = require('node:os')
const { execFile, spawnSync } = require('node:child_process')
const { promisify } = require('node:util')
const path = require('node:path')
const { posixOnlyReason } = require('./not-ported')
const { integrationPath } = require('./helpers/repo-root')

const env = { ODK_PI_SSH_HOST: 'desk-mac', ODK_PI_SSH_NODE: '/opt/homebrew/bin/node', ODK_PI_SSH_COLLECTOR: '/Users/example/.local/share/odk/pi-sessions-snapshot.js' }
function odkLinkScan(link) {
  let executeCalls = 0
  const scan = createPiSessionsSource({
    env,
    odkLink: link,
    execute: () => { executeCalls += 1 },
    scanLocal: async () => { throw new Error('the local collector must not run') },
  })
  return { scan, calls: () => executeCalls }
}

function snapshot() {
  return { ok: true, scannedAt: Date.now(), summary: { total: 1, running: 1, settled: 0, exited: 0, workspacesCount: 1 }, sessions: [{ pid: 42, status: 'running', isAlive: true }], workspaces: [{ sessions: [] }] }
}
function remote(options = {}) {
  return createPiSessionsSource({ env, scanLocal: () => { throw new Error('must not fall back') }, ...options })
}

// A Windows host's ssh client can deliver the collector's line and then stay alive
// until its deadline kills it. The snapshot is the result either way, so waiting for
// an exit status would report a working remote source as unavailable.
test('a snapshot that arrives before the ssh client exits is the result', async () => {
  const expected = snapshot()
  const execute = (command, args, options, callback) => callback(
    Object.assign(new Error('Command failed: ssh ...'), { killed: true, signal: 'SIGKILL' }),
    JSON.stringify(expected),
    '',
  )

  const data = await remote({ execute })()

  assert.equal(data.ok, true)
  assert.equal(data.source.kind, 'ssh')
  assert.equal(data.summary.running, expected.summary.running)
})

// The generic reason told an operator nothing, which cost a diagnosis on a real
// host; what the CLI said is part of the report.
test('a shared source keeps an unknown native process state without calling it alive', async () => {
  const data = snapshot()
  data.sessions[0] = { ...data.sessions[0], status: 'unknown', isAlive: false, agent: 'codex', nativeSessionId: 'native-thread' }
  data.summary = { ...data.summary, running: 0, unknown: 1 }
  const result = await remote({ execute(_file, _args, _options, callback) { callback(null, JSON.stringify(data)) } })()
  assert.equal(result.ok, true)
  assert.equal(result.sessions[0].isAlive, false)
  assert.equal(result.summary.unknown, 1)
})

test('a failed ssh call reports what the CLI said', async () => {
  const execute = (command, args, options, callback) => callback(
    Object.assign(new Error('Command failed: ssh ...'), { code: 255 }),
    '',
    'frads@host: Permission denied (publickey,password,keyboard-interactive).',
  )

  const data = await remote({ execute })()

  assert.equal(data.ok, false)
  assert.match(data.error, /SSH scan unavailable/)
  assert.match(data.error, /Permission denied/)
})
test('a flat snapshot collector cannot run a Gateway from the enclosing checkout', t => {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-snapshot-layout-'))
  t.after(() => fs.rmSync(tree, { recursive: true, force: true }))
  const checkout = path.join(tree, 'runtime', 'shell')
  const release = path.join(tree, 'releases', 'candidate')
  const gateway = 'integrations/agent-gateway/src/snapshot-cli.cjs'
  for (const [root, name] of [[tree, 'checkout'], [release, 'candidate']]) {
    const shell = root === tree ? checkout : release
    for (const file of ['src/agent-sessions-client.js', 'src/shell-layout.js', 'scripts/pi-sessions-snapshot.js']) {
      fs.mkdirSync(path.dirname(path.join(shell, file)), { recursive: true })
      fs.copyFileSync(path.join(__dirname, '..', file), path.join(shell, file))
    }
    fs.mkdirSync(path.dirname(path.join(root, gateway)), { recursive: true })
    fs.writeFileSync(path.join(root, gateway), `exports.main = async () => (${JSON.stringify({ name })})`)
  }
  fs.writeFileSync(path.join(release, 'release.json'), JSON.stringify({ schemaVersion: 1, id: 'candidate' }))
  const collect = cwd => spawnSync(process.execPath, ['scripts/pi-sessions-snapshot.js'], { cwd, encoding: 'utf8', timeout: 10000 })
  for (const [shell, expected] of [[checkout, 'checkout'], [release, 'candidate']]) {
    const result = collect(shell)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), { name: expected })
  }
  fs.unlinkSync(path.join(release, gateway))
  const missing = collect(release)
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /Agent gateway client unavailable/)
  assert.equal(missing.stdout, '')
  const source = path.dirname(path.join(release, gateway))
  fs.rmdirSync(source)
  fs.symlinkSync(path.dirname(path.join(tree, gateway)), source, 'junction')
  const linked = collect(release)
  assert.notEqual(linked.status, 0)
  assert.match(linked.stderr, /Agent gateway client unavailable/)
  assert.equal(linked.stdout, '')
})

test('deployed snapshot entry point reads the shared gateway and emits a snapshot accepted by SSH provider', { skip: posixOnlyReason('unix-socket') }, async t => {
  const { startGatewayServer } = require(integrationPath('agent-gateway/src/server.cjs', __dirname))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gw-'))
  const sessions = ['pi', 'codex', 'claude'].map((agent, index) => ({ agent, sessionId: `provider-${index}`, nativeSessionId: 'native', pid: null, isAlive: false, status: 'unknown', cwd: '/workspace', workspaceName: 'workspace' }))
  const server = await startGatewayServer({ stateDirectory: dir, gateway: { handle: async request => ({ version: 1, requestId: request.requestId, ok: true, sessions, scannedAt: Date.now() }), subscribe: () => () => {}, close: async () => {} } })
  t.after(async () => { await server.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  const { stdout: output } = await promisify(execFile)(process.execPath, [path.join(__dirname, '../scripts/pi-sessions-snapshot.js')], { env: { ...process.env, ODK_AGENT_GATEWAY_STATE: dir }, encoding: 'utf8', timeout: 10000, maxBuffer: 2 * 1024 * 1024 })
  const data = JSON.parse(output)
  assert.equal(data.ok, true)
  assert.ok(Array.isArray(data.sessions))
  assert.equal(data.summary.total, data.sessions.length)
  assert.deepEqual(data.sessions.map(session => session.agent), ['pi', 'codex', 'claude'])
  const result = await remote({ execute(_f, _a, _o, callback) { callback(null, output) } })()
  assert.equal(result.ok, true)
})

test('collector counts dead completed metadata as exited', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-pi-history-'))
  try {
    fs.mkdirSync(path.join(dir, 'directory-sessions', 'workspace'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'directory-sessions', 'workspace', 'session.json'), JSON.stringify({ sessionId: 'history', pid: 42, status: 'completed' }))
    const data = await scanPiSessions({ agentDir: dir, checkProcessAlive: () => false, listProcesses: () => [] })
    assert.equal(data.sessions[0].status, 'exited')
    assert.equal(data.summary.exited, 1)
    const result = await remote({ execute(_f, _a, _o, callback) { callback(null, JSON.stringify(data)) } })()
    assert.equal(result.ok, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot CLI fails truthfully when the gateway is unavailable', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/pi-sessions-snapshot.js')], { env: { ...process.env, ODK_AGENT_GATEWAY_STATE: path.join(os.tmpdir(), 'odk-gateway-absent') }, encoding: 'utf8', timeout: 10000 })
  assert.notEqual(result.status, 0)
  assert.equal(result.stdout, '')
})

test('unconfigured source uses local collector and identifies it', async () => {
  const result = await createPiSessionsSource({ env: {}, scanLocal: async () => snapshot() })()
  assert.equal(result.source.kind, 'local')
  assert.equal(result.summary.running, 1)
})
test('SSH preserves remote PID liveness and uses bounded authenticated execution', async () => {
  const data = snapshot()
  const result = await remote({ execute(file, args, options, callback) {
    assert.equal(file, 'ssh')
    assert.ok(args.includes('BatchMode=yes'))
    assert.ok(args.includes('StrictHostKeyChecking=yes'))
    assert.equal(options.timeout, 10000)
    assert.equal(options.maxBuffer, 2 * 1024 * 1024)
    assert.equal(options.killSignal, 'SIGKILL')
    assert.match(args.at(-1), /^'\/opt\/homebrew\/bin\/node' /)
    callback(null, JSON.stringify(data))
  } })()
  assert.equal(result.source.label, 'Mac / SSH · desk-mac')
  assert.deepEqual(result.sessions, data.sessions)
})
for (const failure of ['connection', 'timeout', 'maxBuffer', 'json', 'shape', 'stale', 'workspace', 'files', 'status']) {
  test(`remote ${failure} is unavailable without local fallback`, async () => {
    const result = await remote({ execute(_file, _args, _options, callback) {
      if (['connection', 'timeout', 'maxBuffer'].includes(failure)) return callback(new Error(failure))
      const data = snapshot()
      if (failure === 'shape') data.summary.running = '1'
      if (failure === 'stale') data.scannedAt -= 120000
      if (failure === 'workspace') data.workspaces = [null]
      if (failure === 'files') data.sessions[0].modifiedFiles = {}
      if (failure === 'status') data.sessions[0].status = '<img src=x>'
      callback(null, failure === 'json' ? 'not JSON' : JSON.stringify(data))
    } })()
    assert.equal(result.ok, false)
    assert.equal(result.source.kind, 'ssh')
    assert.equal(result.summary, null)
    assert.deepEqual(result.sessions, [])
  })
}
test('partial and injection-like configuration is rejected without execution', async () => {
  for (const config of [{ ODK_PI_SSH_NODE: '/node' }, { ...env, ODK_PI_SSH_HOST: '-oProxyCommand=bad' }, { ...env, ODK_PI_SSH_NODE: 'node' }]) {
    const result = await remote({ env: config, execute() { assert.fail('must not execute') } })()
    assert.equal(result.ok, false)
  }
})
test('concurrent polls coalesce and subsequent scans refresh', async () => {
  let calls = 0
  let finish
  const scan = remote({ execute(_file, _args, _options, callback) { calls++; finish = callback } })
  const first = scan()
  const second = scan()
  assert.equal(calls, 1)
  finish(null, JSON.stringify(snapshot()))
  assert.deepEqual(await first, await second)
  const third = scan()
  assert.equal(calls, 2)
  finish(null, JSON.stringify(snapshot()))
  await third
})

/* --- Open DeskOS Link precedence --- */

function odkLinkFixture({ machines = ['desk-mac'], snapshot = null } = {}) {
  const calls = { machines: 0, snapshot: 0 }
  return {
    calls,
    async machines() {
      calls.machines += 1
      return machines
    },
    async snapshot() {
      calls.snapshot += 1
      return snapshot ?? {
        ok: true,
        source: { kind: 'odk-link', label: 'Open DeskOS Link · desk-mac' },
        scannedAt: Date.now(),
        summary: { total: 1, running: 1, settled: 0, exited: 0, workspacesCount: 1 },
        sessions: [{
          sessionId: 'reported-1',
          uuid: 'reported-1',
          pid: null,
          isAlive: true,
          status: 'running',
          cwd: '/workspace/desk',
          workspaceName: 'desk',
          startedAt: Date.now() - 60000,
          updatedAt: Date.now(),
          latestGoal: 'Reported goal',
          activity: 'bash: pnpm test',
          modifiedFiles: [],
          source: 'odk-link',
          reportedBy: 'desk-mac',
        }],
        workspaces: [{
          name: 'desk',
          cwd: '/workspace/desk',
          sessions: [{
            sessionId: 'reported-1',
            uuid: 'reported-1',
            pid: null,
            isAlive: true,
            status: 'running',
            cwd: '/workspace/desk',
            workspaceName: 'desk',
            startedAt: Date.now() - 60000,
            updatedAt: Date.now(),
            modifiedFiles: [],
          }],
        }],
      }
    },
  }
}

test('a connected Open DeskOS Link answers instead of the configured SSH source', async () => {
  const link = odkLinkFixture()
  const { scan, calls } = odkLinkScan(link)

  const result = await scan()

  assert.equal(calls(), 0, 'no SSH scan happens while a Open DeskOS Link answers')
  assert.equal(link.calls.machines, 1)
  assert.equal(link.calls.snapshot, 1)
  assert.equal(result.ok, true)
  assert.equal(result.source.kind, 'odk-link')
  assert.equal(result.sessions[0].reportedBy, 'desk-mac')
})

test('a Open DeskOS Link with no connected machine leaves the configured SSH source in charge', async () => {
  const link = odkLinkFixture({ machines: [] })
  const execute = (command, args, options, callback) => {
    callback(null, JSON.stringify({
      ok: true,
      scannedAt: Date.now(),
      summary: { total: 0, running: 0, settled: 0, exited: 0, workspacesCount: 0 },
      sessions: [],
      workspaces: [],
    }))
  }
  const scan = createPiSessionsSource({ env, odkLink: link, execute })

  const result = await scan()

  assert.equal(link.calls.snapshot, 0, 'an empty Open DeskOS Link state never replaces the SSH source')
  assert.equal(result.ok, true)
  assert.equal(result.source.kind, 'ssh')
})

test('an empty Open DeskOS Link state is reported as such rather than mixing sources', async () => {
  const link = odkLinkFixture({ snapshot: {
    ok: true,
    source: { kind: 'odk-link', label: 'Open DeskOS Link · desk-mac' },
    scannedAt: Date.now(),
    summary: { total: 0, running: 0, settled: 0, exited: 0, workspacesCount: 0 },
    sessions: [],
    workspaces: [],
  } })
  const { scan, calls } = odkLinkScan(link)

  const result = await scan()

  assert.equal(calls(), 0)
  assert.equal(result.summary.total, 0)
  assert.equal(result.source.kind, 'odk-link')
})

test('without a Open DeskOS Link client the local collector still answers', async () => {
  const scan = createPiSessionsSource({
    env: {},
    scanLocal: async () => ({ ok: true, scannedAt: Date.now(), summary: { total: 0, running: 0, settled: 0, exited: 0, workspacesCount: 0 }, sessions: [], workspaces: [] }),
  })

  const result = await scan()

  assert.equal(result.source.kind, 'local')
})

test('one session reported by two machines becomes one entry with consistent counts', () => {
  const shared = {
    uuid: 'shared-session', sessionId: 'shared-session', status: 'running', cwd: '/workspace/desk',
    workspaceName: 'desk', startedAt: 1700000000000, isAlive: true,
  }
  const deduped = dedupeSnapshot({
    ok: true,
    source: { kind: 'odk-link', label: 'Open DeskOS Link' },
    scannedAt: Date.now(),
    sessions: [shared, { ...shared, updatedAt: 1700000005000, activity: 'bash: pnpm test' }],
    workspaces: [{ name: 'desk', cwd: '/workspace/desk', sessions: [shared, shared] }],
    summary: { total: 2, running: 2, settled: 0, exited: 0, workspacesCount: 1 },
  })
  assert.equal(deduped.sessions.length, 1)
  assert.equal(deduped.summary.total, 1)
  assert.equal(deduped.summary.running, 1)
  assert.equal(deduped.summary.workspacesCount, 1)
  assert.equal(deduped.workspaces.length, 1)
  assert.deepEqual(deduped.workspaces[0].sessions, deduped.sessions)
  assert.equal(deduped.sessions[0].activity, 'bash: pnpm test')
  // The snapshot the source hands out still satisfies the runtime validator.
  assert.equal(deduped.summary.total, deduped.sessions.length)
  assert.equal(deduped.summary.workspacesCount, deduped.workspaces.length)
})

test('a snapshot without duplicates is returned untouched', () => {
  const snapshot = {
    ok: true, source: { kind: 'local', label: 'Local' }, scannedAt: Date.now(),
    sessions: [{ uuid: 'a', status: 'running', cwd: '/a' }, { uuid: 'b', status: 'settled', cwd: '/b' }],
    workspaces: [], summary: { total: 2, running: 1, settled: 1, exited: 0, workspacesCount: 2 },
  }
  assert.equal(dedupeSnapshot(snapshot), snapshot)
})

test('the source deduplicates what a connected Open DeskOS Link reports', async () => {
  const shared = { uuid: 'shared', sessionId: 'shared', status: 'running', cwd: '/workspace/desk', workspaceName: 'desk', isAlive: true, updatedAt: 1 }
  const odkLink = {
    machines: async () => ['first-mac', 'second-mac'],
    snapshot: async () => ({
      ok: true, source: { kind: 'odk-link', label: 'Open DeskOS Link' }, scannedAt: Date.now(),
      sessions: [shared, { ...shared, updatedAt: 2 }],
      workspaces: [{ name: 'desk', cwd: '/workspace/desk', sessions: [shared, shared] }],
      summary: { total: 2, running: 2, settled: 0, exited: 0, workspacesCount: 1 },
    }),
  }
  const scan = createPiSessionsSource({ odkLink })
  const result = await scan()
  assert.equal(result.sessions.length, 1)
  assert.equal(result.summary.total, 1)
  assert.equal(result.source.kind, 'odk-link')
})
