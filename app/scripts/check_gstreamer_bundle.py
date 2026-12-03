#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Check that the AppDir's GStreamer makes every element video needs.

Loads the bundled libgstreamer with the plugin settings the launcher gives
the bundled runtime (appimage-launcher.sh) and creates each element, so a
plugin that is missing, fails to load or comes from the host fails the
build. Runs on any Linux of the AppImage's architecture.
"""
import argparse
import ctypes
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ELEMENTS = [
    # WebKit's player
    'playbin', 'playbin3', 'uridecodebin', 'decodebin', 'parsebin', 'typefind',
    'filesrc', 'queue', 'identity', 'fakesink', 'appsink', 'videoconvert',
    'videoscale', 'audioconvert', 'audioresample', 'volume', 'scaletempo',
    'autoaudiosink', 'glupload', 'glcolorconvert', 'videoflip',
    # containers
    'qtdemux', 'avidemux', 'matroskademux', 'tsdemux', 'mpegpsdemux',
    'wavparse', 'flvdemux', 'oggdemux',
    # decoders and parsers
    'avdec_h264', 'avdec_h265', 'avdec_prores', 'avdec_mpeg4', 'avdec_mpeg2video',
    'avdec_dvvideo', 'avdec_aac', 'avdec_ac3', 'jpegdec', 'vp8dec', 'vp9dec',
    'h264parse', 'h265parse', 'mpg123audiodec', 'opusdec', 'vorbisdec', 'flacdec',
    'pulsesink',
]


def probe(root):
    libs = root / 'usr/lib'
    gst = ctypes.CDLL(str(libs / 'libgstreamer-1.0.so.0'))
    gst.gst_init(None, None)
    gst.gst_element_factory_make.restype = ctypes.c_void_p
    gst.gst_element_factory_make.argtypes = [ctypes.c_char_p, ctypes.c_char_p]
    gst.gst_element_factory_find.restype = ctypes.c_void_p
    gst.gst_element_factory_find.argtypes = [ctypes.c_char_p]
    gst.gst_plugin_feature_get_plugin.restype = ctypes.c_void_p
    gst.gst_plugin_feature_get_plugin.argtypes = [ctypes.c_void_p]
    gst.gst_plugin_get_filename.restype = ctypes.c_char_p
    gst.gst_plugin_get_filename.argtypes = [ctypes.c_void_p]
    gst.gst_object_unref.argtypes = [ctypes.c_void_p]
    gst.gst_version_string.restype = ctypes.c_char_p
    plugins = (libs / 'gstreamer-1.0').resolve()
    failures = []
    for name in ELEMENTS:
        element = gst.gst_element_factory_make(name.encode(), None)
        if not element:
            failures.append(f'{name}: cannot be made')
            continue
        gst.gst_object_unref(element)
        factory = gst.gst_element_factory_find(name.encode())
        plugin = gst.gst_plugin_feature_get_plugin(factory)
        filename = gst.gst_plugin_get_filename(plugin) if plugin else None
        if filename and Path(filename.decode()).resolve().parent != plugins:
            failures.append(f'{name}: from {filename.decode()}, outside the AppDir')
    version = gst.gst_version_string().decode()
    if failures:
        raise SystemExit(f'{version}:\n' + '\n'.join(failures))
    print(f'{version}: {len(ELEMENTS)} video elements made from the bundled plugins')


def main():
    if len(sys.argv) > 2 and sys.argv[1] == '--probe':
        probe(Path(sys.argv[2]))
        return
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('appdir', type=Path)
    root = parser.parse_args().appdir.resolve()
    env = {k: v for k, v in os.environ.items() if not k.startswith(('GST_', 'LD_'))}
    with tempfile.TemporaryDirectory(prefix='immage-gst-check-') as tmp:
        # as appimage-launcher.sh sets them for the bundled runtime
        env.update(GST_PLUGIN_SYSTEM_PATH_1_0=str(root / 'usr/lib/gstreamer-1.0'),
                   GST_PLUGIN_SCANNER_1_0=str(root / 'usr/libexec/gstreamer-1.0/gst-plugin-scanner'),
                   GST_REGISTRY_1_0=str(Path(tmp) / 'registry.bin'))
        result = subprocess.run([sys.executable, '-I', __file__, '--probe', str(root)],
                                env=env, text=True, capture_output=True)
    if result.returncode:
        raise SystemExit(result.stderr.strip() or 'GStreamer probe failed')
    print(result.stdout.strip())


if __name__ == '__main__':
    main()
