#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""`immage process` against a real engine, with no display.

    python3 -I verify/command-line.py PHOTO [--immage BIN] [--engine BIN]

PHOTO is a RAW; it is copied and never written to. The app's data folder is
the build's own (build/app-runtime for a debug build). Needs ImageMagick.
"""
import argparse
import fcntl
import hashlib
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RUNTIME = ROOT / 'build/app-runtime'
LOOKS = ROOT / 'app/looks'


def snapshot(folder):
    return {str(p.relative_to(folder)): (hashlib.sha1(p.read_bytes()).hexdigest(), p.stat().st_mtime_ns)
            for p in sorted(folder.rglob('*')) if p.is_file()}


def difference(a, b):
    r = subprocess.run(['compare', '-metric', 'AE', a, b, 'null:'], stdout=-1, stderr=-1, text=True)
    return float(r.stderr.split()[0])


def mean(path, channel):
    return float(subprocess.run(['magick', path, '-colorspace', 'HSL', '-format', f'%[fx:mean.{channel}]', 'info:'],
                                stdout=-1, text=True, check=True).stdout)


# presets and the new-photo defaults, through the page's code in QuickJS:
# the same pixels as that code under Node (command-line-parity.mjs)
def presets_check(immage, work, raw, photos, before, env, args):
    listed = subprocess.run([args.immage, 'presets', 'list', '--json'], env=env, cwd=work, stdout=-1, stderr=-1, text=True)
    assert listed.returncode == 0, listed.stderr
    ids = [p['id'] for p in json.loads(listed.stdout)['presets']]
    assert 'builtin:Default' in ids and 'builtin:B&W Contrast' in ids, ids
    print('ok  presets list')

    small = ['--format', 'png', '--long-edge', 600]
    immage(raw, '--out', 'preset.png', '--preset', 'b&w contrast', '--no-defaults', *small)
    immage(raw, '--out', 'defaults.png', *small)
    immage(raw, '--out', 'both.png', '--preset', 'builtin:B&W Contrast', *small)
    immage(raw, '--out', 'bare.png', '--no-defaults', *small)
    assert mean(work / 'preset.png', 'g') < 1e-4, 'B&W Contrast left colour'
    assert difference(work / 'defaults.png', work / 'bare.png') > 1000, 'the new-photo defaults changed nothing'
    assert snapshot(photos) == before, 'a preset changed the photos folder'
    node = work / 'node'
    node.mkdir()
    r = subprocess.run(['node', ROOT / 'verify/command-line-parity.mjs', raw, node], stdout=-1, stderr=-1, text=True, timeout=600)
    assert r.returncode == 0, r.stderr
    for name in ('preset', 'defaults', 'both'):
        assert difference(work / f'{name}.png', node / f'{name}.png') == 0, f'{name}: not as the app makes it'
    print('ok  --preset and the new-photo defaults, as the app applies them')

    # the user's own presets, by name and Group/Name; a name in two groups is asked for by id
    kept = RUNTIME / 'presets.json'
    old = kept.read_bytes() if kept.exists() else None
    try:
        kept.write_text(json.dumps({'version': 3, 'presets': [
            {'id': 'u1', 'name': 'Mono', 'group': 'Mine', 'values': {'bw_mode': 1}},
            {'id': 'u2', 'name': 'Twin', 'group': 'A', 'values': {'exposure': 1}},
            {'id': 'u3', 'name': 'Twin', 'group': 'B', 'values': {'exposure': -1}},
            {'id': 'u4', 'name': 'Raw mono', 'group': 'Mine', 'values': {'bw_mode': 1}, 'rawOnly': True}]}))
        immage(raw, '--out', 'mine.png', '--preset', 'Mine/Mono', '--no-defaults', *small)
        assert mean(work / 'mine.png', 'g') < 1e-4
        r = immage(raw, '--out', 'twin.png', '--preset', 'Twin', '--no-defaults', *small, code=1)
        assert 'u2, u3' in r.stderr, r.stderr
        immage(raw, '--out', 'twin.png', '--preset', 'u3', '--no-defaults', *small)
        assert mean(work / 'twin.png', 'b') < mean(work / 'bare.png', 'b')
        # a RAW-only preset leaves a photo that is not RAW as it is, and says so
        r = immage(work / 'bare.png', '--out', 'notraw.png', '--preset', 'u4', '--no-defaults', *small)
        assert 'for RAW photos only' in r.stderr, r.stderr
        assert mean(work / 'notraw.png', 'g') > 1e-3
    finally:
        if old is None: kept.unlink(missing_ok=True)
        else: kept.write_bytes(old)
    print('ok  your own presets')


def size(path):
    w, h = subprocess.run(['identify', '-format', '%w %h', path], stdout=-1, check=True, text=True).stdout.split()
    return int(w), int(h)


# export presets: the dialog's own code for the frame and the file name,
# under the options typed; the app's export-presets.json is put back after
def export_presets_check(immage, work, raw, photos, before, env, args):
    kept = RUNTIME / 'export-presets.json'
    old = kept.read_bytes() if kept.exists() else None
    border = {'id': 'b', 'identical': True, 'top': 10, 'left': 10, 'right': 10, 'bottom': 10, 'unit': 'short', 'color': '#ff0000'}
    try:
        kept.write_text(json.dumps({'version': 1, 'presets': [
            {'id': 'e1', 'name': 'Red Frame', 'settings': {'format': 'png', 'bpp': 8, 'resize': True, 'longEdge': 300,
                                                           'naming': 'custom', 'customName': 'Run', 'borders': [border]}},
            {'id': 'e2', 'name': 'Twin', 'settings': {}}, {'id': 'e3', 'name': 'twin', 'settings': {}}]}))
        listed = subprocess.run([args.immage, 'presets', 'list', '--export', '--json'], env=env, cwd=work, stdout=-1, stderr=-1, text=True)
        assert listed.returncode == 0, listed.stderr
        ids = [p['id'] for p in json.loads(listed.stdout)['presets']]
        assert 'builtin:web' in ids and 'e1' in ids, ids
        print('ok  presets list --export')

        immage(raw, '--out', 'framed', '--export-preset', 'red frame', '--no-defaults')
        out = work / 'framed/Run-001.png'
        assert max(size(out)) == 300, size(out)
        corner = subprocess.run(['convert', out, '-format', '%[pixel:p{1,1}]', 'info:'], stdout=-1, check=True, text=True).stdout
        assert corner in ('srgb(255,0,0)', 'red'), corner
        print('ok  --export-preset: format, size, frame and name')

        # the options typed win over the preset's, and a file name over its naming
        immage(raw, '--out', 'framed/mine.jpg', '--export-preset', 'e1', '--long-edge', 200, '--no-defaults')
        assert max(size(work / 'framed/mine.jpg')) == 200
        r = immage(raw, '--out', 'framed', '--export-preset', 'Twin', '--no-defaults', code=1)
        assert 'e2, e3' in r.stderr, r.stderr
        immage(raw, '--out', 'framed', '--export-preset', 'No Such', '--no-defaults', code=1)
        # a built-in with texts filled in from the photo
        immage(raw, '--out', 'framed', '--export-preset', 'Frame with EXIF', '--no-defaults')
        w, h = size(work / f'framed/{raw.stem}.jpg')
        assert max(w, h) == 2048, (w, h)
        assert snapshot(photos) == before, 'an export preset changed the photos folder'
        print('ok  --export-preset under typed options, built-ins')
    finally:
        if old is None: kept.unlink(missing_ok=True)
        else: kept.write_bytes(old)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('photo', type=Path)
    ap.add_argument('--immage', type=Path, default=ROOT / 'app/src-tauri/target/debug/immage')
    ap.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    args = ap.parse_args()

    work = Path(tempfile.mkdtemp(prefix='immage-command-line-'))
    env = {k: v for k, v in os.environ.items() if k not in ('DISPLAY', 'WAYLAND_DISPLAY')}
    env['DT_ENGINE_BIN'] = str(args.engine)

    def immage(*a, code=0):
        r = subprocess.run([args.immage, 'process', *map(str, a)], env=env, cwd=work, stdout=-1, stderr=-1, text=True)
        assert r.returncode == code, (a, r.returncode, r.stdout, r.stderr)
        return r

    def left():
        d = RUNTIME / 'command-line'
        return sorted(p.name for p in d.iterdir() if p.name.startswith('run-') and not p.name.endswith('.engine.log')) if d.exists() else []

    def logs():
        d = RUNTIME / 'command-line'
        return set(d.glob('run-*.engine.log')) if d.exists() else set()

    try:
        photos = work / 'my phötos'
        (photos / 'sub').mkdir(parents=True)
        raw = photos / f'one{args.photo.suffix}'
        shutil.copy(args.photo, raw)
        os.link(raw, photos / 'sub' / f'two{args.photo.suffix}')
        # not a store darktable can read: any touch of it shows
        (photos / (raw.name + '.dtdata')).write_bytes(b'not read')
        before = snapshot(photos)
        look = sorted(LOOKS.glob('*/*Black and White*.dtstyle'))[0]
        small = ['--no-defaults', '--format', 'png', '--long-edge', 600]

        r = immage(photos, '--recursive', '--out', 'out', '--json', *small)
        lines = [json.loads(x) for x in r.stdout.splitlines()]
        assert [x.get('status') for x in lines] == ['saved', 'saved', None], lines
        assert lines[-1] == {'ok': True, 'saved': 2, 'skipped': 0, 'failed': 0}, lines
        assert difference(work / 'out/one.png', work / 'out/two.png') == 0
        print('ok  folder, subfolders, JSON lines')

        r = immage(raw, '--out', 'out', *small)
        assert r.stdout.strip() == str(work / 'out/one-1.png'), r.stdout
        r = immage(raw, '--out', 'out', '--conflict', 'skip', *small)
        assert r.stdout == '' and '1 skipped' in r.stderr
        immage(raw, '--out', 'out/one.png', '--conflict', 'overwrite', '--look', look, *small)
        assert difference(work / 'out/one.png', work / 'out/two.png') > 1000
        assert not (work / 'out/one-2.png').exists()
        print('ok  unique, skip, overwrite')

        immage(raw, '--out', 'cli.jpg', '--no-defaults', '--look', look, '--long-edge', 600, '--quality', 100)
        saturation = subprocess.run(['magick', work / 'cli.jpg', '-colorspace', 'HSL', '-channel', 'G', '-separate',
                                     '-format', '%[fx:mean]', 'info:'], stdout=-1, text=True, check=True).stdout
        print('ok  look by file (mean saturation', saturation + ')')
        assert snapshot(photos) == before, 'process changed the photos folder'
        print('ok  the photos folder is as it was, times included')

        # saving, then the saved edit read from another photo's sidecar
        edited = work / 'edited'
        edited.mkdir()
        shutil.copy(args.photo, edited / raw.name)
        immage(edited / raw.name, '--out', 'saved.png', '--look', look, '--save-edits', *small)
        xmp = edited / (raw.name + '.xmp')
        assert xmp.is_file() and difference(work / 'saved.png', work / 'out/one.png') == 0
        immage(edited / raw.name, '--out', 'again.png', *small)
        immage(raw, '--xmp', xmp, '--out', 'xmp.png', *small)
        for f in ('again.png', 'xmp.png'):
            assert difference(work / f, work / 'saved.png') == 0, f
        assert snapshot(photos) == before
        print('ok  --save-edits, and its sidecar through --xmp')

        # a photo that cannot be read does not stop the rest
        bad = work / 'bad'
        bad.mkdir()
        (bad / 'a.orf').write_bytes(b'not a photo')
        os.link(raw, bad / raw.name)
        had = logs()
        # nor does a name in another encoding (Linux only: macOS refuses to make one)
        latin1 = sys.platform.startswith('linux')
        if latin1: os.link(raw, os.fsencode(bad) + b'/caf\xe9.orf')
        r = immage(bad, '--out', 'out3', '--json', *small, code=1)
        assert json.loads(r.stdout.splitlines()[-1]) == {'ok': False, 'saved': 1, 'skipped': 0, 'failed': 1 + latin1}, r.stdout
        assert not latin1 or 'not UTF-8' in r.stderr, r.stderr
        kept = logs() - had
        assert len(kept) == 1 and f'{next(iter(kept)).name}\n' in r.stderr and 'engine log: ' in r.stderr, (kept, r.stderr)
        for k in kept: k.unlink()
        had = logs()
        immage(raw, '--out', 'nolog.png', *small)
        assert logs() == had, 'a run without failures kept its log'
        print('ok  one damaged photo')

        # runs at the same time, two of them saving
        jobs = [subprocess.Popen([args.immage, 'process', str(p), '--out', f'par{n}.png', *map(str, small), *more],
                                 env=env, cwd=work, stdout=-1, stderr=-1, text=True)
                for n, (p, more) in enumerate([(raw, []), (edited / raw.name, ['--look', str(look), '--save-edits']),
                                               (raw, []), (bad / raw.name, ['--look', str(look), '--save-edits'])])]
        codes = []
        for j in jobs:
            _, err = j.communicate()
            codes.append(j.returncode)
            assert j.returncode == 0 or (j.returncode == 3 and 'another --save-edits run' in err), err
        # the two saving ones exclude each other; whichever starts second may be turned away
        assert codes[0] == codes[2] == 0 and 0 in (codes[1], codes[3]), codes
        assert left() == [], left()
        print('ok  four runs at once')

        # one --save-edits run at a time
        (RUNTIME / 'command-line').mkdir(parents=True, exist_ok=True)
        with open(RUNTIME / 'command-line/save-edits.lock', 'a') as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            r = immage(edited / raw.name, '--out', 'second.png', '--look', look, '--save-edits', *small, code=3)
            assert 'another --save-edits run' in r.stderr, r.stderr
            immage(raw, '--out', 'plain.png', *small)
        print('ok  a second --save-edits run waits its turn')

        # beside a running app: its lock and an engine on its own data
        RUNTIME.mkdir(parents=True, exist_ok=True)
        with open(RUNTIME / 'instance.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_SH)
            engine = subprocess.Popen([args.engine, '--core', '--configdir', RUNTIME / 'config', '--cachedir', RUNTIME / 'cache'],
                                      stdin=-1, stdout=-1, stderr=subprocess.DEVNULL, text=True)
            try:
                engine.stdin.write('{"cmd":"version"}\n')
                engine.stdin.flush()
                engine.stdout.readline()
                immage(raw, '--out', 'beside.png', *small)
                assert difference(work / 'beside.png', work / 'out/two.png') == 0
                immage(raw, '--out', 'no.png', '--look', look, '--save-edits', *small, code=3)
                assert not (work / 'no.png').exists()
            finally:
                engine.stdin.write('{"cmd":"quit"}\n')
                engine.stdin.flush()
                engine.wait(30)
        print('ok  beside a running engine; --save-edits refused there')

        # killed: the photos stay as they are and the next run clears its copy
        assert left() == [], left()
        p = subprocess.Popen([args.immage, 'process', photos, '--recursive', '--out', 'killed', '--look', look, *map(str, small)],
                             env=env, cwd=work, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
        p.stderr.readline()
        time.sleep(0.5)
        p.send_signal(signal.SIGKILL)
        p.wait()
        assert left(), 'the killed run left nothing to clear'
        assert snapshot(photos) == before
        immage(raw, '--out', 'after.png', *small)
        assert left() == [], left()
        print('ok  a killed run')

        for a in (['--out', 'x'], [raw, '--out', 'x', '--preset'], [raw, '--out', 'x', '--no-defaults', '--format', 'gif'],
                  [photos, '--out', photos, '--no-defaults'], [photos, '--out', 'x.jpg', '--no-defaults']):
            immage(*a, code=2)
        immage(work / 'none.orf', '--out', 'x', '--no-defaults', code=1)
        immage(raw, '--out', 'x', '--no-defaults', '--look', 'No Such Look', code=1)
        assert not (work / 'x').exists()
        immage(raw, '--out', 'x', '--preset', 'No Such Preset', code=1)
        assert not (work / 'x').exists()
        print('ok  wrong arguments')

        presets_check(immage, work, raw, photos, before, env, args)
        export_presets_check(immage, work, raw, photos, before, env, args)
        print('ALL OK')
    finally:
        shutil.rmtree(work)


main()
