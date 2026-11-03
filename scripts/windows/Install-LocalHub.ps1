#requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 can negotiate older TLS defaults; enforce TLS 1.2.
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $RepoRoot
$Netlify = 'https://obgyne-patient-portalv2.netlify.app'
$EnvFile = Join-Path $RepoRoot '.env'

Write-Host ''
Write-Host 'OB-Gyne Clinic Local Hub - Windows Alpha.28 Test Installer' -ForegroundColor Cyan
Write-Host ('Repository: ' + $RepoRoot)
Write-Host 'No existing patient records, browser storage, or local-hub-data files will be deleted.' -ForegroundColor Yellow
Write-Host ''

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js LTS is required. Install it from nodejs.org and retry.' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'npm is required. Reinstall Node.js LTS with npm and retry.' }
Write-Host '[1/7] Installing required Node packages...'
& npm install
if ($LASTEXITCODE -ne 0) { throw 'npm install failed. Check your internet and npm output.' }

$existingLines = @()
if (Test-Path $EnvFile) { $existingLines = @(Get-Content $EnvFile) }
$tokenLine = @($existingLines | Where-Object { $_ -match '^(IMPORT_ADMIN_TOKEN|INITIATE_ADMIN_TOKEN|Initiate_admin_token)=' } | Select-Object -First 1)
$token = if ($tokenLine.Count) { (($tokenLine[0] -split '=',2)[1]).Trim() } else { '' }

function Read-SecretToken {
  $secure = Read-Host 'Enter your CURRENT Netlify IMPORT_ADMIN_TOKEN (hidden; never saved in this installer)' -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

function Test-ClinicToken([string]$candidate) {
  if ([string]::IsNullOrWhiteSpace($candidate)) { return @{ ok = $false; code = 401; message = 'Token is empty.' } }
  try {
    $body = @{ action = 'authorize'; token = $candidate } | ConvertTo-Json -Compress
    $response = Invoke-WebRequest -Uri ($Netlify + '/.netlify/functions/sync-snapshot') -Method POST -ContentType 'application/json' -Body $body -UseBasicParsing -TimeoutSec 20
    $payload = $response.Content | ConvertFrom-Json
    if ($response.StatusCode -eq 200 -and $payload.ok -and $payload.authorized) { return @{ ok = $true; code = 200; message = 'Netlify confirmed authorization.' } }
    return @{ ok = $false; code = $response.StatusCode; message = 'Netlify did not return an authorized session.' }
  } catch {
    $code = 0
    if ($_.Exception.Response) { try { $code = [int]$_.Exception.Response.StatusCode } catch {} }
    if ($code -eq 401) { return @{ ok = $false; code = 401; message = 'Netlify rejected this token (HTTP 401). Verify the current production IMPORT_ADMIN_TOKEN.' } }
    if ($code -ne 0) { return @{ ok = $false; code = $code; message = ('Netlify returned HTTP ' + $code + '. Check the deployed Netlify function/environment; the token may be correct.') } }
    return @{ ok = $false; code = 0; message = ('Could not reach Netlify: ' + $_.Exception.Message) }
  }
}

Write-Host '[2/7] Verifying one-time Local Hub cloud authorization...'
Write-Host 'A Netlify timeout is a NETWORK error, not evidence of an incorrect token.' -ForegroundColor Cyan
$verified = $false
$deferredValidation = $false
for ($attempt = 1; $attempt -le 3; $attempt++) {
  if (-not $token) { $token = Read-SecretToken }
  $result = Test-ClinicToken $token
  if ($result.ok) { $verified = $true; break }
  Write-Host ('Authorization check: ' + $result.message) -ForegroundColor Yellow
  if ($result.code -ne 401) {
    Write-Host 'Netlify cannot confirm authorization at this time. Do NOT reset npm or delete the clinic database.' -ForegroundColor Yellow
    Write-Host 'You may install the local portal now, but cloud upload/download is NOT VERIFIED.' -ForegroundColor Yellow
    Write-Host 'Check Wi-Fi, firewall/proxy/VPN, Windows date/time, and access to Netlify.' -ForegroundColor Yellow
    $proceed = Read-Host 'Type LOCAL to finish installation with cloud authorization PENDING, or press Enter to stop'
    if ($proceed -cne 'LOCAL') {
      throw 'Installation stopped safely; the old token and local data were preserved.'
    }
    $deferredValidation = $true
    break
  }
  $token = ''
}
if (-not $verified -and -not $deferredValidation) { throw 'Netlify rejected the token after 3 attempts. Previous configuration was preserved.' }
if ($verified) {
  Write-Host 'Cloud authorization confirmed.' -ForegroundColor Green
} else {
  Write-Host 'Local-only setup mode: token saved on this PC but NOT confirmed by Netlify.' -ForegroundColor Yellow
  Write-Host 'Do not assume new patient or inventory records are shared until sync confirms.' -ForegroundColor Yellow
}

Write-Host '[3/7] Saving protected Local Hub configuration...'
$updated = @($existingLines | Where-Object {
  $_ -notmatch '^(IMPORT_ADMIN_TOKEN|INITIATE_ADMIN_TOKEN|Initiate_admin_token|NETLIFY_ORIGIN|LOCAL_HUB_PORT|LOCAL_HUB_HOST)='
})
$updated += 'IMPORT_ADMIN_TOKEN=' + $token
$updated += 'NETLIFY_ORIGIN=' + $Netlify
$updated += 'LOCAL_HUB_PORT=8787'
# Local-only test mode. Do not publish PHI-bearing local endpoints over the clinic Wi-Fi.
$updated += 'LOCAL_HUB_HOST=127.0.0.1'
Set-Content -Path $EnvFile -Value $updated -Encoding UTF8
& icacls $EnvFile /inheritance:r /grant:r ($env:USERNAME + ':(R,W)') 'Administrators:(F)' 'SYSTEM:(F)' | Out-Null
$token = $null

Write-Host '[4/7] Checking previous Local Hub and Windows task...'
$oldHealth = $null
try { $oldHealth = Invoke-RestMethod 'http://127.0.0.1:8787/health' -TimeoutSec 3 } catch {}
if ($oldHealth -and $oldHealth.service -eq 'OB-Gyne Clinic Local Hub' -and [int]$oldHealth.queue -gt 0) {
  throw 'Old Local Hub still holds pending disk-queued records. Preserve/sync its data before replacing the running service. The new configuration has been saved, but old data was NOT erased.'
}
$listener = @(Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1)
if ($listener.Count) {
  $oldPid = [int]$listener[0].OwningProcess
  $oldProcess = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $oldPid) -ErrorAction SilentlyContinue
  if (-not $oldProcess -or [string]$oldProcess.CommandLine -notmatch 'local-hub[\\/]+server\.mjs') {
    throw ('TCP 8787 is occupied by another program (PID ' + $oldPid + '). No process was stopped.')
  }
  Stop-Process -Id $oldPid -Force -ErrorAction Stop
  Write-Host 'Stopped the previous recognized OB-Gyne Local Hub process.' -ForegroundColor Yellow
}
$taskName = 'OBGyne Clinic Local Hub'
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($task) { Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue }
# A previous installer may have opened a firewall port; localhost-only test mode needs none.
Get-NetFirewallRule -DisplayName 'OB-Gyne Clinic Local Hub TCP 8787' -ErrorAction SilentlyContinue |
  Remove-NetFirewallRule -ErrorAction SilentlyContinue

Write-Host '[5/7] Registering automatic startup and desktop shortcuts...'
$startScript = Join-Path $RepoRoot 'scripts\windows\Start-LocalHub.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $startScript + '" -Startup')
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
$desktop = [Environment]::GetFolderPath('Desktop')
$shell = New-Object -ComObject WScript.Shell
$staff = $shell.CreateShortcut((Join-Path $desktop 'OB-Gyne Clinic Portal.lnk'))
$staff.TargetPath = 'powershell.exe'
$staff.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $RepoRoot 'scripts\windows\Staff-Open-Clinic.ps1') + '"'
$staff.WorkingDirectory = $RepoRoot
$staff.Description = 'Open the OB-Gyne Clinic Portal locally'
$staff.Save()
$admin = $shell.CreateShortcut((Join-Path $desktop 'OB-Gyne Local Hub Control (Admin).lnk'))
$admin.TargetPath = Join-Path $RepoRoot 'scripts\windows\Secretary-LocalHub-Control.cmd'
$admin.WorkingDirectory = $RepoRoot
$admin.Description = 'Start, stop, troubleshoot, and update the Local Hub'
$admin.Save()

Write-Host '[6/7] Starting the Local Hub...'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $startScript | Out-Host
Start-Sleep -Seconds 3
Write-Host '[7/7] Verifying startup...'
try {
  $health = Invoke-RestMethod 'http://127.0.0.1:8787/health' -TimeoutSec 8
  if ($health.service -ne 'OB-Gyne Clinic Local Hub') { throw 'Wrong process responded on port 8787.' }
  Write-Host ('Local Hub running: version ' + $health.version) -ForegroundColor Green
  if ($deferredValidation) {
    Write-Host 'CLOUD AUTHORIZATION: NOT VERIFIED. Open Admin Control > Reconfigure Sync Token after Netlify is reachable.' -ForegroundColor Yellow
  }
  Write-Host ('Cloud queue: ' + $health.queue + ', cached patients: ' + $health.cachedPatients)
  if ($health.lastCloudError) { Write-Host ('Cloud warning: ' + $health.lastCloudError) -ForegroundColor Yellow }
} catch {
  Write-Host ('Local Hub failed health check: ' + $_.Exception.Message) -ForegroundColor Red
  throw 'Installation files are preserved; check Local Hub Control > Server Logs. Do not clear browser data.'
}
Write-Host ''
Write-Host 'Installed. Open OB-Gyne Clinic Portal on your desktop or http://127.0.0.1:8787' -ForegroundColor Green
Write-Host 'Use the SAME address every time to retain the browser login and pending queue.' -ForegroundColor Yellow
