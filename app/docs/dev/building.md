# Building Immage

`scripts/build.sh` is the one entry point on every platform; what each
needs installed first is below (OpenCV is not among it: `build.sh` builds
the few parts of it darktable uses, into `build/opencv`), and the CI workflow
([build.yml](../../../.github/workflows/build.yml)) does the same steps on a clean
machine. A release's `immage-<version>-source.tar.gz` builds the same way
as a clone.

The importer revision is pinned in `app/immporter.rev`. Its bundled SQLite
comes through `rusqlite`; the current pin uses `rusqlite` 0.41.1 and
`libsqlite3-sys` 0.39.1 (SQLite 3.54.1), addressing RUSTSEC-2026-0459.
Keep the app lockfile consistent with the importer pin and run `cargo audit`
after dependency updates. These dependencies require Rust 1.89 or newer.

## macOS

You need darktable's build dependencies from Homebrew (the engine's are in
[.github/Brewfile](../../../.github/Brewfile): `brew bundle install --file
.github/Brewfile`), plus the Xcode command line tools, Rust and Node.js.
The same steps build on Apple silicon and on an Intel Mac, for the Mac they
run on: the disk image is `build/dmg/Immage_<version>_aarch64.dmg` or
`_x64.dmg`. On Intel, `scripts/build.sh` configures darktable with
`-DBINARY_PACKAGE_BUILD=ON`, so the engine is built for any x86-64 Mac rather
than the build machine's CPU.

Homebrew stopped publishing Intel packages in September 2026, so on an Intel
Mac `brew bundle install` compiles GTK, LLVM and the other dependencies from
source, which takes hours. CI avoids that by using Homebrew's recipes of
2026-08-30, the last with Intel packages (the pin step in
[build.yml](../../../.github/workflows/build.yml)). The libraries in the Intel
app stay at those versions until the pin is replaced.

```sh
git clone https://github.com/Rhettus/immage.git && cd immage

# everything: darktable (the submodule, patched to build the engine), the
# engine, the importer and a self-contained .dmg in build/dmg/
scripts/build.sh

# after that, the app in development
cd app && npm install && npm run tauri dev

# after a change to the engine or a darktable bump
cmake --build build

```

Cargo never removes earlier builds from `app/src-tauri/target`, which
grows by gigabytes a day. `npm run tauri ...` prunes it before and after
each build, keeping what the last two builds of each profile use
(`app/scripts/prune_target.mjs`; `-n` lists what would go).

## Windows

[app/WINDOWS.md](../../WINDOWS.md) walks through it: darktable's MSYS2
toolchain for the engine (`scripts/build.sh` in the MSYS2 UCRT64 shell),
then `npm run tauri build` in PowerShell with the MSVC Rust toolchain. It
makes the NSIS `.exe` installer in
`app/src-tauri/target/release/bundle/`. A Windows on ARM virtual machine
works, building under x64 emulation. A native ARM64 build is experimental; CI makes
one with every build, or alone when the `build` workflow runs with
`windows_arm64`.

## Linux

On Ubuntu 22.04, the system the release AppImages are built on:

```sh
sudo add-apt-repository ppa:savoury1/graphics
sudo add-apt-repository ppa:savoury1/ffmpeg4
sudo add-apt-repository ppa:savoury1/display
sudo sed -i 's/^# deb-src /deb-src /' /etc/apt/sources.list
sudo apt-get update
sudo apt-get install $(grep -v '^#' .github/ubuntu-packages.txt) \
  lld libgstreamer-plugins-bad1.0-dev flite1-dev
sudo apt-get build-dep -y webkit2gtk

# Image-format libraries first: ARM64 also needs their JPEG XL build for WebKit.
sh app/scripts/build_linux_deps.sh
# Pinned WebKitGTK / JavaScriptCore 2.54.2 and matching helpers.
# Building WebKit takes substantial time; CI caches its staged installation.
CC=gcc-12 CXX=g++-12 sh app/scripts/build_webkitgtk.sh

# With Rust and Node.js installed, build and verify the AppImage.
(cd app && npm ci)
CC=gcc-12 CXX=g++-12 scripts/build.sh
python3 -I app/scripts/check_webkit_bundle.py \
  app/src-tauri/target/release/bundle/appimage/Immage.AppDir 2.54.2 --max-glibc 2.35
python3 -I app/scripts/check_gstreamer_bundle.py \
  app/src-tauri/target/release/bundle/appimage/Immage.AppDir
```

### Native ARM64 builds

CI builds Linux natively on Ubuntu 22.04 for x86-64 and ARM64, including
WebKitGTK, JavaScriptCore and matching helper processes. ARM64 uses GCC 14
from `ppa:ubuntu-toolchain-r/test` (replace the GCC 12 packages and commands
above) and builds missing image libraries with `build_linux_deps.sh` instead
of installing `libjxl-dev`, `libsharpyuv-dev` and `libopenexr-dev`.
Packaging fails if the bundled WebKit libraries do not report 2.54.2,
helpers are missing, or any packaged ELF imports glibc newer than 2.35. The
AppImage includes private `libstdc++.so.6` and `libgcc_s.so.1` files for the
engine and bundled libraries; bundled WebKitGTK uses them through symlinks.
System WebKitGTK continues to use host libraries. The host still supplies
glibc, so this keeps the baseline compatible with Linux Mint 22.x without
requiring a recent host C++ runtime.

The Linux build scripts also build natively on an ARM64 host. The Rust app,
darktable engine, OpenCV and ONNX Runtime use the host architecture; the
AppImage is named `Immage_<version>_aarch64.AppImage`.

On Arch Linux, install the native equivalents of the dependencies above
instead of adding Ubuntu PPAs or running `build_linux_deps.sh`. The engine
bundler reads package versions and licenses from pacman. `po4a` also needs
`perl-pod-parser` to generate darktable's translated manual pages.

With the dependencies, Rust and Node.js installed:

```sh
(cd app && npm ci)
CMAKE_BUILD_PARALLEL_LEVEL=2 CARGO_BUILD_JOBS=2 APPIMAGE_EXTRACT_AND_RUN=1 scripts/build.sh
```

The two-job limit is useful on machines with 8 GB of RAM. An AppImage built
on Arch requires a sufficiently recent host glibc; it does not establish
the Ubuntu 22.04 compatibility baseline of the release builds.

## Engine changes and release builds

A development build (`npm run tauri dev`) runs the engine in
`build/bin/darktable-engine`, so `cmake --build build` is enough to try an
engine change there. A release build (`npx tauri build --no-bundle` in `app/`,
or a bundle) runs the copy in `app/src-tauri/resources/darktable/` instead,
and keeps running the old engine until that copy is refreshed. After an engine
change, before trying or handing over a release build:

1. Copy the new `build/bin/darktable-engine` over
   `app/src-tauri/resources/darktable/bin/darktable-engine` and `strip` it.
2. Quit any running Immage: the build cannot replace a binary in use.
3. Rebuild: `cd app && npx tauri build --no-bundle`.
4. Check that the result has the change, for example with
   `strings app/src-tauri/target/release/darktable/bin/darktable-engine | grep -c <a new command name>`.

A fresh checkout or worktree may have only `bin/` under
`resources/darktable/`; the app then shows "could not load pixels" because
rawspeed's camera list and darktable's `lib/` and `share/` are missing. Install
the engine with `cmake --install build --prefix build/install`, then run
`python3 -I app/scripts/bundle_engine.py`, which copies it into the resources
and makes it self-contained.

On Linux, do not open Web Inspector in the development app: WebKitGTK's web
process aborts.

## Printing

The Print panel needs darktable's print support, which `scripts/build.sh`
turns on (`-DBUILD_PRINT=ON`). On Linux it needs CUPS's development files:
`libcups2-dev` on Ubuntu (in `.github/ubuntu-packages.txt`), `libcups` on
Arch. macOS has CUPS in its SDK, and Windows prints through its own APIs.
cmake reports `Print mode: enabled`. A `build/` configured before printing
was on keeps `BUILD_PRINT=OFF` in its cache: configure it again with
`cmake -S darktable -B build -DBUILD_PRINT=ON`. Without print support the
engine still soft proofs, and the panel says it can't print.

## ONNX Runtime

darktable's build downloads ONNX Runtime for Linux and macOS from
`github.com/microsoft/onnxruntime`, which currently answers 404. Until darktable
settles on another source, `scripts/build.sh` runs
`scripts/fetch_onnxruntime.py` first. It takes Microsoft's NuGet package of the
same version, checks it against a pinned SHA-512, and unpacks it into
`build/_deps/onnxruntime`, where darktable finds it and downloads nothing. If you
configure with `cmake` directly on a clean `build/`, run that script first.

NuGet's package has no Intel macOS library. On an Intel Mac the script takes
Microsoft's last build for it instead, the 1.23.2 release archive (pinned by
SHA-256 as `INTEL_VERSION` and `INTEL_SHA256`), with that archive's own headers:
darktable links ONNX Runtime on macOS and asks for the API version it was
compiled against, which a 1.23 library would refuse for 1.24's.

The build stops if a darktable update asks for another ONNX Runtime version:
update `VERSION` and `NUPKG_SHA512` in the script. Once darktable's module stops
downloading from that repository the script does nothing and can be removed.

## AI models

AI masks need their ONNX models in `build/ai-models/` (for development)
or the app's data folder, and the engine started with `--models <dir>`.
Except for LaMa, the app downloads each model on first use. Select Object
uses darktable's own model from [darktable-ai](https://github.com/darktable-org/darktable-ai);
Select Subject and Background use BiRefNet, Select Sky, People and Landscape
use SegFormer, Depth Range uses Depth Anything V2, and AI Denoise uses
darktable's RawNIND model plus RawForge's for X-Trans raws, and darktable's
`denoise-nind` for JPEGs and other non-raw photos. The modules of AI Denoise
and of generative removal in place are Immage's own darktable plugins, built
from `engine/aidenoise/` and `engine/airemove/` into
`lib/darktable/plugins/immage/` and installed and bundled with darktable's
modules; the bundle scripts fail without them. Generative removal
uses the pinned `lama` package (`lama/config.json` and `lama/model.onnx`),
which is downloaded only after explicit license confirmation in Preferences;
Heal never downloads it automatically.

## CI and packaging

macOS is where Immage is developed.
All three platforms are built by GitHub Actions
([.github/workflows/build.yml](../../../.github/workflows/build.yml)), and a `v*`
tag makes a draft release ([release.yml](../../../.github/workflows/release.yml)).
Release builds can also run manually on the release branch to reuse its
dependency caches, with the tag required to match that exact commit; see
[Releasing](releasing.md).

### Workflow structure and caching

- **Parallel validation (`checks`)**: validation runs across three parallel
  jobs — `checks-meta` (AppStream metadata, Python script tests, `gitleaks`,
  `zizmor`), `checks-frontend` (`tsc`, sink checks, Chrome slider rendering,
  engine-free `node --test` suites, `npm audit`), and `checks-rust` (`cargo
  clippy`, `cargo test`, `cargo audit`) — aggregated under the `checks` job
  for branch protection.
- **Docs-only skip (`changes`)**: on pushes and pull requests that touch only
  `app/docs/`, `design-system/`, `notes/`, or top-level `*.md` / `LICENSE*`
  files, `changes` outputs `code=false` so the six native platform builds
  (`macos`, `windows`, `linux`) are skipped while `checks` still runs.
  Dispatched and release builds always run all selected platforms.
- **Prebuilt dependency caches**: macOS caches `build/opencv/install`,
  `build/libgphoto2`, and `build/_deps` (ONNX Runtime) by script hash; Windows
  caches `build/opencv/install` and caps `.ccache` at 1 GB. Caches are saved
  only on non-PR, non-release runs to stay within GitHub Actions' 10 GB
  per-repository cache limit.

### Linux CI container image (GHCR)

To avoid Launchpad PPA 503 outages, SourceForge downloads, and Actions cache
evictions of WebKitGTK 2.54.2, [docker/linux-ci.Dockerfile](../../../docker/linux-ci.Dockerfile)
and [.github/workflows/ci-image.yml](../../../.github/workflows/ci-image.yml)
build and publish a multi-arch (`linux/amd64` + `linux/arm64`) Ubuntu 22.04
image to `ghcr.io/<repo>/linux-ci`.

- **Layers**: (1) Ubuntu 22.04 base, Launchpad PPAs, `.github/ubuntu-packages.txt`,
  `appstream`, pre-extracted `gst-plugins-bad` files, Node 22 LTS, and Rust
  stable; (2) `app/scripts/build_linux_deps.sh` in `/usr/local`; (3) WebKitGTK
  2.54.2 in `/usr` (with `/usr/share/doc/immage-webkitgtk/NOTICE`); (4) prebuilt
  OpenCV, `gst-libav` (FFmpeg), and `libgphoto2` in `/opt/immage-deps/`.
- **Registry build cache**: `ci-image.yml` stores BuildKit's layer cache in
  GHCR (`:buildcache-amd64` and `:buildcache-arm64`), keeping it out of the
  10 GB Actions cache quota. Updating Layer 4 scripts reuses the cached
  WebKitGTK layer.
- **Updating the image**: pushes to `main` touching the Dockerfile or watched
  Linux dependency scripts (or a manual `workflow_dispatch`, optionally with
  `no_cache: true`) publish a new multi-arch tag `ubuntu22-<hash>` plus
  `:latest`, and print the pinned `@sha256:...` digest in the `manifest` job
  summary. Update the pinned `container.image` digest in
  `.github/workflows/build.yml` (`linux`) and `.github/workflows/codeql.yml`
  (`engine`) to adopt the new image.
- **Prebuilt script hooks**: `build_opencv.sh`, `build_gst_libav.sh`,
  `build_libgphoto2.sh`, `bundle_gstreamer.py`, and `notices.mjs` automatically
  reuse the pre-staged files under `/opt/immage-deps/` and
  `/usr/share/doc/immage-webkitgtk/NOTICE` when their version/hash stamps match,
  and fall back to building or downloading on local machines or non-container
  runners.

Each build bundles the
engine with the libraries it links: from Homebrew on macOS, MSYS2 on
Windows and Ubuntu on Linux (`app/scripts/bundle_engine.py`,
`app/scripts/bundle_engine_windows.sh`).
The lens database is the exception: both scripts download the current lensfun
snapshot (`app/scripts/fetch_lensfun_db.py`, needs network access) rather than
take the package's, which is from 2023. The engine uses the bundled copy only when no system
database loads (`lens.cc`, the same as darktable), so
on Linux a system lensfun package takes precedence.
