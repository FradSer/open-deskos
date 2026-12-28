# Select the layout before checking files. A missing release entry must not
# cause the launcher or provision report to use another installation.
param(
  [Parameter(Mandatory)][string]$RuntimeRoot,
  [string]$PersonalAgentRoot = ''
)

$ErrorActionPreference = 'Stop'
$shell = [IO.DirectoryInfo]::new($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($RuntimeRoot))
$base = $shell.FullName
$release = Test-Path -LiteralPath (Join-Path $base 'release.json')
if (!$release -and $shell.Name -eq 'shell' -and $shell.Parent.Name -eq 'runtime') {
  $base = $shell.Parent.Parent.FullName
}
$expected = Join-Path $base 'integrations\personal-agent'
if ($PersonalAgentRoot) {
  $selected = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($PersonalAgentRoot)
  if ($release -and $selected -ine $expected) { throw 'Personal Agent path is outside the release' }
  return $selected
}
return $expected
