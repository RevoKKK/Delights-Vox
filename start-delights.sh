#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$SCRIPT_DIR"
SERVER_DIR="$REPO_ROOT/local-server"
VENV_PY="$SERVER_DIR/.voxcpm-venv/bin/python"
HOST="${VOXCPM_HOST:-127.0.0.1}"
PORT="${VOXCPM_PORT:-7860}"
APP_URL="http://${HOST}:${PORT}"
SERVER_PID=""

info() { echo "  [INFO] $1"; }
ok()   { echo "  [OK]   $1"; }
err()  { echo "  [ERR]  $1" >&2; }

cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    info "Stopping Delights Vox server and releasing memory..."
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

cd "$REPO_ROOT"

if [ ! -x "$VENV_PY" ]; then
  err "Local Python venv not found at local-server/.voxcpm-venv."
  err "Follow the macOS / Linux Installation Guide in README.md to create the venv first."
  exit 1
fi

if [ ! -f "$REPO_ROOT/out/index.html" ]; then
  info "Static UI (out/index.html) not found. Building once with npm..."
  npm install && npm run build && rm -rf .next
fi

info "Starting Delights Vox unified FastAPI server at $APP_URL ..."
cd "$SERVER_DIR"
VOXCPM_HOST="$HOST" VOXCPM_PORT="$PORT" "$VENV_PY" -u server.py &
SERVER_PID=$!

for _ in $(seq 1 60); do
  if curl -fsS "${APP_URL}/api/health" >/dev/null 2>&1; then
    ok "Delights Vox is running at $APP_URL"
    if command -v open >/dev/null 2>&1; then
      open "$APP_URL"
    elif command -v xdg-open >/dev/null 2>&1; then
      xdg-open "$APP_URL" >/dev/null 2>&1 &
    fi
    break
  fi
  sleep 0.5
done

wait "$SERVER_PID"
