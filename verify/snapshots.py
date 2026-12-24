#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check of the engine's `snapshot` command, no GUI.

Copies a RAW photo into a temporary folder (the original is never opened or
written) and checks take, restore, delete and list: a restore renders what was
taken, paste_batch undoes and redoes it, a take changes nothing of the photo,
the 11th is refused, nothing named after a snapshot reaches the sidecar or
stays beside the photo, snapshots outlive opening another photo and go when
their photo is forgotten. With the AI models (--models, and an engine built
with USE_AI) a snapshot keeps a pixel mask's data and a restore puts it back;
without them that part is reported as skipped. Also prints what a killed engine leaves behind.

    python3 -I verify/snapshots.py [photo.ORF] [--engine build/bin/darktable-engine]
        [--models build/ai-models]

Exit 1 on any failure."""
import argparse
import os
from pathlib import Path
import shutil
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
es = __import__('engine_session')
ROOT = es.ROOT

failures = []


def check(label, ok, detail=''):
    print(f'{"PASS" if ok else "FAIL"} {label}' + ('' if ok else f'  {detail}'), flush=True)
    if not ok:
        failures.append(label)
    return ok


class Case:
    def __init__(self, base, args, models):
        self.base = base
        self.photos = base / 'photos'
        self.photos.mkdir()
        self.out = base / 'out'
        self.out.mkdir()
        self.photo = self.photos / f'photo{args.photo.suffix}'
        self.other = self.photos / f'other{args.photo.suffix}'
        shutil.copyfile(args.photo, self.photo)
        shutil.copyfile(args.photo, self.other)
        self.eng = es.Eng(args.engine, base / 'engine', models=models)
        self.imgid = None

    def ok(self, cmd, **fields):
        return self.eng.ok({'cmd': cmd} | fields, 600)

    def ask(self, cmd, **fields):
        return self.eng.ask({'cmd': cmd} | fields, 600)

    def snapshot(self, action, **fields):
        return self.ok('snapshot', action=action, **fields)

    def open(self, path=None):
        reply = self.ok('open', path=str(path or self.photo))
        if not path:
            self.imgid = reply['imgid']
        return reply

    def expose(self, stops):
        self.ok('set', op='exposure', enabled=True, params={'exposure': stops})

    def render(self):
        out = self.out / 'frame.rgba'
        self.ok('render', width=600, height=450, rgba=str(out))
        return out.read_bytes()

    def thumb(self, imgid, size=720):
        out = self.out / 'thumb.rgba'
        self.ok('thumb', imgid=imgid, size=size, out=str(out))
        return out.read_bytes()

    def listed(self, imgid=None):
        return self.snapshot('list', imgid=imgid or self.imgid)['snapshots']

    def files(self):
        return sorted(p.name for p in self.photos.iterdir())

    def sidecar(self):
        xmp = self.photo.with_name(self.photo.name + '.xmp')
        return xmp.read_bytes() if xmp.exists() else b''

    def entries(self, path=None):
        data = path or self.photo.with_name(self.photo.name + '.dtdata')
        if not data.exists():
            return []
        with zipfile.ZipFile(data) as z:
            return sorted(n for n in z.namelist() if n.startswith('mask-'))

    def batch(self, action, **fields):
        return self.ok('paste_batch', action=action, **fields)


def restore_cases(c):
    c.open()
    unedited = c.render()
    fresh = c.snapshot('take', imgid=c.imgid)
    fresh_thumb, live_thumb = c.thumb(fresh['snap']), c.thumb(c.imgid)
    check('an unedited snapshot is rendered, not the embedded camera preview', fresh_thumb != live_thumb)
    c.ok('baseline_end')  # as the page does before the user's first change
    c.expose(1.0)
    c.ok('save')
    taken_frame, taken_history = c.render(), c.ok('history', saved=True)['items']
    before_xmp = c.sidecar()
    before_files = c.files()
    taken = c.snapshot('take', imgid=c.imgid)
    check('take replies an id and a hidden imgid', taken['id'] > fresh['id'] and taken['snap'] != c.imgid, str(taken))
    check('take leaves the frame, history and sidecar as they were',
          c.render() == taken_frame and c.ok('history', saved=True)['items'] == taken_history
          and c.sidecar() == before_xmp, f'{c.files()} vs {before_files}')
    snap_thumb = c.thumb(taken['snap'])
    check('the hidden imgid renders as the photo did when taken', snap_thumb == c.thumb(c.imgid))
    full = c.out / 'full.jpg'
    reply = c.ok('thumb', imgid=taken['snap'], size=0, out=str(full))
    check('the hidden imgid renders at full size', reply.get('source') == 'rendered' and full.stat().st_size > 0,
          str(reply))

    c.expose(-1.0)
    c.ok('save')
    edited_frame = c.render()
    check('the edit changes the frame', edited_frame != taken_frame)
    check('the snapshot still renders as taken after the edit', c.thumb(taken['snap']) == snap_thumb
          and c.thumb(c.imgid) != snap_thumb)

    # as the page restores: inside a paste batch
    token = c.batch('begin', imgids=[c.imgid])['token']
    reply = c.snapshot('restore', id=taken['id'])
    check('restore replies the photo, edited', reply['imgid'] == c.imgid and reply['edited'] is True, str(reply))
    reply = c.ask('render', width=600, height=450, rgba=str(c.out / 'closed.rgba'))
    check('restore leaves the photo closed', reply and not reply['ok'], str(reply))
    c.batch('commit', token=token)
    c.open()
    check('the restored photo renders as taken', c.render() == taken_frame)
    for action, want in (('undo', edited_frame), ('redo', taken_frame), ('undo', edited_frame)):
        updates = c.batch(action, token=token)['updates']
        c.open()
        check(f'{action} of the restore renders the right edit',
              updates[0]['error'] is None and c.render() == want, str(updates))
    c.batch('release', token=token)

    reply = c.snapshot('restore', id=fresh['id'])
    c.open()
    check('restoring a snapshot of the unedited photo leaves it unedited',
          reply['edited'] is False and c.render() == unedited, str(reply))
    return taken, taken_frame


def list_cases(c, taken, taken_frame):
    c.open(c.other)
    check('snapshots survive opening another photo', [s['id'] for s in c.listed()][-1] == taken['id'],
          str(c.listed()))
    reply = c.ask('snapshot', action='take', imgid=c.imgid)
    check('take of a photo that is not open is refused', reply and not reply['ok'], str(reply))
    reply = c.snapshot('restore', id=taken['id'])
    c.open()
    check('a snapshot restores after another photo was open', c.render() == taken_frame, str(reply))

    for _ in range(10 - len(c.listed())):
        c.snapshot('take', imgid=c.imgid)
    ten, files = c.listed(), c.files()
    reply = c.ask('snapshot', action='take', imgid=c.imgid)
    check('the 11th snapshot is refused and changes nothing',
          reply and not reply['ok'] and c.listed() == ten and len(ten) == 10 and c.files() == files, str(reply))
    ids = [s['id'] for s in ten]
    check('list is oldest first', ids == sorted(ids), str(ids))
    for snap in ten:
        c.snapshot('delete', id=snap['id'])
    check('delete empties the list', c.listed() == [])
    reply = c.ask('snapshot', action='restore', id=taken['id'])
    check('a deleted snapshot cannot be restored', reply and not reply['ok'], str(reply))
    reply = c.ask('snapshot', action='nonsense')
    check('an unknown action is refused', reply and not reply['ok'], str(reply))
    xmps = [p for p in c.photos.iterdir() if p.suffix == '.xmp']
    check('nothing of a snapshot in the sidecars',
          not any(b'snapshot' in p.read_bytes().lower() for p in xmps)
          and not any('_10000' in n for n in c.files()), str(c.files()))


def mask_cases(c):
    """A pixel mask's data (.dtdata), kept by a snapshot and put back."""
    c.open()
    reply = c.eng.ask_tagged({'cmd': 'ai_object', 'pixels': True, 'points': [[0.5, 0.5, 1]]}, 600)
    if not reply or not reply.get('ok'):
        print(f'SKIP raster mask data: ai_object unavailable ({(reply or {}).get("error", "no reply")})')
        return
    entry = reply['pixels']['entry']
    shape = {'type': 'object', 'mode': 'add', 'feather': 0.0, 'pixels': reply['pixels'], 'paths': reply['paths'],
             'ai': {'kind': 'object', 'points': [[0.5, 0.5, 1]]}}
    c.ok('mask', name='Obj', shapes=[shape])
    c.ok('set', op='exposure', instance='Obj', mask='Obj', invert=False, opacity=100, enabled=True,
         params={'exposure': 2.0})
    c.ok('save')
    masked = c.render()
    before = c.files()
    taken = c.snapshot('take', imgid=c.imgid)
    extra = [n for n in c.files() if n not in before]
    check('a take with a pixel mask keeps its own data beside the photo',
          len(extra) == 1 and extra[0].endswith('.dtdata') and entry in c.entries(c.photos / extra[0]), str(extra))
    listed = [Path(p).name for p in c.ok('sidecars', imgid=c.imgid)['files']]
    check("the snapshot's data is not one of the photo's sidecars", extra and extra[0] not in listed, str(listed))

    # the engine's dtdata_sweep drops nothing here (dt_dtdata_enabled() is off
    # with darktable's own sidecar writing), so the file is removed by hand
    c.ok('close')
    c.ok('history_discard', imgid=c.imgid)
    c.photo.with_name(c.photo.name + '.dtdata').unlink(missing_ok=True)
    c.snapshot('restore', id=taken['id'])
    c.open()
    check('restore brings lost mask data back', entry in c.entries() and c.render() == masked, str(c.entries()))
    c.snapshot('delete', id=taken['id'])
    check('delete removes the extra file', not any('_10000' in n for n in c.files()), str(c.files()))


def removal_cases(c):
    c.open()
    copy = c.ok('copy', imgid=c.imgid)['image']['imgid']
    c.ok('open', path=str(c.photo), imgid=copy)
    c.snapshot('take', imgid=copy)
    c.ok('remove_copy', imgid=copy)
    check('removing a virtual copy drops its snapshots', c.listed(copy) == [])

    # as a trash or a move: the file goes, then the photo is forgotten
    c.open()
    c.snapshot('take', imgid=c.imgid)
    has_data = any('_10000' in n for n in c.files())
    c.ok('close')
    c.photo.rename(c.base / 'moved.raw')
    c.ok('forget', imgid=c.imgid)
    check('forgetting a moved photo drops its snapshots and their data',
          c.listed() == [] and not any('_10000' in n for n in c.files()), f'{c.files()} (had data: {has_data})')
    (c.base / 'moved.raw').rename(c.photo)

    c.open()
    c.snapshot('take', imgid=c.imgid)
    c.ok('forget_folder', path=str(c.photos))
    check('forgetting a folder drops its snapshots',
          c.listed() == [] and not any('_10000' in n for n in c.files()), str(c.files()))


def crash_note(c):
    """Not a check: what a killed engine leaves beside a photo with a mask."""
    c.open()
    c.snapshot('take', imgid=c.imgid)
    c.eng.child.kill()
    c.eng.child.wait()
    left = [n for n in c.files() if '_10000' in n]
    print(f'NOTE a killed engine leaves: {left or "nothing (no pixel mask on the photo)"}')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('photo', nargs='?', type=Path, default=Path.home() / 'Pictures/2EM10375.ORF')
    ap.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    ap.add_argument('--models', type=Path, default=ROOT / 'build/ai-models')
    args = ap.parse_args()
    if not args.photo.is_file():
        sys.exit(f'no photo at {args.photo}')
    ok, text = es.memory_gate()
    if not ok:
        sys.exit(f'not enough memory to run: {text}')
    with tempfile.TemporaryDirectory(prefix='immage-snapshots-') as tmp:
        c = Case(Path(tmp), args, args.models if args.models.is_dir() else None)
        try:
            taken, frame = restore_cases(c)
            list_cases(c, taken, frame)
            mask_cases(c)
            removal_cases(c)
            crash_note(c)
        finally:
            c.eng.shutdown()
    print(f'{len(failures)} failed' if failures else 'all passed')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
