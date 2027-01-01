#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""Drafts from the reduced copy of a large RAW (session_drag_ready).

On a RAW of 6144 px or more on its long edge, a `draft` render with
`reduced` or `quick` comes from a reduced mosaic copy.
Checks that such a draft reports the full RAW's size, follows edits, stays
close to a draft from the full RAW, that a quick frame too large for the
copy is drawn smaller and one for a zoomed view is declined, that demosaic is
held on the CPU only while nothing up to it changes, and, given a second RAW, that a newly opened photo gets its own copy.

Needs a camera RAW of 6144 px or more (--raw or IMMAGE_TEST_RAW; a second
one, of another photo, with --raw2 or IMMAGE_TEST_RAW2), copied to a
temporary folder so no sidecar is written beside it. CPU only.
"""
import argparse, json, os, pathlib, selectors, shutil, subprocess, sys, tempfile

root = pathlib.Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--build', type=pathlib.Path, default=root / 'build')
parser.add_argument('--raw', type=pathlib.Path, default=os.environ.get('IMMAGE_TEST_RAW'))
parser.add_argument('--raw2', type=pathlib.Path, default=os.environ.get('IMMAGE_TEST_RAW2'))
args = parser.parse_args()
if not args.raw or not args.raw.exists():
    print('SKIP no camera RAW (--raw or IMMAGE_TEST_RAW)')
    sys.exit(0)
build = args.build.resolve()
W, H = 1400, 900

failures = 0


def check(cond, what):
    global failures
    print(('ok   ' if cond else 'FAIL ') + what)
    failures += not cond


with tempfile.TemporaryDirectory(prefix='immage-reduced-raw-') as t:
    tmp = pathlib.Path(t)
    child = subprocess.Popen(
        [str(build / 'bin/darktable-engine'), '--core', '--configdir', str(tmp / 'config'),
         '--cachedir', str(tmp / 'cache'), '--datadir', str(build / 'share/darktable'),
         '--moduledir', str(build / 'lib/darktable'), '--disable-opencl', '-d', 'perf', '--conf', 'opencl=false'],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=(tmp / 'engine.log').open('w'), text=True,
        env=os.environ | {'XDG_DATA_HOME': str(tmp / 'data')})
    poll = selectors.DefaultSelector()
    poll.register(child.stdout, selectors.EVENT_READ)
    n = 0

    def ask(**req):
        child.stdin.write(json.dumps(req) + '\n')
        child.stdin.flush()
        assert poll.select(300), 'engine response timed out'
        return json.loads(child.stdout.readline())

    def frame(**req):
        global n
        n += 1
        out = tmp / f'{n}.rgba'
        r = ask(cmd='render', rgba=str(out), **req)
        return r, (out.read_bytes() if r.get('ok') else b'')

    def mean(a):
        return sum(a[i] for i in range(0, len(a), 4 * 97)) / max(1, len(range(0, len(a), 4 * 97)))

    def opened(raw, name):
        photo = tmp / name
        shutil.copyfile(raw, photo)
        r = ask(cmd='open', path=str(photo))
        assert r.get('ok'), r
        return r

    try:
        opened(args.raw, 'a' + args.raw.suffix)
        full, _ = frame(width=W, height=H)
        assert full.get('ok'), full
        fw, fh = full['full_width'], full['full_height']
        r, small = frame(width=W, height=H, draft=True, reduced=True)
        assert r.get('ok'), r
        big = max(fw, fh) >= 6144
        if not big:
            print(f'SKIP {args.raw.name} is {fw}x{fh}: no reduced copy under 6144 px')
            sys.exit(0)
        check(abs(r['full_width'] - fw) <= 0.005 * fw and abs(r['full_height'] - fh) <= 0.005 * fh,
              f'a reduced draft reports the full size ({r["full_width"]}x{r["full_height"]} for {fw}x{fh})')
        r2, whole = frame(width=W, height=H, draft=True)
        assert r2.get('ok'), r2
        diff = sum(abs(small[i] - whole[i]) for i in range(0, min(len(small), len(whole)), 4 * 31)) \
            / len(range(0, min(len(small), len(whole)), 4 * 31))
        check(r['width'] == r2['width'] and diff < 12, f'it is close to a draft from the full RAW (mean |d| {diff:.1f}/255)')
        assert ask(cmd='set', op='exposure', params={'exposure': 1.0}, enabled=True).get('ok')
        r3, brighter = frame(width=W, height=H, draft=True, reduced=True)
        check(r3.get('ok') and r3.get('hash') != r.get('hash') and mean(brighter) > mean(small) + 5,
              'a reduced draft follows an edit')
        r4, _ = frame(width=3600, height=2400, draft=True, quick=True)
        check(r4.get('ok') and r4['width'] < 3600 and r4['height'] < 2400,
              f'a quick frame too large for the copy is drawn smaller ({r4.get("width")}x{r4.get("height")})')
        r5, _ = frame(width=W, height=H, draft=True, quick=True, scale=0.5, x=0, y=0)
        check(not r5.get('ok') and 'no reduced raw' in r5.get('error', ''), 'a zoomed quick frame is declined')

        # demosaic's place, from the log: held on the CPU when its output can be used again
        def places():
            return [line.rsplit('demosaic ', 1)[1].strip() for line in (tmp / 'engine.log').read_text().splitlines()
                    if 'reduced raw: demosaic' in line]

        def drag(op, moves, **how):
            at = len(places())
            for params in moves:
                r = ask(cmd='set', op=op, params=params, enabled=True)
                assert r.get('ok'), r
                r, _ = frame(width=W, height=H, draft=True, **how)
                assert r.get('ok'), r
            return places()[at:]

        def release():
            assert frame(width=W, height=H)[0].get('ok')

        cpu, gpu = 'kept on the CPU', 'free to use the GPU'
        rotate = [{'rotation': a} for a in (1.0, 2.0, 3.0)]
        white = [{'red': v} for v in (1.5, 1.6, 1.7)]
        release()
        got = drag('ashift', rotate, reduced=True)
        check(got[1:] == [cpu, cpu], f'a Rotate drag keeps demosaic on the CPU {got}')
        release()
        got = drag('temperature', white, reduced=True)
        check(got == [gpu] * 3, f'a white balance drag after it does not {got}')
        # the release differs from the drag's last move
        assert ask(cmd='set', op='temperature', params={'red': 1.8}, enabled=True).get('ok')
        release()
        got = drag('ashift', rotate[:2], reduced=True)
        check(got == [cpu, cpu], f'the next Rotate drag keeps it from its first move {got}')
        release()
        got = drag('highlights', [{'clip': v} for v in (0.9, 0.8)], reduced=True)
        check(got == [gpu] * 2, f'a highlights drag does not {got}')
        release()
        got = drag('hotpixels', [{'strength': 0.5}], quick=True)
        check(got == [gpu], f'nor a quick frame after Hot Pixels {got}')
        if args.raw2 and args.raw2.exists():
            ask(cmd='close')
            opened(args.raw2, 'b' + args.raw2.suffix)
            r6, other = frame(width=W, height=H, draft=True)
            r7, otherSmall = frame(width=W, height=H, draft=True, reduced=True)
            d = sum(abs(other[i] - otherSmall[i]) for i in range(0, min(len(other), len(otherSmall)), 4 * 31)) \
                / max(1, len(range(0, min(len(other), len(otherSmall)), 4 * 31)))
            check(r7.get('ok') and d < 12, f'a second photo gets its own reduced copy (mean |d| {d:.1f}/255)')
        else:
            print('SKIP a second photo (--raw2 or IMMAGE_TEST_RAW2)')
    finally:
        try:
            ask(cmd='quit')
            child.wait(30)
        except Exception:
            child.kill()

sys.exit(1 if failures else 0)
