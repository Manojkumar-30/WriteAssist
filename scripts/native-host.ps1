<#
.SYNOPSIS
  Registers, removes or checks the WriteAssist native messaging host for the current user.

.DESCRIPTION
  Only HKCU keys named ...\NativeMessagingHosts\com.writeassist.host are touched. A key
  that points somewhere else is reported and left alone. No browser setting, profile or
  policy is changed and nothing needs administrator rights.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\native-host.ps1 register
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\native-host.ps1 verify
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('register', 'unregister', 'verify')][string]$Action,
    [string]$HostExe,
    [string]$DesktopExe,
    [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'WriteAssist\native-host'),
    # Production extension IDs. Defaults to the development ID in apps/extension/identity.json.
    [string[]]$ExtensionId
)

$ErrorActionPreference = 'Stop'
$name = 'com.writeassist.host'
$root = Split-Path -Parent $PSScriptRoot
$manifestPath = Join-Path $InstallDir "$name.json"
$installedExe = Join-Path $InstallDir 'writeassist-native-host.exe'
$keys = @(
    'HKCU:\Software\Google\Chrome\NativeMessagingHosts',
    'HKCU:\Software\Google\Chrome for Testing\NativeMessagingHosts',
    'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts',
    'HKCU:\Software\Chromium\NativeMessagingHosts'
) | ForEach-Object { Join-Path $_ $name }

function Get-Registered([string]$Key) {
    if (Test-Path -LiteralPath $Key) { (Get-Item -LiteralPath $Key).GetValue('') }
}

function Get-DefaultExe([string]$File) {
    foreach ($profile in 'release', 'debug') {
        $path = Join-Path $root "target\$profile\$File"
        if (Test-Path -LiteralPath $path) { return $path }
    }
    throw "$File was not found under target\. Build it first, or pass its path."
}

function Get-Ids {
    $ids = $ExtensionId
    if (-not $ids -and $env:WRITEASSIST_EXTENSION_IDS) { $ids = $env:WRITEASSIST_EXTENSION_IDS -split ',' }
    if (-not $ids) {
        $ids = (Get-Content -Raw (Join-Path $root 'apps\extension\identity.json') | ConvertFrom-Json).developmentId
    }
    foreach ($id in $ids) {
        if ($id.Trim() -cnotmatch '^[a-p]{32}$') { throw "Not an extension ID: $id" }
        $id.Trim()
    }
}

function Write-Json([string]$Path, $Value) {
    [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
}

function Send-Frame($Stream, [string]$Json) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($Json)
    $Stream.Write([BitConverter]::GetBytes([uint32]$bytes.Length), 0, 4)
    $Stream.Write($bytes, 0, $bytes.Length)
    $Stream.Flush()
}

function Read-Exactly($Stream, [int]$Count) {
    $buffer = New-Object byte[] $Count
    $read = 0
    while ($read -lt $Count) {
        $task = $Stream.ReadAsync($buffer, $read, $Count - $read)
        if (-not $task.Wait(10000)) { throw 'The native host did not answer within 10 seconds.' }
        if ($task.Result -eq 0) { throw 'The native host closed the connection.' }
        $read += $task.Result
    }
    , $buffer
}

function Read-Frame($Stream) {
    $length = [BitConverter]::ToUInt32((Read-Exactly $Stream 4), 0)
    if ($length -gt 1MB) { throw 'The native host sent an oversized message.' }
    [Text.Encoding]::UTF8.GetString((Read-Exactly $Stream $length))
}

switch ($Action) {
    'register' {
        foreach ($key in $keys) {
            $current = Get-Registered $key
            if ($current -and $current -ne $manifestPath) {
                throw "$key already points to '$current'. It was left unchanged; unregister that installation first."
            }
        }
        if (-not $HostExe) { $HostExe = Get-DefaultExe 'writeassist-native-host.exe' }
        if (-not $DesktopExe) { $DesktopExe = Get-DefaultExe 'writeassist-desktop.exe' }
        $ids = @(Get-Ids)
        New-Item -ItemType Directory -Force $InstallDir | Out-Null
        Copy-Item -LiteralPath $HostExe -Destination $installedExe -Force
        Write-Json $manifestPath ([ordered]@{
                name            = $name
                description     = 'WriteAssist native messaging host'
                path            = $installedExe
                type            = 'stdio'
                allowed_origins = @($ids | ForEach-Object { "chrome-extension://$_/" })
            })
        Write-Json (Join-Path $InstallDir 'host-config.json') @{ desktopPath = (Resolve-Path -LiteralPath $DesktopExe).Path }
        foreach ($key in $keys) {
            New-Item -Path $key -Force | Out-Null
            Set-Item -LiteralPath $key -Value $manifestPath
        }
        Write-Host "Registered $name for extension(s): $($ids -join ', ')"
        Write-Host "Host files: $InstallDir"
    }
    'unregister' {
        foreach ($key in $keys) {
            $current = Get-Registered $key
            if ($current -eq $manifestPath) { Remove-Item -LiteralPath $key; Write-Host "Removed $key" }
            elseif ($current) { Write-Warning "Left $key alone: it points to '$current'." }
        }
        foreach ($file in $installedExe, $manifestPath, (Join-Path $InstallDir 'host-config.json')) {
            if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
        }
        if ((Test-Path -LiteralPath $InstallDir) -and -not (Get-ChildItem -LiteralPath $InstallDir -Force)) {
            Remove-Item -LiteralPath $InstallDir
        }
    }
    'verify' {
        foreach ($key in $keys) {
            $state = if ((Get-Registered $key) -eq $manifestPath) { 'registered' } else { 'NOT registered' }
            Write-Host "$state  $key"
        }
        if (-not (Test-Path -LiteralPath $manifestPath)) { throw "No manifest at $manifestPath. Run 'register' first." }
        $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
        $info = New-Object Diagnostics.ProcessStartInfo
        $info.FileName = $manifest.path
        $info.Arguments = $manifest.allowed_origins[0]
        $info.UseShellExecute = $false
        $info.RedirectStandardInput = $true
        $info.RedirectStandardOutput = $true
        # With a UTF-8 console, .NET prefixes the host's input with a byte order mark, which
        # corrupts the first message length.
        $previous = [Console]::InputEncoding
        try { [Console]::InputEncoding = New-Object Text.UTF8Encoding $false } catch { }
        $process = [Diagnostics.Process]::Start($info)
        try {
            $in = $process.StandardInput.BaseStream
            $out = $process.StandardOutput.BaseStream
            Send-Frame $in '{"v":1,"id":"verify-1","body":{"method":"hello","params":{"versions":[1],"browser":"chromium","extensionVersion":"verify"}}}'
            Write-Host (Read-Frame $out)
            Send-Frame $in '{"v":1,"id":"verify-2","body":{"method":"status","params":{}}}'
            Write-Host (Read-Frame $out)
        }
        finally {
            $process.StandardInput.Close()
            if (-not $process.WaitForExit(3000)) { $process.Kill() }
            try { [Console]::InputEncoding = $previous } catch { }
        }
    }
}
