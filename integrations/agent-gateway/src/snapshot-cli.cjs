#!/usr/bin/env node
'use strict'

const path = require('node:path')
const { gatewayRequest, sessionSnapshot } = require('./client.cjs')
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"

function parseCollectorRequest({ args = [], originalCommand = '', node = process.execPath, collector = path.resolve(__filename) } = {}) {
  if (originalCommand) {
    if (args.length) throw Error('Invalid collector request')
    const prefixes = [quote(node) + ' ' + quote(collector)]
    if (!/\s/.test(node + collector)) prefixes.push(node + ' ' + collector)
    const prefix = prefixes.find(value => originalCommand === value || originalCommand.startsWith(value + ' --events='))
    if (!prefix) throw Error('Invalid collector request')
    args = originalCommand === prefix ? [] : [originalCommand.slice(prefix.length + 1)]
  }
  if (!args.length) return null
  if (args.length !== 1 || !args[0].startsWith('--events=') || !UUID.test(args[0].slice(9))) throw Error('Invalid collector request')
  return args[0].slice(9).toLowerCase()
}

async function main(options = {}) {
  const sessionId = parseCollectorRequest({ args: process.argv.slice(2), originalCommand: process.env.SSH_ORIGINAL_COMMAND || '', ...options })
  if (!sessionId) {
    const reply = await gatewayRequest({ command: 'list' })
    if (!reply.ok) throw Error('Gateway inventory unavailable')
    return sessionSnapshot(reply.sessions, reply)
  }
  const status = await gatewayRequest({ command: 'status', sessionId })
  if (!status.ok || !status.session?.cwd) return { ok: false, reason: 'session_identity_unavailable' }
  const result = await gatewayRequest({ command: 'history', sessionId })
  return { ...result, sessionId, cwd: status.session.cwd }
}

if (require.main === module) main().then(result => process.stdout.write(JSON.stringify(result) + '\n')).catch(() => { process.stderr.write('Agent gateway collection failed\n'); process.exitCode = 1 })
module.exports = { main, parseCollectorRequest }
