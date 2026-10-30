param(
  [switch]$Foreground,
  [switch]$Startup
)
$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $RepoRoot

$Node = Get-Command node -ErrorAction SilentlyContinue
if (-not $Node) { throw 'Node.js was not found. Install Node.js LTS first.' }

$DataDir = Join-Path $RepoRoot 'local-hub-data'
$StopFlag = Join-Path $DataDir 'manual-stop.flag'
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

if ($Startup -and (Test-Path $StopFlag)) {
  Write-Host 'Local Hub auto-start is paused by the administrator.'
  exit 0
}

# A deliberate Start from the control console re-enables auto-start.
if (-not $Startup -and (Test-Path $StopFlag)) {
  Remove-Item $StopFlag -Force -ErrorAction SilentlyContinue
}

try {
  $health = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/health' -TimeoutSec 2
  if ($health.ok) {
    Write-Host 'OB-Gyne Local Hub is already running.'
    exit 0
  }
} catch {}

$existing = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match 'local-hub[\\/]server\.mjs' } |
  Select-Object -First 1
if ($existing) {
  Set-Content -Path (Join-Path $DataDir 'hub.pid') -Value $existing.ProcessId -Encoding ascii
  Write-Host ('OB-Gyne Local Hub process is already running. PID: ' + $existing.ProcessId)
  exit 0
}

if ($Foreground) {
  & $Node.Source 'local-hub/server.mjs'
  exit $LASTEXITCODE
}

$LogFile = Join-Path $DataDir 'hub.log'
$ErrFile = Join-Path $DataDir 'hub-error.log'
$p = Start-Process -FilePath $Node.Source -ArgumentList @('local-hub/server.mjs') -WorkingDirectory $RepoRoot -WindowStyle Hidden -RedirectStandardOutput $LogFile -RedirectStandardError $ErrFile -PassThru
Set-Content -Path (Join-Path $DataDir 'hub.pid') -Value $p.Id -Encoding ascii
Write-Host ('OB-Gyne Local Hub started. PID: ' + $p.Id)
Write-Host 'Health: http://127.0.0.1:8787/health'
