#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless test of the CFA DNG writer on X-Trans raws
(dt_imageio_dng_write_cfa_bayer, patches/darktable-engine.patch).

    cmake --build build --target darktable-engine immage-xtrans-dng-check
    python3 -I verify/xtrans-dng.py [--all] [--keep]

Each raw's mosaic is written unchanged and reopened (verify/xtrans-dng.cc):
samples, CFA pattern, crop, black, white, white balance, color matrix and
orientation must match, also at crop offsets that are not multiples of 6. The
raw and the DNG are then exported at full size by darktable-cli under one edit
and compared. --all round-trips every sample in benchmarking/corpus/xtrans as
well, without exports. Needs build/bin/darktable-cli. Work files go under
build/xtrans-dng/. No GUI.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
background = __import__('background-priority')
ROOT = background.ROOT
ENGINE = ROOT / 'build/bin/darktable-engine'
CHECK = ROOT / 'build/bin/immage-xtrans-dng-check'
CLI = ROOT / 'build/bin/darktable-cli'
FIXTURES = ROOT / 'darktable/src/tests/integration/images'
CORPUS = ROOT / 'benchmarking/corpus/xtrans'
# margins that move the pattern's phase in x, in y and in both
CROPS = [(1, 0), (0, 2), (7, 10), (11, 5)]

failures = []


def check(ok, what, detail=''):
    print(f'  {"ok  " if ok else "FAIL"} {what}' + (f'  [{detail}]' if detail and not ok else ''), flush=True)
    if not ok:
        failures.append(what)
    return ok


def round_trip(work, source, out, *options):
    state = Path(tempfile.mkdtemp(dir=work, prefix='dt-'))
    done = subprocess.run([str(CHECK), str(state), str(source), str(out), *options],
                          capture_output=True, text=True, timeout=300)
    shutil.rmtree(state, ignore_errors=True)
    return done


def edit(work, raw):
    """An edit of `raw`'s own, as the XMP the engine saves for it."""
    state = Path(tempfile.mkdtemp(dir=work, prefix='engine-'))
    engine = background.Engine(ENGINE, state)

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
        # not the +0.7 EV a new photo already has
        ok({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': 1.5}, 'enabled': True})
        ok({'cmd': 'save'})
        ok({'cmd': 'close'})
    finally:
        engine.close()
    return Path(f'{raw}.xmp')


def export(work, source, xmp, out):
    state = Path(tempfile.mkdtemp(dir=work, prefix='cli-'))
    done = subprocess.run([str(CLI), str(source), str(xmp), str(out), '--core', '--configdir', str(state / 'config'),
                           '--cachedir', str(state / 'cache'), '--library', ':memory:', '--conf', 'opencl=false'],
                          capture_output=True, text=True, timeout=300)
    shutil.rmtree(state, ignore_errors=True)
    assert done.returncode == 0 and out.exists(), done.stdout + done.stderr
    with out.open('rb') as f:
        assert f.readline().strip() == b'PF'
        size = tuple(map(int, f.readline().split()))
        f.readline()
        return size, f.read()


def differences(a, b):
    """(values further apart than 1/255, mean difference) of two float buffers."""
    far, total, step = 0, 0.0, 1 << 16
    one, two = memoryview(a), memoryview(b)
    for at in range(0, len(a), step):
        if one[at:at + step] == two[at:at + step]:
            continue
        for x, y in zip(one[at:at + step].cast('f'), two[at:at + step].cast('f')):
            if x != y:
                d = abs(x - y)
                total += d
                far += d > 1 / 255
    return far, total / (len(a) / 4)


def photo(work, source, render, phases):
    lines, checks = [], []
    folder = Path(tempfile.mkdtemp(dir=work, prefix=source.stem + '-'))
    raw = folder / source.name
    shutil.copyfile(source, raw)
    out = folder / f'{source.stem}-enhanced.dng'
    done = round_trip(folder, raw, out)
    lines.append(done.stdout.rstrip())
    checks.append((done.returncode == 0, f'{source.name}: reopened DNG matches', done.stderr[-2000:]))
    if done.returncode == 0:
        size, dng_size = source.stat().st_size, out.stat().st_size
        lines.append(f'  size   raw {size} DNG {dng_size} ({dng_size / size:.2f}x)')
    if phases:
        for x, y in CROPS:
            moved = round_trip(folder, raw, folder / f'crop-{x}-{y}.dng', '--crop', str(x), str(y))
            checks.append((moved.returncode == 0, f'{source.name}: crop {x},{y} keeps the pattern',
                           moved.stdout))
            (folder / f'crop-{x}-{y}.dng').unlink(missing_ok=True)
        turned = round_trip(folder, raw, folder / 'turned.dng', '--orientation', '6')
        checks.append((turned.returncode == 0, f'{source.name}: a rotated photo stays rotated', turned.stdout))
        (folder / 'turned.dng').unlink(missing_ok=True)
    if render and done.returncode == 0:
        xmp = edit(folder, raw)
        one = export(folder, raw, xmp, folder / 'raw.pfm')
        two = export(folder, out, xmp, folder / 'dng.pfm')
        same_size = one[0] == two[0]
        checks.append((same_size, f'{source.name}: exports have one size', f'{one[0]} {two[0]}'))
        if same_size:
            far, mean = differences(one[1], two[1])
            values = one[0][0] * one[0][1] * 3
            lines.append(f'  export {one[0][0]}x{one[0][1]} identical={one[1] == two[1]} '
                         f'mean difference {mean:.3g}, {far} of {values} values over 1/255')
            # AsShotNeutral brings white balance back to within a float step,
            # which the X-Trans demosaic turns into a few different pixels
            checks.append((mean < 1e-6 and far < values * 2e-5, f'{source.name}: export under one edit matches',
                           f'mean {mean}, {far} values'))
    if '--keep' not in sys.argv:
        shutil.rmtree(folder)
    return source.name, lines, checks


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--all', action='store_true', help='also every sample in the corpus')
    parser.add_argument('--keep', action='store_true', help='keep the work files')
    args = parser.parse_args()
    for tool in (CHECK, CLI, ENGINE):
        if not tool.exists():
            sys.exit(f'missing {tool}: build it first')
    work = ROOT / 'build/xtrans-dng'
    work.mkdir(exist_ok=True)

    jobs = [(FIXTURES / 'xtransIV.raf', True, True), (FIXTURES / 'mire1-xtrans.raf', True, False)]
    if args.all:
        extra = sorted([*CORPUS.glob('*.RAF'), *CORPUS.glob('*.dng')])
        check(bool(extra), 'the corpus has samples', str(CORPUS))
        jobs += [(path, False, False) for path in extra]
    missing = [str(path) for path, *_ in jobs if not path.exists()]
    if missing:
        sys.exit(f'missing fixtures: {missing}')

    start = time.monotonic()
    # two at a time: an export of a large sensor takes about a gigabyte
    with ThreadPoolExecutor(2) as pool:
        for name, lines, checks in pool.map(lambda job: photo(work, *job), jobs):
            print(name)
            print('\n'.join(lines))
            for ok, what, detail in checks:
                check(ok, what, detail)
    print(f'{time.monotonic() - start:.0f} s, {len(failures)} failed')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
