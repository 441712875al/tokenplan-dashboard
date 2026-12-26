#!/bin/bash
# Render the menu bar popover to PNG files for visual review (development helper).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="${1:-$ROOT/macos/build/preview}"
SDK="$(xcrun --sdk macosx --show-sdk-path)"
ARCH="$(uname -m)"
TARGET="$ARCH-apple-macosx14.0"
mkdir -p "$OUT_DIR"

BIN="$OUT_DIR/TokenPlanPreview"
swiftc -O -swift-version 5 -parse-as-library -target "$TARGET" -sdk "$SDK" \
  -framework AppKit -framework SwiftUI -framework Combine \
  "$ROOT/macos/Sources/Models.swift" \
  "$ROOT/macos/Sources/AppModel.swift" \
  "$ROOT/macos/Sources/Views.swift" \
  "$ROOT/macos/Sources/Credentials.swift" \
  "$ROOT/macos/PreviewMain.swift" \
  -o "$BIN"

"$BIN" "$OUT_DIR/popover-light.png" light normal
"$BIN" "$OUT_DIR/popover-used.png" light used
"$BIN" "$OUT_DIR/popover-dark.png" dark normal
"$BIN" "$OUT_DIR/popover-error.png" light error
"$BIN" "$OUT_DIR/popover-empty.png" light empty
"$BIN" "$OUT_DIR/settings.png" light settings
"$BIN" "$OUT_DIR/settings-test.png" light settings-test
