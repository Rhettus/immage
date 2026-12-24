#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""A removal's preview must show the fill that saving it writes.

One disc is filled twice on the real engine, asked for at a preview's size and
at the photo's own, and the two are compared at the preview's size. The fill's
working size follows from the mask alone (lama_baseline_fill_edge), so they are
the same fill; before that a hole wider than a 512 px tile was gray at full size.

  python3 verify/lama-fill-match.py [--photo P] [--size 600] [--at .58,.82]
      [--engine build/bin/darktable-engine] [--keep DIR]

Needs build/ai-models/lama and ImageMagick. Run a JPEG and a Bayer RAW.
"""
import argparse, base64, importlib.util, shutil, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'verify'))
spec = importlib.util.spec_from_file_location('lama_apply_engine', ROOT / 'verify/lama-apply-engine.py')
lae = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lae)

EDGE = 1024
FULL = 100000   # more than any photo: its own size
LIMIT = 3.0   # mean levels of 255 inside the disc, beyond what the two render sizes differ by themselves


def pixels(path, size=None):
    resize = ['-resize', f'{size[0]}x{size[1]}!'] if size else []
    return subprocess.check_output(['magick', str(path), *resize, '-depth', '8', 'rgb:-'])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--photo', type=Path, default=ROOT / 'app/sample/stairs-to-mountain.jpg')
    ap.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    ap.add_argument('--size', type=int, default=600, help='the disc across, in pixels of the photo')
    ap.add_argument('--at', default='.58,.82')
    ap.add_argument('--keep', type=Path)
    a = ap.parse_args()
    cx, cy = map(float, a.at.split(','))
    work = Path(tempfile.mkdtemp(prefix='lama-fill-', dir=ROOT / 'build'))
    engine = None
    try:
        photo = work / a.photo.name
        shutil.copy(a.photo, photo)
        engine = lae.engine_session.Eng(a.engine, work / 'e', models=ROOT / 'build/ai-models')
        driver = lae.ApplyDriver(engine, work)
        imgid = engine.ok({'cmd': 'open', 'path': str(photo)})['imgid']

        def fill(mask, w, h, edge, name):
            engine.ok({'cmd': 'save'})
            engine.ok({'cmd': 'export_hold', 'job': driver.job, 'imgids': [imgid]})
            out = work / f'{name}.ppm'
            reply = driver.wait_final(engine.tagged_send_raw({
                'cmd': 'lama_remove', 'job': driver.job, 'imgid': imgid, 'rects': [], 'max_edge': edge,
                'out': str(out), 'mask': {'gray': base64.b64encode(mask).decode(), 'width': w, 'height': h}}), 600)
            driver.wait_final(engine.tagged_send_raw({'cmd': 'export_release', 'job': driver.job}), 60)
            driver.job += 1
            assert reply['ok'], reply
            return reply, out

        # nothing to remove: the photo's shape, and what the disc must change
        plain, before = fill(bytes(EDGE * EDGE), EDGE, EDGE, EDGE, 'before')
        w, h = plain['w'], plain['h']
        own, unfilled = fill(bytes(EDGE * EDGE), EDGE, EDGE, FULL, 'own')
        native = own['w'], own['h']
        r = a.size / 2 / max(native) * max(w, h)
        inside = [k for k in range(w * h) if (k % w + .5 - cx * w) ** 2 + (k // w + .5 - cy * h) ** 2 <= r * r]
        assert inside, 'the disc is on the photo'
        mask = bytearray(w * h)
        for k in inside:
            mask[k] = 255
        small, preview = fill(bytes(mask), w, h, EDGE, 'preview')
        full, saved = fill(bytes(mask), w, h, FULL, 'saved')
        base, one, two = pixels(before), pixels(preview), pixels(saved, (w, h))
        control = pixels(unfilled, (w, h))
        # the edge is feathered: compare what is wholly filled
        core = [k for k in inside if (k % w + .5 - cx * w) ** 2 + (k // w + .5 - cy * h) ** 2 <= (.85 * r) ** 2]
        mean = lambda p, q: sum(abs(p[3 * k + c] - q[3 * k + c]) for k in core for c in range(3)) / (3 * len(core))
        differ, changed, sizes = mean(one, two), mean(base, one), mean(base, control)
        print(f'{a.photo.name} {a.size}px: preview against saved {differ:.2f}, against the photo {changed:.2f}, '
              f'the photo itself at the two sizes {sizes:.2f}; '
              f'tiles {small["tiles"]} and {full["tiles"]}, '
              f'LaMa {small["infer_ms"] / 1000:.1f}s and {full["infer_ms"] / 1000:.1f}s')
        if a.keep:
            a.keep.mkdir(parents=True, exist_ok=True)
            side = int(2.6 * r)
            for name, path in (('before', before), ('preview', preview), ('saved', saved)):
                subprocess.run(['magick', str(path), '-resize', f'{w}x{h}!', '-crop',
                                f'{side}x{side}+{max(0, int(cx * w - side / 2))}+{max(0, int(cy * h - side / 2))}',
                                '+repage', '-resize', '300x300!', str(a.keep / f'{name}.png')], check=True)
        assert changed > 1, 'the disc is filled'
        assert small['tiles'] == full['tiles'], 'both run the same tiles'
        assert differ < sizes + LIMIT, f'the saved fill differs from its preview by {differ:.2f} levels'
        print('PASS')
    finally:
        if engine:
            engine.shutdown()
        shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    main()
