$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName PresentationFramework

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$StartScript = Join-Path $PSScriptRoot 'Start-LocalHub.ps1'
$HubBaseUrl = 'http://127.0.0.1:8787'
$PortalUrl = $HubBaseUrl + '/?localhub=1&v=27.0.0-alpha.28-syncsafe'

function Get-HubHealth {
  try { return Invoke-RestMethod -Uri ($HubBaseUrl + '/health') -TimeoutSec 2 } catch { return $null }
}

$health = Get-HubHealth

if (-not $health) {
  try {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $StartScript | Out-Null
  } catch {}
}

$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 500
  $health = Get-HubHealth
  if ($health) {
    $ready = $true
    break
  }
}

if (-not $ready) {
  [System.Windows.MessageBox]::Show(
    "The clinic system could not start.\n\nPlease check that this PC is connected to the clinic network and internet, then try again. If the problem continues, contact the administrator.",
    "OB-Gyne Clinic Portal",
    'OK',
    'Warning'
  ) | Out-Null
  exit 1
}

Start-Process $PortalUrl
exit 0
