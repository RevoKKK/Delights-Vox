$ErrorActionPreference = "Stop"

$ScriptDir   = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot    = Split-Path -Parent $ScriptDir
$LauncherDir = Join-Path $ScriptDir "launcher"
$WebViewDir  = Join-Path $LauncherDir "webview2"
$IconPath    = Join-Path $RepoRoot "public\assets\icons\delights-voice.ico"
$MainCs      = Join-Path $LauncherDir "DelightsLauncher.cs"
$OutMainExe  = Join-Path $RepoRoot "Delights-Voice-Clone.exe"

$CoreDll     = Join-Path $WebViewDir "Microsoft.Web.WebView2.Core.dll"
$WinFormsDll = Join-Path $WebViewDir "Microsoft.Web.WebView2.WinForms.dll"
$LoaderDll   = Join-Path $WebViewDir "WebView2Loader.dll"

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

Write-Host "Compiling native WebView2 Delights-Voice-Clone.exe..." -ForegroundColor Cyan
& $cscPath @mainArgs
if ($LASTEXITCODE -ne 0) {
    throw "Failed to compile Delights-Voice-Clone.exe"
}

Write-Host ""
Write-Host "[OK] Built native app: $OutMainExe" -ForegroundColor Green
