#Requires -Version 5.1

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
# ------------------------------------------------------------
# Configuration
# ------------------------------------------------------------

$PluginPath = "Z:\TD\workplace\huiwentong\EditAuto\script\oct_pr_server"
$PluginName = "com.prl.server.plugin"

if (-not (Test-Path $PluginPath)) {
    throw "Plugin source directory not found: $PluginPath"
}



# ------------------------------------------------------------
# Plugin info
# ------------------------------------------------------------



function Info($Text) {
    Write-Host "==> $Text" -ForegroundColor Cyan
}

function OK($Text) {
    Write-Host "[OK] $Text" -ForegroundColor Green
}

function Warn($Text) {
    Write-Host "[WARN] $Text" -ForegroundColor Yellow
}


# ------------------------------------------------------------
# Validate plugin
# ------------------------------------------------------------

$Manifest = Join-Path $PluginPath "CSXS\manifest.xml"

if (-not (Test-Path $Manifest)) {
    throw "manifest.xml not found: $Manifest"
}


# ------------------------------------------------------------
# Find CEP folder
# ------------------------------------------------------------

$CEPFolder = Join-Path $env:APPDATA "Adobe\CEP\extensions"

if (-not (Test-Path $CEPFolder)) {
    New-Item `
        -ItemType Directory `
        -Path $CEPFolder `
        -Force | Out-Null
}


$LinkPath = Join-Path $CEPFolder $PluginName


Info "Source:"
Write-Host "    $PluginPath"

Info "Link:"
Write-Host "    $LinkPath"


# ------------------------------------------------------------
# Remove old installation
# ------------------------------------------------------------

if (Test-Path $LinkPath) {

    Warn "Removing existing plugin link..."

    Remove-Item `
        -Path $LinkPath `
        -Recurse `
        -Force
}


# ------------------------------------------------------------
# Create symbolic link
# ------------------------------------------------------------

Info "Creating symbolic link..."


try {

    New-Item `
        -ItemType SymbolicLink `
        -Path $LinkPath `
        -Target $PluginPath `
        -Force | Out-Null

}
catch {

    throw @"
Failed to create symbolic link.

Possible reasons:
1. Need Administrator privilege
2. Windows Developer Mode is disabled

You can enable:
Settings -> Privacy & Security -> For developers -> Developer Mode
"@
}


OK "CEP plugin linked."


# ------------------------------------------------------------
# Enable CEP debug mode
# ------------------------------------------------------------

Info "Enabling CEP PlayerDebugMode..."


foreach ($v in 10..14) {

    $Key = "HKCU:\Software\Adobe\CSXS.$v"


    if (-not (Test-Path $Key)) {
        New-Item $Key -Force | Out-Null
    }


    New-ItemProperty `
        -Path $Key `
        -Name "PlayerDebugMode" `
        -Value "1" `
        -PropertyType String `
        -Force | Out-Null
}


OK "PlayerDebugMode enabled."


# ------------------------------------------------------------
# Finish
# ------------------------------------------------------------

Write-Host

OK "Installation completed."

Write-Host ""
Write-Host "Restart Premiere Pro"
Write-Host "Window -> Extensions -> PRL Server"
Read-Host "Press Enter to exit"