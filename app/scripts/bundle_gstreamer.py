#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Bundle GStreamer's plugins into the AppDir, for the bundled WebKit.

The bundled WebKit links the GStreamer and GLib of the build system (Ubuntu
22.04, with GStreamer 1.24 from the savoury PPA on x86-64). Plugins built for a newer GStreamer or GLib, as on the hosts the
AppImage runs on, need functions those libraries lack: they fail to load,
videos show no frame and the player stalls. The launcher points the bundled
runtime at these plugins only (appimage-launcher.sh), so they come from the
same build as the libraries they load into.

Run on the build system after Tauri has made the AppDir and before it is
repacked. linuxdeploy deploys the plugins' own libraries.
"""
from pathlib import Path
import argparse
import os
import platform
import shutil
import subprocess
import sys
import tempfile

# What WebKit's player creates (GStreamerCommon.cpp, MediaPlayerPrivateGStreamer.cpp,
# GLVideoSinkGStreamer.cpp) and what reads the videos cameras and phones make.
PLUGINS = [
    # gstreamer1.0: queue, identity, fakesink, filesrc, typefind
    'coreelements',
    # plugins-base: playbin, decodebin, parsebin, appsink, the converters, GL
    # (videoconvert and videoscale are one videoconvertscale plugin from 1.22)
    'playback', 'typefindfunctions', 'app', ('videoconvertscale', 'videoconvert videoscale'),
    'audioconvert', 'audioresample', 'volume', 'opengl', 'rawparse', 'pbtypes',
    'videorate', 'audiorate', 'ogg', 'vorbis', 'opus', 'theora', 'alsa',
    # plugins-good: autoaudiosink, scaletempo, the camera containers, sound
    'autodetect', 'audiofx', 'isomp4', 'avi', 'matroska', 'wavparse',
    'audioparsers', 'id3demux', 'flv', 'jpeg', 'vpx', 'flac', 'mpg123',
    'pulseaudio', 'videofilter', 'auparse', 'alaw', 'mulaw',
]
# gst-libav and FFmpeg's decoders (H.264, HEVC, ProRes, DV, MPEG-4, AAC, ...),
# built by build_gst_libav.sh
LIBAV_LIBRARIES = ['libavcodec.so.58', 'libavformat.so.58', 'libavfilter.so.7',
                   'libavutil.so.56']
# From plugins-bad, taken from its package without installing it: its
# dependencies conflict with the build's image libraries. AVCHD (.mts, .m2ts)
# needs the MPEG-TS demuxer; the parsers help decodebin with raw streams.
BAD_PLUGINS = ['mpegtsdemux', 'mpegpsdemux', 'videoparsersbad']
BAD_LIBRARIES = ['libgstmpegts-1.0.so.0', 'libgstcodecparsers-1.0.so.0']
BAD_PACKAGES = ['gstreamer1.0-plugins-bad', 'libgstreamer-plugins-bad1.0-0']


def triplet():
    machine = platform.machine()
    return f'{machine}-linux-gnu'


def linuxdeploy(appdir):
    """The linuxdeploy Tauri bundled the AppDir with.

    Tauri 2.13 copies it into the bundle's tools folder, beside the AppDir;
    older releases kept it directly in the tauri cache folder.
    """
    if os.environ.get('LINUXDEPLOY'):
        return os.environ['LINUXDEPLOY']
    cache = Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache') / 'tauri'
    for folder in (appdir.parent / 'tools', cache):
        found = sorted(p for p in folder.glob('linuxdeploy-*.AppImage') if 'plugin' not in p.name)
        if found:
            return str(found[-1])
    raise SystemExit(f'no linuxdeploy in {appdir.parent / "tools"} or {cache}: '
                     'run the Tauri AppImage build first')


def bad_files(work):
    """Extract plugins-bad's few files from its packages, or reuse a pre-staged copy."""
    prebuilt = os.environ.get('IMMAGE_GST_BAD_DIR') or '/opt/immage-deps/gst-bad'
    prebuilt_lib = Path(prebuilt) / 'usr/lib' / triplet()
    if all((prebuilt_lib / 'gstreamer-1.0' / f'libgst{n}.so').is_file() for n in BAD_PLUGINS) \
            and all((prebuilt_lib / n).is_file() for n in BAD_LIBRARIES):
        return prebuilt_lib
    subprocess.run(['apt-get', 'download', *BAD_PACKAGES], cwd=work, check=True)
    root = work / 'root'
    for deb in work.glob('*.deb'):
        subprocess.run(['dpkg-deb', '-x', str(deb), str(root)], check=True)
    return root / 'usr/lib' / triplet()


def copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source.resolve(), target)
    target.chmod(0o755)


def bundle(appdir, libav):
    appdir = Path(appdir).resolve()
    libav = Path(libav).resolve() / 'lib'
    libdir = Path('/usr/lib') / triplet()
    sources = libdir / 'gstreamer-1.0'
    scanner = libdir / 'gstreamer1.0/gstreamer-1.0/gst-plugin-scanner'
    plugins = appdir / 'usr/lib/gstreamer-1.0'
    helpers = appdir / 'usr/libexec/gstreamer-1.0'
    shutil.rmtree(plugins, ignore_errors=True)
    shutil.rmtree(helpers, ignore_errors=True)
    names, missing = [], []
    for entry in PLUGINS:
        # an entry is a plugin, or alternative sets of plugins across versions
        choices = [c.split() for c in entry] if isinstance(entry, tuple) else [[entry]]
        found = next((c for c in choices
                      if all((sources / f'libgst{n}.so').is_file() for n in c)), None)
        if found:
            names += found
        else:
            missing.append(' or '.join(' '.join(c) for c in choices))
    if missing or not scanner.is_file():
        raise SystemExit(f'GStreamer runtime packages missing on the build system: '
                         f'{", ".join(missing) or scanner}')
    for name in names:
        copy(sources / f'libgst{name}.so', plugins / f'libgst{name}.so')
    copy(scanner, helpers / 'gst-plugin-scanner')
    copy(libav / 'gstreamer-1.0/libgstlibav.so', plugins / 'libgstlibav.so')
    for name in LIBAV_LIBRARIES:
        copy(libav / name, appdir / 'usr/lib' / name)
    with tempfile.TemporaryDirectory(prefix='immage-gst-bad-') as tmp:
        bad = bad_files(Path(tmp))
        for name in BAD_PLUGINS:
            copy(bad / 'gstreamer-1.0' / f'libgst{name}.so', plugins / f'libgst{name}.so')
        for name in BAD_LIBRARIES:
            copy(bad / name, appdir / 'usr/lib' / name)
    own = BAD_LIBRARIES + LIBAV_LIBRARIES
    deps = [str(plugins), str(helpers)] + [str(appdir / 'usr/lib' / n) for n in own]
    # plugins-bad's and FFmpeg's libraries are only in the AppDir
    env = os.environ | {'LD_LIBRARY_PATH': str(appdir / 'usr/lib')}
    subprocess.run([linuxdeploy(appdir), '--appdir', str(appdir),
                    *(f'--deploy-deps-only={d}' for d in deps)], check=True, env=env)
    # Resolve from the AppDir's library folder, as linuxdeploy's own plugin does.
    for plugin in plugins.glob('*.so'):
        subprocess.run(['patchelf', '--set-rpath', '$ORIGIN/..', str(plugin)], check=True)
    for name in own:
        subprocess.run(['patchelf', '--set-rpath', '$ORIGIN', str(appdir / 'usr/lib' / name)],
                       check=True)
    subprocess.run(['patchelf', '--set-rpath', '$ORIGIN/../../lib',
                    str(helpers / 'gst-plugin-scanner')], check=True)
    print(f'bundled {len(names) + len(BAD_PLUGINS) + 1} GStreamer plugins', file=sys.stderr)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('appdir', type=Path)
    parser.add_argument('libav', type=Path, help="build_gst_libav.sh's install folder")
    args = parser.parse_args()
    bundle(args.appdir, args.libav)
