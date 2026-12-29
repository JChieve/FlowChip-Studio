<#
.SYNOPSIS
  Build standalone FlowChipStudio.exe (Local Agent + Bundled Frontend).
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy/build-local-exe.ps1
#>
param(
  [switch]$SkipFrontendBuild,
  [ValidateSet("onefile", "onedir")]
  [string]$Mode = "onefile"
)

$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $Root

if (-not (Test-Path "agent/node_modules/.bin/esbuild.cmd")) {
  & npm.cmd ci --prefix agent
  if ($LASTEXITCODE -ne 0) { throw "Pi dependency installation failed" }
}
& npm.cmd --prefix agent run build
if ($LASTEXITCODE -ne 0) { throw "Pi runtime build failed" }

Write-Host "=== [1/3] Building frontend dist ===" -ForegroundColor Cyan
if (-not $SkipFrontendBuild) {
  & npm.cmd --prefix frontend run build
  if ($LASTEXITCODE -ne 0) { throw "Frontend build failed" }
}

$VenvPy = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvPy)) {
  throw "Virtualenv not found at $VenvPy. Please create .venv and install requirements.txt first."
}

Write-Host "=== [2/3] Ensuring PyInstaller is installed ===" -ForegroundColor Cyan
& $VenvPy -m PyInstaller --version 2>$null
if ($LASTEXITCODE -ne 0) {
  & $VenvPy -m pip install --disable-pip-version-check pyinstaller
  if ($LASTEXITCODE -ne 0) { throw "Failed to install PyInstaller" }
}

$env:FLOWCHIP_PYINSTALLER_MODE = $Mode
Write-Host "=== [3/3] Building backend ($Mode) via FlowChipStudio.spec ===" -ForegroundColor Cyan
& $VenvPy -m PyInstaller --noconfirm --clean FlowChipStudio.spec
if ($LASTEXITCODE -ne 0) { throw "PyInstaller build failed" }

$OutExe = if ($Mode -eq "onedir") {
  Join-Path $Root "dist\FlowChipStudio\FlowChipStudio.exe"
} else {
  Join-Path $Root "dist\FlowChipStudio.exe"
}
Write-Host ""
Write-Host "Build complete: $OutExe" -ForegroundColor Green
