#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check of the idle whole-image render's memory (Linux; no GUI).

`render` with `base` runs every module over the full photo. Its pipe once kept
each module's output until the render was over, so a 50 MP raw took more than
7 GB (engine/session.c, _limit_lines). On a generated photo with several
modules on, this checks that

  - the render's peak stays within --lines full-size float buffers of the RSS
    before it, on the first base and on one after an edit
  - its pixels are those the main pipe renders for the same view

    python3 -I verify/base-memory.py [--engine build/bin/darktable-engine]"""
import argparse
import hashlib
from pathlib import Path
import sys
import tempfile
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
es = __import__('engine_session')

# modules a TIFF takes, besides those every photo has. none with much working
# memory of its own (colorequal takes five buffers while it runs): that is not
# the cache's, and would hide it
EDITS = [('exposure', {'exposure': 0.3}), ('sigmoid', {}), ('colorbalancergb', {'vibrance': 0.2}),
         ('sharpen', {}), ('vignette', {}), ('velvia', {}), ('channelmixerrgb', {})]


class Peak:
    """The engine's highest RSS while the block runs, in bytes."""
    def __init__(self, pid):
        self.pid, self.high, self.done = pid, 0, False

    def _watch(self):
        while not self.done:
            self.high = max(self.high, (es.rss_kib(self.pid) or 0) * 1024)
            time.sleep(0.005)

    def __enter__(self):
        self.start = es.rss_kib(self.pid) * 1024
        self.thread = threading.Thread(target=self._watch)
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.done = True
        self.thread.join()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--engine', type=Path, default=es.ROOT / 'build/bin/darktable-engine')
    ap.add_argument('--size', default='6000x4000')
    ap.add_argument('--lines', type=float, default=6, help='full-size buffers a base may take')
    args = ap.parse_args()
    if not sys.platform.startswith('linux'):
        print('not run: needs /proc')
        return 0
    print(es.require_memory('measuring'))
    w, h = (int(v) for v in args.size.split('x'))
    line, report = w * h * 16, es.Report()
    with tempfile.TemporaryDirectory(prefix='base-memory-', dir=es.ROOT / 'build') as tmp:
        work = Path(tmp)
        photo, frame = work / 'photo.tif', work / 'frame.rgba'
        photo.write_bytes(es.tiff(w, h))
        eng = es.Eng(args.engine, work / 'eng', limit_gib=None)
        view = {'cmd': 'render', 'x': 0, 'y': 0, 'width': w, 'height': h, 'scale': 1, 'rgba': str(frame)}

        def pixels(**extra):
            eng.ok(view | extra, 120)
            return hashlib.sha256(frame.read_bytes()).hexdigest()
        try:
            eng.ok({'cmd': 'open', 'path': str(photo)}, 60)
            for op, params in EDITS:
                eng.ok({'cmd': 'set', 'op': op, 'enabled': True, 'params': params})
            for n, what in enumerate(('first base', 'base after an edit'), 1):
                if n > 1:
                    eng.ok({'cmd': 'set', 'op': 'exposure', 'enabled': True, 'params': {'exposure': 0.6}})
                with Peak(eng.child.pid) as peak:
                    base = pixels(base=True, id=n)
                took = (peak.high - peak.start) / line
                text = f'{what}: {took:.1f} full-size buffers ({(peak.high - peak.start) / 2**20:.0f} MB, limit {args.lines:g})'
                (report.ok if took <= args.lines else report.fail)(text)
            # last, as the main pipe keeps its own lines
            if pixels() == base:
                report.ok('the base has the main pipe\'s pixels')
            else:
                report.fail('the base differs from the main pipe\'s render')
        finally:
            eng.shutdown()
    return 1 if report.failures else 0


if __name__ == '__main__':
    sys.exit(main())
