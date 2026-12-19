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
   capture time, another program's data, or a virtual copy.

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

    def case(name, kept, prepare=None, source=None):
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
        r = e.ask(cmd='history_discard', imgid=imgid)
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

    if shutil.which('exiftool'):
        # what the camera wrote is in the photo; the sidecar only repeats it
        tagged = work / 'source.jpg'
        shutil.copy(ROOT / 'app/sample/stairs-to-mountain.jpg', tagged)
        subprocess.run(['exiftool', '-q', '-overwrite_original', '-Artist=Somebody', '-Copyright=Somebody',
                        '-EXIF:DateTimeOriginal=2024:05:06 07:08:09', '-GPSLatitude=48.5', '-GPSLatitudeRef=N',
                        '-GPSLongitude=2.25', '-GPSLongitudeRef=E', '-XMP:Rating=4', '-XMP:Subject=camera word',
                        str(tagged)], check=True)
        case('camera', False, source=tagged)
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
