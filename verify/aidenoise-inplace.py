#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless tests of AI Denoise in place (engine/ai.c, engine/aidenoise) and of
what it must leave alone: the shared DNG, and generative removal.

    cmake --build build --target darktable-engine
    python3 -I verify/aidenoise-inplace.py [GROUP ...] [--release ENGINE] [--keep]

Groups: preview (a removal's preview with the edit on), double (a denoised DNG
from a photo with the edit on), removal (a removal's DNG keeps the edit), grain
(a filled area is as grainy as the photo around it, not denoised, in a denoised
DNG and denoised in place), stop,
missing (the module did not load), planes (the cache folder), open (the plane of
the open photo, Amount and Detail), parity (needs --release: the DNGs of an engine from before the
in-place edit, compared sample by sample). No group given runs them all.

Needs build/ai-models (rawdenoise-nind, lama), benchmarking/corpus and libraw's
unprocessed_raw. Work files go under build/aidenoise-inplace/. No GUI.
"""
import argparse
import itertools
import os
from pathlib import Path
import shutil
import struct
import sys
import tempfile
import threading
import time
import traceback

sys.path.insert(0, str(Path(__file__).resolve().parent))
apply = __import__('enhance-apply')
ROOT, CR2, JPEG = apply.ROOT, apply.CR2, apply.JPEG
check, target_of, mean_difference = apply.check, apply.target_of, apply.mean_difference
RECT = [[0.45, 0.45, 0.08, 0.08]]
RELEASE = None


class Run(apply.Run):
    def __init__(self, work, engine=None):
        self.binary = engine
        super().__init__(work)

    def start(self):
        state = Path(tempfile.mkdtemp(dir=self.work, prefix='engine-'))
        self.engine = apply.background.Engine(self.binary or apply.ENGINE, state, models=apply.MODELS)

    def denoise(self, path, amount=100, on=True, detail=0):
        """The photo with the edit in place on (or off), saved; its imgid."""
        opened = self.open(path)
        self.ok({'cmd': 'set', 'op': 'aidenoise', 'params': {'amount': amount, 'detail': detail}, 'enabled': on})
        self.ok({'cmd': 'save'})
        self.ok({'cmd': 'close'})
        return opened['imgid']

    def prepare(self, imgid, **kw):
        tag = self.engine.tagged_send({'cmd': 'aidenoise_prepare', 'imgid': imgid})
        accepted = self.reply()
        if not accepted['ok']:
            return accepted
        return self.wait(tag, **kw)

    def legacy(self, imgid, strength):
        tag = self.engine.tagged_send({'cmd': 'ai_denoise', 'imgid': imgid, 'strength': strength})
        accepted = self.reply()
        return self.wait(tag) if accepted['ok'] else accepted

    def reply(self, timeout=60):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            got = self.engine.pump(1)
            if got is not None:
                return got
        raise AssertionError('no reply')

    def wait(self, tag, on_progress=None, timeout=900):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            assert self.engine.pump(0.05) is None
            for line in self.engine.drain_progress():
                if on_progress and line.get('tag') == tag:
                    on_progress(line)
            got = self.engine.tagged.get(tag)
            if got and not got[1].get('progress'):
                return self.engine.tagged.pop(tag)[1]
        raise AssertionError(f'no reply to tag {tag}')

    def state(self, imgid):
        return self.ok({'cmd': 'aidenoise_status', 'imgids': [imgid]})['photos'][0]

    def planes(self):
        return sorted((self.engine.log_path.parent / 'cache/aidenoise').glob('*'))

    def removal_preview(self, imgid, rects, name):
        self.job += 1
        self.ok({'cmd': 'export_hold', 'job': self.job, 'imgids': [imgid]})
        out = self.work / f'{name}.ppm'
        reply = self.tagged({'cmd': 'lama_remove', 'job': self.job, 'imgid': imgid, 'rects': rects,
                             'max_edge': 1024, 'out': str(out)})
        self.tagged({'cmd': 'export_release', 'job': self.job})
        assert reply['ok'], reply
        magic, size, most, body = out.read_bytes().split(b'\n', 3)
        w, h = map(int, size.split())
        return w, h, body

    def edit_of(self, path):
        """The photo's aidenoise history: None without one, else on or off."""
        self.open(path)
        items = self.ok({'cmd': 'history'})['items']
        self.ok({'cmd': 'close'})
        mine = [i for i in items if i['op'] == 'aidenoise']
        return bool(mine[-1]['enabled']) if mine else None


def inside(w, h, rect):
    """Offsets of the samples well inside the rect."""
    x, y, rw, rh = rect
    return [3 * (r * w + c) + k
            for r in range(int((y + .25 * rh) * h), int((y + .75 * rh) * h))
            for c in range(int((x + .25 * rw) * w), int((x + .75 * rw) * w)) for k in range(3)]


def region(a, b, where):
    return sum(abs(a[k] - b[k]) for k in where) / len(where)


def preview(run, name=CR2, label='raw'):
    """The object must stay removed in the preview of a photo denoised in place."""
    photo = run.copy(name)
    imgid = run.open(photo)['imgid']
    run.ok({'cmd': 'close'})
    w, h, before = run.removal_preview(imgid, [[0, 0, 0.001, 0.001]], 'before')
    # the busiest of a few places, so that a removal there is plain to see
    best = max(([x, y, .08, .08] for x in (.2, .35, .5, .65) for y in (.3, .5, .7)),
               key=lambda r: spread(before, inside(w, h, r)))
    where = inside(w, h, best)
    _, _, plain = run.removal_preview(imgid, [best], 'plain')
    run.denoise(photo)
    reply = run.prepare(imgid)
    assert reply['ok'], reply
    _, _, denoised = run.removal_preview(imgid, [best], 'denoised')
    changed, left = region(before, plain, where), region(plain, denoised, where)
    check(changed > 2, f'{label}: the removal shows without the edit', f'{changed:.2f}')
    check(left < changed / 3, f'{label}: and with the edit on, the object stays removed',
          f'changed {changed:.2f}, with the edit {left:.2f} away from it')


def spread(data, where):
    values = [data[k] for k in where]
    mean = sum(values) / len(values)
    return sum(abs(v - mean) for v in values)


def double(run):
    """A DNG that is itself denoised must not be denoised again."""
    plain, edited = run.copy(CR2, 'plain.CR2'), run.copy(CR2, 'edited.CR2')
    a, b = run.edit(plain), run.edit(edited)
    run.denoise(edited)
    assert run.prepare(b)['ok']
    for source, imgid in ((plain, a), (edited, b)):
        reply = run.enhance(imgid, target_of(source), denoise=1.0)
        assert reply['ok'], reply
    check(run.edit_of(edited) is True, 'the raw keeps its edit in place')
    check(run.edit_of(target_of(edited)) in (None, False), 'the denoised DNG has it off')
    dng = run.open(target_of(edited))['imgid']
    run.ok({'cmd': 'close'})
    check(not run.state(dng)['enabled'], 'and asks for no denoise of its own')
    # with a plane there for the edit to take, were it on
    assert run.prepare(dng)['ok']
    one, two = run.rgba(target_of(plain))[0], run.rgba(target_of(edited))[0]
    check(one == two, 'it renders as the DNG of a photo without the edit', f'{mean_difference(one, two):.3f}')
    xmp = Path(f'{target_of(edited)}.xmp').read_text()
    check('exposure' in xmp, 'the rest of the edit is in its sidecar')
    # an amount added later to a DNG that has the edit
    late = run.copy(CR2, 'late.CR2')
    c = run.edit(late)
    run.denoise(late)
    reply = run.enhance(c, target_of(late), rects=RECT)
    assert reply['ok'], reply
    check(run.edit_of(target_of(late)) is True, 'a DNG with a removal only keeps the edit on')
    reply = run.enhance(c, target_of(late), denoise=1.0)
    assert reply['ok'], reply
    check(run.edit_of(target_of(late)) is False, 'denoised afterwards, its edit goes off')
    # the DNG beside the raw that the older command writes
    reply = run.legacy(b, 1.0)
    if check(reply['ok'], 'ai_denoise writes its DNG', reply.get('error')):
        check(run.edit_of(Path(reply['path'])) in (None, False), 'which has the edit off too')


def removal(run):
    """A removal's DNG from a photo denoised in place is denoised in place."""
    photo = run.copy(CR2)
    imgid = run.edit(photo)
    run.denoise(photo)
    assert run.prepare(imgid)['ok']
    reply = run.enhance(imgid, target_of(photo), rects=RECT)
    assert reply['ok'], reply
    dng = reply['imgid']
    state = run.state(dng)
    check(state['enabled'] and state['state'] == 'missing', 'the DNG has the edit, and no plane yet', state)
    off = run.rgba(target_of(photo))[0]
    got = run.prepare(dng)
    check(got['ok'], 'its plane is prepared', got.get('error'))
    on = run.rgba(target_of(photo))[0]
    check(off != on, 'and shows')
    check(run.state(imgid)['state'] == 'ready', "the raw's own plane stays")


def grain(run):
    """The fill of a removal copies the photo's grain. Whichever way the photo is
    denoised, that grain must go with the rest of it: no noisy or flat patch."""
    side, names = .06, itertools.count()

    def pixels(path):
        """The photo at its own size, and its width and height."""
        opened, out = run.open(path), run.work / f'grain-{next(names)}.rgba'  # the engine keeps its last file open
        got = run.ok({'cmd': 'render', 'width': opened['width'], 'height': opened['height'], 'rgba': str(out)})
        run.ok({'cmd': 'close'})
        data = out.read_bytes()
        assert len(data) == got['width'] * got['height'] * 4, got
        return data, got['width'], got['height']

    def fine(image, x0, x1, y0, y1):
        """Mean size of the green channel's finest detail in a box (fractions)."""
        data, w, h = image
        total = count = 0
        for y in range(int(y0 * h), int(y1 * h), 3):
            row = data[4 * w * y + 1:4 * w * (y + 1):4]
            for x in range(int(x0 * w), int(x1 * w)):
                total += abs(2 * row[x] - row[x - 2] - row[x + 2])
                count += 1
        return total / count

    def compare(path, x, y):
        image = pixels(path)
        fill = fine(image, x + .25 * side, x + .75 * side, y + .25 * side, y + .75 * side)
        around = [fine(image, a, a + side / 2, y + .25 * side, y + .75 * side) for a in (x - .75 * side, x + 1.25 * side)]
        return fill, sum(around) / 2

    photo = run.copy(CR2)
    imgid = run.edit(photo)
    plain = pixels(photo)
    # the calmest of a few places, where the detail is the photo's noise
    x, y = min(((x, y) for x in (.12, .3, .48, .66, .84) for y in (.12, .3, .48, .66, .84)),
               key=lambda p: fine(plain, p[0] - side, p[0] + 2 * side, p[1], p[1] + side))
    rect = [[x, y, side, side]]

    def alike(path, what):
        fill, around = compare(path, x, y)
        check(.6 * around - .2 <= fill <= 1.5 * around + .2, f'{what}: the fill is as grainy as the photo around it',
              f'fill {fill:.2f}, around {around:.2f}')
        print(f'       {what}: fill {fill:.2f}, around {around:.2f}', flush=True)
        return around

    target = target_of(photo)
    reply = run.enhance(imgid, target, rects=rect)
    assert reply['ok'], reply
    noisy = alike(target, 'not denoised')
    run.denoise(target)
    got = run.prepare(reply['imgid'])
    assert got['ok'], got
    check(alike(target, 'denoised in place') < noisy, 'and the photo is denoised in place')
    run.denoise(target, on=False)
    reply = run.enhance(reply['imgid'], target, denoise=1.0)
    assert reply['ok'], reply
    check(alike(target, 'denoised DNG') < noisy, 'and the DNG is denoised')


def stop(run):
    """Stop ends the model within a few tiles, and only its own job."""
    photo = run.copy('P9302109.ORF')
    imgid = run.denoise(photo)
    for when in ('at once', 'midway'):
        tag = run.engine.tagged_send({'cmd': 'aidenoise_prepare', 'imgid': imgid})
        assert run.reply()['ok']
        if when == 'midway':
            seen = []
            end = time.monotonic() + 300
            while not seen and time.monotonic() < end:
                assert run.engine.pump(0.05) is None
                seen = [p for p in run.engine.drain_progress() if p.get('done', 0) > 0.02]
            assert seen, 'no progress'
            other = run.ok({'cmd': 'aidenoise_cancel', 'tag': tag + 1000})
            check(not other['cancelled'], 'a cancel for another job does nothing')
        started = time.monotonic()
        got = run.ok({'cmd': 'aidenoise_cancel', 'tag': tag})
        check(got['cancelled'], f'{when}: the cancel is taken')
        reply = run.wait(tag)
        took = time.monotonic() - started
        check(not reply['ok'] and 'cancelled' in reply['error'], f'{when}: the job says it was cancelled', reply)
        check(took < 15, f'{when}: and ended soon', f'{took:.1f} s')
        check(run.state(imgid)['state'] == 'missing', f'{when}: no plane is left')
    check(not [p for p in run.planes() if p.name.endswith('.part')], 'no partial file is left')
    run.preview_works(imgid, 'after a stop')
    reply = run.prepare(imgid)
    check(reply['ok'], 'the photo is prepared when asked again', reply.get('error'))


def missing(run):
    """The module gone: photos without the edit work, those with it are kept."""
    mine, plain = run.copy(CR2, 'mine.CR2'), run.copy(CR2, 'plain.CR2')
    run.denoise(mine)
    run.edit(plain)
    kept = Path(f'{mine}.xmp').read_bytes()
    assert b'aidenoise' in kept
    run.stop()
    # an engine with every plugin but Immage's own
    home = run.work / 'install'
    for sub in ('bin', 'lib/darktable/plugins'):
        (home / sub).mkdir(parents=True)
    build = apply.ENGINE.resolve().parent.parent
    for entry in (build / 'bin').iterdir():
        if entry.name != 'darktable-engine':
            os.symlink(entry, home / 'bin' / entry.name)
    shutil.copy2(apply.ENGINE, home / 'bin/darktable-engine')
    for entry in (build / 'lib/darktable').iterdir():
        if entry.name != 'plugins':
            os.symlink(entry, home / 'lib/darktable' / entry.name)
    for entry in (build / 'lib/darktable/plugins').iterdir():
        if entry.name != 'immage':
            os.symlink(entry, home / 'lib/darktable/plugins' / entry.name)
    if (build / 'share').exists():
        os.symlink(build / 'share', home / 'share')
    was = apply.ENGINE
    apply.ENGINE = home / 'bin/darktable-engine'
    try:
        run.start()
        got = run.ask({'cmd': 'open', 'path': str(plain)})
        check('AI Denoise renders nothing' in log_of(run), 'the module did not load')
        if check(got['ok'], 'a photo without the edit opens', got.get('error')):
            run.ok({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': 0.7}, 'enabled': True})
            run.ok({'cmd': 'save'})
            run.ok({'cmd': 'close'})
        got = run.ask({'cmd': 'open', 'path': str(mine)})
        check(not got['ok'] and 'AI Denoise' in got['error'], 'a photo with it does not', got)
        listed = run.ok({'cmd': 'folder', 'path': str(run.photos)})
        found = [i for i in listed.get('images', []) if i['filename'] == 'mine.CR2']
        if found:
            imgid = found[0]['imgid']
            thumb = run.tagged({'cmd': 'thumb', 'imgid': imgid, 'size': 256, 'out': str(run.work / 't.rgba')})
            check(not thumb['ok'], 'nor is its thumbnail rendered without the denoise', thumb)
            out = run.work / 'out.jpg'
            run.job += 1
            run.ok({'cmd': 'export_hold', 'job': run.job, 'imgids': [imgid]})
            export = run.tagged({'cmd': 'export', 'job': run.job, 'imgid': imgid, 'out': str(out), 'format': 'jpeg'})
            check(not export['ok'] and not out.exists(), 'nor exported', export)
        check(Path(f'{mine}.xmp').read_bytes() == kept, 'its sidecar is as it was')
        run.stop()
    finally:
        apply.ENGINE = was
    run.start()
    check(run.edit_of(mine) is True, 'with the module back, the edit is there')


def log_of(run):
    run.engine.log.flush()
    return run.engine.log_path.read_text(errors='replace')


def planes(run):
    """The cache folder: a damaged file is no plane, the limit, last use."""
    one, two = run.copy(CR2, 'one.CR2'), run.copy(CR2, 'two.CR2')
    a, b = run.denoise(one), run.denoise(two)
    assert run.prepare(a)['ok']
    first = run.planes()[0]
    good = first.read_bytes()
    clean = run.rgba(one)[0]
    # sizes whose product wraps around 64 bits: 3 * 2^31 * 2^31 * 2 = 0 mod 2^64
    for what, size in (('huge', (0x40000000, 0x40000000, 3)), ('longer than the file', (60000, 60000, 1))):
        head = bytearray(good[:64])
        struct.pack_into('<ii', head, 8, *size[:2])
        struct.pack_into('<i', head, 32, size[2])
        first.write_bytes(bytes(head) + good[64:])
        run.stop_and_keep()
        got = run.ask({'cmd': 'open', 'path': str(one)})
        assert got['ok'], got
        run.ok({'cmd': 'render', 'width': 600, 'height': 400, 'rgba': str(run.work / 'r.rgba')})
        run.ok({'cmd': 'close'})
        check(run.engine.child.poll() is None, f'a plane that says it is {what} is passed over')
    first.write_bytes(good)
    run.stop_and_keep()
    check(run.rgba(one)[0] == clean, 'and the good one is used again')
    # the first plane asked for again, so that the second is the older use
    # (the engine's ids are new since it started again)
    b = run.open(two)['imgid']
    run.ok({'cmd': 'close'})
    assert run.prepare(b)['ok']
    second = next(p for p in run.planes() if p != first)
    old = time.time() - 86400
    for p in (first, second):
        os.utime(p, (old, old))
    a = run.open(one)['imgid']
    run.ok({'cmd': 'render', 'width': 600, 'height': 400, 'rgba': str(run.work / 'r.rgba')})
    run.ok({'cmd': 'close'})
    size = first.stat().st_size
    got = run.ok({'cmd': 'aidenoise_cache', 'limit_mb': int(size * 1.5) >> 20})
    check(got['removed'] == 1 and first.exists() and not second.exists(),
          'the limit removes the plane used longest ago', got)


def _restart(self):
    """A new engine on the same state, as when Immage starts again."""
    self.stop()
    work = self.engine.log_path.parent
    self.engine = apply.background.Engine(apply.ENGINE, work, models=apply.MODELS)


Run.stop_and_keep = _restart


def opened(run):
    """The open photo shows its plane once it is ready, and a changed file's
    plane is not used."""
    photo = run.copy(CR2)
    run.denoise(photo)
    imgid = run.open(photo)['imgid']
    out = run.work / 'r.rgba'
    draw = {'cmd': 'render', 'width': 600, 'height': 400, 'rgba': str(out)}
    run.ok(draw)
    noisy = out.read_bytes()
    assert run.prepare(imgid)['ok']
    unknown = run.ask({'cmd': 'aidenoise_prepare', 'imgid': 999999, 'tag': 987654}, timeout=30)
    check(not unknown['ok'], 'a photo that is not in the library is refused')
    run.ok({'cmd': 'aidenoise_status', 'imgids': [imgid], 'refresh': True})
    run.ok(draw)
    clean = out.read_bytes()
    check(clean != noisy, 'the plane shows in the next frame')
    run.ok(draw)
    check(out.read_bytes() == clean, 'and stays')

    def drawn(amount, detail):
        run.ok({'cmd': 'set', 'op': 'aidenoise', 'params': {'amount': amount, 'detail': detail}, 'enabled': True})
        run.ok(draw)
        return out.read_bytes()

    half, detailed = drawn(40, 0), drawn(100, 80)
    check(0 < mean_difference(half, noisy) < mean_difference(clean, noisy), 'a lower Amount denoises less',
          f'{mean_difference(half, noisy):.3f} of {mean_difference(clean, noisy):.3f}')
    check(detailed != clean, 'Detail changes the frame', f'{mean_difference(detailed, clean):.3f}')
    check(drawn(100, 0) == clean, 'and both put back, the frame is as before')
    for p in run.planes():
        p.unlink()
    run.ok({'cmd': 'aidenoise_cache', 'clear': True})
    run.ok({'cmd': 'aidenoise_status', 'imgids': [imgid], 'refresh': True})
    check(run.state(imgid)['state'] == 'missing', 'Clear leaves none')
    run.ok({'cmd': 'close'})
    later = time.time() + 60
    os.utime(photo, (later, later))
    imgid = run.open(photo)['imgid']
    check(run.state(imgid)['state'] == 'missing', 'a changed file has no plane')
    run.ok({'cmd': 'close'})


def parity(run):
    """The DNGs, renders and previews of an engine from before the edit in place."""
    if not RELEASE:
        print('  skipped: no --release ENGINE')
        return
    run.stop()
    made = {}

    def make(name, engine):
        work = run.work / name
        work.mkdir()
        own = Run(work, engine)
        try:
            made[name] = dngs(own)
        finally:
            own.stop()
    both = [threading.Thread(target=make, args=a) for a in (('before', RELEASE), ('now', apply.ENGINE))]
    for t in both:
        t.start()
    for t in both:
        t.join()
    assert set(made) == {'before', 'now'}, 'an engine failed'
    for what in made['before']:
        check(made['before'][what] == made['now'][what], f'{what} as before')
    run.start()


def dngs(run):
    photo = run.copy(CR2, 'a.CR2')
    imgid = run.edit(photo)
    out = run.work / 'denoise.bin'
    run.ok({'cmd': 'ai_denoise_preview', 'imgid': imgid, 'u': .5, 'v': .5, 'size': 256, 'out': str(out)})
    got = {'the removal preview': run.removal_preview(imgid, RECT, 'shown'), 'the denoise preview': out.read_bytes()}
    target = target_of(photo)
    for step, kw in (('denoise', {'denoise': .8}), ('then a removal', {'rects': RECT}),
                     ('then another amount', {'denoise': .4}), ('then no denoise', {'off': True})):
        reply = run.enhance(imgid, target, **kw)
        assert reply['ok'], (step, reply)
        got[f'{step}: samples'] = run.cfa(target)
        pixels, history = run.rgba(target)
        got[f'{step}: render'] = pixels
        got[f'{step}: history'] = [(i['op'], i['enabled']) for i in history]
    old = run.legacy(imgid, .5)
    assert old['ok'], old
    got['ai_denoise: samples'] = run.cfa(Path(old['path']))
    got['ai_denoise: render'] = run.rgba(Path(old['path']))[0]
    return got


GROUPS = {'preview': preview, 'double': double, 'removal': removal, 'grain': grain, 'stop': stop, 'missing': missing,
          'planes': planes, 'open': opened, 'parity': parity}


def main():
    global RELEASE
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('groups', nargs='*')
    ap.add_argument('--engine', type=Path, default=apply.ENGINE)
    ap.add_argument('--release', type=Path, help='an engine from before the edit in place')
    ap.add_argument('--keep', action='store_true')
    a = ap.parse_args()
    assert not set(a.groups) - set(GROUPS), f'groups are {", ".join(GROUPS)}'
    RELEASE, apply.ENGINE = a.release, a.engine
    top = ROOT / 'build/aidenoise-inplace'
    top.mkdir(parents=True, exist_ok=True)
    for name in a.groups or GROUPS:
        work = Path(tempfile.mkdtemp(dir=top, prefix=f'{name}-'))
        print(f'== {name}', flush=True)
        before, started = len(apply.failures), time.monotonic()
        run = Run(work)
        try:
            GROUPS[name](run)
        except Exception as error:  # a group's crash is its failure; go on
            traceback.print_exc()
            apply.failures.append(f'{name}: {error}')
        finally:
            try:
                run.stop()
            except Exception as error:
                apply.failures.append(f'{name}: the engine did not quit: {error}')
        print(f'== {name}: {len(apply.failures) - before} failures, {time.monotonic() - started:.0f} s', flush=True)
        if not a.keep and len(apply.failures) == before:
            shutil.rmtree(work)
    print('FAILED: ' + '; '.join(apply.failures) if apply.failures else 'all passed')
    return 1 if apply.failures else 0


if __name__ == '__main__':
    sys.exit(main())
