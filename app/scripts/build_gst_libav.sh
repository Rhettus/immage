#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors

# The AppImage's FFmpeg decoders for GStreamer (bundle_gstreamer.py): FFmpeg
# with only the decoders camera and phone videos use, and no external
# libraries, then gst-libav against the build system's GStreamer. Ubuntu's own
# FFmpeg packages pull in a dependency tree that conflicts with the image
# libraries the build uses. Installs into build/gst-libav (or $1).
set -eu

root=$(cd "$(dirname "$0")/../.." && pwd)
prefix=$(realpath -m "${1:-$root/build/gst-libav}")
ffmpeg=4.4.5
ffmpeg_sha=f9514e0d3515aee5a271283df71636e1d1ff7274b15853bcd84e144be416ab07
gstlibav=1.20.3
gstlibav_sha=3fedd10560fcdfaa1b6462cbf79a38c4e7b57d7f390359393fc0cef6dbf27dfe
stamp_name=".built-$ffmpeg-$gstlibav-$(sha256sum "$0" | cut -c1-12)"
stamp="$prefix/$stamp_name"
if [ -f "$stamp" ]; then echo "gst-libav already built in $prefix"; exit 0; fi
prebuilt=${IMMAGE_GST_LIBAV_PREBUILT:-/opt/immage-deps/gst-libav}
if [ "$prefix" != "$prebuilt" ] && [ -f "$prebuilt/$stamp_name" ]; then
    echo "gst-libav: using prebuilt copy from $prebuilt"
    rm -rf "$prefix"
    mkdir -p "$(dirname "$prefix")"
    cp -a "$prebuilt" "$prefix"
    exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fetch() {
    curl -fsSL --retry 3 -o "$work/$2" "$1"
    echo "$3  $work/$2" | sha256sum -c - >/dev/null
    tar -xf "$work/$2" -C "$work"
}
fetch "https://ffmpeg.org/releases/ffmpeg-$ffmpeg.tar.xz" ffmpeg.tar.xz "$ffmpeg_sha"
fetch "https://gstreamer.freedesktop.org/src/gst-libav/gst-libav-$gstlibav.tar.xz" \
    gst-libav.tar.xz "$gstlibav_sha"

decoders=h264,hevc,prores,mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,h263,mpeg1video
decoders=$decoders,mpeg2video,mjpeg,dvvideo,vp8,vp9,wmv1,wmv2,wmv3,vc1,cinepak
decoders=$decoders,aac,aac_latm,ac3,eac3,mp1,mp2,mp3,alac,wmav1,wmav2,amrnb,amrwb
decoders=$decoders,adpcm_ima_wav,adpcm_ms,adpcm_ima_qt,pcm_s16le,pcm_s16be,pcm_s24le
decoders=$decoders,pcm_s24be,pcm_u8,pcm_f32le,pcm_alaw,pcm_mulaw
parsers=h264,hevc,mpeg4video,mpegvideo,mjpeg,vp8,vp9,vc1,aac,aac_latm,ac3,mpegaudio
(
    cd "$work/ffmpeg-$ffmpeg"
    # --disable-autodetect: no hardware or system libraries, so the AppImage
    # carries no more than these libraries
    ./configure --prefix="$prefix" --enable-shared --disable-static --enable-pic \
        --disable-programs --disable-doc --disable-autodetect --disable-network \
        --disable-everything --disable-avdevice --disable-swscale --disable-swresample \
        --disable-postproc --enable-decoder="$decoders" --enable-parser="$parsers"
    make -j"$(nproc)"
    make install
)
PKG_CONFIG_PATH="$prefix/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}" \
    meson setup "$work/build" "$work/gst-libav-$gstlibav" --prefix="$prefix" \
    --libdir=lib --buildtype=release -Dtests=disabled -Ddoc=disabled \
    -Dpackage-name='Immage AppImage' -Dpackage-origin='https://github.com/Rhettus/immage'
meson install -C "$work/build"
touch "$stamp"
ls -l "$prefix/lib/gstreamer-1.0/libgstlibav.so" "$prefix"/lib/libav*.so.*
