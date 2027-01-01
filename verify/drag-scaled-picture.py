#!/usr/bin/env python3
"""A slider drag does not cost the next one the scaled picture it starts from.

    python3 -I verify/drag-scaled-picture.py [--engine PATH] [--photo RAW]

The drag pipe keeps the photo scaled to the frame's size (the output of
demosaicscale). A long drag of a slider that starts past it filled the cache up
to its memory limit, and that picture went first: the next slider's first frame
then demosaiced the whole raw again, which the engine's cache trace shows.
Needs a raw, by default one of benchmarking/corpus: only those are demosaiced."""
import argparse
import hashlib
import re
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'verify'))
es = __import__('engine_session')
SMALL, LARGE = (1920, 1280), (2304, 1536)
DEMOSAIC = re.compile(r'checkpoint lookup.* demosaic .* hit=0')
failed = []


def check(ok, what):
    print('PASS' if ok else 'FAIL', what, flush=True)
    if not ok:
        failed.append(what)


class Photo:
    def __init__(self, binary, work, photo):
        self.out = work / 'frame'
        self.eng = es.Eng(binary, work)
        self.eng.ok({'cmd': 'open', 'path': str(photo)}, 60)

    def frame(self, op, field, value, size):
        """(whether the raw was demosaiced, the frame's pixels)"""
        self.eng.ok({'cmd': 'set', 'op': op, 'enabled': True, 'params': {field: value}})
        before = self.eng.log_path.stat().st_size
        self.eng.ok({'cmd': 'render', 'width': size[0], 'height': size[1], 'draft': True,
                     'rgba': str(self.out), 'cache_trace': True})
        with self.eng.log_path.open(errors='replace') as log:
            log.seek(before)
            raw = bool(DEMOSAIC.search(log.read()))
        return raw, hashlib.sha256(self.out.read_bytes()).hexdigest()

    def exposure(self, value, size):
        return self.frame('exposure', 'exposure', value, size)

    def vibrance(self, frames, size):
        return [self.frame('colorbalancergb', 'vibrance', .01 * (k + 1), size)[1] for k in range(frames)][-1]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    ap.add_argument('--photo', type=Path, default=ROOT / 'benchmarking/corpus/DSC07636.ARW')
    args = ap.parse_args()
    print(es.require_memory('drag scaled picture'))
    with tempfile.TemporaryDirectory(prefix='drag-', dir=ROOT / 'build') as tmp:
        work = Path(tmp)
        photo = work / args.photo.name
        shutil.copy(args.photo, photo)
        p = Photo(args.engine, work / 'e', photo)
        try:
            check(p.exposure(.1, SMALL)[0], 'the first frame demosaics the raw')
            check(not p.exposure(.2, SMALL)[0], 'the next one does not')
            p.vibrance(30, SMALL)
            check(not p.exposure(.3, SMALL)[0], 'nor another slider after a long drag')
            check(p.exposure(.4, LARGE)[0], 'the first frame at a larger size does')
            p.vibrance(12, LARGE)
            raw, pixels = p.exposure(.5, SMALL)
            check(not raw, 'going back to the smaller size does not')
        finally:
            p.eng.shutdown()
        fresh = Photo(args.engine, work / 'f', photo)
        try:
            fresh.frame('colorbalancergb', 'vibrance', .12, SMALL)
            check(fresh.exposure(.5, SMALL)[1] == pixels, 'and the frame is the one a fresh engine draws')
        finally:
            fresh.eng.shutdown()
    return bool(failed)


if __name__ == '__main__':
    sys.exit(main())
