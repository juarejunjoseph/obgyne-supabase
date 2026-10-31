#requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $RepoRoot
Write-Host ''
Write-Host 'OB-Gyne Clinic Local Hub - Windows Installer' -ForegroundColor Cyan
Write-Host ('Repository: ' + $RepoRoot)
Write-Host ''
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js is not installed. Install Node.js LTS, then run this installer again.' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'npm was not found. Reinstall Node.js LTS with npm enabled.' }
Write-Host '[1/6] Installing Node dependencies...'
& npm install
if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
$EnvFile = Join-Path $RepoRoot '.env'
if (-not (Test-Path $EnvFile)) {
  Write-Host '[2/6] Creating Local Hub configuration...'
  $secure = Read-Host 'Paste the same IMPORT_ADMIN_TOKEN configured in Netlify' -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  if ([string]::IsNullOrWhiteSpace($token)) { throw 'IMPORT_ADMIN_TOKEN cannot be empty.' }
  $envLines = @(
    ('IMPORT_ADMIN_TOKEN=' + $token),
    'NETLIFY_ORIGIN=https://obgyne-patient-portalv2.netlify.app',
    'LOCAL_HUB_PORT=8787',
    'LOCAL_HUB_HOST=0.0.0.0'
  )
  Set-Content -Path $EnvFile -Value $envLines -Encoding utf8
  & icacls $EnvFile /inheritance:r /grant:r ($env:USERNAME + ':(R,W)') 'Administrators:(F)' 'SYSTEM:(F)' | Out-Null
} else {
  Write-Host '[2/7] Existing .env found. Checking Local Hub token configuration.'
  $lines = Get-Content $EnvFile
  $tokenLine = $lines | Where-Object { $_ -match '^(IMPORT_ADMIN_TOKEN|INITIATE_ADMIN_TOKEN|Initiate_admin_token)=' } | Select-Object -First 1

  if ($tokenLine) {
    $token = ($tokenLine -split '=',2)[1].Trim()
  } else {
    $token = ''
  }

  if ([string]::IsNullOrWhiteSpace($token)) {
    $secure = Read-Host 'Enter the same IMPORT_ADMIN_TOKEN configured in Netlify' -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
  }

  if ([string]::IsNullOrWhiteSpace($token)) { throw 'Sync Authorization Token cannot be empty.' }

  $normalized = @()
  $tokenWritten = $false
  foreach ($line in $lines) {
    if ($line -match '^(IMPORT_ADMIN_TOKEN|INITIATE_ADMIN_TOKEN|Initiate_admin_token)=') {
      if (-not $tokenWritten) {
        $normalized += ('IMPORT_ADMIN_TOKEN=' + $token)
        $tokenWritten = $true
      }
    } else {
      $normalized += $line
    }
  }
  if (-not $tokenWritten) { $normalized += ('IMPORT_ADMIN_TOKEN=' + $token) }
  if (-not ($normalized -match '^NETLIFY_ORIGIN=')) { $normalized += 'NETLIFY_ORIGIN=https://obgyne-patient-portalv2.netlify.app' }
  if (-not ($normalized -match '^LOCAL_HUB_PORT=')) { $normalized += 'LOCAL_HUB_PORT=8787' }
  if (-not ($normalized -match '^LOCAL_HUB_HOST=')) { $normalized += 'LOCAL_HUB_HOST=0.0.0.0' }

  Set-Content -Path $EnvFile -Value $normalized -Encoding utf8
}
Write-Host '[3/7] Validating Sync Authorization Token with Netlify...'
try {
  $body = @{ action = 'authorize'; token = $token } | ConvertTo-Json -Compress
  $response = Invoke-WebRequest -Uri 'https://obgyne-patient-portalv2.netlify.app/.netlify/functions/sync-snapshot' -Method POST -ContentType 'application/json' -Body $body -TimeoutSec 15 -UseBasicParsing
  if ($response.StatusCode -ne 200) { throw ('HTTP ' + $response.StatusCode) }
  Write-Host 'Token accepted by Netlify.' -ForegroundColor Green
} catch {
  throw 'The Sync Authorization Token was not accepted by Netlify. Check the current IMPORT_ADMIN_TOKEN in Netlify and run the installer again.'
}

Write-Host '[4/7] Creating Windows Firewall rule for TCP 8787...'
$ruleName = 'OB-Gyne Clinic Local Hub TCP 8787'
Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP -LocalPort 8787 -Action Allow -Profile Private | Out-Null
Write-Host '[5/7] Registering Local Hub to start automatically when this Windows user logs in...'
$taskName = 'OBGyne Clinic Local Hub'
$startScript = Join-Path $RepoRoot 'scripts\windows\Start-LocalHub.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $startScript + '" -Startup')
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host '[6/7] Creating Staff and Administrator desktop shortcuts...'
$desktop = [Environment]::GetFolderPath('Desktop')
$shell = New-Object -ComObject WScript.Shell

# Remove the old technical shortcut name so Staff sees only the simple portal launcher.
$oldShortcut = Join-Path $desktop 'OB-Gyne Local Hub Control.lnk'
if (Test-Path $oldShortcut) { Remove-Item $oldShortcut -Force -ErrorAction SilentlyContinue }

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
Write-Host '[7/8] Starting Local Hub now...'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $startScript
Start-Sleep -Seconds 2
Write-Host '[8/8] Testing Local Hub...'
try {
  $health = Invoke-RestMethod -Uri 'http://localhost:8787/health' -TimeoutSec 5
  Write-Host 'Local Hub is RUNNING.' -ForegroundColor Green
  Write-Host ('Cached Patients: ' + $health.cachedPatients)
  Write-Host ('Pending Local Queue: ' + $health.queue)
} catch {
  Write-Host 'Local Hub installed, but the health test did not respond yet.' -ForegroundColor Yellow
}
$lanIp = (Get-NetIPAddress -AddressFamily IPv4 -InterfaceAlias 'Wi-Fi' -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '169.254*' } | Select-Object -First 1 -ExpandProperty IPAddress)
Write-Host ''
Write-Host 'Installation complete.' -ForegroundColor Green
Write-Host 'Local portal on this PC: http://localhost:8787'
if ($lanIp) { Write-Host ('Clinic Wi-Fi portal: http://' + $lanIp + ':8787') }
Write-Host ('Windows Task: ' + $taskName)
Write-Host 'The Local Hub will start automatically when this Windows user logs in.'