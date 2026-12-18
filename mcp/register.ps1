# The office installation only uses the HTTPS client.
[CmdletBinding()]
param([ValidateSet('Both','Claude','Codex')][string]$Target='Both',[switch]$Remote)
$ErrorActionPreference='Stop'
$entry = Join-Path $PSScriptRoot 'clinic-mcp.js'
$node = (Get-Command node.exe).Source
if ([version](& $node -p 'process.versions.node') -lt [version]'22.13.0') { throw 'Node 22.13 or later is required.' }
if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules\@modelcontextprotocol\sdk\package.json'))) {
  & npm.cmd ci --prefix $PSScriptRoot --ignore-scripts --no-fund --no-audit
  if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
}
$argsList=@('--no-warnings',$entry)
if ($Remote) { $argsList+='--remote' }
if ($Target -ne 'Claude') {
  $codex=(Get-Command codex.exe,codex.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  if (!$codex) { throw 'Install Codex CLI with npm install -g @openai/codex and reopen PowerShell.' }
  $ErrorActionPreference='Continue'
  $saved = & $codex mcp get clinic_reports --json 2>$null
  $ErrorActionPreference='Stop'
  if ($LASTEXITCODE -ne 0) {
    & $codex mcp add clinic_reports -- $node @argsList
    if ($LASTEXITCODE -ne 0) { throw 'Codex registration failed' }
    $saved = & $codex mcp get clinic_reports --json
  }
  $config = ($saved -join [Environment]::NewLine) | ConvertFrom-Json
  if ($config.transport.command -ne $node -or ($config.transport.args -join '|') -ne ($argsList -join '|')) {throw 'Check existing Codex clinic_reports entry.'}
  Write-Output 'Codex clinic_reports registered'
}
if ($Target -ne 'Codex') {
  $claude=Get-AppxPackage -Name '*Claude' -ErrorAction SilentlyContinue | Where-Object {$_.Name -in 'Claude','AnthropicPBC.Claude'} | Select-Object -First 1 # direct download or Microsoft Store
  $dirs=@()
  if ($claude) {
    $dirs+= Join-Path $env:LOCALAPPDATA ('Claude-Data\'+$claude.PackageFamilyName)
    $dirs+= Join-Path $env:LOCALAPPDATA ('Packages\'+$claude.PackageFamilyName+'\LocalCache\Roaming\Claude')
  }
  $dirs+= Join-Path $env:APPDATA 'Claude'
  $paths=@($dirs | ForEach-Object {Join-Path $_ 'claude_desktop_config.json'})
  $file = $paths | Where-Object {Test-Path -LiteralPath $_ -PathType Leaf} | Select-Object -First 1
  if (!$file) { throw 'Start Claude Desktop once, quit and re-run register.ps1 -Target Claude.' }
  $raw=[IO.File]::ReadAllText($file)
  $config=$raw | ConvertFrom-Json
  if (!$config.mcpServers) { $config | Add-Member -NotePropertyName mcpServers -NotePropertyValue ([pscustomobject]@{}) -Force }
  $old=$config.mcpServers.clinic_reports
  if ($old) {
    if ($old.command -ne $node -or ($old.args -join '|') -ne ($argsList -join '|')) {throw 'Check existing Claude clinic_reports entry.'}
  } else {
    $config.mcpServers | Add-Member -NotePropertyName clinic_reports -NotePropertyValue @{command=$node;args=$argsList}
    $serialized=$config | ConvertTo-Json -Depth 100
    if ([IO.File]::ReadAllText($file) -cne $raw) { throw 'Claude settings have changed. Try again.' }
    $backup=$file+'.before-reports-'+(Get-Date -Format 'yyyyMMddHHmmss')
    $temp=$file+'.'+[Guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText($temp,$serialized,[Text.UTF8Encoding]::new($false))
    [IO.File]::Replace($temp,$file,$backup)
  }
  Write-Output 'Claude clinic_reports registered'
}
Write-Output 'Reload the desktop app to discover the tools.'
