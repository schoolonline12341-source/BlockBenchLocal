# Pinned Desktop Blockbench 5.2.2 Portable Installer (Windows 10/11)
# Downloads official Blockbench_5.2.2_portable.exe, verifies SHA-256 against
# releases/blockbench-5.2.2.lock.json, pre-installs bundles/blockbench_mcp.js
# into an isolated portable profile with auto-updates disabled, and creates
# Start-Desktop-BlockBench.bat.

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$LockFile = Join-Path $RepoRoot "releases\blockbench-5.2.2.lock.json"
$Lock = Get-Content $LockFile -Raw | ConvertFrom-Json
$Art = $Lock.desktop_artifacts.win32_portable_x64

$BinDir = Join-Path $RepoRoot "blockbench-desktop-bin"
$DataDir = Join-Path $RepoRoot "blockbench-portable-data"
$PluginsDir = Join-Path $DataDir "plugins"
New-Item -ItemType Directory -Force -Path $BinDir, $PluginsDir | Out-Null

$ExePath = Join-Path $BinDir $Art.filename

if (-not (Test-Path $ExePath)) {
    Write-Host "[1/4] Downloading pinned $($Art.filename) (v5.2.2)..." -ForegroundColor Cyan
    Invoke-WebRequest -Uri $Art.url -OutFile $ExePath -UseBasicParsing
} else {
    Write-Host "[1/4] Found cached $($Art.filename)." -ForegroundColor Green
}

Write-Host "[2/4] Verifying SHA-256 checksum..." -ForegroundColor Cyan
$ActualHash = (Get-FileHash -Path $ExePath -Algorithm SHA256).Hash.ToLower()
if ($ActualHash -ne $Art.sha256.ToLower()) {
    Remove-Item -Force $ExePath
    throw "SHA-256 mismatch! Expected $($Art.sha256), got $ActualHash"
}
Write-Host "      SHA-256 verified: $ActualHash" -ForegroundColor Green

Write-Host "[3/4] Installing MCP Bridge plugin & locking portable profile..." -ForegroundColor Cyan
Copy-Item -Force (Join-Path $RepoRoot "bundles\blockbench_mcp.js") (Join-Path $PluginsDir "blockbench_mcp.js")

# Pre-seed plugin_permissions.json and disable auto-update checks in portable userData
$PermsPath = Join-Path $DataDir "plugin_permissions.json"
'{"blockbench_mcp":{"all":true}}' | Set-Content -Path $PermsPath -Encoding UTF8

$LauncherPath = Join-Path $RepoRoot "Start-Desktop-BlockBench.bat"
@"
@echo off
setlocal
set ELECTRON_DISABLE_UPDATER=1
start "" "$ExePath" --user-data-dir="$DataDir"
"@ | Set-Content -Path $LauncherPath -Encoding ASCII

Write-Host "[4/4] Configuring AI assistant clients (Claude Desktop / Cursor / VS Code)..." -ForegroundColor Cyan
if (Get-Command node -ErrorAction SilentlyContinue) {
    & node (Join-Path $RepoRoot "scripts\configure_ai_clients.mjs")
}

Write-Host "`nDONE! Launch pinned Desktop Blockbench 5.2.2 anytime via Start-Desktop-BlockBench.bat" -ForegroundColor Green
