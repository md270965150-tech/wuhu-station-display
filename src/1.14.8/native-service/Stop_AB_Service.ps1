$ErrorActionPreference = 'Stop'
$target = Join-Path $env:LOCALAPPDATA 'B30VoiceServiceAB\1.7.7'
$script = Join-Path $target 'B30VoiceBridge.ps1'
Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($script) } | ForEach-Object { Stop-Process -Id $_.ProcessId }
# Manual recovery only: retain logs, executables, browser storage and all records.
$reg = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.b30.voice_bridge_ab'
if ((Test-Path $reg) -and (Get-Item $reg).GetValue('') -eq (Join-Path $target 'com.b30.voice_bridge_ab.json')) { Remove-Item $reg }
$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\B30VoiceServiceAB.vbs'
if ((Test-Path $startup) -and (Get-FileHash $startup).Hash -eq (Get-FileHash (Join-Path $target 'Start_AB_Service.vbs')).Hash) { Remove-Item $startup }
