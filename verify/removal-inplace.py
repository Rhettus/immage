#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless tests of generative removal in place (engine/removals.c,
engine/airemove): the removal is an edit of the photo, no file is made.

    cmake --build build --target darktable-engine
    python3 -I verify/removal-inplace.py [GROUP ...] [--xtrans] [--keep]

Groups: same (it shows what the removal's DNG shows, on screen, exported and as
a thumbnail), undo (undo, redo, reopening, taking one of several out, overlaps),
carry (virtual copy, the sweep of saved pixels, copyable), lost (the .dtdata or
the module is gone), refuse (JPEG, an empty mask, Stop), denoise (together with
AI Denoise in place), plain (a photo without a removal is untouched). No group
given runs them all; `--xtrans` runs them on an X-Trans raw.

Needs build/ai-models (rawdenoise-nind, lama) and benchmarking/corpus. Work
files go under build/removal-inplace/. No GUI.
"""
import argparse
import itertools
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time
import traceback
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
inplace = __import__('aidenoise-inplace')
apply = inplace.apply
ROOT, CR2, JPEG = apply.ROOT, apply.CR2, apply.JPEG
check, target_of = apply.check, apply.target_of
A, B = [[.45, .45, .08, .08]], [[.2, .3, .06, .06]]
OVER = [[.49, .47, .08, .08]]
names = itertools.count()


class Run(inplace.Run):
    def remove(self, imgid, rects=None, undo=None, on_start=None):
        """The job alone: its reply, the photo not yet changed."""
        self.job += 1
        self.ok({'cmd': 'export_hold', 'job': self.job, 'imgids': [imgid]})
        request = {'cmd': 'remove_inplace', 'job': self.job, 'imgid': imgid}
        request.update({'undo': undo} if undo is not None else {'rects': rects})
        tag = self.engine.tagged_send(request)
        if on_start:
            on_start()
        reply = self.wait(tag)
        self.tagged({'cmd': 'export_release', 'job': self.job})
        return reply

    def state(self, restore=None):
        request = {'cmd': 'module_state', 'op': 'airemove'}
        if restore:
            request['restore'] = restore
        return self.ok(request)['now']

    def add(self, path, rects=None, undo=None):
        """A removal on the photo as the page makes it, saved: imgid, reply."""
        imgid = self.open(path)['imgid']
        self.ok({'cmd': 'save'})
        reply = self.remove(imgid, rects, undo)
        assert reply['ok'], reply
        self.state(reply['state'])
        self.ok({'cmd': 'save'})
        self.ok({'cmd': 'close'})
        return imgid, reply

    def frame(self, whole=False):
        """The open photo, RGBA: 1300 wide, or at its own size."""
        opened = dict(self.size)
        if not whole:
            opened['height'] = round(1300 * opened['height'] / opened['width'])
            opened['width'] = 1300
        out = self.work / f'frame-{next(names)}.rgba'
        got = self.ok({'cmd': 'render', 'width': opened['width'], 'height': opened['height'], 'rgba': str(out)})
        data = out.read_bytes()
        out.unlink()
        assert len(data) == got['width'] * got['height'] * 4, got
        self.shape = got['width'], got['height']
        return data

    def look(self, path, whole=False):
        self.size = self.open(path)
        data = self.frame(whole)
        self.ok({'cmd': 'close'})
        return data

    def export(self, imgid, name):
        out = self.work / name
        self.job += 1
        self.ok({'cmd': 'export_hold', 'job': self.job, 'imgids': [imgid]})
        reply = self.tagged({'cmd': 'export', 'job': self.job, 'imgid': imgid, 'out': str(out), 'format': 'tiff'})
        self.tagged({'cmd': 'export_release', 'job': self.job})
        return reply, out

    def thumb(self, imgid):
        out = self.work / f'thumb-{next(names)}.rgba'
        reply = self.tagged({'cmd': 'thumb', 'imgid': imgid, 'size': 512, 'out': str(out)})
        assert reply['ok'], reply
        return out.read_bytes()

    def masks(self, imgid, params):
        return self.tagged({'cmd': 'removal_masks', 'imgid': imgid, 'params': params})


def away(a, b, step=7):
    """Mean difference, and how far the largest is, over a sample of bytes."""
    assert len(a) == len(b), (len(a), len(b))
    d = [abs(x - y) for x, y in zip(a[::step], b[::step])]
    return sum(d) / len(d), max(d)


def part(run, data, rect, grow=0.0, step=1):
    """The green samples inside a rect (fractions) of a frame."""
    (w, h), (x, y, rw, rh) = run.shape, rect[0]
    return b''.join(data[4 * (r * w + int((x - grow) * w)) + 1:4 * (r * w + int((x + rw + grow) * w)):4 * step]
                    for r in range(int((y - grow) * h), int((y + rh + grow) * h), step))


def dtdata(path):
    return Path(f'{path}.dtdata')


def same(run):
    """In place shows what the DNG of the same removal shows, everywhere."""
    one, two = run.copy(CR2, 'one.CR2'), run.copy(CR2, 'two.CR2')
    a, b = run.edit(one), run.edit(two)
    before = run.look(one)
    small = run.export(a, 'before.tif')[1].read_bytes()
    thumb = run.thumb(a)
    reply = run.enhance(b, target_of(two), rects=A)
    assert reply['ok'], reply
    files = {p.name for p in run.photos.iterdir()}
    run.add(one, A)
    new = {p.name for p in run.photos.iterdir()} - files
    check(new == {dtdata(one).name}, 'only the saved pixels are new beside the photo', new)
    check(not [p for p in run.photos.iterdir() if p.name.endswith('.part')], 'no partial file')
    print(f'       saved pixels: {dtdata(one).stat().st_size / 1e6:.2f} MB', flush=True)
    after = run.look(one)
    changed = away(part(run, before, A), part(run, after, A), 1)
    check(changed[0] > 1, 'the removal shows', changed)
    outside = away(part(run, before, B), part(run, after, B), 1)
    check(outside[1] <= 1, 'the rest of the photo is as it was', outside)
    got = away(run.look(one, True), run.look(target_of(two), True), 29)
    check(got[1] <= 1, "it renders as the removal's DNG", got)
    print(f'       against the DNG: mean {got[0]:.4f}, largest {got[1]}', flush=True)
    reply, out = run.export(a, 'after.tif')
    check(reply['ok'] and out.read_bytes() != small, 'and is in an export', reply.get('error'))
    exported = run.export(reply_id(run, target_of(two)), 'dng.tif')[1]
    got = away(run.look(out), run.look(exported), 3)
    check(got[1] <= 1, "and it exports as the removal's DNG", got)
    check(run.thumb(a) != thumb, 'and in the thumbnail')


def reply_id(run, path):
    imgid = run.open(path)['imgid']
    run.ok({'cmd': 'close'})
    return imgid


def undo(run):
    photo = run.copy(CR2)
    run.edit(photo)
    plain = run.look(photo)
    # undo and redo on the open photo, before and after a save
    imgid = run.open(photo)['imgid']
    none = run.state()
    first = run.remove(imgid, A)
    assert first['ok'], first
    check(first['was'] == '' and first['count'] == 1, 'the first starts from none', first['was'][:20])
    run.state(first['state'])
    with_a = run.frame()
    check(with_a != plain, 'it shows')
    run.state(none)
    check(run.frame() == plain, 'undo brings the photo back')
    run.state(first['state'])
    check(run.frame() == with_a, 'redo brings the removal back')
    run.ok({'cmd': 'save'})
    run.ok({'cmd': 'close'})
    check(run.look(photo) == with_a, 'reopened, it is the same')
    # more of them
    _, second = run.add(photo, B)
    check(second['was'] == first['state']['params'] and second['count'] == 2, 'the second is added to the first')
    both = run.look(photo)
    check(part(run, both, A) == part(run, with_a, A), 'the first stays as it was')
    masks = run.masks(imgid, second['state']['params'])
    check(masks['ok'] and len(masks['removals']) == 2 and all(m['mask'] and len(m['box']) == 4 for m in masks['removals']),
          'both have a mask to show', masks.get('error'))
    _, third = run.add(photo, OVER)
    _, back = run.add(photo, undo=2)
    check(back['count'] == 2, 'the third, over the first, is taken out')
    again = run.look(photo)
    got = away(part(run, again, A, .03), part(run, both, A, .03), 1)
    check(got[0] < 1.5, 'and the first is filled again', got)
    print(f'       filled again: mean {got[0]:.3f}, largest {got[1]} away', flush=True)
    _, last = run.add(photo, undo=0)
    only_b = run.look(photo)
    check(part(run, only_b, A, .03) == part(run, plain, A, .03), 'the first taken out: the photo is back there')
    check(part(run, only_b, B, .03) == part(run, both, B, .03), 'and the other stays')
    _, last = run.add(photo, undo=0)
    check(last['count'] == 0 and not last['state']['enabled'], 'with the last gone, none are left', last['count'])
    check(run.look(photo) == plain, 'and the photo is as it was')
    got = run.remove(imgid, undo=0)
    check(not got['ok'] and got['error'] == 'removal_gone', 'one that is not there is refused', got)


def carry(run):
    photo = run.copy(CR2)
    run.edit(photo)
    imgid, reply = run.add(photo, A)
    run.open(photo)
    item = [i for i in run.ok({'cmd': 'instances'})['instances'] if i['op'] == 'airemove']
    check(item and not item[0]['copyable'], 'a removal is not copied to other photos', item)
    run.ok({'cmd': 'close'})
    after = run.look(photo)
    version = run.ask({'cmd': 'copy', 'imgid': imgid})
    if check(version['ok'], 'a virtual copy is made', version.get('error')):
        twin = version.get('imgid') or version['image']['imgid']
        size = run.ok({'cmd': 'open', 'path': str(photo), 'imgid': twin})
        run.size = size
        check(run.frame() == after, 'and has the removal')
        run.ok({'cmd': 'close'})
    with zipfile.ZipFile(dtdata(photo)) as z:
        check(any('patch' in n or n.endswith('.png') for n in z.namelist()), 'the pixels are kept as an image', z.namelist())
    # each change writes a new entry; undo needs the earlier ones until the page
    # says they are done with
    def entries():
        with zipfile.ZipFile(dtdata(photo)) as z:
            return [n for n in z.namelist() if n.endswith('.png')]
    first = run.look(photo)
    _, second = run.add(photo, B)
    check(len(entries()) == 2, 'a save keeps the pixels undo needs', entries())
    now = run.look(photo)
    run.ok({'cmd': 'dtdata_sweep', 'imgid': imgid})
    end = time.monotonic() + 30  # it is queued and has no reply
    while len(entries()) > 1 and time.monotonic() < end:
        time.sleep(.2)
    check(len(entries()) == 1, 'left, the photo keeps only the pixels in use', entries())
    check(run.look(photo) == now != first and run.export(imgid, 'swept.tif')[0]['ok'], 'and still shows and exports them')
    after = now
    check('airemove' in Path(f'{photo}.xmp').read_text(), 'the sidecar names the edit')
    # a fresh library reads it all back from the sidecars
    run.stop()
    run.start()
    check(run.look(photo) == after, 'another library shows the same')


def lost(run):
    photo, plain = run.copy(CR2, 'mine.CR2'), run.copy(CR2, 'plain.CR2')
    run.edit(photo)
    run.edit(plain)
    imgid, reply = run.add(photo, A)
    kept, saved = Path(f'{photo}.xmp').read_bytes(), dtdata(photo).read_bytes()
    run.stop()
    dtdata(photo).unlink()
    run.start()
    got = run.ask({'cmd': 'open', 'path': str(photo)})
    check(got['ok'], 'without its saved pixels the photo opens', got.get('error'))
    imgid = got['imgid']
    run.size = got
    run.frame()
    run.ok({'cmd': 'close'})
    got, out = run.export(imgid, 'lost.tif')
    check(not got['ok'] and got['error'] == 'removal_missing' and not out.exists(),
          'an export says so and writes nothing', got)
    got = run.masks(imgid, reply['state']['params'])
    check(not got['ok'] and got['error'] == 'removal_missing', 'so does the list', got)
    got = run.remove(imgid, B)
    check(not got['ok'] and got['error'] == 'removal_missing', 'and a further removal', got)
    dtdata(photo).write_bytes(saved)
    got, out = run.export(imgid, 'found.tif')
    check(got['ok'], 'with them back, it exports', got.get('error'))
    run.stop()
    # an engine without the module
    home, build = run.work / 'install', apply.ENGINE.resolve().parent.parent
    for sub in ('bin', 'lib/darktable/plugins/immage'):
        (home / sub).mkdir(parents=True)
    for top, but in (('bin', 'darktable-engine'), ('lib/darktable', 'plugins'), ('lib/darktable/plugins', 'immage'),
                     ('lib/darktable/plugins/immage', 'libairemove.so')):
        for entry in (build / top).iterdir():
            if entry.name != but:
                os.symlink(entry, home / top / entry.name)
    shutil.copy2(apply.ENGINE, home / 'bin/darktable-engine')
    if (build / 'share').exists():
        os.symlink(build / 'share', home / 'share')
    run.binary = home / 'bin/darktable-engine'
    run.start()
    got = run.ask({'cmd': 'open', 'path': str(plain)})
    check(got['ok'], 'with no module, a photo without a removal opens', got.get('error'))
    run.ok({'cmd': 'close'})
    got = run.ask({'cmd': 'open', 'path': str(photo)})
    check(not got['ok'] and 'removal' in got['error'], 'one with it does not', got)
    check(Path(f'{photo}.xmp').read_bytes() == kept, 'and its sidecar is as it was')
    run.stop()
    run.binary = None
    run.start()
    run.open(photo)
    check(run.state()['enabled'], 'with the module back, the removal is there')


def refuse(run):
    photo = run.copy(CR2)
    a = run.edit(photo)
    _, tif = run.export(a, 'plain.tif')
    tif_copy = run.photos / 'plain.tif'
    shutil.copy2(tif, tif_copy)
    t = run.edit(tif_copy)
    got = run.remove(t, A)
    check(not got['ok'] and got['error'].startswith('unsupported'), 'a TIFF is refused as unsupported', got)
    got = run.remove(a, [])
    check(not got['ok'], 'an empty mask is refused', got)
    got = run.remove(a, A, on_start=run.cancel)
    check(not got['ok'] and got['error'] == 'stopped', 'Stop says so', got)
    check(not dtdata(photo).exists(), 'nothing is written by any of them')
    got = run.ask({'cmd': 'remove_inplace', 'job': 1, 'imgid': a, 'rects': A})
    check(not got['ok'], 'untagged it is refused', got)
    got = run.remove(a, A)
    check(got['ok'], 'and it works afterwards', got.get('error'))


def jpeg(run):
    """In place works on an RGB JPEG too: preview, full scale, export, thumb, undo and reopen."""
    photo = run.copy(JPEG, 'shot.jpg')
    imgid = run.edit(photo)
    plain = run.look(photo)
    plain_full = run.look(photo, True)
    small = run.export(imgid, 'jpg-before.tif')[1].read_bytes()
    thumb = run.thumb(imgid)
    files = {p.name for p in run.photos.iterdir()}
    _, first = run.add(photo, A)
    new = {p.name for p in run.photos.iterdir()} - files
    check(new == {dtdata(photo).name}, 'only .dtdata is created beside the JPEG', new)
    after = run.look(photo)
    changed = away(part(run, plain, A), part(run, after, A), 1)
    check(changed[0] > 1, 'the JPEG removal shows at preview scale', changed)
    outside = away(part(run, plain, B), part(run, after, B), 1)
    check(outside[1] <= 1, 'outside the mask stays untouched at preview scale', outside)
    after_full = run.look(photo, True)
    check(after_full != plain_full, 'the JPEG removal shows at full scale')
    reply, out = run.export(imgid, 'jpg-after.tif')
    check(reply['ok'] and out.read_bytes() != small, 'and is in an export', reply.get('error'))
    check(run.thumb(imgid) != thumb, 'and in the thumbnail')
    # second removal, masks list, overlapping undo, and undo to plain
    _, second = run.add(photo, B)
    check(second['was'] == first['state']['params'] and second['count'] == 2, 'second JPEG removal added')
    masks = run.masks(imgid, second['state']['params'])
    check(masks['ok'] and len(masks['removals']) == 2 and all(m['mask'] and len(m['box']) == 4 for m in masks['removals']),
          'both JPEG removals have a mask to show', masks.get('error'))
    _, third = run.add(photo, OVER)
    _, back = run.add(photo, undo=2)
    check(back['count'] == 2, 'overlapping third JPEG removal undone')
    run.add(photo, undo=0)
    _, last = run.add(photo, undo=0)
    check(last['count'] == 0 and not last['state']['enabled'], 'last JPEG removal undone')
    check(run.look(photo) == plain, 'JPEG returns to plain after undoing all removals')


def denoise(run):
    """With AI Denoise in place, what was removed must not come back."""
    photo = run.copy(CR2)
    imgid = run.edit(photo)
    noisy = run.look(photo)
    run.denoise(photo)
    assert run.prepare(imgid)['ok']
    clean = run.look(photo)
    run.add(photo, A)
    state = super(Run, run).state(imgid)
    check(state['enabled'] and state['state'] == 'missing', 'the denoise is asked for again', state)
    waiting = run.look(photo)
    started = time.monotonic()
    got = run.prepare(imgid)
    check(got['ok'], 'it is prepared', got.get('error'))
    print(f'       prepared in {time.monotonic() - started:.1f} s', flush=True)
    check(super(Run, run).state(imgid)['state'] == 'ready', 'and ready')
    done = run.look(photo)
    run.denoise(photo, on=False)
    fill = run.look(photo)
    changed = away(part(run, noisy, A), part(run, fill, A), 1)[0]
    for what, data in (('while it waits', waiting), ('when it is done', done)):
        got = away(part(run, data, A), part(run, fill, A), 1)[0]
        check(got < changed / 2, f'{what}, the object stays removed', f'{got:.2f} of {changed:.2f}')
        print(f'       {what}: {got:.2f} from the fill, the object is {changed:.2f} away', flush=True)
    far = [[.7, .6, .1, .1]]
    # a single level: modules that measure the whole photo see the filled area
    # too, with or without the denoise
    for what, data in (('done', done), ('while it waits', waiting)):
        got = away(part(run, data, far), part(run, clean, far), 1)
        check(got[1] <= 1, f'{what}: elsewhere it is the denoise from before', got)
    run.denoise(photo)
    before = set(run.planes())
    run.add(photo, undo=0)
    check(super(Run, run).state(imgid)['state'] == 'ready', 'without the removal, the first denoise is ready')
    check(run.look(photo) == clean, 'and shows')
    check(set(run.planes()) == before, 'nothing was made again')


def plain(run):
    """No removal: the module changes nothing, and the photo's order is its own."""
    photo = run.copy(CR2)
    run.edit(photo)
    text = Path(f'{photo}.xmp').read_text()
    check('airemove' not in text, 'the sidecar does not mention it')
    run.size = run.open(photo)
    check(run.state()['enabled'] is False, 'it is off')
    one = run.frame()
    run.ok({'cmd': 'close'})
    check(run.look(photo) == one, 'and the photo renders the same twice')
    check(not dtdata(photo).exists(), 'with no file for its pixels')


GROUPS = {f.__name__: f for f in (same, undo, carry, lost, refuse, jpeg, denoise, plain)}


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('groups', nargs='*')
    ap.add_argument('--xtrans', action='store_true')
    ap.add_argument('--keep', action='store_true')
    a = ap.parse_args()
    assert not set(a.groups) - set(GROUPS), f'groups are {", ".join(GROUPS)}'
    apply.XTRANS = 'cut' if a.xtrans else None
    top = ROOT / 'build/removal-inplace'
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
