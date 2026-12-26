#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""An edit the client has not saved yet survives the engine's end, whether by
`quit`, by its input closing or by Immage crashing, for each kind of edit; a request that only
reads leaves the photo as saved. Headless, on build/bin/darktable-engine.

    python3 verify/quit-save.py [--engine PATH]
"""
import argparse, signal, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'verify'))
base = __import__('background-priority')

CIRCLE = {'type': 'ellipse', 'x': 0.5, 'y': 0.5, 'rx': 0.2, 'ry': 0.2}
SPOT = {'type': 'circle', 'x': 0.5, 'y': 0.5, 'r': 0.1, 'sx': 0.3, 'sy': 0.3, 'feather': 0.1,
        'opacity': 1.0, 'mode': 'heal'}
COLOR = {'id': 1, 'ucsHue': 0.1, 'fulcrum': 0.2, 'hue': 0.0, 'saturation': 0.5, 'lightness': 0.0,
         'uniformity': 0.0, 'hidden': False,
         'range': {'type': 'color', 'hue': 0.1, 'width': 0.04, 'feather': 0.04, 'chroma': 0.05}}
STATE = {'cmd': 'module_state', 'op': 'exposure', 'priority': 0}
EDITS = {
    'set': {'cmd': 'set', 'op': 'exposure', 'params': {'exposure': 2.0}, 'enabled': True},
    'module_state off': STATE | {'enabled': False},
    'module_state reset': STATE | {'reset': True},
    'module_state restore': None,  # built from an earlier reply, below
    'instance new': {'cmd': 'instance', 'action': 'new', 'op': 'exposure', 'priority': 0},
    'custom colors': {'cmd': 'hsl_custom', 'colors': [COLOR]},
    'spots': {'cmd': 'spots', 'spots': [SPOT]},
    # a mask is stored once something uses it
    'mask': [{'cmd': 'mask', 'name': 'm1', 'shapes': [CIRCLE]},
             {'cmd': 'set', 'op': 'exposure', 'instance': 'm1', 'mask': 'm1',
              'params': {'exposure': 1.0}, 'enabled': True}],
}
READS = {
    'module_state read': STATE,
    'module_state same': STATE | {'enabled': True},
    'instances': {'cmd': 'instances'},
}


def run(binary, name, request, end):
    """The sidecar the engine leaves after `request`, or None. The one its
    save wrote is deleted first, so any that is there was written on the way out."""
    with tempfile.TemporaryDirectory(prefix='quit-save-') as folder:
        work = Path(folder)
        photo, sidecar = work / 'a.tif', work / 'a.tif.xmp'
        photo.write_bytes(base.tiff(16, 16))
        engine = base.Engine(binary, work)
        try:
            imgid = engine.call({'cmd': 'import', 'files': [str(photo)]})['images'][0]['imgid']
            engine.call({'cmd': 'open', 'path': str(photo), 'imgid': imgid})
            # as the page does ahead of the user's first change
            engine.call({'cmd': 'baseline_end'})
            if name == 'module_state restore':
                request = STATE | {'restore': engine.call(STATE)['now']}
            engine.call({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': 0.5}, 'enabled': True})
            engine.call({'cmd': 'save'})
            saved = sidecar.read_text()
            sidecar.unlink()
            for one in request if isinstance(request, list) else [request]:
                engine.call(one)
            if end == 'quit':
                engine.send({'cmd': 'quit'})
            elif end == 'crash':
                # its pipes close, with a reply nobody will read on its way, and
                # Linux sends the signal engine.rs asks for (kill_with_parent)
                engine.send(STATE)
                engine.child.stdout.close()
                engine.child.stdin.close()
                # once for each of Immage's threads that is given the engine
                # as the others end
                for _ in range(3):
                    engine.child.send_signal(signal.SIGTERM)
                    time.sleep(0.002)
            else:
                engine.child.stdin.close()
            engine.child.wait(30)
            return saved, sidecar.read_text() if sidecar.exists() else None
        finally:
            if engine.child.poll() is None:
                engine.child.kill()
                engine.child.wait()


def stuck(binary):
    """How long an engine that does not end by itself outlives SIGTERM."""
    with tempfile.TemporaryDirectory(prefix='quit-save-') as folder:
        engine = base.Engine(binary, Path(folder))
        try:
            engine.call({'cmd': 'version'})
            started = time.monotonic()
            engine.child.send_signal(signal.SIGTERM)
            engine.child.wait(30)
            return time.monotonic() - started
        finally:
            if engine.child.poll() is None:
                engine.child.kill()
                engine.child.wait()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    binary = parser.parse_args().engine
    ends = ('quit', 'closed input') + (('crash',) if sys.platform != 'win32' else ())
    cases = [(name, request, end) for end in ends for name, request in (EDITS | READS).items()]
    failed = 0
    # one engine per case, a few at a time
    with ThreadPoolExecutor(max_workers=3) as pool:
        for (name, _, end), (saved, left) in zip(cases, pool.map(lambda c: run(binary, *c), cases)):
            if name in EDITS:
                ok = left is not None and left != saved
                said = f"the edit is {'saved' if ok else 'lost'}"
            else:
                ok = left is None
                said = f"{'nothing' if ok else 'the photo'} saved"
            failed += not ok
            print(f"{'ok  ' if ok else 'FAIL'} {name}, {end}: {said}")
    if sys.platform != 'win32':
        took = stuck(binary)
        ok = 4 < took < 8
        failed += not ok
        print(f"{'ok  ' if ok else 'FAIL'} a stuck engine is gone {took:.1f} s after the signal")
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
