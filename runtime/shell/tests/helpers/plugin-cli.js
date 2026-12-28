'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { createUserAppStore } = require('../../src/user-app-store')
const { createUserAppControl, listenUserAppControl } = require('../../src/user-app-control')
const { createPluginHost } = require('../../src/plugin-host')
const { createDiagnosticsPlugin } = require('../../src/plugin-diagnostics')
const { resolveShellHost } = require('../../src/platform')
const run = promisify(execFile)
const cli = path.join(__dirname, '../../scripts/odk-plugin-cli.js')

async function pluginCli(t, verify) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'odk-cli-manage-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const env = { ...process.env, XDG_RUNTIME_DIR: root, XDG_STATE_HOME: root, ODK_CONFIG_DIR: path.join(root, 'config') }
  const host = resolveShellHost({ env })
  const workspace = path.join(root, 'workspace')
  const folder = path.join(workspace, 'apps/notes')
  await fs.mkdir(folder, { recursive: true })
  async function draft(version) {
    await fs.writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ schemaVersion: 1, id: 'notes', name: 'Notes', version, kind: 'app' }))
    await fs.writeFile(path.join(folder, 'index.html'), `<p>${version}</p>`)
  }
  await draft('1')
  let accepted = true
  const store = createUserAppStore({ workspace, stateDir: path.join(root, 'catalog'), verify: bundle => accepted && (verify ? verify(bundle) : true) })
  const server = await listenUserAppControl({ socketPath: host.endpoint('user-app-control'), control: createUserAppControl(store) })
  t.after(() => server.close())
  const plugins = createPluginHost({ capabilities: { 'plugin.diagnostics': { endpoint: host.endpoint('plugin-diagnostics'), stateDir: host.stateDir, snapshot: () => plugins.list() } } })
  plugins.register(createDiagnosticsPlugin())
  await plugins.start()
  t.after(() => plugins.stop())
  return { store, draft, folder, root, rejectVerification: () => { accepted = false }, command: (...args) => run(process.execPath, [cli, ...args], { env }) }
}

module.exports = { pluginCli, cli, run }
