<#
.SYNOPSIS
  Builds the unsigned Windows download: dist\WriteAssist-<version>-windows-x64.zip
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\package.ps1
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Invoke-Step([string]$What, [scriptblock]$Command) {
    Write-Host "== $What"
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}

$version = (Get-Content -Raw apps\desktop\package.json | ConvertFrom-Json).version
$identity = Get-Content -Raw apps\extension\identity.json | ConvertFrom-Json
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $root 'target' }
$name = "WriteAssist-$version-windows-x64"
$dist = Join-Path $root 'dist'
$stage = Join-Path $dist $name

Invoke-Step 'Desktop app' { pnpm --filter '@writeassist/desktop' tauri build --no-bundle }
Invoke-Step 'Native host' { cargo build --release --locked -p wa-bridge }
# A downloaded, unpacked extension needs a fixed ID so the host can allow it.
$env:WRITEASSIST_SIDELOAD = '1'
try {
    Invoke-Step 'Chrome extension' { pnpm --filter '@writeassist/extension' build }
    Invoke-Step 'Edge extension' { pnpm --filter '@writeassist/extension' build:edge }
}
finally { Remove-Item Env:WRITEASSIST_SIDELOAD }

if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
New-Item -ItemType Directory -Force "$stage\scripts" | Out-Null
Copy-Item "$target\release\writeassist-desktop.exe", "$target\release\writeassist-native-host.exe" $stage
Copy-Item apps\extension\.output\chrome-mv3 "$stage\extension-chrome" -Recurse
Copy-Item apps\extension\.output\edge-mv3 "$stage\extension-edge" -Recurse
Copy-Item scripts\native-host.ps1 "$stage\scripts"
Copy-Item LICENSE, THIRD_PARTY_NOTICES.md $stage
Copy-Item scripts\release\INSTALL.txt $stage

$id = $identity.developmentId
$run = 'powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\native-host.ps1"'
$setup = @(
    '@echo off',
    "$run register -HostExe `"%~dp0writeassist-native-host.exe`" -DesktopExe `"%~dp0writeassist-desktop.exe`" -ExtensionId $id",
    'pause')
$remove = @('@echo off', "$run unregister", 'pause')
Set-Content -Encoding ascii "$stage\Setup-browser.cmd" $setup
Set-Content -Encoding ascii "$stage\Remove-browser.cmd" $remove

Invoke-Step 'License texts' { node scripts\licenses.mjs "$stage\THIRD_PARTY_LICENSES.txt" }

$zip = Join-Path $dist "$name.zip"
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip }
Compress-Archive -Path $stage -DestinationPath $zip
$hash = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLower()
Set-Content -Encoding ascii "$zip.sha256" "$hash  $name.zip"
Write-Host "Created $zip"
Write-Host "SHA-256 $hash"
