const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { posixOnlyReason } = require('./not-ported')

const { findRepositoryRoot, integrationPath, integrationURL, androidPath, reportSource } = require('./helpers/repo-root')

function makeTree(layout) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-repo-root-'))
  for (const file of layout) {
    const target = path.join(root, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, '', 'utf8')
  }
  return root
}

test('resolves a development checkout root from a nested start', () => {
  const root = makeTree([
    'runtime/shell/package.json',
    'runtime/shell/tests/helpers/repo-root.js',
    'peripherals/esp32-p4-camera/README.md',
  ])
  try {
    const start = path.join(root, 'runtime', 'shell', 'tests', 'helpers')
    assert.equal(findRepositoryRoot(start), root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a partial checkout never borrows design tokens or integrations from a parent', t => {
  const tree = makeTree(['runtime/shell/package.json', 'peripherals/esp32-p4-camera/README.md',
    'candidate/runtime/shell/package.json', 'integrations/personal-agent/src/main.mjs'])
  t.after(() => fs.rmSync(tree, { recursive: true, force: true }))
  const root = path.join(tree, 'candidate')
  const shell = path.join(root, 'runtime/shell')
  for (const file of ['tests/check_tokens.mjs', 'tests/helpers/repo-root.js', 'src/shell-layout.js',
    'src/renderer/shell.css', 'uno.config.mjs']) {
    fs.cpSync(path.join(__dirname, '..', file), path.join(shell, file))
  }
  fs.writeFileSync(path.join(shell, 'package.json'), '{}')
  fs.copyFileSync(path.join(findRepositoryRoot(), 'DESIGN.md'), path.join(tree, 'DESIGN.md'))
  const check = () => spawnSync(process.execPath, ['tests/check_tokens.mjs'], { cwd: shell, encoding: 'utf8' })
  assert.equal(check().status, 1)
  fs.copyFileSync(path.join(tree, 'DESIGN.md'), path.join(root, 'DESIGN.md'))
  assert.equal(check().status, 0)
  assert.equal(findRepositoryRoot(shell), root)
  assert.equal(fs.existsSync(integrationPath('personal-agent/src/main.mjs', shell)), false)
})

test('release checks reject a source directory linked to the parent checkout', t => {
  const tree = makeTree(['integrations/personal-agent/src/main.mjs', 'release/package.json', 'release/release.json'])
  t.after(() => fs.rmSync(tree, { recursive: true, force: true }))
  const release = path.join(tree, 'release')
  fs.symlinkSync(path.join(tree, 'integrations'), path.join(release, 'integrations'), 'junction')
  assert.throws(() => integrationURL('personal-agent/src/main.mjs', release), /outside the release/)
})

test('resolves a sealed device release root from its tests directory', () => {
  const root = makeTree([
    'package.json',
    'scripts/cm5-install.sh',
    'tests/p4-camera-uvc.test.js',
    'peripherals/esp32-p4-camera/tests/features/p4-camera.feature',
    'runtime/shell/scripts/p4-camera-acceptance.sh',
  ])
  try {
    const start = path.join(root, 'tests')
    assert.equal(findRepositoryRoot(start), root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('fails closed instead of resolving an ambient directory without sealed sources', () => {
  const root = makeTree(['package.json', 'scripts/cm5-install.sh'])
  try {
    assert.throws(() => findRepositoryRoot(path.join(root, 'tests')), /repository root not found/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a nested release loads its own integrations and records its own source', async t => {
  const checkout = makeTree([
    'runtime/shell/package.json', 'peripherals/esp32-p4-camera/README.md',
    'releases/candidate/scripts/cm5-install.sh', 'releases/candidate/peripherals/esp32-p4-camera/README.md',
  ])
  t.after(() => fs.rmSync(checkout, { recursive: true, force: true }))
  const release = path.join(checkout, 'releases', 'candidate')
  fs.writeFileSync(path.join(release, 'release.json'), JSON.stringify({ schemaVersion: 1, id: 'candidate' }))
  for (const [base, name] of [[checkout, 'checkout'], [release, 'candidate']]) {
    for (const [file, prefix] of [['personal-agent/home.mjs', 'export default '], ['agent-gateway/server.cjs', 'module.exports = ']]) {
      const target = path.join(base, 'integrations', file)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, prefix + JSON.stringify(name))
    }
  }
  for (const [start, name] of [[path.join(checkout, 'runtime/shell/tests'), 'checkout'], [path.join(release, 'tests'), 'candidate']]) {
    assert.equal((await import(integrationURL('personal-agent/home.mjs', start))).default, name)
    assert.equal(require(integrationPath('agent-gateway/server.cjs', start)), name)
  }
  assert.deepEqual(reportSource(path.join(release, 'tests')), { base: null, releaseId: 'candidate' })
  const sourceRevision = 'a'.repeat(40)
  fs.writeFileSync(path.join(release, 'release.json'), JSON.stringify({ schemaVersion: 1, id: 'candidate', sourceRevision }))
  assert.deepEqual(reportSource(path.join(release, 'tests')), { base: sourceRevision, releaseId: 'candidate' })
  fs.writeFileSync(path.join(release, 'release.json'), JSON.stringify({ schemaVersion: 1, id: 'another', sourceRevision }))
  assert.throws(() => reportSource(path.join(release, 'tests')), /Invalid release metadata/)
  fs.rmSync(path.join(release, 'peripherals'), { recursive: true })
  assert.throws(() => integrationPath('agent-gateway/server.cjs', path.join(release, 'tests')), /repository root not found/)
})

test('the smoke, configuration and matrix checks ignore the working directory and outer checkout', t => {
  const tree = makeTree(['.github/workflows/nightly-matrix.yml', 'releases/candidate/runtime/shell/package.json',
    'releases/candidate/runtime/android/app/old.js', 'releases/candidate/android/app/bridge.js'])
  t.after(() => fs.rmSync(tree, { recursive: true, force: true }))
  const release = path.join(tree, 'releases/candidate')
  fs.writeFileSync(path.join(release, 'release.json'), '{"schemaVersion":1,"id":"candidate"}')
  for (const name of ['tests/check_tokens.mjs', 'tests/config-inventory.test.js', 'tests/surface-matrix.test.js',
    'tests/helpers/surface-matrix.js', 'tests/helpers/repo-root.js', 'src/shell-layout.js', 'src/renderer/shell.css',
    'package.json', 'uno.config.mjs', 'docs/CONFIGURATION.md']) {
    fs.cpSync(path.join(__dirname, '..', name), path.join(release, name))
  }
  const design = path.join(release, 'DESIGN.md')
  fs.copyFileSync(path.join(findRepositoryRoot(), 'DESIGN.md'), design)
  const run = (...args) => {
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    return spawnSync(process.execPath, args, { cwd: tree, env, encoding: 'utf8', timeout: 15000 })
  }
  const smoke = path.join(release, 'tests/check_tokens.mjs')
  fs.writeFileSync(path.join(tree, 'DESIGN.md'), 'stale design')
  const tokens = run(smoke)
  assert.equal(tokens.status, 0, tokens.stdout + tokens.stderr)
  assert.equal(androidPath('app/bridge.js', release), fs.realpathSync(path.join(release, 'android/app/bridge.js')))
  assert.throws(() => androidPath('app/old.js', release), /ENOENT/)
  fs.renameSync(design, path.join(tree, 'DESIGN.md'))
  assert.equal(run(smoke).status, 1)
  const result = run('--test', '--test-name-pattern=the package and workflow|inventory marks the values',
    path.join(release, 'tests/surface-matrix.test.js'), path.join(release, 'tests/config-inventory.test.js'))
  assert.equal(result.status, 0, result.stdout + result.stderr)
})

test('a flat release ignores the outer Git tree, Console fixture and Widget assembler', t => {
  const tree = makeTree(['repo/.git/HEAD', 'repo/releases/candidate/src/main.js', 'repo/releases/candidate/package.json',
    'repo/releases/candidate/peripherals/esp32-p4-camera/README.md', 'repo/releases/candidate/tests/entry.cjs',
    'repo/releases/candidate/src/plugins/readings/futu.js', 'pi-packages/packages/open-deskos/fixtures/control-v2.json'])
  t.after(() => fs.rmSync(tree, { recursive: true, force: true }))
  const release = path.join(tree, 'repo/releases/candidate')
  fs.writeFileSync(path.join(release, 'package.json'), '{}')
  fs.writeFileSync(path.join(release, 'release.json'), '{"schemaVersion":1,"id":"candidate"}')
  for (const file of ['tests/repository-layout.test.js', 'tests/control-contract-fixture.test.js', 'tests/fixtures/control-v2.json',
    'tests/fixtures/generated-portfolio', 'src/shell-layout.js', 'tests/helpers/repo-root.js']) {
    fs.cpSync(path.join(__dirname, '..', file), path.join(release, file), { recursive: true })
  }
  const helper = 'personal-agent/tests/helpers/native-acceptance-paths.mjs'
  fs.cpSync(integrationPath(helper), path.join(release, 'integrations', helper))
  const env = { ...process.env }
  for (const key of ['NODE_TEST_CONTEXT', 'ODK_PI_PACKAGE_DIR', 'PI_ODK_PACKAGE', 'ODK_REAL_NATIVE_PACKAGE_DIR']) delete env[key]
  const run = () => spawnSync(process.execPath, ['--test', 'tests/repository-layout.test.js', 'tests/control-contract-fixture.test.js'],
    { cwd: release, env, encoding: 'utf8', timeout: 15000 })
  const standalone = run()
  assert.equal(standalone.status, 0, standalone.stdout + standalone.stderr)
  env.ODK_PI_PACKAGE_DIR = path.join(tree, 'selected package')
  assert.equal(run().status, 1, 'a missing explicit Console fixture must not be skipped')
  fs.cpSync(path.join(release, 'tests/fixtures/control-v2.json'), path.join(env.ODK_PI_PACKAGE_DIR, 'fixtures/control-v2.json'))
  const configured = run()
  assert.equal(configured.status, 0, configured.stdout + configured.stderr)
  for (const [base, source] of [[path.join(tree, 'repo'), 'outer'], [release, 'release']]) {
    const dir = path.join(base, '.agents/skills/odk-widget/components')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'inline.cjs'), `exports.assemble = () => '${source}'`)
  }
  const { buildPortfolioDrafts } = require(path.join(release, 'tests/fixtures/generated-portfolio/drafts.cjs'))
  assert.deepEqual(buildPortfolioDrafts().map(draft => draft.html), ['release', 'release'])
})

for (const file of ['agent-home.cjs', 'agent-task-pipeline.cjs', 'futu-service-electron.cjs', 'hydra-espnow-main.cjs',
  'hydra-espnow.test.js', 'hydra-overview-parity.test.js', 'pi-sessions-source.test.js']) {
  test(`${file} resolves acceptance inputs from its own artifact`, () => {
    const source = fs.readFileSync(path.join(__dirname, file), 'utf8')
    assert.doesNotMatch(source, /['"](?:\.\.\/){2,}(?:integrations|peripherals)\//)
    assert.match(source, /integration(?:URL|Path)\(['"](?:personal-agent|agent-gateway|remote-bridge)\//)
    if (file === 'agent-home.cjs') assert.match(source, /reportSource\(__dirname\)/)
  })
}

for (const sealed of [false, true]) test(`integration paths stay inside the ${sealed ? 'sealed release' : 'checkout'}`, () => {
  const root = makeTree([
    sealed ? 'scripts/cm5-install.sh' : 'runtime/shell/package.json',
    'peripherals/esp32-p4-camera/README.md',
    'integrations/personal-agent/src/service.mjs',
  ])
  try {
    const start = path.join(root, ...(sealed ? ['tests'] : ['runtime', 'shell', 'tests']))
    const expected = path.join(root, 'integrations', 'personal-agent', 'src', 'service.mjs')
    assert.equal(integrationPath('personal-agent/src/service.mjs', start), expected)
    assert.equal(integrationURL('personal-agent/src/service.mjs', start), require('node:url').pathToFileURL(expected).href)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('browser provisioning checks consume the flat release integration', { skip: posixOnlyReason('cm5-tooling') }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-browser-release-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const release = path.join(root, 'releases', 'candidate')
  const runtime = path.resolve(__dirname, '..')
  for (const relative of ['tests/agent-browser-provisioning.test.js', 'tests/not-ported.js',
    'tests/helpers/repo-root.js', 'src/shell-layout.js', 'scripts/cm5-agent-browser.sh', 'scripts/cm5-install.sh']) {
    const destination = path.join(release, relative)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.copyFileSync(path.join(runtime, relative), destination)
  }
  fs.mkdirSync(path.join(release, 'peripherals', 'esp32-p4-camera'), { recursive: true })
  const feature = 'personal-agent/features/browser.feature'
  const packagedFeature = path.join(release, 'integrations', feature)
  fs.mkdirSync(path.dirname(packagedFeature), { recursive: true })
  fs.copyFileSync(integrationPath(feature, __dirname), packagedFeature)
  const ambientFeature = path.join(root, 'integrations', feature)
  fs.mkdirSync(path.dirname(ambientFeature), { recursive: true })
  fs.writeFileSync(ambientFeature, 'Unrelated host integration; never use this feature.\n')
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const result = spawnSync(process.execPath, ['--test', 'tests/agent-browser-provisioning.test.js'], {
    cwd: release, env, encoding: 'utf8', timeout: 30000,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
})

for (const sealed of [false, true]) test(`Android source checks use the ${sealed ? 'sealed release' : 'checkout'} boundary`, () => {
  const relative = 'app/src/main/assets/host/odk-bridge.js'
  const source = (sealed ? 'android/' : 'runtime/android/') + relative
  const root = makeTree([
    sealed ? 'scripts/cm5-install.sh' : 'runtime/shell/package.json',
    'peripherals/esp32-p4-camera/README.md',
    source,
    sealed ? 'runtime/android/ambient.js' : 'android/ambient.js',
  ])
  try {
    const start = path.join(root, ...(sealed ? ['tests'] : ['runtime', 'shell', 'tests']))
    assert.equal(androidPath(relative, start), fs.realpathSync(path.join(root, source)))
    fs.rmSync(path.join(root, sealed ? 'android' : 'runtime/android'), { recursive: true })
    assert.throws(() => androidPath(relative, start), /ENOENT/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('Android source checks reject a source link outside the Android source boundary', { skip: posixOnlyReason('cm5-tooling') }, () => {
  const root = makeTree(['scripts/cm5-install.sh', 'peripherals/esp32-p4-camera/README.md', 'ambient/file.js'])
  try {
    fs.symlinkSync(path.join(root, 'ambient'), path.join(root, 'android'), 'dir')
    assert.throws(() => androidPath('file.js', path.join(root, 'tests')), /Android source escapes/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('voice status checks consume the flat release integration', { skip: posixOnlyReason('cm5-tooling') }, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-voice-release-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const release = path.join(root, 'releases', 'candidate')
  const runtime = path.resolve(__dirname, '..')
  const copy = relative => {
    const target = path.join(release, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(path.join(runtime, relative), target)
  }
  for (const relative of ['tests/personal-agent-client.test.js', 'tests/not-ported.js',
    'tests/helpers/repo-root.js', 'src/shell-layout.js', 'scripts/cm5-install.sh']) copy(relative)
  const modules = new Set()
  function copyModule(module) {
    if (modules.has(module.filename) || !module.filename.startsWith(path.join(runtime, 'src') + path.sep)) return
    modules.add(module.filename)
    copy(path.relative(runtime, module.filename))
    module.children.forEach(copyModule)
  }
  const client = require.resolve('../src/personal-agent-client')
  require(client)
  copyModule(require.cache[client])
  fs.mkdirSync(path.join(release, 'peripherals/esp32-p4-camera'), { recursive: true })
  const agent = path.join(release, 'integrations', 'personal-agent')
  fs.mkdirSync(agent, { recursive: true })
  fs.cpSync(integrationPath('personal-agent/src', __dirname), path.join(agent, 'src'), { recursive: true })
  const dependencies = path.join(integrationPath('personal-agent', __dirname), 'node_modules')
  fs.symlinkSync(fs.realpathSync(dependencies), path.join(agent, 'node_modules'), 'dir')
  const ambient = path.join(root, 'integrations/personal-agent/src/service.mjs')
  fs.mkdirSync(path.dirname(ambient), { recursive: true })
  fs.writeFileSync(ambient, 'throw Error("Ambient resident service must not run")\n')
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const result = spawnSync(process.execPath, ['--test', '--test-name-pattern=voice levels and long Markdown', 'tests/personal-agent-client.test.js'], {
    cwd: release, env, encoding: 'utf8', timeout: 10000,
  })
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
})
