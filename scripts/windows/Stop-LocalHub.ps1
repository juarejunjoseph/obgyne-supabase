param([switch]$ManualStop)
$ErrorActionPreference = 'SilentlyContinue'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$DataDir = Join-Path $RepoRoot 'local-hub-data'
$PidFile = Join-Path $DataDir 'hub.pid'
$StopFlag = Join-Path $DataDir 'manual-stop.flag'

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
if ($ManualStop) {
  Set-Content -Path $StopFlag -Value (Get-Date).ToString('o') -Encoding ascii
}

if (Test-Path $PidFile) {
  $pidValue = (Get-Content $PidFile -Raw).Trim()
  if ($pidValue) {
    $proc = Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$pidValue) -ErrorAction SilentlyContinue
    if ($proc -and $proc.CommandLine -match 'local-hub[\\/]server\.mjs') {
      Stop-Process -Id ([int]$pidValue) -Force -ErrorAction SilentlyContinue
    }
  }
  Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}

# Safety cleanup: stop only Node processes that are actually running this Local Hub.
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -match 'local-hub[\\/]server\.mjs' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Start-Sleep -Milliseconds 500

$listener = Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
  Write-Host ('Port 8787 is still in use by PID ' + $listener.OwningProcess + '. It was not terminated because it does not appear to be the OB-Gyne Local Hub.') -ForegroundColor Yellow
} else {
  if ($ManualStop) {
    Write-Host 'OB-Gyne Local Hub stopped. Auto-start is paused until Start Local Hub is selected.' -ForegroundColor Green
  } else {
    Write-Host 'OB-Gyne Local Hub stopped.' -ForegroundColor Green
  }
}
