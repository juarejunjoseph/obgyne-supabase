$ErrorActionPreference = 'SilentlyContinue'
try {
  $health = Invoke-RestMethod -Uri 'http://localhost:8787/health' -TimeoutSec 3
  Write-Host ''
  Write-Host 'OB-Gyne Local Hub: RUNNING' -ForegroundColor Green
  Write-Host ('Version: ' + $health.version)
  Write-Host ('Cached Patients: ' + $health.cachedPatients)
  Write-Host ('Cached Charts: ' + $health.cachedCharts)
  Write-Host ('Local Pending Queue: ' + $health.queue)
  Write-Host ('Last Cloud OK: ' + $health.lastCloudOkAt)
  if ($health.lastCloudError) { Write-Host ('Last Cloud Error: ' + $health.lastCloudError) -ForegroundColor Yellow }
  Write-Host 'Local Portal: http://localhost:8787'
} catch {
  Write-Host ''
  Write-Host 'OB-Gyne Local Hub: NOT RUNNING' -ForegroundColor Red
  Write-Host 'Start it with: npm run local-hub'
  exit 1
}