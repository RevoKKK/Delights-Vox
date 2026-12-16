#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$SCRIPT_DIR"
cd "$REPO_ROOT"

APP_URL="http://127.0.0.1:3000"
PID_FILE="$REPO_ROOT/data/voxcpm-local.pid"
NEXT_BIN="$REPO_ROOT/node_modules/next/dist/bin/next"
BUILD_ID="$REPO_ROOT/.next/BUILD_ID"
NEXT_PID=""

# --- Helpers ---
step() {
  echo ""
  echo "============================================================"
  echo "  $1"
  echo "============================================================"
}

info() { echo "  [INFO] $1"; }
ok()   { echo "  [OK]   $1"; }
warn() { echo "  [WARN] $1"; }
err()  { echo "  [ERR]  $1" >&2; }

kill_port() {
  local port="$1"
  local pids=""
  if command -v lsof >/dev/null 2>&1; then
    pids="$(lsof -ti "tcp:${port}" 2>/dev/null || true)"
  elif command -v fuser >/dev/null 2>&1; then
    fuser -k "${port}/tcp" >/dev/null 2>&1 || true
    return 0
  fi

  if [ -n "$pids" ]; then
    for p in $pids; do
      kill -TERM "$p" 2>/dev/null || true
    done
    sleep 1
    for p in $pids; do
      kill -KILL "$p" 2>/dev/null || true
    done
  fi
}

stop_servers() {
  if [ -n "${NEXT_PID:-}" ] && kill -0 "$NEXT_PID" 2>/dev/null; then
    kill -TERM "$NEXT_PID" 2>/dev/null || true
  fi

  if [ -f "$PID_FILE" ]; then
    local saved_pid
    saved_pid="$(head -n 1 "$PID_FILE" 2>/dev/null || true)"
    if [[ "$saved_pid" =~ ^[0-9]+$ ]]; then
      kill -TERM "$saved_pid" 2>/dev/null || true
    fi
    rm -f "$PID_FILE"
  fi

  kill_port 3000
  kill_port 7860
}

get_node_major() {
  if ! command -v node >/dev/null 2>&1; then
    echo 0
    return
  fi
  local ver
  ver="$(node -v 2>/dev/null | sed 's/^v//')"
  echo "${ver%%.*}"
}

ensure_node() {
  local major
  major="$(get_node_major)"
  if [ "$major" -ge 20 ] 2>/dev/null; then
    ok "Node.js $(node -v) detected."
    return 0
  fi

  err "Node.js 20 LTS or newer is required (found: $(node -v 2>/dev/null || echo 'none'))."
  if [ "$(uname -s)" = "Darwin" ]; then
    info "Install via Homebrew:  brew install node@20"
  else
    info "Install via NodeSource / nvm:  https://nodejs.org/"
  fi
  exit 1
}

check_ffmpeg() {
  if command -v ffmpeg >/dev/null 2>&1; then
    ok "ffmpeg detected."
  else
    warn "ffmpeg not found. Audio conversion/mastering requires ffmpeg."
    if [ "$(uname -s)" = "Darwin" ]; then
      info "Install via Homebrew:  brew install ffmpeg"
    else
      info "Install via apt:       sudo apt install -y ffmpeg"
    fi
  fi
}

needs_rebuild() {
  NEEDS_NPM_INSTALL=0
  [ ! -f "$BUILD_ID" ] && return 0

  local installed_lock="$REPO_ROOT/node_modules/.package-lock.json"
  local ref_lock="$BUILD_ID"
  [ -f "$installed_lock" ] && ref_lock="$installed_lock"

  if [ -f "$REPO_ROOT/package.json" ] && [ "$REPO_ROOT/package.json" -nt "$ref_lock" ]; then
    NEEDS_NPM_INSTALL=1
    return 0
  fi
  if [ -f "$REPO_ROOT/package-lock.json" ] && [ "$REPO_ROOT/package-lock.json" -nt "$ref_lock" ]; then
    NEEDS_NPM_INSTALL=1
    return 0
  fi

  local cfg
  for cfg in \
    package.json package-lock.json next.config.ts next.config.mjs next.config.js \
    tailwind.config.ts tailwind.config.js postcss.config.js postcss.config.mjs tsconfig.json; do
    if [ -f "$REPO_ROOT/$cfg" ] && [ "$REPO_ROOT/$cfg" -nt "$BUILD_ID" ]; then
      return 0
    fi
  done

  if [ -d "$REPO_ROOT/src" ]; then
    local newer_file
    newer_file="$(find "$REPO_ROOT/src" -type f -newer "$BUILD_ID" 2>/dev/null | head -n 1 || true)"
    if [ -n "$newer_file" ]; then
      return 0
    fi
  fi

  return 1
}

run_first_setup() {
  step "Welcome to Delights Voice Clone — First-Time Setup"
  echo "  1) Fast Setup — Online (Hugging Face) [~1-2 min, no GPU required]"
  echo "  2) Full Setup — Local Engine (Python/VoxCPM2) + Online (HF)"
  echo "  3) Cancel"
  echo ""
  local choice
  read -r -p "  Choose an option [1/2/3] (default 1): " choice
  choice="${choice:-1}"

  case "$choice" in
    1)
      step "Fast Setup (Online Hugging Face Mode)"
      ensure_node
      check_ffmpeg
      step "Installing Dependencies (npm install)"
      npm install
      step "Building Production Studio (npm run build)"
      npm run build
      ok "Fast setup complete!"
      ;;
    2)
      step "Full Setup (Local VoxCPM2 + Online HF)"
      ensure_node
      check_ffmpeg
      step "Installing Dependencies (npm install)"
      npm install
      step "Building Production Studio (npm run build)"
      npm run build
      if [ -f "$REPO_ROOT/scripts/voxcpm-local.sh" ]; then
        chmod +x "$REPO_ROOT/scripts/voxcpm-local.sh"
        ok "Local Python launcher ready: scripts/voxcpm-local.sh"
        info "The local Python venv & VoxCPM2 weights will auto-initialize when you start Local Mode inside the Studio."
      fi
      ok "Full setup complete!"
      ;;
    *)
      info "Setup cancelled."
      exit 0
      ;;
  esac
}

open_browser_when_ready() {
  (
    for _ in $(seq 1 40); do
      if curl -sf "${APP_URL}/api/health" >/dev/null 2>&1 || curl -sf "$APP_URL" >/dev/null 2>&1; then
        if [ "$(uname -s)" = "Darwin" ]; then
          open "$APP_URL" >/dev/null 2>&1 || true
        elif command -v xdg-open >/dev/null 2>&1; then
          xdg-open "$APP_URL" >/dev/null 2>&1 || true
        fi
        exit 0
      fi
      sleep 0.5
    done
  ) &
}

# --- Parse Flags ---
FORCE_SETUP=0
FORCE_REBUILD=0
FORCE_STOP=0

for arg in "$@"; do
  case "$arg" in
    --stop|-stop)       FORCE_STOP=1 ;;
    --setup|-setup)     FORCE_SETUP=1 ;;
    --rebuild|-rebuild) FORCE_REBUILD=1 ;;
  esac
done

if [ "$FORCE_STOP" -eq 1 ]; then
  stop_servers
  ok "Delights Voice Clone stopped and GPU/memory released."
  exit 0
fi

# --- 1. First-Time Setup or Auto-Rebuild ---
NEEDS_NPM_INSTALL=0
if [ "$FORCE_SETUP" -eq 1 ] || [ ! -f "$NEXT_BIN" ] || [ ! -f "$BUILD_ID" ]; then
  run_first_setup
elif [ "$FORCE_REBUILD" -eq 1 ] || needs_rebuild; then
  step "Code Changes Detected — Rebuilding Delights Voice Clone"
  ensure_node
  kill_port 3000
  if [ "$NEEDS_NPM_INSTALL" -eq 1 ]; then
    step "Updating Dependencies (npm install)"
    npm install
  fi
  step "Building Updated Production Bundle (npm run build)"
  npm run build
  ok "Build updated!"
fi

# --- 2. Launch Studio with Auto-Stop on Exit ---
ensure_node
kill_port 3000

cleanup() {
  echo ""
  info "Shutting down Delights Voice Clone servers..."
  stop_servers
  ok "Stopped cleanly."
}
trap cleanup EXIT INT TERM

step "Starting Delights Voice Clone at $APP_URL"
info "Press Ctrl+C or close this terminal window to stop all servers cleanly."

open_browser_when_ready
HOSTNAME=127.0.0.1 PORT=3000 node "$NEXT_BIN" start -H 127.0.0.1 -p 3000 &
NEXT_PID=$!
wait "$NEXT_PID"