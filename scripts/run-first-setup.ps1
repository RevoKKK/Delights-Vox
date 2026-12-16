param(
    [ValidateSet("Fast", "Full", "Rebuild")]
    [string]$Mode = "Fast",
    [switch]$CreateShortcut,
    [switch]$NeedsInstall
)

$ErrorActionPreference = "Stop"
$Host.UI.RawUI.WindowTitle = if ($Mode -eq "Rebuild") {
    "Delights Voice Clone - Updating Studio Build"
} else {
    "Delights Voice Clone - First-Time Setup"
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot  = Split-Path -Parent $ScriptDir
Set-Location $RepoRoot

function Write-Step($Title) {
    Write-Host ""
    Write-Host "============================================================" -ForegroundColor DarkCyan
    Write-Host "  $Title" -ForegroundColor Cyan
    Write-Host "============================================================" -ForegroundColor DarkCyan
}

function Refresh-SessionPath {
    $machinePath = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
    $userPath    = [System.Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path    = "$machinePath;$userPath"
}

function Get-NodeMajorVersion {
    try {
        $ver = (& node -v 2>$null).Trim()
        if ($ver -match '^v(\d+)\.') { return [int]$Matches[1] }
    } catch {}
    return 0
}

function Stop-NextServerOnly {
    try {
        $pids = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
            Select-Object -ExpandProperty OwningProcess -Unique
        foreach ($p in $pids) {
            if ($p -gt 0) {
                Stop-Process -Id $p -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {}
}

try {
    if ($Mode -eq "Rebuild") {
        Write-Step "Code Changes Detected — Rebuilding Delights Voice Clone"
        Stop-NextServerOnly

        if ($NeedsInstall) {
            Write-Step "Updating Dependencies (npm install)"
            & npm install
            if ($LASTEXITCODE -ne 0) {
                throw "npm install failed with exit code $LASTEXITCODE."
            }
        }

        Write-Step "Building Updated Production Bundle (npm run build)"
        & npm run build
        if ($LASTEXITCODE -ne 0) {
            throw "npm run build failed with exit code $LASTEXITCODE."
        }

        Write-Host ""
        Write-Host "  [DONE] Build updated! Launching Delights Voice Clone..." -ForegroundColor Green
        Start-Sleep -Milliseconds 1000
        exit 0
    }

    if ($Mode -eq "Full") {
        Write-Step "Running Full Local GPU + Online Setup"
        $fullScript = Join-Path $ScriptDir "setup-delights.ps1"
        if (-not (Test-Path $fullScript)) {
            throw "Missing setup script: $fullScript"
        }
        & $fullScript
        if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
            throw "Full setup exited with code $LASTEXITCODE."
        }
    } else {
        Write-Step "Fast Setup (Online Hugging Face Mode)"

        # 1. Check / auto-install Node.js 20+
        $nodeMajor = Get-NodeMajorVersion
        if ($nodeMajor -lt 20) {
            Write-Host "  Node.js 20+ not found. Attempting automatic install via winget..." -ForegroundColor Yellow
            $winget = Get-Command winget -ErrorAction SilentlyContinue
            if ($winget) {
                & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
                Refresh-SessionPath
                $nodeMajor = Get-NodeMajorVersion
            }
            if ($nodeMajor -lt 20) {
                Write-Host "  Could not install Node.js automatically. Opening nodejs.org..." -ForegroundColor Yellow
                Start-Process "https://nodejs.org/"
                throw "Please install Node.js 20 LTS, then run Delights-Voice-Clone.exe again."
            }
        }
        Write-Host "  [OK] Node.js $(& node -v) detected." -ForegroundColor Green

        # 2. Install npm dependencies
        Write-Step "Installing Web Studio Dependencies (npm install)"
        & npm install
        if ($LASTEXITCODE -ne 0) {
            throw "npm install failed with exit code $LASTEXITCODE."
        }

        # 3. Build production bundle
        Write-Step "Building Delights Voice Clone Studio (npm run build)"
        & npm run build
        if ($LASTEXITCODE -ne 0) {
            throw "npm run build failed with exit code $LASTEXITCODE."
        }
    }

    if ($CreateShortcut) {
        $shortcutScript = Join-Path $ScriptDir "install-app-shortcut.ps1"
        if (Test-Path $shortcutScript) {
            Write-Step "Creating Desktop & Start Menu Shortcuts"
            & $shortcutScript
        }
    }

    Write-Host ""
    Write-Host "  [DONE] Setup completed! Launching Delights Voice Clone..." -ForegroundColor Green
    Start-Sleep -Milliseconds 1500
    exit 0
} catch {
    Write-Host ""
    Write-Host "  [ERROR] $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ""
    Read-Host "  Press Enter to close this window"
    exit 1
}