import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { loadTargets } from '../src/task-client.mjs'
import { hostedPiManifest } from '../src/task-composition.mjs'

const integration = fileURLToPath(new URL('../', import.meta.url))
const script = join(integration, 'scripts/install-mac-pi-tasks.sh')
const daemonEntry = join(integration, 'src/task-daemon.mjs')
const targetSample = join(integration, 'docs/task-targets.mac.example.json')
const skip = process.platform === 'win32' ? 'POSIX staging installer; Windows Shell Host is separate' : false

/** A short parent keeps generated Unix socket paths below the macOS path limit. */
function shortTmp() {
  return existsSync('/tmp') ? '/tmp' : tmpdir()
}

function fixture() {
  const base = mkdtempSync(join(shortTmp(), 'odkm-'))
  const home = join(base, 'home')
  const first = join(home, 'Developer')
  const second = join(home, 'Work')
  const nodeBin = join(base, 'node-bin')
  const shim = join(base, 'shim')
  for (const directory of [home, first, second, nodeBin, shim]) mkdirSync(directory, { recursive: true, mode: 0o700 })
  writeFileSync(join(nodeBin, 'node'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o700 })
  const launchctlMarker = join(base, 'launchctl-called')
  const nodeMarker = join(base, 'node-called')
  writeFileSync(join(shim, 'launchctl'), `#!/bin/sh\nprintf x > '${launchctlMarker}'\nexit 0\n`, { mode: 0o700 })
  writeFileSync(join(shim, 'node'), `#!/bin/sh\nprintf x > '${nodeMarker}'\nexit 0\n`, { mode: 0o700 })
  return { base, home, first, second, nodeBin, shim, launchctlMarker, nodeMarker }
}

function run(f, options = {}) {
  const { home = f.home, roots = [f.first, f.second], nodeBin = f.nodeBin,
    checkout = integration, sshHost = 'fradser@mac-host', args = [], env = {}, pathPrefix = f.shim } = options
  const argv = [script, '--home', home, '--personal-agent-dir', checkout, '--node-bin', nodeBin,
    '--ssh-host', sshHost, ...roots.flatMap(root => ['--root', root]), ...args]
  return spawnSync('/bin/sh', argv, {
    encoding: 'utf8',
    env: { ...process.env, ...env, ...(pathPrefix ? { PATH: `${pathPrefix}:${process.env.PATH}` } : {}) },
  })
}

function plan(result) {
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout.trim().split('\n').at(-1))
}

function generated(f, home = f.home) {
  return {
    config: join(home, '.config/odk/pi-tasks.json'),
    helper: join(home, '.local/bin/odk-pi-task-control'),
    plist: join(home, 'Library/LaunchAgents/com.odk.pi-tasks.plist'),
  }
}

function mode(file) {
  return statSync(file).mode & 0o777
}

function control(f, request) {
  const requestId = randomUUID()
  const reply = spawnSync(generated(f).helper, [], {
    encoding: 'utf8',
    input: `${JSON.stringify({ version: 1, requestId, ...request })}\n`,
    env: { ...process.env, ODK_TASK_CONFIG: generated(f).config },
    timeout: 10000,
  })
  assert.equal(reply.status, 0, reply.stderr)
  const response = JSON.parse(reply.stdout.trim().split('\n').at(-1))
  assert.equal(response.version, 1)
  assert.equal(response.requestId, requestId)
  assert.equal(response.ok, true)
  return response
}

/** A real task service with a deterministic offline adapter, injected the way the repo already does. */
function serviceSelection(f) {
  const entry = join(f.base, 'service.cjs')
  const config = join(f.base, 'selection.json')
  const taskService = join(integration, 'src/task-service.mjs')
  const taskStore = join(integration, 'src/task-store.mjs')
  writeFileSync(entry, `const { createTaskService } = require(${JSON.stringify(taskService)});
const { loadTaskConfig } = require(${JSON.stringify(taskStore)});
exports.create = async () => createTaskService(await loadTaskConfig(), {
  async createSession() {
    return {
      isStreaming: false,
      async prompt(text) { return { text: 'completed: ' + text, stopReason: 'stop' }; },
      async deliver(text) { return { text: 'completed: ' + text, stopReason: 'stop' }; },
      async abort() {}, dispose() {}, boundary() { return 0; },
      history() { return { events: [], entries: [], boundary: 0, continuation: null }; },
    };
  },
});
`)
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, replacements: [
    { manifest: { ...hostedPiManifest('service'), version: '2.0.0' }, entry },
  ] }))
  return config
}

async function stagedDaemon(f, t, extraArgs = []) {
  let daemon, closed = false
  t.after(async () => {
    if (daemon && !closed) {
      daemon.kill('SIGTERM')
      await Promise.race([
        new Promise(resolve => daemon.once('close', resolve)),
        new Promise(resolve => setTimeout(resolve, 2000).unref()),
      ])
    }
    rmSync(f.base, { recursive: true, force: true })
  })
  const p = plan(run(f))
  const files = generated(f)
  const stderr = []
  daemon = spawn(process.execPath, [daemonEntry, ...extraArgs], {
    env: { ...process.env, ODK_TASK_CONFIG: files.config, XDG_RUNTIME_DIR: p.runtimeDir,
      XDG_STATE_HOME: join(f.home, '.local/state') },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  daemon.stderr.on('data', chunk => stderr.push(String(chunk)))
  daemon.once('close', () => { closed = true })
  const deadline = Date.now() + 15000
  while (!existsSync(p.socketPath) && Date.now() < deadline) {
    if (daemon.exitCode !== null) break
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.ok(existsSync(p.socketPath), `daemon did not bind its socket: ${stderr.join('')}`)
  return p
}

test('staging writes private runnable files without loading an agent or starting a daemon', { skip }, () => {
  const f = fixture()
  try {
    const p = plan(run(f))
    const files = generated(f)
    const config = JSON.parse(readFileSync(files.config, 'utf8'))
    assert.equal(p.action, 'stage')
    assert.deepEqual(config.roots, [f.first, f.second])
    assert.ok(config.stateDir.startsWith(f.home))
    assert.ok(config.socketPath.startsWith(f.home))
    assert.equal(mode(files.config), 0o600)
    assert.equal(mode(files.helper), 0o700)
    const helperText = readFileSync(files.helper, 'utf8')
    assert.match(helperText, new RegExp(`exec "${f.nodeBin}/node"`))
    assert.ok(helperText.includes(files.config))
    assert.ok(helperText.includes(integration))
    assert.match(helperText, /src\/task-cli\.mjs/)
    const plistText = readFileSync(files.plist, 'utf8')
    assert.ok(plistText.includes(`${f.nodeBin}/node`))
    assert.ok(plistText.includes(integration))
    assert.match(plistText, /src\/task-daemon\.mjs/)
    assert.equal(existsSync(f.launchctlMarker), false)
    assert.equal(existsSync(f.nodeMarker), false)
  } finally { rmSync(f.base, { recursive: true, force: true }) }
})

test('staging declares one absolute private runtime directory', { skip }, () => {
  const f = fixture()
  try {
    const p = plan(run(f))
    assert.ok(p.runtimeDir.startsWith('/'))
    assert.equal(mode(p.runtimeDir), 0o700)
    const plist = readFileSync(generated(f).plist, 'utf8')
    assert.match(plist, /<key>XDG_RUNTIME_DIR<\/key>/)
    assert.ok(plist.includes(p.runtimeDir))
  } finally { rmSync(f.base, { recursive: true, force: true }) }
})

test('a staging plan writes no files and publishes a loadable CM5 target', { skip }, async () => {
  const f = fixture()
  try {
    const p = plan(run(f, { args: ['--dry-run'] }))
    assert.equal(p.action, 'plan')
    assert.equal(p.targetSample, targetSample)
    assert.equal(p.cm5Target.executable, generated(f).helper)
    for (const directory of ['.config', '.local', 'Library']) {
      assert.equal(existsSync(join(f.home, directory)), false)
    }
    const file = join(f.base, 'plan-targets.json')
    writeFileSync(file, JSON.stringify({ targets: [p.cm5Target] }), { mode: 0o600 })
    const targets = await loadTargets(file)
    assert.equal(targets.length, 1)
    assert.equal(targets[0].id, 'mac')
    assert.equal(targets[0].executable, generated(f).helper)
    assert.deepEqual(targets[0].roots, [f.first, f.second])
  } finally { rmSync(f.base, { recursive: true, force: true }) }
})

test('Mac staging uses only a successful stat result for the selected home', { skip }, t => {
  const f = fixture()
  t.after(() => rmSync(f.base, { recursive: true, force: true }))
  const stat = join(f.shim, 'stat')
  for (const [fallback, ok] of [['id -u', true], ['echo 999999999', false], ['exit 1', false]]) {
    writeFileSync(stat, '#!/bin/sh\nif [ "$1" = -f ]; then echo "File system"; exit 1; fi\n' + fallback + '\n', { mode: 0o700 })
    const result = run(f, { args: ['--dry-run'] })
    assert.equal(result.status === 0, ok, fallback)
    assert.equal(existsSync(generated(f).config), false)
  }
})

test('staging preserves an existing private configuration unless force is given', { skip }, () => {
  const f = fixture()
  try {
    const files = generated(f)
    mkdirSync(dirname(files.config), { recursive: true, mode: 0o700 })
    const original = '{"roots":["/somewhere/else"],"stateDir":"/somewhere/else","socketPath":"/somewhere/else/control.sock"}\n'
    writeFileSync(files.config, original, { mode: 0o600 })
    const refused = run(f)
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr, /exists|force/i)
    assert.equal(readFileSync(files.config, 'utf8'), original)
    assert.equal(existsSync(files.plist), false)
    assert.equal(existsSync(files.helper), false)
    const forced = plan(run(f, { args: ['--force'], roots: [f.second] }))
    assert.equal(forced.action, 'stage')
    assert.deepEqual(JSON.parse(readFileSync(files.config, 'utf8')).roots, [f.second])
  } finally { rmSync(f.base, { recursive: true, force: true }) }
})

test('staging refuses a version manager per-shell Node path', { skip }, () => {
  const f = fixture()
  try {
    const unstable = join(f.base, '.local/state/fnm_multishells/1234_5678/bin')
    mkdirSync(unstable, { recursive: true, mode: 0o700 })
    writeFileSync(join(unstable, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    const result = run(f, { nodeBin: unstable })
    assert.notEqual(result.status, 0)
    assert.ok(result.stderr.includes(unstable))
    assert.equal(existsSync(generated(f).config), false)
    assert.equal(existsSync(generated(f).plist), false)
  } finally { rmSync(f.base, { recursive: true, force: true }) }
})

test('staging refuses invalid inputs before writing generated files', { skip }, () => {
  const f = fixture()
  try {
    const cases = [
      { checkout: join(f.base, 'missing-checkout') },
      { home: 'relative/home' },
      { roots: [join(f.base, 'missing-root')] },
      { roots: [f.first, f.first] },
      { roots: ['/opt/odk/current'] },
      { sshHost: 'bad host;rm' },
      { args: ['--ssh-host', 'second-host'] },
    ]
    for (const options of cases) {
      const result = run(f, options)
      assert.notEqual(result.status, 0, `accepted ${JSON.stringify(options)}: ${result.stdout}`)
      assert.equal(existsSync(generated(f).plist), false)
    }
  } finally { rmSync(f.base, { recursive: true, force: true }) }
})

test('substitution leaves no unresolved template tokens and a lint-clean LaunchAgent', { skip }, () => {
  const f = fixture()
  try {
    plan(run(f))
    const files = generated(f)
    for (const file of [files.plist, files.helper]) {
      assert.doesNotMatch(readFileSync(file, 'utf8'), /__ODK_[A-Z_]+__/)
    }
    const lint = spawnSync('plutil', ['-lint', files.plist], { encoding: 'utf8' })
    if (!lint.error) assert.equal(lint.status, 0, lint.stdout)
  } finally { rmSync(f.base, { recursive: true, force: true }) }
})

test('staging escapes XML and shell metacharacters in a home path', { skip }, () => {
  const f = fixture()
  const home = join(f.base, 'h&"o$me#1')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const first = join(home, 'Developer')
  mkdirSync(first, { recursive: true, mode: 0o700 })
  try {
    plan(run(f, { home, roots: [first] }))
    const files = generated(f, home)
    const plistText = readFileSync(files.plist, 'utf8')
    assert.ok(plistText.includes('h&amp;'))
    assert.equal(spawnSync('sh', ['-n', files.helper], { encoding: 'utf8' }).status, 0)
    const lint = spawnSync('plutil', ['-lint', files.plist], { encoding: 'utf8' })
    if (!lint.error) assert.equal(lint.status, 0, lint.stdout)
    assert.deepEqual(JSON.parse(readFileSync(files.config, 'utf8')).roots, [first])
    assert.equal(existsSync(f.launchctlMarker), false)
  } finally { rmSync(f.base, { recursive: true, force: true }) }
})

test('a failed launch agent lint writes no generated file', { skip }, () => {
  const f = fixture()
  const bad = join(f.base, 'bad-plutil')
  mkdirSync(bad, { mode: 0o700 })
  writeFileSync(join(bad, 'plutil'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  try {
    const result = run(f, { pathPrefix: `${bad}:${f.shim}` })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /plutil/)
    const files = generated(f)
    assert.equal(existsSync(files.config), false)
    assert.equal(existsSync(files.helper), false)
    assert.equal(existsSync(files.plist), false)
    assert.deepEqual(readdirSync(dirname(files.config)).filter(name => name.startsWith('pi-tasks.json')), [])
  } finally { rmSync(f.base, { recursive: true, force: true }) }
})

test('a staged Mac host answers one bounded version 1 list request', { skip }, async t => {
  const f = fixture()
  await stagedDaemon(f, t)
  const response = control(f, { command: 'list', project: f.first })
  assert.ok(Array.isArray(response.tasks))
  assert.deepEqual(response.tasks, [])
})

test('a staged Mac host admits a new task at a path and a further instruction', { skip }, async t => {
  const f = fixture()
  await stagedDaemon(f, t, ['--plugin-selection', serviceSelection(f), '--trust-plugins'])
  const taskId = randomUUID()
  const started = control(f, { command: 'start', taskId, mutationId: randomUUID(),
    project: f.first, prompt: 'Implement the new task' })
  assert.equal(started.task.taskId, taskId)
  let idle = false
  for (let attempt = 0; attempt < 100 && !idle; attempt++) {
    const status = control(f, { command: 'status', taskId, project: f.first })
    idle = status.task.activity === 'idle' && status.task.turnOutcome === 'finished'
    if (!idle) await new Promise(resolve => setTimeout(resolve, 50))
  }
  assert.ok(idle, 'the staged host did not settle its first turn')
  const prompted = control(f, { command: 'prompt', taskId, mutationId: randomUUID(),
    project: f.first, prompt: 'Take the next step', streamingBehavior: 'followUp' })
  assert.equal(prompted.task.taskId, taskId)
  const listing = control(f, { command: 'list', project: f.first })
  assert.ok(listing.tasks.some(task => task.taskId === taskId))
})

test('the CM5 target sample loads as a valid configured Mac target', { skip }, async () => {
  const targets = await loadTargets(targetSample)
  const mac = targets.find(target => target.id === 'mac')
  assert.ok(mac)
  assert.match(mac.host, /^[a-zA-Z0-9_.-]+@[a-zA-Z0-9.-]+$/)
  assert.ok(mac.executable.startsWith('/'))
  assert.ok(mac.roots.every(root => root.startsWith('/')))
})
