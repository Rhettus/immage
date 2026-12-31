#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check that idle AI models are let go, and never while they run.

IMMAGE_TEST_AI_IDLE_MS=1 makes the idle time shorter than one run, so the
engine tries to release its models at every quiet moment (Linux). Groups:

  raw, rgb  AI Denoise in place and its preview, of a raw and of a TIFF

Each checks that the model stays while it runs, goes afterwards, and gives the
same result once loaded again. A group without its model says SKIP. No GUI.

    python3 -I verify/model-idle-release.py [GROUP...] --raw A_SMALL_BAYER_RAW"""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
es = __import__('engine_session')


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class Run:
    def __init__(self, args, work, report, line, models):
        self.work, self.report, self.line = work, report, line
        self.eng = es.Eng(args.engine, work / 'eng', models=models)

    def log(self):
        return (self.work / 'eng/engine.log').read_text(errors='replace')

    def count(self):
        return self.log().count(self.line)

    def check(self, ok, text):
        (self.report.ok if ok else self.report.fail)(text)

    def rss(self):
        return es.rss_kib(self.eng.child.pid) >> 10

    def quiet(self, request, least=0, timeout=240):
        """Tagged requests until `least` seconds have gone by, always one more
        waiting than running, so that the model is in use throughout. Nothing
        else is asked: the main loop is quiet and looks for idle models every
        2 s. The last reply; `self.during` is whether one went meanwhile."""
        start, before, tags, reply = time.monotonic(), self.count(), [], None
        send = lambda: tags.append(self.eng.tagged_send(request))
        send()
        if least:
            send()
        while tags:
            self.during = self.count() - before
            assert time.monotonic() - start < timeout, 'no reply'
            self.eng.pump(0.1)
            got = self.eng.tagged.get(tags[0])
            if got and not got[1].get('progress'):
                reply = self.eng.tagged.pop(tags.pop(0))[1]
                assert reply.get('ok'), reply
                if least and time.monotonic() - start < least:
                    send()
            assert self.eng.alive(), self.eng.exit_text()
        self.took = time.monotonic() - start
        return reply

    def turn(self, what, run, quiet=True):
        """run() twice, with a release after each: the same result both times.
        quiet: it is a run by quiet(), long enough for the loop to look."""
        got = []
        for _ in range(2):
            before = self.count()
            got.append(run())
            if quiet:
                self.check(self.took > 2.5 and not self.during,
                           f'{what}: the model stays while it runs ({self.took:.1f} s, more than 2.5)')
            held, end = self.rss(), time.monotonic() + 15
            while self.count() == before and time.monotonic() < end:
                time.sleep(0.2)
            self.check(self.count() > before, f'{what}: it goes once idle ({held} MB -> {self.rss()} MB)')
        self.check(got[0] == got[1], f'{what}: the same result once loaded again')


def denoise(args, work, report, photo):
    run = Run(args, work, report, 'denoise idle release', args.models)
    try:
        imgid = run.eng.ok({'cmd': 'open', 'path': str(photo)}, 60)['imgid']

        def plane():
            run.eng.ok({'cmd': 'aidenoise_cache', 'clear': True})
            return sha(run.quiet({'cmd': 'aidenoise_prepare', 'imgid': imgid})['file'])
        run.turn(f'{photo.suffix} in place', plane)

        def preview():
            # the other size first, so that the last result is not the one kept
            for size in (200, 256):
                out = work / 'p.rgba'
                run.eng.ok({'cmd': 'ai_denoise_preview', 'imgid': imgid, 'u': 0.5, 'v': 0.5, 'size': size,
                            'inplace': True, 'out': str(out)}, 120)
            return sha(out)
        run.turn(f'{photo.suffix} preview', preview, quiet=False)
    finally:
        run.eng.shutdown()


def raw(args, work, report):
    if not args.raw or not (args.models / 'rawdenoise-nind').is_dir():
        return print('SKIP raw: no --raw photo or model')
    photo = work / args.raw.name
    shutil.copyfile(args.raw, photo)
    denoise(args, work, report, photo)


def rgb(args, work, report):
    if not (args.models / 'denoise-nind').is_dir():
        return print('SKIP rgb: no model')
    photo = work / 'photo.tif'
    photo.write_bytes(es.tiff(1200, 800))
    denoise(args, work, report, photo)


GROUPS = {'raw': raw, 'rgb': rgb}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('groups', nargs='*', help=', '.join(GROUPS))
    ap.add_argument('--engine', type=Path, default=es.ROOT / 'build/bin/darktable-engine')
    ap.add_argument('--models', type=Path, default=es.ROOT / 'build/ai-models')
    ap.add_argument('--raw', type=Path, help='a small Bayer raw')
    args = ap.parse_args()
    assert not set(args.groups) - set(GROUPS), f'groups are {", ".join(GROUPS)}'
    print(es.require_memory('measuring'))
    os.environ['IMMAGE_TEST_AI_IDLE_MS'] = '1'
    report = es.Report()
    for name in args.groups or GROUPS:
        with tempfile.TemporaryDirectory(prefix='model-idle-', dir=es.ROOT / 'build') as tmp:
            GROUPS[name](args, Path(tmp), report)
    return 1 if report.failures else 0


if __name__ == '__main__':
    sys.exit(main())
