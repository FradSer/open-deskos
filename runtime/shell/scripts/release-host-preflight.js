#!/usr/bin/env node
// The staging host runs the full contract suite once per content digest. The
// device then proves the artifact loads and paints, so a deploy never pays for
// thousands of host-agnostic tests a second time on ARM.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { shellLayout } = require('../src/shell-layout')

const NODE_DEPENDENCIES = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']
const INTEGRATION_INPUTS = ['src', 'tests', 'scripts', ...NODE_DEPENDENCIES]
const DIGEST_INPUTS = [...INTEGRATION_INPUTS, 'go.mod', 'go.sum', 'cmd', 'internal', 'assets',
  'native/odk-process/binding.gyp', 'native/odk-process/src', 'systemd', 'run.sh', 'run.ps1',
  'CONTEXT.md', 'docs/ARCHITECTURE.md', 'docs/CONFIGURATION.md', 'docs/WINDOWS_HOST.md']
const SKIP = new Set(['node_modules', '.git', '__pycache__', '.venv', '.DS_Store', '.pi', 'auth.json'])

function walk(absolute, relative, files, pattern) {
  // Old checkouts can retain generated desktop scripts after an upgrade.
  if (relative === 'src/renderer') return
  const stat = fs.lstatSync(absolute)
  if (stat.isSymbolicLink()) return
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(absolute).sort()) {
      if (SKIP.has(entry) || entry.startsWith('.env') || entry.endsWith('.env')) continue
      walk(path.join(absolute, entry), `${relative}/${entry}`, files, pattern)
    }
    return
  }
  // A package-local go build or go test -c can leave executables beside the source.
  if (/^(?:assets|cmd|internal)\/.*\.test(?:\.exe)?$/.test(relative)) return
  if (/^cmd\/odk-shell\/odk-shell(?:\.exe)?$/.test(relative)) return
  if (stat.isFile() && (!pattern || pattern.test(relative))) files.set(relative, absolute)
}

/** One digest for every input that can change test behaviour. */
function contentDigest(root) {
  const files = new Map()
  for (const entry of DIGEST_INPUTS) {
    const absolute = path.join(root, entry)
    if (fs.existsSync(absolute)) walk(absolute, entry, files)
  }
  // Only a checkout keeps integrations above the Shell. A release owns its
  // inputs even when an enclosing checkout contains a copy of a missing file.
  const shell = path.resolve(root)
  const checkout = shellLayout(shell) === 'checkout'
  const base = checkout ? path.resolve(shell, '../..') : shell
  const android = 'android/app/src/main'
  const camera = 'peripherals/esp32-p4-camera'
  for (const relative of ['DESIGN.md', '.agents/skills/odk-widget', 'peripherals/hydra/src', android,
    ...['main', 'tests/features', 'README.md', 'sdkconfig.defaults', 'partitions.csv'].map(entry => `${camera}/${entry}`)]) {
    const absolute = path.join(base, checkout && relative === android ? 'runtime' : '', relative)
    if (fs.existsSync(absolute)) walk(absolute, relative, files)
  }
  const integrations = {
    'agent-gateway': INTEGRATION_INPUTS,
    'personal-agent': [...INTEGRATION_INPUTS, 'patches', 'systemd', 'launchd', 'features/browser.feature'],
    'futu-poller': ['pyproject.toml', 'uv.lock', '.python-version', 'Dockerfile'],
    gmail: [...NODE_DEPENDENCIES, 'Dockerfile'],
    'xfce-agent': NODE_DEPENDENCIES,
    'remote-bridge': ['bin', 'lib', 'systemd'],
    'service-runtime': ['service_runtime.py', 'odk_service_runtime'],
  }
  for (const [name, entries] of Object.entries(integrations)) {
    for (const entry of entries) {
      const relative = `integrations/${name}/${entry}`
      const absolute = path.join(base, relative)
      if (fs.existsSync(absolute)) walk(absolute, relative, files)
    }
  }
  // The configuration and naming tests also read these services. Only include
  // source files and service templates, since local bindings can sit beside them.
  for (const entry of ['futu-poller', 'local-stt-bridge', 'remote-bridge/test', 'gmail/src', 'gmail/scripts',
    'xfce-agent/src', 'xfce-agent/scripts', 'xfce-agent/guest', 'xfce-agent/web']) {
    const relative = `integrations/${entry}`
    const absolute = path.join(base, relative)
    if (fs.existsSync(absolute)) walk(absolute, relative, files, /\.(?:[cm]?js|py|ps1|sh|service|plist)$/)
  }
  const digest = createHash('sha256')
  for (const file of [...files.keys()].sort()) {
    digest.update(file)
    digest.update('\0')
    digest.update(fs.readFileSync(files.get(file)))
    digest.update('\0')
  }
  return { digest: digest.digest('hex'), files: files.size }
}

function receiptRoot(root, env = process.env) {
  return env.ODK_HOST_PREFLIGHT_DIR || path.join(env.XDG_STATE_HOME || path.join(env.HOME || root, '.local', 'state'), 'odk', 'host-preflight')
}

function receiptPath(root, digest, env) {
  return path.join(receiptRoot(root, env), `${digest}.json`)
}

function readReceipt(root, digest, env = process.env) {
  try { return JSON.parse(fs.readFileSync(receiptPath(root, digest, env), 'utf8')) } catch { return undefined }
}

function recordReceipt(root, { digest, files }, env = process.env) {
  const directory = receiptRoot(root, env)
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const receipt = { schemaVersion: 1, digest, files, node: process.version, platform: process.platform, createdAt: new Date().toISOString(), command: 'go test -mod=readonly ./... && node --test --test-concurrency=2 tests/*.test.js' }
  fs.writeFileSync(receiptPath(root, digest, env), `${JSON.stringify(receipt)}\n`, { mode: 0o600 })
  return receipt
}

// A checkout may link node_modules from another root, where pnpm refuses to
// run its dependency check. Invoke the same test command directly instead.
function testFiles(root) {
  return fs.readdirSync(path.join(root, 'tests')).filter(name => name.endsWith('.test.js')).sort()
}

function runHostTests(root, env, spawn = spawnSync) {
  const options = { cwd: root, stdio: 'inherit', env }
  const native = spawn('go', ['test', '-mod=readonly', './...'], {
    ...options, env: { ...env, GOWORK: 'off', GOFLAGS: '', CGO_ENABLED: '0' },
  })
  if (native.status !== 0) return native
  return spawn(process.execPath, ['--test', '--test-concurrency=2', ...testFiles(root).map(name => 'tests/' + name)], options)
}

function main(args = process.argv.slice(2), { root = path.resolve(__dirname, '..'), env = process.env, stdout = process.stdout, stderr = process.stderr,
  run = () => runHostTests(root, env),
} = {}) {
  const mode = args.find(argument => argument.startsWith('--')) ?? '--status'
  if (!['--status', '--require', '--run'].includes(mode) || args.length > 1) {
    stderr.write(`usage: ${path.basename(__filename)} [--status|--require|--run]\n`)
    return 64
  }
  const { digest, files } = contentDigest(root)
  if (mode === '--run') {
    const result = run()
    if (result.status !== 0) { stdout.write(`${JSON.stringify({ ok: false, digest, reason: 'host tests failed' })}\n`); return 1 }
    if (contentDigest(root).digest !== digest) {
      stdout.write(`${JSON.stringify({ ok: false, digest, reason: 'host test inputs changed' })}\n`)
      return 1
    }
    recordReceipt(root, { digest, files }, env)
    stdout.write(`${JSON.stringify({ ok: true, digest, receipt: receiptPath(root, digest, env) })}\n`)
    return 0
  }
  const receipt = readReceipt(root, digest, env)
  const present = receipt?.digest === digest
  stdout.write(`${JSON.stringify({ ok: present, digest, files, receipt: present ? receiptPath(root, digest, env) : null })}\n`)
  if (present) return 0
  if (mode === '--status') return 0
  stderr.write(`No host test receipt for this content. Run this command in the Shell directory.\n  node scripts/${path.basename(__filename)} --run\n`)
  return 1
}

if (require.main === module) process.exitCode = main()

module.exports = { contentDigest, receiptPath, recordReceipt, runHostTests, main }
