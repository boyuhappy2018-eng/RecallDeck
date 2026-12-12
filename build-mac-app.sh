#!/bin/bash
set -e

ROOT="$(cd "$(dirname "$0")" && pwd)"
STAGE_APP="/tmp/RecallDeck_build.app"
DESKTOP_APP="$ROOT/RecallDeck.app"
SYSTEM_APP="/Applications/RecallDeck.app"
ICONSET="/tmp/RecallDeck.iconset"

echo "1. Generating macOS .icns icon..."
rm -rf "$ICONSET"
mkdir -p "$ICONSET"
SRC_ICON="$ROOT/web/icons/icon-1024.png"

for sz in 16 32 128 256 512; do
  sips -z $sz $sz "$SRC_ICON" --out "$ICONSET/icon_${sz}x${sz}.png" >/dev/null
  dbl=$((sz * 2))
  sips -z $dbl $dbl "$SRC_ICON" --out "$ICONSET/icon_${sz}x${sz}@2x.png" >/dev/null
done

rm -rf "$STAGE_APP"
mkdir -p "$STAGE_APP/Contents/MacOS" "$STAGE_APP/Contents/Resources"
iconutil -c icns "$ICONSET" -o "$STAGE_APP/Contents/Resources/AppIcon.icns"
rm -rf "$ICONSET"

echo "2. Bundling web resources (excluding .DS_Store)..."
rsync -a --exclude='.DS_Store' --exclude='._*' "$ROOT/web/" "$STAGE_APP/Contents/Resources/web/"

echo "3. Writing Info.plist..."
cat << 'PLIST' > "$STAGE_APP/Contents/Info.plist"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleExecutable</key>
  <string>RecallDeck</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.local.recalldeck</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>RecallDeck</string>
  <key>CFBundleDisplayName</key>
  <string>RecallDeck</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.2.0</string>
  <key>CFBundleVersion</key>
  <string>120</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>NSHighResolutionCapable</key>
  <string>YES</string>
  <key>NSLocalNetworkUsageDescription</key>
  <string>RecallDeck 需要局域网权限，以便在同一 Wi-Fi 下与你的 iPhone 同步背词进度与词库。</string>
</dict>
</plist>
PLIST

echo "4. Compiling native Swift macOS app..."
swiftc -O -framework Cocoa -framework WebKit -framework Network -framework CoreImage "$ROOT/mac-src/main.swift" -o "$STAGE_APP/Contents/MacOS/RecallDeck"

echo "5. Cleaning xattrs and ad-hoc signing in clean staging dir..."
find "$STAGE_APP" -name '.DS_Store' -delete
xattr -cr "$STAGE_APP"
codesign --force --deep --sign - "$STAGE_APP"
codesign --verify --deep --strict "$STAGE_APP"

echo "6. Installing to /Applications (immune to iCloud Desktop detritus) and Desktop folder..."
rm -rf "$SYSTEM_APP"
ditto --norsrc "$STAGE_APP" "$SYSTEM_APP"
xattr -cr "$SYSTEM_APP"
codesign --verify --deep --strict "$SYSTEM_APP"

rm -rf "$DESKTOP_APP"
ditto --norsrc "$STAGE_APP" "$DESKTOP_APP"
xattr -cr "$DESKTOP_APP"

rm -rf "$STAGE_APP"

LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
if [ -x "$LSREG" ]; then
  "$LSREG" -f "$SYSTEM_APP" >/dev/null 2>&1 || true
fi

echo "Done! Installed clean signed app at:"
echo "  - $SYSTEM_APP"
echo "  - $DESKTOP_APP"
