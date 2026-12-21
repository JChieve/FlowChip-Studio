<#
.SYNOPSIS
  Start the local COMSOL MCP Server over Streamable HTTP (for SSH reverse tunnel / Tailscale / LAN).
.EXAMPLE
  .\deploy\start-comsol-mcp-http.ps1 -Token "your-mcp-token" -Port 18766
  # Then on another terminal, tunnel to your cloud server:
  # ssh -N -R 18766:127.0.0.1:18766 user@your-server
#>
param(
    [string]$HostAddr = "127.0.0.1",
    [int]$Port = 18766,
    [string]$Token = "",
    [string]$ComsolRoot = "",
    [int]$MeshLevel = 6,
    [int]$Cores = 0
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Python = Join-Path $RepoRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $Python)) {
    $Python = "python"
}

if ($ComsolRoot) {
    $env:FLOWCHIP_COMSOL_ROOT = $ComsolRoot
}
$env:FLOWCHIP_COMSOL_MESH_LEVEL = "$MeshLevel"
if ($Cores -gt 0) {
    $env:FLOWCHIP_COMSOL_CORES = "$Cores"
}

$argsList = @("-m", "engineering.comsol.mcp_server", "--transport", "http", "--host", $HostAddr, "--port", "$Port")
if ($Token) {
    $argsList += @("--token", $Token)
}

Set-Location $RepoRoot
& $Python @argsList
