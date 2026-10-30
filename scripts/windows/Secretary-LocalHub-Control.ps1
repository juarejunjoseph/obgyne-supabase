$ErrorActionPreference = 'SilentlyContinue'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$StartScript = Join-Path $PSScriptRoot 'Start-LocalHub.ps1'
$StopScript = Join-Path $PSScriptRoot 'Stop-LocalHub.ps1'
$StatusScript = Join-Path $PSScriptRoot 'Status-LocalHub.ps1'

function Get-HubHealth {
  try { return Invoke-RestMethod -Uri 'http://localhost:8787/health' -TimeoutSec 2 } catch { return $null }
}

function Get-LanIp {
  $ip = Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias 'Wi-Fi' -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '169.254*' } | Select-Object -First 1 -ExpandProperty IPAddress
  if (-not $ip) {
    $ip = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -like '192.168.*' -or $_.IPAddress -like '10.*' -or $_.IPAddress -like '172.1[6-9].*' -or $_.IPAddress -like '172.2[0-9].*' -or $_.IPAddress -like '172.3[0-1].*' } | Select-Object -First 1 -ExpandProperty IPAddress
  }
  return $ip
}

function Show-Header {
  Clear-Host
  $health = Get-HubHealth
  $lanIp = Get-LanIp
  Write-Host '========================================================' -ForegroundColor DarkGreen
  Write-Host '        OB-GYNE CLINIC LOCAL HUB CONTROL' -ForegroundColor Green
  Write-Host '========================================================' -ForegroundColor DarkGreen
  Write-Host ''
  if ($health) {
    Write-Host 'SERVER STATUS : RUNNING' -ForegroundColor Green
    Write-Host ('Version       : ' + $health.version)
    Write-Host ('Patients      : ' + $health.cachedPatients)
    Write-Host ('Charts        : ' + $health.cachedCharts)
    Write-Host ('Pending Queue : ' + $health.queue)
    if ($health.lastCloudOkAt) { Write-Host ('Last Cloud OK : ' + $health.lastCloudOkAt) }
    if ($health.lastCloudError) { Write-Host ('Cloud Warning : ' + $health.lastCloudError) -ForegroundColor Yellow }
  } else {
    Write-Host 'SERVER STATUS : STOPPED' -ForegroundColor Red
  }
  Write-Host ''
  Write-Host 'This PC        : http://localhost:8787'
  if ($lanIp) { Write-Host ('Clinic Wi-Fi  : http://' + $lanIp + ':8787') }
  Write-Host ''
  Write-Host '--------------------------------------------------------'
  Write-Host ' [1] Start Local Hub'
  Write-Host ' [2] Restart Local Hub'
  Write-Host ' [3] Stop Local Hub'
  Write-Host ' [4] Refresh / Check Status'
  Write-Host ' [5] Open Local Portal'
  Write-Host ' [6] Open Server Logs'
  Write-Host ' [7] Update System from GitHub'
  Write-Host ' [8] Exit'
  Write-Host '--------------------------------------------------------'
}

while ($true) {
  Show-Header
  $choice = Read-Host 'Select option'
  switch ($choice) {
    '1' {
      if (Get-HubHealth) {
        Write-Host 'Local Hub is already running.' -ForegroundColor Yellow
      } else {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StartScript | Out-Host
        Start-Sleep -Seconds 2
      }
    }
    '2' {
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StopScript | Out-Host
      Start-Sleep -Seconds 1
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StartScript | Out-Host
      Start-Sleep -Seconds 2
    }
    '3' {
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StopScript | Out-Host
      Start-Sleep -Seconds 1
    }
    '4' { Start-Sleep -Milliseconds 300 }
    '5' {
      if (-not (Get-HubHealth)) {
        Write-Host 'Local Hub is not running. Start it first.' -ForegroundColor Yellow
        Start-Sleep -Seconds 2
      } else {
        Start-Process 'http://localhost:8787'
      }
    }
    '6' {
      $log = Join-Path $RepoRoot 'local-hub-data\hub.log'
      $err = Join-Path $RepoRoot 'local-hub-data\hub-error.log'
      if (Test-Path $log) { Start-Process notepad.exe $log }
      elseif (Test-Path $err) { Start-Process notepad.exe $err }
      else {
        Write-Host 'No Local Hub log file exists yet.' -ForegroundColor Yellow
        Start-Sleep -Seconds 2
      }
    }
    '7' {
      Write-Host 'Updating from GitHub...' -ForegroundColor Cyan
      Set-Location $RepoRoot
      git pull origin main | Out-Host
      npm install | Out-Host
      Write-Host 'Update finished. Restarting Local Hub...' -ForegroundColor Cyan
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StopScript | Out-Host
      Start-Sleep -Seconds 1
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StartScript | Out-Host
      Start-Sleep -Seconds 2
    }
    '8' { break }
    default {
      Write-Host 'Invalid selection.' -ForegroundColor Yellow
      Start-Sleep -Seconds 1
    }
  }
}