#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Official darktable reads the shared DNG: denoise and removals are in its
sensor data, and Immage's edit is in the sidecar beside it.

    python3 -I verify/stock-darktable.py [bayer | xtrans] [--cli PATH] [--keep]

build/bin/darktable-cli is built from Immage's patched sources, so it cannot
show this. PATH is a darktable-cli from darktable's own release, by default
the one unpacked from its AppImage of the pinned version:

    mkdir -p build/stock-darktable && cd build/stock-darktable
    # Darktable-<version>-<arch>.AppImage from github.com/darktable-org/darktable
    ./Darktable-*.AppImage --appimage-extract

For a Bayer raw and an X-Trans one, at once: the engine denoises the raw into a
DNG, then adds a removal. darktable then exports the raw, the denoised DNG and
the finished one at full size. The finished DNG must look as Immage exports it,
be smoother than the raw, differ from the denoised one under the removal and
nowhere else, open without its sidecar too, and keep its bytes.

Needs build/ai-models, benchmarking/corpus and ImageMagick's compare. Work
files go under build/stock-darktable-check/. No GUI.
"""
import argparse
import array
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
enhance = __import__('enhance-apply')
ROOT = enhance.ROOT
CLI = ROOT / 'build/stock-darktable/squashfs-root/usr/bin/darktable-cli'
SOURCES = {'bayer': enhance.CORPUS / 'IMG_2588.CR2', 'xtrans': enhance.CORPUS / 'xtrans/nind-books-6400.RAF'}
RECT = [0.45, 0.45, 0.04, 0.04]
check = enhance.check


class Picture:
    """A PFM export, read a few rows at a time."""

    def __init__(self, path):
        self.file = open(path, 'rb')
        assert self.file.readline().strip() == b'PF'
        self.width, self.height = map(int, self.file.readline().split())
        assert float(self.file.readline()) < 0
        self.start = self.file.tell()

    def row(self, y):
        # PFM stores the bottom row first
        self.file.seek(self.start + (self.height - 1 - y) * self.width * 12)
        values = array.array('f')
        values.frombytes(self.file.read(self.width * 12))
        return values

    def grain(self):
        """Mean step between neighbors: noise, in the same scene."""
        total = count = 0
        for y in range(8, self.height, self.height // 40):
            row = self.row(y)
            total += sum(abs(a - b) for a, b in zip(row, row[3:]))
            count += len(row) - 3
        return total / count


def changed(one, two):
    """How many pixels of `two` differ from `one` by over 1/255 inside the
    removal's surroundings, and outside them."""
    x, y, w, h = RECT
    # the mask is feathered and demosaic looks past it
    left, right = (x - 0.01) * one.width, (x + w + 0.01) * one.width
    top, bottom = (y - 0.01) * one.height, (y + h + 0.01) * one.height
    inside = outside = 0
    for row in range(one.height):
        a, b = one.row(row), two.row(row)
        if a == b:
            continue
        for at in range(0, len(a), 3):
            if max(abs(a[at + c] - b[at + c]) for c in range(3)) > 1 / 255:
                if left <= at / 3 <= right and top <= row <= bottom:
                    inside += 1
                else:
                    outside += 1
    return inside, outside


def export(cli, work, source, out, xmp=True):
    """`source` as darktable-cli exports it, with its sidecar or without."""
    state = Path(tempfile.mkdtemp(dir=work, prefix='dt-'))
    done = subprocess.run([str(cli), str(source), *([f'{source}.xmp'] if xmp else []), str(out), '--core',
                           '--configdir', str(state / 'config'), '--cachedir', str(state / 'cache'),
                           '--library', ':memory:', '--conf', 'opencl=FALSE',
                           '--conf', 'plugins/lighttable/export/force_lcms2=false'],
                          capture_output=True, text=True, timeout=600)
    check(done.returncode == 0 and out.exists(), f'darktable exports {source.name}' + ('' if xmp else ' without a sidecar'),
          done.stdout[-600:] + done.stderr[-600:])
    return out


def make(run, name):
    """The raw, the DNG with denoise only, the finished DNG, and Immage's
    export of that."""
    raw = run.photos / SOURCES[name].name
    shutil.copyfile(SOURCES[name], raw)
    imgid = run.edit(raw)
    target = enhance.target_of(raw)
    reply = run.enhance(imgid, target, denoise=1.0)
    assert reply['ok'], reply
    denoised = run.photos / f'denoised{target.suffix}'
    shutil.copyfile(target, denoised)
    shutil.copyfile(f'{target}.xmp', f'{denoised}.xmp')
    reply = run.enhance(imgid, target, rects=[RECT])
    assert reply['ok'], reply
    ours = run.work / 'immage.png'
    run.ok({'cmd': 'export', 'imgid': reply['imgid'], 'out': str(ours), 'format': 'png', 'bpp': 16,
            'color_space': 'srgb'})
    return raw, denoised, target, ours


def verify(cli, name, work, files):
    raw, denoised, target, ours = files
    before = enhance.digest(target), enhance.digest(f'{target}.xmp')
    alone = work / 'alone'
    alone.mkdir()
    shutil.copyfile(target, alone / target.name)
    with ThreadPoolExecutor(2) as pool:
        jobs = [pool.submit(export, cli, work, source, work / out, xmp) for source, out, xmp in (
            (raw, 'raw.pfm', True), (denoised, 'denoised.pfm', True), (target, 'finished.pfm', True),
            (target, 'finished.png', True), (alone / target.name, 'alone.pfm', False))]
        paths = [job.result() for job in jobs]
    check(before == (enhance.digest(target), enhance.digest(f'{target}.xmp')), f'{name}: the DNG and sidecar keep their bytes')
    one, two, three = (Picture(path) for path in paths[:3])
    size = one.width, one.height
    check(size == (two.width, two.height) == (three.width, three.height), f'{name}: the raw and DNGs have one size')
    lone = Picture(paths[4])
    check(size == (lone.width, lone.height), f'{name}: the DNG has that size without its sidecar')
    grain = one.grain(), three.grain()
    check(grain[1] < 0.9 * grain[0], f'{name}: denoise shows', grain)
    inside, outside = changed(two, three)
    check(inside > 1000, f'{name}: the removal shows', inside)
    check(outside == 0, f'{name}: the removal changes nothing else', outside)
    # compare writes "absolute (share of the range)"; 1 is only "they differ"
    done = subprocess.run(['compare', '-metric', 'MAE', str(ours), str(paths[3]), 'null:'], capture_output=True, text=True)
    share = re.search(r'\(([0-9.eE+-]+)\)', done.stderr)
    check(done.returncode in (0, 1) and share and float(share[1]) < 0.5 / 255,
          f'{name}: darktable and Immage export the same picture', done.stderr)
    print(f'  {name}: {size[0]}x{size[1]}, grain {grain[0]:.4f} -> {grain[1]:.4f}, removal changed {inside} pixels, '
          f'{outside} elsewhere, against Immage {float(share[1]) * 255 if share else -1:.4f}/255', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('sensors', nargs='*', help='bayer, xtrans')
    parser.add_argument('--cli', type=Path, default=CLI, help="darktable-cli of darktable's own release")
    parser.add_argument('--keep', action='store_true', help='keep the work folders')
    args = parser.parse_args()
    names = args.sensors or list(SOURCES)
    assert set(names) <= set(SOURCES), names
    if not args.cli.exists():
        sys.exit(f'missing {args.cli}: see the top of this file')
    cli = args.cli.resolve()
    assert ROOT / 'build/bin' not in cli.parents, "that is Immage's own build"
    print(subprocess.run([str(cli), '--version'], capture_output=True, text=True).stdout.split('\n')[0], flush=True)
    top = ROOT / 'build/stock-darktable-check'
    top.mkdir(exist_ok=True)
    works = {name: Path(tempfile.mkdtemp(dir=top, prefix=f'{name}-')) for name in names}

    def one(name):
        run = enhance.Run(works[name])
        try:
            files = make(run, name)
        finally:
            run.stop()
        verify(cli, name, works[name], files)

    with ThreadPoolExecutor(2) as pool:
        for name, job in [(name, pool.submit(one, name)) for name in names]:
            try:
                job.result()
            except Exception as error:
                check(False, f'{name} ran to the end', repr(error))
    if not args.keep:
        shutil.rmtree(top)
    print('FAILED: ' + '; '.join(enhance.failures) if enhance.failures else 'all passed')
    return 1 if enhance.failures else 0


if __name__ == '__main__':
    sys.exit(main())
