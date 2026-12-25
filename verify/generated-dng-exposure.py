#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""A DNG made from a raw opens as bright as the raw (headless).

A camera can hold exposure back to save highlights (Fujifilm DR200 and DR400,
Olympus Low Key, Nikon Active D-Lighting) and say so only in its maker notes.
darktable's exposure module puts it back, so every DNG Immage makes of the
camera's pixels must carry maker notes that still decode: AI denoise's
standalone DNG (ai_denoise), one of that linear DNG again, a panorama and an
HDR merge. Each is checked for the raw's highlight compensation, and, as it
opens, for the raw's brightness. A panorama must not take the aspect ratio set
on the camera (`framed`, shot at 16:9), nor one frame's lens data.

    cmake --build build --target darktable-engine immage-xtrans-dng-check
    python3 -I verify/generated-dng-exposure.py [--engine ENGINE] [--case NAME]

The photos are squares cut out of real raws (benchmarking/corpus), to be quick;
DR400, Low Key and Active D-Lighting are the exiv2 program's edits of the maker note. Needs
build/ai-models (rawdenoise-nind). One denoise at a time.
"""
import argparse
import importlib.util
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('background', ROOT / 'verify/background-priority.py')
background = importlib.util.module_from_spec(spec)
spec.loader.exec_module(background)
CUTTER = ROOT / 'build/bin/immage-xtrans-dng-check'
MODELS = ROOT / 'build/ai-models'
CORPUS = ROOT / 'benchmarking/corpus'
SQUARE = 900
LIMIT = 0.05  # of the raw's mean 8-bit level; 1 EV is about a third

# name: the raw, a maker note edit, the compensation in EV
CASES = {
    'dr200': ('xtrans/xt5-crop.RAF', None, 1.0),
    'dr400': ('xtrans/xt5-crop.RAF', 'set Exif.Fujifilm.AutoDynamicRange 400', 2.0),
    'dr100': ('xtrans/xt5-lossless.RAF', None, 0.0),
    'lowkey': ('P9302114.ORF', 'set Exif.OlympusCs.Gradation SShort -1 -1 1 0', 0.66),
    'nikon': ('nikon/d750.NEF', 'set Exif.Nikon3.ActiveDLighting Short 7', 1.0),
    'framed': ('P6060404.ORF', None, 0.0),
}
failures = []


def check(ok, what):
    print(f'  {"ok  " if ok else "FAIL"} {what}', flush=True)
    if not ok:
        failures.append(what)


class Photos:
    def __init__(self, engine, work):
        self.work = work
        self.engine = background.Engine(engine, work, models=MODELS)

    def ok(self, request, timeout=300):
        self.engine.send(request)
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            reply = self.engine.pump(1)
            if reply is not None:
                assert reply.get('ok'), (request, reply)
                return reply
        raise AssertionError(f'timeout: {request}')

    def look(self, path):
        """The photo as it opens: its id, compensation and mean level."""
        imgid = self.ok({'cmd': 'open', 'path': str(path)})['imgid']
        name = next(m['name'] for m in self.ok({'cmd': 'instances'})['instances']
                    if m['op'] == 'exposure' and m['priority'] == 0)
        bias = self.ok({'cmd': 'exposure_info', 'imgid': imgid, 'priority': 0, 'name': name})['highlight_bias']
        # as the app starts a raw: the module on, at its own defaults
        self.ok({'cmd': 'set', 'op': 'exposure', 'params': {}, 'enabled': True})
        self.ok({'cmd': 'save'})
        self.ok({'cmd': 'close'})
        jpeg = self.work / f'{path.stem}-look.jpg'
        self.ok({'cmd': 'export', 'imgid': imgid, 'out': str(jpeg), 'format': 'jpeg', 'quality': 100, 'long_edge': 512})
        shown = self.ok({'cmd': 'import', 'files': [str(jpeg)]})['images'][0]['imgid']
        out = self.work / 'look.rgba'
        size = self.ok({'cmd': 'thumb', 'imgid': shown, 'size': 512, 'prefer_source': True, 'out': str(out)})
        data = out.read_bytes()
        self.shape = size['width'] / size['height']
        return imgid, bias, sum(sum(data[c::4]) for c in range(3)) / (len(data) // 4 * 3)


def lens_data(path):
    tags = subprocess.run(['exiv2', '-q', '-Pk', str(path)], capture_output=True, text=True, timeout=60).stdout
    return [t for t in tags.split() if re.fullmatch(
        r'Exif\.(Fujifilm\.(GeometricDistortion|ChromaticAberration|Vignetting)Params|OlympusIp\.0x150[ac])', t)]


def run(name, engine, work):
    source, edit, ev = CASES[name]
    print(f'{name}: {source}', flush=True)
    folder = work / name
    folder.mkdir()
    raw = folder / 'raw.dng'
    done = subprocess.run([str(CUTTER), str(folder / 'cut'), str(CORPUS / source), str(raw), '--write-only',
                           '--cut', '1800', '1200', str(SQUARE)], capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stdout + done.stderr
    if edit:
        done = subprocess.run(['exiv2', f'-M{edit}', str(raw)], capture_output=True, text=True, timeout=60)
        assert done.returncode == 0, done.stderr
    copy = folder / 'copy.dng'
    shutil.copy(raw, copy)
    photos = Photos(engine, folder)
    try:
        imgid, bias, level = photos.look(raw)
        check(abs(bias - ev) < 0.01, f'the raw is compensated {ev} EV [{bias:.2f}], level {level:.1f}')
        wide = photos.shape > 1.2
        check(wide == (name == 'framed'), f'the raw opens {"at 16:9" if name == "framed" else "square"} [{photos.shape:.2f}]')
        if source.endswith('.RAF'):
            check(bool(lens_data(raw)), 'the raw has lens data')
        other = photos.look(copy)[0]

        def same(what, path):
            got, its_bias, its_level = photos.look(Path(path))
            check(abs(its_bias - bias) < 0.01, f'{what}: the same compensation [{its_bias:.2f}]')
            if what == 'pano_merge':
                check(photos.shape < 1.2, f'{what}: the whole panorama is shown [{photos.shape:.2f}]')
                check(not lens_data(path), f'{what}: no lens data of one frame {lens_data(path)}')
            # framed differently, so not the same picture
            if not wide or what != 'pano_merge':
                check(abs(its_level / level - 1) < LIMIT, f'{what}: as bright as the raw [{its_level:.1f}]')
            return got

        denoised = same('denoised', photos.ok({'cmd': 'ai_denoise', 'imgid': imgid, 'strength': 1.0})['path'])
        same('denoised again', photos.ok({'cmd': 'ai_denoise', 'imgid': denoised, 'strength': 1.0})['path'])
        merges = ['hdr_merge'] + (['pano_merge'] if photos.ok({'cmd': 'version'}).get('pano') else [])
        for merge in merges:
            same(merge, photos.ok({'cmd': merge, 'imgids': [imgid, other], 'projection': 'perspective',
                                   'crop': True, 'align': False})['path'])
    finally:
        photos.engine.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    parser.add_argument('--case', choices=CASES, action='append')
    args = parser.parse_args()
    if not shutil.which('exiv2'):
        sys.exit('missing the exiv2 program')
    for needed in (args.engine, CUTTER, MODELS / 'rawdenoise-nind'):
        if not needed.exists():
            sys.exit(f'missing {needed}')
    with tempfile.TemporaryDirectory(dir=ROOT / 'build', prefix='generated-dng-') as work:
        for name in args.case or CASES:
            run(name, args.engine, Path(work))
    print(f'{len(failures)} failed')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
