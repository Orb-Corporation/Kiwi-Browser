param(
  [string]$DataName = "kiwi-test1",
  [switch]$Fresh,
  [string]$Exe = "C:\Users\Ananas\Desktop\Kiwi\Kiwi Browser\target\debug\kiwi.exe",
  [int]$Port = 9222
)
$ErrorActionPreference = "SilentlyContinue"
Get-Process kiwi | ForEach-Object {
  $_.CloseMainWindow() | Out-Null
  if (-not $_.WaitForExit(1200)) { $_.Kill() }
}
Start-Sleep -Milliseconds 600
$data = Join-Path $env:LOCALAPPDATA "Temp\opencode\$DataName"
if ($Fresh) { Remove-Item -Recurse -Force $data -ErrorAction SilentlyContinue }
$env:KIWI_DATA_DIR = $data
$env:KIWI_REMOTE_DEBUG_PORT = "$Port"
$env:KIWI_HIDE_CONSOLE = "1"
Start-Process -FilePath $Exe -WorkingDirectory (Split-Path $Exe) | Out-Null
Start-Sleep -Seconds 3
try {
  $t = Invoke-RestMethod "http://127.0.0.1:$Port/json"
  Write-Output ("running pid targets: " + (($t | ForEach-Object { $_.url }) -join ", "))
} catch {
  Write-Output "failed to reach CDP: $_"
}
