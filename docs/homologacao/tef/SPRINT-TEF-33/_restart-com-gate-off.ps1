$ErrorActionPreference = 'Continue'
# TEF-33 — gate OFF para homologação TEF-28 (permits tipados; sem gate global).
[Environment]::SetEnvironmentVariable('DESTAXA_REAL_TRANSACTION_ENABLED', '0', 'User')
$env:DESTAXA_REAL_TRANSACTION_ENABLED = '0'

$proj = 'CDS-SISTEMAS - PREPARAÇÃO IBS - CBS'
$procs = Get-CimInstance Win32_Process | Where-Object {
  $_.Name -match '^(electron|node)\.exe$' -and
  $_.CommandLine -and
  $_.CommandLine -like "*$proj*"
}

foreach ($p in $procs) {
  Write-Output ("kill name=$($p.Name) pid=$($p.ProcessId)")
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}

Start-Sleep -Seconds 2
Write-Output ("User=" + [Environment]::GetEnvironmentVariable('DESTAXA_REAL_TRANSACTION_ENABLED', 'User'))
Write-Output ("Process=" + $env:DESTAXA_REAL_TRANSACTION_ENABLED)
Write-Output 'ready-to-start'
