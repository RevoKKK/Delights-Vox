param(
    [switch]$ForceCpu,
    [switch]$RecreateVenv
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot  = Split-Path -Parent $ScriptDir
$ServerDir = Join-Path $RepoRoot "local-server"
$VenvDir   = Join-Path $ServerDir ".voxcpm-venv"
$ReqFile   = Join-Path $ServerDir "requirements.txt"
$EnvLocal  = Join-Path $RepoRoot ".env.local"

function Write-Step($Title) {
    Write-Host ""
    Write-Host "============================================================" -ForegroundColor DarkCyan
    Write-Host "  $Title" -ForegroundColor Cyan
    Write-Host "============================================================" -ForegroundColor DarkCyan
}

function Write-Ok($Msg)   { Write-Host "  [OK] $Msg" -ForegroundColor Green }
function Write-Warn($Msg) { Write-Host "  [WARN] $Msg" -ForegroundColor Yellow }
function Write-Info($Msg) { Write-Host "  [INFO] $Msg" -ForegroundColor Gray }
function Write-Err($Msg)  { Write-Host "  [ERROR] $Msg" -ForegroundColor Red }

function Refresh-SessionPath {
    $machinePath = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
    $userPath    = [System.Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path    = "$machinePath;$userPath"
}

function Get-NodeMajorVersion {
    try {
        $ver = (& node -v 2>$null).Trim()
        if ($ver -match "^v(\d+)\.") {
            return [int]$Matches[1]
        }
    } catch {
        return 0
    }
    return 0
}

function Find-CompatiblePython {
    # VoxCPM2 / PyTorch stack requires Python 3.10, 3.11, or 3.12 (3.13+ is not supported).
    $pyLauncher = Get-Command "py" -ErrorAction SilentlyContinue
    if ($pyLauncher) {
        foreach ($minor in @("3.12", "3.11", "3.10")) {
            try {
                $out = & py "-$minor" -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}|{sys.executable}')" 2>$null
                if ($LASTEXITCODE -eq 0 -and $out) {
                    $parts = $out.Trim().Split("|")
                    if ($parts.Count -eq 2 -and (Test-Path $parts[1])) {
                        return @{ Version = $parts[0]; Executable = $parts[1] }
                    }
                }
            } catch {}
        }
    }

    $candidates = @()
    foreach ($cmdName in @("python3.12", "python3.11", "python3.10", "python", "python3")) {
        $cmd = Get-Command $cmdName -ErrorAction SilentlyContinue
        if ($cmd -and $cmd.Source) { $candidates += $cmd.Source }
    }
    foreach ($dir in @(
        "$env:LocalAppData\Programs\Python\Python312\python.exe",
        "$env:LocalAppData\Programs\Python\Python311\python.exe",
        "$env:LocalAppData\Programs\Python\Python310\python.exe",
        "$env:ProgramFiles\Python312\python.exe",
        "$env:ProgramFiles\Python311\python.exe",
        "$env:ProgramFiles\Python310\python.exe"
    )) {
        if (Test-Path $dir) { $candidates += $dir }
    }

    foreach ($exe in ($candidates | Select-Object -Unique)) {
        try {
            $out = & $exe -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')" 2>$null
            if ($LASTEXITCODE -eq 0 -and $out -match "^3\.(10|11|12)\.") {
                return @{ Version = $out.Trim(); Executable = $exe }
            }
        } catch {}
    }

    return $null
}

function Detect-NvidiaCuda {
    $nvidiaSmi = $null
    $cmd = Get-Command "nvidia-smi" -ErrorAction SilentlyContinue
    if ($cmd) {
        $nvidiaSmi = $cmd.Source
    } else {
        foreach ($fallback in @(
            "$env:WINDIR\System32\nvidia-smi.exe",
            "$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe"
        )) {
            if (Test-Path $fallback) { $nvidiaSmi = $fallback; break }
        }
    }

    if (-not $nvidiaSmi) {
        return @{ HasGpu = $false; GpuName = ""; DriverVersion = ""; VramMb = 0; CudaMajor = 0; CudaMinor = 0; CudaText = "" }
    }

    try {
        $banner = (& $nvidiaSmi 2>$null) -join "`n"
        if ($LASTEXITCODE -ne 0 -or -not $banner) {
            return @{ HasGpu = $false; GpuName = ""; DriverVersion = ""; VramMb = 0; CudaMajor = 0; CudaMinor = 0; CudaText = "" }
        }

        $cudaMajor = 0
        $cudaMinor = 0
        $cudaText  = ""
        if ($banner -match "CUDA Version:\s*(\d+)\.(\d+)") {
            $cudaMajor = [int]$Matches[1]
            $cudaMinor = [int]$Matches[2]
            $cudaText  = "$cudaMajor.$cudaMinor"
        }

        $gpuLine = (& $nvidiaSmi --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits 2>$null | Select-Object -First 1)
        $gpuName = "NVIDIA GPU"
        $driver  = ""
        $vramMb  = 0
        if ($gpuLine) {
            $cols = $gpuLine.Split(",")
            if ($cols.Count -ge 1) { $gpuName = $cols[0].Trim() }
            if ($cols.Count -ge 2) { $driver  = $cols[1].Trim() }
            if ($cols.Count -ge 3) { [void][int]::TryParse($cols[2].Trim(), [ref]$vramMb) }
        }

        return @{
            HasGpu        = $true
            GpuName       = $gpuName
            DriverVersion = $driver
            VramMb        = $vramMb
            CudaMajor     = $cudaMajor
            CudaMinor     = $cudaMinor
            CudaText      = $cudaText
        }
    } catch {
        return @{ HasGpu = $false; GpuName = ""; DriverVersion = ""; VramMb = 0; CudaMajor = 0; CudaMinor = 0; CudaText = "" }
    }
}

function Select-PyTorchWheel($GpuInfo, [bool]$CpuOnly) {
    if ($CpuOnly -or -not $GpuInfo.HasGpu) {
        return @{ Tag = "cpu"; Label = "CPU-only"; IndexUrl = "https://download.pytorch.org/whl/cpu"; Device = "cpu" }
    }

    $cudaNum = ($GpuInfo.CudaMajor * 100) + $GpuInfo.CudaMinor
    if ($cudaNum -ge 1208) {
        return @{ Tag = "cu128"; Label = "CUDA 12.8"; IndexUrl = "https://download.pytorch.org/whl/cu128"; Device = "cuda" }
    }
    if ($cudaNum -ge 1206) {
        return @{ Tag = "cu126"; Label = "CUDA 12.6"; IndexUrl = "https://download.pytorch.org/whl/cu126"; Device = "cuda" }
    }
    if ($cudaNum -ge 1204) {
        return @{ Tag = "cu124"; Label = "CUDA 12.4"; IndexUrl = "https://download.pytorch.org/whl/cu124"; Device = "cuda" }
    }
    if ($cudaNum -ge 1201) {
        return @{ Tag = "cu121"; Label = "CUDA 12.1"; IndexUrl = "https://download.pytorch.org/whl/cu121"; Device = "cuda" }
    }
    if ($cudaNum -ge 1108) {
        return @{ Tag = "cu118"; Label = "CUDA 11.8"; IndexUrl = "https://download.pytorch.org/whl/cu118"; Device = "cuda" }
    }

    Write-Warn "NVIDIA GPU detected, but Driver CUDA ($($GpuInfo.CudaText)) is older than 11.8. Update your NVIDIA driver for GPU acceleration."
    return @{ Tag = "cpu"; Label = "CPU-only (driver too old)"; IndexUrl = "https://download.pytorch.org/whl/cpu"; Device = "cpu" }
}

function Try-WingetInstall($PackageId, $DisplayName) {
    $winget = Get-Command "winget" -ErrorAction SilentlyContinue
    if (-not $winget) {
        return $false
    }
    $answer = Read-Host "  Install $DisplayName automatically via winget now? [Y/n]"
    if ($answer -and $answer.Trim().ToLower() -ne "y" -and $answer.Trim().ToLower() -ne "yes") {
        return $false
    }
    Write-Info "Running winget install $PackageId..."
    & winget install -e --id $PackageId --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0) {
        return $false
    }
    Refresh-SessionPath
    return $true
}

Write-Host ""
Write-Host "  Delights Voice Clone - Smart Local Setup" -ForegroundColor Green
Write-Host "  Repository: $RepoRoot" -ForegroundColor DarkGray

# ------------------------------------------------------------------
# 1. Check Node.js (v20+)
# ------------------------------------------------------------------
Write-Step "1/5 Checking Node.js (v20+)"
$nodeMajor = Get-NodeMajorVersion
if ($nodeMajor -lt 20) {
    if ($nodeMajor -gt 0) {
        Write-Warn "Found Node.js v$nodeMajor, but v20+ LTS is required."
    } else {
        Write-Warn "Node.js not found."
    }
    $installed = Try-WingetInstall "OpenJS.NodeJS.LTS" "Node.js LTS"
    $nodeMajor = Get-NodeMajorVersion
    if (-not $installed -or $nodeMajor -lt 20) {
        Write-Err "Node.js v20+ is required. Download from https://nodejs.org/ and re-run Setup-Delights-Voice.bat."
        exit 1
    }
}
Write-Ok "Node.js $((& node -v).Trim()) / npm $((& npm -v).Trim())"

# ------------------------------------------------------------------
# 2. Check Python (3.10 - 3.12)
# ------------------------------------------------------------------
Write-Step "2/5 Checking Python (3.10 - 3.12)"
$pyInfo = Find-CompatiblePython
if (-not $pyInfo) {
    Write-Warn "No compatible Python 3.10 - 3.12 found (Python 3.13+ is not supported by VoxCPM2)."
    $installed = Try-WingetInstall "Python.Python.3.12" "Python 3.12"
    $pyInfo = Find-CompatiblePython
    if (-not $installed -or -not $pyInfo) {
        Write-Err "Python 3.10 - 3.12 is required. Install Python 3.12 from https://www.python.org/downloads/ (check 'Add python.exe to PATH') and re-run Setup-Delights-Voice.bat."
        exit 1
    }
}
Write-Ok "Python $($pyInfo.Version) ($($pyInfo.Executable))"

# ------------------------------------------------------------------
# 3. Detect NVIDIA GPU & CUDA Version
# ------------------------------------------------------------------
Write-Step "3/5 Detecting GPU & CUDA Compatibility"
$gpu = Detect-NvidiaCuda
if ($gpu.HasGpu) {
    $vramGb = if ($gpu.VramMb -gt 0) { "$([math]::Round($gpu.VramMb / 1024, 1)) GB VRAM" } else { "VRAM unknown" }
    Write-Ok "GPU: $($gpu.GpuName) ($vramGb)"
    Write-Info "Driver: $($gpu.DriverVersion) | Max Supported CUDA: $($gpu.CudaText)"
} else {
    Write-Warn "No NVIDIA GPU detected (nvidia-smi unavailable). Falling back to CPU mode."
}

$torchPlan = Select-PyTorchWheel $gpu ([bool]$ForceCpu)
Write-Ok "Selected PyTorch build: $($torchPlan.Label) ($($torchPlan.IndexUrl))"

# ------------------------------------------------------------------
# 4. Create / Update Python Virtual Environment & Install VoxCPM2
# ------------------------------------------------------------------
Write-Step "4/5 Setting Up Local VoxCPM2 Python Environment"
$venvPython = Join-Path $VenvDir "Scripts\python.exe"

if ($RecreateVenv -and (Test-Path $VenvDir)) {
    Write-Info "Removing existing .voxcpm-venv (-RecreateVenv)..."
    Remove-Item -Recurse -Force $VenvDir
}

if (Test-Path $venvPython) {
    $venvVer = (& $venvPython -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null)
    if ($LASTEXITCODE -ne 0 -or $venvVer -notmatch "^3\.(10|11|12)$") {
        Write-Warn "Existing venv uses unsupported/broken Python ($venvVer). Recreating..."
        Remove-Item -Recurse -Force $VenvDir
    }
}

if (-not (Test-Path $venvPython)) {
    Write-Info "Creating virtual environment at $VenvDir..."
    & $pyInfo.Executable -m venv $VenvDir
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $venvPython)) {
        Write-Err "Failed to create Python virtual environment."
        exit 1
    }
}
Write-Ok "Virtual environment ready."

Write-Info "Upgrading pip, setuptools, and wheel..."
& $venvPython -m pip install --upgrade pip setuptools wheel
if ($LASTEXITCODE -ne 0) {
    Write-Err "Failed to upgrade pip."
    exit 1
}

Write-Info "Installing PyTorch ($($torchPlan.Label))..."
& $venvPython -m pip install --upgrade torch torchaudio --index-url $torchPlan.IndexUrl
if ($LASTEXITCODE -ne 0 -and $torchPlan.Tag -in @("cu128", "cu126")) {
    Write-Warn "$($torchPlan.Tag) wheel install failed; retrying with cu124..."
    $torchPlan = @{ Tag = "cu124"; Label = "CUDA 12.4 (fallback)"; IndexUrl = "https://download.pytorch.org/whl/cu124"; Device = "cuda" }
    & $venvPython -m pip install --upgrade torch torchaudio --index-url $torchPlan.IndexUrl
}
if ($LASTEXITCODE -ne 0) {
    Write-Err "Failed to install PyTorch from $($torchPlan.IndexUrl)."
    exit 1
}

Write-Info "Installing local-server requirements (keeping CUDA PyTorch build)..."
& $venvPython -m pip install -r $ReqFile --extra-index-url $torchPlan.IndexUrl
if ($LASTEXITCODE -ne 0) {
    Write-Err "Failed to install local-server/requirements.txt."
    exit 1
}

Write-Info "Verifying PyTorch & VoxCPM2 imports..."
$verifyScript = @"
import torch, voxcpm
cuda_ok = torch.cuda.is_available()
gpu_name = torch.cuda.get_device_name(0) if cuda_ok else "none"
print(f"torch={torch.__version__} | cuda_available={cuda_ok} | cuda_build={torch.version.cuda} | gpu={gpu_name}")
"@
$verifyOut = & $venvPython -c $verifyScript
if ($LASTEXITCODE -ne 0) {
    Write-Err "Python verification failed."
    exit 1
}
Write-Ok $verifyOut

if ($torchPlan.Device -eq "cuda" -and $verifyOut -match "cuda_available=False") {
    Write-Warn "PyTorch was replaced by a CPU wheel during dependency resolution. Restoring CUDA wheel..."
    & $venvPython -m pip install --force-reinstall --no-deps torch torchaudio --index-url $torchPlan.IndexUrl
    $verifyOut = & $venvPython -c $verifyScript
    Write-Ok $verifyOut
}

# Create .env.local if missing (never overwrite user's existing secrets/config)
if (-not (Test-Path $EnvLocal)) {
    $envLines = @(
        "VOXCPM2_BASE_URL=http://localhost:7860",
        "VOXCPM_DEVICE=$($torchPlan.Device)"
    )
    Set-Content -Path $EnvLocal -Value ($envLines -join "`r`n") -Encoding UTF8
    Write-Ok "Created .env.local (VOXCPM_DEVICE=$($torchPlan.Device))."
} else {
    Write-Info "Keeping existing .env.local unchanged."
}

# ------------------------------------------------------------------
# 5. Install Node.js Dependencies & Build Production App
# ------------------------------------------------------------------
Write-Step "5/5 Installing Web App Dependencies & Building Production Bundle"
Push-Location $RepoRoot
try {
    Write-Info "Running npm install..."
    & npm install --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) {
        Write-Err "npm install failed."
        exit 1
    }

    Write-Info "Running TypeScript check (npm run lint)..."
    & npm run lint
    if ($LASTEXITCODE -ne 0) {
        Write-Err "TypeScript check failed."
        exit 1
    }

    Write-Info "Building Next.js production bundle (npm run build)..."
    & npm run build
    if ($LASTEXITCODE -ne 0) {
        Write-Err "Next.js build failed."
        exit 1
    }
} finally {
    Pop-Location
}

Write-Host ""
Write-Host "============================================================" -ForegroundColor Green
Write-Host "  Setup Complete! Delights Voice Clone is ready." -ForegroundColor Green
Write-Host "============================================================" -ForegroundColor Green
Write-Host "  PyTorch : $verifyOut" -ForegroundColor White
Write-Host "  Launch  : Double-click Delights-Voice-Clone.vbs" -ForegroundColor Cyan
Write-Host "  Stop    : Double-click Stop-Delights-Voice.vbs" -ForegroundColor Cyan
Write-Host "  Note    : First launch will download openbmb/VoxCPM2 weights (~2 GB)." -ForegroundColor Gray
Write-Host ""