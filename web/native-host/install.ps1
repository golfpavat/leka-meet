<#
.SYNOPSIS
  Install the Chrome native messaging host for Leka_Meet on Windows.

.DESCRIPTION
  - Requires Node.js >= 18 (node.exe) on PATH.
  - Generates native-host\Leka_Meet-native-host.cmd (Windows launcher; no shebang on Windows).
  - Writes com.meet_transcriber.native_host.json (absolute path, proper JSON escaping).
  - Registers HKCU native-messaging keys for Chrome / Edge / Vivaldi / Chromium / Brave.
  - No admin required (HKCU). Restart the browser afterwards.

.PARAMETER ExtensionId
  One or more extension ids the helper should answer (comma-separated). The Chrome Web
  Store copy and an unpacked (developer) copy have different ids; list every one you use.
  The store ids in $StoreIds below are always included.

.PARAMETER Browsers
  Which browsers to register. Default: Chrome,Edge,Vivaldi,Chromium,Brave.

.EXAMPLE
  .\native-host\install.ps1
  .\native-host\install.ps1 -ExtensionId abcdefghijklmnopabcdefghijklmnop,bcdefghijklmnopabcdefghijklmnopa

.NOTES
  Native messaging host name must match NATIVE_HOST_NAME in lib/types.js:
    com.meet_transcriber.native_host
  allowed_origins lists chrome-extension://<id>/ for every id.
#>

[CmdletBinding()]
param(
  [string[]]$ExtensionId = @(),

  [ValidateSet('Chrome','Edge','Vivaldi','Chromium','Brave')]
  [string[]]$Browsers = @('Chrome','Edge','Vivaldi','Chromium','Brave')
)

$ErrorActionPreference = 'Stop'
$HostName = 'com.meet_transcriber.native_host'

# Store-published ids, always allowed. Fill in once the extension is published.
$StoreIds = @('dihaladdklfbclecpaopffdgpoccjigi')  # Chrome Web Store

$Ids = @(($StoreIds + $ExtensionId) -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Select-Object -Unique)
if (-not $Ids.Count) { throw "Pass -ExtensionId <id>[,<id>...] (find it at chrome://extensions with Developer mode on)." }
foreach ($id in $Ids) { if ($id -cnotmatch '^[a-p]{32}$') { throw "Not an extension id: '$id' (32 letters a-p)" } }

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$HostJs   = Join-Path $ScriptDir 'Leka_Meet-native-host.js'
$Wrapper  = Join-Path $ScriptDir 'Leka_Meet-native-host.cmd'
$JsonPath = Join-Path $ScriptDir "$HostName.json"

if (-not (Test-Path $HostJs)) { throw "native host script not found: $HostJs" }

# --- locate node.exe ---
$nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCmd) { $nodeCmd = Get-Command node -ErrorAction SilentlyContinue }
if (-not $nodeCmd) { throw "node.exe not found on PATH. Install Node.js >= 18." }
$NodeBin = $nodeCmd.Source
$NodeDir = Split-Path -Parent $NodeBin
# enforce Node >= 18 (host uses node: builtins, fs.rmSync, etc.)
$nodeVerRaw = (& $NodeBin --version) 2>$null
if ($nodeVerRaw -match 'v(\d+)') { if ([int]$Matches[1] -lt 18) { throw "Node >= 18 required; found $nodeVerRaw" } }
Write-Host "node: $NodeBin ($nodeVerRaw)"

# --- unblock downloaded file (Windows Mark-of-the-Web) ---
try { Unblock-File -Path $HostJs -ErrorAction SilentlyContinue } catch { }

# --- generate .cmd wrapper (Windows can't exec .js / shebang) ---
$nodeDirEscaped = $NodeDir.Replace('%','%%')   # inside .cmd, % must be escaped
$userLocal = "$env:USERPROFILE\.local\bin"
$cmd = @"
@echo off
setlocal
set "PATH=$nodeDirEscaped;$userLocal;%PATH%"
"$NodeBin" "$HostJs" %*
endlocal
"@
Set-Content -Path $Wrapper -Value $cmd -Encoding ASCII
Write-Host "wrapper: $Wrapper"

# --- host manifest JSON (proper escaping via ConvertTo-Json) ---
$manifest = [ordered]@{
  name           = $HostName
  description    = 'Leka_Meet helper (open and trash saved folders, local AI CLIs)'
  path           = $Wrapper
  type           = 'stdio'
  allowed_origins = @($Ids | ForEach-Object { "chrome-extension://$_/" })
}
# ConvertTo-Json escapes backslashes; ensure absolute Windows path
$json = $manifest | ConvertTo-Json -Depth 5
Set-Content -Path $JsonPath -Value $json -Encoding UTF8
Write-Host "manifest: $JsonPath"

# --- register HKCU for chosen browsers ---
$regRoots = @{
  Chrome   = 'HKCU:\SOFTWARE\Google\Chrome\NativeMessagingHosts'
  Edge     = 'HKCU:\SOFTWARE\Microsoft\Edge\NativeMessagingHosts'
  Vivaldi  = 'HKCU:\SOFTWARE\Vivaldi\NativeMessagingHosts'
  Brave    = 'HKCU:\SOFTWARE\BraveSoftware\Brave-Browser\NativeMessagingHosts'
  Chromium = 'HKCU:\SOFTWARE\Chromium\NativeMessagingHosts'
}

foreach ($b in $Browsers) {
  $root = $regRoots[$b]
  $key  = Join-Path $root $HostName
  if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
  Set-ItemProperty -Path $key -Name '(Default)' -Value $JsonPath
  Write-Host "registered $b -> $key"
}

Write-Host ""
Write-Host "Done. Fully QUIT and restart your browser."
Write-Host "Test in the extension: Local CLI provider -> Test native host."
Write-Host ""
Write-Host "NOTE: Native host JSON + registry do NOT make CLI spawn fully Windows-safe."
Write-Host "If local CLI fails on Windows shims (.cmd/.bat), my host currently uses"
Write-Host "spawn(shell:false); a Windows-safe resolveSpawnCommand port is needed. See README."
