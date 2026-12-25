#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless test of AI denoise back onto the X-Trans mosaic (ai_denoise_cfa,
engine/ai.c), through verify/xtrans-denoise.c.

    cmake --build build --target darktable-engine immage-xtrans-dng-check immage-xtrans-denoise-check
    python3 -I verify/xtrans-denoise.py [--keep]

The samples must be the same whatever the raw's own edit (highlights,
demosaic, white balance, exposure, a monochrome demosaic) and with automatic
user presets; strength 0 must return the raw; margins and clipped samples stay
native; no copy of the raw is left, after a failure either; and the model's
output must sit where the crop is, at margins that are not multiples of 6.
One run takes the whole raw; the rest take a square cut out of it, to be quick.

Needs build/ai-models (rawdenoise-nind) and benchmarking/corpus/xtrans. One
denoise at a time, under two minutes in all without a GPU. Work files go under
build/xtrans-work/test/. No GUI.
"""
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
background = __import__('background-priority')
ROOT = background.ROOT
ENGINE = ROOT / 'build/bin/darktable-engine'
CHECK = ROOT / 'build/bin/immage-xtrans-denoise-check'
WRITER = ROOT / 'build/bin/immage-xtrans-dng-check'
MODELS = ROOT / 'build/ai-models'
SOURCE = ROOT / 'benchmarking/corpus/xtrans/nind-books-gt.RAF'
# DT_DEMOSAIC_XTRANS | method, demosaic.c
MARKESTEIJN_3, FDC, MONO = 1024 | 2, 1024 | 4, 1024 | 3
# clip highlights, highlights.c
CLIP = 0

failures = []


def check(ok, what, detail=''):
    print(f'  {"ok  " if ok else "FAIL"} {what}' + (f'  [{detail}]' if detail and not ok else ''), flush=True)
    if not ok:
        failures.append(what)
    return ok


def state(work):
    return Path(tempfile.mkdtemp(dir=work, prefix='dt-'))


def denoise(work, raw, *options):
    folder = state(work)
    done = subprocess.run([str(CHECK), str(folder), str(raw), str(folder / 'out.dng'), str(MODELS), *options],
                          capture_output=True, text=True, timeout=900)
    shutil.rmtree(folder, ignore_errors=True)
    print(done.stdout.rstrip(), flush=True)
    check(done.returncode == 0, f'{raw.parent.name} {" ".join(options)}', done.stderr[-2000:])
    sha = re.search(r'samples sha256 (\w+)', done.stdout)
    diff = re.search(r'mean \|diff\| R ([\d.]+) G ([\d.]+) B ([\d.]+)', done.stdout)
    return sha and sha[1], diff and sum(float(v) for v in diff.groups())


def edit(work, raw, changes):
    """Save `changes` as the edit of `raw`, in the XMP beside it."""
    engine = background.Engine(ENGINE, state(work))

    def ok(request):
        engine.send(request)
        end = time.monotonic() + 120
        while time.monotonic() < end:
            reply = engine.pump(1)
            if reply is not None:
                assert reply.get('ok'), (request, reply)
                return reply
        raise AssertionError(f'timeout: {request}')

    try:
        ok({'cmd': 'open', 'path': str(raw)})
        for op, params in changes.items():
            ok({'cmd': 'set', 'op': op, 'params': params, 'enabled': True})
        ok({'cmd': 'save'})
        ok({'cmd': 'close'})
    finally:
        engine.close()


def photo(work, name, *crop):
    folder = work / name
    folder.mkdir()
    raw = folder / 'cut.dng'
    done = subprocess.run([str(WRITER), str(state(work)), str(SOURCE), str(raw), '--cut', '1800', '1200', '1200', *crop],
                          capture_output=True, text=True, timeout=300)
    check(done.returncode == 0, f'{name}: a square of the raw', done.stdout + done.stderr)
    return raw


def main():
    for needed in (ENGINE, CHECK, WRITER, MODELS / 'rawdenoise-nind', SOURCE):
        if not needed.exists():
            sys.exit(f'missing {needed}')
    base = ROOT / 'build/xtrans-work/test'
    shutil.rmtree(base, ignore_errors=True)
    base.mkdir(parents=True)
    work = base

    print('the whole raw')
    whole = work / 'whole'
    whole.mkdir()
    shutil.copyfile(SOURCE, whole / SOURCE.name)
    denoise(work, whole / SOURCE.name)

    print('the edit does not reach the samples')
    plain, _ = denoise(work, photo(work, 'plain'))
    edits = {
        'edited': ({'highlights': {'mode': CLIP}, 'demosaic': {'demosaicing_method': MARKESTEIJN_3},
                    'exposure': {'exposure': 1.5}, 'temperature': {'red': 1.1, 'blue': 3.0}}, ['--preset']),
        'monochrome': ({'demosaic': {'demosaicing_method': MONO}, 'highlights': {'mode': CLIP}}, ['--mono']),
        'fdc': ({'demosaic': {'demosaicing_method': FDC, 'color_smoothing': 3}}, []),
    }
    for name, (changes, options) in edits.items():
        raw = photo(work, name)
        edit(work, raw, changes)
        xmp = Path(f'{raw}.xmp').read_text()
        check(all(f'darktable:operation="{op}"' in xmp for op in changes), f'{name}: the edit is saved')
        sha, _ = denoise(work, raw, *options)
        check(sha == plain, f'{name}: the same samples as unedited', f'{sha} {plain}')

    print('strength')
    denoise(work, photo(work, 'zero'), '--strength', '0')

    print('a failure after the copy')
    denoise(work, photo(work, 'fail'), '--fail')

    print('alignment, margins that are not multiples of 6')
    moved = photo(work, 'moved', '--crop', '7', '10')
    _, best = denoise(work, moved)
    for x, y in ((-1, 0), (0, -1), (-6, 0), (0, -6)):
        _, off = denoise(work, moved, '--shift', str(x), str(y))
        check(bool(best and off) and off > best * 1.02, f'placing the output {x},{y} off is worse', f'{best} {off}')

    if '--keep' not in sys.argv:
        shutil.rmtree(base)
    print(f'{len(failures)} failed')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
