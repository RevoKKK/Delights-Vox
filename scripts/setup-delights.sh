#!/usr/bin/env bash
set -euo pipefail

# Delights Vox — One-Click Setup for macOS & Linux
# Automatically finds Python 3.10–3.12, detects Apple Silicon MPS / NVIDIA CUDA / CPU,
# creates local-server/.voxcpm-venv, locks PyTorch wheel, and prepares desktop shortcuts.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SERVER_DIR="$REPO_ROOT/local-server"
VENV_DIR="$SERVER_DIR/.voxcpm-venv"
REQ_FILE="$SERVER_DIR/requirements.txt"
ENV_LOCAL="$REPO_ROOT/.env.local"
STATIC_OUT="$REPO_ROOT/out/index.html"

FORCE_CPU=0
RECREATE_VENV=0
REBUILD_UI=0
CREATE_SHORTCUT=1

for arg in "$@"; do
  case "$arg" in
    --cpu)           FORCE_CPU=1 ;;
    --recreate-venv) RECREATE_VENV=1 ;;
    --rebuild-ui)    REBUILD_UI=1 ;;
    --no-shortcut)   CREATE_SHORTCUT=0 ;;
    -h|--help)
      echo "Usage: ./scripts/setup-delights.sh [--cpu] [--recreate-venv] [--rebuild-ui] [--no-shortcut]"
      exit 0
      ;;
  esac
done

OS_NAME="$(uname -s)"
ARCH_NAME="$(uname -m)"

step() {
  echo ""
  echo "============================================================"
  echo "  $1"
  echo "============================================================"
}
ok()   { echo "  [OK] $1"; }
info() { echo "  [..] $1"; }
warn() { echo "  [!!] $1"; }
err()  { echo "  [XX] $1" >&2; }

test_python_candidate() {
  local py="$1"
  [ -n "$py" ] && [ -x "$py" ] || return 1
  "$py" -c 'import sys; v=sys.version_info; sys.exit(0 if (v[0]==3 and 10<=v[1]<=12 and sys.maxsize>2**32) else 1)' >/dev/null 2>&1
}

find_supported_python() {
  local candidates=(
    "python3.12"
    "python3.11"
    "python3.10"
    "/opt/homebrew/opt/python@3.12/bin/python3.12"
    "/opt/homebrew/opt/python@3.11/bin/python3.11"
    "/opt/homebrew/opt/python@3.10/bin/python3.10"
    "/usr/local/opt/python@3.12/bin/python3.12"
    "/usr/local/opt/python@3.11/bin/python3.11"
    "/usr/local/opt/python@3.10/bin/python3.10"
    "python3"
  )
  local cand resolved
  for cand in "${candidates[@]}"; do
    if [[ "$cand" == /* ]]; then
      resolved="$cand"
    else
      resolved="$(command -v "$cand" 2>/dev/null || true)"
    fi
    if [ -n "$resolved" ] && test_python_candidate "$resolved"; then
      echo "$resolved"
      return 0
    fi
  done
  return 1
}

# ------------------------------------------------------------------
# 1. Check Python 3.10 - 3.12 (64-bit)
# ------------------------------------------------------------------
step "1/4 Checking Python 3.10 - 3.12 (64-bit) [$OS_NAME / $ARCH_NAME]"

PY_BIN="$(find_supported_python || true)"
USE_UV_VENV=0

if [ -z "$PY_BIN" ] && [ "$OS_NAME" = "Darwin" ] && command -v brew >/dev/null 2>&1; then
  warn "Python 3.10–3.12 not found. Installing python@3.12 via Homebrew..."
  if brew install python@3.12; then
    PY_BIN="$(find_supported_python || true)"
  fi
fi

if [ -z "$PY_BIN" ] && command -v uv >/dev/null 2>&1; then
  info "System Python 3.10–3.12 not found, using 'uv' to provision Python 3.12..."
  USE_UV_VENV=1
fi

if [ -z "$PY_BIN" ] && [ "$USE_UV_VENV" -eq 0 ]; then
  err "64-bit Python 3.10–3.12 is required (Python 3.13+ is not supported by VoxCPM2)."
  if [ "$OS_NAME" = "Darwin" ]; then
    info "Install via Homebrew:  brew install python@3.12"
    info "Or download Python 3.12 from https://www.python.org/downloads/macos/"
  else
    info "Ubuntu/Debian:  sudo apt update && sudo apt install -y python3.12 python3.12-venv"
    info "Or install uv:  curl -LsSf https://astral.sh/uv/install.sh | sh"
  fi
  exit 1
fi

if [ "$USE_UV_VENV" -eq 0 ]; then
  PY_VER="$("$PY_BIN" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")')"
  ok "Python $PY_VER found at $PY_BIN"
fi

# ------------------------------------------------------------------
# 2. Detect Hardware (Apple Silicon MPS / Linux NVIDIA CUDA / CPU)
# ------------------------------------------------------------------
step "2/4 Detecting Hardware & Compatible PyTorch Build"

TORCH_MODE="cpu"
TORCH_PLANS=("cpu|CPU-only|https://download.pytorch.org/whl/cpu|cpu")

if [ "$OS_NAME" = "Darwin" ]; then
  if [ "$FORCE_CPU" -eq 1 ]; then
    TORCH_MODE="cpu"
    TORCH_PLANS=("mac-cpu|macOS CPU (default PyPI)||cpu")
    info "Forced CPU mode on macOS."
  elif [ "$ARCH_NAME" = "arm64" ]; then
    TORCH_MODE="mps"
    TORCH_PLANS=("mac-mps|macOS Apple Silicon (Metal MPS)||mps")
    ok "Apple Silicon ($ARCH_NAME) detected — enabling Metal GPU (MPS)."
  else
    TORCH_MODE="cpu"
    TORCH_PLANS=("mac-intel|macOS Intel (CPU)||cpu")
    info "Intel Mac detected — using CPU PyTorch build."
  fi
else
  # Linux NVIDIA CUDA detection
  if [ "$FORCE_CPU" -eq 0 ] && command -v nvidia-smi >/dev/null 2>&1; then
    SMI_BANNER="$(nvidia-smi 2>/dev/null || true)"
    if [ -n "$SMI_BANNER" ]; then
      GPU_LINE="$(nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits 2>/dev/null | head -n 1 || true)"
      GPU_NAME="$(echo "$GPU_LINE" | awk -F',' '{gsub(/^[ \t]+|[ \t]+$/,"",$1); print $1}')"
      DRV_VER="$(echo "$GPU_LINE" | awk -F',' '{gsub(/^[ \t]+|[ \t]+$/,"",$2); print $2}')"
      VRAM_MB="$(echo "$GPU_LINE" | awk -F',' '{gsub(/^[ \t]+|[ \t]+$/,"",$3); print $3}')"
      CUDA_TEXT="$(echo "$SMI_BANNER" | sed -nE 's/.*CUDA([^0-9]*)Version:[[:space:]]*([0-9]+\.[0-9]+).*/\2/p' | head -n 1)"

      CUDA_MAJOR=0
      CUDA_MINOR=0
      if [ -n "$CUDA_TEXT" ]; then
        CUDA_MAJOR="${CUDA_TEXT%%.*}"
        CUDA_MINOR="${CUDA_TEXT#*.}"
      elif [[ "$DRV_VER" =~ ^([0-9]+) ]]; then
        DRV_MAJ="${BASH_REMATCH[1]}"
        if   [ "$DRV_MAJ" -ge 570 ]; then CUDA_MAJOR=12; CUDA_MINOR=8
        elif [ "$DRV_MAJ" -ge 560 ]; then CUDA_MAJOR=12; CUDA_MINOR=6
        elif [ "$DRV_MAJ" -ge 550 ]; then CUDA_MAJOR=12; CUDA_MINOR=4
        elif [ "$DRV_MAJ" -ge 530 ]; then CUDA_MAJOR=12; CUDA_MINOR=1
        elif [ "$DRV_MAJ" -ge 520 ]; then CUDA_MAJOR=11; CUDA_MINOR=8
        fi
        [ "$CUDA_MAJOR" -gt 0 ] && CUDA_TEXT="${CUDA_MAJOR}.${CUDA_MINOR} (driver ${DRV_VER})"
      fi

      ok "NVIDIA GPU detected: ${GPU_NAME:-NVIDIA GPU} (${VRAM_MB:-?} MB VRAM, Driver ${DRV_VER:-?}, CUDA ${CUDA_TEXT:-?})"
      CUDA_NUM=$((CUDA_MAJOR * 100 + CUDA_MINOR))
      IS_BLACKWELL=0
      if echo "${GPU_NAME:-}" | grep -qiE 'RTX[[:space:]]*50[0-9]{2}|Blackwell|B[12]00'; then
        IS_BLACKWELL=1
      fi

      if [ "$IS_BLACKWELL" -eq 1 ] || [ "$CUDA_NUM" -ge 1208 ]; then
        TORCH_MODE="cuda"
        TORCH_PLANS=(
          "cu128|CUDA 12.8|https://download.pytorch.org/whl/cu128|cuda"
          "cu126|CUDA 12.6|https://download.pytorch.org/whl/cu126|cuda"
          "cu124|CUDA 12.4|https://download.pytorch.org/whl/cu124|cuda"
        )
      elif [ "$CUDA_NUM" -ge 1206 ]; then
        TORCH_MODE="cuda"
        TORCH_PLANS=(
          "cu126|CUDA 12.6|https://download.pytorch.org/whl/cu126|cuda"
          "cu124|CUDA 12.4|https://download.pytorch.org/whl/cu124|cuda"
          "cu121|CUDA 12.1|https://download.pytorch.org/whl/cu121|cuda"
        )
      elif [ "$CUDA_NUM" -ge 1204 ]; then
        TORCH_MODE="cuda"
        TORCH_PLANS=(
          "cu124|CUDA 12.4|https://download.pytorch.org/whl/cu124|cuda"
          "cu121|CUDA 12.1|https://download.pytorch.org/whl/cu121|cuda"
          "cu118|CUDA 11.8|https://download.pytorch.org/whl/cu118|cuda"
        )
      elif [ "$CUDA_NUM" -ge 1201 ]; then
        TORCH_MODE="cuda"
        TORCH_PLANS=(
          "cu121|CUDA 12.1|https://download.pytorch.org/whl/cu121|cuda"
          "cu118|CUDA 11.8|https://download.pytorch.org/whl/cu118|cuda"
        )
      elif [ "$CUDA_NUM" -ge 1108 ]; then
        TORCH_MODE="cuda"
        TORCH_PLANS=("cu118|CUDA 11.8|https://download.pytorch.org/whl/cu118|cuda")
      else
        warn "NVIDIA driver CUDA ($CUDA_TEXT) is older than 11.8; falling back to CPU build."
      fi
    fi
  else
    info "No NVIDIA GPU detected (or --cpu specified). Using CPU PyTorch build."
  fi
fi

# ------------------------------------------------------------------
# 3. Create / Verify Python venv & Install Locked PyTorch + VoxCPM2
# ------------------------------------------------------------------
step "3/4 Setting Up Local VoxCPM2 Python Environment"

VENV_PY="$VENV_DIR/bin/python"

if [ "$RECREATE_VENV" -eq 1 ] && [ -d "$VENV_DIR" ]; then
  info "Removing existing .voxcpm-venv (--recreate-venv)..."
  rm -rf "$VENV_DIR"
fi

if [ -x "$VENV_PY" ]; then
  if ! test_python_candidate "$VENV_PY"; then
    warn "Existing venv uses unsupported/broken Python. Recreating..."
    rm -rf "$VENV_DIR"
  fi
fi

if [ ! -x "$VENV_PY" ]; then
  info "Creating virtual environment at $VENV_DIR..."
  if [ "$USE_UV_VENV" -eq 1 ]; then
    uv venv --python 3.12 --seed "$VENV_DIR"
  else
    if ! "$PY_BIN" -m venv "$VENV_DIR"; then
      err "Failed to create venv. On Debian/Ubuntu install: sudo apt install -y python3.12-venv"
      exit 1
    fi
  fi
fi
ok "Virtual environment ready."

info "Upgrading pip, setuptools, and wheel..."
"$VENV_PY" -m pip install --upgrade pip setuptools wheel

ACTIVE_LABEL=""
ACTIVE_INDEX=""
ACTIVE_DEVICE="cpu"

for plan in "${TORCH_PLANS[@]}"; do
  IFS='|' read -r _tag label index_url dev <<< "$plan"
  info "Installing PyTorch + torchaudio ($label)..."
  if [ -n "$index_url" ]; then
    if "$VENV_PY" -m pip install --upgrade --force-reinstall torch torchaudio --index-url "$index_url"; then
      ACTIVE_LABEL="$label"
      ACTIVE_INDEX="$index_url"
      ACTIVE_DEVICE="$dev"
      break
    fi
  else
    if "$VENV_PY" -m pip install --upgrade torch torchaudio; then
      ACTIVE_LABEL="$label"
      ACTIVE_INDEX=""
      ACTIVE_DEVICE="$dev"
      break
    fi
  fi
  warn "Install failed for $label; trying next compatible wheel..."
done

if [ -z "$ACTIVE_LABEL" ]; then
  err "Failed to install PyTorch from all candidate indices."
  exit 1
fi
ok "PyTorch installed using $ACTIVE_LABEL."

# Lock exact torch/torchaudio versions so requirements.txt never overwrites CUDA/MPS torch
CONSTRAINTS_FILE="$(mktemp "${TMPDIR:-/tmp}/delights-vox-constraints.XXXXXX.txt")"
trap 'rm -f "$CONSTRAINTS_FILE"' EXIT

"$VENV_PY" -c 'import torch, torchaudio; print(f"torch=={torch.__version__}"); print(f"torchaudio=={torchaudio.__version__}")' > "$CONSTRAINTS_FILE"

info "Installing local-server/requirements.txt (locking $ACTIVE_LABEL PyTorch build)..."
EXTRA_ARGS=()
[ -n "$ACTIVE_INDEX" ] && EXTRA_ARGS=(--extra-index-url "$ACTIVE_INDEX")

if ! "$VENV_PY" -m pip install -r "$REQ_FILE" -c "$CONSTRAINTS_FILE" "${EXTRA_ARGS[@]}"; then
  warn "Constrained install hit a version mismatch; retrying without strict lock and restoring PyTorch wheel if needed..."
  "$VENV_PY" -m pip install -r "$REQ_FILE" "${EXTRA_ARGS[@]}"
fi

info "Verifying PyTorch, GPU, SciPy & VoxCPM2 imports..."
VERIFY_OUT="$("$VENV_PY" -c 'import torch, torchaudio, voxcpm, fastapi, uvicorn, soundfile, numpy, scipy; cuda=torch.cuda.is_available(); mps=(hasattr(torch,"backends") and hasattr(torch.backends,"mps") and torch.backends.mps.is_available()); gpu=torch.cuda.get_device_name(0) if cuda else ("Apple Silicon MPS" if mps else "none"); print(f"torch={torch.__version__} | cuda_build={torch.version.cuda} | cuda={cuda} | mps={mps} | gpu={gpu} | scipy={scipy.__version__}")')"
ok "$VERIFY_OUT"

# Safety net: restore Linux CUDA wheel if pip replaced it with CPU PyPI torch
if [ "$ACTIVE_DEVICE" = "cuda" ] && [ -n "$ACTIVE_INDEX" ]; then
  if echo "$VERIFY_OUT" | grep -qE 'cuda_build=None|cuda=False'; then
    warn "CUDA wheel was overwritten or inactive; restoring $ACTIVE_LABEL wheel..."
    "$VENV_PY" -m pip install --force-reinstall --no-deps torch torchaudio --index-url "$ACTIVE_INDEX"
    VERIFY_OUT="$("$VENV_PY" -c 'import torch; print(f"torch={torch.__version__} | cuda_build={torch.version.cuda} | cuda={torch.cuda.is_available()}")')"
    ok "$VERIFY_OUT"
  fi
fi

FINAL_DEVICE="cpu"
if echo "$VERIFY_OUT" | grep -q "cuda=True"; then
  FINAL_DEVICE="cuda"
elif echo "$VERIFY_OUT" | grep -q "mps=True"; then
  FINAL_DEVICE="mps"
fi

if [ ! -f "$ENV_LOCAL" ]; then
  {
    echo "VOXCPM2_BASE_URL=http://127.0.0.1:7860"
    echo "VOXCPM_DEVICE=$FINAL_DEVICE"
    if [ "$FINAL_DEVICE" = "mps" ]; then
      echo "PYTORCH_ENABLE_MPS_FALLBACK=1"
    fi
  } > "$ENV_LOCAL"
  ok "Created .env.local (VOXCPM_DEVICE=$FINAL_DEVICE)."
else
  info "Keeping existing .env.local unchanged."
fi

# ------------------------------------------------------------------
# 4. Static Studio UI Check & Optional Linux App Shortcut
# ------------------------------------------------------------------
step "4/4 Verifying Studio UI Bundle & Desktop Shortcut"

if [ -f "$STATIC_OUT" ] && [ "$REBUILD_UI" -eq 0 ]; then
  ok "Pre-built Studio UI found (out/index.html). Node.js is not required."
else
  if ! command -v npm >/dev/null 2>&1; then
    err "Node.js 20+ (npm) is required to build the UI because out/index.html is missing."
    exit 1
  fi
  info "Building static Studio UI (out/)..."
  (cd "$REPO_ROOT" && npm install && npm run build && rm -rf .next)
  ok "Static Studio UI built successfully."
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  warn "Optional: 'ffmpeg' not found on PATH. Built-in WSOLA fallback will handle chunk speed, or install ffmpeg for studio-grade speed stretching."
fi

if [ "$OS_NAME" = "Linux" ] && [ "$CREATE_SHORTCUT" -eq 1 ]; then
  APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  DESKTOP_FILE="$APP_DIR/delights-vox.desktop"
  ICON_FILE="$REPO_ROOT/public/assets/icons/delights-vox-logo.png"
  [ ! -f "$ICON_FILE" ] && ICON_FILE="$REPO_ROOT/public/assets/icons/app-icon.png"
  [ ! -f "$ICON_FILE" ] && ICON_FILE="$REPO_ROOT/public/icon.svg"
  mkdir -p "$APP_DIR"
  cat > "$DESKTOP_FILE" <<DESKTOP_EOF
[Desktop Entry]
Type=Application
Name=Delights Vox
Comment=Local Voice Cloning & Multi-Speaker Podcast Studio
Exec="$REPO_ROOT/start-delights.sh"
Path=$REPO_ROOT
Icon=$ICON_FILE
Terminal=true
Categories=AudioVideo;Audio;
StartupNotify=true
DESKTOP_EOF
  chmod +x "$DESKTOP_FILE" || true
  ok "Created Linux app launcher: $DESKTOP_FILE"
fi

echo ""
ok "Delights Vox setup complete! Active device: $FINAL_DEVICE"
