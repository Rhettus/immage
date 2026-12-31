#!/usr/bin/env python3
"""Decoded photos leave the engine's memory once nobody needs them.

    python3 -I verify/decoded-pixels-release.py [group ...]

  export   exports of one photo do not add up: each one's snapshot takes its
           decoded pixels with it (needs ImageMagick)
"""
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'verify'))
es = __import__('engine_session')
failed = []


def check(ok, what):
    print('PASS' if ok else 'FAIL', what, flush=True)
    if not ok:
        failed.append(what)


def rss(eng):
    return es.rss_kib(eng.child.pid) >> 10


def export(eng, work):
    photo = work / 'a.tif'
    photo.write_bytes(es.tiff(3600, 2400))       # 132 MB decoded
    imgid = eng.ok({'cmd': 'import', 'files': [str(photo)]})['images'][0]['imgid']
    held, files = [], []
    for n in range(1, 7):
        out = work / f'{n}.jpg'
        eng.ok({'cmd': 'export_hold', 'job': n, 'imgids': [imgid]})
        tag = eng.tagged_send({'cmd': 'export', 'job': n, 'imgid': imgid, 'out': str(out), 'format': 'jpeg',
                               'color_space': 'srgb', 'quality': 80, 'long_edge': 800})
        end = time.monotonic() + 60
        while not (got := eng.tagged.get(tag)) or got[1].get('progress'):
            assert time.monotonic() < end and eng.alive(), 'no reply'
            eng.pump(0.05)
        assert eng.tagged.pop(tag)[1].get('ok'), got
        held.append(rss(eng))
        # the pixels alone: a file holds the time it was written
        files.append(subprocess.run(['magick', str(out), '-format', '%#', 'info:'], check=True,
                                    capture_output=True, text=True).stdout)
    check(held[-1] - held[0] < 100, f'six exports hold no more than one: {held} MB')
    check(len(set(files)) == 1, 'every export is the same')


GROUPS = {'export': export}
for name in sys.argv[1:] or GROUPS:
    print(name, es.require_memory(name))
    with tempfile.TemporaryDirectory(prefix='pixels-', dir=ROOT / 'build') as tmp:
        eng = es.Eng(ROOT / 'build/bin/darktable-engine', Path(tmp) / 'e')
        try:
            GROUPS[name](eng, Path(tmp))
        finally:
            eng.shutdown()
sys.exit(bool(failed))
