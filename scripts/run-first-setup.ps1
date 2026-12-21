param(
    [ValidateSet("Auto", "Cpu", "Full", "Fast", "Rebuild")]
    [string]$Mode = "Auto",
    [switch]$CreateShortcut,
    [switch]$NeedsInstall
)

$ErrorActionPreference = "Stop"
$Host.UI.RawUI.WindowTitle = if ($Mode -eq "Rebuild") {
    "Delights Vox - Updating Studio UI"
} else {
    "Delights Vox - First-Time Setup"
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot  = Split-Path -Parent $ScriptDir
Set-Location $RepoRoot

function Write-Step([string]$Title) {
    Write-Host ""
    Write-Host "============================================================" -ForegroundColor DarkCyan
    Write-Host "  $Title" -ForegroundColor Cyan
    Write-Host "============================================================" -ForegroundColor DarkCyan
}

function Stop-StudioServer {
    try {
        $pids = Get-NetTCPConnection -LocalPort 7860 -State Listen -ErrorAction SilentlyContinue |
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
        Write-Step "Rebuilding Static Studio UI (out/)"
        Stop-StudioServer

        if ($NeedsInstall -or -not (Test-Path (Join-Path $RepoRoot "node_modules"))) {
            Write-Step "Installing Build Dependencies (npm install)"
            & npm install
            if ($LASTEXITCODE -ne 0) {
                throw "npm install failed with exit code $LASTEXITCODE."
            }
        }

        Write-Step "Building Static UI Bundle (npm run build)"
        & npm run build
        if ($LASTEXITCODE -ne 0) {
            throw "npm run build failed with exit code $LASTEXITCODE."
        }
        $dotNext = Join-Path $RepoRoot ".next"
        if (Test-Path $dotNext) { Remove-Item -Recurse -Force $dotNext -ErrorAction SilentlyContinue }

        Write-Host ""
        Write-Host "  [DONE] Studio UI updated! Launching Delights Vox..." -ForegroundColor Green
        Start-Sleep -Milliseconds 1000
        exit 0
    }

    $setupScript = Join-Path $ScriptDir "setup-delights.ps1"
    if (-not (Test-Path $setupScript)) {
        throw "Missing setup script: $setupScript"
    }

    if ($Mode -eq "Cpu") {
        Write-Step "Running Delights Vox Local Setup (CPU-Only Mode)"
        & $setupScript -ForceCpu
    } else {
        Write-Step "Running Delights Vox Local Setup (Auto-Detect GPU / CPU)"
        & $setupScript
    }
    if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        throw "Setup exited with code $LASTEXITCODE."
    }

    if ($CreateShortcut) {
        $shortcutScript = Join-Path $ScriptDir "install-app-shortcut.ps1"
        if (Test-Path $shortcutScript) {
            Write-Step "Creating Desktop and Start Menu Shortcuts"
            & $shortcutScript
        }
    }

    Write-Host ""
    Write-Host "  [DONE] Setup completed! Launching Delights Vox..." -ForegroundColor Green
    Start-Sleep -Milliseconds 1500
    exit 0
} catch {
    Write-Host ""
    Write-Host "  [ERROR] $($_.Exception.Message)" -ForegroundColor Red
    Write-Host ""
    Read-Host "  Press Enter to close this window"
    exit 1
}
