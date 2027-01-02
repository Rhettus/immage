#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""A sharp frame stopped by cancel_render leaves nothing half-done behind.

With Capture Sharpening on, the full pipe's frame is stopped mid-demosaic
(between sharpening passes, the darktable patch in capture.c) and the next
frame of the same settings must match one from an engine that was never
stopped: a partly sharpened demosaic output must not be kept in the cache.
Also checks a cancel that arrives before its render fails it at once, and
that a later render is not touched by an older cancel.

Needs a camera RAW (--raw or IMMAGE_TEST_RAW), copied to a temporary folder
so no sidecar is written beside it. CPU only.
"""
import argparse, json, os, pathlib, selectors, shutil, subprocess, sys, tempfile, time

root = pathlib.Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--build', type=pathlib.Path, default=root / 'build')
parser.add_argument('--raw', type=pathlib.Path, default=os.environ.get('IMMAGE_TEST_RAW'))
args = parser.parse_args()
if not args.raw or not args.raw.exists():
    print('SKIP no camera RAW (--raw or IMMAGE_TEST_RAW)')
    sys.exit(0)
build = args.build.resolve()
W, H = 1400, 900


class Engine:
    def __init__(self, tmp: pathlib.Path, name: str):
        d = tmp / name
        d.mkdir()
        self.log = (d / 'engine.log').open('w')
        self.child = subprocess.Popen(
            [str(build / 'bin/darktable-engine'), '--core', '--configdir', str(d / 'config'),
             '--cachedir', str(d / 'cache'), '--datadir', str(build / 'share/darktable'),
             '--moduledir', str(build / 'lib/darktable'), '--disable-opencl', '--conf', 'opencl=false'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.log, text=True,
            env=os.environ | {'XDG_DATA_HOME': str(d / 'data')})
        self.poll = selectors.DefaultSelector()
        self.poll.register(self.child.stdout, selectors.EVENT_READ)

    def send(self, data):
        self.child.stdin.write(json.dumps(data) + '\n')
        self.child.stdin.flush()

    def reply(self, timeout=300):
        assert self.poll.select(timeout), 'engine response timed out'
        return json.loads(self.child.stdout.readline())

    def ok(self, data):
        self.send(data)
        r = self.reply()
        assert r.get('ok'), r
        return r

    def close(self):
        try:
            self.send({'cmd': 'quit'})
            self.child.wait(30)
        except Exception:
            self.child.kill()
        self.log.close()


def prepare(e: Engine, photo: pathlib.Path):
    e.ok({'cmd': 'open', 'path': str(photo)})
    e.ok({'cmd': 'set', 'op': 'demosaic', 'params': {'cs_enabled': 1}, 'enabled': True})


def stop_mid_render(e: Engine, full: float):
    e.send({'cmd': 'render', 'id': 2, 'width': W, 'height': H, 'rgba': str(tmp / 'b.rgba')})
    time.sleep(max(0.3, full * 0.4))
    t0 = time.monotonic()
    e.send({'cmd': 'cancel_render', 'id': 2})
    r = e.reply()
    stopped = time.monotonic() - t0
    check(not r.get('ok') and r.get('error') == 'canceled',
          f'a render under way is stopped ({stopped:.1f} s after the cancel)')


failures = 0


def check(cond, what):
    global failures
    print(('ok   ' if cond else 'FAIL ') + what)
    failures += not cond


with tempfile.TemporaryDirectory(prefix='immage-sharp-cancel-') as t:
    tmp = pathlib.Path(t)
    photo = tmp / args.raw.name
    shutil.copyfile(args.raw, photo)

    ref = Engine(tmp, 'reference')
    try:
        prepare(ref, photo)
        t0 = time.monotonic()
        r = ref.ok({'cmd': 'render', 'width': W, 'height': H, 'rgba': str(tmp / 'ref.rgba')})
        full = time.monotonic() - t0
        want = (tmp / 'ref.rgba').read_bytes()
        print(f'     reference frame {r["width"]}x{r["height"]} in {full:.1f} s')
    finally:
        ref.close()

    e = Engine(tmp, 'canceled')
    try:
        prepare(e, photo)
        # a cancel before its render: the render fails at once
        e.send({'cmd': 'cancel_render', 'id': 1})
        e.send({'cmd': 'render', 'id': 1, 'width': W, 'height': H, 'rgba': str(tmp / 'a.rgba')})
        r = e.reply()
        check(not r.get('ok') and r.get('error') == 'canceled', 'a cancel sent first fails its render')

        # stopped while it renders: well inside demosaic for a large RAW. a
        # frame this fast may be over before the cancel lands
        if full < 1.0:
            print(f'SKIP a render under way is stopped: the frame takes {full:.1f} s')
        else:
            stop_mid_render(e, full)

        # the same settings again, with a newer id the old cancel does not reach
        r = e.ok({'cmd': 'render', 'id': 3, 'width': W, 'height': H, 'rgba': str(tmp / 'c.rgba')})
        check((tmp / 'c.rgba').read_bytes() == want,
              'the next frame matches one from an engine never stopped')
        r = e.ok({'cmd': 'render', 'width': W, 'height': H, 'rgba': str(tmp / 'd.rgba')})
        check((tmp / 'd.rgba').read_bytes() == want, 'a frame without an id matches as well')
    finally:
        e.close()

sys.exit(1 if failures else 0)
