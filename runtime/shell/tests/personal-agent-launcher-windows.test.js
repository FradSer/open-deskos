const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')
const { tmpdir } = require('node:os')

const scripts = path.join(__dirname, '..', 'scripts')
const launcher = fs.readFileSync(path.join(scripts, 'windows-personal-agent.ps1'), 'utf8')
const provisioner = fs.readFileSync(path.join(scripts, 'provision-personal-agent.ps1'), 'utf8')
const acceptance = fs.readFileSync(path.join(scripts, 'personal-agent-acceptance.mjs'), 'utf8')

test('Windows status and provision reports never borrow an enclosing display client', t => {
  const host = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
  const tree = fs.mkdtempSync(path.join(tmpdir(), 'odk display-'))
  t.after(() => fs.rmSync(tree, { recursive: true, force: true, maxRetries: 5 }))
  const release = path.join(tree, 'releases', 'candidate')
  const checkout = path.join(tree, 'runtime', 'shell')
  const outer = path.join(tree, 'integrations', 'personal-agent')
  for (const dir of [release, checkout, path.join(outer, 'src')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(outer, 'src/display-client.mjs'), '')
  fs.writeFileSync(path.join(release, 'release.json'), '{"schemaVersion":1,"id":"candidate"}')
  function run(file, root, ...args) {
    return spawnSync(host, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(scripts, file), '-RuntimeRoot', root, ...args], {
      windowsHide: true, encoding: 'utf8', timeout: 15000, cwd: tree,
      env: { ...process.env, LOCALAPPDATA: tree, TEMP: tree, POWERSHELL_TELEMETRY_OPTOUT: '1', POWERSHELL_UPDATECHECK: 'Off' },
    })
  }
  const report = run('provision-personal-agent.ps1', release, '-Report')
  if (process.platform !== 'win32' && report.error?.code === 'ENOENT') return t.skip('PowerShell is unavailable')
  assert.equal(report.status, 0, report.stderr)
  assert.match(report.stdout, /Personal Agent entry point missing/)
  const status = run('windows-personal-agent.ps1', release, '-Status')
  assert.equal(status.status, 1)
  assert.match(status.stderr, /display entry point is missing/)
  const wrong = run('windows-personal-agent.ps1', release, '-Status', '-PersonalAgentRoot', outer)
  assert.equal(wrong.status, 1)
  assert.match(wrong.stderr, /outside the release/)
  const dev = run('provision-personal-agent.ps1', checkout, '-Report')
  assert.equal(dev.status, 0, dev.stderr)
  assert.doesNotMatch(dev.stdout, /entry point missing/)
  fs.mkdirSync(path.join(release, 'integrations/personal-agent/src'), { recursive: true })
  fs.writeFileSync(path.join(release, 'integrations/personal-agent/src/display-client.mjs'), '')
  const complete = run('provision-personal-agent.ps1', release, '-Report')
  assert.equal(complete.status, 0, complete.stderr)
  assert.doesNotMatch(complete.stdout, /entry point missing/)
})

test('Windows provisions the same release for the display check and the scheduled task', t => {
  const tree = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'odk task-')))
  t.after(() => fs.rmSync(tree, { recursive: true, force: true, maxRetries: 5 }))
  const release = path.join(tree, 'releases', 'candidate one')
  const client = path.join(release, 'integrations/personal-agent/src/display-client.mjs')
  const selectedLauncher = path.join(release, 'scripts/windows-personal-agent.ps1')
  fs.mkdirSync(path.dirname(client), { recursive: true })
  fs.writeFileSync(client, '')
  fs.writeFileSync(path.join(release, 'release.json'), '{"schemaVersion":1,"id":"candidate one"}')
  fs.mkdirSync(path.join(tree, 'odk'))
  fs.writeFileSync(path.join(tree, 'odk/runtime.env'), 'ODK_PERSONAL_AGENT_MAIN_SSH=odk-cm5-agent\n')
  for (const name of ['windows-personal-agent.ps1', 'lib/windows-personal-agent-root.ps1']) {
    fs.cpSync(path.join(scripts, name), path.join(release, 'scripts', name))
  }
  // Collect the real task arguments. Only run the launcher in status mode.
  const fixture = path.join(tree, 'task.ps1')
  fs.writeFileSync(fixture, String.raw`param([string]$Provisioner, [string]$Mode)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function ssh.exe { throw 'No SSH requests' }
function ffmpeg.exe { throw 'No audio capture' }
function pnpm { throw 'No dependency installation' }
function node.exe {
  if ($args[1] -ne '--check-capture') { throw 'No client processes' }
  "CHECKED=$($args[0])"
  $global:LASTEXITCODE = 0
}
function Test-Path([string]$LiteralPath, [string]$PathType) {
  if ($LiteralPath -eq '\\.\pipe\odk-personal-agent') { return $true }
  Microsoft.PowerShell.Management\Test-Path @PSBoundParameters
}
function New-ScheduledTaskAction($Execute, $Argument, $WorkingDirectory) {
  [pscustomobject]@{ Arguments = $Argument; WorkingDirectory = $WorkingDirectory }
}
function New-ScheduledTaskTrigger {}
function New-ScheduledTaskSettingsSet {}
function New-ScheduledTaskPrincipal {}
function Get-ScheduledTask {
  if ($Mode -eq 'prepare') {
    [pscustomobject]@{ Actions = @([pscustomobject]@{ WorkingDirectory = (Join-Path $PWD 'candidate one') }) }
  }
}
function Register-ScheduledTask($Action) { $global:registered = $Action }
function Start-ScheduledTask { throw 'No task starts' }
Set-Location -LiteralPath 'releases'
if ($Mode -eq 'prepare') {
  & $Provisioner -RuntimeRoot 'candidate one/' -Prepare
  throw 'Prepared the active release'
}
& $Provisioner -RuntimeRoot 'candidate one'
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($registered.Arguments -notmatch '-File "([^"]+)"$') { throw 'Missing launcher' }
"WORKDIR=$($registered.WorkingDirectory)"
"LAUNCHER=$($Matches[1])"
& $Matches[1] -Status
`)
  const run = (mode = 'register') => spawnSync(process.platform === 'win32' ? 'powershell.exe' : 'pwsh',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fixture, path.join(scripts, 'provision-personal-agent.ps1'), mode], {
      windowsHide: true, encoding: 'utf8', timeout: 15000, cwd: tree,
      env: { ...process.env, LOCALAPPDATA: tree, TEMP: tree, POWERSHELL_TELEMETRY_OPTOUT: '1', POWERSHELL_UPDATECHECK: 'Off' },
    })
  const result = run()
  if (process.platform !== 'win32' && result.error?.code === 'ENOENT') return t.skip('PowerShell is unavailable')
  assert.equal(result.status, 0, result.stderr)
  for (const line of ['CHECKED=' + client, 'WORKDIR=' + release, 'LAUNCHER=' + selectedLauncher, 'entry=' + client + ' exists=True']) {
    assert.ok(result.stdout.includes(line), result.stdout)
  }
  const active = run('prepare')
  assert.equal(active.status, 1, active.stdout)
  assert.match(active.stderr, /inactive candidate/)
  fs.unlinkSync(selectedLauncher)
  const missing = run()
  assert.equal(missing.status, 1, missing.stdout)
  assert.match(missing.stdout, /Personal Agent launcher missing/)
  assert.doesNotMatch(missing.stdout, /registered OdkPersonalAgent/)
})

test('Windows release validation refuses missing native capture dependencies before activation', () => {
  const { main } = require('../scripts/validate-release')
  const calls = [], errors = []
  const options = { platform: 'win32', validate: () => ({ ok: true }),
    run: (...args) => { calls.push(args); return { status: 1 } }, stderr: { write: text => errors.push(text) } }
  assert.equal(main(['/candidate'], options), 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1].at(-1), '--check-capture')
  assert.match(errors.join(''), /capture dependencies/)
  calls.length = 0
  assert.equal(main(['/candidate'], { ...options, run: () => ({ status: 0 }) }), 0)
  assert.equal(main(['/candidate'], { ...options, platform: 'linux' }), 0)
  assert.equal(calls.length, 0)
})

test('the voice launcher explicitly reads UTF-8 device configuration', () => {
  assert.match(launcher, /Get-Content -LiteralPath \$file -Encoding UTF8/)
})

test('PowerShell preserves a BOM-less UTF-8 microphone name', { skip: process.platform !== 'win32' }, () => {
  const output = execFileSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(__dirname, 'fixtures', 'windows-personal-agent-env-utf8.ps1'),
    '-Launcher', path.join(scripts, 'windows-personal-agent.ps1'),
  ], { encoding: 'utf8', windowsHide: true, timeout: 10000 })
  assert.match(output, /UTF8_ENV_REGRESSION_PASS/)
})

// PowerShell 5.1 reads a BOM-less .ps1 in the system code page, so a Chinese
// comment is a syntax error on a GBK host rather than a display glitch. This is
// the one place where a byte-level fact is the contract.
test('the Windows voice scripts stay ASCII so a code-page host can parse them', () => {
  for (const [name, source] of [['windows-personal-agent.ps1', launcher], ['provision-personal-agent.ps1', provisioner],
    ['windows-personal-agent-root.ps1', fs.readFileSync(path.join(scripts, 'lib/windows-personal-agent-root.ps1'), 'utf8')]]) {
    const offending = [...source].filter(character => character.codePointAt(0) > 127)
    assert.deepEqual(offending, [], `${name} carries non-ASCII characters: ${offending.slice(0, 5).join('')}`)
  }
})

test('the Windows launcher runs only the central Personal Agent display client', () => {
  assert.match(launcher, /src\\display-client\.mjs/)
  assert.doesNotMatch(launcher, /src\\main\.mjs/)
  assert.match(launcher, /ODK_PERSONAL_AGENT_MAIN_SSH -cne 'odk-cm5-agent'/)
  assert.match(launcher, /Clear-DisplayEnvironment/)
  assert.match(launcher, /Import-DeviceEnv \$file -AllowedNames \$displayNames/)
  assert.match(launcher, /windows-personal-agent-root\.ps1/)
  // The same two device-local environment files the Unix unit reads, in the same
  // KEY=VALUE format the Shell's .env.local uses.
  assert.match(launcher, /Join-Path \$configDir 'runtime\.env'/)
  assert.match(launcher, /Join-Path \$configDir 'perosnal-agent\.env'/)
  assert.match(launcher, /while \(\$true\)/, 'the restart loop is the unit\'s Restart=on-failure')
  assert.match(launcher, /Start-Sleep -Seconds \$RestartDelaySeconds/)
  assert.match(launcher, /personal-agent\.log/)
  // A task cannot register another task, so the launcher must never try to.
  assert.doesNotMatch(launcher, /Register-ScheduledTask|schtasks/)
  assert.doesNotMatch(launcher, /Start-Process\s+powershell/)
})

test('the voice provisioner states what is missing and installs nothing by default', () => {
  assert.match(provisioner, /-LogonType Interactive/, 'a microphone needs the logged-on session, not session 0')
  assert.match(provisioner, /-AllowStartIfOnBatteries/)
  assert.match(provisioner, /-DontStopIfGoingOnBatteries/)
  assert.match(provisioner, /RestartCount/)
  assert.match(provisioner, /\[switch\]\$Report/)
  assert.match(provisioner, /\[switch\]\$InstallFfmpeg/)
  assert.match(provisioner, /windows-personal-agent-root\.ps1/)
  assert.match(provisioner, /ffmpeg is missing; microphone capture is unavailable; display and keyboard input remain available/)
  const missingFfmpeg = provisioner.slice(provisioner.indexOf("} elseif (-not (Test-Command 'ffmpeg.exe'))"), provisioner.indexOf('$action ='))
  assert.doesNotMatch(missingFfmpeg, /exit 1|throw/, 'missing capture dependencies cannot block keyboard display')
  assert.match(provisioner, /Register-ScheduledTask -TaskName \$TaskName/)
  assert.match(provisioner, /perosnal-agent\.env/)
  assert.match(provisioner, /src\\display-client\.mjs/)
  assert.doesNotMatch(provisioner, /src\\main\.mjs|migrate-personal-agent\.mjs|ALIYUNCS_TOKEN/)
  assert.match(provisioner, /ODK_PERSONAL_AGENT_MAIN_SSH=odk-cm5-agent/)
  assert.match(provisioner, /Test-Command 'ssh\.exe'/)
  assert.match(provisioner, /local-channel\.token/, 'the channel token is the named pipe\'s gate and is stated')
  // -Report must reach its exit before anything is installed or registered.
  assert.ok(
    provisioner.indexOf('if ($Report) { exit 0 }') < provisioner.indexOf('Register-ScheduledTask -TaskName'),
    'a report must not register the task',
  )
})

test('acceptance speaks the published protocol and never prints a credential', () => {
  assert.match(acceptance, /host\.endpoint\('personal-agent'\)/, 'acceptance reaches the endpoint the host naming gives')
  assert.match(acceptance, /requiresToken/)
  assert.match(acceptance, /writeHandshake/)
  assert.match(acceptance, /JSON\.stringify\(\{ v: 1, type \}\)/, 'the acceptance tool speaks the published frame, not a private one')
  assert.match(acceptance, /send\(socket, 'toggle'\)/)
  assert.match(acceptance, /record\.transcript/)
  // The token is read and written to the socket; no report line carries its value,
  // neither interpolated into a message nor passed as an argument.
  assert.doesNotMatch(acceptance, /console\.(log|error)\(\s*`[^`]*\$\{[^}]*token/)
  assert.doesNotMatch(acceptance, /console\.(log|error)\([^)]*[, (]\s*token\s*[),]/)
})

// The Open DeskOS Link Service is what another machine's Pi sessions arrive on. It is a
// resident service like the voice one, and the same two hazards apply: a launcher
// that reads a log note as a crash, and a provisioner that installs something the
// operator did not ask for.
const odkLink = fs.readFileSync(path.join(scripts, 'windows-odk-link.ps1'), 'utf8')
const odkLinkProvisioner = fs.readFileSync(path.join(scripts, 'provision-odk-link.ps1'), 'utf8')

test('the Open DeskOS Link scripts stay ASCII so a code-page host can parse them', () => {
  for (const [name, source] of [['windows-odk-link.ps1', odkLink], ['provision-odk-link.ps1', odkLinkProvisioner]]) {
    const offending = [...source].filter(character => character.codePointAt(0) > 127)
    assert.deepEqual(offending, [], `${name} carries non-ASCII characters: ${offending.slice(0, 5).join('')}`)
  }
})

test('a service that writes a note to stderr is reporting, not failing', () => {
  // PowerShell turns native stderr into an error record, so with Stop an
  // informational line — an empty control credential, for instance — would take
  // the whole loop down and take the link with it.
  for (const [name, source] of [['windows-odk-link.ps1', odkLink], ['windows-personal-agent.ps1', launcher]]) {
    assert.match(source, /\$ErrorActionPreference = 'Continue'/, `${name} must not treat a service note as a crash`)
    assert.match(source, /2>&1 \| ForEach-Object/, `${name} must relay the service's own output`)
  }
})

test('the Open DeskOS Link launcher supervises the same entry point and environment the desk reads', () => {
  assert.match(odkLink, /scripts\\odk-link-service\.js/)
  assert.match(odkLink, /\.env\.local/, 'the desk\'s own device configuration is the input')
  assert.match(odkLink, /while \(\$true\)/, 'the restart loop is the unit\'s Restart=on-failure')
  assert.doesNotMatch(odkLink, /Register-ScheduledTask|schtasks/, 'a task cannot register a task')
})

test('the Open DeskOS Link provisioner states what is missing and registers nothing by default', () => {
  assert.match(odkLinkProvisioner, /\[switch\]\$Report/)
  assert.match(odkLinkProvisioner, /\[switch\]\$Start/)
  assert.match(odkLinkProvisioner, /-LogonType Interactive/, 'a resident service runs in the logged-on session')
  assert.match(odkLinkProvisioner, /holding no value|holds no value/, 'an empty token file is stated, not skipped')
  assert.match(odkLinkProvisioner, /accepts reporting only/, 'an empty control credential is a truthful state the operator hears once')
  assert.match(odkLinkProvisioner, /Register-ScheduledTask -TaskName \$TaskName/)
  assert.ok(
    odkLinkProvisioner.indexOf('if ($Report) { exit 0 }') < odkLinkProvisioner.indexOf('Register-ScheduledTask -TaskName'),
    'a report must not register the task',
  )
})
