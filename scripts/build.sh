#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

# build Immage from a clone: the darktable submodule (patched to build the
# engine), the engine, then the app for this platform. on macOS the result
# is build/dmg/<product>_<version>_<arch>.dmg (aarch64 on Apple silicon, x64
# on an Intel Mac); on Linux, an AppImage in
# app/src-tauri/target/release/bundle/appimage (after
# app/scripts/build_linux_deps.sh); on Windows, run this from MSYS2's UCRT64
# shell and build the app from PowerShell afterwards (app/WINDOWS.md)
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

echo "== darktable"
# a source archive (scripts/source_archive.sh) is no git checkout, and
# carries darktable and the submodules below already
if [ -e .git ]; then
  # take the patch off first: a checkout of a new pin refuses to overwrite
  # the patched file
  if [ -f darktable/.git ] || [ -d darktable/.git ]; then
    git -C darktable apply --reverse "$root/patches/darktable-engine.patch" 2>/dev/null || true
  fi
  git submodule update --init darktable
  # AI model downloads use darktable's release version. a shallow checkout
  # without its release tags reports only a hash and selects the wrong models
  if ! git -C darktable describe --tags --match 'release-*' >/dev/null 2>&1; then
    if [ "$(git -C darktable rev-parse --is-shallow-repository)" = true ]; then
      git -C darktable fetch --no-recurse-submodules --unshallow --tags origin
    else
      git -C darktable fetch --no-recurse-submodules --tags origin
    fi
    git -C darktable describe --tags --match 'release-*' >/dev/null
  fi
  # darktable's own submodules, without its integration tests and lua-scripts
  git -C darktable submodule update --init src/external/rawspeed src/external/OpenCL \
      src/external/libxcf src/external/whereami src/external/LibRaw
fi
sh scripts/patch_darktable.sh

# OpenCV for HDR Merge's alignment, built here rather than installed: the
# packaged ones bring dozens of libraries to bundle
sh app/scripts/build_opencv.sh

# the engine needs none of darktable's GUI-side features, and each one found
# installed would otherwise be built in and its libraries bundled. printing
# stays on: the Print panel uses darktable's printer profiles, PDF writer
# and CUPS (libcups on Linux, in macOS itself)
engine_flags="-DCMAKE_BUILD_TYPE=Release -DUSE_AI=ON -DUSE_LUA=OFF
  -DUSE_CAMERA_SUPPORT=OFF -DUSE_COLORD=OFF -DUSE_GMIC=OFF -DUSE_GRAPHICSMAGICK=OFF
  -DUSE_ICU=OFF -DUSE_IMAGEMAGICK=OFF -DUSE_KWALLET=OFF -DUSE_LIBSECRET=OFF
  -DUSE_MAC_INTEGRATION=OFF -DUSE_MAP=OFF -DUSE_OPENCV=ON -DOpenCV_ROOT=$root/build/opencv/install
  -DUSE_PORTMIDI=OFF -DUSE_SDL2=OFF -DUSE_WAYLAND=OFF -DBUILD_PRINT=ON"

case "$(uname -s)" in
  Darwin)
    python3 -I scripts/fetch_onnxruntime.py
    # Intel: generic x86-64, as on Linux. darktable's default is the build
    # machine's -march=native (cmake/march-mtune.cmake), and Intel Macs that
    # run macOS 15 span CPUs without the runner's extensions
    mac_flags=""
    [ "$(uname -m)" = x86_64 ] && mac_flags="-DBINARY_PACKAGE_BUILD=ON"
    if [ ! -f build/build.ninja ]; then
      # Xcode 26's libc++ hard-errors when <stddef.h> resolves outside its
      # own header directory: darktable's LibRaw-cmake adds
      # LIBXML2_INCLUDE_DIR, which resolves into the SDK and CMake emits as
      # -isystem <SDK>/usr/include, hoisting the C headers above libc++.
      # -I searches before -isystem, so hoist libc++'s own directory back
      # to the front (the same workaround the Mac build has always needed).
      cmake -S darktable -B build -G Ninja $engine_flags $mac_flags \
            -DCMAKE_CXX_FLAGS="-I$(xcrun --show-sdk-path)/usr/include/c++/v1" \
            -DCMAKE_OBJCXX_FLAGS="-I$(xcrun --show-sdk-path)/usr/include/c++/v1" \
            -DOpenMP_ROOT="$(brew --prefix libomp)" -DIMMAGE_ROOT="$root"
    fi
    sh app/scripts/build_dmg.sh
    ;;
  Linux)
    python3 -I scripts/fetch_onnxruntime.py
    # generic x86-64, not darktable's default -march=native: that is the
    # build machine's CPU, and the AppImage dies with an illegal instruction
    # on one without all its extensions (cmake/march-mtune.cmake)
    if [ ! -f build/build.ninja ]; then
      cmake -S darktable -B build -G Ninja $engine_flags -DBINARY_PACKAGE_BUILD=ON -DIMMAGE_ROOT="$root"
    fi
    # `build.sh configure` stops here: CodeQL builds only the engine target,
    # under its compiler tracing (.github/workflows/codeql.yml)
    [ "${1:-}" = configure ] && exit 0
    sh app/scripts/build_appimage.sh
    ;;
  MINGW*|MSYS*)
    sh app/scripts/build_engine_windows.sh
    ;;
  *)
    echo "no app build for $(uname -s) yet" >&2
    exit 1
    ;;
esac
