#!/usr/bin/env python3
"""A long pause, or `rest` (the grid is up), shrinks the open photo's render
caches, and the photo renders the same after it.

    python3 -I verify/idle-render-caches.py [--rest-ms N]

Every pipe is filled as an editing session fills it, with the pause shortened
(IMMAGE_TEST_REST_MS). Prints how long the first frames after it take."""
import argparse
import hashlib
import os
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'verify'))
es = __import__('engine_session')
LINE = "of the open photo's render caches"
EDITS = [('exposure', 'exposure', .02), ('colorbalancergb', 'vibrance', .01), ('contrastntexture', 'gain_fine', -.01)]
failed = []


def check(ok, what):
    print('PASS' if ok else 'FAIL', what, flush=True)
    if not ok:
        failed.append(what)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--rest-ms', type=int, default=4000)
    args = ap.parse_args()
    os.environ['IMMAGE_TEST_REST_MS'] = str(args.rest_ms)
    print(es.require_memory('idle render caches'))
    with tempfile.TemporaryDirectory(prefix='rest-', dir=ROOT / 'build') as tmp:
        work = Path(tmp)
        photo, out = work / 'a.tif', work / 'f'
        photo.write_bytes(es.tiff(5000, 3400))
        eng = es.Eng(ROOT / 'build/bin/darktable-engine', work / 'e')
        rss = lambda: es.rss_kib(eng.child.pid) >> 10
        rests = lambda: eng.log_path.read_text(errors='replace').count(LINE)
        step = 0

        def edit():
            nonlocal step
            op, field, by = EDITS[step % 3]
            step += 1
            eng.ok({'cmd': 'set', 'op': op, 'enabled': True, 'params': {field: by * step}})

        def frame(kind):
            ask = {'view': {'width': 3072, 'height': 3072},
                   'drag': {'width': 1809, 'height': 1314, 'draft': True, 'skip': ['grain', 'diffuse', 'sharpen']},
                   'base': {'x': 0, 'y': 0, 'width': 5000, 'height': 1900, 'scale': 1, 'base': True, 'id': step + 1}}
            start = time.monotonic()
            eng.ok({'cmd': 'render', 'rgba': str(out)} | ask[kind])
            took = round((time.monotonic() - start) * 1000)
            return hashlib.sha256(out.read_bytes()).hexdigest(), took

        def three():
            edit()
            return [frame(k) for k in ('drag', 'view', 'base')]
        try:
            eng.ok({'cmd': 'open', 'path': str(photo)}, 60)
            for _ in range(12):
                last = three()
            check(rests() == 0, 'nothing is cut while editing')
            full = rss()
            end = time.monotonic() + args.rest_ms / 1000 + 10
            while not rests() and time.monotonic() < end:
                time.sleep(0.2)
            check(rests() == 1, 'the caches are cut after the pause')
            small = rss()
            check(small < full * 0.6, f'most of their memory goes ({full} MB -> {small} MB)')
            again = [frame(k) for k in ('drag', 'view', 'base')]
            check([a[0] for a in again] == [a[0] for a in last], 'the same edit renders the same')
            first, second = three(), three()
            name = ('drag', 'view', 'base')
            for what, got in (('before the pause', last), ('same edit after it', again), ('first edit after', first), ('second edit after', second)):
                print(f'     {what}: ' + ', '.join(f'{n} {g[1]} ms' for n, g in zip(name, got)))
            time.sleep(args.rest_ms / 1000 + 5)
            check(rests() == 2, 'and again after the next pause, once')
            for _ in range(6):
                last = three()
            full = rss()
            eng.ok({'cmd': 'rest'})
            check(rests() == 3 and rss() < full * 0.75, f'the grid cuts them at once ({full} MB -> {rss()} MB)')
            check([frame(k)[0] for k in ('drag', 'view', 'base')] == [a[0] for a in last], 'and it renders the same')
            eng.ok({'cmd': 'close'})
            eng.ok({'cmd': 'rest'})
        finally:
            eng.shutdown()
    return bool(failed)


sys.exit(main())
