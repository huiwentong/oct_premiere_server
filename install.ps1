#Requires -Version 5.1

<#
.SYNOPSIS
  Install the PRL Server CEP Extension for Adobe Premiere Pro.
.DESCRIPTION
  Copies the PRL Server plugin to the Adobe CEP extensions folder so it
  appears in Premiere Pro's "Window > Extensions" menu.
#>

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $PSScriptRoot
if (-not $ScriptDir) { $ScriptDir = Get-Location }

$PluginName = "com.prl.server.plugin"
$PluginPath = $ScriptDir

# Adobe CEP extensions folders (order of preference)
$CEPPaths = @(
    [System.IO.Path]::Combine($env:APPDATA, "Adobe", "CEP", "extensions"),
    [System.IO.Path]::Combine($env:LOCALAPPDATA, "Adobe", "CEP", "extensions"),
    "C:\Program Files\Adobe\Adobe Premiere Pro\CEP\extensions",
    "C:\Program Files\Adobe\Common\CEP\extensions"
)

function Write-Step {
    param([string]$Text, [string]$Color = "Cyan")
    Write-Host ">> $Text" -ForegroundColor $Color
}

function Write-OK {
    Write-Host "   [OK] $($args[0])" -ForegroundColor Green
}

function Write-Warn {
    Write-Host "   [!] $($args[0])" -ForegroundColor Yellow
}

# ---- 1. Find / create CEP extensions folder ----
Write-Step "Looking for Adobe CEP extensions folder..."

$TargetDir = $null
foreach ($p in $CEPPaths) {
    try {
        if (Test-Path $p) {
            $TargetDir = $p
            Write-OK "Found CEP folder: $p"
            break
        }
    } catch {}
}

if (-not $TargetDir) {
    # Use APPDATA as default
    $TargetDir = [System.IO.Path]::Combine($env:APPDATA, "Adobe", "CEP", "extensions")
    Write-Warn "CEP folder not found, creating: $TargetDir"
    New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
}

# ---- 2. Copy plugin ----
$DestPath = Join-Path $TargetDir $PluginName
Write-Step "Installing plugin to: $DestPath"

if (Test-Path $DestPath) {
    Write-Warn "Destination exists, removing old version..."
    Remove-Item -Recurse -Force $DestPath
}

# Copy all files (use robocopy for reliability)
$RoboArgs = @($PluginPath, $DestPath, "/E", "/NJH", "/NJS", "/NDL", "/NP", "/R:2", "/W:1")
$RoboResult = Start-Process -FilePath "robocopy.exe" -ArgumentList $RoboArgs -Wait -NoNewWindow -PassThru
if ($RoboResult.ExitCode -ge 8) {
    Write-Warn "robocopy had issues (exit code $($RoboResult.ExitCode)), trying Copy-Item..."
    Copy-Item -Path "$PluginPath\*" -Destination $DestPath -Recurse -Force
}
Write-OK "Plugin files copied"

# ---- 3. Ensure CEP config for unsigned extensions (development) ----
$CEPPrefsDir = [System.IO.Path]::Combine($env:APPDATA, "Adobe", "CEP", "extensions")
$CEPPrefsFile = [System.IO.Path]::Combine($env:APPDATA, "Adobe", "CEP", "CEPPrefs.json")

if (-not (Test-Path $CEPPrefsFile)) {
    Write-Step "Creating CEP preferences (required for unsigned extensions)..."
    $PrefsContent = @"
{
    "EnableExtensions": true,
    "PlayerDebugMode": 1
}
"@
    [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($CEPPrefsFile)) | Out-Null
    Set-Content -Path $CEPPrefsFile -Value $PrefsContent -Encoding UTF8
    Write-OK "CEPPrefs.json created"
} else {
    Write-Step "CEPPrefs.json found, ensuring debug mode..."
    try {
        $prefs = Get-Content $CEPPrefsFile -Raw | ConvertFrom-Json
        if ($prefs.PlayerDebugMode -ne 1) {
            $prefs | Add-Member -MemberType NoteProperty -Name "PlayerDebugMode" -Value 1 -Force
            $prefs | ConvertTo-Json | Set-Content $CEPPrefsFile -Encoding UTF8
            Write-OK "PlayerDebugMode enabled"
        } else {
            Write-OK "PlayerDebugMode already enabled"
        }
    } catch {
        Write-Warn "Could not update CEPPrefs.json: $_"
    }
}

# ---- 4. Enable Node.js in Premiere (if needed) ----
$PremierePrefsDir = [System.IO.Path]::Combine(
    $env:APPDATA, "Adobe", "Premiere Pro"
)
if (Test-Path $PremierePrefsDir) {
    Write-Step "Enabling debugging for Premiere Pro..."
    $VersionDirs = Get-ChildItem -Path $PremierePrefsDir -Directory | Sort-Object Name -Descending
    foreach ($vd in $VersionDirs) {
        $debugFile = Join-Path $vd.FullName "debug.txt"
        if (-not (Test-Path $debugFile)) {
            try {
                "PRL Server Plugin Debug" | Out-File -FilePath $debugFile -Encoding UTF8
                Write-OK "Created debug.txt in $($vd.Name)"
            } catch {
                Write-Warn "Could not create debug.txt: $_"
            }
        }
    }
}

Write-Step "=========================================="
Write-Step "Installation complete!"
Write-Step ""
Write-Step "Next steps:"
Write-Step "  1. Restart Adobe Premiere Pro"
Write-Step "  2. Go to Window > Extensions > PRL Server"
Write-Step "  3. The plugin will auto-start on port 8234"
Write-Step "  4. Optionally run the Node.js bridge for enhanced reliability:"
Write-Step "     cd server && npm start"
Write-Step "=========================================="
