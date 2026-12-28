'use strict'

const path = require('node:path')
const { shellLayout, isPackagedIntegration } = require('./shell-layout')

function loadGatewayModule(name = 'client.cjs') {
  if (!['client.cjs', 'snapshot-cli.cjs'].includes(name)) throw Error('Unknown gateway module')
  const shell = path.resolve(__dirname, '..')
  const packaged = shellLayout(shell) === 'release'
  const roots = packaged ? [shell] : [path.resolve(shell, '../..'), shell]
  for (const root of roots) {
    let entry
    try { entry = require.resolve(path.join(root, 'integrations', 'agent-gateway', 'src', name)) } catch (error) { if (error.code === 'MODULE_NOT_FOUND') continue; throw error }
    if (!packaged || isPackagedIntegration(shell, entry)) return require(entry)
  }
  throw Error('Agent gateway client unavailable')
}

function sessionSnapshot(sessions, options = {}) {
  return loadGatewayModule().sessionSnapshot(sessions, options)
}

async function scanAgentSessions({ env = process.env, signal } = {}) {
  try {
    const reply = await loadGatewayModule().gatewayRequest({ command: 'list' }, { env, signal })
    if (!reply.ok || !Array.isArray(reply.sessions)) throw Error('Unavailable gateway inventory')
    return sessionSnapshot(reply.sessions, reply)
  } catch { return { ok: false, reason: 'agent-gateway-unavailable', error: 'Mac agent gateway is unavailable.', scannedAt: null, summary: null, sessions: [], workspaces: [] } }
}

async function readAgentSessionEvents({ sessionId, cwd, signal, env = process.env }) {
  try {
    const client = loadGatewayModule(), status = await client.gatewayRequest({ command: 'status', sessionId }, { env, signal })
    if (!status.ok || status.session?.cwd !== cwd) return { ok: false, reason: 'session_identity_unavailable' }
    const result = await client.gatewayRequest({ command: 'history', sessionId }, { env, signal })
    return result.ok ? { ...result, sessionId, cwd } : { ok: false, reason: 'session-log-missing' }
  } catch { return { ok: false, reason: 'agent-gateway-unavailable' } }
}

module.exports = { scanAgentSessions, readAgentSessionEvents, sessionSnapshot, loadGatewayModule }
