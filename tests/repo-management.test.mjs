import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

import { affectedProjectIds } from '../tools/repo.mjs'

const cli = new URL('../tools/repo.mjs', import.meta.url).pathname
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'odk-repo-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const put = async (path, text) => { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), text) }
  const manifest = { schemaVersion: 1, projects: [
    { id: 'agent', root: 'integrations/agent', kind: 'node', owner: 'link', packageName: '@test/agent', lockfile: 'pnpm-lock.yaml', commands: { test: { argv: [process.execPath, '-e', 'process.exit(7)'], mode: 'check' }, deploy: { argv: ['never-run'], mode: 'manual', reason: 'Requires device authorization' } } },
    { id: 'recommendations', root: 'integrations/agent/src/recommendations', kind: 'subsystem', owner: 'link', installRoot: 'integrations/agent', commands: {} }
  ], boundaries: { recommendations: { root: 'integrations/agent/src/recommendations', entry: 'index.mjs', reviewedPeers: ['../errors.mjs'], allowedPackages: ['zod'] }, shellServiceRoots: ['runtime/shell/src'], backendRoots: ['integrations/agent/src'], backendPackages: ['@test/agent'] } }
  await put('.git-agent/config.yml', 'scopes:\n  - name: link\n')
  await put('integrations/agent/package.json', JSON.stringify({ name: '@test/agent' }))
  await put('integrations/agent/pnpm-lock.yaml', 'lockfileVersion: 9')
  await put('integrations/agent/src/recommendations/index.mjs', 'export {}')
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8' })
  const save = () => put('monorepo.json', JSON.stringify(manifest))
  await save()
  return { root, put, manifest, save, run }
}

test('checks inventory and rejects package omissions and invalid ownership', async t => {
  const f = await fixture(t)
  assert.equal(f.run('check').status, 0)
  await f.put('integrations/missing/package.json', '{"name":"@test/missing"}')
  assert.match(f.run('check').stderr, /unregistered.*integrations\/missing/)
  await rm(join(f.root, 'integrations/missing'), { recursive: true })
  f.manifest.projects[0].owner = 'unknown'
  await f.save()
  assert.match(f.run('check').stderr, /owner/)
})

test('enforces public entry, reviewed peers, and Shell service separation', async t => {
  const f = await fixture(t)
  await f.put('integrations/agent/src/consumer.mjs', "import './recommendations/private.mjs'")
  assert.match(f.run('check').stderr, /public entry/)
  await f.put('integrations/agent/src/consumer.mjs', "import './recommendations/index.mjs'")
  await f.put('integrations/agent/src/recommendations/index.mjs', "import '../secret.mjs'")
  assert.match(f.run('check').stderr, /unreviewed peer/)
  await f.put('integrations/agent/src/recommendations/index.mjs', "import '../errors.mjs'")
  await f.put('integrations/agent/src/errors.mjs', 'export {}')
  await f.put('integrations/agent/src/whitebox.mjs', `const example = "import './recommendations/private.mjs'"; const path = './recommendations/private.mjs'; const template = \`import './recommendations/private.mjs'\`;`)
  assert.equal(f.run('check').status, 0)
  await f.put('runtime/shell/src/bad.mjs', "import '../../../integrations/agent/src/errors.mjs'")
  assert.match(f.run('check').stderr, /Shell service.*backend/)
  await f.put('runtime/shell/src/bad.mjs', "const agent = require('@test/agent/subpath')")
  assert.match(f.run('check').stderr, /Shell service.*backend/)
})

test('uses argv and propagates command exit, never executes manual commands', async t => {
  const f = await fixture(t)
  assert.equal(f.run('run', 'agent', 'test').status, 7)
  assert.equal(f.run('run', 'agent', 'deploy').status, 2)
  assert.match(f.run('run', 'agent', 'deploy').stderr, /manual/)
})

test('affected selects the subsystem and transitive consumers without executing checks', async t => {
  const { manifest } = await fixture(t)
  manifest.projects[0].dependsOn = ['recommendations']
  manifest.projects.push({ id: 'shell', root: 'runtime/shell', dependsOn: ['agent'] })
  assert.deepEqual(affectedProjectIds(manifest, ['integrations/agent/src/recommendations/index.mjs']), ['agent', 'recommendations', 'shell'])
  assert.deepEqual(affectedProjectIds(manifest, ['research/old/package.json']), [])
  assert.deepEqual(affectedProjectIds(manifest, ['monorepo.json']), ['agent', 'recommendations', 'shell'])
})

test('a mixed project retains independent Node and Go dependency checks', async t => {
  const f = await fixture(t)
  f.manifest.projects[0].goModule = 'example.test/agent'
  await f.save()
  assert.match(f.run('check').stderr, /go\.mod/)
  await f.put('integrations/agent/go.mod', 'module example.test/other\n')
  await f.put('integrations/agent/go.sum', '')
  assert.match(f.run('check').stderr, /Go module path/)
  await f.put('integrations/agent/go.mod', 'module example.test/agent\n\ngo 1.27.3\n')
  assert.equal(f.run('check').status, 0)
  await rm(join(f.root, 'integrations/agent/go.sum'))
  assert.match(f.run('check').stderr, /go\.sum/)
  await rm(join(f.root, 'integrations/agent/pnpm-lock.yaml'))
  assert.match(f.run('check').stderr, /independent lockfile/)
})

test('the Go compiler uses the NDK selected by the Android Gradle plugin', async () => {
  const build = await readFile(new URL('../runtime/android/app/build.gradle.kts', import.meta.url), 'utf8')
  assert.match(build, /ndkVersion\s*=\s*"30\.0\.16248370"/)
  assert.match(build, /ndkPath\s*=\s*providers\.environmentVariable\("ANDROID_NDK_HOME"\)/)
  assert.match(build, /ndkHome\.set\(androidComponents\.sdkComponents\.ndkDirectory\b/)
  assert.match(build, /compileSdk\s*=\s*37\b/)
  assert.match(build, /minSdk\s*=\s*26\b/)
  assert.match(build, /targetSdk\s*=\s*37\b/)
})

test('the native Shell inventory and CI use the package and module as their command and toolchain sources', async () => {
  const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8')
  const inventory = JSON.parse(await read('monorepo.json'))
  const { packageManager } = JSON.parse(await read('package.json'))
  assert.match(packageManager, /^pnpm@\d+\.\d+\.\d+$/)
  for (const project of inventory.projects.filter(project => project.lockfile === 'pnpm-lock.yaml')) {
    const manifest = JSON.parse(await read(project.root + '/package.json'))
    assert.equal(manifest.packageManager, packageManager, project.id)
    const engine = manifest.devEngines?.packageManager
    if (engine) assert.equal(engine.name + '@' + engine.version, packageManager, project.id)
  }
  const shell = inventory.projects.find(project => project.id === 'shell')
  assert.ok(shell.goModule)
  const { scripts } = JSON.parse(await read('runtime/shell/package.json'))
  for (const name of ['build', 'fast', 'acceptance', 'geometry', 'matrix', 'smoke', 'verify-release']) {
    const argv = shell.commands[name]?.argv
    assert.equal(argv?.[0], 'pnpm', name)
    assert.ok(scripts[argv.at(-1)], name)
  }
  const checks = await read('.github/workflows/repository-checks.yml')
  const nightly = await read('.github/workflows/nightly-matrix.yml')
  const [inventoryJob, shellJob] = checks.split('\n  native-shell:')
  assert.match(inventoryJob, /package-manager-cache: false/)
  for (const job of [shellJob, nightly]) {
    assert.match(job, /uses: pnpm\/action-setup@[\s\S]*uses: actions\/setup-node@[\s\S]*cache: pnpm/)
  }
  for (const workflow of [checks, nightly]) {
    assert.match(workflow, /go-version-file: runtime\/shell\/go\.mod/)
    assert.match(workflow, /pnpm --dir runtime\/shell install --frozen-lockfile/)
  }
  assert.match(checks, /go vet \.\/\.\.\./)
  assert.match(checks, /pnpm --dir runtime\/shell run build/)
  assert.match(checks, /pnpm --dir runtime\/shell run test:fast/)
  for (const target of ['windows GOARCH=amd64', 'linux GOARCH=arm64']) assert.ok(checks.includes('GOOS=' + target), target)
  for (const setting of ['schedule:', 'cron:', 'workflow_dispatch:', 'ubuntu-24.04', 'libgtk-4-1', 'libwebkitgtk-6.0-4',
    'xvfb-run', 'pnpm --dir runtime/shell run test:matrix']) assert.ok(nightly.includes(setting), setting)
})
