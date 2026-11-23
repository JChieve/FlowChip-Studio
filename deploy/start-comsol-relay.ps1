<#
.SYNOPSIS
  Start the local Windows COMSOL Compute Relay for a remote FlowChip server.
.EXAMPLE
  .\deploy\start-comsol-relay.ps1 -Server "https://api.flowchip.example" -Token "your-compute-token"
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$Server,

    [Parameter(Mandatory = $true)]
    [string]$Token,

    [string]$NodeId = "",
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

$argsList = @("-m", "engineering.comsol_relay", "--server", $Server, "--token", $Token)
if ($NodeId) {
    $argsList += @("--node-id", $NodeId)
}

Set-Location $RepoRoot
& $Python @argsList
