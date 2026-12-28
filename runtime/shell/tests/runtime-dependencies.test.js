const { notPortedOnWindows } = require("./not-ported")
// A Windows Shell Host does not port this capability; the reference host runs it.
if (notPortedOnWindows(require("node:test").test, "cm5-tooling")) return

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const validator = path.join(__dirname, '../scripts/validate-runtime-dependencies.js')

function candidate(t, complete) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-dependencies-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { mqtt: '1.0.0' } }))
  const modules = path.join(root, 'node_modules')
  const mqttModules = path.join(modules, '.pnpm/mqtt@1.0.0/node_modules')
  fs.mkdirSync(path.join(mqttModules, 'mqtt'), { recursive: true })
  fs.writeFileSync(path.join(mqttModules, 'mqtt/index.js'), "module.exports = require('mqtt-packet')\n")
  fs.symlinkSync('.pnpm/mqtt@1.0.0/node_modules/mqtt', path.join(modules, 'mqtt'))
  fs.symlinkSync('../../mqtt-packet@1.0.0/node_modules/mqtt-packet', path.join(mqttModules, 'mqtt-packet'))
  if (complete) {
    const packet = path.join(modules, '.pnpm/mqtt-packet@1.0.0/node_modules/mqtt-packet')
    fs.mkdirSync(packet, { recursive: true })
    fs.writeFileSync(path.join(packet, 'index.js'), 'module.exports = {}\n')
  }
  return root
}

function validate(root) {
  return spawnSync(process.execPath, [validator, root], { encoding: 'utf8' })
}

// Browser-asset dependency: shipped inside the release and loaded by a script
// tag, with no main or exports entry for Node to resolve.
function assetCandidate(t, { external = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-assets-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@highlightjs/cdn-assets': '11.12.0' } }))
  const modules = path.join(root, 'node_modules')
  fs.mkdirSync(modules, { recursive: true })
  let packageDir
  if (external) {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-assets-external-'))
    t.after(() => fs.rmSync(outside, { recursive: true, force: true }))
    packageDir = path.join(outside, 'cdn-assets')
  } else {
    packageDir = path.join(modules, '.pnpm/@highlightjs+cdn-assets@11.12.0/node_modules/@highlightjs/cdn-assets')
  }
  fs.mkdirSync(packageDir, { recursive: true })
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@highlightjs/cdn-assets', version: '11.12.0' }))
  fs.writeFileSync(path.join(packageDir, 'highlight.min.js'), '/* asset */\n')
  const link = path.join(modules, '@highlightjs/cdn-assets')
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.symlinkSync(packageDir, link)
  return root
}

function importOnlyCandidate(t, { external = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-import-only-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@glass-sdk/liquid-glass': '0.0.2' } }))
  const modules = path.join(root, 'node_modules')
  fs.mkdirSync(modules, { recursive: true })
  let packageDir
  if (external) {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-import-only-external-'))
    t.after(() => fs.rmSync(outside, { recursive: true, force: true }))
    packageDir = path.join(outside, 'liquid-glass')
  } else {
    packageDir = path.join(modules, '.pnpm/@glass-sdk+liquid-glass@0.0.2/node_modules/@glass-sdk/liquid-glass')
  }
  fs.mkdirSync(path.join(packageDir, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({
    name: '@glass-sdk/liquid-glass',
    version: '0.0.2',
    type: 'module',
    exports: {
      '.': { types: './dist/types/index.d.ts', import: './dist/index.js' },
      './dom': { types: './dist/types/dom/index.d.ts', import: './dist/dom.js' },
    },
  }))
  fs.writeFileSync(path.join(packageDir, 'dist/index.js'), 'export const glass = true\n')
  fs.writeFileSync(path.join(packageDir, 'dist/dom.js'), 'export const scene = true\n')
  const link = path.join(modules, '@glass-sdk/liquid-glass')
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.symlinkSync(packageDir, link)
  return root
}

test('accepts an asset-only dependency shipped inside the candidate', (t) => {
  const result = validate(assetCandidate(t))
  assert.equal(result.status, 0, result.stderr)
})

test('still rejects an asset-only dependency that resolves outside the candidate', (t) => {
  const result = validate(assetCandidate(t, { external: true }))
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /@highlightjs\/cdn-assets resolves outside the candidate release/)
})

test('accepts an import-only dependency shipped inside the candidate', (t) => {
  const result = validate(importOnlyCandidate(t))
  assert.equal(result.status, 0, result.stderr)
})

test('rejects an import-only dependency that resolves outside the candidate', (t) => {
  const result = validate(importOnlyCandidate(t, { external: true }))
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /@glass-sdk\/liquid-glass resolves outside the candidate release/)
})

test('rejects a declared dependency that is not installed at all', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-missing-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { '@highlightjs/cdn-assets': '11.12.0' } }))
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true })
  const result = validate(root)
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /@highlightjs\/cdn-assets/)
})

test('rejects a pnpm candidate whose direct dependency has a missing transitive package', (t) => {
  const result = validate(candidate(t, false))
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Cannot find module 'mqtt-packet'/)
  assert.match(result.stderr, /runtime dependency validation failed/)
})

test('loads a complete pnpm dependency tree from the candidate, not the working directory', (t) => {
  const result = validate(candidate(t, true))
  assert.equal(result.status, 0, result.stderr)
})

test('rejects a direct dependency that resolves outside the candidate', (t) => {
  const parent = candidate(t, true)
  const root = path.join(parent, 'candidate')
  fs.mkdirSync(root)
  fs.copyFileSync(path.join(parent, 'package.json'), path.join(root, 'package.json'))
  const result = validate(root)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /mqtt resolves outside the candidate release/)
})

for (const source of ['NODE_PATH', 'pnpm symlink']) {
  test('Node rejects a transitive dependency supplied by external ' + source, t => {
    const root = candidate(t, false)
    const external = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-external-'))
    t.after(() => fs.rmSync(external, { recursive: true, force: true }))
    const packet = path.join(external, 'mqtt-packet')
    fs.mkdirSync(packet)
    fs.writeFileSync(path.join(packet, 'index.js'), 'module.exports = {}\n')
    const env = { ...process.env }
    delete env.NODE_PATH
    if (source === 'NODE_PATH') {
      env.NODE_PATH = external
    } else {
      const link = path.join(root, 'node_modules/.pnpm/mqtt@1.0.0/node_modules/mqtt-packet')
      fs.unlinkSync(link)
      fs.symlinkSync(packet, link)
    }
    const result = spawnSync(process.execPath, [validator, root], { encoding: 'utf8', env, timeout: 15000 })
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, /outside the candidate release/)
    assert.ok(result.stderr.includes(fs.realpathSync(path.join(packet, 'index.js'))), result.stderr)
  })
}

test('the release verifier checks dependencies and binary identity before requiring a real frame marker', t => {
  const root = candidate(t, false)
  const scripts = path.join(root, 'scripts')
  fs.mkdirSync(path.join(scripts, 'lib'), { recursive: true })
  for (const file of ['runtime-preflight.sh', 'verify-release.sh', 'validate-runtime-dependencies.js', 'validate-shell.js', 'lib/runtime-release.js']) {
    fs.copyFileSync(path.join(__dirname, '../scripts', file), path.join(scripts, file))
  }
  fs.copyFileSync(path.join(__dirname, '../run.sh'), path.join(root, 'run.sh'))
  fs.mkdirSync(path.join(root, 'bin'))
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/service.js'), 'module.exports = true\n')
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '2.3.4', dependencies: { mqtt: '1.0.0' } }))
  fs.writeFileSync(path.join(root, 'bin/uname'), '#!/bin/sh\nprintf "%s\\n" "$FIXTURE_SYSTEM"\n', { mode: 0o755 })
  const probe = path.join(scripts, 'check-mygo-libs.py')
  fs.writeFileSync(probe, 'raise SystemExit("missing WebKitGTK")\n')
  const log = path.join(root, 'called')
  fs.writeFileSync(path.join(root, 'bin/odk-shell'), [
    '#!/bin/sh',
    'echo "$*" >> called',
    'case "$1" in',
    '  --version) echo "$LABEL"; exit "$LABEL_CODE";;',
    '  --smoke) echo "$MARKER"; exit "$SMOKE_CODE";;',
    '  *) exit 8;;',
    'esac',
  ].join('\n'), { mode: 0o755 })
  const expected = 'odk-shell 2.3.4 ' + process.platform + '/' + (process.arch === 'x64' ? 'amd64' : process.arch)
  const verify = (extra = {}, command = 'verify-release.sh') => spawnSync('bash', [path.join(scripts, command)], {
    env: { PATH: path.join(root, 'bin') + path.delimiter + process.env.PATH, FIXTURE_SYSTEM: 'Darwin', DISPLAY: ':fixture', LABEL: expected, LABEL_CODE: '0', SMOKE_CODE: '0',
      MARKER: 'ODK_SHELL_SMOKE_OK', ...extra }, encoding: 'utf8', timeout: 5000,
  })
  assert.notEqual(verify().status, 0)
  assert.equal(fs.existsSync(log), false)
  const packet = path.join(root, 'node_modules/.pnpm/mqtt-packet@1.0.0/node_modules/mqtt-packet')
  fs.mkdirSync(packet, { recursive: true })
  fs.writeFileSync(path.join(packet, 'index.js'), 'module.exports = {}\n')
  for (const command of ['runtime-preflight.sh', 'verify-release.sh']) {
    const result = verify({ FIXTURE_SYSTEM: 'Linux' }, command)
    assert.notEqual(result.status, 0, command)
    assert.match(result.stderr, /missing WebKitGTK/)
    assert.doesNotMatch(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', /--smoke/)
  }
  assert.equal(verify().status, 0, 'macOS does not run the Linux probe')
  fs.writeFileSync(probe, 'print("GTK 4.16.1")\n')
  const compatible = verify({ FIXTURE_SYSTEM: 'Linux' })
  assert.equal(compatible.status, 0, compatible.stderr)
  assert.match(compatible.stdout, /GTK 4\.16\.1/)
  for (const extra of [{ LABEL: 'odk-shell 2.3.4 plan9/amd64' }, { LABEL_CODE: '1' }, { LABEL: expected.replace('2.3.4', '2.3.5') }]) {
    fs.rmSync(log, { force: true })
    assert.notEqual(verify(extra).status, 0)
    assert.equal(fs.readFileSync(log, 'utf8'), '--version\n')
  }
  fs.writeFileSync(path.join(root, 'src/service.js'), "require('./absent')\n")
  fs.rmSync(log, { force: true })
  assert.notEqual(verify().status, 0)
  assert.equal(fs.readFileSync(log, 'utf8'), '--version\n')
  fs.writeFileSync(path.join(root, 'src/service.js'), 'module.exports = true\n')
  for (const extra of [{ MARKER: 'missing: ODK_SHELL_SMOKE_OK' }, { MARKER: '' }, { SMOKE_CODE: '124' }, {}]) {
    fs.rmSync(log, { force: true })
    const result = verify(extra)
    assert.equal(result.status === 0, Object.keys(extra).length === 0, result.stderr)
    assert.equal(fs.readFileSync(log, 'utf8'), '--version\n--smoke\n')
  }
})
