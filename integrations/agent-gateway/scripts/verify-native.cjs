#!/usr/bin/env node
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { randomUUID, createHash } = require('node:crypto')
const { startGatewayServer } = require('../src/server.cjs')
const { gatewayRequest } = require('../src/client.cjs')
const { readSettings, configuredProviders } = require('../src/daemon.cjs')

async function main() {
  if (!process.argv.includes('--real')) throw Error('Real native verification requires --real authorization')
  const agents = (process.argv.find(arg => arg.startsWith('--agents='))?.slice(9) || 'pi,codex,claude').split(',')
  const config = readSettings(process.env.ODK_AGENT_GATEWAY_CONFIG || path.join(os.homedir(), '.config', 'odk', 'agent-gateway.json'), {})
  const providers = configuredProviders(config.providers)
  if (agents.some(agent => !Object.hasOwn(providers, agent))) throw Error('Invalid native verification agents')
  const project = fs.realpathSync(process.cwd()), directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agw-'))
  const settings = ['.pi/agent/settings.json', '.pi/agent/models.json', '.pi/agent/auth.json', '.pi/agent/trust.json', '.codex/config.toml', '.codex/auth.json', '.claude/settings.json', '.claude.json', '.config/opencode/opencode.json', '.config/opencode/cli.json', '.local/share/opencode/auth.json']
  const fingerprints = () => Object.fromEntries(settings.map(name => { try { return [name, createHash('sha256').update(fs.readFileSync(path.join(os.homedir(), name))).digest('hex')] } catch { return [name, null] } }))
  const before = fingerprints(), receipts = []
  const server = await startGatewayServer({ stateDirectory: directory, providers: { ...providers, codex: { ...providers.codex, ephemeral: true }, claude: { ...providers.claude, ephemeral: true } }, inventory: { scan: async () => ({ sessions: [], providers: [] }) }, authorizeProject: candidate => candidate === project })
  const request = async payload => {
    const response = await gatewayRequest(payload, { stateDirectory: directory })
    if (!response.ok) throw Object.assign(Error(response.errorCode), { code: response.errorCode })
    return response
  }
  const until = async (sessionId, check) => {
    const deadline = Date.now() + 120000
    for (;;) {
      const { session } = await request({ command: 'status', sessionId })
      if (check(session)) return session
      if (['error', 'ended', 'interrupted'].includes(session.state) || Date.now() > deadline) throw Object.assign(Error('Native verification did not complete'), { code: session.errorCode || 'native_verification_incomplete' })
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  try {
    for (const agent of agents) {
      const sessionId = randomUUID(), started = Date.now()
      try {
        const firstText = 'Reply with exactly DESKOS_GATEWAY_FIRST. Do not use tools or change files.'
        const admission = await request({ command: 'start', agent, project, sessionId, text: firstText, mutationId: randomUUID() })
        assert.equal(admission.delivery, 'starting')
        let session = await until(sessionId, value => value.state === 'idle' && value.activity === 'DESKOS_GATEWAY_FIRST')
        const nativeId = session.nativeSessionId
        const reply = { command: 'prompt', sessionId, expectedRevision: session.revision, mutationId: randomUUID(), text: 'Reply with exactly DESKOS_GATEWAY_SECOND. Do not use tools or change files.' }
        assert.equal((await request(reply)).accepted, true)
        assert.equal((await request(reply)).accepted, true)
        session = await until(sessionId, value => value.state === 'idle' && value.activity === 'DESKOS_GATEWAY_SECOND')
        assert.equal(session.nativeSessionId, nativeId)
        const history = await request({ command: 'history', sessionId })
        assert.equal(history.events.filter(event => event.kind === 'user').length, 2)
        assert.deepEqual(history.events.filter(event => event.kind === 'assistant').map(event => event.text), ['DESKOS_GATEWAY_FIRST', 'DESKOS_GATEWAY_SECOND'])
        assert.equal(history.events.some(event => event.kind === 'tool'), false)
        await request({ command: 'prompt', sessionId, expectedRevision: session.revision, mutationId: randomUUID(), text: 'Without tools, write a detailed 3000-word explanation of merge sort.' })
        session = (await request({ command: 'status', sessionId })).session
        assert.ok(session.nativeTurnId)
        await request({ command: 'cancel', sessionId, expectedRevision: session.revision, nativeTurnId: session.nativeTurnId, mutationId: randomUUID() })
        session = await until(sessionId, value => value.state === 'idle' && value.lastTurnOutcome === 'cancelled')
        assert.equal(session.nativeSessionId, nativeId)
        await request({ command: 'end', sessionId, expectedRevision: session.revision, mutationId: randomUUID() })
        const ended = (await request({ command: 'status', sessionId })).session
        assert.equal(ended.capabilities.reply, false)
        receipts.push({ agent, ok: true, nativeSessionId: nativeId, replies: 2, duplicateMutationReplayed: false, cancelled: true, ended: true, milliseconds: Date.now() - started })
      } catch (error) { receipts.push({ agent, ok: false, code: error.code || error.name, milliseconds: Date.now() - started }) }
    }
  } finally {
    await server.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
  const after = fingerprints(), changedConfiguration = settings.filter(name => before[name] !== after[name])
  const receipt = { ok: receipts.every(value => value.ok) && changedConfiguration.length === 0, isolatedGateway: true, realNativeAgents: true, existingConversationsChanged: false, receipts, changedConfiguration }
  const output = process.argv.find(arg => arg.startsWith('--output='))?.slice(9)
  if (output) fs.writeFileSync(output, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600 })
  process.stdout.write(JSON.stringify(receipt) + '\n')
  if (!receipt.ok) process.exitCode = 1
}

if (require.main === module) main().catch(error => { process.stderr.write((error.code || error.name) + '\n'); process.exitCode = 1 })
