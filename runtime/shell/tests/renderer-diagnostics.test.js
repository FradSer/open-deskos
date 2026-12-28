'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { nativeClient } = require('./helpers/native-client')
const { createPluginHost } = require('../src/plugin-host')
const { createMainPlugins } = require('../src/plugins/main-composition')
const { independentRendererDiagnostics } = require('./fixtures/renderer-diagnostics-replacement')
const { RENDERER_RUNTIME_PORT } = require('../src/renderer-diagnostics')

for (const selected of [false, true]) {
  function definition() {
    if (!selected) return require('../src/renderer-diagnostics').createRendererDiagnosticsPlugin()
    const replacement = independentRendererDiagnostics()
    const composition = createMainPlugins({ replacementPlugins: [replacement] })
    assert.equal(composition.find(plugin => plugin.manifest.id === replacement.manifest.id), replacement)
    return replacement
  }

  function fixture(options = {}) {
    const client = nativeClient('odk-plugin-runtime')
    const host = createPluginHost({ capabilities: { 'system.renderer-diagnostics': { ...client, timeoutMs: 1000, ...options } } })
    host.register(definition())
    const manifest = { schemaVersion: 1, id: 'odk.tile.fixture', name: 'Fixture', version: '1.0.0', kind: 'surface', host: 'shell-ui', provides: [], requires: [], permissions: [] }
    return { host, port: RENDERER_RUNTIME_PORT, manifest, ...client }
  }

  const label = selected ? 'selected' : 'default'
  test(`${label} UI diagnosis authenticates reports, correlates concurrent probes and removes private details`, async () => {
    const f = fixture()
    await f.host.start()
    const provider = f.host.get(f.port)
    const first = provider.snapshot()
    const second = provider.snapshot()
    const item = { manifest: f.manifest, state: 'failed', enabled: true, error: 'private text' }
    const report = { requestId: f.sent[0].requestId, plugins: [item] }
    assert.equal(f.report(report, {}), false)
    assert.equal(f.report({ ...report, requestId: 'wrong' }), false)
    assert.equal(f.report({ requestId: f.sent[1].requestId, plugins: [{ ...item, state: 'running' }] }), true)
    assert.equal(f.report(report), true)
    assert.equal(f.report(report), false)
    const [result] = await first
    assert.equal(result.state, 'available')
    assert.equal(result.instance, 'shell')
    assert.equal(result.plugins[0].state, 'failed')
    assert.equal(Object.hasOwn(result.plugins[0], 'error'), false)
    assert.equal((await second)[0].plugins[0].state, 'running')
    assert.equal(f.methods.size, 1)
    await f.host.stop()
    assert.equal(f.methods.size, 0)
  })

  test(`${label} UI diagnosis reports timeouts and ignores late replies`, async () => {
    const f = fixture({ timeoutMs: 15 })
    await f.host.start()
    const provider = f.host.get(f.port)
    assert.equal((await provider.snapshot())[0].reason, 'timeout')
    const pending = provider.snapshot()
    assert.equal(f.report({ requestId: f.sent[0].requestId }), false)
    await f.host.stop()
    assert.equal((await pending)[0].reason, 'stopped')
    assert.equal((await provider.snapshot())[0].reason, 'stopped')
    assert.equal(f.sent.length, 2)
  })

  test(`${label} UI diagnosis rejects invalid, duplicate and oversized reports`, async () => {
    const f = fixture()
    await f.host.start()
    const item = { manifest: f.manifest, state: 'running', enabled: true }
    for (const plugins of [
      [],
      [{ ...item, manifest: { ...f.manifest, host: 'shell-service' } }],
      [item, item],
      [{ ...item, error: 'x'.repeat(65536) }],
    ]) {
      const pending = f.host.get(f.port).snapshot()
      assert.equal(f.report({ requestId: f.sent.at(-1).requestId, plugins }), true)
      assert.equal((await pending)[0].reason, 'invalid-report')
    }
    await f.host.stop()
  })

  test(`${label} UI diagnosis bounds requests and cancels all pending probes`, async () => {
    const f = fixture()
    await f.host.start()
    const provider = f.host.get(f.port)
    const requests = Array.from({ length: 32 }, () => provider.snapshot())
    assert.equal((await provider.snapshot())[0].reason, 'busy')
    assert.equal(f.sent.length, 32)
    await f.host.stop()
    assert.ok((await Promise.all(requests)).every(result => result[0].reason === 'stopped'))
  })
}
