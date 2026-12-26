#!/bin/bash
# Build the native macOS menu bar app (no Xcode project required, only swiftc).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_DIR="$ROOT/macos/build"
APP="$BUILD_DIR/TokenPlan.app"
SDK="$(xcrun --sdk macosx --show-sdk-path)"

ARCH="$(uname -m)"
case "$ARCH" in
  arm64) TARGET="arm64-apple-macosx14.0" ;;
  x86_64) TARGET="x86_64-apple-macosx14.0" ;;
  *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

echo "Compiling TokenPlanMenuBar ($TARGET)…"
swiftc -O -swift-version 5 -target "$TARGET" -sdk "$SDK" \
  -framework AppKit -framework SwiftUI -framework Combine \
  "$ROOT/macos/Sources/Models.swift" \
  "$ROOT/macos/Sources/AppModel.swift" \
  "$ROOT/macos/Sources/Views.swift" \
  "$ROOT/macos/Sources/Credentials.swift" \
  "$ROOT/macos/Sources/main.swift" \
  -o "$APP/Contents/MacOS/TokenPlanMenuBar"

sed "s|__PROJECT_DIR__|$ROOT|g" "$ROOT/macos/Resources/Info.plist" > "$APP/Contents/Info.plist"

if [ -f "$ROOT/macos/Resources/AppIcon.icns" ]; then
  cp "$ROOT/macos/Resources/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
  /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string AppIcon" "$APP/Contents/Info.plist" >/dev/null
fi

# Ad-hoc signature so the app launches cleanly on Apple Silicon and via LaunchAgent.
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true

echo "Built: $APP"
