#!/usr/bin/env python3
"""A long pause, or `rest` (the grid is up), shrinks the open photo's render
caches, and the photo renders the same after it. Background thumbnails and
analysis give their freed memory back once the last is done.

    python3 -I verify/idle-render-caches.py [caches|given-back] [--rest-ms N]

The two parts can run at once.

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
GAVE = 'gave back memory after background work'
EDITS = [('exposure', 'exposure', .02), ('colorbalancergb', 'vibrance', .01), ('contrastntexture', 'gain_fine', -.01)]
failed = []


def check(ok, what):
    print('PASS' if ok else 'FAIL', what, flush=True)
    if not ok:
        failed.append(what)


def given_back():
    """What background work freed goes back once it is over. The pause keeps its
    own length here: its cut gives back too."""
    with tempfile.TemporaryDirectory(prefix='rest-', dir=ROOT / 'build') as tmp:
        work = Path(tmp)
        photo = work / 'a.tif'
        photo.write_bytes(es.tiff(5000, 3400))
        eng = es.Eng(ROOT / 'build/bin/darktable-engine', work / 'e')
        try:
            imgid = eng.ok({'cmd': 'open', 'path': str(photo)}, 60)['imgid']
            gave = lambda: eng.log_path.read_text(errors='replace').count(GAVE)

            def background(asks):
                before = gave()
                tags = [eng.tagged_send(a) for a in asks]
                end = time.monotonic() + 60
                while not all(t in eng.tagged for t in tags) and time.monotonic() < end:
                    eng.ok({'cmd': 'version'})
                    time.sleep(0.1)
                check(all(eng.tagged[t][1].get('ok') for t in tags if t in eng.tagged)
                      and all(t in eng.tagged for t in tags), f'{len(asks)} background jobs are answered')
                time.sleep(7)
                return gave() - before
            check(background([{'cmd': 'meta', 'imgid': imgid}]) == 0, 'metadata gives nothing back')
            jobs = [{'cmd': 'thumb', 'imgid': imgid, 'size': s, 'recheck': True, 'out': str(work / f't{s}')} for s in (2560, 900)]
            jobs.append({'cmd': 'analysis_preview', 'imgid': imgid, 'subject': 'edited', 'out': str(work / 'an')})
            check(background(jobs) == 1, 'thumbnails and an analysis give back once, after the last')
            # one photo after another with no other request, as Smart search asks
            # (one now, so that the trim 20 s after the last comes later)
            eng.ok({'cmd': 'version'})
            before, start, sent = gave(), time.monotonic(), 0
            while time.monotonic() - start < 14:
                tag = eng.tagged_send(jobs[2])
                sent += 1
                while tag not in eng.tagged and time.monotonic() - start < 60:
                    eng.pump(0.1)
            during = gave() - before
            check(during == 1, f'a run of {sent} analyses over 14 s gives back once in 10 s ({during})')
            time.sleep(7)
            check(gave() - before == 2, 'and once after the last')
            check(eng.ok({'cmd': 'export', 'imgid': imgid, 'out': str(work / 'x.jpg'), 'format': 'jpeg'}) is not None, 'exported')
            eng.ok({'cmd': 'export_hold', 'job': 1, 'imgids': [imgid]})
            check(background([{'cmd': 'export', 'job': 1, 'imgid': imgid, 'out': str(work / 'y.jpg'), 'format': 'jpeg'}]) == 1,
                  'an export on its own thread gives back once')
        finally:
            eng.shutdown()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('part', nargs='?', choices=('caches', 'given-back'), default='caches')
    ap.add_argument('--rest-ms', type=int, default=4000)
    args = ap.parse_args()
    os.environ['IMMAGE_TEST_REST_MS'] = str(args.rest_ms)
    print(es.require_memory('idle render caches'))
    if args.part == 'given-back':
        os.environ.pop('IMMAGE_TEST_REST_MS')
        given_back()
        return bool(failed)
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
            imgid = eng.ok({'cmd': 'open', 'path': str(photo)}, 60)['imgid']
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
            cut = rests()
            eng.ok({'cmd': 'rest'})
            check(rests() == cut + 1, 'rest gives back with no photo open')
        finally:
            eng.shutdown()
    return bool(failed)


sys.exit(main())
