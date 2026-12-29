const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { contentDigest, receiptPath, recordReceipt, main } = require('../scripts/release-host-preflight.js')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-host-preflight-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, 'tests'), { recursive: true })
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'service.js'), 'module.exports = 1\n')
  fs.writeFileSync(path.join(root, 'tests', 'shell-service.test.js'), '// fixture\n')
  fs.writeFileSync(path.join(root, 'scripts', 'build-shell.mjs'), '// fixture\n')
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"fixture"}\n')
  fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
  fs.writeFileSync(path.join(root, 'run.sh'), '#!/bin/sh\n')
  return root
}

const environment = root => ({ ODK_HOST_PREFLIGHT_DIR: path.join(root, 'receipts'), HOME: root })
const quiet = { write() { return true } }

test('a host receipt is bound to the exact content digest', t => {
  const root = fixture(t)
  const env = environment(root)
  const first = contentDigest(root)
  fs.writeFileSync(path.join(root, 'src', 'service.js'), 'module.exports = 2\n')
  const second = contentDigest(root)
  assert.notEqual(first.digest, second.digest)
  assert.ok(first.files >= 6 && second.files >= 6)
  assert.notEqual(receiptPath(root, first.digest, env), receiptPath(root, second.digest, env))
})

test('the receipt includes packaged gateway source and checks', t => {
  const root = fixture(t), gateway = path.join(root, 'integrations', 'agent-gateway')
  fs.mkdirSync(path.join(gateway, 'src'), { recursive: true })
  fs.mkdirSync(path.join(gateway, 'tests'), { recursive: true })
  fs.writeFileSync(path.join(gateway, 'src', 'driver.cjs'), 'first')
  fs.writeFileSync(path.join(gateway, 'tests', 'driver.test.cjs'), 'first test')
  const first = contentDigest(root)
  fs.writeFileSync(path.join(gateway, 'src', 'driver.cjs'), 'changed')
  const second = contentDigest(root)
  assert.notEqual(first.digest, second.digest)
  fs.writeFileSync(path.join(gateway, 'tests', 'driver.test.cjs'), 'changed test')
  assert.notEqual(second.digest, contentDigest(root).digest)
})

test('checkout and release receipts track the same Shell launchers and integration inputs', t => {
  const tree = fixture(t)
  const checkout = path.join(tree, 'runtime', 'shell')
  const release = path.join(tree, 'releases', 'candidate')
  const env = environment(tree)
  const requireReceipt = root => main(['--require'], { root, env, stdout: quiet, stderr: quiet })
  fs.cpSync(path.join(tree, 'src'), path.join(checkout, 'src'), { recursive: true })
  fs.writeFileSync(path.join(checkout, 'run.sh'), 'launcher')
  fs.cpSync(checkout, release, { recursive: true })
  fs.writeFileSync(path.join(release, 'release.json'), '{"schemaVersion":1,"id":"candidate"}')
  const dependencies = [
    'futu-poller/pyproject.toml', 'futu-poller/uv.lock', 'futu-poller/.python-version', 'futu-poller/Dockerfile',
    'gmail/package.json', 'gmail/pnpm-lock.yaml', 'gmail/Dockerfile',
    'xfce-agent/package.json', 'xfce-agent/pnpm-workspace.yaml', 'xfce-agent/pnpm-lock.yaml',
  ]
  for (const base of [tree, release]) {
    for (const input of dependencies) {
      const file = path.join(base, 'integrations', input)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, 'pinned')
    }
    const manifest = path.join(base, base === tree ? 'runtime' : '', 'android/app/src/main/AndroidManifest.xml')
    fs.mkdirSync(path.dirname(manifest), { recursive: true })
    fs.writeFileSync(manifest, '<manifest/>')
    fs.mkdirSync(path.join(base, 'integrations/futu-poller'), { recursive: true })
    fs.writeFileSync(path.join(base, 'integrations/futu-poller/poller.py'), 'publisher')
    for (const integration of ['personal-agent', 'agent-gateway']) {
      const source = path.join(base, 'integrations', integration, 'src')
      fs.mkdirSync(source, { recursive: true })
      fs.writeFileSync(path.join(source, 'entry.js'), integration)
    }
  }
  const original = contentDigest(checkout)
  assert.deepEqual(contentDigest(release), original)
  recordReceipt(checkout, original, env)
  for (const root of [checkout, release]) {
    const base = root === checkout ? tree : release
    fs.mkdirSync(path.join(base, 'integrations/other/src'), { recursive: true })
    fs.writeFileSync(path.join(base, 'integrations/other/src/entry.js'), 'unrelated')
    assert.equal(requireReceipt(root), 0)
    for (const file of [path.join(root, 'run.sh'), path.join(base, 'integrations/futu-poller/poller.py'),
      ...dependencies.map(input => path.join(base, 'integrations', input))]) {
      const before = fs.readFileSync(file)
      fs.appendFileSync(file, ' changed')
      assert.equal(requireReceipt(root), 1, file)
      assert.equal(requireReceipt(root === checkout ? release : checkout), 0)
      fs.writeFileSync(file, before)
    }
    const file = path.join(base, 'integrations/personal-agent/src/entry.js')
    fs.writeFileSync(file, 'new agent')
    assert.equal(requireReceipt(root), 1)
    fs.writeFileSync(file, 'personal-agent')
    const manifest = path.join(base, base === tree ? 'runtime' : '', 'android/app/src/main/AndroidManifest.xml')
    fs.writeFileSync(manifest, 'different')
    assert.equal(requireReceipt(root), 1)
    fs.writeFileSync(manifest, '<manifest/>')
  }
  fs.rmSync(path.join(release, 'integrations'), { recursive: true })
  assert.equal(requireReceipt(release), 1, 'the parent checkout must not supply either missing integration')
  const incomplete = contentDigest(release)
  fs.writeFileSync(path.join(tree, 'integrations/agent-gateway/src/entry.js'), 'new gateway')
  assert.equal(requireReceipt(checkout), 1)
  assert.deepEqual(contentDigest(release), incomplete)
})

test('preflight usage and missing receipts identify the executable script', t => {
  const root = fixture(t)
  for (const flag of ['--invalid', '--require']) {
    let message = ''
    const stderr = { write(value) { message += value } }
    assert.notEqual(main([flag], { root, env: environment(root), stdout: quiet, stderr }), 0)
    assert.match(message, /release-host-preflight\.js\b/)
    if (flag === '--require') assert.match(message, /node scripts\/release-host-preflight\.js --run/)
  }
})

test('host receipts cover the tested service units and Python sources without caching generated bytecode', t => {
  const root = fixture(t)
  const original = contentDigest(root)
  for (const name of ['go.mod', 'go.sum', 'cmd/odk-shell/main.go', 'internal/desk/state.go', 'internal/packages/frame.html',
    'assets/assets.go', 'assets/appearance.json', 'assets/fonts/zpix.ttf', 'assets/onee/poses.json',
    'native/odk-process/binding.gyp', 'native/odk-process/src/odk_process.cc', 'run.ps1', 'pnpm-workspace.yaml', 'CONTEXT.md', 'docs/WINDOWS_HOST.md', 'docs/ARCHITECTURE.md',
    'DESIGN.md', '.agents/skills/odk-widget/components/inline.cjs', 'peripherals/hydra/src/wire.h',
    'peripherals/esp32-p4-camera/main/p4_uvc_stream.c', 'android/app/src/main/AndroidManifest.xml',
    'systemd/odk-link.service', 'integrations/personal-agent/systemd/odk-personal-agent.service',
    'integrations/personal-agent/patches/pi.patch', 'integrations/personal-agent/features/browser.feature', 'integrations/personal-agent/launchd/com.odk.pi-tasks.plist',
    'integrations/personal-agent/src/sag2.mjs', 'integrations/futu-poller/plugin_host.py',
    'integrations/futu-poller/odk-futu-poller.service', 'integrations/local-stt-bridge/systemd/odk-stt-bridge.service',
    'integrations/gmail/src/client.mjs', 'integrations/xfce-agent/scripts/provision-cm5.sh',
    'integrations/remote-bridge/lib/remote-bridge.js', 'integrations/remote-bridge/test/mock-transport.js',
    'integrations/service-runtime/service_runtime.py',
    'integrations/service-runtime/odk_service_runtime/manager.py']) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'source')
    assert.notDeepEqual(contentDigest(root), original, name)
    fs.unlinkSync(file)
  }
  const cache = path.join(root, 'integrations/service-runtime/odk_service_runtime/__pycache__')
  fs.mkdirSync(cache)
  fs.writeFileSync(path.join(cache, 'manager.pyc'), 'cache')
  assert.deepEqual(contentDigest(root), original)
})

test('host receipts exclude private files, local build artifacts and unrelated integration tests', t => {
  const root = fixture(t)
  const original = contentDigest(root)
  for (const name of ['bin/odk-shell', 'bin/odk-shell.exe', 'cmd/odk-shell/odk-shell', 'cmd/odk-shell/odk-shell.exe',
    'cmd/odk-shell/odk-shell.test', 'internal/desk/desk.test.exe', 'assets/assets.test', 'native/odk-process/build/Release/odk_process.node',
    'src/renderer/avatars/old-sdk.js', 'src/.env.local', 'tests/fixtures/private.env', 'integrations/personal-agent/src/auth.json',
    'integrations/personal-agent/src/.pi/settings.json', 'integrations/futu-poller/.venv/lib/runtime.py',
    'integrations/futu-poller/credentials.json', 'integrations/gmail/src/.DS_Store',
    'integrations/gmail/tests/client.test.mjs', 'integrations/xfce-agent/tests/model.test.mjs']) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'fixture')
  }
  assert.deepEqual(contentDigest(root), original)
})

test('a change during the host tests prevents a receipt for the original content', t => {
  const root = fixture(t)
  const env = environment(root)
  const before = contentDigest(root)
  const run = () => {
    fs.writeFileSync(path.join(root, 'src', 'service.js'), 'module.exports = "other release"\n')
    return { status: 0 }
  }
  assert.equal(main(['--run'], { root, env, run, stdout: quiet, stderr: quiet }), 1)
  for (const { digest } of [before, contentDigest(root)]) assert.equal(fs.existsSync(receiptPath(root, digest, env)), false)
})

test('--require refuses staging without a passing receipt for this content', t => {
  const root = fixture(t)
  const env = environment(root)
  const status = main(['--require'], { root, env, stdout: quiet, stderr: quiet })
  assert.equal(status, 1)
  const receipt = recordReceipt(root, contentDigest(root), env)
  assert.equal(receipt.schemaVersion, 1)
  assert.equal(main(['--require'], { root, env, stdout: quiet, stderr: quiet }), 0)
})

test('--run records a receipt only after the host tests pass', t => {
  const root = fixture(t)
  const env = environment(root)
  const failed = main(['--run'], { root, env, stdout: quiet, stderr: quiet, run: () => ({ status: 1 }) })
  assert.equal(failed, 1)
  assert.equal(fs.existsSync(receiptPath(root, contentDigest(root).digest, env)), false)
  const passed = main(['--run'], { root, env, stdout: quiet, stderr: quiet, run: () => ({ status: 0 }) })
  assert.equal(passed, 0)
  assert.equal(main(['--require'], { root, env, stdout: quiet, stderr: quiet }), 0)
  assert.match(JSON.parse(fs.readFileSync(receiptPath(root, contentDigest(root).digest, env), 'utf8')).command, /node --test/)
})

test('the receipt requires the native contracts before the Node suite', t => {
  const { runHostTests } = require('../scripts/release-host-preflight.js')
  const root = fixture(t)
  const env = { ...environment(root), GOFLAGS: '-mod=mod', GOWORK: '/unrelated/go.work' }
  for (const failure of ['go', process.execPath, null]) {
    const calls = []
    const run = () => runHostTests(root, env, (file, args, opts) => {
      calls.push({ file, args })
      assert.equal(opts.cwd, root)
      if (file === 'go') {
        assert.equal(opts.env.GOWORK, 'off')
        assert.equal(opts.env.GOFLAGS, '')
        assert.equal(opts.env.CGO_ENABLED, '0')
      }
      return { status: failure === file ? 1 : 0 }
    })
    assert.equal(main(['--run'], { root, env, run, stdout: quiet, stderr: quiet }), failure ? 1 : 0)
    assert.deepEqual(calls[0], { file: 'go', args: ['test', '-mod=readonly', './...'] })
    assert.deepEqual(calls.map(call => call.file), failure === 'go' ? ['go'] : ['go', process.execPath])
    assert.equal(main(['--require'], { root, env, stdout: quiet, stderr: quiet }), failure ? 1 : 0)
  }
  const receipt = JSON.parse(fs.readFileSync(receiptPath(root, contentDigest(root).digest, env), 'utf8'))
  assert.match(receipt.command, /go test -mod=readonly .*node --test/)
})
