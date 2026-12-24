#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless engine checks for 0.46.0, in a temporary folder, no GUI:

1. the app's start-up arguments (engine.rs spawn_once): `--models M
   --thumb-threads N --core --configdir C ...` honours C (the engine must not
   swallow --configdir after reading the count), also with a count past the
   range, and the `thumb_threads` command's 1..8 range.
2. history_discard (Photo > Discard History): clears a closed photo's edits
   and its sidecar's history, refuses an open photo, and a paste_batch
   snapshot taken around it undoes and redoes it. The sidecar goes when only
   the edit was in it, and stays for a rating, label, keyword, text, place,
   capture time, another program's data, or a virtual copy. What Preferences
   adds to edited photos does not keep it, and `drop_metadata` removes it with
   all it holds; undo brings back both.

    python3 -I verify/engine-0460.py [--engine build/bin/darktable-engine]"""
import argparse
import json
import os
from pathlib import Path
import selectors
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
failures = []


def check(cond, text):
    print(('PASS ' if cond else 'FAIL ') + text)
    if not cond:
        failures.append(text)


class Engine:
    def __init__(self, binary, work, pre):
        self.log = (work / 'engine.log').open('w')
        args = [str(binary), *pre, '--core', '--configdir', str(work / 'config'),
                '--cachedir', str(work / 'cache'), '--conf', 'opencl=false', '--conf', 'resourcelevel=0']
        self.child = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.log,
                                      text=True, env=os.environ | {'XDG_DATA_HOME': str(work / 'data'),
                                                                   'OMP_NUM_THREADS': '2'})
        self.sel = selectors.DefaultSelector()
        self.sel.register(self.child.stdout, selectors.EVENT_READ)
        self.rid = 0

    def ask(self, **req):
        self.rid += 1
        self.child.stdin.write(json.dumps(req | {'rid': self.rid}) + '\n')
        self.child.stdin.flush()
        while True:
            if not self.sel.select(120):
                raise AssertionError(f'engine timeout: {req}')
            line = self.child.stdout.readline()
            if not line:
                raise AssertionError(f'engine exited on {req}')
            reply = json.loads(line)
            if reply.get('rid') == self.rid:
                return reply

    def quit(self):
        try:
            self.ask(cmd='quit')
            self.child.wait(30)
        except Exception:
            self.child.kill()
        self.log.close()


def configdir_case(binary, root, pre, label):
    work = root / label
    work.mkdir()
    e = Engine(binary, work, pre)
    try:
        check(e.ask(cmd='version').get('ok'), f'{label}: engine starts and answers')
    finally:
        e.quit()
    # darktable writes darktablerc and its databases into the configdir; with
    # --configdir swallowed they went to the default (~/.config/darktable)
    names = {p.name for p in (work / 'config').glob('*')} if (work / 'config').exists() else set()
    check('darktablerc' in names, f'{label}: configdir {work / "config"} holds darktablerc ({sorted(names)})')


def sidecar_has_history(xmp):
    return xmp.exists() and 'darktable:history' in xmp.read_text(errors='replace') and \
        'darktable:operation="exposure"' in xmp.read_text(errors='replace')


def reset_sidecar_cases(e, work):
    """Each case edits its own copy of a photo, resets it, and looks for the sidecar."""
    foreign = 'xmlns:other="http://example.com/other/" other:note="keep me"'

    def case(name, kept, prepare=None, source=None, **options):
        photo = work / f'{name}.jpg'
        shutil.copy(source or ROOT / 'app/sample/stairs-to-mountain.jpg', photo)
        xmp = Path(str(photo) + '.xmp')
        imgid = e.ask(cmd='open', path=str(photo))['imgid']
        e.ask(cmd='baseline_end')
        e.ask(cmd='set', op='exposure', enabled=True, params={'exposure': 0.8})
        e.ask(cmd='save')
        e.ask(cmd='close')
        check(sidecar_has_history(xmp), f'{name}: edited')
        if prepare:
            r = prepare(imgid, photo, xmp)
            check(r is None or r.get('ok'), f'{name}: prepared: {str(r)[:200]}')
        r = e.ask(cmd='history_discard', imgid=imgid, **options)
        check(r.get('ok') and r.get('edited') is False, f'{name}: reset')
        check(xmp.exists() == kept, f'{name}: sidecar {"kept" if kept else "removed"}')
        check(not sidecar_has_history(xmp), f'{name}: no edit left')
        left = [p.name for p in work.glob('.immage-*')]
        check(not left, f'{name}: no temporary files: {left}')
        return imgid, photo, xmp

    def meta(**fields):
        return lambda imgid, photo, xmp: e.ask(cmd='meta_set', imgid=imgid, **fields)

    case('plain', False)
    case('brackets [1]', False)
    case('rated', True, meta(rating=3))
    case('rejected', True, meta(rejected=True))
    case('label', True, meta(labels=2))
    case('title', True, meta(title='A title'))
    case('place', True, meta(location={'latitude': 48.5, 'longitude': 2.25}))
    case('keyword', True, lambda i, p, x: e.ask(cmd='keywords_set', imgid=i, add=['holiday']))

    def add_foreign(imgid, photo, xmp):
        text = xmp.read_text()
        xmp.write_text(text.replace('<rdf:Description ', f'<rdf:Description {foreign} ', 1))
    _, _, xmp = case('foreign', True, add_foreign)
    check('keep me' in xmp.read_text(), 'foreign: the other program\'s entry survives')

    case('other-program', True, lambda i, p, x: p.with_suffix('.xmp').write_text('<x/>') and None)

    copies = []
    def copy(imgid, photo, xmp):
        r = e.ask(cmd='copy', imgid=imgid)
        copies.append(r['image']['imgid'])
        return r
    _, photo, _ = case('copied', True, copy)
    r = e.ask(cmd='history_discard', imgid=copies[0])
    check(r.get('ok') and (work / 'copied_01.jpg.xmp').exists(), 'copied: the virtual copy keeps its sidecar')

    # Preferences' copyright, creator and keywords for edited photos
    automatic = {'rights': '(c) 2024 Me', 'creator': 'Me', 'keywords': ['edited here']}
    def filled(**fields):
        def fill(imgid, photo, xmp):
            e.ask(cmd='keywords_set', imgid=imgid, add=['edited here'])
            return e.ask(cmd='meta_set', imgid=imgid, **{'rights': '(c) 2024 Me', 'creator': 'Me', **fields})
        return fill
    def image(imgid):
        return e.ask(cmd='meta', imgid=imgid)['image']
    imgid, _, _ = case('automatic', False, filled(), automatic=automatic)
    check(image(imgid)['metadata']['rights'] == '' and image(imgid)['keywords'] == [], 'automatic: none left on the photo')
    case('automatic-one', False, filled(creator=''), automatic=automatic)
    case('automatic-other', True, filled(rights='Someone else'), automatic=automatic)
    imgid, _, _ = case('automatic-rated', True, filled(rating=2), automatic=automatic)
    check(image(imgid)['metadata']['rights'] == '(c) 2024 Me', 'automatic-rated: the copyright stays with the rating')
    case('not-automatic', True, filled(), automatic={'rights': '', 'creator': '', 'keywords': []})

    def everything(imgid, photo, xmp):
        e.ask(cmd='keywords_set', imgid=imgid, add=['holiday'])
        r = e.ask(cmd='meta_set', imgid=imgid, rating=3, labels=2, title='A title', rights='Mine',
                  location={'latitude': 48.5, 'longitude': 2.25})
        add_foreign(imgid, photo, xmp)
        return r
    imgid, _, _ = case('dropped', False, everything, drop_metadata=True)
    now = image(imgid)
    check(now['rating'] == 0 and now['labels'] == 0 and now['location'] is None and now['keywords'] == []
          and not any(now['metadata'].values()), f'dropped: nothing left on the photo: {now}')
    _, photo, _ = case('dropped-copied', True, copy, drop_metadata=True)
    r = e.ask(cmd='history_discard', imgid=copies[-1], drop_metadata=True)
    check(r.get('sidecar_kept') is True, 'dropped-copied: a virtual copy keeps its sidecar and says so')

    def batch(name, prepare, **options):
        """Reset inside a batch, then undo, redo, undo; the photo and sidecar as they were each time."""
        photo = work / f'{name}.jpg'
        shutil.copy(ROOT / 'app/sample/stairs-to-mountain.jpg', photo)
        xmp = Path(str(photo) + '.xmp')
        imgid = e.ask(cmd='open', path=str(photo))['imgid']
        e.ask(cmd='baseline_end')
        e.ask(cmd='set', op='exposure', enabled=True, params={'exposure': 0.8})
        e.ask(cmd='save')
        e.ask(cmd='close')
        prepare(imgid, photo, xmp)
        def state():
            now = image(imgid)
            return {k: now[k] for k in ('rating', 'rejected', 'labels', 'location', 'keywords', 'metadata', 'edited')}
        before = state()
        token = e.ask(cmd='paste_batch', action='begin-metadata', token=0, imgids=[imgid])['token']
        r = e.ask(cmd='history_discard', imgid=imgid, token=token, **options)
        check(r.get('ok') and r.get('metadata_changed') is True, f'{name}: reset in a batch: {r}')
        check(not xmp.exists(), f'{name}: sidecar removed')
        after = state()
        check(e.ask(cmd='paste_batch', action='commit', token=token).get('ok'), f'{name}: commit')
        for action in ('undo', 'redo', 'undo'):
            r = e.ask(cmd='paste_batch', action=action, token=token)
            update = r.get('updates', [{}])[0]
            check(r.get('ok') and update.get('error', '') is None, f'{name}: {action}: {r}')
            want = before if action == 'undo' else after
            check(state() == want, f'{name}: {action} gives the photo back: {state()} {want}')
            check(update.get('keywords') == want['keywords'], f'{name}: {action} names the keywords')
            check(sidecar_has_history(xmp) if action == 'undo' else not xmp.exists(), f'{name}: {action}: sidecar')
        return imgid, xmp, token, before
    _, xmp, _, _ = batch('batch-dropped', everything, drop_metadata=True)
    check('keep me' in xmp.read_text(), 'batch-dropped: undo restores the other program\'s entry')
    batch('batch-automatic', filled(), automatic=automatic)

    # an edit to other metadata after the reset survives its undo
    imgid, xmp, token, before = batch('batch-later', filled(title='First'), automatic=automatic, drop_metadata=True)
    e.ask(cmd='paste_batch', action='release', token=token)
    token = e.ask(cmd='paste_batch', action='begin-metadata', token=0, imgids=[imgid])['token']
    e.ask(cmd='history_discard', imgid=imgid, token=token, automatic=automatic)
    e.ask(cmd='paste_batch', action='commit', token=token)
    e.ask(cmd='meta_set', imgid=imgid, title='')
    e.ask(cmd='keywords_set', imgid=imgid, add=['later'])
    r = e.ask(cmd='paste_batch', action='undo', token=token)
    now = image(imgid)
    check(r.get('ok') and now['edited'] and now['metadata']['title'] == '' and sorted(now['keywords']) == ['edited here', 'later'],
          f'batch-later: later metadata survives undo: {now["metadata"]} {now["keywords"]}')

    # the app opens the photo again after a reset, which must not end its undo; an edit made since must
    def reopened(name, change, allowed):
        photo = work / f'{name}.jpg'
        shutil.copy(ROOT / 'app/sample/stairs-to-mountain.jpg', photo)
        xmp = Path(str(photo) + '.xmp')
        imgid = e.ask(cmd='open', path=str(photo))['imgid']
        e.ask(cmd='baseline_end')
        e.ask(cmd='set', op='exposure', enabled=True, params={'exposure': 0.8})
        e.ask(cmd='save')
        e.ask(cmd='close')
        e.ask(cmd='meta_set', imgid=imgid, rating=4)
        token = e.ask(cmd='paste_batch', action='begin-metadata', token=0, imgids=[imgid])['token']
        e.ask(cmd='history_discard', imgid=imgid, token=token, drop_metadata=True)
        e.ask(cmd='paste_batch', action='commit', token=token)
        for round in (1, 2) if allowed else (1,):
            e.ask(cmd='open', path=str(photo), imgid=imgid)
            change()
            e.ask(cmd='close')
            r = e.ask(cmd='paste_batch', action='undo', token=token)
            if not allowed:
                check(not r.get('ok') and 'changed since' in r.get('error', ''), f'{name}: undo is refused: {r}')
                check(e.ask(cmd='meta', imgid=imgid)['image']['edited'] is True, f'{name}: the new edit stays')
                return
            now = image(imgid)
            check(r.get('ok') and now['rating'] == 4 and now['edited'] and sidecar_has_history(xmp),
                  f'{name}: undo {round} brings back the edit, the rating and the sidecar: {r}')
            e.ask(cmd='open', path=str(photo), imgid=imgid)
            e.ask(cmd='close')
            r = e.ask(cmd='paste_batch', action='redo', token=token)
            check(r.get('ok') and image(imgid)['rating'] == 0 and not xmp.exists(), f'{name}: redo {round} resets again: {r}')
    def edit():
        e.ask(cmd='baseline_end')
        e.ask(cmd='set', op='exposure', enabled=True, params={'exposure': -0.5})
        e.ask(cmd='save')
    reopened('reopened', lambda: None, True)
    reopened('reopened-defaults', lambda: e.ask(cmd='set', op='sharpen', enabled=True, params={}), True)
    reopened('reopened-edited', edit, False)

    # an abort before the commit puts everything back
    imgid, xmp, token, before = batch('batch-abort', everything, drop_metadata=True)
    e.ask(cmd='paste_batch', action='release', token=token)
    token = e.ask(cmd='paste_batch', action='begin-metadata', token=0, imgids=[imgid])['token']
    e.ask(cmd='history_discard', imgid=imgid, token=token, drop_metadata=True)
    r = e.ask(cmd='paste_batch', action='abort', token=token)
    now = image(imgid)
    check(r.get('ok') and all(now[k] == v for k, v in before.items()) and sidecar_has_history(xmp), 'batch-abort: all back')
    r = e.ask(cmd='history_discard', imgid=imgid, token=999)
    check(not r.get('ok'), f'a reset with an unknown token is refused: {r}')

    if shutil.which('exiftool'):
        # what the camera wrote is in the photo; the sidecar only repeats it
        tagged = work / 'source.jpg'
        shutil.copy(ROOT / 'app/sample/stairs-to-mountain.jpg', tagged)
        subprocess.run(['exiftool', '-q', '-overwrite_original', '-Artist=Somebody', '-Copyright=Somebody',
                        '-EXIF:DateTimeOriginal=2024:05:06 07:08:09', '-GPSLatitude=48.5', '-GPSLatitudeRef=N',
                        '-GPSLongitude=2.25', '-GPSLongitudeRef=E', '-XMP:Rating=4', '-XMP:Subject=camera word',
                        str(tagged)], check=True)
        case('camera', False, source=tagged)
        imgid, _, _ = case('camera-dropped', False, meta(rating=1, title='Mine'), tagged, drop_metadata=True)
        now = image(imgid)
        check(now['rating'] == 4 and now['metadata']['title'] == '' and now['metadata']['rights'] == 'Somebody'
              and now['keywords'] == ['camera word'], f'camera-dropped: the camera\'s own metadata is back: {now}')
        case('camera-automatic', False, source=tagged, automatic={'rights': 'Somebody', 'creator': 'Me', 'keywords': []})
        case('camera-rating-cleared', True, meta(rating=0), tagged)
        case('camera-place-cleared', True, meta(location=None), tagged)
        case('camera-word-removed', True, lambda i, p, x: e.ask(cmd='keywords_set', imgid=i, remove=['camera word']), tagged)
    else:
        print('SKIP camera metadata cases: exiftool is not installed')


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    binary = ap.parse_args().engine.resolve()
    with tempfile.TemporaryDirectory(prefix='immage-0460-') as tmp:
        root = Path(tmp)
        models = root / 'models'
        models.mkdir()
        configdir_case(binary, root, ['--models', str(models), '--thumb-threads', '3'], 'threads-3')
        configdir_case(binary, root, ['--thumb-threads', '3'], 'threads-no-models')
        configdir_case(binary, root, ['--thumb-threads', '99'], 'threads-clamped')

        work = root / 'history'
        work.mkdir()
        photo = work / 'photo.jpg'
        shutil.copy(ROOT / 'app/sample/stairs-to-mountain.jpg', photo)
        xmp = Path(str(photo) + '.xmp')
        e = Engine(binary, work, ['--thumb-threads', '2'])
        try:
            for n, ok in [(0, False), (1, True), (8, True), (9, False)]:
                r = e.ask(cmd='thumb_threads', threads=n)
                check(bool(r.get('ok')) == ok, f'thumb_threads {n} {"accepted" if ok else "refused"}: {r}')
            r = e.ask(cmd='open', path=str(photo))
            imgid = r['imgid']
            # edits count only once the open photo's auto-applied baseline ends (Session.endBaseline)
            e.ask(cmd='baseline_end')
            e.ask(cmd='set', op='exposure', enabled=True, params={'exposure': 0.8})
            r = e.ask(cmd='history_discard', imgid=imgid)
            check(not r.get('ok') and 'close the photo first' in r.get('error', ''), f'discard refuses an open photo: {r}')
            e.ask(cmd='save')
            e.ask(cmd='close')
            check(e.ask(cmd='meta', imgid=imgid)['image']['edited'] is True, 'the edit is saved and the photo is edited')
            check(sidecar_has_history(xmp), 'the sidecar holds the exposure step')

            token = e.ask(cmd='paste_batch', action='begin', token=0, imgids=[imgid])['token']
            r = e.ask(cmd='history_discard', imgid=imgid)
            check(r.get('ok') and r.get('edited') is False, f'discard reports the photo unedited: {r}')
            check(e.ask(cmd='meta', imgid=imgid)['image']['edited'] is False, 'meta agrees: unedited')
            check(not sidecar_has_history(xmp), 'the sidecar no longer holds the exposure step')
            check(e.ask(cmd='paste_batch', action='commit', token=token).get('ok'), 'the snapshot commits')
            r = e.ask(cmd='paste_batch', action='undo', token=token)
            check(r.get('ok'), f'undo of the discard: {r}')
            check(e.ask(cmd='meta', imgid=imgid)['image']['edited'] is True, 'undo brings the edit back')
            check(sidecar_has_history(xmp), 'undo restores the sidecar history')
            r = e.ask(cmd='paste_batch', action='redo', token=token)
            check(r.get('ok'), f'redo of the discard: {r}')
            check(e.ask(cmd='meta', imgid=imgid)['image']['edited'] is False, 'redo discards again')
            check(not xmp.exists(), 'redo removes the sidecar again')
            e.ask(cmd='paste_batch', action='release', token=token)
            r = e.ask(cmd='history_discard', imgid=999999)
            check(not r.get('ok'), f'discard of an unknown photo errors: {r}')
            reset_sidecar_cases(e, work)
        finally:
            e.quit()
    print(f'{len(failures)} failure(s)')
    return 1 if failures else 0


sys.exit(main())
