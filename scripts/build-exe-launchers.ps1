$ErrorActionPreference = "Stop"

$ScriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot    = Split-Path -Parent $ScriptDir
$LauncherDir = Join-Path $ScriptDir "launcher"
$WebViewDir  = Join-Path $LauncherDir "webview2"
$IconPath    = Join-Path $RepoRoot "public\assets\icons\delights-voice.ico"
$MainCs      = Join-Path $LauncherDir "DelightsLauncher.cs"
$VersionCs   = Join-Path $LauncherDir "AssemblyVersion.generated.cs"
$PkgJsonPath = Join-Path $RepoRoot "package.json"
$OutMainExe  = Join-Path $RepoRoot "Delights-Vox.exe"
$OldMainExe  = Join-Path $RepoRoot "Delights-Voice-Clone.exe"

$CoreDll     = Join-Path $WebViewDir "Microsoft.Web.WebView2.Core.dll"
$WinFormsDll = Join-Path $WebViewDir "Microsoft.Web.WebView2.WinForms.dll"
$LoaderDll   = Join-Path $WebViewDir "WebView2Loader.dll"

# 1. Read app version from package.json so .exe version always matches app version
$appVersion = "1.0.0"
if (Test-Path $PkgJsonPath) {
    $pkg = Get-Content -Raw -Path $PkgJsonPath | ConvertFrom-Json
    if ($pkg.version) {
        $appVersion = ([string]$pkg.version).Trim()
    }
}
$verParts = ($appVersion -replace '[^0-9.]', '').Split('.') | Where-Object { $_ -ne '' }
while ($verParts.Count -lt 4) { $verParts += '0' }
$win32Version = ($verParts[0..3] -join '.')

if (-not (Test-Path $IconPath)) {
    $shortcutScript = Join-Path $ScriptDir "install-app-shortcut.ps1"
    if (Test-Path $shortcutScript) {
        Write-Host "Generating Studio Teal icon first..." -ForegroundColor Cyan
        & $shortcutScript
    }
}

if (-not (Test-Path $CoreDll) -or -not (Test-Path $WinFormsDll) -or -not (Test-Path $LoaderDll)) {
    Write-Host "Downloading Microsoft.Web.WebView2 runtime bindings (one-time)..." -ForegroundColor Cyan
    New-Item -ItemType Directory -Force -Path $WebViewDir | Out-Null

    $wvVersion = "1.0.2903.40"
    $nupkgUrl  = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$wvVersion/microsoft.web.webview2.$wvVersion.nupkg"
    $tempZip   = Join-Path $env:TEMP "webview2-$wvVersion.zip"
    $tempDir   = Join-Path $env:TEMP "webview2-$wvVersion-extract"

    if (Test-Path $tempZip) { Remove-Item $tempZip -Force }
    if (Test-Path $tempDir) { Remove-Item $tempDir -Recurse -Force }

    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $nupkgUrl -OutFile $tempZip -UseBasicParsing

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($tempZip, $tempDir)

    Copy-Item (Join-Path $tempDir "lib\net462\Microsoft.Web.WebView2.Core.dll") $CoreDll -Force
    Copy-Item (Join-Path $tempDir "lib\net462\Microsoft.Web.WebView2.WinForms.dll") $WinFormsDll -Force
    Copy-Item (Join-Path $tempDir "runtimes\win-x64\native\WebView2Loader.dll") $LoaderDll -Force

    Remove-Item $tempZip -Force -ErrorAction SilentlyContinue
    Remove-Item $tempDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "[OK] WebView2 DLLs ready in scripts\launcher\webview2" -ForegroundColor Green
}

$cscPath = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $cscPath)) {
    throw "64-bit Windows C# compiler (csc.exe) not found at $cscPath"
}

$versionSource = @"
using System.Reflection;

[assembly: AssemblyVersion("$win32Version")]
[assembly: AssemblyFileVersion("$win32Version")]
[assembly: AssemblyInformationalVersion("$appVersion")]
"@
[System.IO.File]::WriteAllText($VersionCs, $versionSource, (New-Object System.Text.UTF8Encoding($false)))

try {
    $mainArgs = @(
        "/nologo",
        "/target:winexe",
        "/platform:x64",
        "/optimize+",
        "/r:System.dll",
        "/r:System.Core.dll",
        "/r:System.Drawing.dll",
        "/r:System.Windows.Forms.dll",
        "/r:`"$CoreDll`"",
        "/r:`"$WinFormsDll`"",
        "/out:`"$OutMainExe`""
    )
    if (Test-Path $IconPath) {
        $mainArgs += "/win32icon:`"$IconPath`""
    }
    $mainArgs += "`"$MainCs`""
    $mainArgs += "`"$VersionCs`""

    Write-Host "Compiling native WebView2 Delights-Vox.exe (v$appVersion / $win32Version)..." -ForegroundColor Cyan
    & $cscPath @mainArgs
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to compile Delights-Vox.exe"
    }
}
finally {
    if (Test-Path $VersionCs) {
        Remove-Item $VersionCs -Force -ErrorAction SilentlyContinue
    }
}

if (Test-Path $OldMainExe) {
    Remove-Item $OldMainExe -Force -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "[OK] Built native app: $OutMainExe (v$appVersion)" -ForegroundColor Green
