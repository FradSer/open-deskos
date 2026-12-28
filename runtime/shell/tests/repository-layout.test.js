const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { findRepositoryRoot } = require('./helpers/repo-root')
const REPOSITORY_ROOT = findRepositoryRoot(__dirname)
const FEATURE = path.join(__dirname, 'features', 'repository-layout.feature')
const GIT_AGENT_CONFIG = path.join(REPOSITORY_ROOT, '.git-agent', 'config.yml')
const OBSOLETE_PATHS = ['firmware/linux', 'firmware/odk', 'app/apple', 'docs/odk']

function exists(relativePath) {
  return fs.existsSync(path.join(REPOSITORY_ROOT, relativePath))
}

function markdownFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) return markdownFiles(entryPath)
    return entry.name.endsWith('.md') ? [entryPath] : []
  })
}

if (!exists('.git')) {
  test('deployed runtime does not require repository topology metadata', () => {
    assert.equal(fs.existsSync(path.join(__dirname, '..', 'package.json')), true)
    assert.equal(fs.existsSync(path.join(__dirname, '..', 'src', 'main.js')), true)
  })
} else {
  test('separates the shared Shell, reference peripherals, experiments, and preserved P4+C6 research', () => {
    for (const directory of [
      'runtime/shell',
      'peripherals/esp32-s3-remote',
      'peripherals/esp32-p4-camera',
      'integrations/remote-bridge',
      'experiments/cm5-s31-gateway',
      'research/esp32-p4-c6-deskos/firmware',
      'research/esp32-p4-c6-deskos/apple',
      'research/esp32-p4-c6-deskos/docs',
    ]) {
      assert.ok(exists(directory), `missing ${directory}`)
    }
    for (const legacyPath of OBSOLETE_PATHS) {
      assert.equal(exists(legacyPath), false, `obsolete path remains: ${legacyPath}`)
    }
    assert.equal(exists(path.join('runtime', 'linux')), false, 'the runtime directory must not name a host platform')
  })

  test('the Shell and CM5 launcher use the canonical ODK profile identity', () => {
    const runtimeRoot = path.resolve(__dirname, '..')
    const manifest = JSON.parse(fs.readFileSync(path.join(runtimeRoot, 'package.json'), 'utf8'))
    assert.equal(manifest.name, '@odk/shell')
    assert.match(manifest.description, /Linux, Windows, and macOS/)
    const launcher = fs.readFileSync(path.join(runtimeRoot, 'scripts', 'start-kiosk.sh'), 'utf8')
    assert.ok(launcher.includes(manifest.name), 'the CM5 profile launcher and Electron package identity must agree')
  })

  test('git-agent uses concise scopes aligned with the current topology', () => {
    const config = fs.readFileSync(GIT_AGENT_CONFIG, 'utf8')
    const names = [...config.matchAll(/^    - name: (.+)$/gm)].map((match) => match[1])
    const feature = fs.readFileSync(FEATURE, 'utf8')
    assert.match(feature, /uses concise scopes for Shell, hardware, link, vision, computer vision, research, tooling, and experiments/)
    assert.match(feature, /adds explicit scopes for the current source trees/)
    assert.equal(new Set(names).size, names.length, 'scope names stay unique')
    assert.equal([...config.matchAll(/^      description: .+$/gm)].length, names.length, 'every scope declares an owner')
    for (const concise of ['shell', 'hw', 'link', 'vision', 'vis', 'rsrch', 'tool', 'exp']) {
      assert.ok(names.includes(concise), `${concise} concise scope is missing`)
    }
    for (const tree of ['runtime', 'integrations', 'peripherals', 'research', 'experiments', 'tools']) {
      assert.ok(names.includes(tree), `${tree} has no explicit scope`)
      assert.equal(exists(tree), true, `${tree} source tree is missing`)
    }
    assert.doesNotMatch(config, /^    - name: (?:app|firmware)$/m)
  })

  test('active product documentation does not direct contributors to obsolete paths', () => {
    assert.match(fs.readFileSync(FEATURE, 'utf8'), /does not direct the contributor to firmware\/linux/)
    const files = [
      path.join(REPOSITORY_ROOT, 'README.md'),
      path.join(REPOSITORY_ROOT, 'PRODUCT.md'),
      path.join(REPOSITORY_ROOT, 'DESIGN.md'),
      path.join(REPOSITORY_ROOT, 'AGENTS.md'),
      ...markdownFiles(path.join(REPOSITORY_ROOT, 'runtime')),
      ...markdownFiles(path.join(REPOSITORY_ROOT, 'peripherals')),
      ...markdownFiles(path.join(REPOSITORY_ROOT, 'integrations')),
      ...markdownFiles(path.join(REPOSITORY_ROOT, 'experiments')),
    ]
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8')
      for (const obsoletePath of OBSOLETE_PATHS) {
        assert.equal(content.includes(obsoletePath), false, `${path.relative(REPOSITORY_ROOT, file)} references ${obsoletePath}`)
      }
    }
  })
}

// Test harnesses run on the desk the operator is using, so none of them may
// activate a window. A guard here is what keeps the boundary once the harnesses
// themselves are hidden: a bash-level rule matches command text and cannot see
// a harness flipping `show` back on.
test('no test harness activates a window', () => {
  const harnesses = fs.readdirSync(__dirname).filter((name) => name.endsWith('.cjs'))
  assert.ok(harnesses.length > 0, 'expected Electron harnesses in tests/')
  const visible = []
  for (const name of harnesses) {
    const source = fs.readFileSync(path.join(__dirname, name), 'utf8')
    for (const match of source.matchAll(/new BrowserWindow\(\{([\s\S]*?)\}\)/g)) {
      const options = match[1]
      if (!/(^|[,\s])show:\s*false/.test(options)) {
        visible.push(`${name}: ${options.split('\n')[0].trim().slice(0, 60)}`)
      }
    }
  }
  assert.deepEqual(visible, [], `these harnesses could activate a window: ${visible.join(' | ')}`)
})
