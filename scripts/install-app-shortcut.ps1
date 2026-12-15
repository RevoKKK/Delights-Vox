$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing

$ScriptDir    = Split-Path -Parent$MyInvocation.MyCommand.Path
$RepoRoot     = Split-Path -Parent$ScriptDir
$PublicDir    = Join-Path$RepoRoot "public"
$SourcePng    = Join-Path$PublicDir "app-icon.png"
$SplashPng    = Join-Path$PublicDir "delights-voice-logo.png"
$IconPath     = Join-Path$PublicDir "delights-voice.ico"
$VbsPath      = Join-Path$RepoRoot "Delights-Voice-Clone.vbs"

New-Item -ItemType Directory -Force -Path $PublicDir | Out-Null

$helperCode = @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class DelightsIconProcessor
{
    public static Bitmap PrepareFromSource(string path, int targetSize)
    {
        using (var raw = new Bitmap(path))
        {
            int w = raw.Width;
            int h = raw.Height;
            var work = new Bitmap(w, h, PixelFormat.Format32bppArgb);
            using (var g = Graphics.FromImage(work))
            {
                g.DrawImage(raw, 0, 0, w, h);
            }

            try
            {
                RemoveSolidOuterBackground(work);
                Rectangle bounds = FindOpaqueBounds(work);
                return RenderCenteredSquare(work, bounds, targetSize, 0.04f);
            }
            finally
            {
                work.Dispose();
            }
        }
    }

    private static void RemoveSolidOuterBackground(Bitmap bmp)
    {
        int w = bmp.Width;
        int h = bmp.Height;
        var rect = new Rectangle(0, 0, w, h);
        BitmapData data = bmp.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
        try
        {
            int stride = data.Stride;
            int totalBytes = stride * h;
            byte[] buf = new byte[totalBytes];
            Marshal.Copy(data.Scan0, buf, 0, totalBytes);

            int[] cornerCoords = new int[] { 0, 0, w - 1, 0, 0, h - 1, w - 1, h - 1 };
            bool alreadyTransparent = true;
            for (int c = 0; c < cornerCoords.Length; c += 2)
            {
                int idx = cornerCoords[c + 1] * stride + cornerCoords[c] * 4;
                if (buf[idx + 3] >= 20)
                {
                    alreadyTransparent = false;
                    break;
                }
            }
            if (alreadyTransparent) return;

            byte bgB = buf[0];
            byte bgG = buf[1];
            byte bgR = buf[2];

            bool[] visited = new bool[w * h];
            var queue = new Queue<int>();

            Action<int, int> tryEnqueue = delegate(int x, int y)
            {
                if (x < 0 || x >= w || y < 0 || y >= h) return;
                int pos = y * w + x;
                if (visited[pos]) return;

                int idx = y * stride + x * 4;
                byte a = buf[idx + 3];
                if (a < 20)
                {
                    visited[pos] = true;
                    queue.Enqueue(pos);
                    return;
                }

                int diff = Math.Abs(buf[idx] - bgB) + Math.Abs(buf[idx + 1] - bgG) + Math.Abs(buf[idx + 2] - bgR);
                if (diff <= 54)
                {
                    visited[pos] = true;
                    queue.Enqueue(pos);
                }
            };

            for (int x = 0; x < w; x++)
            {
                tryEnqueue(x, 0);
                tryEnqueue(x, h - 1);
            }
            for (int y = 0; y < h; y++)
            {
                tryEnqueue(0, y);
                tryEnqueue(w - 1, y);
            }

            while (queue.Count > 0)
            {
                int pos = queue.Dequeue();
                int x = pos % w;
                int y = pos / w;
                int idx = y * stride + x * 4;
                buf[idx + 3] = 0;

                tryEnqueue(x + 1, y);
                tryEnqueue(x - 1, y);
                tryEnqueue(x, y + 1);
                tryEnqueue(x, y - 1);
            }

            // Soft 1px edge feathering for pixels adjacent to removed background
            for (int y = 1; y < h - 1; y++)
            {
                for (int x = 1; x < w - 1; x++)
                {
                    int pos = y * w + x;
                    if (visited[pos]) continue;
                    if (visited[pos - 1] || visited[pos + 1] || visited[pos - w] || visited[pos + w])
                    {
                        int idx = y * stride + x * 4;
                        int diff = Math.Abs(buf[idx] - bgB) + Math.Abs(buf[idx + 1] - bgG) + Math.Abs(buf[idx + 2] - bgR);
                        if (diff < 110)
                        {
                            double ratio = Math.Max(0.0, Math.Min(1.0, (diff - 50.0) / 60.0));
                            buf[idx + 3] = (byte)(buf[idx + 3] * ratio);
                        }
                    }
                }
            }

            Marshal.Copy(buf, 0, data.Scan0, totalBytes);
        }
        finally
        {
            bmp.UnlockBits(data);
        }
    }

    private static Rectangle FindOpaqueBounds(Bitmap bmp)
    {
        int w = bmp.Width;
        int h = bmp.Height;
        int minX = w, minY = h, maxX = -1, maxY = -1;
        var rect = new Rectangle(0, 0, w, h);
        BitmapData data = bmp.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            int stride = data.Stride;
            byte[] buf = new byte[stride * h];
            Marshal.Copy(data.Scan0, buf, 0, buf.Length);

            for (int y = 0; y < h; y++)
            {
                int row = y * stride;
                for (int x = 0; x < w; x++)
                {
                    if (buf[row + x * 4 + 3] > 24)
                    {
                        if (x < minX) minX = x;
                        if (x > maxX) maxX = x;
                        if (y < minY) minY = y;
                        if (y > maxY) maxY = y;
                    }
                }
            }
        }
        finally
        {
            bmp.UnlockBits(data);
        }

        if (maxX < minX || maxY < minY)
        {
            return new Rectangle(0, 0, w, h);
        }
        return new Rectangle(minX, minY, maxX - minX + 1, maxY - minY + 1);
    }

    public static Bitmap RenderCenteredSquare(Bitmap source, Rectangle srcBounds, int targetSize, float padRatio)
    {
        var dest = new Bitmap(targetSize, targetSize, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(dest))
        {
            g.Clear(Color.Transparent);
            g.SmoothingMode = SmoothingMode.HighQuality;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.CompositingQuality = CompositingQuality.HighQuality;

            float maxDim = targetSize * (1.0f - (padRatio * 2.0f));
            float scale = Math.Min(maxDim / srcBounds.Width, maxDim / srcBounds.Height);
            float drawW = srcBounds.Width * scale;
            float drawH = srcBounds.Height * scale;
            float drawX = (targetSize - drawW) / 2.0f;
            float drawY = (targetSize - drawH) / 2.0f;

            using (var attrs = new ImageAttributes())
            {
                attrs.SetWrapMode(WrapMode.TileFlipXY);
                g.DrawImage(
                    source,
                    new Rectangle(
                        (int)Math.Round(drawX),
                        (int)Math.Round(drawY),
                        (int)Math.Round(drawW),
                        (int)Math.Round(drawH)
                    ),
                    srcBounds.X,
                    srcBounds.Y,
                    srcBounds.Width,
                    srcBounds.Height,
                    GraphicsUnit.Pixel,
                    attrs
                );
            }
        }
        return dest;
    }
}
"@

if (-not ("DelightsIconProcessor" -as [type])) {
    Add-Type -TypeDefinition $helperCode -ReferencedAssemblies System.Drawing
}

function New-RoundedRectPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {$path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $r * 2.0$path.AddArc($x,$y, $d,$d, 180, 90)
    $path.AddArc($x + $w -$d, $y,$d, $d, 270, 90)$path.AddArc($x +$w - $d,$y + $h -$d, $d,$d, 0, 90)
    $path.AddArc($x, $y +$h - $d,$d, $d, 90, 90)$path.CloseFigure()
    return $path
}

function Render-FallbackLogoBitmap([int]$Size) {
    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)$g = [System.Drawing.Graphics]::FromImage($bmp)$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality$g.Clear([System.Drawing.Color]::Transparent)

    $s = $Size / 64.0$badgePath = New-RoundedRectPath (2.0 * $s) (2.0 * $s) (60.0 * $s) (60.0 * $s) (16.0 * $s)$gradBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
        (New-Object System.Drawing.PointF((6.0 * $s), (4.0 * $s))),
        (New-Object System.Drawing.PointF((58.0 * $s), (60.0 * $s))),
        [System.Drawing.Color]::FromArgb(255, 6, 182, 212),
        [System.Drawing.Color]::FromArgb(255, 8, 145, 178)
    )
    $blend = New-Object System.Drawing.Drawing2D.ColorBlend
    $blend.Colors = @(
        [System.Drawing.Color]::FromArgb(255, 6, 182, 212),
        [System.Drawing.Color]::FromArgb(255, 0, 174, 183),
        [System.Drawing.Color]::FromArgb(255, 8, 145, 178)
    )
    $blend.Positions = @([float]0.0, [float]0.52, [float]1.0)$gradBrush.InterpolationColors = $blend$g.FillPath($gradBrush,$badgePath)

    $whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)$micPath = New-RoundedRectPath (25.5 * $s) (14.5 * $s) (13.0 * $s) (22.5 * $s) (6.5 * $s)$g.FillPath($whiteBrush,$micPath)

    foreach ($gy in @(20.4, 24.0, 27.6)) {
        $leftCut  = New-RoundedRectPath (24.5 * $s) ($gy * $s) (5.2 * $s) (1.9 * $s) (0.95 * $s)$rightCut = New-RoundedRectPath (34.3 * $s) ($gy * $s) (5.2 * $s) (1.9 * $s) (0.95 * $s)
        $g.FillPath($gradBrush, $leftCut)$g.FillPath($gradBrush,$rightCut)
        $leftCut.Dispose()$rightCut.Dispose()
    }

    $micPen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, [float](3.4 * $s))
    $micPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round$micPen.EndCap   = [System.Drawing.Drawing2D.LineCap]::Round
    $g.DrawArc($micPen, [float](21.5 * $s), [float](18.0 * $s), [float](21.0 * $s), [float](23.0 * $s), 0, 180)
    $g.DrawLine($micPen, [float](32.0 * $s), [float](41.0 * $s), [float](32.0 * $s), [float](47.5 * $s))
    $g.DrawLine($micPen, [float](25.8 * $s), [float](47.5 * $s), [float](38.2 * $s), [float](47.5 * $s))

    $wavePen = New-Object System.Drawing.Pen([System.Drawing.Color]::White, [float](3.1 * $s))
    $wavePen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round$wavePen.EndCap   = [System.Drawing.Drawing2D.LineCap]::Round
    $g.DrawArc($wavePen, [float](14.5 * $s), [float](13.1 * $s), [float](35.0 * $s), [float](35.0 * $s), 152, 56)
    $g.DrawArc($wavePen, [float](14.5 * $s), [float](13.1 * $s), [float](35.0 * $s), [float](35.0 * $s), -28, 56)
    $g.DrawArc($wavePen, [float](8.8 * $s), [float](7.4 * $s), [float](46.4 * $s), [float](46.4 * $s), 148, 64)
    $g.DrawArc($wavePen, [float](8.8 * $s), [float](7.4 * $s), [float](46.4 * $s), [float](46.4 * $s), -32, 64)

    $wavePen.Dispose()
    $micPen.Dispose()$micPath.Dispose()
    $whiteBrush.Dispose()$gradBrush.Dispose()
    $badgePath.Dispose()$g.Dispose()
    return $bmp
}

function Get-MasterLogoBitmap {
    if (Test-Path $SourcePng) {
        Write-Host "Using custom icon source: $SourcePng" -ForegroundColor Cyan
        return [DelightsIconProcessor]::PrepareFromSource($SourcePng, 256)
    }
    Write-Host "public\app-icon.png not found; generating vector fallback logo..." -ForegroundColor Yellow
    return Render-FallbackLogoBitmap 256
}

function Save-MultiSizeIco([System.Drawing.Bitmap]$Master256, [string]$OutputPath, [int[]]$Sizes) {
    $pngBlobs = @()$srcRect = New-Object System.Drawing.Rectangle(0, 0, $Master256.Width, $Master256.Height)

    foreach ($sz in$Sizes) {
        $resized = if ($sz -eq $Master256.Width) {$Master256.Clone()
        } else {
            [DelightsIconProcessor]::RenderCenteredSquare($Master256,$srcRect, $sz, 0.0) }$ms = New-Object System.IO.MemoryStream
        $resized.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $pngBlobs += ,($ms.ToArray())
        $ms.Dispose()$resized.Dispose()
    }

    $fs = [System.IO.File]::Create($OutputPath)
    $bw = New-Object System.IO.BinaryWriter($fs)
    try {
        $bw.Write([UInt16]0)$bw.Write([UInt16]1)
        $bw.Write([UInt16]$Sizes.Count)

        $offset = 6 + (16 * $Sizes.Count)
        for ($i = 0; $i -lt$Sizes.Count; $i++) {$sz = $Sizes[$i]
            $blob =$pngBlobs[$i]$dimByte = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
            $bw.Write($dimByte)
            $bw.Write($dimByte)
            $bw.Write([byte]0)$bw.Write([byte]0)
            $bw.Write([UInt16]1)$bw.Write([UInt16]32)
            $bw.Write([UInt32]$blob.Length)
            $bw.Write([UInt32]$offset)
            $offset +=$blob.Length
        }

        foreach ($blob in$pngBlobs) {
            $bw.Write($blob)
        }
    } finally {
        $bw.Dispose()$fs.Dispose()
    }
}

$masterBmp = Get-MasterLogoBitmap
try {
    $masterBmp.Save($SplashPng, [System.Drawing.Imaging.ImageFormat]::Png)
    Write-Host "  [OK] High-res Splash PNG : $SplashPng" -ForegroundColor Green

    # Put 256px frame first so Explorer / Taskbar / Splash always get razor-sharp art
    Save-MultiSizeIco -Master256 $masterBmp -OutputPath$IconPath -Sizes @(256, 64, 48, 32, 16)
    Write-Host "  [OK] Multi-size App ICO  : $IconPath" -ForegroundColor Green
} finally {
    $masterBmp.Dispose()
}

function Create-AppShortcut([string]$ShortcutPath) {$wsh = New-Object -ComObject WScript.Shell
    $sc = $wsh.CreateShortcut($ShortcutPath)
    $sc.TargetPath = "$env:WINDIR\System32\wscript.exe"
    $sc.Arguments = "`"$VbsPath`""
    $sc.WorkingDirectory =$RepoRoot
    $sc.IconLocation = "$IconPath,0"
    $sc.Description = "Delights Voice Clone - Local Voice Studio"
    $sc.Save()
}

$desktopShortcut = Join-Path ([Environment]::GetFolderPath("Desktop")) "Delights Voice Clone.lnk"
$startMenuDir    = Join-Path ([Environment]::GetFolderPath("Programs")) "Delights Voice Clone"
$startShortcut   = Join-Path$startMenuDir "Delights Voice Clone.lnk"

New-Item -ItemType Directory -Force -Path $startMenuDir | Out-Null

Create-AppShortcut $desktopShortcut
Write-Host "  [OK] Desktop shortcut    : $desktopShortcut" -ForegroundColor Green

Create-AppShortcut $startShortcut
Write-Host "  [OK] Start Menu shortcut : $startShortcut" -ForegroundColor Green

Write-Host ""
Write-Host "Done! Re-launch 'Delights Voice Clone' from Desktop or Start Menu." -ForegroundColor Cyan