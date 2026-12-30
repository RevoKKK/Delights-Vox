#!/usr/bin/env bash
cd "$(dirname "$0")" || exit 1
bash ./start-delights.sh "$@"
EXIT_CODE=$?
if [ "$EXIT_CODE" -ne 0 ]; then
  echo ""
  echo "  [ERR] Delights Vox exited with code $EXIT_CODE."
  read -r -p "  Press Enter to close this window..."
fi
exit "$EXIT_CODE"
