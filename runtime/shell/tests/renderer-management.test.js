const test = require('node:test')
const assert = require('node:assert/strict')
const { nativeClient } = require('./helpers/native-client')
const { createRendererManagement } = require('../src/renderer-management')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

function fixture(options = {}) {
  const client = nativeClient('odk-renderer-control')
  const signal = new AbortController()
  const control = createRendererManagement({ ...client, signal: signal.signal, timeoutMs: 1000, ...options })
  const reply = result => client.report({ requestId: client.sent.at(-1).requestId, result })
  return { ...client, signal, control, reply }
}
const id = 'odk.tile.clock'
const inventory = { ok: true, scope: 'shell-ui', plugins: [{ pluginId: id, host: 'shell-ui' }] }
const receipt = { ok: true, scope: 'shell-ui', pluginId: id, enabled: false, state: 'disabled' }

for (const selected of [false, true]) {
  test(`${selected ? 'selected' : 'default'} UI control channel preserves public requests, CLI, and restart ownership`,
    { skip: require('./not-ported').posixOnlyReason('unix-socket') }, async t => {
      const { promisify } = require('node:util')
      const run = promisify(require('node:child_process').execFile)
      const { createPluginHost } = require('../src/plugin-host')
      const { createMainPlugins } = require('../src/plugins/main-composition')
      const { resolveShellHost } = require('../src/platform')
      const { requestLocalControl } = require('../src/local-control-client')
      const root = await fs.mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : os.tmpdir(), 'odk-rctrl-'))
      const env = { ...process.env, XDG_RUNTIME_DIR: root, XDG_STATE_HOME: path.join(root, 'state'), ODK_CONFIG_DIR: path.join(root, 'config') }
      const platform = resolveShellHost({ env })
      const endpoint = platform.endpoint('renderer-plugin-control')
      const configFile = path.join(env.ODK_CONFIG_DIR, 'plugins.json')
      await fs.mkdir(env.ODK_CONFIG_DIR)
      const saved = JSON.stringify({ version: 1, plugins: {} })
      await fs.writeFile(configFile, saved)
      const { ipc, isClient, report, methods } = nativeClient('odk-renderer-control')
      let enabled = true
      let hold = false
      let nextSend
      const reply = (request, result) => report({ requestId: request.requestId, result })
      function send(_channel, request) {
        if (hold) { nextSend(request); return }
        if (request.command === 'inventory') reply(request, inventory)
        else {
          enabled = request.command === 'enable'
          reply(request, { ok: true, scope: 'shell-ui', pluginId: id, enabled, state: enabled ? 'running' : 'disabled' })
        }
      }
      const host = createPluginHost({ capabilities: { 'system.renderer-control': {
        ipc, isClient, send, endpoint, stateDir: platform.stateDir, timeoutMs: 1000,
      } } })
      t.after(async () => { await host.stop(); await fs.rm(root, { recursive: true, force: true }) })
      const pluginId = 'odk.system.renderer-control'
      const replacement = selected ? require('./fixtures/renderer-control-replacement').independentRendererControl() : null
      const plugins = createMainPlugins({ replacementPlugins: replacement ? [replacement] : [], onDefaults(defaults) {
        if (replacement) defaults.find(plugin => plugin.manifest.id === pluginId).create = () => { throw Error('default UI control executed') }
      } })
      const plugin = plugins.find(plugin => plugin.manifest.id === pluginId)
      if (replacement) assert.equal(plugin, replacement)
      host.register(plugin)
      await host.start()
      assert.equal(host.list()[0].manifest.version, selected ? '2.0.0' : '1.0.0')
      assert.equal(host.list()[0].state, 'running')
      assert.equal(methods.size, 1)
      const request = command => requestLocalControl({ endpoint, request: command })
      const { v, id: requestId, ...publicInventory } = await request({ command: 'inventory' })
      assert.equal(v, 1)
      assert.ok(requestId)
      assert.deepEqual(publicInventory, inventory)
      for (const command of ['disable', 'enable']) {
        const result = JSON.parse((await run(process.execPath, [path.join(__dirname, '../scripts/odk-plugin-cli.js'), command, id, '--runtime'], { env })).stdout)
        assert.equal(result.scope, 'shell-ui')
        assert.equal(result.enabled, command === 'enable')
        assert.equal(result.state, command === 'enable' ? 'running' : 'disabled')
        assert.equal(await fs.readFile(configFile, 'utf8'), saved)
      }
      hold = true
      const arrived = new Promise(resolve => { nextSend = resolve })
      const pending = request({ command: 'inventory' }).then(value => value, () => null)
      const old = await arrived
      await host.setEnabled(pluginId, false)
      assert.notEqual((await pending)?.ok, true)
      assert.equal(methods.size, 0)
      await assert.rejects(fs.stat(endpoint), { code: 'ENOENT' })
      await host.setEnabled(pluginId, true)
      assert.equal(methods.size, 1)
      const resumedArrival = new Promise(resolve => { nextSend = resolve })
      const resumed = request({ command: 'inventory' })
      const current = await resumedArrival
      assert.notEqual(current.requestId, old.requestId)
      reply(old, { ...inventory, plugins: [{ pluginId: 'odk.tile.old', host: 'shell-ui' }] })
      reply(current, inventory)
      const { v: resumedVersion, id: resumedId, ...resumedInventory } = await resumed
      assert.equal(resumedVersion, 1)
      assert.ok(resumedId)
      assert.deepEqual(resumedInventory, inventory)
      assert.equal(enabled, true)
      assert.equal(await fs.readFile(configFile, 'utf8'), saved)
      await host.stop()
      assert.equal(methods.size, 0)
      await assert.rejects(fs.stat(endpoint), { code: 'ENOENT' })
    })

  test(`${selected ? 'selected' : 'default'} UI control channel rejects invalid tokens before dispatch`,
    { skip: require('./not-ported').posixOnlyReason('unix-socket') }, async t => {
      const { createPluginHost } = require('../src/plugin-host')
      const { requestLocalControl } = require('../src/local-control-client')
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-rctrl-auth-'))
      const endpoint = path.join(root, 'control.sock')
      const stateDir = path.join(root, 'state')
      const { ipc, isClient, report } = nativeClient('odk-renderer-control')
      let dispatches = 0
      function send(_channel, request) {
        dispatches++
        report({ requestId: request.requestId, result: receipt })
      }
      const host = createPluginHost({ capabilities: { 'system.renderer-control': {
        ipc, isClient, send, endpoint, stateDir, platform: 'win32',
      } } })
      t.after(async () => { await host.stop(); await fs.rm(root, { recursive: true, force: true }) })
      host.register(selected ? require('./fixtures/renderer-control-replacement').independentRendererControl()
        : require('../src/renderer-management').createRendererControlPlugin())
      await host.start()
      const wrong = path.join(root, 'wrong')
      await fs.writeFile(wrong, 'wrong')
      const options = { endpoint, platform: 'win32', request: { command: 'disable', pluginId: id } }
      await assert.rejects(requestLocalControl({ ...options, tokenFile: wrong }), /closed/)
      assert.equal(dispatches, 0)
      const { v, id: requestId, ...result } = await requestLocalControl({ ...options, tokenFile: path.join(stateDir, 'local-channel.token') })
      assert.equal(v, 1)
      assert.ok(requestId)
      assert.deepEqual(result, receipt)
      assert.equal(dispatches, 1)
    })
}

test('UI management accepts each correlated reply from its private client once', async () => {
  const f = fixture()
  const pending = f.control.dispatch({ command: 'disable', pluginId: id })
  const value = { requestId: f.sent[0].requestId, result: receipt }
  assert.equal(f.report(value, {}), false)
  assert.equal(f.report({ ...value, requestId: 'wrong' }), false)
  assert.equal(f.report(value), true)
  assert.equal(f.report(value), false)
  assert.deepEqual(await pending, receipt)
  f.control.close()
  assert.equal(f.methods.size, 0)
})

test('management validates inventory and rejects private or mismatched receipts', async () => {
  const f = fixture()
  let pending = f.control.dispatch({ command: 'inventory' })
  f.reply(inventory)
  assert.deepEqual(await pending, inventory)
  for (const invalid of [{ ...receipt, enabled: true }, { ...receipt, pluginId: 'odk.tile.other' }, { ...receipt, privateError: 'private' }]) {
    pending = f.control.dispatch({ command: 'disable', pluginId: id })
    f.reply(invalid)
    assert.match((await pending).error, /operation outcome unknown/)
  }
  pending = f.control.dispatch({ command: 'inventory' })
  f.reply({ ...inventory, plugins: [inventory.plugins[0], inventory.plugins[0]] })
  assert.equal((await pending).error, 'inventory-unavailable')
  f.control.close()
})

test('lost UI acknowledgments never certify success or replay a command', async () => {
  const command = { command: 'disable', pluginId: id }
  const f = fixture({ timeoutMs: 15 })
  assert.match((await f.control.dispatch(command)).error, /ui-timeout; operation outcome unknown/)
  assert.equal(f.reply(receipt), false)
  const requests = Array.from({ length: 32 }, () => f.control.dispatch(command))
  assert.equal((await f.control.dispatch(command)).error, 'runtime-busy')
  f.signal.abort()
  assert.ok((await Promise.all(requests)).every(result => /ui-stopped; operation outcome unknown/.test(result.error)))
  assert.match((await f.control.dispatch(command)).error, /ui-stopped/)
  assert.equal(f.sent.length, 33)
  assert.equal(f.methods.size, 0)
  const disconnected = fixture({ send() { throw Error('private host details') } })
  assert.equal((await disconnected.control.dispatch(command)).error, 'ui-send-failed; operation outcome unknown')
  disconnected.control.close()
})

test('invalid commands and script replacement never reach the native UI', async () => {
  const f = fixture()
  for (const request of [
    { command: 'inventory', pluginId: id },
    { command: 'disable', pluginId: id, enabled: true },
    { command: 'activate', pluginId: id },
    { command: 'restore-default', pluginId: id },
  ]) assert.equal((await f.control.dispatch(request)).error, 'invalid-command')
  assert.equal((await f.control.dispatch({ command: 'enable', pluginId: 'invalid' })).error, 'unknown-plugin')
  assert.equal(f.sent.length, 0)
  f.control.close()
})
