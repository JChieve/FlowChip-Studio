<#
.SYNOPSIS
  Build all-in-one FlowChip Studio Desktop (Electron + Bundled Backend EXE).
.DESCRIPTION
  1. Builds Pi multi-agent runtime (agent/dist/main.mjs)
  2. Builds frontend production bundle (frontend/dist)
  3. Builds standalone backend executable (dist/FlowChipStudio.exe)
  4. Packages Windows NSIS Installer + Portable ZIP with Electron + bundled backend into release/
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy/build-desktop-all.ps1
#>
param(
  [switch]$SkipBackendExe,
  [switch]$Clean
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $Root

if (-not (Test-Path (Join-Path $Root "frontend\node_modules"))) {
  Write-Host "=== Installing frontend dependencies ===" -ForegroundColor Cyan
  & npm.cmd --prefix frontend ci
  if ($LASTEXITCODE -ne 0) { throw "Frontend npm ci failed" }
}

if (-not $SkipBackendExe) {
  Write-Host "=== [1/2] Building bundled backend (onedir: dist/FlowChipStudio) ===" -ForegroundColor Cyan
  & powershell -ExecutionPolicy Bypass -File (Join-Path $Root "deploy\build-local-exe.ps1") -Mode onedir
  if ($LASTEXITCODE -ne 0) { throw "Backend build failed" }
} else {
  Write-Host "=== [1/2] Skipping backend build (using existing dist/FlowChipStudio) ===" -ForegroundColor Yellow
  & npm.cmd --prefix frontend run build
  if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
}

$BackendExe = Join-Path $Root "dist\FlowChipStudio\FlowChipStudio.exe"
if (-not (Test-Path $BackendExe)) {
  throw "Missing $BackendExe. Run without -SkipBackendExe first."
}

Write-Host "=== [2/2] Packaging Electron Desktop All-in-One (NSIS + Portable ZIP) ===" -ForegroundColor Cyan
& npm.cmd --prefix frontend run package:win
if ($LASTEXITCODE -ne 0) { throw "Electron packaging failed" }

$ReleaseDir = Join-Path $Root "release"
# Clean up intermediate build artifacts; keep dist/ unless -Clean is specified so -SkipBackendExe works
$tempDirs = @((Join-Path $Root "build"), (Join-Path $ReleaseDir "win-unpacked"))
if ($Clean) { $tempDirs += (Join-Path $Root "dist") }
foreach ($tempDir in $tempDirs) {
  if (Test-Path $tempDir) {
    Remove-Item -Recurse -Force $tempDir
  }
}
Get-ChildItem $ReleaseDir -File -ErrorAction SilentlyContinue | Where-Object { $_.Extension -notin ".exe", ".zip" } | Remove-Item -Force -ErrorAction SilentlyContinue

Write-Host ""
Write-Host "Desktop all-in-one packages ready in: $ReleaseDir" -ForegroundColor Green
Get-ChildItem $ReleaseDir -File | Where-Object { $_.Extension -in ".exe", ".zip" } | ForEach-Object {
  $mb = [math]::Round($_.Length / 1MB, 1)
  Write-Host "  - $($_.Name) ($mb MB)" -ForegroundColor Green
}
