import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFile, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runWindowsProbe, windowsDeploymentQuery } from './helpers/windows-native-probe.mjs'

const expected = { macHost: 'fixture-mac', helper: '/opt/native package/session-control', root: '/private/tmp/approved project' }
const preflight = { ...expected, command: 'preflight' }
const target = { id: 'mac', name: 'Fixture', host: expected.macHost, executable: expected.helper, roots: [expected.root], endpointKind: 'current_session' }
const session = { project: expected.root + '/windows-native-aB12Ce', taskId: randomUUID() }

test('PowerShell discovery handles quoted launcher paths and refuses duplicate or stopped fixtures', t => {
  const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
  const mocks = String.raw`
$root = 'D:\Test Host\本地'
$action = @{ WorkingDirectory = $root }
function Get-ScheduledTask($TaskName, $TaskPath) {
  if ($TaskPath -ne '\' -or $TaskName -notin 'OdkDesk','OdkPersonalAgent') { throw 'Unexpected task' }
  @{ Actions = @($action); State = $state }
}
function Get-CimInstance($ClassName, $Filter) {
  if ($ClassName -ne 'Win32_Process' -or $Filter -notlike '*display-client.mjs*') { throw 'Unexpected query' }
  for ($i = 0; $i -lt $count; $i++) {
    @{ CommandLine = '"C:\Program Files\nodejs\node.exe" "' + $root + '\scripts\..\integrations\personal-agent\src\display-client.mjs"' }
  }
}
`
  function query(state, count) {
    const source = mocks + "\n$state = '" + state + "'\n$count = " + count + '\n' + windowsDeploymentQuery
    return spawnSync(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')],
      { encoding: 'utf8', timeout: 15000, windowsHide: true, env: { ...process.env, POWERSHELL_TELEMETRY_OPTOUT: '1', POWERSHELL_UPDATECHECK: 'Off' } })
  }
  const ready = query('Running', 1)
  if (process.platform !== 'win32' && ready.error?.code === 'ENOENT') return t.skip('PowerShell is unavailable')
  assert.equal(ready.status, 0, ready.stderr)
  const root = String.raw`D:\Test Host\本地`
  assert.deepEqual(JSON.parse(ready.stdout), { deskRoot: root, agentRoot: root,
    displayEntry: root + String.raw`\scripts\..\integrations\personal-agent\src\display-client.mjs` })
  for (const [state, count] of [['Ready', 1], ['Running', 0], ['Running', 2]]) {
    const refused = query(state, count)
    assert.equal(refused.status, 1, refused.stderr)
    assert.equal(refused.stdout, '')
  }
})

async function setup(t, { changeTargetOnReload = false } = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'odk windows fixture-')))
  const previous = process.env.ODK_TASK_TARGETS_FILE
  const config = join(dir, 'targets.json')
  process.env.ODK_TASK_TARGETS_FILE = config
  t.after(async () => {
    if (previous === undefined) delete process.env.ODK_TASK_TARGETS_FILE
    else process.env.ODK_TASK_TARGETS_FILE = previous
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  const setTarget = value => writeFile(config, JSON.stringify({ targets: [value] }))
  await setTarget(target)
  const inventory = join(dir, 'inventory.json')
  const setInventory = data => writeFile(inventory, JSON.stringify({ ok: true, tasks: [session],
    incomplete: false, truncated: false, unavailable: 0, ...data }))
  await setInventory({})
  const trace = join(dir, 'trace')
  await writeFile(trace, '')
  const calls = () => readFile(trace, 'utf8')
  async function release(id) {
    const root = join(dir, id)
    const src = join(root, 'integrations', 'personal-agent', 'src')
    const displayEntry = join(src, 'display-client.mjs')
    await mkdir(src, { recursive: true })
    await writeFile(join(root, 'package.json'), '{}')
    await writeFile(join(root, 'release.json'), JSON.stringify({ schemaVersion: 1, id, sourceRevision: 'a'.repeat(40) }))
    await writeFile(displayEntry, 'throw Error("The probe must not start the display")')
    for (const file of ['task-client.mjs', 'ssh-environment.mjs']) {
      await copyFile(new URL('../src/' + file, import.meta.url), join(src, file))
    }
    await writeFile(join(src, 'capabilities.mjs'), [
      'import { appendFile, readFile } from "node:fs/promises"',
      'import { loadTargets } from "./task-client.mjs"',
      'let loaded = false',
      'export async function loadCapabilities() {',
      changeTargetOnReload ? '  if (loaded) await appendFile(process.env.ODK_TASK_TARGETS_FILE, " ")' : '',
      '  loaded = true',
      '  const targets = await loadTargets()',
      '  return ["coding_targets","coding_tasks_list","coding_task_prompt","coding_task_status"].map(name => ({name, execute: async (_, params) => {',
      '    await appendFile(' + JSON.stringify(trace) + ', "' + id + ' " + name + "\\n")',
      '    if (name === "coding_targets") return { structuredContent: { targets } }',
      '    if (name === "coding_tasks_list") return { structuredContent: JSON.parse(await readFile(' + JSON.stringify(inventory) + ')) }',
      '    return { structuredContent: { ok: true, task: params } }',
      '  }}))',
      '}',
    ].join('\n'))
    return { deskRoot: root, agentRoot: root, displayEntry }
  }
  const active = await release('active')
  const other = await release('zzz-newer-backup')
  const inspect = () => active
  async function prompt() {
    const { fingerprint } = await runWindowsProbe(preflight, inspect)
    return { ...expected, ...session, command: 'prompt', prompt: 'fixture only', streamingBehavior: 'followUp', fingerprint }
  }
  return { active, other, inspect, calls, setTarget, setInventory, prompt }
}

test('the installed tools follow the running release, independent of directory order and machine paths', async t => {
  const { active, inspect, calls, prompt } = await setup(t)
  const result = await runWindowsProbe(preflight, inspect)
  assert.equal(result.releaseId, 'active')
  assert.equal(result.sourceRevision, 'a'.repeat(40))
  assert.match(result.fingerprint, /^[a-f0-9]{64}$/)
  assert.ok(!JSON.stringify(result).includes(active.agentRoot))
  const request = await prompt()
  const reply = await runWindowsProbe(request, inspect)
  assert.deepEqual(reply.task, { target: 'mac', ...session, prompt: request.prompt, streamingBehavior: 'followUp' })
  await runWindowsProbe({ ...request, command: 'status' }, inspect)
  const trace = await calls()
  assert.doesNotMatch(trace, /backup/)
  assert.equal(trace.match(/coding_task_prompt/g)?.length, 1)
  assert.equal(trace.match(/coding_task_status/g)?.length, 1)
})

test('task and process disagreement, missing metadata and mismatched release IDs fail before tool use', async t => {
  const { active, other, calls } = await setup(t)
  for (const key of ['deskRoot', 'agentRoot', 'displayEntry']) {
    for (const value of [undefined, 'relative', other[key]]) {
      await assert.rejects(runWindowsProbe(preflight, () => ({ ...active, [key]: value })))
    }
  }
  const metadata = join(active.deskRoot, 'release.json')
  for (const value of [{ id: 'active' }, { schemaVersion: 1, id: 'stale' },
    { schemaVersion: 1, id: 'active', sourceRevision: 'stale' }, { schemaVersion: 1, id: 'active', sourceRevision: ['a'.repeat(40)] }]) {
    await writeFile(metadata, JSON.stringify(value))
    await assert.rejects(runWindowsProbe(preflight, () => active))
  }
  await rm(metadata)
  await assert.rejects(runWindowsProbe(preflight, () => active))
  assert.equal(await calls(), '')
})

test('a linked source tree cannot borrow coding tools from another installation', async t => {
  const { active, other, inspect, calls } = await setup(t)
  const integration = join(active.deskRoot, 'integrations')
  await rm(integration, { recursive: true })
  await symlink(join(other.deskRoot, 'integrations'), integration, 'junction')
  await assert.rejects(runWindowsProbe(preflight, inspect))
  assert.equal(await calls(), '')
})

test('preflight refuses a transport module linked to a previous release', async t => {
  const { active, other, inspect, calls } = await setup(t)
  const transport = root => join(root, 'integrations', 'personal-agent', 'src', 'ssh-environment.mjs')
  await rm(transport(active.deskRoot))
  try {
    await symlink(transport(other.deskRoot), transport(active.deskRoot), 'file')
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('File links require Windows developer mode')
    throw error
  }
  await assert.rejects(runWindowsProbe(preflight, inspect), /link/)
  assert.equal(await calls(), '')
})

test('the probe tracks transport code and nested modules but ignores documentation', async t => {
  const { active, inspect, prompt, calls } = await setup(t)
  const src = join(active.deskRoot, 'integrations', 'personal-agent', 'src')
  const nested = join(src, 'transport')
  await mkdir(nested)
  const module = join(nested, 'client.mjs')
  await writeFile(module, '// transport')
  const request = await prompt()
  await writeFile(join(nested, 'README.md'), 'Notes')
  assert.equal((await runWindowsProbe(preflight, inspect)).fingerprint, request.fingerprint)
  await appendFile(join(src, 'ssh-environment.mjs'), '\n// updated environment')
  await assert.rejects(runWindowsProbe(request, inspect), /changed/)
  const updated = await prompt()
  await appendFile(module, '\n// updated transport')
  await assert.rejects(runWindowsProbe(updated, inspect), /changed/)
  assert.doesNotMatch(await calls(), /coding_tasks_list|coding_task_prompt/)
})

test('the probe refuses a changed release before and during the list operation, without a retry', async t => {
  const { active, other, inspect, prompt, calls } = await setup(t)
  const request = await prompt()
  await assert.rejects(runWindowsProbe(request, () => other), /changed/)
  let reads = 0
  await assert.rejects(runWindowsProbe(request, () => ++reads === 1 ? active : other), /changed/)
  await appendFile(join(active.deskRoot, 'integrations', 'personal-agent', 'src', 'capabilities.mjs'), '\n// changed')
  await assert.rejects(runWindowsProbe(request, inspect), /changed/)
  assert.doesNotMatch(await calls(), /backup|coding_task_prompt/)
})

test('only the configured Mac native endpoint and the approved project can pass preflight', async t => {
  const { inspect, setTarget, calls, prompt } = await setup(t)
  const request = await prompt()
  await setTarget({ ...target, roots: [...target.roots, '/another'] })
  await assert.rejects(runWindowsProbe(request, inspect), /changed/)
  for (const change of [{ id: 'other' }, { host: 'other' }, { executable: '/old/session-control' }, { roots: ['/other'] }, { endpointKind: 'agent_gateway' }]) {
    await setTarget({ ...target, ...change })
    await assert.rejects(runWindowsProbe(preflight, inspect))
  }
  delete process.env.ODK_TASK_TARGETS_FILE
  await assert.rejects(runWindowsProbe(preflight, inspect), /ODK_TASK_TARGETS_FILE/)
  assert.doesNotMatch(await calls(), /coding_task_prompt/)
})

test('a changed target during tool loading stops before the first inventory request', async t => {
  const { inspect, calls, prompt } = await setup(t, { changeTargetOnReload: true })
  const request = await prompt()
  await assert.rejects(runWindowsProbe(request, inspect), /changed/)
  assert.doesNotMatch(await calls(), /coding_tasks_list|coding_task_prompt/)
})

test('a disposable project and a unique complete identity are mandatory for mutations', async t => {
  const { inspect, prompt, setInventory, calls } = await setup(t)
  const request = await prompt()
  for (const project of [session.project + '/x', expected.root + '/windows-native-../other', expected.root + '/old', '/elsewhere/windows-native-aB12Ce']) {
    await setInventory({ tasks: [{ ...session, project }] })
    await assert.rejects(runWindowsProbe({ ...request, project }, inspect))
  }
  for (const change of [{ tasks: [] }, { tasks: [session, session] }, { tasks: [{ ...session, taskId: randomUUID() }] },
    { tasks: [{ ...session, project: expected.root }] }, { incomplete: true }, { unavailable: 1 }, { truncated: true }, { ok: false },
    { incomplete: undefined }, { unavailable: undefined }, { truncated: undefined }]) {
    await setInventory(change)
    await assert.rejects(runWindowsProbe(request, inspect))
  }
  assert.doesNotMatch(await calls(), /coding_task_prompt/)
})
