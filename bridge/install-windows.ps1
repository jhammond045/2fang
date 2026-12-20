# 2fang-bridge installer for Windows (untested community support)
# Usage (PowerShell): .\bridge\install-windows.ps1 -ExtensionId <CHROME_EXTENSION_ID>

param(
  [string]$ExtensionId = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($ExtensionId)) {
  $ExtensionId = Read-Host "Enter your 2fang Chrome Extension ID (32 lowercase letters)"
}
$ExtensionId = $ExtensionId.Trim()
if ($ExtensionId -notmatch "^[a-p]{32}$") {
  Write-Error "Invalid Chrome Extension ID: '$ExtensionId'. Expected 32 characters (a-p)."
  exit 1
}

$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  Write-Error "Node.js is required. Install Node.js from https://nodejs.org/ and re-run."
  exit 1
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$InstallDir = Join-Path $env:LOCALAPPDATA "2fang-bridge"
$HostName = "dev.twofang.bridge"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
Copy-Item (Join-Path $ScriptDir "2fang-bridge.mjs") (Join-Path $InstallDir "2fang-bridge.mjs") -Force
Copy-Item (Join-Path $ScriptDir "2fang-bridge.cmd") (Join-Path $InstallDir "2fang-bridge.cmd") -Force

$CmdPath = Join-Path $InstallDir "2fang-bridge.cmd"
$ManifestPath = Join-Path $InstallDir "$HostName.json"

$ManifestObj = @{
  name = $HostName
  description = "2fang local bridge for Bitwarden and 1Password CLI"
  path = $CmdPath
  type = "stdio"
  allowed_origins = @("chrome-extension://$ExtensionId/")
}
$ManifestObj | ConvertTo-Json -Depth 4 | Set-Content -Encoding UTF8 $ManifestPath

$RegPaths = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$HostName",
  "HKCU:\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"
)

foreach ($RegPath in $RegPaths) {
  New-Item -Path $RegPath -Force | Out-Null
  Set-ItemProperty -Path $RegPath -Name "(Default)" -Value $ManifestPath
}

Write-Host ""
Write-Host "Installed 2fang-bridge to $InstallDir" -ForegroundColor Green
Write-Host "Registered Native Messaging host ($HostName) for chrome-extension://$ExtensionId/" -ForegroundColor Green
Write-Host "Note: Windows installer is currently untested. Please report any issues on GitHub." -ForegroundColor Yellow
Write-Host "Next: Install Bitwarden CLI ('winget install Bitwarden.CLI') and open 2fang -> Settings -> Password Manager Sync."
