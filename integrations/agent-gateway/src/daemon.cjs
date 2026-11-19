#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { startGatewayServer } = require('./server.cjs')
const { createSessionInventory } = require('./readers.cjs')
const { createDeskReporter } = require('./reporter.cjs')
const { validStateEnvironment } = require('./config-protection.cjs')
const { validateClaudeApi } = require('./claude-api.cjs')

function readSettings(file, fallback) {
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > 256 * 1024 || process.getuid && stat.uid !== process.getuid() || stat.mode & 0o022) throw Error('Invalid gateway settings ownership')
    return JSON.parse(fs.readFileSync(fd, 'utf8'))
  } catch (error) { if (error.code === 'ENOENT') return fallback; throw error }
  finally { if (fd !== undefined) fs.closeSync(fd) }
}

function configuredProviders(additional) {
  const providers = { pi: {}, codex: {}, claude: {}, ...additional }
  for (const [name, provider] of Object.entries(providers)) {
    if (provider?.api !== undefined) {
      if (name !== 'claude' || provider.protocol === 'acp') throw Error('Invalid native provider settings')
      validateClaudeApi(provider.api)
    }
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(name) || !provider || typeof provider !== 'object'
      || !['pi', 'codex', 'claude'].includes(name) && provider.protocol !== 'acp'
      || provider.command !== undefined && (typeof provider.command !== 'string' || !path.isAbsolute(provider.command))
      || provider.args !== undefined && (!Array.isArray(provider.args) || !provider.args.every(arg => typeof arg === 'string' && !arg.includes('\0')))
      || provider.readOnlyPaths!==undefined && (!Array.isArray(provider.readOnlyPaths) || provider.readOnlyPaths.length>32 || !provider.readOnlyPaths.every(file=>typeof file==='string'&&path.isAbsolute(file)&&!/[\x00-\x1f]/.test(file)))
      || provider.stateEnvironment!==undefined && !validStateEnvironment(provider.stateEnvironment)
      || Object.keys(provider).some(key => !['protocol', 'command', 'args','readOnlyPaths','stateEnvironment','api'].includes(key))) throw Error('Invalid native provider settings')
  }
  return providers
}

async function startDaemon({ env = process.env, home = os.homedir(), ...options } = {}) {
  const config = readSettings(env.ODK_AGENT_GATEWAY_CONFIG || path.join(home, '.config', 'odk', 'agent-gateway.json'), {})
  const roots = config.roots || [path.join(home, 'Developer'), path.join(home, 'Documents')]
  if (!Array.isArray(roots) || !roots.length || !roots.every(root => typeof root === 'string' && path.isAbsolute(root) && !/[\x00-\x1f]/.test(root))) throw Error('Invalid gateway project roots')
  const canonicalRoots = roots.filter(root => fs.existsSync(root)).map(root => fs.realpathSync(root))
  const providers = configuredProviders(config.providers)
  const server = await startGatewayServer({ ...options, env, home, providers,
    inventory: createSessionInventory({ env, home, maxSessions: 48, perProvider: 16 }),
    authorizeProject: project => canonicalRoots.some(root => project === root || project.startsWith(root + path.sep)),
    onDiagnostic: event => process.stderr.write(JSON.stringify({ event: 'agent_gateway_native', ...event }) + '\n') })
  const settings = readSettings(env.ODK_AGENT_GATEWAY_DESKS || path.join(home, '.config', 'odk', 'desks.json'), { desks: [] })
  if (!Array.isArray(settings.desks) || settings.desks.length > 16 || !settings.desks.every(desk => typeof desk.address === 'string' && typeof desk.token === 'string' && desk.token.length <= 4096 && typeof desk.machine === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/.test(desk.machine))) { await server.close(); throw Error('Invalid desk reporting settings') }
  const reporter = createDeskReporter({ gateway: server.gateway, desks: settings.desks, onState: event => process.stderr.write(JSON.stringify({ event: 'agent_gateway_report', ...event }) + '\n') })
  reporter.start()
  return { ...server, async close() { await reporter.close(); await server.close() } }
}

if (require.main === module) startDaemon().then(server => {
  let stopping = false
  const stop = () => { if (stopping) return; stopping = true; void server.close().then(() => { process.exitCode = 0 }, () => { process.exitCode = 1 }) }
  process.once('SIGTERM', stop); process.once('SIGINT', stop)
  process.stderr.write(JSON.stringify({ event: 'agent_gateway_ready', protocol: 1 }) + '\n')
}).catch(() => { process.stderr.write('Agent gateway startup failed\n'); process.exitCode = 1 })

module.exports = { startDaemon, readSettings, configuredProviders }
