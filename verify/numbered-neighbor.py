#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""`a_01.tif.xmp` is the sidecar of a photo named `a_01.tif` when that photo is
in the folder, not of a virtual copy of `a.tif` (darktable reads it as both).
Headless, on build/bin/darktable-engine.

    python3 verify/numbered-neighbor.py [--engine PATH]
"""
import argparse, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'verify'))
base = __import__('background-priority')


def edit(engine, photo, imgid, exposure, rating):
    engine.call({'cmd': 'open', 'path': str(photo), 'imgid': imgid})
    engine.call({'cmd': 'baseline_end'})
    engine.call({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': exposure}, 'enabled': True})
    engine.call({'cmd': 'save'})
    engine.call({'cmd': 'close'})
    engine.call({'cmd': 'meta_set', 'imgid': imgid, 'rating': rating, 'labels': 2, 'title': f'title {rating}',
                 'keywords': [f'keyword {rating}'], 'location': {'latitude': 10.0 + rating, 'longitude': 20.0}})


def rows(engine, photo):
    return engine.call({'cmd': 'import', 'files': [str(photo)]})['images']


def seen(engine, photo, imgid):
    """What the page is told of the photo, without what names the row or its place."""
    row = next(i for i in rows(engine, photo) if i['imgid'] == imgid)
    engine.call({'cmd': 'open', 'path': str(photo), 'imgid': imgid})
    history = engine.call({'cmd': 'history'})
    engine.call({'cmd': 'close'})
    drop = {'imgid', 'path', 'name', 'folder', 'group', 'mtime', 'ms', 'rid', 'filename', 'file_datetime'}
    def clean(x):
        if isinstance(x, dict): return {k: clean(v) for k, v in x.items() if k not in drop}
        return [clean(v) for v in x] if isinstance(x, list) else x
    meta = engine.call({'cmd': 'meta', 'imgid': imgid})
    return {'row': clean(row), 'history': clean(history), 'meta': clean(meta)}


def differ(got, want, at=''):
    """Where the two differ, for the message."""
    if isinstance(got, dict) and isinstance(want, dict):
        return [d for k in sorted(got.keys() | want.keys()) for d in differ(got.get(k), want.get(k), f'{at}.{k}')]
    if isinstance(got, list) and isinstance(want, list) and len(got) == len(want):
        return [d for i, (g, w) in enumerate(zip(got, want)) for d in differ(g, w, f'{at}[{i}]')]
    return [] if got == want else [f'{at}: {got!r}, not {want!r}']


class Folder:
    def __init__(self, binary):
        self.temp = tempfile.TemporaryDirectory(prefix='numbered-neighbor-')
        self.root, self.binary, self.runs = Path(self.temp.name), binary, 0
        self.photos = self.root / 'photos'; self.photos.mkdir()

    def engine(self):
        """A new library each time, as every start of the app has."""
        self.runs += 1
        work = self.root / f'run{self.runs}'; work.mkdir()
        return base.Engine(self.binary, work)

    def photo(self, name):
        path = self.photos / name
        path.write_bytes(base.tiff(16, 16))
        return path


def stop(engine):
    engine.send({'cmd': 'quit'})
    engine.child.wait(30)


def scenario(binary, own, order):
    """`own`: the photo has a sidecar of its own. `order`: which of the two is imported first."""
    f = Folder(binary)
    with f.temp:
        a, b = f.photo('a.tif'), f.photo('a_01.tif')
        e = f.engine()
        # the edit of a.tif first: the neighbor's sidecar is not there yet
        if own: edit(e, a, rows(e, a)[0]['imgid'], 1.0, 1)
        edit(e, b, rows(e, b)[0]['imgid'], 2.0, 4)
        stop(e)
        other = f.photos / 'a_01.tif.xmp'
        before = other.read_bytes()

        # the same photo without the neighbor
        g = Folder(binary)
        with g.temp:
            alone = g.photo('a.tif')
            if own: (g.photos / 'a.tif.xmp').write_bytes((f.photos / 'a.tif.xmp').read_bytes())
            e = g.engine()
            want = seen(e, alone, rows(e, alone)[0]['imgid'])
            stop(e)

        e = f.engine()
        try:
            for p in ((a, b) if order == 'photo first' else (b, a)): rows(e, p)
            mine, theirs = rows(e, a), rows(e, b)
            assert [i['version'] for i in mine] == [0], f"versions of a.tif: {[i['version'] for i in mine]}"
            assert len(theirs) == 1 and theirs[0]['rating'] == 4, 'the neighbor keeps its rating'
            got = seen(e, a, mine[0]['imgid'])
            assert got == want, f'a.tif is not as it is without the neighbor: {differ(got, want)}'
            # an edit, and a virtual copy, are written beside the neighbor's sidecar and not over it
            edit(e, a, mine[0]['imgid'], 0.5, 2)
            assert other.read_bytes() == before, "saving a.tif changed the neighbor's sidecar"
            copy = e.call({'cmd': 'copy', 'imgid': mine[0]['imgid']})['image']
            assert other.read_bytes() == before, "a virtual copy of a.tif changed the neighbor's sidecar"
            assert copy['version'] == 2, f"the copy is version {copy['version']}"
            stop(e)
            e = f.engine()
            again = rows(e, a)
            assert [i['version'] for i in again] == [0, 2], f"after a restart: {[i['version'] for i in again]}"
            stop(e)
        finally:
            if e.child.poll() is None: e.child.kill(); e.child.wait()


def real_copy(binary):
    """Without such a photo the numbered sidecar is a virtual copy, as ever."""
    f = Folder(binary)
    with f.temp:
        a = f.photo('a.tif')
        e = f.engine()
        e.call({'cmd': 'copy', 'imgid': rows(e, a)[0]['imgid']})
        stop(e)
        e = f.engine()
        try: assert [i['version'] for i in rows(e, a)] == [0, 1]
        finally: e.child.kill(); e.child.wait()


def same_session(binary):
    """The neighbor is edited while the folder is on screen, and the folder is read again."""
    f = Folder(binary)
    with f.temp:
        a, b = f.photo('a.tif'), f.photo('a_01.tif')
        e = f.engine()
        try:
            mine, theirs = rows(e, a)[0]['imgid'], rows(e, b)[0]['imgid']
            seen(e, a, mine)  # the first open finds the pixel size
            want = seen(e, a, mine)
            # a copy made while the neighbor has no sidecar does not take its name either
            assert e.call({'cmd': 'copy', 'imgid': theirs})['image']['version'] == 1
            edit(e, b, theirs, 2.0, 4)
            got = seen(e, a, mine)
            assert got == want, f'a.tif changed with its neighbor: {differ(got, want)}'
            assert [i['version'] for i in rows(e, a)] == [0]
            copy = e.call({'cmd': 'copy', 'imgid': mine})['image']
            assert copy['version'] == 2, f"the copy is version {copy['version']}"
        finally: e.child.kill(); e.child.wait()


def mixed(binary):
    """Only a real copy's sidecar and the neighbor's: the copy alone is a version."""
    f = Folder(binary)
    with f.temp:
        a, b = f.photo('a.tif'), f.photo('a_01.tif')
        e = f.engine()
        edit(e, b, rows(e, b)[0]['imgid'], 2.0, 4)
        e.call({'cmd': 'copy', 'imgid': rows(e, a)[0]['imgid']})
        stop(e)
        (f.photos / 'a.tif.xmp').unlink()
        e = f.engine()
        try:
            got = rows(e, a)
            assert [(i['version'], i['rating']) for i in got] == [(2, 0)], [(i['version'], i['rating']) for i in got]
        finally: e.child.kill(); e.child.wait()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    binary = parser.parse_args().engine
    cases = [(f"{'edited' if own else 'new'} photo, {order}", lambda own=own, order=order: scenario(binary, own, order))
             for own in (True, False) for order in ('photo first', 'neighbor first')]
    cases.append(('a real virtual copy', lambda: real_copy(binary)))
    cases += [('both in one session', lambda: same_session(binary)), ("a copy and the neighbor's sidecar", lambda: mixed(binary))]

    def run(entry):
        name, case = entry
        try: case(); return True, f'ok   {name}'
        except (AssertionError, RuntimeError, KeyError) as e: return False, f'FAIL {name}: {str(e)[:900]}'
    # each case has its own folder, library and engine
    with ThreadPoolExecutor(3) as pool: results = list(pool.map(run, cases))
    for _, line in results: print(line)
    sys.exit(0 if all(ok for ok, _ in results) else 1)


if __name__ == '__main__':
    main()
