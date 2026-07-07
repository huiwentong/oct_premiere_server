#Requires -Version 5.1

[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# ----------------------------------------------------------------------
# Plugin information
# ----------------------------------------------------------------------

$PluginPath = $PSScriptRoot
$PluginName = Split-Path $PluginPath -Leaf

function Info($Text) {
    Write-Host "==> $Text" -ForegroundColor Cyan
}

function Success($Text) {
    Write-Host "[OK] $Text" -ForegroundColor Green
}

function Warn($Text) {
    Write-Host "[WARN] $Text" -ForegroundColor Yellow
}

# ----------------------------------------------------------------------
# Locate CEP Extensions
# ----------------------------------------------------------------------

$Candidates = @(
    (Join-Path $env:APPDATA "Adobe\CEP\extensions"),
    (Join-Path $env:LOCALAPPDATA "Adobe\CEP\extensions"),
    "C:\Program Files\Adobe\Common\CEP\extensions"
)

$TargetRoot = $Candidates | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $TargetRoot) {
    $TargetRoot = Join-Path $env:APPDATA "Adobe\CEP\extensions"
    New-Item -ItemType Directory -Force -Path $TargetRoot | Out-Null
}

Success "CEP Extensions:"
Write-Host "    $TargetRoot"

# ----------------------------------------------------------------------
# Install Plugin
# ----------------------------------------------------------------------

$Target = Join-Path $TargetRoot $PluginName

Info "Installing plugin..."

if (Test-Path $Target) {
    Remove-Item $Target -Recurse -Force
}

Copy-Item `
    -Path $PluginPath `
    -Destination $Target `
    -Recurse `
    -Force

Success "Plugin installed."

# ----------------------------------------------------------------------
# Verify
# ----------------------------------------------------------------------

$Manifest = Join-Path $Target "CSXS\manifest.xml"

if (-not (Test-Path $Manifest)) {
    throw "manifest.xml not found."
}

Success "manifest.xml verified."

# ----------------------------------------------------------------------
# Enable CEP Debug Mode
# ----------------------------------------------------------------------

Info "Enabling PlayerDebugMode..."

11..14 | ForEach-Object {

    $Key = "HKCU:\Software\Adobe\CSXS.$_"

    if (-not (Test-Path $Key)) {
        New-Item $Key -Force | Out-Null
    }

    New-ItemProperty `
        -Path $Key `
        -Name PlayerDebugMode `
        -Value "1" `
        -PropertyType String `
        -Force | Out-Null
}

Success "PlayerDebugMode enabled."

# ----------------------------------------------------------------------
# Done
# ----------------------------------------------------------------------

Write-Host
Success "Installation completed."
Write-Host
Write-Host "Restart Premiere Pro." -ForegroundColor Cyan
Write-Host "Window -> Extensions -> PRL Server" -ForegroundColor Cyan