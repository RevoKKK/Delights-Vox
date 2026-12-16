$ErrorActionPreference = "SilentlyContinue"

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

# Optional Windows 11 rounded corners & matched dark border for the borderless splash window
try {
    if (-not ("DwmRoundedCorner" -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DwmRoundedCorner {
    [DllImport("dwmapi.dll")]
    public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
}
"@
    }
} catch {}

$AppVersion     = "v1.0.0"
$ScriptDir      = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot       = Split-Path -Parent $ScriptDir
$ServerDir      = Join-Path $RepoRoot "local-server"
$NextBin        = Join-Path $RepoRoot "node_modules\next\dist\bin\next"
$PidFile        = Join-Path $RepoRoot "data\voxcpm-local.pid"
$LogDir         = Join-Path $RepoRoot "data\logs"
$ProfileDir     = Join-Path $RepoRoot "data\app-window-profile"
$AssetsIconsDir = Join-Path $RepoRoot "public\assets\icons"
$IconPath       = Join-Path $AssetsIconsDir "delights-voice.ico"
$SplashPng      = Join-Path $AssetsIconsDir "delights-voice-logo.png"
$SourcePng      = Join-Path $AssetsIconsDir "app-icon.png"
$StudioUrl      = "http://localhost:3000"

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
New-Item -ItemType Directory -Force -Path $ProfileDir | Out-Null
New-Item -ItemType Directory -Force -Path $AssetsIconsDir | Out-Null

# ------------------------------------------------------------------
# Single-Instance Check: if already running, reopen Studio window
# ------------------------------------------------------------------
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\DelightsVoiceCloneHost", [ref]$createdNew)
if (-not $createdNew) {
    try {
        $existingEvent = [System.Threading.EventWaitHandle]::OpenExisting("Local\DelightsVoiceCloneShow")
        [void]$existingEvent.Set()
        $existingEvent.Dispose()
    } catch {}
    $mutex.Dispose()
    exit 0
}

$showEvent = New-Object System.Threading.EventWaitHandle(
    $false,
    [System.Threading.EventResetMode]::AutoReset,
    "Local\DelightsVoiceCloneShow"
)

if ((-not (Test-Path $IconPath)) -or (-not (Test-Path $SplashPng))) {
    $iconGen = Join-Path $ScriptDir "install-app-shortcut.ps1"
    if (Test-Path $iconGen) {
        try { & $iconGen | Out-Null } catch {}
    }
}

# Graceful fallback if legacy icons still sit in public\
if (-not (Test-Path $IconPath))  { $legacy = Join-Path $RepoRoot "public\delights-voice.ico"; if (Test-Path $legacy) { $IconPath = $legacy } }
if (-not (Test-Path $SplashPng)) { $legacy = Join-Path $RepoRoot "public\delights-voice-logo.png"; if (Test-Path $legacy) { $SplashPng = $legacy } }
if (-not (Test-Path $SourcePng)) { $legacy = Join-Path $RepoRoot "public\app-icon.png"; if (Test-Path $legacy) { $SourcePng = $legacy } }

$script:AppIcon = if (Test-Path $IconPath) {
    try { New-Object System.Drawing.Icon($IconPath, 32, 32) } catch { New-Object System.Drawing.Icon($IconPath) }
} else {
    [System.Drawing.SystemIcons]::Application
}

$script:NextProc       = $null
$script:BrowserProc    = $null
$script:TrackingWindow = $false
$script:WindowSeen     = $false
$script:MissedTicks    = 0
$script:LaunchStamp    = [DateTime]::MinValue

function Load-ImageNoLock([string]$Path) {
    if (-not (Test-Path $Path)) { return $null }
    try {
        $bytes = [System.IO.File]::ReadAllBytes($Path)
        $ms = New-Object System.IO.MemoryStream(,$bytes)
        $img = [System.Drawing.Image]::FromStream($ms)
        $bmp = New-Object System.Drawing.Bitmap($img)
        $img.Dispose()
        $ms.Dispose()
        return $bmp
    } catch {
        return $null
    }
}

function Test-PortOpen([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne(90, $false)) {
            $client.EndConnect($iar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Get-RepoPythonProcesses {
    $matches = @()
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" -ErrorAction SilentlyContinue
        foreach ($proc in $procs) {
            $cmd = [string]$proc.CommandLine
            $exe = [string]$proc.ExecutablePath
            $inRepo = ($exe -and $exe.IndexOf($ServerDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
                      ($cmd -and $cmd.IndexOf($ServerDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
            $isServer = $cmd -and ($cmd.IndexOf("server.py", [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
            if ($inRepo -and $isServer) {
                $matches += $proc
            }
        }
    } catch {}
    return $matches
}

function Test-NextServerRunning {
    if ($script:NextProc -and (-not $script:NextProc.HasExited)) {
        return $true
    }
    return (Test-PortOpen 3000)
}

function Stop-ProcessTree([int]$RootPid) {
    if ($RootPid -le 0) { return }
    try {
        $children = Get-CimInstance Win32_Process -Filter "ParentProcessId=$RootPid" -ErrorAction SilentlyContinue
        foreach ($child in $children) {
            if ($child.ProcessId -and $child.ProcessId -ne $RootPid) {
                Stop-ProcessTree ([int]$child.ProcessId)
            }
        }
    } catch {}
    Stop-Process -Id $RootPid -Force -ErrorAction SilentlyContinue
}

function Start-NextServer {
    if (Test-NextServerRunning) { return }

    $webOut = Join-Path $LogDir "next-app.log"
    $webErr = Join-Path $LogDir "next-app.err.log"
    $hasProdBuild = Test-Path (Join-Path $RepoRoot ".next\BUILD_ID")
    $nodeCmd = Get-Command "node" -ErrorAction SilentlyContinue

    if ($hasProdBuild -and $nodeCmd -and (Test-Path $NextBin)) {
        # Direct node launch bound strictly to 127.0.0.1 (never exposed to Wi-Fi/LAN)
        $env:NODE_ENV = "production"
        $script:NextProc = Start-Process -FilePath $nodeCmd.Source `
            -ArgumentList "`"$NextBin`" start -H 127.0.0.1 -p 3000" `
            -WorkingDirectory $RepoRoot `
            -WindowStyle Hidden `
            -RedirectStandardOutput $webOut `
            -RedirectStandardError $webErr `
            -PassThru
    } else {
        $npmScript = if ($hasProdBuild) { "start" } else { "dev" }
        $script:NextProc = Start-Process -FilePath "cmd.exe" `
            -ArgumentList "/c npm run $npmScript -- -H 127.0.0.1 -p 3000" `
            -WorkingDirectory $RepoRoot `
            -WindowStyle Hidden `
            -RedirectStandardOutput $webOut `
            -RedirectStandardError $webErr `
            -PassThru
    }
}

function Stop-LocalPythonEngine {
    if (Test-Path $PidFile) {
        try {
            $savedPid = [int]((Get-Content -Path $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim())
            if ($savedPid -gt 0) { Stop-ProcessTree $savedPid }
        } catch {}
        Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
    }

    foreach ($proc in @(Get-RepoPythonProcesses)) {
        Stop-ProcessTree ([int]$proc.ProcessId)
    }

    $pyPids = Get-NetTCPConnection -LocalPort 7860 -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($p in $pyPids) {
        if ($p -gt 0) {
            Stop-ProcessTree ([int]$p)
        }
    }
}

function Stop-LocalServers {
    Stop-LocalPythonEngine

    if ($script:NextProc) {
        try {
            if (-not $script:NextProc.HasExited) {
                Stop-ProcessTree $script:NextProc.Id
            }
        } catch {}
        $script:NextProc = $null
    }

    $nextPids = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
        Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($p in $nextPids) {
        if ($p -gt 0) {
            Stop-ProcessTree ([int]$p)
        }
    }
}

function Find-AppBrowser {
    $candidates = @(
        "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:LocalAppData\Google\Chrome\Application\chrome.exe"
    )
    foreach ($path in $candidates) {
        if (Test-Path $path) { return $path }
    }
    return $null
}

function Test-AppWindowAlive {
    if ($script:BrowserProc -and (-not $script:BrowserProc.HasExited)) {
        return $true
    }
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" -ErrorAction SilentlyContinue
        foreach ($proc in $procs) {
            $cmd = [string]$proc.CommandLine
            if ($cmd -and $cmd.IndexOf("app-window-profile", [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
                return $true
            }
        }
    } catch {}
    return $false
}

function Open-StudioWindow([bool]$EnsureNext = $true) {
    if ($EnsureNext) {
        Start-NextServer
    }

    $browser = Find-AppBrowser
    if ($browser) {
        $args = @(
            "--app=$StudioUrl",
            "--user-data-dir=`"$ProfileDir`"",
            "--disable-background-mode",
            "--no-first-run",
            "--no-default-browser-check",
            "--window-size=1440,900"
        )
        $script:BrowserProc = Start-Process -FilePath $browser -ArgumentList $args -PassThru
        $script:TrackingWindow = $true
        $script:WindowSeen = $false
        $script:MissedTicks = 0
        $script:LaunchStamp = [DateTime]::UtcNow
    } else {
        Start-Process $StudioUrl
        $script:TrackingWindow = $false
    }
}

# ------------------------------------------------------------------
# Polished Dark Studio Teal Splash Screen (zero border flash + v1.0.0)
# ------------------------------------------------------------------
$splashLogo = Load-ImageNoLock $SplashPng
if (-not $splashLogo) { $splashLogo = Load-ImageNoLock $SourcePng }

$script:SplashStatus = "Starting Delights Voice Studio..."
$script:BarPhase = 0.0

$splash = New-Object System.Windows.Forms.Form
$splash.Text = "Delights Voice Clone $AppVersion"
$splash.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$splash.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
$splash.Size = New-Object System.Drawing.Size(420, 182)
$splash.BackColor = [System.Drawing.Color]::FromArgb(14, 19, 30)
$splash.TopMost = $true
$splash.ShowInTaskbar = $false
$splash.Opacity = 0

$dbProp = $splash.GetType().GetProperty("DoubleBuffered", [System.Reflection.BindingFlags]"Instance,NonPublic")
if ($dbProp) { $dbProp.SetValue($splash, $true, $null) }

$splash.Add_HandleCreated({
    try {
        [int]$roundPref = 2 # DWMWCP_ROUND on Windows 11
        [void][DwmRoundedCorner]::DwmSetWindowAttribute($splash.Handle, 33, [ref]$roundPref, 4)
        [int]$borderColor = 0x00443026 # COLORREF (0x00BBGGRR) matching #263044 dark border
        [void][DwmRoundedCorner]::DwmSetWindowAttribute($splash.Handle, 34, [ref]$borderColor, 4)
    } catch {}
})

$splash.Add_Paint({
    param($sender, $e)
    $g = $e.Graphics
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit

    $borderPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(38, 48, 68), 1)
    $g.DrawRectangle($borderPen, 0, 0, $sender.Width - 1, $sender.Height - 1)
    $borderPen.Dispose()

    $topBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.Point(0, 0)),
        (New-Object System.Drawing.Point($sender.Width, 0)),
        [System.Drawing.Color]::FromArgb(255, 6, 182, 212),
        [System.Drawing.Color]::FromArgb(255, 0, 174, 183)
    )
    $g.FillRectangle($topBrush, 0, 0, $sender.Width, 3)
    $topBrush.Dispose()

    if ($splashLogo) {
        $g.DrawImage($splashLogo, (New-Object System.Drawing.Rectangle(28, 32, 56, 56)))
    }

    $titleFont = New-Object System.Drawing.Font("Segoe UI", 14, [System.Drawing.FontStyle]::Bold)
    $subFont   = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Regular)
    $statFont  = New-Object System.Drawing.Font("Segoe UI", 9, [System.Drawing.FontStyle]::Regular)
    $verFont   = New-Object System.Drawing.Font("Segoe UI", 8.5, [System.Drawing.FontStyle]::Regular)

    $titleBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(241, 245, 249))
    $subBrush   = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(34, 211, 238))
    $statBrush  = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(148, 163, 184))
    $verBrush   = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(100, 116, 139))

    $g.DrawString("Delights Voice Clone", $titleFont, $titleBrush, 98, 35)
    $g.DrawString("Voice Clone Studio", $subFont, $subBrush, 100, 63)
    $g.DrawString($script:SplashStatus, $statFont, $statBrush, 28, 108)

    $rightFmt = New-Object System.Drawing.StringFormat
    $rightFmt.Alignment = [System.Drawing.StringAlignment]::Far
    $verRect = New-Object System.Drawing.RectangleF(28, 152, 364, 18)
    $g.DrawString($AppVersion, $verFont, $verBrush, $verRect, $rightFmt)
    $rightFmt.Dispose()

    $titleFont.Dispose(); $subFont.Dispose(); $statFont.Dispose(); $verFont.Dispose()
    $titleBrush.Dispose(); $subBrush.Dispose(); $statBrush.Dispose(); $verBrush.Dispose()

    $trackX = 28; $trackY = 136; $trackW = 364; $trackH = 6
    $trackBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(30, 41, 59))
    $g.FillRectangle($trackBrush, $trackX, $trackY, $trackW, $trackH)
    $trackBrush.Dispose()

    $pillW = 112
    $travel = $trackW + $pillW
    $pillX = [int](($script:BarPhase * $travel) - $pillW)
    $clipStart = [Math]::Max($trackX, $trackX + $pillX)
    $clipEnd   = [Math]::Min($trackX + $trackW, $trackX + $pillX + $pillW)
    $drawW     = $clipEnd - $clipStart

    if ($drawW -gt 0) {
        $pillBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
            (New-Object System.Drawing.Point($trackX, $trackY)),
            (New-Object System.Drawing.Point($trackX + $trackW, $trackY)),
            [System.Drawing.Color]::FromArgb(255, 6, 182, 212),
            [System.Drawing.Color]::FromArgb(255, 0, 174, 183)
        )
        $g.FillRectangle($pillBrush, $clipStart, $trackY, $drawW, $trackH)
        $pillBrush.Dispose()
    }
})

# Paint complete dark surface + logo while invisible, then reveal in one clean frame
$splash.Show()
$splash.Refresh()
[System.Windows.Forms.Application]::DoEvents()
$splash.Opacity = 1

# Launch lightweight Next.js UI only (Local Python engine stays off until Start is clicked)
Start-NextServer

$deadline = [DateTime]::UtcNow.AddSeconds(30)
$nextCheck = [DateTime]::UtcNow

while ([DateTime]::UtcNow -lt $deadline) {
    $script:BarPhase = ($script:BarPhase + 0.032) % 1.0
    $splash.Invalidate()
    [System.Windows.Forms.Application]::DoEvents()

    if ([DateTime]::UtcNow -ge $nextCheck) {
        if (Test-PortOpen 3000) {
            $script:SplashStatus = "Opening workspace..."
            $splash.Invalidate()
            [System.Windows.Forms.Application]::DoEvents()
            Start-Sleep -Milliseconds 120
            break
        }
        $nextCheck = [DateTime]::UtcNow.AddMilliseconds(180)
    }

    Start-Sleep -Milliseconds 30
}

$splash.Close()
$splash.Dispose()
if ($splashLogo) { $splashLogo.Dispose() }

# ------------------------------------------------------------------
# System Tray Host + Clean Auto-Shutdown on Window Close
# ------------------------------------------------------------------
$appContext = New-Object System.Windows.Forms.ApplicationContext

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $script:AppIcon
$tray.Text = "Delights Voice Clone $AppVersion"
$tray.Visible = $true

$menu = New-Object System.Windows.Forms.ContextMenuStrip

$openItem = $menu.Items.Add("Open Studio")
$openItem.Font = New-Object System.Drawing.Font($openItem.Font, [System.Drawing.FontStyle]::Bold)
$openItem.Add_Click({
    Open-StudioWindow -EnsureNext $true
})

$stopEngineItem = $menu.Items.Add("Stop Local Engine & Free VRAM")
$stopEngineItem.Add_Click({
    Stop-LocalPythonEngine
    $tray.BalloonTipTitle = "Delights Voice Clone"
    $tray.BalloonTipText = "Local voice engine stopped and GPU VRAM released."
    $tray.ShowBalloonTip(2000)
})

[void]$menu.Items.Add("-")

$quitItem = $menu.Items.Add("Quit Delights Voice Clone")
$quitItem.Add_Click({
    $script:Timer.Stop()
    Stop-LocalServers
    $tray.Visible = $false
    $appContext.ExitThread()
})

$tray.ContextMenuStrip = $menu
$tray.Add_DoubleClick({ Open-StudioWindow -EnsureNext $true })

# Open Studio Window immediately without starting Python
Open-StudioWindow -EnsureNext $false

$script:Timer = New-Object System.Windows.Forms.Timer
$script:Timer.Interval = 900
$script:Timer.Add_Tick({
    if ($showEvent.WaitOne(0)) {
        Open-StudioWindow -EnsureNext $true
        return
    }

    if (-not $script:TrackingWindow) { return }

    $alive = Test-AppWindowAlive
    if ($alive) {
        $script:WindowSeen = $true
        $script:MissedTicks = 0
        return
    }

    $elapsed = ([DateTime]::UtcNow - $script:LaunchStamp).TotalSeconds
    if (-not $script:WindowSeen -and $elapsed -lt 8) {
        return
    }

    $script:MissedTicks++
    if ($script:MissedTicks -lt 2) {
        return
    }

    # App window closed -> shut down Next.js + any running Python server + VRAM cleanly
    $script:Timer.Stop()
    $script:TrackingWindow = $false
    Stop-LocalServers
    $tray.Visible = $false
    $appContext.ExitThread()
})
$script:Timer.Start()

try {
    [System.Windows.Forms.Application]::Run($appContext)
} finally {
    if ($script:Timer) { $script:Timer.Dispose() }
    if ($tray) { $tray.Visible = $false; $tray.Dispose() }
    if ($menu) { $menu.Dispose() }
    if ($showEvent) { $showEvent.Dispose() }
    if ($script:AppIcon) { $script:AppIcon.Dispose() }
    if ($mutex) {
        try { $mutex.ReleaseMutex() } catch {}
        $mutex.Dispose()
    }
}