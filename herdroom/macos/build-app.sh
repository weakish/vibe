#!/bin/bash
# Build Herdroom.app next to this script, bundling ../quota.py inside
# Contents/Resources/ so the app can be moved to /Applications or anywhere else.
# Open that bundle on the Mac: open Herdroom.app
# Set QUOTAI_QUOTA_PY to override the bundled quota.py.
# The menu remembers auto refresh: 5m, 15m, 30m, 1h, or off. Default is 15m.
# QUOTAI_REFRESH_INTERVAL overrides that choice for one launch and is not saved.
# open does not pass shell variables, so set the override on the binary:
# QUOTAI_REFRESH_INTERVAL=30s ./Herdroom.app/Contents/MacOS/Herdroom
set -euo pipefail
cd "$(dirname "$0")"
swift build -c release --product Herdroom
bin_dir="$(swift build -c release --product Herdroom --show-bin-path)"
app="Herdroom.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin_dir/Herdroom" "$app/Contents/MacOS/Herdroom"
install -m 0755 ../quota.py "$app/Contents/Resources/quota.py"
cp Info.plist "$app/Contents/Info.plist"
if command -v codesign >/dev/null 2>&1; then
  codesign --force --sign - "$app"
fi
echo "built $(pwd)/$app"
