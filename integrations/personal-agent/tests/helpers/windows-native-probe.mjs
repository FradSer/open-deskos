// Sent on stdin to the Windows Node process. Keep imports here limited to built-ins.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, posix, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

// Match the task working directories and the exact Node invocation in windows-personal-agent.ps1.
// Never select an installation by directory order or return process command lines.
export const windowsDeploymentQuery = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function Get-TaskRoot([string]$name) {
  $tasks = @(Get-ScheduledTask -TaskName $name -TaskPath '\')
  if ($tasks.Count -ne 1 -or $tasks[0].Actions.Count -ne 1 -or $tasks[0].State -ne 'Running') {
    throw 'Expected one running task with one action'
  }
  $tasks[0].Actions[0].WorkingDirectory
}
$desk = Get-TaskRoot 'OdkDesk'
$agent = Get-TaskRoot 'OdkPersonalAgent'
$displays = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe' AND CommandLine LIKE '%display-client.mjs%'" | ForEach-Object {
  if ($_.CommandLine -match '^\s*(?:"[^"]+"|\S+)\s+"?([^"]*?\\display-client\.mjs)"?\s*$') { $Matches[1] }
})
if ($displays.Count -ne 1) { throw 'Expected one running display' }
@{deskRoot=$desk;agentRoot=$agent;displayEntry=$displays[0]} | ConvertTo-Json -Compress
`

function readWindowsDeployment() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Windows x64 required')
  const command = Buffer.from(windowsDeploymentQuery, 'utf16le').toString('base64')
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', command],
    { windowsHide: true, encoding: 'utf8', timeout: 8000, maxBuffer: 16384, stdio: ['ignore', 'pipe', 'pipe'] })
  return JSON.parse(output)
}

async function installedTools(inspect) {
  const { deskRoot, agentRoot, displayEntry } = await inspect()
  const config = process.env.ODK_TASK_TARGETS_FILE
  if (!config || !isAbsolute(config)) throw Error('Absolute ODK_TASK_TARGETS_FILE required')
  if (![deskRoot, agentRoot, displayEntry].every(value => typeof value === 'string' && isAbsolute(value))) {
    throw Error('Absolute Windows installation paths required')
  }
  const root = await realpath(deskRoot)
  if (relative(root, await realpath(agentRoot))) throw Error('Windows tasks select different releases')
  const src = join(root, 'integrations', 'personal-agent', 'src')
  const display = join(src, 'display-client.mjs')
  const client = join(src, 'task-client.mjs')
  const capabilities = join(src, 'capabilities.mjs')
  const metadata = join(root, 'release.json')
  if (relative(display, await realpath(displayEntry))) throw Error('Running display does not match the selected release')
  // Include transitive modules such as the SSH transport, even when the entry points stay unchanged.
  const entries = await readdir(src, { recursive: true, withFileTypes: true })
  if (entries.some(entry => entry.isSymbolicLink())) throw Error('Unexpected link in the installed release')
  const modules = entries.filter(entry => entry.isFile() && /\.(?:[cm]?[jt]s|json|node|wasm)$/i.test(entry.name))
    .map(entry => join(entry.parentPath, entry.name)).sort()
  const files = [metadata, join(root, 'package.json'), ...modules]
  const contents = await Promise.all(files.map(async file => {
    if (relative(file, await realpath(file))) throw Error('Unexpected link in the installed release')
    return readFile(file)
  }))
  const targetBytes = await readFile(config)
  const { schemaVersion, id, sourceRevision } = JSON.parse(contents[0])
  if (schemaVersion !== 1 || id !== basename(root) || !id
    || (sourceRevision !== undefined && (typeof sourceRevision !== 'string' || !/^[a-f0-9]{40}$/i.test(sourceRevision)))) {
    throw Error('Invalid release metadata')
  }
  const hash = createHash('sha256').update(JSON.stringify([root, config, files]))
  for (const bytes of contents) hash.update(String(bytes.length)).update('\0').update(bytes)
  return { client, capabilities, config, targetBytes, releaseId: id, sourceRevision, fingerprint: hash.update(targetBytes).digest('hex') }
}

export async function runWindowsProbe(request, inspect = readWindowsDeployment) {
  const { command, fingerprint, macHost, helper, root, project, taskId, prompt, streamingBehavior } = request
  const installed = await installedTools(inspect)
  if (command !== 'preflight' && fingerprint !== installed.fingerprint) throw Error('Windows release or target changed')
  const { loadTargets } = await import(pathToFileURL(installed.client).href)
  const target = (await loadTargets()).find(entry => entry.id === 'mac')
  if (!target || !macHost || target.host !== macHost || target.executable !== helper || !target.roots.includes(root)
    || (target.endpointKind ?? 'current_session') !== 'current_session') throw Error('Unexpected installed Mac target')
  const { loadCapabilities } = await import(pathToFileURL(installed.capabilities).href)
  const tools = await loadCapabilities()
  // loadCapabilities reads the file independently. Check its selection before contacting the target.
  if (process.env.ODK_TASK_TARGETS_FILE !== installed.config || !(await readFile(installed.config)).equals(installed.targetBytes)) {
    throw Error('Windows target changed while loading tools')
  }
  async function invoke(name, args) {
    const tool = tools.find(item => item.name === name)
    if (!tool) throw Error('Installed coding tool missing')
    return (await tool.execute('isolated-windows-acceptance', args)).structuredContent
  }
  const listed = await invoke('coding_targets', {})
  if (!listed.targets.some(entry => entry.id === 'mac' && entry.roots.includes(root))) throw Error('Mac target unavailable')
  if (command === 'preflight') {
    return { ok: true, platform: 'win32', releaseId: installed.releaseId, sourceRevision: installed.sourceRevision, fingerprint: installed.fingerprint }
  }
  if (!['prompt', 'status'].includes(command) || !/^windows-native-[a-zA-Z0-9]{6}$/.test(posix.basename(project))
    || posix.join(root, posix.basename(project)) !== project || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(taskId)) {
    throw Error('Exact fixture identity required')
  }
  const scope = { target: 'mac', project }
  const list = await invoke('coding_tasks_list', scope)
  if (list.ok !== true || list.incomplete !== false || list.truncated !== false || list.unavailable !== 0 || list.tasks.length !== 1
    || list.tasks[0].taskId !== taskId || list.tasks[0].project !== project) throw Error('Exact fixture session not uniquely listed')
  if ((await installedTools(inspect)).fingerprint !== fingerprint) throw Error('Windows release or target changed during listing')
  if (command === 'status') return invoke('coding_task_status', { ...scope, taskId })
  return invoke('coding_task_prompt', { ...scope, taskId, prompt, ...(streamingBehavior ? { streamingBehavior } : {}) })
}
