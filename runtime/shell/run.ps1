# Windows Shell Host entry point for the Display Shell.
#
#   pwsh -File run.ps1
#   pwsh -File run.ps1 -Kiosk
#   pwsh -File run.ps1 -Smoke

[CmdletBinding()]
param(
  [switch]$Kiosk,
  [switch]$Smoke,
  [switch]$Version,
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ShellArgs = @()
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$binary = Join-Path $PSScriptRoot 'bin\odk-shell.exe'
if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) {
  Write-Error 'Native Shell missing. Run pnpm run build in the source checkout.'
  exit 1
}

if ($Kiosk -and $ShellArgs -notcontains '--kiosk') { $ShellArgs = @('--kiosk') + $ShellArgs }
if ($Smoke) { $ShellArgs = @('--smoke') + $ShellArgs }
if ($Version) { $ShellArgs = @('--version') + $ShellArgs }
$isolated = $ShellArgs -contains '--smoke' -or $ShellArgs -contains '--version'
# Secrets stay outside version control and out of releases, exactly as on the
# CM5 host: KEY=VALUE per line, comments and blank lines ignored.
$envFile = Join-Path $PSScriptRoot '.env.local'
if (-not $isolated -and (Test-Path -LiteralPath $envFile)) {
  foreach ($line in Get-Content -LiteralPath $envFile) {
    $trimmed = $line.Trim()
    if ($trimmed.Length -eq 0 -or $trimmed.StartsWith('#')) { continue }
    $separator = $trimmed.IndexOf('=')
    if ($separator -lt 1) { continue }
    $name = $trimmed.Substring(0, $separator).Trim()
    $value = $trimmed.Substring($separator + 1).Trim().Trim('"').Trim("'")
    Set-Item -Path "Env:$name" -Value $value
  }
}

if ($Kiosk) { $env:ODK_SHELL_KIOSK = '1' }
$env:ODK_SHELL_ROOT = $PSScriptRoot
& $binary @ShellArgs
exit $LASTEXITCODE
