#!/bin/sh
# Build AnyTrans.app for the Mac this script is running on.
set -eu
cd "$(dirname "$0")/.."
swift build -c release
bin=".build/release/AnyTrans"
if [ ! -x "$bin" ]; then
    echo "expected $bin" >&2
    exit 1
fi
app="dist/AnyTrans.app"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp "$bin" "$app/Contents/MacOS/AnyTrans"
cp packaging/Info.plist "$app/Contents/Info.plist"
printf 'APPL????' > "$app/Contents/PkgInfo"
codesign --force --deep --sign - "$app"
echo "Built $app"
