#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""Which thumbnails the engine says can be shared through the Immage Accelerator
(`shareable` of a `thumb`): not of an edit that needs a file only this computer
may have, nor of an edit other than the sidecar's. Headless, on build/bin/darktable-engine.

    python3 verify/thumb-shareable.py [--engine PATH]
"""
import argparse, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'verify'))
base = __import__('background-priority')

CUBE = 'LUT_3D_SIZE 2\n' + ''.join(f'{r} {g} {b}\n' for b in (0, 1) for g in (0, 1) for r in (0, 1))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    binary = parser.parse_args().engine
    failed = 0
    with tempfile.TemporaryDirectory(prefix='thumb-shareable-') as temp:
        root = Path(temp)
        photos, luts, work = root / 'photos', root / 'luts', root / 'work'
        for d in (photos, luts, work): d.mkdir()
        (luts / 'look.cube').write_text(CUBE)
        engine = base.Engine(binary, work)

        def needs(name, edits, before=lambda: None, shareable=True):
            photo = photos / f'{name}.tif'
            photo.write_bytes(base.tiff(64, 48))
            imgid = engine.call({'cmd': 'import', 'files': [str(photo)]})['images'][0]['imgid']
            engine.call({'cmd': 'open', 'path': str(photo), 'imgid': imgid})
            engine.call({'cmd': 'baseline_end'})
            for op, params, enabled in edits:
                engine.call({'cmd': 'set', 'op': op, 'params': params, 'enabled': enabled})
            before()
            engine.call({'cmd': 'save'})
            engine.call({'cmd': 'close'})
            request = {'cmd': 'thumb', 'imgid': imgid, 'size': 240, 'out': str(work / 'thumb.rgba')}
            # tagged, as the app asks: on a thumbnail thread
            tag = engine.tagged_send(request | ({'shareable': True} if shareable else {}))
            engine.wait_tags([tag], 60)
            reply = engine.tagged.pop(tag)[1]
            assert reply.get('ok'), reply
            return reply.get('shareable')

        def check(name, want, *args, **more):
            nonlocal failed
            try: got = needs(name, *args, **more)
            except AssertionError as e: got = str(e)[:400]
            if got is not want: failed += 1
            print(f"{'ok  ' if got is want else 'FAIL'} {name}" + ('' if got is want else f': {got!r}, not {want!r}'))

        def pick():
            lut = engine.call({'cmd': 'lut_files', 'folder': str(luts), 'pick': str(luts / 'look.cube')})
            engine.call({'cmd': 'set', 'op': 'lut3d', 'params': {'lut_file': lut['current_hash']}, 'enabled': True})
        exposure = ('exposure', {'exposure': 1.0}, True)
        check('plain edit', True, [exposure])
        check('not asked', None, [exposure], shareable=False)
        check('watermark', False, [exposure, ('watermark', {}, True)])
        check('watermark turned off', True, [exposure, ('watermark', {}, True), ('watermark', {}, False)])
        check('LUT in the folder', True, [('lut3d', {}, True)], pick)
        gone = lambda: (pick(), (luts / 'look.cube').unlink())
        check('LUT that is missing', False, [('lut3d', {}, True)], gone)
        check('color profile file', False, [('colorin', {'type': 0}, True)])
        # another computer saves the photo's edit while this one has it in its library
        (root / 'other').mkdir()
        other = base.Engine(binary, root / 'other')
        photo = photos / 'two computers.tif'
        photo.write_bytes(base.tiff(64, 48))

        def have(e): return e.call({'cmd': 'import', 'files': [str(photo)]})['images'][0]['imgid']
        def edit(e, imgid, exposure):
            e.call({'cmd': 'open', 'path': str(photo), 'imgid': imgid})
            e.call({'cmd': 'baseline_end'})
            e.call({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': exposure}, 'enabled': True})
            e.call({'cmd': 'save'})
            e.call({'cmd': 'close'})
        def look(e, imgid):
            out = work / 'two.rgba'
            tag = e.tagged_send({'cmd': 'thumb', 'imgid': imgid, 'size': 240, 'out': str(out), 'shareable': True})
            e.wait_tags([tag], 60)
            reply = e.tagged.pop(tag)[1]
            return out.read_bytes(), reply.get('shareable'), reply.get('stale', False)
        def expect(name, ok):
            nonlocal failed
            failed += not ok
            print(f"{'ok  ' if ok else 'FAIL'} {name}")

        mine = have(engine); edit(engine, mine, -2.0)
        dark = look(engine, mine)
        theirs = have(other); edit(other, theirs, 1.0)
        bright = look(other, theirs)
        expect('each shares its own save', dark[1:] == bright[1:] == (True, False) and dark[0] != bright[0])
        expect("an edit from before the other's save is not shared, nor kept", look(engine, mine)[1:] == (False, True))
        have(engine)
        expect("read again, the picture is of the other's edit", look(engine, mine) == bright)
        expect('and again from memory', look(engine, mine) == bright)
        engine.call({'cmd': 'meta_set', 'imgid': mine, 'rating': 4})
        expect('a rating leaves it shared', look(engine, mine) == bright)
        copy = engine.call({'cmd': 'copy', 'imgid': mine})['image']['imgid']
        edit(engine, copy, -2.0)
        expect('a virtual copy has its own sidecar', look(engine, copy)[1:] == (True, False) and look(engine, mine) == bright)
        for e in (engine, other): e.child.kill(); e.child.wait()
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
