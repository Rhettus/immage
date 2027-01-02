# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
#
# Multi-arch (linux/amd64, linux/arm64) Ubuntu 22.04 build image for Immage's
# Linux AppImage and CodeQL engine jobs. Bakes in the Launchpad PPA packages,
# source-built image libraries, WebKitGTK 2.54.2, and prebuilt third-party
# C/C++ runtimes so normal CI runs do not depend on Launchpad, SourceForge, or
# GitHub Actions' 10 GB cache quota for WebKitGTK.

FROM ubuntu:22.04

ARG DEBIAN_FRONTEND=noninteractive
ARG TZ=UTC

ENV CC=gcc-14 \
    CXX=g++-14 \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    IMMAGE_GST_BAD_DIR=/opt/immage-deps/gst-bad \
    IMMAGE_OPENCV_PREBUILT=/opt/immage-deps/opencv \
    IMMAGE_GST_LIBAV_PREBUILT=/opt/immage-deps/gst-libav \
    IMMAGE_LIBGPHOTO2_PREBUILT=/opt/immage-deps/libgphoto2

# Layer 1: Ubuntu 22.04 base + Launchpad PPAs + system packages + pre-extracted
# gst-plugins-bad + Rust toolchain + Node.js LTS.
COPY .github/ubuntu-packages.txt /tmp/immage-src/.github/ubuntu-packages.txt
RUN set -eu; \
    retry() { \
      attempt=1; \
      until "$@"; do \
        [ "$attempt" -lt 20 ] || return 1; \
        echo "attempt $attempt failed, trying again in 60 seconds: $*"; \
        attempt=$((attempt + 1)); \
        sleep 60; \
      done; \
    }; \
    retry apt-get update --error-on=any; \
    retry apt-get install -y --no-install-recommends -o Acquire::Retries=0 \
      ca-certificates curl gnupg software-properties-common sudo appstream tzdata \
      make patch xz-utils bzip2 zstd jq binutils dpkg-dev python3; \
    retry add-apt-repository -y -n ppa:savoury1/graphics; \
    retry add-apt-repository -y -n ppa:savoury1/ffmpeg4; \
    retry add-apt-repository -y -n ppa:savoury1/display; \
    retry add-apt-repository -y -n ppa:ubuntu-toolchain-r/test; \
    retry apt-get update --error-on=any; \
    packages=$(grep -v '^#' /tmp/immage-src/.github/ubuntu-packages.txt); \
    if [ "$(uname -m)" = aarch64 ]; then \
      packages=$(printf '%s\n' "$packages" | grep -Ev '^(libjxl-dev|libsharpyuv-dev|libopenexr-dev)$'); \
    fi; \
    printf '%s\n' 'Package: libunwind8 libunwind-dev' 'Pin: release o=Ubuntu' 'Pin-Priority: 1001' \
      > /etc/apt/preferences.d/immage-libunwind; \
    retry apt-get install -y --allow-downgrades -o Acquire::Retries=0 \
      $packages libunwind-dev libunwind-14-dev-; \
    mkdir -p /opt/immage-deps/gst-bad /tmp/gst-bad-debs; \
    (cd /tmp/gst-bad-debs && \
      retry apt-get download -o Acquire::Retries=0 gstreamer1.0-plugins-bad libgstreamer-plugins-bad1.0-0 && \
      for deb in ./*.deb; do dpkg-deb -x "$deb" /opt/immage-deps/gst-bad; done); \
    rm -rf /tmp/gst-bad-debs; \
    # Node.js 22 LTS (NodeSource)
    retry sh -c 'curl -fsSL https://deb.nodesource.com/setup_22.x | bash -'; \
    retry apt-get install -y --no-install-recommends -o Acquire::Retries=0 nodejs; \
    # Rust stable toolchain
    retry sh -c 'curl --proto "=https" --tlsv1.2 -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable'; \
    rustup component add clippy rustfmt; \
    chmod -R a+rX /usr/local/rustup /usr/local/cargo; \
    rm -rf /var/lib/apt/lists/* /tmp/immage-src

# Layer 2: Source-built image libraries (libjpeg-turbo 3, libheif, exiv2, plus
# ARM64 OpenEXR/WebP/Highway/libjxl) installed into /usr/local.
COPY app/scripts/build_linux_deps.sh /tmp/immage-src/app/scripts/build_linux_deps.sh
RUN set -eu; \
    sh /tmp/immage-src/app/scripts/build_linux_deps.sh; \
    rm -rf /tmp/immage-src

# Layer 3: WebKitGTK 2.54.2 installed into /usr (with /usr/share/doc/immage-webkitgtk/NOTICE).
# Kept in its own layer above the smaller C/C++ deps so updating OpenCV, FFmpeg,
# or libgphoto2 does not trigger a WebKitGTK rebuild.
COPY app/scripts/build_webkitgtk.sh /tmp/immage-src/app/scripts/build_webkitgtk.sh
COPY patches/webkitgtk-*.patch /tmp/immage-src/patches/
RUN set -eu; \
    CMAKE_BUILD_PARALLEL_LEVEL=2 sh /tmp/immage-src/app/scripts/build_webkitgtk.sh; \
    rm -rf /tmp/immage-src

# Layer 4: Prebuilt static/runtime dependencies (OpenCV, FFmpeg+gst-libav, libgphoto2).
COPY app/scripts/build_opencv.sh /tmp/immage-src/app/scripts/build_opencv.sh
RUN set -eu; \
    sh /tmp/immage-src/app/scripts/build_opencv.sh; \
    mkdir -p /opt/immage-deps; \
    mv /tmp/immage-src/build/opencv/install /opt/immage-deps/opencv; \
    rm -rf /tmp/immage-src

COPY app/scripts/build_gst_libav.sh /tmp/immage-src/app/scripts/build_gst_libav.sh
RUN set -eu; \
    sh /tmp/immage-src/app/scripts/build_gst_libav.sh /opt/immage-deps/gst-libav; \
    rm -rf /tmp/immage-src

COPY app/scripts/build_libgphoto2.sh app/scripts/check_libgphoto2.py /tmp/immage-src/app/scripts/
RUN set -eu; \
    sh /tmp/immage-src/app/scripts/build_libgphoto2.sh /opt/immage-deps/libgphoto2; \
    rm -rf /tmp/immage-src
