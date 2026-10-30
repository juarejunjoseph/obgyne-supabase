param([switch]$Foreground)
$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $RepoRoot
$Node = Get-Command node -ErrorAction SilentlyContinue
if (-not $Node) { throw 'Node.js was not found. Install Node.js LTS first.' }
$DataDir = Join-Path $RepoRoot 'local-hub-data'
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
if ($Foreground) { & $Node.Source 'local-hub/server.mjs'; exit $LASTEXITCODE }
$LogFile = Join-Path $DataDir 'hub.log'
$ErrFile = Join-Path $DataDir 'hub-error.log'
$p = Start-Process -FilePath $Node.Source -ArgumentList @('local-hub/server.mjs') -WorkingDirectory $RepoRoot -WindowStyle Hidden -RedirectStandardOutput $LogFile -RedirectStandardError $ErrFile -PassThru
Set-Content -Path (Join-Path $DataDir 'hub.pid') -Value $p.Id -Encoding ascii
Write-Host ('OB-Gyne Local Hub started. PID: ' + $p.Id)
Write-Host 'Health: http://localhost:8787/health'