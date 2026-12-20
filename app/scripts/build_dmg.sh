#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

# rebuild build/dmg/<product>_<version>_<arch>.dmg from this checkout: the
# engine and darktable install tree, made self-contained, then the app, then
# the disk image. needs the build/ tree configured as for development
# (scripts/build.sh does that) and app/node_modules installed (npm install)
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$root"

echo "== the importer"
sh app/scripts/fetch_immporter.sh

echo "== engine and darktable"
cmake --build build
rm -rf build/install
cmake --install build --prefix build/install > build/install.log

echo "== bundling the engine into the app's resources"
python3 -I app/scripts/bundle_engine.py

echo "== app"
# only the .app: tauri's own dmg step scripts Finder, which fails without
# that permission, so the disk image is made below. IMMAGE_TAURI_CONFIG is
# the release build's addition (.github/workflows/build.yml), which also
# writes the updater's .app.tar.gz and its signature
conf=app/src-tauri/tauri.conf.json
product=$(sed -n 's/.*"productName": *"\([^"]*\)".*/\1/p' "$conf" | head -1)
app="app/src-tauri/target/release/bundle/macos/$product.app"
rm -rf "$app" "$app.tar.gz" "$app.tar.gz.sig"
sh app/scripts/build_libgphoto2.sh "$root/build/libgphoto2"
gphoto_config='{"bundle":{"resources":{"../../build/libgphoto2/":"gphoto/"}}}'
(cd app && npm run tauri build -- --config "$gphoto_config" ${IMMAGE_TAURI_CONFIG:+--config "$IMMAGE_TAURI_CONFIG"})

echo "== checking the packaged USB camera runtime"
python3 -I app/scripts/check_libgphoto2.py "$app/Contents/Resources/gphoto"

echo "== disk image"
version=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$conf" | head -1)
# Tauri's own names for the two: aarch64 on Apple silicon, x64 on Intel
case "$(uname -m)" in
  arm64) arch=aarch64 ;;
  x86_64) arch=x64 ;;
  *) echo "no macOS build for $(uname -m)" >&2; exit 1 ;;
esac
dmg="build/dmg/${product}_${version}_${arch}.dmg"
rm -rf build/dmg/stage
mkdir -p build/dmg/stage
cp -R "$app" build/dmg/stage/
ln -s /Applications build/dmg/stage/Applications
rm -f "$dmg"
hdiutil create -volname "$product" -srcfolder build/dmg/stage -format UDZO "$dmg"
echo "== done: $dmg"
