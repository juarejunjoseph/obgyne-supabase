$ErrorActionPreference = 'SilentlyContinue'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$StartScript = Join-Path $PSScriptRoot 'Start-LocalHub.ps1'
$StopScript = Join-Path $PSScriptRoot 'Stop-LocalHub.ps1'
$StatusScript = Join-Path $PSScriptRoot 'Status-LocalHub.ps1'

function Get-HubHealth {
  try { return Invoke-RestMethod -Uri 'http://127.0.0.1:8787/health' -TimeoutSec 2 } catch {
    try { return Invoke-RestMethod -Uri 'http://localhost:8787/health' -TimeoutSec 2 } catch { return $null }
  }
}

function Get-HubProcess {
  return Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'local-hub[\\/]server\.mjs' } |
    Select-Object -First 1
}

function Get-Port8787Owner {
  return Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
}

function Ensure-StaffShortcut {
  try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $shell = New-Object -ComObject WScript.Shell

    $staffScript = Join-Path $RepoRoot 'scripts\windows\Staff-Open-Clinic.ps1'
    $staffShortcutPath = Join-Path $desktop 'OB-Gyne Clinic Portal.lnk'
    $staffShortcut = $shell.CreateShortcut($staffShortcutPath)
    $staffShortcut.TargetPath = 'powershell.exe'
    $staffShortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $staffScript + '"'
    $staffShortcut.WorkingDirectory = $RepoRoot
    $staffShortcut.Description = 'Open the OB-Gyne Clinic Portal'
    $staffShortcut.Save()

    $adminShortcutPath = Join-Path $desktop 'OB-Gyne Local Hub Control (Admin).lnk'
    $adminCmd = Join-Path $RepoRoot 'scripts\windows\Secretary-LocalHub-Control.cmd'
    $adminShortcut = $shell.CreateShortcut($adminShortcutPath)
    $adminShortcut.TargetPath = $adminCmd
    $adminShortcut.WorkingDirectory = $RepoRoot
    $adminShortcut.Description = 'Administrator controls for the OB-Gyne Clinic Local Hub'
    $adminShortcut.Save()

    $oldShortcut = Join-Path $desktop 'OB-Gyne Local Hub Control.lnk'
    if (Test-Path $oldShortcut) { Remove-Item $oldShortcut -Force -ErrorAction SilentlyContinue }
  } catch {}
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
  $hubProcess = Get-HubProcess
  $portOwner = Get-Port8787Owner
  if ($health) {
    Write-Host 'LOCAL HUB STATUS : RUNNING' -ForegroundColor Green
    Write-Host ('Version       : ' + $health.version)
    Write-Host ('Patients      : ' + $health.cachedPatients)
    Write-Host ('Charts        : ' + $health.cachedCharts)
    Write-Host ('Pending Queue : ' + $health.queue)
    if ($health.lastCloudOkAt) { Write-Host ('Last Cloud OK : ' + $health.lastCloudOkAt) }
    if ($health.lastCloudError) { Write-Host ('Cloud Warning : ' + $health.lastCloudError) -ForegroundColor Yellow }
  } elseif ($hubProcess) {
    Write-Host 'LOCAL HUB STATUS : RUNNING (health check unavailable)' -ForegroundColor Yellow
    Write-Host ('Process PID    : ' + $hubProcess.ProcessId)
  } elseif ($portOwner) {
    Write-Host 'LOCAL HUB STATUS : PORT 8787 IN USE' -ForegroundColor Yellow
    Write-Host ('Port Owner PID : ' + $portOwner.OwningProcess)
  } else {
    Write-Host 'LOCAL HUB STATUS : STOPPED' -ForegroundColor Red
  }
  Write-Host ''
  Write-Host 'This PC        : http://127.0.0.1:8787'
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
  Write-Host ' [8] Reconfigure Sync Token'
  Write-Host ' [9] Exit'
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
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StopScript -ManualStop | Out-Host
      Start-Sleep -Seconds 1
    }
    '4' { Start-Sleep -Milliseconds 300 }
    '5' {
      if (-not (Get-HubHealth)) {
        Write-Host 'Local Hub is not running. Start it first.' -ForegroundColor Yellow
        Start-Sleep -Seconds 2
      } else {
        Start-Process 'http://127.0.0.1:8787'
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
      $branch = (& git branch --show-current).Trim()
      if (-not $branch) {
        Write-Host 'Update aborted: repository is in a detached HEAD state. No changes were made.' -ForegroundColor Red
        Read-Host 'Press Enter to return to the Local Hub Control'
        continue
      }
      Write-Host ('Updating current GitHub branch: ' + $branch) -ForegroundColor Cyan
      & git pull --ff-only origin $branch | Out-Host
      if ($LASTEXITCODE -ne 0) {
        Write-Host 'Update failed. Your existing data and project files were preserved.' -ForegroundColor Red
        Read-Host 'Press Enter to return'
        continue
      }
      & npm install | Out-Host
      if ($LASTEXITCODE -ne 0) {
        Write-Host 'Dependency install failed. Check logs before restarting.' -ForegroundColor Red
        Read-Host 'Press Enter to return'
        continue
      }
      Ensure-StaffShortcut
      Write-Host 'Staff shortcut updated: OB-Gyne Clinic Portal' -ForegroundColor Green
      Write-Host 'Update finished. Restarting Local Hub...' -ForegroundColor Cyan
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StopScript | Out-Host
      Start-Sleep -Seconds 1
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StartScript | Out-Host
      Start-Sleep -Seconds 2
    }
    '8' {
      Clear-Host
      Write-Host '========================================================' -ForegroundColor DarkGreen
      Write-Host '          RECONFIGURE SUPABASE SYNC TOKEN' -ForegroundColor Green
      Write-Host '========================================================' -ForegroundColor DarkGreen
      Write-Host ''
      Write-Host 'Enter the SAME IMPORT_ADMIN_TOKEN currently configured in Netlify.'
      Write-Host 'The token will not be displayed while typing.'
      Write-Host ''

      $secure = Read-Host 'Sync Authorization Token' -AsSecureString
      $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
      try { $newToken = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }

      if ([string]::IsNullOrWhiteSpace($newToken)) {
        Write-Host 'Token cannot be empty.' -ForegroundColor Red
        Start-Sleep -Seconds 2
      } else {
        Write-Host ''
        Write-Host 'Validating token with Netlify...' -ForegroundColor Cyan
        try {
          $body = @{ action = 'authorize'; token = $newToken } | ConvertTo-Json -Compress
          $response = Invoke-WebRequest -Uri 'https://obgyne-patient-portalv2.netlify.app/.netlify/functions/sync-snapshot' -Method POST -ContentType 'application/json' -Body $body -TimeoutSec 10 -UseBasicParsing
          if ($response.StatusCode -ne 200) { throw ('HTTP ' + $response.StatusCode) }

          $envFile = Join-Path $RepoRoot '.env'
          $lines = @()
          if (Test-Path $envFile) { $lines = Get-Content $envFile }
          $found = $false
          $updated = foreach ($line in $lines) {
            if ($line -match '^IMPORT_ADMIN_TOKEN=') {
              $found = $true
              'IMPORT_ADMIN_TOKEN=' + $newToken
            } else {
              $line
            }
          }
          if (-not $found) { $updated += 'IMPORT_ADMIN_TOKEN=' + $newToken }
          if (-not ($updated -match '^NETLIFY_ORIGIN=')) { $updated += 'NETLIFY_ORIGIN=https://obgyne-patient-portalv2.netlify.app' }
          if (-not ($updated -match '^LOCAL_HUB_PORT=')) { $updated += 'LOCAL_HUB_PORT=8787' }
          if (-not ($updated -match '^LOCAL_HUB_HOST=')) { $updated += 'LOCAL_HUB_HOST=0.0.0.0' }
          Set-Content -Path $envFile -Value $updated -Encoding utf8

          Write-Host 'Token accepted by Netlify and saved locally.' -ForegroundColor Green
          Write-Host 'Restarting Local Hub...' -ForegroundColor Cyan
          & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StopScript | Out-Null
          Start-Sleep -Seconds 1
          & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $StartScript | Out-Null
          Start-Sleep -Seconds 3

          $health = Get-HubHealth
          if ($health) {
            Write-Host 'Local Hub restarted successfully.' -ForegroundColor Green
          } else {
            Write-Host 'Token was saved, but the Local Hub did not respond after restart. Check Server Logs.' -ForegroundColor Yellow
          }
        } catch {
          Write-Host ''
          $statusCode = $null
          $responseText = ''
          if ($_.Exception.Response) {
            try { $statusCode = [int]$_.Exception.Response.StatusCode } catch {}
            try {
              $reader = New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())
              $responseText = $reader.ReadToEnd()
              $reader.Close()
            } catch {}
          }
          if ($statusCode -eq 401) {
            Write-Host 'Netlify rejected the token (HTTP 401).' -ForegroundColor Red
            Write-Host 'Verify IMPORT_ADMIN_TOKEN in the Netlify environment for the production site.'
          } elseif ($statusCode) {
            Write-Host ('Netlify returned HTTP ' + $statusCode + '. This does NOT necessarily mean the token is wrong.') -ForegroundColor Red
          } else {
            Write-Host 'Could not complete the Netlify request. The token has NOT been verified.' -ForegroundColor Red
            Write-Host ('Network or TLS error: ' + $_.Exception.Message)
          }
          if ($responseText) {
            try {
              $serverError = ($responseText | ConvertFrom-Json).error
              if ($serverError) { Write-Host ('Server error: ' + $serverError) }
            } catch {}
          }
          Write-Host 'The previous local token configuration was not changed.'
        }
        Write-Host ''
        Read-Host 'Press Enter to return to the Local Hub Control'
      }
    }
    '9' { break }
    default {
      Write-Host 'Invalid selection.' -ForegroundColor Yellow
      Start-Sleep -Seconds 1
    }
  }
}