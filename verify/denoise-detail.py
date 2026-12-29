#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless tests of AI Denoise's Detail and of the dialog's preview
(engine/ai.c, engine/enhance.c) on the real engine.

    cmake --build build --target darktable-engine immage-xtrans-dng-check
    python3 -I verify/denoise-detail.py [GROUP ...] [--release ENGINE]

Groups: preview (a Bayer raw: three renders, the piece kept for another
edit, Color noise and a Masking slider's mask),
xtrans (the same for X-Trans), jpeg (in place only; needs the denoise-nind
model, else skipped), dng (Detail in the shared DNG and its recipe; with
--release, a DNG without Detail has the pixels an older engine writes), base
and basext (the preview of a shared DNG, from its base, with its removals), fills and
fillsxt (the preview in place of a photo with a removal in place).
No group given runs them one by one. No GUI.
"""
import argparse
import array
from pathlib import Path
import shutil
import struct
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
inplace = __import__('aidenoise-inplace')
removals = __import__('removal-inplace')
apply = inplace.apply
check = apply.check


def mean(a, b):
    return sum(abs(x - y) for x, y in zip(a, b)) / len(a)


def rough(a, w, h):
    """Mean step between neighbors: noise and texture."""
    return sum(abs(a[3 * (y * w + x) + 1] - a[3 * (y * w + x + 1) + 1])
               for y in range(h) for x in range(w - 1)) / (h * (w - 1))


def piece(run, imgid, **kw):
    out = run.work / 'piece'
    start = time.monotonic()
    got = run.ok({'cmd': 'ai_denoise_preview', 'imgid': imgid, 'u': 0.5, 'v': 0.5, 'size': 256, 'out': str(out), **kw})
    took = time.monotonic() - start
    data = array.array('f', out.read_bytes())
    n = got['width'] * got['height'] * 3
    assert len(data) == 3 * n, (len(data), n)
    return [data[k * n:(k + 1) * n] for k in range(3)], got, took


def previews(run, photo, label, modes):
    imgid = run.open(photo)['imgid']
    run.ok({'cmd': 'save'})
    for mode in modes:
        name = f"{label}, {'in place' if mode else 'DNG'}"
        (before, after, rich), got, first = piece(run, imgid, inplace=mode)
        w, h = got['width'], got['height']
        a, b, c = (rough(x, w, h) for x in (before, after, rich))
        check(b < a, f'{name}: the denoised piece is smoother', f'{a:.5f} {b:.5f}')
        # not by roughness: a mosaic's texture is averaged over 3x3, which can smooth a little (_cfa_texture)
        near, far = mean(before, rich), mean(before, after)
        check(0 < near < far, f'{name}: Detail brings it nearer to the photo', f'{near:.5f} {far:.5f}')
        check(c < a, f'{name}: and gives back less than all', f'{c:.5f} {a:.5f}')
        check(0 < got['rect_w'] <= 1 and 0 < got['rect_h'] <= 1, f'{name}: its place', got)
        items = run.ok({'cmd': 'history'})['items']
        (_, sharp, _), _, again = piece(run, imgid, inplace=mode, edits=[
            {'op': 'sharpen', 'params': {'radius': 2.0, 'amount': 1.5, 'threshold': 0.5}, 'enabled': True}])
        check(run.ok({'cmd': 'history'})['items'] == items, f'{name}: and the photo keeps its edit')
        (_, other, _), _, _ = piece(run, imgid, inplace=mode, edits=[
            {'op': 'diffuse', 'instance': 'sharpen', 'enabled': True,
             'params': {'iterations': 3, 'radius': 3, 'first': -0.25, 'second': 0.125, 'third': -0.25, 'fourth': 0.125,
                        'regularization': 2.94, 'blend.details': 0.0}}])
        check(other != after, f'{name}: a named instance shows too')
        (_, same, _), _, _ = piece(run, imgid, inplace=mode)
        check(same == after, f'{name}: nothing of it is left in the next preview', f'{mean(same, after):.6f}')
        check(rough(sharp, w, h) > b, f'{name}: Sharpening shows', f'{rough(sharp, w, h):.5f} {b:.5f}')
        print(f'       first {first:.2f} s, with another edit {again:.2f} s', flush=True)
        color_noise(run, imgid, name, mode, after, w, h)
        masking(run, imgid, label, name, mode, w, h, items)
    run.ok({'cmd': 'close'})


def color_noise(run, imgid, name, mode, after, w, h):
    """The dialog's Color noise (manifest.ts, COLOR_NOISE): its opacity is a real amount."""
    def at(v):
        flat = {f'y[4][{k}]': 0.0 for k in range(7)} | {f'y[5][{k}]': 0.5 * 2 ** 0.5 for k in range(7)}
        return piece(run, imgid, inplace=mode, edits=[
            {'op': 'denoiseprofile', 'instance': 'color', 'enabled': v > 0,
             'params': {'strength': 1.0, **flat, 'blend.opacity': v or 100}}])[0][1]
    off, half, full = at(0), at(50), at(100)
    check(mean(off, after) < 1e-6, f'{name}: Color noise 0 changes nothing', mean(off, after))
    a, b = mean(half, after), mean(full, after)
    check(0 < a < b, f'{name}: Color noise 50 does less than 100', f'{a:.6f} {b:.6f}')
    check(0.35 < a / b < 0.65, f'{name}: about half of it', f'{a / b:.3f}')


def masking(run, imgid, label, name, mode, w, h, items):
    """The mask of a Masking slider in the dialog, for both sharpening tools."""
    def ask(op, instance, params, enabled=True):
        edit = {'op': op, 'params': params, 'enabled': enabled, **({'instance': instance} if instance else {})}
        got = run.ask({'cmd': 'ai_denoise_preview', 'imgid': imgid, 'u': 0.5, 'v': 0.5, 'size': 256, 'inplace': mode,
                       'out': str(run.work / 'mask'), 'edits': [edit], 'mask': f'{op}#{instance}' if instance else op})
        if not got['ok']:
            return got['error']
        data = array.array('f', (run.work / 'mask').read_bytes())
        check((got['width'], got['height']) == (w, h), f'{name}: the mask of {op} lies on the piece', got)
        return data[:3 * w * h]
    for op, instance, params in (
            ('sharpen', None, {'radius': 2.0, 'amount': 0.8, 'threshold': 0.5}),
            ('diffuse', 'sharpen', {'iterations': 3, 'radius': 3, 'first': -0.25, 'second': 0.125, 'third': -0.25,
                                    'fourth': 0.125, 'regularization': 2.94})):
        low = ask(op, instance, {**params, 'blend.details': 0.1})
        if isinstance(low, str):
            check('denoise_mask_unsupported' in low, f'{name}: no mask here, and it says so', low)
            return
        high = ask(op, instance, {**params, 'blend.details': 0.6})
        if label == 'JPEG':
            # darktable makes the detail mask of a raw only, and the dialog has no Masking on others
            check(min(low) == min(high) == 1, f'{name}: {op} has no detail mask on a JPEG')
            continue
        check(max(low) - min(low) > 0.2, f'{name}: {op} is masked by the detail', f'{min(low):.3f} {max(low):.3f}')
        check(sum(high) < sum(low), f'{name}: more {op} Masking leaves less', f'{sum(low) / len(low):.3f} {sum(high) / len(high):.3f}')
        check(all(0 <= x <= 1 for x in low), f'{name}: {op} mask in range')
        check(min(ask(op, instance, {**params, 'blend.details': 0.0})) == 1, f'{name}: all of {op} without Masking')
        check(max(ask(op, instance, params, False)) == 0, f'{name}: none of {op} when off')
    check(run.ok({'cmd': 'history'})['items'] == items, f'{name}: and the mask leaves the edit alone')


def preview(run):
    previews(run, run.copy(apply.CR2), 'Bayer', (False, True))


def xtrans(run):
    apply.XTRANS = 'cut'
    try:
        cut = run.photos / 'xt.dng'
        shutil.copyfile(apply.xtrans_source(), cut)
        previews(run, cut, 'X-Trans', (False, True))
    finally:
        apply.XTRANS = None


def jpeg(run):
    if not (apply.MODELS / 'denoise-nind').is_dir():
        print('  SKIP jpeg: build/ai-models has no denoise-nind')
        return
    previews(run, run.copy(apply.JPEG), 'JPEG', (True,))


def shared(run, name, detail, strength=1.0):
    photo = run.copy(apply.CR2, name)
    imgid = run.open(photo)['imgid']
    run.ok({'cmd': 'save'})
    run.ok({'cmd': 'close'})
    extra = {} if detail is None else {'detail': detail}
    target = inplace.target_of(photo)
    send = run.tagged

    def tagged(request, **kw):
        return send({**request, **extra} if request['cmd'] == 'enhance_apply' else request, **kw)
    run.tagged = tagged
    try:
        reply = run.enhance(imgid, target, denoise=strength)
    finally:
        run.tagged = send
    assert reply['ok'], reply
    return target, run.cfa(target)


def pixels(cfa):
    return cfa[-1] if isinstance(cfa, tuple) else cfa


def dng(run):
    plain, a = shared(run, 'plain.CR2', None)
    check('detail' not in apply.recipe_of(plain)['denoise'], 'no Detail, none in the recipe')
    rich, b = shared(run, 'rich.CR2', 0.5)
    check(apply.recipe_of(rich)['denoise'].get('detail') == 0.5, 'Detail is in the recipe')
    check(run.tagged({'cmd': 'enhance_recipe', 'path': str(rich)})['detail'] == 0.5, 'and in the reply')
    check(pixels(a) != pixels(b), 'Detail changes the pixels')
    if inplace.RELEASE:
        work = Path(tempfile.mkdtemp(dir=run.work, prefix='old-'))
        old = inplace.Run(work, inplace.RELEASE)
        try:
            check(pixels(shared(old, 'plain.CR2', None)[1]) == pixels(a), 'no Detail: the pixels of the older engine')
        finally:
            old.stop()


def based(run, photo, label):
    """The preview of a shared DNG starts from its base: the raw's own."""
    imgid = run.open(photo)['imgid']
    run.ok({'cmd': 'save'})
    raw, at, _ = piece(run, imgid)
    w, h = at['width'], at['height']
    run.ok({'cmd': 'close'})
    target = inplace.target_of(photo)
    reply = run.enhance(imgid, target, denoise=1.0)
    assert reply['ok'], reply
    shared = run.open(target)['imgid']
    run.ok({'cmd': 'save'})
    got, _, took = piece(run, shared)
    for k, name in enumerate(('as it is', 'denoised', 'with Detail')):
        check(mean(got[k], raw[k]) < 0.1 * mean(raw[0], raw[1]), f'{label}, its DNG: the piece {name} is the raw\'s',
              f'{mean(got[k], raw[k]):.6f} of {mean(raw[0], raw[1]):.6f}')
    sharp, _, _ = piece(run, shared, edits=[
        {'op': 'sharpen', 'params': {'radius': 2.0, 'amount': 1.5, 'threshold': 0.5}, 'enabled': True}])
    check(rough(sharp[1], w, h) > rough(got[1], w, h), f'{label}, its DNG: Sharpening shows')
    run.ok({'cmd': 'close'})
    before = target.read_bytes()
    reply = run.enhance(shared, target, rects=[[0.495, 0.495, 0.01, 0.01]])
    assert reply['ok'], reply
    check(target.read_bytes() != before, f'{label}, its DNG: an area is removed')
    run.open(target)
    gone, _, _ = piece(run, shared)
    for k, name in enumerate(('as it is', 'denoised', 'with Detail')):
        check(mean(gone[k], got[k]) > 0, f'{label}, its DNG: the removal is in the piece {name}',
              f'{mean(gone[k], got[k]):.6f}')
    edge = 3 * w * 4
    check(mean(gone[0][:edge], got[0][:edge]) < 1e-6, f'{label}, its DNG: and the rest is as it was', f"{mean(gone[0][:edge], got[0][:edge]):.8f}")
    print(f'       first {took:.2f} s', flush=True)
    run.ok({'cmd': 'close'})
    photo.rename(photo.with_name('away' + photo.suffix))
    reply = run.ask({'cmd': 'ai_denoise_preview', 'imgid': shared, 'u': 0.5, 'v': 0.5, 'size': 256,
                     'out': str(run.work / 'piece')})
    check(not reply['ok'] and 'enhance_base_missing' in reply['error'], f'{label}, its DNG: no base, no preview', reply)


def base(run):
    based(run, run.copy(apply.CR2), 'Bayer')


def basext(run):
    apply.XTRANS = 'cut'
    try:
        cut = run.photos / 'xt.dng'
        shutil.copyfile(apply.xtrans_source(), cut)
        based(run, cut, 'X-Trans')
    finally:
        apply.XTRANS = None


def middle(a, w, h, half=40):
    return [a[3 * (y * w + x) + c] for y in range(h // 2 - half, h // 2 + half)
            for x in range(w // 2 - half, w // 2 + half) for c in range(3)]


def filled(run, photo, label):
    """A removal in place is in the piece, and denoised with it."""
    imgid = run.open(photo)['imgid']
    run.ok({'cmd': 'save'})
    plain, _, _ = piece(run, imgid, inplace=True)
    run.ok({'cmd': 'close'})
    removals.Run.add(run, photo, [[0.44, 0.44, 0.12, 0.12]])
    run.open(photo)
    (before, after, _), got, _ = piece(run, imgid, inplace=True)
    w, h = got['width'], got['height']
    check(mean(before, plain[0]) > 0.001, f'{label}: the removal is in the piece', f'{mean(before, plain[0]):.5f}')
    # a fill put back over the denoise would be the same in both
    here, all_of_it = mean(middle(before, w, h), middle(after, w, h)), mean(before, after)
    check(here > 0.4 * all_of_it, f'{label}: its fill is denoised too', f'{here:.5f} {all_of_it:.5f}')
    print(f'       changed by {here:.5f} in the fill, {all_of_it:.5f} in all', flush=True)
    run.ok({'cmd': 'close'})


def fills(run):
    filled(run, run.copy(apply.CR2), 'Bayer, a removal in place')


def fillsxt(run):
    apply.XTRANS = 'cut'
    try:
        cut = run.photos / 'xt.dng'
        shutil.copyfile(apply.xtrans_source(), cut)
        filled(run, cut, 'X-Trans, a removal in place')
    finally:
        apply.XTRANS = None


GROUPS = {f.__name__: f for f in (preview, xtrans, jpeg, dng, base, basext, fills, fillsxt)}

if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('groups', nargs='*')
    p.add_argument('--release', type=Path)
    args = p.parse_args()
    inplace.RELEASE = args.release
    folder = apply.ROOT / 'build/denoise-detail'
    folder.mkdir(parents=True, exist_ok=True)
    for name in args.groups or GROUPS:
        work = Path(tempfile.mkdtemp(dir=folder, prefix=f'{name}-'))
        print(name, flush=True)
        run = removals.Run(work)
        try:
            GROUPS[name](run)
        finally:
            run.stop()
        shutil.rmtree(work, ignore_errors=True)
    print('FAILED: ' + ', '.join(apply.failures) if apply.failures else 'all ok')
    sys.exit(bool(apply.failures))
