param(
  [switch]$Foreground,
  [switch]$Startup
)
$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $RepoRoot

$Node = Get-Command node -ErrorAction SilentlyContinue
if (-not $Node) { throw 'Node.js was not found. Install Node.js LTS first.' }

function Ensure-StaffPortalShortcut {
  try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $shell = New-Object -ComObject WScript.Shell

    $staffScript = Join-Path $RepoRoot 'scripts\windows\Staff-Open-Clinic.ps1'
    if (Test-Path $staffScript) {
      $staffShortcutPath = Join-Path $desktop 'OB-Gyne Clinic Portal.lnk'
      $staffShortcut = $shell.CreateShortcut($staffShortcutPath)
      $staffShortcut.TargetPath = 'powershell.exe'
      $staffShortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $staffScript + '"'
      $staffShortcut.WorkingDirectory = $RepoRoot
      $staffShortcut.Description = 'Open the OB-Gyne Clinic Portal'
      $staffShortcut.Save()
    }

    $adminCmd = Join-Path $RepoRoot 'scripts\windows\Secretary-LocalHub-Control.cmd'
    if (Test-Path $adminCmd) {
      $adminShortcutPath = Join-Path $desktop 'OB-Gyne Local Hub Control (Admin).lnk'
      $adminShortcut = $shell.CreateShortcut($adminShortcutPath)
      $adminShortcut.TargetPath = $adminCmd
      $adminShortcut.WorkingDirectory = $RepoRoot
      $adminShortcut.Description = 'Administrator controls for the OB-Gyne Clinic Local Hub'
      $adminShortcut.Save()
    }

    $oldShortcut = Join-Path $desktop 'OB-Gyne Local Hub Control.lnk'
    if (Test-Path $oldShortcut) {
      Remove-Item $oldShortcut -Force -ErrorAction SilentlyContinue
    }
  } catch {}
}

Ensure-StaffPortalShortcut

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
