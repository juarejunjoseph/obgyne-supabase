#requires -RunAsAdministrator
$ErrorActionPreference = 'SilentlyContinue'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$taskName = 'OBGyne Clinic Local Hub'
$ruleName = 'OB-Gyne Clinic Local Hub TCP 8787'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'Stop-LocalHub.ps1')
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
Write-Host 'OB-Gyne Local Hub startup task and firewall rule were removed.'
Write-Host 'Project files, .env, and local-hub-data were NOT deleted.'