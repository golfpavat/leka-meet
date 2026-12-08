# Installs the helper (a native messaging host) for Chrome, Edge, Vivaldi, Chromium, Brave and
# Firefox on Windows. No admin rights needed: files go to %LOCALAPPDATA%, keys to HKCU.
#
#   One line in PowerShell, nothing to unzip (use this copy's ID, shown in the side panel):
#     $env:HELPER_IDS='<extension-id>'; irm <repo>/release/install-helper.ps1 | iex
#   From the zip:
#     powershell -ExecutionPolicy Bypass -File install.ps1 [extension-id ...]
#   Remove it: add -Uninstall, or run  $env:HELPER_UNINSTALL='1'  before the one-line command.
#
# The helper answers only the extensions listed in its manifests: the Chrome Web Store ID
# below, every unpacked copy found in your browser profiles (an unpacked copy's ID comes from
# its folder path, so it differs on each computer), the IDs you pass, and the Firefox add-on
# ID below. Untested on Windows so far.

$AppName = 'Ai Leka'   # from release.json (scripts/apply-release.mjs)
$Slug = 'ai-leka'   # from release.json: the helper's folder name
$HostName = 'com.meet_transcriber.native_host'   # must match NATIVE_HOST_NAME in lib/types.js
$StoreIds = @('dihaladdklfbclecpaopffdgpoccjigi')   # Chrome Web Store
$FirefoxIds = @('leka-meet@leka.local')   # browser_specific_settings.gecko.id in web-firefox/manifest.json
$Embedded = $false   # package.sh sets $true in the one-file installer and adds Write-HelperPayload

# @@PAYLOAD@@

function Install-Helper {
  param([string[]]$Ids = @(), [switch]$Uninstall, [string]$Here = '')
  $ErrorActionPreference = 'Stop'
  $dir = Join-Path $env:LOCALAPPDATA $Slug
  $chromeKeys = [ordered]@{
    'Chrome'   = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts'
    'Edge'     = 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts'
    'Vivaldi'  = 'HKCU:\Software\Vivaldi\NativeMessagingHosts'
    'Chromium' = 'HKCU:\Software\Chromium\NativeMessagingHosts'
    'Brave'    = 'HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts'
  }
  $firefoxKey = 'HKCU:\Software\Mozilla\NativeMessagingHosts'

  if ($Uninstall) {
    foreach ($root in @($chromeKeys.Values) + @($firefoxKey)) {
      $key = Join-Path $root $HostName
      if (Test-Path $key) { Remove-Item -Path $key -Recurse -Force; Write-Host "removed $key" }
    }
    foreach ($f in 'native-host.js', 'find-extension-ids.js', 'run.cmd', 'chrome.json', 'firefox.json') {
      $p = Join-Path $dir $f
      if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force }
    }
    if ((Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -LiteralPath $dir -Force)) { Remove-Item -LiteralPath $dir -Force }
    Write-Host "The $AppName helper is removed. Quit the browser completely and open it again."
    return
  }

  $bad = @($Ids | Where-Object { $_ -cnotmatch '^[a-p]{32}$' -and $_ -notmatch '^([a-z0-9._-]*@[a-z0-9._-]+|\{[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\})$' })
  if ($bad.Count) { throw "Not an extension ID: $($bad -join ', '). A Chrome ID is 32 letters a-p (chrome://extensions, Developer mode)." }

  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $node) { throw "Node.js was not found. Install Node.js 18 or newer (https://nodejs.org), then run this again.`n  Install it with: winget install OpenJS.NodeJS.LTS" }
  $nodeBin = $node.Source
  $nodeVer = "$(& $nodeBin --version 2>$null)"
  if ($nodeVer -notmatch '^v(\d+)') { throw "Node.js ($nodeBin) didn't start. Install Node.js 18 or newer again, then run this again.`n  Install it with: winget install OpenJS.NodeJS.LTS" }
  if ([int]$Matches[1] -lt 18) { throw "Node.js $nodeVer is too old. Install Node.js 18 or newer, then run this again.`n  Install it with: winget install OpenJS.NodeJS.LTS" }

  # the helper's files: built into this script, or next to it (zip)
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $finder = Join-Path $dir 'find-extension-ids.js'
  if ($Embedded) {
    Write-HelperPayload $dir
  } else {
    $src = if ($Here) { Join-Path $Here 'Leka_Meet-native-host.js' } else { '' }
    if (-not $src -or -not (Test-Path -LiteralPath $src)) { throw 'Run this from the unzipped helper folder, or use the one-line installer.' }
    Copy-Item -LiteralPath $src -Destination (Join-Path $dir 'native-host.js') -Force
    Copy-Item -LiteralPath (Join-Path $Here 'find-extension-ids.js') -Destination $finder -Force
  }
  foreach ($f in 'native-host.js', 'find-extension-ids.js') { try { Unblock-File -LiteralPath (Join-Path $dir $f) } catch { } }

  # Launcher: Windows can't start a .js file. It names node by its full path (written with
  # %LOCALAPPDATA% etc. where it can, so a user name with any letters works in cmd).
  $nodeForCmd = $nodeBin
  foreach ($v in 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE') {
    $val = [Environment]::GetEnvironmentVariable($v)
    if ($val -and $nodeForCmd.StartsWith($val, [StringComparison]::OrdinalIgnoreCase)) { $nodeForCmd = "%$v%" + $nodeForCmd.Substring($val.Length); break }
  }
  $wrapper = Join-Path $dir 'run.cmd'
  $lines = @('@echo off', 'setlocal', "set `"PATH=$(Split-Path -Parent $nodeForCmd);%USERPROFILE%\.local\bin;%PATH%`"", "`"$nodeForCmd`" `"%~dp0native-host.js`" %*")
  $oem = [Text.Encoding]::GetEncoding([Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage)
  [IO.File]::WriteAllText($wrapper, ($lines -join "`r`n") + "`r`n", $oem)

  # unpacked copies, found in each browser's profiles
  $roots = @(@(
    "$env:LOCALAPPDATA\Google\Chrome\User Data",
    "$env:LOCALAPPDATA\Microsoft\Edge\User Data",
    "$env:LOCALAPPDATA\Vivaldi\User Data",
    "$env:LOCALAPPDATA\Chromium\User Data",
    "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\User Data"
  ) | Where-Object { Test-Path -LiteralPath $_ })
  $found = @()
  if ($roots.Count) {
    try {
      $out = "$(& $nodeBin $finder --host $HostName @roots 2>$null)"
      $found = @($out.Trim() -split '\s+' | Where-Object { $_ })
    } catch { }
  }
  if ($found.Count) { Write-Host "Found $AppName loaded unpacked: $($found -join ' ')" }

  $utf8 = New-Object Text.UTF8Encoding $false
  $description = "$AppName helper (opens and trashes saved folders, runs local AI CLIs)"
  # keep the IDs a previous install allowed, so running it again never locks a copy out
  function Get-AllowedBefore([string]$File, [string]$Field) {
    if (-not (Test-Path -LiteralPath $File)) { return @() }
    try { return @((Get-Content -LiteralPath $File -Raw | ConvertFrom-Json).$Field | ForEach-Object { "$_" -replace '^chrome-extension://|/$', '' } | Where-Object { $_ }) } catch { return @() }
  }
  $chromeJson = Join-Path $dir 'chrome.json'
  $firefoxJson = Join-Path $dir 'firefox.json'
  $chromeBefore = @(Get-AllowedBefore $chromeJson 'allowed_origins' | Where-Object { $_ -cmatch '^[a-p]{32}$' })
  $firefoxBefore = @(Get-AllowedBefore $firefoxJson 'allowed_extensions' | Where-Object { $_ -cnotmatch '^[a-p]{32}$' })
  $chromeIds = @(@($StoreIds) + $found + @($Ids | Where-Object { $_ -cmatch '^[a-p]{32}$' }) + $chromeBefore | Select-Object -Unique)
  $manifest = [ordered]@{ name = $HostName; description = $description; path = $wrapper; type = 'stdio'; allowed_origins = @($chromeIds | ForEach-Object { "chrome-extension://$_/" }) }
  [IO.File]::WriteAllText($chromeJson, ($manifest | ConvertTo-Json -Depth 4), $utf8)
  foreach ($b in $chromeKeys.Keys) {
    $key = Join-Path $chromeKeys[$b] $HostName
    if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
    Set-ItemProperty -Path $key -Name '(Default)' -Value $chromeJson
  }
  Write-Host "Set up for Chrome, Edge, Vivaldi, Chromium and Brave"

  $firefoxIdsAll = @(@($FirefoxIds) + @($Ids | Where-Object { $_ -cnotmatch '^[a-p]{32}$' }) + $firefoxBefore | Select-Object -Unique)
  $manifest = [ordered]@{ name = $HostName; description = $description; path = $wrapper; type = 'stdio'; allowed_extensions = @($firefoxIdsAll) }
  [IO.File]::WriteAllText($firefoxJson, ($manifest | ConvertTo-Json -Depth 4), $utf8)
  $key = Join-Path $firefoxKey $HostName
  if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
  Set-ItemProperty -Path $key -Name '(Default)' -Value $firefoxJson
  Write-Host 'Set up for Firefox'

  foreach ($cli in 'codex', 'claude', 'gemini') {
    if (Get-Command $cli -ErrorAction SilentlyContinue) { Write-Host "${cli}: found" } else { Write-Host "${cli}: not found (install it and sign in to use it)" }
  }
  Write-Host "The $AppName helper is installed in $dir"
  Write-Host 'Done. Quit the browser completely and open it again.'
}

# No param() block: a script run with "irm | iex" can't take parameters, so IDs come from the
# command line or $env:HELPER_IDS. Errors are shown, never "exit": that would close the window.
$helperArgs = @($args) + @("$env:HELPER_IDS" -split '[,\s]+' | Where-Object { $_ })
$remove = ($helperArgs -contains '-Uninstall') -or ($helperArgs -contains '--uninstall') -or ("$env:HELPER_UNINSTALL" -eq '1')
$here = if ($PSScriptRoot) { $PSScriptRoot } else { '' }
try {
  Install-Helper -Ids @($helperArgs | Where-Object { $_ -notmatch '^-' }) -Uninstall:$remove -Here $here
} catch {
  Write-Host $_.Exception.Message -ForegroundColor Red
}
