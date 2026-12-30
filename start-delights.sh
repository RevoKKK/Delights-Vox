#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$SCRIPT_DIR"
SERVER_DIR="$REPO_ROOT/local-server"
VENV_PY="$SERVER_DIR/.voxcpm-venv/bin/python"
SETUP_SH="$REPO_ROOT/scripts/setup-delights.sh"
ENV_LOCAL="$REPO_ROOT/.env.local"
SERVER_PID=""

info() { echo "  [INFO] $1"; }
ok()   { echo "  [OK]   $1"; }
err()  { echo "  [ERR]  $1" >&2; }

FORCE_SETUP=0
SETUP_ARGS=()
for arg in "$@"; do
  case "$arg" in
    --setup)
      FORCE_SETUP=1
      ;;
    --cpu|--recreate-venv|--rebuild-ui|--no-shortcut)
      FORCE_SETUP=1
      SETUP_ARGS+=("$arg")
      ;;
    -h|--help)
      echo "Usage: ./start-delights.sh [--setup] [--cpu] [--recreate-venv] [--rebuild-ui]"
      exit 0
      ;;
  esac
done

cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    info "Stopping Delights Vox server and releasing memory..."
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

cd "$REPO_ROOT"

# 1. One-click automatic first-time setup if venv or UI is missing (or --setup requested)
if [ "$FORCE_SETUP" -eq 1 ] || [ ! -x "$VENV_PY" ] || [ ! -f "$REPO_ROOT/out/index.html" ]; then
  if [ ! -f "$SETUP_SH" ]; then
    err "Missing setup script: $SETUP_SH"
    exit 1
  fi
  info "Running Delights Vox automatic setup..."
  bash "$SETUP_SH" "${SETUP_ARGS[@]}"
fi

# 2. Load .env.local without clobbering explicitly passed environment variables
if [ -f "$ENV_LOCAL" ]; then
  while IFS= read -r raw_line || [ -n "$raw_line" ]; do
    line="${raw_line%$'\r'}"
    case "$line" in
      ""|\#*) continue ;;
    esac
    if [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      key="${BASH_REMATCH[1]}"
      val="${BASH_REMATCH[2]}"
      val="${val#\"}"
      val="${val%\"}"
      val="${val#\'}"
      val="${val%\'}"
      if [ -z "${!key+x}" ]; then
        export "$key=$val"
      fi
    fi
  done < "$ENV_LOCAL"
fi

if [ "$(uname -s)" = "Darwin" ] && [ -z "${PYTORCH_ENABLE_MPS_FALLBACK+x}" ]; then
  export PYTORCH_ENABLE_MPS_FALLBACK=1
fi

HOST="${VOXCPM_HOST:-127.0.0.1}"
PORT="${VOXCPM_PORT:-7860}"
APP_URL="http://${HOST}:${PORT}"

check_health() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsS "${APP_URL}/api/health" >/dev/null 2>&1
  else
    "$VENV_PY" -c "import urllib.request; urllib.request.urlopen('${APP_URL}/api/health', timeout=1)" >/dev/null 2>&1
  fi
}

open_app_url() {
  if command -v open >/dev/null 2>&1; then
    open "$APP_URL"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$APP_URL" >/dev/null 2>&1 &
  fi
}

# Reuse existing running instance if port is already healthy
if check_health; then
  ok "Delights Vox is already running at $APP_URL — opening browser..."
  open_app_url
  exit 0
fi

info "Starting Delights Vox unified FastAPI server at $APP_URL ..."
cd "$SERVER_DIR"
VOXCPM_HOST="$HOST" VOXCPM_PORT="$PORT" "$VENV_PY" -u server.py &
SERVER_PID=$!

for _ in $(seq 1 90); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    err "Delights Vox server exited unexpectedly."
    exit 1
  fi
  if check_health; then
    ok "Delights Vox is running at $APP_URL"
    open_app_url
    break
  fi
  sleep 0.5
done

wait "$SERVER_PID"
