#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check that idle AI models are let go, and never while they run.

IMMAGE_TEST_AI_IDLE_MS=1 makes the idle time shorter than one run, so the
engine tries to release its models at every quiet moment (Linux). Groups:

  raw, rgb  AI Denoise in place and its preview, of a raw and of a TIFF
  clip      Smart search's two CLIP models
  upscale   an upscaled export, on the export thread and on the main loop
            (a stand-in model that repeats each pixel; needs ImageMagick)
  others    on Linux: the threads of the other ways to a model: a denoised DNG,
            Generative remove, Select Object and Faces (a stand-in model)

Each checks that the model stays while it runs, goes afterwards, and gives the
same result once loaded again. A group without its model says SKIP. No GUI.

On Linux it also checks that no thread that ran a model is left: on an Apple M4
ONNX Runtime keeps gigabytes for such a thread until it ends
(model-thread-tables.c stands in for that; needs a C compiler).

    python3 -I verify/model-idle-release.py [GROUP...] --raw A_SMALL_BAYER_RAW --clip DIR"""
import argparse
import array
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
es = __import__('engine_session')


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def pixels(path):
    """The picture's own hash: the file also holds the time it was written."""
    return subprocess.run(['magick', 'identify', '-format', '%w %h %#', str(path)],
                          capture_output=True, text=True, check=True).stdout


class Run:
    def __init__(self, args, work, report, line, models):
        self.work, self.report, self.line, self.said = work, report, line, 0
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
        self.threads(what)

    def threads(self, what):
        if 'LD_PRELOAD' in os.environ:
            said = [l for l in self.log().splitlines() if '[tables]' in l]
            new, self.said = said[self.said:], len(said)
            self.check(any('a model on' in l for l in new) and new[-1].endswith('left 0'),
                       f'{what}: every thread that ran the model has ended ({new[-1] if new else "no model ran"})')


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


def tables(tmp):
    """model-thread-tables.c built and loaded into every engine from here on."""
    include, cc = es.ROOT / 'build/_deps/onnxruntime/include', shutil.which('cc')
    if sys.platform != 'linux' or not cc or not include.is_dir():
        return print('SKIP the threads a model ran on: Linux with a C compiler and ONNX Runtime\'s headers')
    lib = Path(tmp) / 'tables.so'
    subprocess.run([cc, '-shared', '-fPIC', '-O1', '-Wall', f'-I{include}', '-o', str(lib),
                    str(Path(__file__).with_name('model-thread-tables.c')), '-ldl'], check=True)
    os.environ['LD_PRELOAD'] = str(lib)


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


def clip(args, work, report):
    if not args.clip or not (args.clip / 'onnx/vision_model.onnx').is_file():
        return print('SKIP clip: no --clip model folder')
    (work / 'vision').write_bytes(array.array('f', [0.1] * (3 * 224 * 224)).tobytes())
    ids = [49406, 320, 2368, 49407] + [49407] * 73
    (work / 'text').write_bytes(array.array('q', ids + [1] * 4 + [0] * 73).tobytes())
    run = Run(args, work, report, 'CLIP idle release', args.models)
    try:
        for tower in ('text', 'vision'):
            run.turn(f'CLIP {tower}', lambda: run.quiet({'cmd': 'clip_embed', 'tower': tower, 'model_root':
                     str(args.clip), 'input': str(work / tower)}, least=5)['embedding'])
    finally:
        run.eng.shutdown()
    # with both loaded, the image model goes first and the text one stays
    idle = os.environ['IMMAGE_TEST_AI_IDLE_MS']
    os.environ['IMMAGE_TEST_AI_IDLE_MS'] = '1500'
    (work / 'both').mkdir()
    run = Run(args, work / 'both', report, 'CLIP idle release', args.models)
    try:
        for tower in ('vision', 'text'):
            run.quiet({'cmd': 'clip_embed', 'tower': tower, 'model_root': str(args.clip), 'input': str(work / tower)})
        used, seen = time.monotonic(), []
        while len(seen) < 2 and time.monotonic() - used < 25:
            time.sleep(0.2)
            if run.count() > len(seen):
                seen.append(time.monotonic() - used)
        lines = [l for l in run.log().splitlines() if run.line in l]
        report.ok('CLIP: the image model goes first, the text model waits ten times as long') \
            if len(lines) == 2 and '(vision)' in lines[0] and '(text)' in lines[1] and seen[0] < 8 and seen[1] >= 14 \
            else report.fail(f'CLIP: the order of release {seen} {lines}')
    finally:
        os.environ['IMMAGE_TEST_AI_IDLE_MS'] = idle
        run.eng.shutdown()


def upscale(args, work, report):
    depth = __import__('upscale-depth')
    package = work / 'models/upscale-realplksr'
    package.mkdir(parents=True)
    (package / 'config.json').write_text(json.dumps({
        'id': 'upscale-realplksr', 'name': 'repeats each pixel', 'task': 'upscale', 'backend': 'onnx',
        'version': '1.0', 'attributes': {'input_sizes': [depth.TILE]}}))
    (package / 'model_x2.onnx').write_bytes(depth.model(2))
    photo = work / 'a.tif'
    photo.write_bytes(es.tiff(6000, 4000))
    os.environ['IMMAGE_TEST_UPSCALE_CPU'] = '1'  # else it needs a GPU
    run = Run(args, work, report, 'upscale idle release', work / 'models')
    try:
        imgid = run.eng.ok({'cmd': 'import', 'files': [str(photo)]})['images'][0]['imgid']
        out = work / 'out.tif'
        ask = {'cmd': 'export', 'imgid': imgid, 'out': str(out), 'format': 'tiff', 'bpp': 16,
               'color_space': 'srgb', 'upscale': 2, 'provider': 'CPU'}

        def tagged():
            run.eng.ok({'cmd': 'export_hold', 'job': 1, 'imgids': [imgid]})
            run.quiet(ask | {'job': 1})
            return pixels(out)

        def direct():
            run.eng.ok(ask, 120)
            return pixels(out)
        run.turn('upscale on the export thread', tagged)
        run.turn('upscale on the main loop', direct, quiet=False)
    finally:
        run.eng.shutdown()


def others(args, work, report):
    if 'LD_PRELOAD' not in os.environ or not args.raw:
        return print('SKIP others: no --raw photo or no stand-in for the tables')
    depth = __import__('upscale-depth')
    photo = work / args.raw.name
    shutil.copyfile(args.raw, photo)
    pack = work / 'faces'
    (pack / 'models').mkdir(parents=True)
    (pack / 'engine/repeat').mkdir(parents=True)
    (pack / 'engine/repeat/config.json').write_text(json.dumps(
        {'id': 'repeat', 'name': 'repeats each pixel', 'task': 'faces', 'backend': 'onnx', 'version': '1.0'}))
    (pack / 'models/repeat.onnx').write_bytes(depth.model(1))
    shape = [1, 3, depth.TILE, depth.TILE]
    (work / 'face').write_bytes(bytes(4 * 3 * depth.TILE ** 2))
    run = Run(args, work, report, 'idle release', args.models)
    has = lambda model: (args.models / model).is_dir() or print(f'SKIP others: no {model}')
    try:
        imgid = run.eng.ok({'cmd': 'open', 'path': str(photo)}, 60)['imgid']
        if has('rawdenoise-nind'):
            run.eng.ok({'cmd': 'ai_denoise', 'imgid': imgid, 'strength': 1}, 300)
            run.threads('a denoised DNG')
        if has('mask-object-sam21-small'):
            run.eng.ok({'cmd': 'ai_object', 'points': [[0.5, 0.5, 1]]}, 120)
            run.threads('Select Object')
        if has('lama'):
            run.eng.ok({'cmd': 'export_hold', 'job': 1, 'imgids': [imgid]})
            run.quiet({'cmd': 'remove_inplace', 'job': 1, 'imgid': imgid, 'rects': [[.45, .45, .08, .08]]})
            run.quiet({'cmd': 'export_release', 'job': 1})
            run.threads('Generative remove')
        before = run.log().count('a model on a thread')
        for _ in range(20):
            run.quiet({'cmd': 'faces_infer', 'model_root': str(pack), 'model_id': 'repeat', 'model_file': 'repeat.onnx',
                       'input': str(work / 'face'), 'shape': shape, 'output': str(work / 'faces.out')})
        time.sleep(3)  # the thread waits 2 s for another face
        threads = run.log().count('a model on a thread') - before
        run.check(threads == 3, f'Faces: 20 runs, 8 to a thread ({threads} threads)')
        run.threads('Faces')
    finally:
        run.eng.shutdown()


GROUPS = {'raw': raw, 'rgb': rgb, 'clip': clip, 'upscale': upscale, 'others': others}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('groups', nargs='*', help=', '.join(GROUPS))
    ap.add_argument('--engine', type=Path, default=es.ROOT / 'build/bin/darktable-engine')
    ap.add_argument('--models', type=Path, default=es.ROOT / 'build/ai-models')
    ap.add_argument('--raw', type=Path, help='a small Bayer raw')
    ap.add_argument('--clip', type=Path, help="Smart search's model folder, the one that holds onnx/")
    args = ap.parse_args()
    assert not set(args.groups) - set(GROUPS), f'groups are {", ".join(GROUPS)}'
    print(es.require_memory('measuring'))
    os.environ['IMMAGE_TEST_AI_IDLE_MS'] = '1'
    report = es.Report()
    with tempfile.TemporaryDirectory(prefix='model-idle-', dir=es.ROOT / 'build') as lib:
        tables(lib)
        for name in args.groups or GROUPS:
            with tempfile.TemporaryDirectory(prefix='model-idle-', dir=es.ROOT / 'build') as tmp:
                GROUPS[name](args, Path(tmp), report)
    return 1 if report.failures else 0


if __name__ == '__main__':
    sys.exit(main())
