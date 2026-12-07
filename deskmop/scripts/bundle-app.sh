#!/bin/bash
# Wraps the SwiftPM executable in a menu-bar .app. Run on a Mac.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname)" != "Darwin" ]]; then
  echo "bundle-app.sh builds the macOS app. Run it on a Mac." >&2
  exit 1
fi

swift build -c release --product DeskMop
BIN="$(swift build -c release --product DeskMop --show-bin-path)/DeskMop"
APP="DeskMop.app"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS"
cp "$BIN" "$APP/Contents/MacOS/DeskMop"
cp macos/Info.plist "$APP/Contents/Info.plist"
chmod +x "$APP/Contents/MacOS/DeskMop"
codesign --force --sign - "$APP"
echo "Built $APP"
