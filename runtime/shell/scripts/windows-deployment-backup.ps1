param(
  [string]$RuntimeRoot,
  [string]$BackupRoot = (Join-Path $env:LOCALAPPDATA 'odk\ssd-backup'),
  [string]$NodeBin = (Join-Path $env:USERPROFILE 'node\node.exe'),
  [switch]$Finalize
)
$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'odk'
$private = Join-Path $base 'deployment-backup'
$control = Join-Path $private 'control'
$configPath = Join-Path $private 'config.json'
$names = @('OdkDesk', 'OdkDeskLink', 'OdkPersonalAgent')
$tasks = @($names | ForEach-Object { Get-ScheduledTask -TaskName $_ })
if (!$RuntimeRoot) { $RuntimeRoot = $tasks[0].Actions[0].WorkingDirectory }
$RuntimeRoot = (Resolve-Path -LiteralPath $RuntimeRoot).Path
foreach ($task in $tasks) {
  if ($task.Actions.Count -ne 1 -or $task.Actions[0].WorkingDirectory -ine $RuntimeRoot) { throw 'Deployment tasks do not select one release' }
}
if (!(Test-Path -LiteralPath (Join-Path $RuntimeRoot 'release.json'))) { throw 'Release metadata missing' }
New-Item -ItemType Directory -Path $private -Force | Out-Null
& icacls.exe $private /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot protect deployment backup configuration' }
if (Test-Path -LiteralPath $control) { throw 'A backup control snapshot already exists; inspect it before retrying' }
$gatePath = Join-Path $private 'control.lock'
$gate = [IO.File]::Open($gatePath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
$createdControl = $false
try {
  New-Item -ItemType Directory -Path $control | Out-Null
  $createdControl = $true
  $restartNames = @()
  $oldProcesses = @()
  if ($Finalize) {
    $launcher = Join-Path $base 'launchers\windows-release-entry.ps1'
    foreach ($name in @('OdkDesk', 'OdkDeskLink')) {
      $task = Get-ScheduledTask -TaskName $name
      if ($task.Actions[0].Arguments -notmatch '-File "([^"]+windows-release-entry\.ps1)"') { throw 'Unexpected deployment launcher' }
      $oldLauncher = $Matches[1]
      if ($oldLauncher -ine $launcher) {
        if (!$oldLauncher.StartsWith((Join-Path $base 'deployment-backups\'), [StringComparison]::OrdinalIgnoreCase)) { throw 'Launcher is outside the deployment backup scope' }
        New-Item -ItemType Directory -Path (Split-Path $launcher) -Force | Out-Null
        if (Test-Path -LiteralPath $launcher) {
          if ((Get-FileHash $launcher).Hash -ne (Get-FileHash $oldLauncher).Hash) { throw 'Permanent launcher differs from the active launcher' }
        } else { Copy-Item -LiteralPath $oldLauncher -Destination $launcher }
        [xml]$xml = Export-ScheduledTask -TaskName $name
        $xml.Task.Actions.Exec.Arguments = $task.Actions[0].Arguments.Replace($oldLauncher, $launcher)
        Register-ScheduledTask -TaskName $name -Xml $xml.OuterXml -Force | Out-Null
        $restartNames += $name
      }
    }
    $processes = @(Get-CimInstance Win32_Process)
    $legacyPrefix = Join-Path $base 'deployment-backups\'
    $ids = @($processes | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -like ('*'+$legacyPrefix+'*windows-release-entry.ps1*') -and $_.CommandLine -like ('*'+$RuntimeRoot+'*') } | Select-Object -ExpandProperty ProcessId)
    if ($ids.Count) {
      $restartNames = @('OdkDesk', 'OdkDeskLink')
      do {
        $children = @($processes | Where-Object { $_.ParentProcessId -in $ids -and $_.ProcessId -notin $ids } | Select-Object -ExpandProperty ProcessId)
        $ids += $children
      } while ($children.Count -gt 0)
      $oldProcesses = @($processes | Where-Object ProcessId -in $ids | Select-Object ProcessId,CreationDate)
    }
    $tasks = @($names | ForEach-Object { Get-ScheduledTask -TaskName $_ })
  }
  foreach ($name in $names) {
    [xml]$snapshotTask = Export-ScheduledTask -TaskName $name
    if ($name -in @('OdkDesk', 'OdkDeskLink') -and $snapshotTask.Task.Actions.Exec.Arguments -match '-File "([^"]+windows-release-entry\.ps1)"') {
      $originalLauncher = $Matches[1]
      $snapshotTask.Task.Actions.Exec.Arguments = $snapshotTask.Task.Actions.Exec.Arguments.Replace($originalLauncher, (Join-Path $base 'launchers\windows-release-entry.ps1'))
    }
    $snapshotTask.OuterXml | Set-Content -LiteralPath (Join-Path $control ($name + '.xml')) -Encoding Unicode
  }
  $wrapper = $tasks[0].Actions[0].Arguments
  if ($wrapper -match '-File "([^"]+windows-release-entry\.ps1)"') {
    Copy-Item -LiteralPath $Matches[1] -Destination (Join-Path $control 'windows-release-entry.ps1')
  }
  $sources = @($RuntimeRoot, $control)
  foreach ($name in @('runtime.env', 'perosnal-agent.env', 'personal-agent.env')) {
    $file = Join-Path $base $name
    if (Test-Path -LiteralPath $file -PathType Leaf) { $sources += $file }
  }
  $config = @{schemaVersion=1;storageRoot=[IO.Path]::GetPathRoot($BackupRoot);backupRoot=$BackupRoot;keyFile=(Join-Path $private 'key');sources=$sources}
  $config | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $configPath -Encoding UTF8
  $mode = 'create'
  $selection = Join-Path $BackupRoot 'current.json'
  if ($Finalize -and (Test-Path -LiteralPath $selection)) {
    $previous = Get-Content -LiteralPath $selection -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($previous.sources -notcontains (Split-Path $RuntimeRoot -Leaf)) { $mode = 'check' }
  }
  & $NodeBin (Join-Path $PSScriptRoot 'deployment-backup.js') $mode --config $configPath
  if ($LASTEXITCODE -ne 0) { throw 'Required SSD deployment backup failed; keep the current release active' }
  if ($Finalize) {
    foreach ($name in $restartNames) { Stop-ScheduledTask -TaskName $name }
    if ($restartNames.Count) { Start-Sleep -Seconds 1 }
    foreach ($old in $oldProcesses) {
      $live = Get-CimInstance Win32_Process -Filter ('ProcessId='+$old.ProcessId)
      if ($live -and $live.CreationDate -eq $old.CreationDate) { Stop-Process -Id $old.ProcessId -Force -ErrorAction SilentlyContinue }
    }
    foreach ($name in $restartNames) { Start-ScheduledTask -TaskName $name }
    for ($attempt=0; $attempt -lt 15; $attempt++) {
      if (@($names | Where-Object { (Get-ScheduledTask $_).State -ne 'Running' }).Count -eq 0) { break }
      Start-Sleep -Seconds 2
    }
    if (@($names | Where-Object { (Get-ScheduledTask $_).State -ne 'Running' }).Count) { throw 'Deployment tasks did not recover; retain legacy backups' }
    $health = @'
const fs=require('node:fs'),path=require('node:path');
const root=process.argv[1],{createPersonalAgentClient,resolvePersonalAgentSocketPath}=require(path.join(root,'src/personal-agent-client'));
const token=fs.readFileSync(path.join(process.env.LOCALAPPDATA,'odk/local-channel.token'),'utf8').trim();
const client=createPersonalAgentClient({socketPath:resolvePersonalAgentSocketPath(),token});client.start();
setTimeout(()=>{const s=client.snapshot();const ok=s.state!=='unavailable'&&s.judgment?.status==='ready';client.stop();console.log(JSON.stringify({relayReady:ok}));process.exitCode=ok?0:1},4000);
'@
    & $NodeBin -e $health $RuntimeRoot
    if ($LASTEXITCODE -ne 0) { throw 'Personal Agent relay did not recover; retain legacy backups' }
    $legacy = Join-Path $base 'deployment-backups'
    if (Test-Path -LiteralPath $legacy) {
      & $NodeBin (Join-Path $PSScriptRoot 'deployment-backup.js') prune-legacy --config $configPath $legacy
      if ($LASTEXITCODE -ne 0) { throw 'Legacy backups remain protected; inspect their references' }
    }
  }
} finally {
  if ($createdControl) { Remove-Item -LiteralPath $control -Recurse -Force }
  $gate.Dispose()
  Remove-Item -LiteralPath $gatePath -Force
}
