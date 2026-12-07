#!/bin/bash
# Wraps the SwiftPM executable in BX.app. Run this on a Mac.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname)" != "Darwin" ]]; then
  echo "bundle-app.sh builds the macOS app. Run it on a Mac." >&2
  exit 1
fi

swift build -c release --product BX
BIN="$(swift build -c release --product BX --show-bin-path)/BX"
APP="dist/BX.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp "$BIN" "$APP/Contents/MacOS/BX"
cp macos/Info.plist "$APP/Contents/Info.plist"
chmod +x "$APP/Contents/MacOS/BX"
codesign --force --sign - "$APP"
echo "Built $APP"
