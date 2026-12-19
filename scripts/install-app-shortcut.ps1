$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

# Notify Windows Explorer to refresh desktop & taskbar shortcut icons immediately
try {
    if (-not ("ShellIconRefresh" -as [type])) {
        Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ShellIconRefresh {
    [DllImport("shell32.dll")]
    public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@
    }
} catch {}

$AppName        = "Delights Vox"
$AppVersion     = "v1.0.2"
$ScriptDir      = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot       = Split-Path -Parent $ScriptDir
$AssetsIconsDir = Join-Path $RepoRoot "public\assets\icons"
$SourcePng      = Join-Path $AssetsIconsDir "app-icon.png"
$LegacySource   = Join-Path $RepoRoot "public\app-icon.png"
$LogoPng        = Join-Path $AssetsIconsDir "delights-vox-logo.png"
$IconPath       = Join-Path $AssetsIconsDir "delights-vox.ico"

New-Item -ItemType Directory -Force -Path $AssetsIconsDir | Out-Null

if ((-not (Test-Path $SourcePng)) -and (Test-Path $LegacySource)) {
    Copy-Item -Path $LegacySource -Destination $SourcePng -Force
}

function Load-BitmapNoLock([string]$Path) {
    if (-not (Test-Path $Path)) { return $null }
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    $ms = New-Object System.IO.MemoryStream(,$bytes)
    try {
        $img = [System.Drawing.Image]::FromStream($ms)
        try {
            return New-Object System.Drawing.Bitmap($img)
        } finally {
            $img.Dispose()
        }
    } finally {
        $ms.Dispose()
    }
}

function New-RoundedRectPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = [float]($r * 2.0)
    if ($d -gt $w) { $d = $w }
    if ($d -gt $h) { $d = $h }
    $path.AddArc($x, $y, $d, $d, 180.0, 90.0)
    $path.AddArc([float]($x + $w - $d), $y, $d, $d, 270.0, 90.0)
    $path.AddArc([float]($x + $w - $d), [float]($y + $h - $d), $d, $d, 0.0, 90.0)
    $path.AddArc($x, [float]($y + $h - $d), $d, $d, 90.0, 90.0)
    $path.CloseFigure()
    return $path
}

function New-BrandLogoBitmap([int]$Size = 512) {
    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.Clear([System.Drawing.Color]::Transparent)

        [float]$scale = $Size / 64.0
        $g.ScaleTransform($scale, $scale)

        # Obsidian #13161F squircle with subtle Electric Violet glow & border
        $bgPath = New-RoundedRectPath 2.0 2.0 60.0 60.0 16.0
        $baseBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 19, 22, 31))
        $g.FillPath($baseBrush, $bgPath)
        $baseBrush.Dispose()

        $glowPath = New-Object System.Drawing.Drawing2D.GraphicsPath
        $glowPath.AddEllipse(4.0, 4.0, 56.0, 56.0)
        $glowBrush = New-Object System.Drawing.Drawing2D.PathGradientBrush($glowPath)
        $glowBrush.CenterColor = [System.Drawing.Color]::FromArgb(95, 129, 140, 248)
        $glowBrush.SurroundColors = @([System.Drawing.Color]::FromArgb(0, 19, 22, 31))
        $g.SetClip($bgPath)
        $g.FillPath($glowBrush, $glowPath)
        $g.ResetClip()
        $glowBrush.Dispose()
        $glowPath.Dispose()

        $borderBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
            (New-Object System.Drawing.PointF(6.0, 4.0)),
            (New-Object System.Drawing.PointF(58.0, 60.0)),
            [System.Drawing.Color]::FromArgb(190, 129, 140, 248),
            [System.Drawing.Color]::FromArgb(120, 226, 232, 240)
        )
        $borderPen = New-Object System.Drawing.Pen($borderBrush, 1.6)
        $g.DrawPath($borderPen, $bgPath)
        $borderPen.Dispose()
        $borderBrush.Dispose()
        $bgPath.Dispose()

        # White microphone capsule
        $whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
        $micPath = New-RoundedRectPath 25.5 14.5 13.0 22.5 6.5
        $g.FillPath($whiteBrush, $micPath)
        $micPath.Dispose()
        $whiteBrush.Dispose()

        # Obsidian microphone grille cutouts
        $cutBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 19, 22, 31))
        foreach ($gy in @(20.4, 24.0, 27.6)) {
            $leftSlot = New-RoundedRectPath 24.5 ([float]$gy) 5.2 1.9 0.95
            $rightSlot = New-RoundedRectPath 34.3 ([float]$gy) 5.2 1.9 0.95
            $g.FillPath($cutBrush, $leftSlot)
            $g.FillPath($cutBrush, $rightSlot)
            $leftSlot.Dispose()
            $rightSlot.Dispose()
        }
        $cutBrush.Dispose()

        # Cradle, stand stem, and base
        $standPen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, [float]3.4)
        $standPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
        $standPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
        $g.DrawArc($standPen, [float]21.5, [float]18.0, [float]21.0, [float]23.0, [float]0.0, [float]180.0)
        $g.DrawLine($standPen, [float]32.0, [float]41.0, [float]32.0, [float]47.5)
        $g.DrawLine($standPen, [float]25.8, [float]47.5, [float]38.2, [float]47.5)
        $standPen.Dispose()

        # Symmetrical voice waves
        $wavePen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, [float]3.1)
        $wavePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
        $wavePen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
        $g.DrawArc($wavePen, [float]14.5, [float]21.5, [float]10.5, [float]18.2, [float]138.0, [float]84.0)
        $g.DrawArc($wavePen, [float]9.0,  [float]17.5, [float]12.5, [float]26.2, [float]134.0, [float]92.0)
        $g.DrawArc($wavePen, [float]39.0, [float]21.5, [float]10.5, [float]18.2, [float]-42.0, [float]84.0)
        $g.DrawArc($wavePen, [float]42.5, [float]17.5, [float]12.5, [float]26.2, [float]-46.0, [float]92.0)
        $wavePen.Dispose()
    } finally {
        $g.Dispose()
    }
    return $bmp
}

function Resize-Bitmap([System.Drawing.Bitmap]$Source, [int]$Size) {
    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    try {
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
        $g.Clear([System.Drawing.Color]::Transparent)
        $g.DrawImage($Source, (New-Object System.Drawing.Rectangle(0, 0, $Size, $Size)))
    } finally {
        $g.Dispose()
    }
    return $bmp
}

function Save-MultiSizeIco([System.Drawing.Bitmap]$Source, [string]$OutputPath) {
    $sizes = @(16, 32, 48, 64, 128, 256)
    $pngBlobs = @()

    foreach ($sz in $sizes) {
        $resized = Resize-Bitmap $Source $sz
        $ms = New-Object System.IO.MemoryStream
        try {
            $resized.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
            $pngBlobs += ,@($sz, $ms.ToArray())
        } finally {
            $ms.Dispose()
            $resized.Dispose()
        }
    }

    $fs = [System.IO.File]::Open($OutputPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write)
    $bw = New-Object System.IO.BinaryWriter($fs)
    try {
        # ICO header (6 bytes)
        $bw.Write([UInt16]0)
        $bw.Write([UInt16]1)
        $bw.Write([UInt16]$pngBlobs.Count)

        [UInt32]$offset = [UInt32](6 + (16 * $pngBlobs.Count))
        foreach ($entry in $pngBlobs) {
            [int]$sz = $entry[0]
            [byte[]]$data = $entry[1]
            [byte]$dim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }

            $bw.Write($dim)                # Width
            $bw.Write($dim)                # Height
            $bw.Write([byte]0)             # Palette colors
            $bw.Write([byte]0)             # Reserved
            $bw.Write([UInt16]1)           # Color planes
            $bw.Write([UInt16]32)          # Bits per pixel
            $bw.Write([UInt32]$data.Length)
            $bw.Write($offset)
            $offset += [UInt32]$data.Length
        }

        foreach ($entry in $pngBlobs) {
            [byte[]]$data = $entry[1]
            $bw.Write($data)
        }
    } finally {
        $bw.Dispose()
        $fs.Dispose()
    }
}

# 1. Generate high-res PNG logo and multi-size Windows ICO inside public\assets\icons\
$masterBmp = Load-BitmapNoLock $SourcePng
if (-not $masterBmp) {
    Write-Host "Generating vector Studio Teal logo..." -ForegroundColor Cyan
    $masterBmp = New-BrandLogoBitmap 512
} else {
    Write-Host "Using source icon: $SourcePng" -ForegroundColor Cyan
}

try {
    $splashBmp = Resize-Bitmap $masterBmp 256
    try {
        $splashBmp.Save($LogoPng, [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $splashBmp.Dispose()
    }

    Save-MultiSizeIco $masterBmp $IconPath
} finally {
    $masterBmp.Dispose()
}

Write-Host "[OK] Saved splash logo: $LogoPng" -ForegroundColor Green
Write-Host "[OK] Saved app icon:    $IconPath" -ForegroundColor Green

# 2. Create / update Desktop and Start Menu shortcuts pointing directly to Delights-Vox.exe
$LauncherExe = Join-Path $RepoRoot "Delights-Vox.exe"
$useExe      = Test-Path $LauncherExe

if (-not $useExe) {
    throw "Launcher not found at $LauncherExe. Run scripts\build-exe-launchers.ps1 first."
}

$desktopDir   = [Environment]::GetFolderPath("Desktop")
$startMenuDir = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
$targets = @(
    (Join-Path $desktopDir "$AppName.lnk"),
    (Join-Path $startMenuDir "$AppName.lnk")
)

$wsh = New-Object -ComObject WScript.Shell
try {
    foreach ($lnkPath in $targets) {
        $sc = $wsh.CreateShortcut($lnkPath)
        if ($useExe) {
            $sc.TargetPath = $LauncherExe
            $sc.Arguments  = ""
        } else {
            $sc.TargetPath = "wscript.exe"
            $sc.Arguments  = "`"$fallbackVbs`""
        }
        $sc.WorkingDirectory = $RepoRoot
        $sc.IconLocation     = "$IconPath,0"
        $sc.Description      = "$AppName Studio ($AppVersion)"
        $sc.Save()
        Write-Host "[OK] Updated shortcut:  $lnkPath" -ForegroundColor Green
    }
} finally {
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($wsh)
}

try {
    [ShellIconRefresh]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
} catch {}

Write-Host ""
Write-Host "Done! Desktop & Start Menu shortcuts now use public\assets\icons\delights-vox.ico." -ForegroundColor Cyan