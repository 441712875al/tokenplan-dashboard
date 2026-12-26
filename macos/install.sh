#!/bin/bash
# Build and install the Token Plan menu bar app.
# Usage: ./macos/install.sh [--autostart]
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AUTOSTART=0
if [ "${1:-}" = "--autostart" ]; then AUTOSTART=1; fi

"$ROOT/macos/build.sh"

if [ -w "/Applications" ]; then
  DEST="/Applications/TokenPlan.app"
else
  mkdir -p "$HOME/Applications"
  DEST="$HOME/Applications/TokenPlan.app"
fi

# Stop any running copy before replacing it.
pkill -f "TokenPlan.app/Contents/MacOS/TokenPlanMenuBar" >/dev/null 2>&1 || true
sleep 0.6

rm -rf "$DEST"
cp -R "$ROOT/macos/build/TokenPlan.app" "$DEST"
codesign --force --deep --sign - "$DEST" >/dev/null 2>&1 || true

if [ "$AUTOSTART" = "1" ]; then
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$HOME/Library/LaunchAgents/com.along.tokenplan-menubar.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.along.tokenplan-menubar</string>
  <key>ProgramArguments</key>
  <array><string>$DEST/Contents/MacOS/TokenPlanMenuBar</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
  <key>ProcessType</key><string>Interactive</string>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict>
</plist>
PLIST
  echo "Login auto-start enabled (takes effect at next login)."
fi

# Make sure the local dashboard server is running at least once; the menu bar app
# will also start it automatically on future launches.
if ! curl -fsS --max-time 1 http://127.0.0.1:5178/api/health >/dev/null 2>&1; then
  NODE_BIN="$(command -v node || true)"
  if [ -n "$NODE_BIN" ]; then
    mkdir -p "$ROOT/data"
    (cd "$ROOT" && nohup "$NODE_BIN" server.js > "$ROOT/data/server.log" 2>&1 &) || true
    sleep 1
  fi
fi

open "$DEST"
echo "Installed and launched: $DEST"
