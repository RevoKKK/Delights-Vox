param(
    [switch]$ForceCpu,
    [switch]$RecreateVenv,
    [switch]$RebuildUi
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot  = Split-Path -Parent $ScriptDir
$ServerDir = Join-Path $RepoRoot "local-server"
$VenvDir   = Join-Path $ServerDir ".voxcpm-venv"
$ReqFile   = Join-Path $ServerDir "requirements.txt"
$EnvLocal  = Join-Path $RepoRoot ".env.local"
$StaticOut = Join-Path $RepoRoot "out\index.html"

function Write-Step($Title) {
    Write-Host ""
    Write-Host "============================================================" -ForegroundColor DarkCyan
    Write-Host "  $Title" -ForegroundColor Cyan
    Write-Host "============================================================" -ForegroundColor DarkCyan
}

function Write-Ok($Msg)   { Write-Host "  [OK] $Msg" -ForegroundColor Green }
function Write-Info($Msg) { Write-Host "  [..] $Msg" -ForegroundColor Gray }
function Write-Warn($Msg) { Write-Host "  [!!] $Msg" -ForegroundColor Yellow }
function Write-Err($Msg)  { Write-Host "  [XX] $Msg" -ForegroundColor Red }

function Refresh-SessionPath {
    $machinePath = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
    $userPath    = [System.Environment]::GetEnvironmentVariable("Path", "User")
    $env:Path    = "$machinePath;$userPath"
}

function Invoke-NativeCapture([string]$ExePath, [string[]]$Arguments) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $lines = @(& $ExePath @Arguments 2>$null)
        return @{
            ExitCode = $LASTEXITCODE
            Lines    = $lines
        }
    } catch {
        return @{
            ExitCode = -1
            Lines    = @()
        }
    } finally {
        $ErrorActionPreference = $prev
    }
}

function Invoke-NativeLive([string]$ExePath, [string[]]$Arguments) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $ExePath @Arguments
        return $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prev
    }
}

function Test-PythonCandidate([string]$ExePath) {
    if (-not $ExePath -or -not (Test-Path $ExePath)) { return $null }
    if ($ExePath -like "*WindowsApps*") { return $null }

    $res = Invoke-NativeCapture $ExePath @("-c", "import sys; v=sys.version_info; print(v[0], v[1], v[2], 64 if sys.maxsize>2**32 else 32)")
    if ($res.ExitCode -ne 0 -or $res.Lines.Count -eq 0) { return $null }

    $raw = ([string]$res.Lines[0]).Trim()
    $parts = $raw -split "\s+"
    if ($parts.Count -lt 4) { return $null }
    $ver = "$($parts[0]).$($parts[1]).$($parts[2])"
    $bits = $parts[3]
    if ($ver -match "^3\.(10|11|12)\." -and $bits -eq "64") {
        return @{ Version = $ver; Executable = $ExePath }
    }
    return $null
}

function Find-SupportedPython {
    # 1. Windows py launcher (prefer 3.12 -> 3.11 -> 3.10)
    $pyLauncher = Get-Command "py" -ErrorAction SilentlyContinue
    if ($pyLauncher) {
        foreach ($minor in @("3.12", "3.11", "3.10")) {
            $res = Invoke-NativeCapture $pyLauncher.Source @("-$minor", "-c", "import sys; print(sys.executable)")
            if ($res.ExitCode -eq 0 -and $res.Lines.Count -gt 0) {
                $exe = ([string]$res.Lines[0]).Trim()
                $found = Test-PythonCandidate $exe
                if ($found) { return $found }
            }
        }
    }

    # 2. Direct candidate paths + PATH python
    $candidates = @(
        "$env:LocalAppData\Programs\Python\Python312\python.exe",
        "$env:LocalAppData\Programs\Python\Python311\python.exe",
        "$env:LocalAppData\Programs\Python\Python310\python.exe",
        "$env:ProgramFiles\Python312\python.exe",
        "$env:ProgramFiles\Python311\python.exe",
        "$env:ProgramFiles\Python310\python.exe",
        "C:\Python312\python.exe",
        "C:\Python311\python.exe",
        "C:\Python310\python.exe"
    )
    $pathPy = Get-Command "python" -ErrorAction SilentlyContinue
    if ($pathPy) { $candidates += $pathPy.Source }

    foreach ($exe in ($candidates | Select-Object -Unique)) {
        $found = Test-PythonCandidate $exe
        if ($found) { return $found }
    }

    return $null
}

function Find-NvidiaSmi {
    $cmd = Get-Command "nvidia-smi" -ErrorAction SilentlyContinue
    if ($cmd -and (Test-Path $cmd.Source)) { return $cmd.Source }

    foreach ($p in @(
        "$env:WINDIR\System32\nvidia-smi.exe",
        "$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe"
    )) {
        if (Test-Path $p) { return $p }
    }

    try {
        $ds = Get-ChildItem "$env:WINDIR\System32\DriverStore\FileRepository" -Filter "nvidia-smi.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($ds -and (Test-Path $ds.FullName)) { return $ds.FullName }
    } catch {}

    return $null
}

function Detect-NvidiaCuda {
    $nvidiaSmi = Find-NvidiaSmi
    $wmiNvidia = $null
    try {
        $wmiNvidia = Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match "NVIDIA" } | Select-Object -First 1
    } catch {}

    if (-not $nvidiaSmi) {
        return @{
            HasGpu        = $false
            HasNvidiaHw   = [bool]$wmiNvidia
            GpuName       = if ($wmiNvidia) { [string]$wmiNvidia.Name } else { "" }
            DriverVersion = ""
            VramMb        = 0
            CudaMajor     = 0
            CudaMinor     = 0
            CudaText      = ""
        }
    }

    $bannerRes = Invoke-NativeCapture $nvidiaSmi @()
    $banner = ($bannerRes.Lines -join "`n")
    if ($bannerRes.ExitCode -ne 0 -or -not $banner) {
        return @{ HasGpu = $false; HasNvidiaHw = [bool]$wmiNvidia; GpuName = ""; DriverVersion = ""; VramMb = 0; CudaMajor = 0; CudaMinor = 0; CudaText = "" }
    }

    $cudaMajor = 0
    $cudaMinor = 0
    $cudaText  = ""
    # Supports both "CUDA Version: 12.6" and newer driver "CUDA UMD Version: 13.5"
    if ($banner -match "CUDA(?:\s+\w+)*\s+Version:\s*(\d+)\.(\d+)") {
        $cudaMajor = [int]$Matches[1]
        $cudaMinor = [int]$Matches[2]
        $cudaText  = "$cudaMajor.$cudaMinor"
    }

    $gpuRes = Invoke-NativeCapture $nvidiaSmi @("--query-gpu=name,driver_version,memory.total", "--format=csv,noheader,nounits")
    $gpuName = if ($wmiNvidia) { [string]$wmiNvidia.Name } else { "NVIDIA GPU" }
    $driver  = ""
    $vramMb  = 0
    if ($gpuRes.ExitCode -eq 0 -and $gpuRes.Lines.Count -gt 0) {
        $cols = ([string]$gpuRes.Lines[0]).Split(",")
        if ($cols.Count -ge 1 -and $cols[0].Trim()) { $gpuName = $cols[0].Trim() }
        if ($cols.Count -ge 2) { $driver  = $cols[1].Trim() }
        if ($cols.Count -ge 3) { [void][int]::TryParse($cols[2].Trim(), [ref]$vramMb) }
    }

    # Fallback: infer max CUDA from NVIDIA driver major version if banner omits it
    if ($cudaMajor -eq 0 -and $driver -match "^(\d+)") {
        $drvMajor = [int]$Matches[1]
        if     ($drvMajor -ge 570) { $cudaMajor = 12; $cudaMinor = 8 }
        elseif ($drvMajor -ge 560) { $cudaMajor = 12; $cudaMinor = 6 }
        elseif ($drvMajor -ge 550) { $cudaMajor = 12; $cudaMinor = 4 }
        elseif ($drvMajor -ge 530) { $cudaMajor = 12; $cudaMinor = 1 }
        elseif ($drvMajor -ge 520) { $cudaMajor = 11; $cudaMinor = 8 }
        if ($cudaMajor -gt 0) { $cudaText = "$cudaMajor.$cudaMinor (from driver $driver)" }
    }

    return @{
        HasGpu        = $true
        HasNvidiaHw   = $true
        GpuName       = $gpuName
        DriverVersion = $driver
        VramMb        = $vramMb
        CudaMajor     = $cudaMajor
        CudaMinor     = $cudaMinor
        CudaText      = $cudaText
    }
}

function Select-PyTorchPlans($GpuInfo, [bool]$CpuOnly) {
    $cpuPlan = @{ Tag = "cpu"; Label = "CPU-only"; IndexUrl = "https://download.pytorch.org/whl/cpu"; Device = "cpu" }
    if ($CpuOnly -or -not $GpuInfo.HasGpu) {
        return @($cpuPlan)
    }

    $allCuda = @{
        "cu128" = @{ Tag = "cu128"; Label = "CUDA 12.8"; IndexUrl = "https://download.pytorch.org/whl/cu128"; Device = "cuda" }
        "cu126" = @{ Tag = "cu126"; Label = "CUDA 12.6"; IndexUrl = "https://download.pytorch.org/whl/cu126"; Device = "cuda" }
        "cu124" = @{ Tag = "cu124"; Label = "CUDA 12.4"; IndexUrl = "https://download.pytorch.org/whl/cu124"; Device = "cuda" }
        "cu121" = @{ Tag = "cu121"; Label = "CUDA 12.1"; IndexUrl = "https://download.pytorch.org/whl/cu121"; Device = "cuda" }
        "cu118" = @{ Tag = "cu118"; Label = "CUDA 11.8"; IndexUrl = "https://download.pytorch.org/whl/cu118"; Device = "cuda" }
    }

    $cudaNum = ($GpuInfo.CudaMajor * 100) + $GpuInfo.CudaMinor
    $isBlackwell = ($GpuInfo.GpuName -match "RTX\s*50\d\d|RTX PRO \d+000 Blackwell|B[12]00")

    if ($isBlackwell -or $cudaNum -ge 1208) {
        return @($allCuda["cu128"], $allCuda["cu126"], $allCuda["cu124"])
    }
    if ($cudaNum -ge 1206) {
        return @($allCuda["cu126"], $allCuda["cu124"], $allCuda["cu121"])
    }
    if ($cudaNum -ge 1204) {
        return @($allCuda["cu124"], $allCuda["cu121"], $allCuda["cu118"])
    }
    if ($cudaNum -ge 1201) {
        return @($allCuda["cu121"], $allCuda["cu118"])
    }
    if ($cudaNum -ge 1108) {
        return @($allCuda["cu118"])
    }

    Write-Warn "NVIDIA GPU detected, but Driver CUDA ($($GpuInfo.CudaText)) is older than 11.8. Please update your NVIDIA driver for GPU acceleration."
    return @($cpuPlan)
}

function Try-WingetInstall($PackageId, $DisplayName) {
    $winget = Get-Command "winget" -ErrorAction SilentlyContinue
    if (-not $winget) { return $false }
    Write-Info "Installing $DisplayName automatically via winget..."
    $code = Invoke-NativeLive $winget.Source @("install", "--id", $PackageId, "-e", "--accept-source-agreements", "--accept-package-agreements")
    Refresh-SessionPath
    return ($code -eq 0)
}

# ------------------------------------------------------------------
# 1. Check Python 3.10 - 3.12 (64-bit)
# ------------------------------------------------------------------
Write-Step "1/4 Checking Python 3.10 - 3.12 (64-bit)"
$pyInfo = Find-SupportedPython
if (-not $pyInfo) {
    Write-Warn "64-bit Python 3.10 - 3.12 not found. Attempting automatic installation of Python 3.12..."
    [void](Try-WingetInstall "Python.Python.3.12" "Python 3.12")
    $pyInfo = Find-SupportedPython
}
if (-not $pyInfo) {
    Write-Err "64-bit Python 3.10 - 3.12 is required (Python 3.13+ is not supported by VoxCPM2)."
    Write-Info "Download Python 3.12 (64-bit) from https://www.python.org/downloads/ and re-run Delights-Vox.exe --setup."
    exit 1
}
Write-Ok "Python $($pyInfo.Version) (64-bit) found at $($pyInfo.Executable)"

# ------------------------------------------------------------------
# 2. Detect PC Hardware (NVIDIA GPU & CUDA Compatibility)
# ------------------------------------------------------------------
Write-Step "2/4 Detecting PC GPU & Compatible PyTorch Build"
$gpu = Detect-NvidiaCuda
if ($gpu.HasGpu) {
    $vramGb = if ($gpu.VramMb -gt 0) { "$([math]::Round($gpu.VramMb / 1024, 1)) GB VRAM" } else { "VRAM unknown" }
    Write-Ok "NVIDIA GPU detected: $($gpu.GpuName) ($vramGb)"
    Write-Info "Driver: $($gpu.DriverVersion) | Max Supported CUDA: $($gpu.CudaText)"
} elseif ($gpu.HasNvidiaHw) {
    Write-Warn "NVIDIA hardware detected ($($gpu.GpuName)), but nvidia-smi is unavailable. Install/update your NVIDIA driver for GPU speed; falling back to CPU for now."
} else {
    Write-Info "No NVIDIA GPU detected. Using CPU PyTorch build."
}

$torchPlans = @(Select-PyTorchPlans $gpu ([bool]$ForceCpu))
Write-Ok "Primary PyTorch target: $($torchPlans[0].Label) ($($torchPlans[0].IndexUrl))"

# ------------------------------------------------------------------
# 3. Create / Update Python venv & Install Locked PyTorch + VoxCPM2
# ------------------------------------------------------------------
Write-Step "3/4 Setting Up Local VoxCPM2 Python Environment"
$venvPython = Join-Path $VenvDir "Scripts\python.exe"

if ($RecreateVenv -and (Test-Path $VenvDir)) {
    Write-Info "Removing existing .voxcpm-venv (-RecreateVenv)..."
    Remove-Item -Recurse -Force $VenvDir
}

if (Test-Path $venvPython) {
    $venvRes = Invoke-NativeCapture $venvPython @("-c", "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')")
    $venvVer = if ($venvRes.Lines.Count -gt 0) { ([string]$venvRes.Lines[0]).Trim() } else { "" }
    if ($venvRes.ExitCode -ne 0 -or $venvVer -notmatch "^3\.(10|11|12)$") {
        Write-Warn "Existing venv uses unsupported/broken Python ($venvVer). Recreating..."
        Remove-Item -Recurse -Force $VenvDir
    }
}

if (-not (Test-Path $venvPython)) {
    Write-Info "Creating Python virtual environment at $VenvDir..."
    $code = Invoke-NativeLive $pyInfo.Executable @("-m", "venv", $VenvDir)
    if ($code -ne 0 -or -not (Test-Path $venvPython)) {
        Write-Err "Failed to create Python virtual environment."
        exit 1
    }
}
Write-Ok "Virtual environment ready."

Write-Info "Upgrading pip, setuptools, and wheel..."
if ((Invoke-NativeLive $venvPython @("-m", "pip", "install", "--upgrade", "pip", "setuptools", "wheel")) -ne 0) {
    Write-Err "Failed to upgrade pip."
    exit 1
}

# Install PyTorch from matching CUDA (or CPU) wheel index with automatic fallback
$activePlan = $null
foreach ($plan in $torchPlans) {
    Write-Info "Installing PyTorch + torchaudio ($($plan.Label) from $($plan.IndexUrl))..."
    $code = Invoke-NativeLive $venvPython @("-m", "pip", "install", "--upgrade", "--force-reinstall", "torch", "torchaudio", "--index-url", $plan.IndexUrl)
    if ($code -eq 0) {
        $activePlan = $plan
        break
    }
    Write-Warn "Install failed for $($plan.Label); trying next compatible wheel..."
}
if (-not $activePlan) {
    Write-Err "Failed to install PyTorch from all candidate indices."
    exit 1
}
Write-Ok "PyTorch installed using $($activePlan.Label)."

# Lock exact installed torch/torchaudio versions in a constraints file so requirements.txt NEVER overwrites CUDA torch with CPU PyPI torch
$constraintsFile = Join-Path $env:TEMP "delights-vox-torch-constraints-$PID.txt"
try {
    $lockRes = Invoke-NativeCapture $venvPython @("-c", "import torch, torchaudio; print(f'torch=={torch.__version__}'); print(f'torchaudio=={torchaudio.__version__}')")
    if ($lockRes.ExitCode -eq 0 -and $lockRes.Lines.Count -gt 0) {
        [System.IO.File]::WriteAllText($constraintsFile, ($lockRes.Lines -join "`r`n") + "`r`n", [System.Text.Encoding]::ASCII)
        Write-Info "Installing local-server/requirements.txt (locking $($activePlan.Label) PyTorch build)..."
        $reqCode = Invoke-NativeLive $venvPython @("-m", "pip", "install", "-r", $ReqFile, "-c", $constraintsFile, "--extra-index-url", $activePlan.IndexUrl)
        if ($reqCode -ne 0) {
            Write-Warn "Constrained install hit a version mismatch; retrying requirements without strict lock and restoring CUDA wheel after..."
            $reqCode = Invoke-NativeLive $venvPython @("-m", "pip", "install", "-r", $ReqFile, "--extra-index-url", $activePlan.IndexUrl)
        }
    } else {
        $reqCode = Invoke-NativeLive $venvPython @("-m", "pip", "install", "-r", $ReqFile, "--extra-index-url", $activePlan.IndexUrl)
    }
    if ($reqCode -ne 0) {
        Write-Err "Failed to install local-server/requirements.txt."
        exit 1
    }
} finally {
    if (Test-Path $constraintsFile) { Remove-Item $constraintsFile -Force -ErrorAction SilentlyContinue }
}

Write-Info "Verifying PyTorch, CUDA, SciPy & VoxCPM2 imports..."
$verifyScript = "import torch, torchaudio, voxcpm, fastapi, uvicorn, soundfile, numpy, scipy; ok=torch.cuda.is_available(); gpu=torch.cuda.get_device_name(0) if ok else 'none'; print(f'torch={torch.__version__} | cuda_build={torch.version.cuda} | cuda_available={ok} | gpu={gpu} | scipy={scipy.__version__}')"
$verifyRes = Invoke-NativeCapture $venvPython @("-c", $verifyScript)
$verifyOut = ($verifyRes.Lines -join " ").Trim()
if ($verifyRes.ExitCode -ne 0 -or -not $verifyOut) {
    Write-Err "Python dependency verification failed."
    exit 1
}
Write-Ok $verifyOut

# Safety net: if a CUDA PC somehow ended up with a non-CUDA torch wheel, restore it immediately
if ($activePlan.Device -eq "cuda" -and ($verifyOut -match "cuda_build=None" -or $verifyOut -match "cuda_available=False")) {
    Write-Warn "CUDA wheel was overwritten or inactive during dependency resolution. Force-restoring $($activePlan.Label) wheel..."
    [void](Invoke-NativeLive $venvPython @("-m", "pip", "install", "--force-reinstall", "--no-deps", "torch", "torchaudio", "--index-url", $activePlan.IndexUrl))
    $verifyRes = Invoke-NativeCapture $venvPython @("-c", $verifyScript)
    $verifyOut = ($verifyRes.Lines -join " ").Trim()
    Write-Ok $verifyOut
    if ($verifyOut -match "cuda_available=False") {
        Write-Warn "CUDA is still inactive after restoring $($activePlan.Label). Please update your NVIDIA driver and re-run setup."
    }
}

$finalDevice = if ($verifyOut -match "cuda_available=True") { "cuda" } else { "cpu" }

# Create .env.local as UTF-8 (no BOM) if missing — never overwrite existing user settings/keys
if (-not (Test-Path $EnvLocal)) {
    $envContent = "VOXCPM2_BASE_URL=http://127.0.0.1:7860`r`nVOXCPM_DEVICE=$finalDevice`r`n"
    [System.IO.File]::WriteAllText($EnvLocal, $envContent, (New-Object System.Text.UTF8Encoding($false)))
    Write-Ok "Created .env.local (VOXCPM_DEVICE=$finalDevice)."
} else {
    Write-Info "Keeping existing .env.local unchanged."
}

# ------------------------------------------------------------------
# 4. Static Studio UI Check (No Node.js needed when out/index.html exists)
# ------------------------------------------------------------------
Write-Step "4/4 Verifying Studio UI Bundle"
if ((Test-Path $StaticOut) -and (-not $RebuildUi)) {
    Write-Ok "Pre-built Studio UI found (out\index.html). Node.js is not required."
} else {
    $nodeCmd = Get-Command "node" -ErrorAction SilentlyContinue
    if (-not $nodeCmd) {
        Write-Warn "Pre-built out\index.html is missing and Node.js is not installed. Installing Node.js LTS via winget..."
        [void](Try-WingetInstall "OpenJS.NodeJS.LTS" "Node.js LTS")
        $nodeCmd = Get-Command "node" -ErrorAction SilentlyContinue
    }
    if (-not $nodeCmd) {
        Write-Err "Node.js 20+ is required to build the UI because out\index.html is missing."
        exit 1
    }
    $npmCmd = Get-Command "npm.cmd" -ErrorAction SilentlyContinue
    $npmExe = if ($npmCmd) { $npmCmd.Source } else { "npm" }
    Push-Location $RepoRoot
    try {
        Write-Info "Installing Node.js build dependencies..."
        if ((Invoke-NativeLive $npmExe @("install")) -ne 0) { throw "npm install failed." }
        Write-Info "Exporting static Studio UI (out/)..."
        if ((Invoke-NativeLive $npmExe @("run", "build")) -ne 0) { throw "npm run build failed." }
        $dotNext = Join-Path $RepoRoot ".next"
        if (Test-Path $dotNext) { Remove-Item -Recurse -Force $dotNext -ErrorAction SilentlyContinue }
        Write-Ok "Static Studio UI built successfully."
    } finally {
        Pop-Location
    }
}

Write-Host ""
Write-Ok "Delights Vox setup complete! Active device: $finalDevice"
