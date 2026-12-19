# Install only the separately named AB service. Never modifies the old R8 service.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Join-Path $env:LOCALAPPDATA 'B30VoiceServiceAB'
$target = Join-Path $root '1.7.7'
$nativeName = 'com.b30.voice_bridge_ab'
$regPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$nativeName"
$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\B30VoiceServiceAB.vbs'
$created = New-Object Collections.Generic.List[Diagnostics.Process]
$staging = $null
$registered = $false
$startupWritten = $false
$log = Join-Path $env:TEMP 'B30_AB_177_install.log'
function Note([string]$Text) { Add-Content -Encoding UTF8 -Path $log -Value ((Get-Date -Format 's') + ' ' + $Text) }
function Assert-PlainDirectory([string]$Path) {
  $item = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
  while ($null -ne $item) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "reparse point not allowed: $($item.FullName)" }
    $item = $item.Parent
  }
}
function Read-Health([string]$Zone) {
  $port = if ($Zone -eq 'A') { 8768 } else { 8769 }
  $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:$port/health")
  $request.Proxy = $null
  $request.AllowAutoRedirect = $false
  $request.Timeout = 800
  $request.ReadWriteTimeout = 800
  $response = $null
  try {
    $response = $request.GetResponse()
    $reader = New-Object IO.StreamReader($response.GetResponseStream())
    try { $data = ConvertFrom-Json ($reader.ReadToEnd()) } finally { $reader.Dispose() }
    if ($data.protocol -ne 2 -or $data.zone -ne $Zone -or $data.version -ne '1.4.0' -or $data.service -ne 'B30VoiceBridge') { throw 'incompatible service on AB port' }
    return $true
  } finally { if ($null -ne $response) { $response.Dispose() } }
}
function Test-PortFree([int]$Port) {
  $probe = New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback, $Port)
  try { $probe.Start(); return $true } catch { return $false } finally { $probe.Stop() }
}
function Read-FrameBytes([IO.Stream]$Stream, [int]$Count, [Diagnostics.Stopwatch]$Clock) {
  $bytes = New-Object byte[] $Count
  $offset = 0
  while ($offset -lt $Count) {
    $left = 6000 - $Clock.ElapsedMilliseconds
    if ($left -le 0) { throw 'native frame deadline expired' }
    $read = $Stream.BeginRead($bytes, $offset, $Count - $offset, $null, $null)
    try {
      if (-not $read.AsyncWaitHandle.WaitOne([int]$left)) { throw 'native frame timeout' }
      $n = $Stream.EndRead($read)
    } finally { $read.AsyncWaitHandle.Close() }
    if ($n -le 0) { throw 'native frame truncated' }
    $offset += $n
  }
  return ,$bytes
}
function Test-Native([string]$Exe) {
  $info = New-Object Diagnostics.ProcessStartInfo
  $info.FileName = $Exe
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $process = New-Object Diagnostics.Process
  $process.StartInfo = $info
  try {
    if (-not $process.Start()) { throw 'native host did not start' }
    $bytes = [Text.Encoding]::UTF8.GetBytes('{"action":"health","protocol":2}')
    $prefix = [BitConverter]::GetBytes([int]$bytes.Length)
    $process.StandardInput.BaseStream.Write($prefix,0,4)
    $process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length)
    $process.StandardInput.BaseStream.Flush()
    $process.StandardInput.BaseStream.Close()
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $header = Read-FrameBytes $process.StandardOutput.BaseStream 4 $clock
    $length = [BitConverter]::ToInt32($header,0)
    if ($length -le 0 -or $length -gt 32768) { throw 'invalid native frame size' }
    $body = Read-FrameBytes $process.StandardOutput.BaseStream $length $clock
    $reply = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString($body))
    if (-not $reply.ok -or $reply.version -ne '1.5.0' -or $reply.protocol -ne 2 -or 'A' -notin $reply.zones -or 'B' -notin $reply.zones) { throw 'native health failed' }
  } finally {
    if (-not $process.HasExited) { $null = $process.WaitForExit(500) }
    if (-not $process.HasExited) { $process.Kill() }
    $process.Dispose()
  }
}
try {
  Note 'start AB installer 1.7.7'
  if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) { throw 'requires Windows PowerShell 5.1' }
  Assert-PlainDirectory $PSScriptRoot
  foreach ($scriptFile in (Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.ps1')) {
    $tokens = $null; $parseErrors = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile($scriptFile.FullName, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count -gt 0) { throw ("PS5.1 parse failed: " + $scriptFile.Name + " " + $parseErrors[0].Message) }
  }
  Assert-PlainDirectory $env:LOCALAPPDATA
  Assert-PlainDirectory (Split-Path $startup)
  New-Item -ItemType Directory -Path $root -Force | Out-Null
  Assert-PlainDirectory $root
  # Refuse a competing registration rather than overwriting it.
  $manifestPath = Join-Path $target "$nativeName.json"
  if (Test-Path $regPath) {
    if ((Get-Item $regPath).GetValue('') -ne $manifestPath) { throw 'AB registration points to another installation; no changes made' }
  }
  $payload = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'service-payload.json') | ConvertFrom-Json
  foreach ($file in $payload.files) {
    if ($file.name -notmatch '^[A-Za-z0-9_.-]+$') { throw 'invalid payload name' }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $PSScriptRoot $file.name)).Hash -ne $file.sha256) { throw "payload mismatch: $($file.name)" }
  }
  if (Test-Path $target) {
    Assert-PlainDirectory $target
    foreach ($file in $payload.files) {
      if ((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $target $file.name)).Hash -ne $file.sha256) { throw 'existing AB version differs; it was not overwritten' }
    }
    if (-not (Test-Path (Join-Path $target 'B30VoiceNativeHost.exe'))) { throw 'existing AB installation incomplete; inspect it before recovery' }
  } else {
    $staging = Join-Path $root ('stage-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $staging | Out-Null
    foreach ($file in $payload.files) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file.name) -Destination $staging }
    $csc = @((Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),(Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')) | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $csc) { throw '.NET Framework C# compiler unavailable' }
    & $csc /nologo /target:exe /optimize+ /reference:System.Web.Extensions.dll "/out:$(Join-Path $staging 'B30VoiceNativeHost.exe')" (Join-Path $staging 'B30VoiceNativeHost.cs') 2>&1 | Out-File -Append -Encoding UTF8 $log
    if ($LASTEXITCODE -ne 0) { throw 'native compilation failed; see installer log' }
    Move-Item -LiteralPath $staging -Destination $target
    $staging = $null
  }
  foreach ($zone in @('A','B')) {
    $port = if ($zone -eq 'A') { 8768 } else { 8769 }
    if (-not (Test-PortFree $port)) {
      $null = Read-Health $zone
      # Same health alone is not enough: require the installed script path.
      $owned = Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains((Join-Path $target 'B30VoiceBridge.ps1')) -and $_.CommandLine.Contains("-Zone $zone") }
      if (-not $owned) { throw 'AB port owned by an unrecognized process; no process was stopped' }
    } else {
      $arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "' + (Join-Path $target 'B30VoiceBridge.ps1') + '" -Zone ' + $zone + ' -Port ' + $port
      # No -Wait: wait only for bounded health checks, never the resident tree.
      $child = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $arguments -WindowStyle Hidden -PassThru
      $created.Add($child)
      $healthy = $false
      $watch = [Diagnostics.Stopwatch]::StartNew()
      while ($watch.ElapsedMilliseconds -lt 8000 -and -not $child.HasExited) {
        try { $healthy = Read-Health $zone; break } catch { Start-Sleep -Milliseconds 250 }
      }
      if (-not $healthy) { throw "worker $zone failed to start; check script execution policy and bridge log" }
    }
  }
  Test-Native (Join-Path $target 'B30VoiceNativeHost.exe')
  Note 'local bridge health and direct Native frame test passed; Microsoft/Chrome acceptance still pending'
  $manifest = [ordered]@{ name=$nativeName; description='B30 R8-derived A/B voice service'; path=(Join-Path $target 'B30VoiceNativeHost.exe'); type='stdio'; allowed_origins=@('chrome-extension://ppmnbomjpgoibpklpndgpbjjcedpdcfe/') }
  [IO.File]::WriteAllText($manifestPath,($manifest | ConvertTo-Json -Depth 4),(New-Object Text.UTF8Encoding($false)))
  $startSource = Join-Path $target 'Start_AB_Service.vbs'
  if (Test-Path $startup) {
    if ((Get-FileHash $startup).Hash -ne (Get-FileHash $startSource).Hash) { throw 'existing AB startup entry differs; it was not overwritten' }
  } else {
    Copy-Item -LiteralPath $startSource -Destination $startup
    $startupWritten = $true
  }
  if (-not (Test-Path $regPath)) {
    New-Item -Path $regPath -Force | Out-Null
    $registered = $true
    Set-Item -Path $regPath -Value $manifestPath
  }
  Note 'PASS installation only. Reload extension, refresh station page, then run A/B online tests in Chrome.'
  exit 0
} catch {
  Note ('FAIL ' + $_.Exception.Message)
  foreach ($child in $created) { try { if (-not $child.HasExited) { $child.Kill() } } catch { } }
  if ($registered) { Remove-Item -LiteralPath $regPath -ErrorAction SilentlyContinue }
  if ($startupWritten) { Remove-Item -LiteralPath $startup -ErrorAction SilentlyContinue }
  if ($staging -and (Test-Path $staging)) { Remove-Item -LiteralPath $staging -Recurse -Force }
  exit 1
}
