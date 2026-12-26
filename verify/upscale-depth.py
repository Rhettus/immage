#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""An AI upscaled export holds the same picture at every format and bit depth.

Headless, on build/bin/darktable-engine, with ImageMagick to read the files.
The model is a stand-in written here that repeats each pixel, so no download is
needed: what is checked is how the engine hands the enlarged picture to the
format, not the real model's picture.

    python3 verify/upscale-depth.py [--engine PATH]
"""
import argparse, json, os, struct, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'verify'))
base = __import__('background-priority')
TILE = 256
W, H = 300, 200


def varint(n):
    out = b''
    while True:
        out += bytes([n & 127 | (128 if n > 127 else 0)]); n >>= 7
        if not n: return out


def field(number, value):
    """One protobuf field: a number, or bytes and text."""
    if isinstance(value, int): return varint(number << 3) + varint(value)
    data = value.encode() if isinstance(value, str) else value
    return varint(number << 3 | 2) + varint(len(data)) + data


def model(scale):
    """ONNX: one Resize (nearest) from 1x3xTILExTILE to `scale` times that."""
    def tensor(name, values):
        return field(5, field(1, len(values)) + field(2, 1) + field(8, name) + field(9, struct.pack(f'<{len(values)}f', *values)))
    def shape(name, side):
        dims = b''.join(field(1, field(1, d)) for d in (1, 3, side, side))
        return field(1, name) + field(2, field(1, field(1, 1) + field(2, dims)))
    node = b''.join(field(1, i) for i in ('in', 'roi', 'scales')) + field(2, 'out') + field(4, 'Resize')
    graph = (field(1, node) + field(2, 'repeat') + tensor('roi', []) + tensor('scales', [1, 1, scale, scale])
             + field(11, shape('in', TILE)) + field(12, shape('out', TILE * scale)))
    return field(1, 7) + field(7, graph) + field(8, field(2, 11))


def magick(*args):
    return subprocess.run(['magick', *map(str, args)], capture_output=True, text=True, check=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    binary = parser.parse_args().engine
    failed = 0
    with tempfile.TemporaryDirectory(prefix='upscale-depth-') as folder:
        work = Path(folder)
        package = work / 'models/upscale-realplksr'; package.mkdir(parents=True)
        (package / 'config.json').write_text(json.dumps({
            'id': 'upscale-realplksr', 'name': 'repeats each pixel', 'task': 'upscale', 'backend': 'onnx',
            'version': '1.0', 'attributes': {'input_sizes': [TILE]}}))
        for scale in (2, 4): (package / f'model_x{scale}.onnx').write_bytes(model(scale))
        photo = work / 'a.tif'; photo.write_bytes(base.tiff(W, H))
        os.environ['IMMAGE_TEST_UPSCALE_CPU'] = '1'  # else it needs a GPU
        engine = base.Engine(binary, work, models=work / 'models')
        try:
            imgid = engine.call({'cmd': 'import', 'files': [str(photo)]})['images'][0]['imgid']
            def export(kind, scale, **more):
                out = work / f"{kind}-{scale}-{more.get('bpp', '')}.{kind}"
                engine.call({'cmd': 'export', 'imgid': imgid, 'out': str(out), 'format': kind,
                             'color_space': 'srgb', 'upscale': scale, 'provider': 'CPU', **more})
                return out
            for scale in (2, 4):
                want = export('png', scale, bpp=8)
                spread = float(magick(want, '-format', '%[fx:standard_deviation]', 'info:').stdout)
                assert spread > 0.05, f'the 8-bit file shows no picture (spread {spread})'
                for kind, bpp in (('png', 16), ('tiff', 8), ('tiff', 16), ('jxl', 16)):
                    got = export(kind, scale, bpp=bpp, quality=100)
                    size = magick(got, '-format', '%w %h %z', 'info:').stdout.split()
                    # the largest difference of any channel, of 1
                    off = float(magick(got, want, '-compose', 'difference', '-composite', '-format', '%[fx:maxima]', 'info:').stdout)
                    ok = size[:2] == [str(W * scale), str(H * scale)] and int(size[2]) == bpp and off < 1.5 / 255
                    failed += not ok
                    print(f"{'ok  ' if ok else 'FAIL'} {scale}x {kind} {bpp}-bit: {' '.join(size)}, differs by {off * 255:.2f} of 255")
        finally:
            engine.child.kill(); engine.child.wait()
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
