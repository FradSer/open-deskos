import { externalPiSession } from './helpers/external-pi.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DefaultResourceLoader, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import { sshEnvironment } from '../src/ssh-environment.mjs'
import { taskCommand } from '../src/task-client.mjs'
import { checkedNativeAcceptancePaths, checkedSessionControl, isNativeFixtureProject } from './helpers/native-acceptance-paths.mjs'
import { cleanupAcceptance } from './helpers/real-acceptance-support.mjs'
import { assistant, until } from './helpers/pi-fixture.mjs'
import { isolateAgentDirectory } from './helpers/agent-directory.mjs'
import { observeAcceptanceFrame } from './helpers/acceptance-frame.mjs'

// Explicit opt-in only. Installed Windows tools and OpenSSH carry requests to a
// new isolated native Mac Pi. No provider, microphone, service or config writes.
const enabled = process.env.ODK_NATIVE_WINDOWS_ACCEPTANCE === '1'
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

async function windowsRequest(destination, request) {
  const acceptanceId = randomUUID()
  const probe = await readFile(new URL('./helpers/windows-native-probe.mjs', import.meta.url), 'utf8')
  const script = probe + `
const request = ${JSON.stringify({ ...request, acceptanceId })}
const frame = { version: 1, acceptanceId: request.acceptanceId, command: request.command }
try { frame.result = await runWindowsProbe(request) }
catch { frame.error = 'Windows acceptance failed' }
process.stdout.write(JSON.stringify(frame) + '\\n')
`
  const child = spawn('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=8',
    '-o', 'LogLevel=ERROR', '--', destination, 'node', '--input-type=module', '-'], { env: sshEnvironment(), stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdin.on('error', () => {})
  child.stderr.resume()
  const response = observeAcceptanceFrame(child, { acceptanceId, validate: frame => {
    assert.equal(frame.version, 1)
    assert.equal(frame.command, request.command)
    if (frame.error) throw Error('Windows ' + request.command + ' failed. Check the active release and Mac target. Do not replay.')
    if (request.command === 'preflight') {
      assert.equal(frame.result.ok, true)
      assert.equal(frame.result.platform, 'win32')
      assert.ok(frame.result.releaseId)
      assert.match(frame.result.fingerprint, /^[a-f0-9]{64}$/)
      return
    }
    assert.equal(frame.result.version, 1)
    assert.equal(frame.result.ok, true)
    assert.match(frame.result.requestId, uuid)
    assert.equal(frame.result.task.taskId, request.taskId)
    assert.equal(frame.result.task.project, request.project)
  } })
  child.stdin.end(script)
  return await response
}

test('OPTIONAL installed Windows coding tools continue an isolated original Mac Pi', {
  timeout: 180_000,
  skip: !enabled ? 'Set ODK_NATIVE_WINDOWS_ACCEPTANCE=1 for authorized disposable Windows SSH acceptance' : process.platform !== 'darwin' ? 'This acceptance requires the configured Mac target host' : false,
}, async t => {
  // All deployment/configuration and ownership checks precede fixture writes.
  const { packageDir, root, runtimeDir } = await checkedNativeAcceptancePaths()
  const helper = await checkedSessionControl(packageDir)
  assert.ok(Buffer.byteLength(join(runtimeDir, `${'0'.repeat(36)}.sock`)) < 104)
  const destination = process.env.ODK_NATIVE_WINDOWS_HOST
  const macHost = process.env.ODK_NATIVE_MAC_HOST
  assert.ok(destination && macHost, 'Set ODK_NATIVE_WINDOWS_HOST and ODK_NATIVE_MAC_HOST to authorized SSH destinations')
  // Use the same host validation as the installed task client.
  taskCommand(helper, destination)
  taskCommand(helper, macHost)
  const expected = { root, helper, macHost }
  const { releaseId, sourceRevision, fingerprint } = await windowsRequest(destination, { command: 'preflight', ...expected })
  const project = await mkdtemp(join(root, 'windows-native-'))
  let worker
  const releases = []
  const savedEnv = new Map()
  t.after(async () => {
    for (const release of releases) release()
    const failures = await cleanupAcceptance([
      { name: 'abort', run: () => worker?.session.abort() },
      { name: 'endpoint', run: () => worker?.session.extensionRunner.emit({ type: 'session_shutdown', reason: 'exit' }) },
      { name: 'dispose', run: () => worker?.session.dispose() },
      { name: 'environment', run: () => {
        for (const [key, value] of savedEnv) { if (value === undefined) delete process.env[key]; else process.env[key] = value }
      } },
      { name: 'project', run: () => rm(project, { recursive: true, force: true }) },
    ])
    assert.deepEqual(failures, [])
  })
  assert.ok(isNativeFixtureProject(project, 'windows-native-'))
  const agentDir = await isolateAgentDirectory(t, project)
  const desks = join(project, 'desks.json')
  await writeFile(desks, JSON.stringify({ desks: [] }))
  const changes = { ODK_SESSION_HOST_SOCKET: runtimeDir, ODK_LINK_DESKS_FILE: desks, PI_DIRECTORY_SESSIONS_DIR: join(project, 'registry'),
    ODK_LINK_ADDRESS: '', ODK_LINK_TOKEN: '', ODK_LINK_CONTROL_TOKEN: '' }
  for (const [key, value] of Object.entries(changes)) { savedEnv.set(key, process.env[key]); process.env[key] = value }
  const { default: extension } = await import(pathToFileURL(join(packageDir, 'index.ts')).href)
  const loader = new DefaultResourceLoader({ cwd: project, agentDir, noExtensions: true, noSkills: true, noPromptTemplates: true,
    settingsManager: SettingsManager.inMemory({ packages: [] }), extensionFactories: [extension], agentsFilesOverride: () => ({ agentsFiles: [] }),
    systemPromptOverride: () => 'Offline disposable Windows transport acceptance.' })
  await loader.reload()
  let activeGate, activeEntered
  const prompts = {
    idle: '继续原来的任务，把 idle-marker.txt 写成 idle-delivered。',
    followUp: '继续原来的任务，把 followUp-marker.txt 写成 followUp-delivered，下一轮执行。',
    steer: '继续原来的任务，把 steer-marker.txt 写成 steer-delivered。',
  }
  worker = await externalPiSession({ cwd: project, agentDir, resourceLoader: loader, tools: ['write'],
    sessionManager: SessionManager.create(project, join(project, 'sessions')) }, async context => {
    const user = context.messages.filter(message => message.role === 'user').at(-1)
    const text = typeof user?.content === 'string' ? user.content : user?.content?.map(part => part.text || '').join('')
    if (text?.startsWith('hold:')) { activeEntered(); await activeGate; return assistant('Held turn finished.') }
    if (context.messages.at(-1)?.role === 'toolResult') return assistant('Fixture marker written in the original session.')
    const mode = Object.keys(prompts).find(mode => prompts[mode] === text)
    return mode ? assistant([{ type: 'toolCall', id: `write-${mode}`, name: 'write', arguments: { path: `${mode}-marker.txt`, content: `${mode}-delivered` } }], 'toolUse') : assistant('Original session ready.')
  })
  worker.session.setActiveToolsByName(['write'])
  await worker.session.prompt('Initialize only this disposable task.')
  const sessionId = worker.session.sessionManager.getSessionId(), sessionFile = worker.session.sessionManager.getSessionFile()
  assert.match(sessionId, uuid)
  const fixture = { ...expected, fingerprint, project, taskId: sessionId }
  await access(join(runtimeDir, `${sessionId}.json`))
  const receipts = []
  for (const mode of ['idle', 'followUp', 'steer']) {
    let pending, release
    if (mode !== 'idle') {
      activeGate = new Promise(resolve => { release = resolve; releases.push(resolve) })
      const entered = new Promise(resolve => { activeEntered = resolve })
      pending = worker.session.prompt(`hold:${mode}`)
      // Cleanup may abort this turn after a transport failure. Attach a rejection
      // observer immediately; the later await still preserves its failure.
      pending.catch(() => {})
      await entered
    }
    const receipt = await windowsRequest(destination, { command: 'prompt', ...fixture, prompt: prompts[mode], ...(mode === 'followUp' ? { streamingBehavior: 'followUp' } : {}) })
    receipts.push(receipt)
    assert.equal(receipt.task.taskId, sessionId); assert.equal(receipt.task.project, project)
    assert.equal(receipt.submitted, true); assert.equal(receipt.accepted, false); assert.equal(receipt.delivery, 'unknown')
    assert.equal(receipt.retry, 'never'); assert.equal(receipt.reconciliation, 'session_execution_only')
    if (mode !== 'idle') { await assert.rejects(access(join(project, `${mode}-marker.txt`)), { code: 'ENOENT' }); release(); await pending }
    await until(async () => { try { return await readFile(join(project, `${mode}-marker.txt`), 'utf8') === `${mode}-delivered` } catch { return false } }, `${mode} marker missing; do not resend`)
    await until(() => !worker.session.isStreaming, `${mode} turn did not settle`)
  }
  assert.equal(worker.session.sessionManager.getSessionId(), sessionId); assert.equal(worker.session.sessionManager.getSessionFile(), sessionFile)
  const messages = (await readFile(sessionFile, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(entry => entry.type === 'message')
  const userMessages = messages.filter(entry => entry.message.role === 'user').map(({ message: { content } }) =>
    typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n'))
  for (const prompt of Object.values(prompts)) assert.equal(userMessages.filter(text => text === prompt).length, 1)
  const status = await windowsRequest(destination, { command: 'status', ...fixture })
  const mutationIds = receipts.map(receipt => receipt.mutationId)
  assert.equal(new Set(mutationIds).size, 3)
  for (const mutationId of mutationIds) {
    assert.match(mutationId, uuid)
    assert.ok(status.task.deliveries.some(delivery => delivery.mutationId === mutationId && delivery.submitted && delivery.state === 'unknown'))
  }
  assert.equal(status.task.prompt, prompts.steer); assert.equal(status.task.activity, 'idle')
  assert.equal(status.task.response, 'Fixture marker written in the original session.')
  t.diagnostic(JSON.stringify({ evidence: 'windows-openssh-original-native-pi', releaseId, sourceRevision, model: 'offline-scripted', realProvider: false,
    microphone: false, identityPreserved: true, exactPersistedPrompts: 3, markerWrites: 3, receipts: 'submitted-unknown', mutations: mutationIds.length, replacementStarts: 0 }))
})
