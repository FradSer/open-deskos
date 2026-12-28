'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { createNativePluginStore } = require('../src/native-plugin-store')
const { createNativePluginManager } = require('../src/native-plugin-manager')
const { readConfig } = require('../src/plugin-config')
const { loadNativeAppearancePlugins } = require('../src/native-plugin-loader')
const api = require('../src/appearance-plugins')

async function fixture(t, { code = false } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-native-appearance-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const source = path.join(root, 'source')
  await fs.mkdir(source)
  const original = api.createAppearancePlugins().find(plugin => plugin.manifest.id === 'odk.theme.pixel')
  const manifest = { ...original.manifest, version: '2.0.0', appearance: { theme: 'pixel', name: 'Pixel',
    tokens: { '--odk-primary': '#fafafa' }, faces: ['zpix'], extra: 'image-rendering:pixelated;' }, ...(code ? { entry: 'entry.js' } : {}) }
  await fs.writeFile(path.join(source, 'manifest.json'), JSON.stringify(manifest))
  if (code) await fs.writeFile(path.join(source, 'entry.js'), 'throw Error("UI code must not run")')
  const keys = crypto.generateKeyPairSync('ed25519')
  const keyring = new Map([['fixture', { publicKey: keys.publicKey, identities: ['odk.theme.pixel'], hosts: ['shell-ui'] }]])
  const files = []
  for (const name of code ? ['entry.js', 'manifest.json'] : ['manifest.json']) files.push({ path: name,
    sha256: crypto.createHash('sha256').update(await fs.readFile(path.join(source, name))).digest('hex') })
  const payload = { schemaVersion: 1, keyId: 'fixture', replace: true, files }
  await fs.writeFile(path.join(source, 'bundle.json'), JSON.stringify({ ...payload,
    signature: crypto.sign(null, Buffer.from('Open DeskOS native bundle v1\n' + JSON.stringify(payload)), keys.privateKey).toString('base64') }))
  const store = createNativePluginStore({ stateDir: path.join(root, 'state', 'odk', 'plugins', 'native'), keyring })
  const configPath = path.join(root, 'config', 'plugins.json')
  const manager = createNativePluginManager({ store, configPath })
  return { source, store, manager, configPath }
}

test('the service accepts a signed pixel palette without executable assets', async t => {
  const f = await fixture(t)
  await f.manager.install(f.source, { trust: true, grants: [] })
  const config = readConfig(f.configPath)
  const [selected] = await loadNativeAppearancePlugins(config, { store: f.store })
  assert.equal(selected.manifest.id, 'odk.theme.pixel')
  const pixel = api.selectAppearancePlugins([selected.manifest]).find(plugin => plugin.manifest.id === 'odk.theme.pixel')
  assert.equal(pixel.manifest.version, '2.0.0')
  assert.equal(pixel.appearance.tokens['--odk-primary'], '#fafafa')
  assert.deepEqual(await loadNativeAppearancePlugins(config, { store: f.store, disabled: ['odk.theme.pixel'] }), [])
})

test('a signed theme cannot load executable code in the native UI', async t => {
  const f = await fixture(t, { code: true })
  await assert.rejects(f.manager.install(f.source, { trust: true, grants: [] }), /appearance/)
  assert.deepEqual(readConfig(f.configPath).plugins, {})
})
