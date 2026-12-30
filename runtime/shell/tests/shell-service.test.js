'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn, execFile } = require('node:child_process')
const run = require('node:util').promisify(execFile)
const { createInterface } = require('node:readline')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function start(t, prepare, root = path.resolve(__dirname, '..')) {
  const dir = fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'odk-stdio-'))
  const env = {
    PATH: process.env.PATH,
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, XDG_RUNTIME_DIR: dir, XDG_STATE_HOME: dir,
    ODK_CONFIG_DIR: dir, ODK_WORKSPACE: dir, ODK_SHELL_TEST_MODE: '1',
  }
  if (prepare) prepare(dir, env)
  else Object.assign(env, {
    ODK_REMOTE_BRIDGE_SOCKET: 'invalid', ODK_CAMERA_DEVICE: 'invalid',
    ODK_HYDRA_SOURCE: 'mqtt', ODK_HYDRA_MQTT_URL: 'invalid', ODK_WEATHER_LAT: '90', ODK_WEATHER_LON: '100',
  })
  const child = spawn(process.execPath, [path.join(root, 'src/service.js'), ...(prepare ? [] : ['--smoke'])], {
    cwd: root, stdio: ['pipe', 'pipe', 'pipe'], env,
  })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let diagnostics = ''
  child.stderr.on('data', chunk => { diagnostics += chunk })
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const next = async () => {
    const { value, done } = await lines.next()
    assert.equal(done, false, diagnostics || 'unexpected end of service output')
    return JSON.parse(value)
  }
  let serial = 0
  async function call(method, ...args) {
    const id = ++serial
    child.stdin.write(JSON.stringify({ id, method, args }) + '\n')
    for (;;) {
      const message = await next()
      if (message.event) continue
      assert.equal(message.id, id)
      assert.equal(message.error, undefined, method)
      return message.result
    }
  }
  return { dir, env, child, next, call, closed, diagnostics: () => diagnostics }
}

test('smoke refuses a failed package catalog before announcing readiness', { timeout: 10000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-missing-layout-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  fs.cpSync(path.resolve(__dirname, '../src'), path.join(root, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, 'assets'))
  fs.copyFileSync(path.resolve(__dirname, '../assets/appearance.json'), path.join(root, 'assets/appearance.json'))
  const service = start(t, undefined, root)
  let output = ''
  service.child.stdout.on('data', chunk => { output += chunk; service.child.stdin.end() })
  const [code] = await service.closed
  assert.match(service.diagnostics(), /odk\.system\.package-catalog failed.*layout\.json/)
  assert.doesNotMatch(output, /"ready"/)
  assert.equal(code, 1)
})

test('native Shell child starts offline, serves correlated requests and closes cleanly on EOF', { timeout: 10000 }, async t => {
  const service = start(t)
  const { next, call } = service
  assert.deepEqual(await next(), { event: 'ready', args: [] })
  assert.equal((await next()).event, 'odk-personal-agent-status')
  assert.equal((await next()).event, 'odk-remote-link-state')
  const config = await call('odk-shell-config')
  assert.ok(Array.isArray(config.disabledPlugins))
  assert.deepEqual(config.appearanceReplacements, [])
  const apps = await call('odk-app-manager-list')
  assert.ok(apps.find(app => app.appId === 'weather' && app.state === 'installed'))
  assert.equal((await call('odk-app-manager-intent', { type: 'open-app', appId: 'weather' })).ok, true)
  assert.equal((await call('odk-app-manager-state', 'weather')).state, 'running')
  assert.equal((await call('odk-app-manager-intent', { type: 'action', action: 'stop', appId: 'weather' })).ok, true)
  assert.equal((await call('odk-weather-status')).status, 'unconfigured')
  assert.equal((await call('odk-weread-highlight')).status, 'unconfigured')
  assert.equal((await call('odk-camera-frame')).status, 'unavailable')
  assert.equal((await call('odk-pi-sessions')).ok, false)
  assert.equal((await call('odk-opencode-go-status')).state, 'unconfigured')
  assert.equal((await call('odk-personal-agent-status')).state, 'unavailable')
  assert.equal((await call('odk-personal-agent-text', 'Hello')).accepted, false)
  assert.equal(await call('odk-personal-agent-auth-open', 'https://example.invalid/'), false)
  assert.equal((await call('odk-remote-link-state')).state, 'disconnected')
  assert.deepEqual(await call('odk-user-apps-list'), { ok: true, apps: [] })
  service.child.stdin.end()
  assert.deepEqual(await service.closed, [0, null], service.diagnostics())
  assert.deepEqual(fs.readdirSync(service.dir), [])
  assert.equal(service.diagnostics(), '')
})

function isolatedPlugin(cleanup, enabled = []) {
  return (dir, env) => {
    env.ODK_DISABLED_PLUGINS = require('../src/plugins/main-composition').createMainPlugins()
      .map(plugin => plugin.manifest.id).filter(id => !enabled.includes(id)).join(',')
    const id = 'odk.service.fixture'
    const pixel = require('../src/appearance-plugins').createAppearancePlugins()
      .find(plugin => plugin.manifest.id === 'odk.theme.pixel')
    const link = (manifest, replace = false) => {
      const directory = path.join(dir, manifest.id)
      fs.mkdirSync(directory)
      fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest))
      return { development: { path: directory, host: manifest.host, replace, grants: [], trustAcknowledgedAt: new Date().toISOString() } }
    }
    fs.writeFileSync(path.join(dir, 'plugins.json'), JSON.stringify({ version: 1, plugins: {
      [id]: link({ schemaVersion: 1, id, name: 'Fixture', kind: 'service', host: 'shell-service', version: '1.0.0', entry: 'entry.js' }),
      [pixel.manifest.id]: link({ ...pixel.manifest, version: '2.0.0', appearance: {
        theme: 'pixel', name: 'Fixture', faces: ['zpix'], extra: 'image-rendering:pixelated;',
        tokens: { '--odk-primary': '#123456' },
      } }, true),
    } }))
    fs.writeFileSync(path.join(dir, id, 'entry.js'), `
      console.log('extension output')
      exports.create = ctx => {
        ctx.onCleanup(() => { ${cleanup} })
        return {}
      }
    `)
  }
}

test('child waits for an unreferenced plugin cleanup before exit', { timeout: 10000 }, async t => {
  const service = start(t, isolatedPlugin(`
    return new Promise(resolve => setTimeout(() => {
      require('node:fs').writeFileSync(require('node:path').join(process.env.HOME, 'done'), 'closed')
      resolve()
    }, 100).unref())
  `))
  assert.deepEqual(await service.next(), { event: 'ready', args: [] })
  service.child.stdin.end()
  assert.deepEqual(await service.closed, [0, null], service.diagnostics())
  assert.match(service.diagnostics(), /extension output/)
  assert.equal(fs.readFileSync(path.join(service.dir, 'done'), 'utf8'), 'closed')
})

test('child signals plugin cleanup failure through the exit status', { timeout: 10000 }, async t => {
  const service = start(t, isolatedPlugin("throw Error('cleanup refused')"))
  assert.deepEqual(await service.next(), { event: 'ready', args: [] })
  service.child.stdin.end()
  assert.deepEqual(await service.closed, [1, null], service.diagnostics())
  assert.match(service.diagnostics(), /Shell service failed/)
})

test('real service and CLI route UI diagnosis and management through the private pipe', {
  timeout: 10000, skip: require('./not-ported').posixOnlyReason('unix-socket'),
}, async t => {
  const service = start(t, isolatedPlugin('', ['odk.system.plugin-control', 'odk.system.plugin-diagnostics',
    'odk.system.renderer-control', 'odk.system.renderer-diagnostics']))
  const { next, call, env, child, closed } = service
  assert.deepEqual(await next(), { event: 'ready', args: [] })
  const config = await call('odk-shell-config')
  assert.equal(config.appearanceReplacements[0].appearance.tokens['--odk-primary'], '#123456')
  const cli = (...args) => run(process.execPath, [path.resolve(__dirname, '../scripts/odk-plugin-cli.js'), ...args], { env })
  const id = 'odk.tile.clock'
  const host = 'shell-ui'
  const manifest = { schemaVersion: 1, id, host, name: 'Clock', kind: 'surface', version: '1.0.0', permissions: [], provides: [], requires: [] }
  const diagnosis = cli('diagnose', id)
  const probe = await next()
  assert.equal(probe.event, 'odk-plugin-runtime-request')
  assert.equal(await call('odk-plugin-runtime-report', { requestId: probe.args[0].requestId,
    plugins: [{ manifest, enabled: true, state: 'running' }] }), true)
  const runtime = JSON.parse((await diagnosis).stdout).runtimes.find(runtime => runtime.host === host)
  assert.equal(runtime.plugins[0].manifest.id, id)
  assert.equal(runtime.state, 'available')
  const disable = cli('disable', id, '--runtime')
  for (const command of ['inventory', 'disable']) {
    const message = await next()
    assert.equal(message.event, 'odk-renderer-control-request')
    const [request] = message.args
    assert.equal(request.command, command)
    const result = command === 'inventory' ? { ok: true, scope: host, plugins: [{ pluginId: id, host }] }
      : { ok: true, scope: host, pluginId: id, enabled: false, state: 'disabled' }
    assert.equal(await call('odk-renderer-control-report', { requestId: request.requestId, result }), true)
  }
  assert.equal(JSON.parse((await disable).stdout).state, 'disabled')
  child.stdin.end()
  assert.deepEqual(await closed, [0, null], service.diagnostics())
  const platform = require('../src/platform').resolveShellHost({ env })
  for (const name of ['renderer-plugin-control', 'plugin-control', 'plugin-diagnostics']) {
    assert.equal(fs.existsSync(platform.endpoint(name)), false)
  }
})
