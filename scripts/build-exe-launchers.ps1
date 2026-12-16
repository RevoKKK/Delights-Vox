$ErrorActionPreference = "Stop"

$ScriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot    = Split-Path -Parent $ScriptDir
$LauncherDir = Join-Path $ScriptDir "launcher"
$IconPath    = Join-Path $RepoRoot "public\assets\icons\delights-voice.ico"
$MainCs      = Join-Path $LauncherDir "DelightsLauncher.cs"
$OutMainExe  = Join-Path $RepoRoot "Delights-Voice-Clone.exe"

if (-not (Test-Path $IconPath)) {
    $shortcutScript = Join-Path $ScriptDir "install-app-shortcut.ps1"
    if (Test-Path $shortcutScript) {
        Write-Host "Generating Studio Teal icon first..." -ForegroundColor Cyan
        & $shortcutScript
    }
}

$cscCandidates = @(
    "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe",
    "C:\Windows\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)
$cscPath = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $cscPath) {
    throw "Windows C# compiler (csc.exe) not found in .NET Framework 4.x folder."
}

$mainArgs = @(
    "/nologo",
    "/target:winexe",
    "/optimize+",
    "/r:System.Windows.Forms.dll",
    "/r:System.Drawing.dll",
    "/out:`"$OutMainExe`""
)
if (Test-Path $IconPath) {
    $mainArgs += "/win32icon:`"$IconPath`""
}
$mainArgs += "`"$MainCs`""

Write-Host "Compiling Delights-Voice-Clone.exe..." -ForegroundColor Cyan
& $cscPath @mainArgs
if ($LASTEXITCODE -ne 0) {
    throw "Failed to compile Delights-Voice-Clone.exe"
}

Write-Host ""
Write-Host "[OK] Built: $OutMainExe" -ForegroundColor Green