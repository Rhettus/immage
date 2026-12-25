#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless tests of the shared AI denoise and removal DNG (engine/enhance.c)
on the real engine, with copies of benchmarking/corpus Bayer raws, or of an
X-Trans one.

    cmake --build build --target darktable-engine immage-xtrans-dng-check
    python3 -I verify/enhance-apply.py [GROUP ...] [--xtrans | --raf] [--keep]

--xtrans takes a 1200 px square cut out of an X-Trans RAF, as a DNG with
sensor margins that are not multiples of 6, in the Bayer raws' places; --raf
takes the whole RAF.

Groups, each on its own engine and folder, so they can run in parallel where
memory allows (denoise and LaMa both run real inference): denoise, both,
remove, keeps, stop, safety, kill, derived, and for undo and changed amount
undo, ends, overlap, pair, amount, redo, toggle, order, edit, combined, base,
restop, growth. No group given runs them one by one.

Needs build/ai-models (rawdenoise-nind, lama), the exiv2 command and libraw's
unprocessed_raw. Work files go under build/enhance-apply/. No GUI.
"""
import argparse
import array
import atexit
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parent))
background = __import__('background-priority')
recipes = __import__('enhance-recipe')
ROOT = background.ROOT
CORPUS = ROOT / 'benchmarking/corpus'
ENGINE = ROOT / 'build/bin/darktable-engine'
MODELS = ROOT / 'build/ai-models'
WRITER = ROOT / 'build/bin/immage-xtrans-dng-check'
RAF = CORPUS / 'xtrans/nind-books-gt.RAF'
# a 10 MP Canon with sensor margins, and an Olympus with embedded lens
# corrections
CR2, ORF, JPEG = 'IMG_2588.CR2', 'P9222390.ORF', 'P9302166.JPG'
TAG = 'Exif.Image.0xfa17'
MAGIC = b'immage.enhance\0'
RECTS = [[0.45, 0.45, 0.04, 0.04]], [[0.2, 0.3, 0.03, 0.03]], [[0.7, 0.6, 0.03, 0.04]]

failures = []
# None for the Bayer raws, 'cut' or 'raf' for X-Trans
XTRANS = None


def xtrans_source():
    """The X-Trans raw of this run, making the cut once."""
    if XTRANS == 'raf':
        return RAF
    folder = ROOT / 'build/xtrans-work/cuts'
    folder.mkdir(parents=True, exist_ok=True)
    cut = folder / f'cut-{os.getpid()}.dng'
    if not cut.exists():
        state = Path(tempfile.mkdtemp(dir=folder, prefix='dt-'))
        done = subprocess.run([str(WRITER), str(state), str(RAF), str(cut), '--cut', '1800', '1200', '1200',
                               '--crop', '7', '10'], capture_output=True, text=True, timeout=300)
        shutil.rmtree(state, ignore_errors=True)
        assert done.returncode == 0, done.stdout + done.stderr
        atexit.register(lambda: cut.unlink(missing_ok=True))
    return cut


def check(ok, what, detail=''):
    print(f'  {"ok  " if ok else "FAIL"} {what}' + (f'  [{detail}]' if detail and not ok else ''), flush=True)
    if not ok:
        failures.append(what)
    return ok


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class Run:
    def __init__(self, work):
        self.work = work
        self.photos = work / 'photos'
        self.photos.mkdir()
        self.job = 100
        self.peak = 0
        self.engine = None
        self.start()

    def start(self):
        state = Path(tempfile.mkdtemp(dir=self.work, prefix='engine-'))
        self.engine = background.Engine(ENGINE, state, models=MODELS)

    def stop(self):
        if self.engine and self.engine.child.poll() is None:
            self.sample()
            self.engine.close()

    def sample(self):
        try:
            for line in Path(f'/proc/{self.engine.child.pid}/status').read_text().splitlines():
                if line.startswith('VmHWM:'):
                    self.peak = max(self.peak, int(line.split()[1]))
        except OSError:
            pass

    def copy(self, name, as_name=None):
        target = self.photos / (as_name or name)
        source = CORPUS / name
        if XTRANS and name in (CR2, ORF):
            source = xtrans_source()
            target = target.with_suffix(source.suffix)
        shutil.copyfile(source, target)
        return target

    def ask(self, request, timeout=600):
        """A main-loop request's reply, ok or not."""
        self.engine.send(request)
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            reply = self.engine.pump(1)
            if reply is not None:
                return reply
        raise AssertionError(f'timeout: {request}')

    def ok(self, request, timeout=600):
        reply = self.ask(request, timeout)
        assert reply.get('ok'), f'{request}: {reply}'
        return reply

    def final(self, tag, on_stage=None, stages=None, timeout=900):
        e = self.engine
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            untagged = e.pump(0.05)
            assert untagged is None, f'unexpected reply: {untagged}'
            for line in e.drain_progress():
                if line.get('tag') != tag:
                    continue
                if stages is not None:
                    stages.append(line['stage'])
                if on_stage and on_stage(line['stage']) == 'killed':
                    return None
            got = e.tagged.get(tag)
            if got and not got[1].get('progress'):
                self.sample()
                return e.tagged.pop(tag)[1]
        raise AssertionError(f'no reply to tag {tag}')

    def tagged(self, request, **kw):
        return self.final(self.engine.tagged_send(request), **kw)

    def open(self, path):
        return self.ok({'cmd': 'open', 'path': str(path)})

    def edit(self, path, exposure=0.3):
        """Open, give it an edit of its own, save, close; its imgid."""
        opened = self.open(path)
        self.ok({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': exposure}, 'enabled': True})
        self.ok({'cmd': 'save'})
        self.ok({'cmd': 'close'})
        return opened['imgid']

    def hidden(self, target, job):
        name = hashlib.sha256(str(target).encode()).hexdigest()[:16]
        base = target.parent / f'.immage-remove-{name}'
        return Path(f'{base}.reserve'), Path(f'{base}-{job}.part')

    def check_job(self, imgid, denoise=None, rects=None, off=False, undo=None):
        request = {'cmd': 'enhance_check', 'imgid': imgid, 'denoise': denoise is not None,
                   'denoise_off': off, 'removal': bool(rects)}
        if undo:
            request['undo'] = undo
        return self.tagged(request)

    def enhance(self, imgid, target, denoise=None, rects=None, on_stage=None, stages=None, request=None,
                off=False, undo=None, claim=None):
        """One job as export_cmds.rs runs it: check, hold, apply, release. A
        refused check still goes on, to reach the job's own refusal."""
        if claim is None:
            asked = self.check_job(imgid, denoise, rects, off, undo)
            claim = asked['claim'] if asked['ok'] else denoise is not None
        self.job += 1
        job = self.job
        reservation, temp = self.hidden(target, job)
        reservation.touch(exist_ok=False)
        held = self.ask({'cmd': 'export_hold', 'job': job, 'imgids': [imgid], 'denoise': claim})
        if not held['ok']:
            reservation.unlink()
            return held
        apply = {'cmd': 'enhance_apply', 'job': job, 'imgid': imgid, 'denoise': denoise,
                 'out': str(temp), 'target': str(target), 'reservation': str(reservation)}
        if rects:
            apply['rects'] = rects
        if off:
            apply['denoise_off'] = True
        if undo:
            apply['undo'] = undo
        apply.update(request or {})
        reply = self.tagged(apply, on_stage=on_stage, stages=stages)
        if reply is not None:
            self.tagged({'cmd': 'export_release', 'job': job})
        return reply

    def cancel(self):
        self.engine.send({'cmd': 'merge_cancel', 'job': self.job})

    def preview_works(self, imgid, label):
        reply = self.ask({'cmd': 'ai_denoise_preview', 'imgid': imgid, 'u': 0.5, 'v': 0.5, 'size': 128,
                          'out': str(self.work / 'preview.bin')})
        check(reply['ok'], f'denoise preview works {label}', reply.get('error'))

    def clean(self, label):
        left = [p.name for p in self.photos.glob('.immage-*')]
        check(not left, f'no hidden files left {label}', left)

    def cfa(self, path):
        """The sensor samples as libraw reads them: (width, height, bytes)."""
        scratch = Path(tempfile.mkdtemp(dir=self.work, prefix='cfa-'))
        link = scratch / ('a' + path.suffix)
        os.symlink(path, link)
        subprocess.run(['unprocessed_raw', str(link)], check=True, capture_output=True, timeout=120)
        data = Path(f'{link}.pgm').read_bytes()
        shutil.rmtree(scratch)
        magic, width, height, most, body = _pgm(data)
        assert magic == b'P5' and most == 65535
        return width, height, body

    def rgba(self, path):
        self.open(path)
        out = self.work / 'render.rgba'
        self.ok({'cmd': 'render', 'width': 600, 'height': 400, 'rgba': str(out)})
        data = out.read_bytes()
        history = self.ok({'cmd': 'history'})['items']
        self.ok({'cmd': 'close'})
        return data, history


def _pgm(data):
    lines = data.split(b'\n', 3)
    width, height = map(int, lines[1].split())
    body = lines[3]
    assert len(body) == width * height * 2
    return lines[0], width, height, int(lines[2]), body


def tags(path):
    return recipes.tags(path)


def recipe_of(path):
    value = tags(path).get(TAG)
    if value is None:
        return None
    raw = bytes(int(x) for x in value.split())
    assert raw.startswith(MAGIC)
    return json.loads(raw[len(MAGIC):])


def metadata(path):
    """Every tag an update must leave alone: not the recipe, nor where the
    data lies (exiv2's MakerNote.Offset is a position too, and so is the
    pointer to the Fuji files' interoperability directory)."""
    positions = ('Offsets', 'ByteCounts', 'ExifTag', 'GPSTag', 'SubIFDs', 'MakerNote.Offset', 'InteroperabilityTag')
    return {k: v for k, v in tags(path).items() if k != TAG and not k.endswith(positions)}


def png_gray(data):
    at, packed = 8, b''
    while at < len(data):
        size = struct.unpack_from('>I', data, at)[0]
        kind, body = data[at + 4:at + 8], data[at + 8:at + 8 + size]
        if kind == b'IHDR':
            width, height = struct.unpack_from('>II', body)
        elif kind == b'IDAT':
            packed += body
        at += 12 + size
    raw = zlib.decompress(packed)
    assert all(raw[y * (width + 1)] == 0 for y in range(height))
    return width, height, b''.join(raw[y * (width + 1) + 1:(y + 1) * (width + 1)] for y in range(height))


def outside_identical(before, after, removals, label):
    """Every sample where none of `removals`' masks is set is bit-identical,
    and something under them changed."""
    width, height, a = before
    if not check((width, height) == after[:2], f'{label}: same sensor grid', f'{(width, height)} {after[:2]}'):
        return
    b = after[2]
    boxes = []
    for removal in removals:
        x, y, w, h = removal['box']
        boxes.append((x, y, w, h, png_gray(base64.b64decode(removal['mask']))[2]))
    bad = changed = 0
    for row in range(height):
        start = row * width * 2
        one, two = a[start:start + width * 2], b[start:start + width * 2]
        if one == two:
            continue
        for x in range(width):
            if one[2 * x:2 * x + 2] == two[2 * x:2 * x + 2]:
                continue
            if any(bx <= x < bx + bw and by <= row < by + bh and mask[(row - by) * bw + x - bx]
                   for bx, by, bw, bh, mask in boxes):
                changed += 1
            else:
                bad += 1
    check(bad == 0, f'{label}: samples outside the masks are bit-identical', f'{bad} differ')
    check(changed > 0 if removals else True, f'{label}: samples under the masks changed')


def mean_difference(a, b):
    assert len(a) == len(b), (len(a), len(b))
    return sum(abs(x - y) for x, y in zip(a, b)) / len(a)


def target_of(source, n=0):
    suffix = f'_{n}' if n else ''
    return source.parent / f'{source.stem}-enhanced{suffix}.dng'


# ---------------------------------------------------------------- groups

def group_denoise(run):
    raw = run.copy(CR2)
    imgid = run.edit(raw)
    before = digest(raw), digest(f'{raw}.xmp')
    target = target_of(raw)

    # strength 0 leaves the sensor values, so the DNG with the raw's edit
    # (rawprepare and the other sensor modules kept) must render as the raw
    reply = run.enhance(imgid, target, denoise=0.0)
    if not check(reply['ok'], 'create with denoise only (strength 0)', reply.get('error')):
        return
    check(reply['updated'] is False and reply['path'] == str(target), 'reply names a new DNG', reply)
    recipe = recipe_of(target)
    check(recipe['denoise'] == {'model': 'rawdenoise-nind', 'strength': 0.0} and recipe['removals'] == []
          and recipe['base']['sha256'] == digest(raw) and recipe['base']['name'] == raw.name,
          'the recipe records base and denoise', recipe)
    check(tags(target).get('Xmp.darktable.neural_restore') == 'raw-denoise', 'the DNG is marked denoised')
    check(tags(target).get('Exif.Image.Model') == tags(raw).get('Exif.Image.Model'), "the camera's Model is kept")
    a, _ = run.rgba(raw)
    b, history = run.rgba(target)
    difference = mean_difference(a, b)
    check(difference < 0.5, 'render of the DNG matches the raw with its edit', f'mean difference {difference:.3f}/255')
    print(f'       mean render difference {difference:.4f}/255; history: {[h["op"] for h in history]}')
    check('rawprepare' in [h['op'] for h in history], 'rawprepare stays in the DNG history')
    run.preview_works(imgid, 'after a job that succeeded')

    base = run.cfa(target)
    reply = run.enhance(reply['imgid'], target, rects=RECTS[0])
    if check(reply['ok'] and reply['updated'], 'add a removal to the denoised DNG', reply.get('error')):
        recipe = recipe_of(target)
        outside_identical(base, run.cfa(target), recipe['removals'], 'removal after denoise')
        check(recipe['denoise']['strength'] == 0.0 and len(recipe['removals']) == 1, 'recipe keeps the denoise')
        check(tags(target).get('Xmp.darktable.neural_restore') == 'raw-denoise', 'still marked denoised')
    check((digest(raw), digest(f'{raw}.xmp')) == before, 'raw and its sidecar untouched')
    run.clean('after denoise')


def group_both(run):
    one, two = run.copy(CR2, 'ONE.CR2'), run.copy(CR2, 'TWO.CR2')
    first, second = run.edit(one), run.edit(two)
    reply = run.enhance(first, target_of(one), denoise=1.0, rects=RECTS[0])
    if not check(reply['ok'], 'create with denoise and removal', reply.get('error')):
        return
    reply = run.enhance(second, target_of(two), denoise=1.0)
    if not check(reply['ok'], 'create with denoise only', reply.get('error')):
        return
    removals = recipe_of(target_of(one))['removals']
    check(len(removals) == 1, 'one removal recorded')
    outside_identical(run.cfa(target_of(two)), run.cfa(target_of(one)), removals,
                      'denoise then removal against the denoised base')
    run.clean('after both')


def shared_with_removal(run):
    """An ORF with an edit and its shared DNG holding one removal."""
    raw = run.copy(ORF)
    if XTRANS != 'raf':
        subprocess.run(['exiv2', '-M', 'set Exif.Image.Orientation Short 6', str(raw)], check=True)
    imgid = run.edit(raw)
    before = digest(raw), digest(f'{raw}.xmp')
    target = target_of(raw)
    asked = run.tagged({'cmd': 'enhance_check', 'imgid': imgid})
    check(asked['ok'] and asked['update'] is False, 'no shared DNG yet', asked)
    reply = run.enhance(imgid, target, rects=RECTS[0])
    if not check(reply['ok'], 'create with a removal only', reply.get('error')):
        raise AssertionError('no shared DNG to go on with')
    return raw, imgid, target, reply['imgid'], before


def group_remove(run):
    raw, imgid, target, dng, before = shared_with_removal(run)
    original = run.cfa(raw)
    recipe = recipe_of(target)
    check(recipe['denoise'] is None and len(recipe['removals']) == 1, 'recipe: no denoise, one removal', recipe)
    check('Xmp.darktable.neural_restore' not in tags(target), 'not marked denoised')
    previous = run.cfa(target)
    outside_identical(original, previous, recipe['removals'], 'first removal against the raw')
    kept = metadata(target)
    if XTRANS != 'raf':
        check(kept.get('Exif.Image.Orientation') == '6', 'orientation carried', kept.get('Exif.Image.Orientation'))
    if not XTRANS:
        check('Exif.Image.OpcodeList3' in kept, 'lens opcodes present')
    for tag in ('Exif.Image.Make', 'Exif.Image.Model'):
        check(kept.get(tag) == tags(raw).get(tag), f'{tag} is the raw’s', f'{kept.get(tag)}')

    for n, (label, source) in enumerate((('second removal, asked from the DNG', dng),
                                         ('third removal, asked from the raw', imgid)), 2):
        if source == imgid:
            asked = run.tagged({'cmd': 'enhance_check', 'imgid': imgid})
            check(asked['update'] and asked['target'] == str(target), 'the raw finds its shared DNG', asked)
        reply = run.enhance(source, target, rects=RECTS[n - 1])
        if not check(reply['ok'] and reply['updated'] and reply['imgid'] == dng, label, reply):
            return
        recipe = recipe_of(target)
        check(len(recipe['removals']) == n and len({r['id'] for r in recipe['removals']}) == n,
              f'{n} removals with their own ids')
        now = run.cfa(target)
        outside_identical(previous, now, recipe['removals'][-1:], label)
        previous = now
        after = metadata(target)
        check(after == kept, f'EXIF, XMP and opcodes unchanged after {n} removals',
              {k: (kept.get(k), after.get(k)) for k in set(kept) | set(after) if kept.get(k) != after.get(k)})
    outside_identical(original, previous, recipe_of(target)['removals'], 'three removals against the raw')
    check((digest(raw), digest(f'{raw}.xmp')) == before, 'raw and its sidecar untouched')
    run.clean('after removals')


def group_keeps(run):
    raw, imgid, target, dng, before = shared_with_removal(run)

    # the DNG's own edit and rating, which updates must keep
    run.open(target)
    run.ok({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': 1.1}, 'enabled': True})
    run.ok({'cmd': 'save'})
    run.ok({'cmd': 'close'})
    run.ok({'cmd': 'meta_set', 'imgid': dng, 'rating': 4})
    sidecar = digest(f'{target}.xmp')
    os.chmod(target, 0o640)

    def thumb():
        out = run.work / 'thumb.jpg'
        run.ok({'cmd': 'thumb', 'imgid': dng, 'size': 1024, 'out': str(out)})
        return out.read_bytes()

    old_thumb = thumb()
    reply = run.enhance(dng, target, rects=RECTS[1])
    if not check(reply['ok'] and reply['updated'] and reply['imgid'] == dng, 'add a removal', reply):
        return
    check(digest(f'{target}.xmp') == sidecar, "the DNG's sidecar is untouched")
    check(os.stat(target).st_mode & 0o777 == 0o640, 'mode bits carried', oct(os.stat(target).st_mode))
    check(thumb() != old_thumb, 'the thumbnail shows the new pixels')
    opened = run.open(target)
    check(opened['imgid'] == dng, 'same imgid after updates')
    exposure = run.ok({'cmd': 'get', 'modules': {'exposure': ['exposure']}})['modules']['exposure']
    check(abs(exposure['params']['exposure'] - 1.1) < 1e-4, "the DNG's own edit survives", exposure)
    run.ok({'cmd': 'close'})
    meta = run.ok({'cmd': 'meta', 'imgid': dng})
    check('"rating": 4' in json.dumps(meta), 'the rating survives', meta)

    # an update while the DNG is open: its old pixels stay until reopened
    def render():
        out = run.work / 'open.rgba'
        run.ok({'cmd': 'render', 'width': 1200, 'height': 900, 'rgba': str(out)})
        return out.read_bytes()

    run.open(target)
    shown = render()
    run.ok({'cmd': 'close'})
    run.open(target)
    reply = run.enhance(dng, target, rects=[[0.3, 0.6, 0.06, 0.06]])
    check(reply['ok'], 'add a removal while the DNG is open', reply.get('error'))
    run.ok({'cmd': 'close'})
    run.open(target)
    check(render() != shown, 'reopened, it renders the new pixels')
    run.ok({'cmd': 'close'})

    out = run.work / 'export.jpg'
    run.ok({'cmd': 'export', 'imgid': dng, 'out': str(out), 'format': 'jpeg'})
    check(MAGIC not in out.read_bytes(), 'an export carries no recipe')
    check((digest(raw), digest(f'{raw}.xmp')) == before, 'raw and its sidecar untouched')
    run.clean('after updates')


def group_stop(run):
    raw = run.copy(CR2)
    imgid = run.edit(raw)
    target = target_of(raw)
    other = run.edit(run.copy(CR2, 'OTHER.CR2'))

    def stop_at(stage):
        def on_stage(now):
            if now == stage:
                run.cancel()
        return on_stage

    def stopped(label, stage, **kw):
        stages = []
        held = digest(target) if target.exists() else None
        reply = run.enhance(imgid, target, on_stage=stop_at(stage), stages=stages, **kw)
        check(not reply['ok'] and reply['error'] == 'stopped', f'Stop at {stage} ({label})', f'{reply} {stages}')
        check((digest(target) if target.exists() else None) == held, f'Stop at {stage}: the target is as it was')
        run.clean(f'after Stop at {stage}')
        run.preview_works(other, f'after Stop at {stage}')

    for stage in ('baseline', 'inference', 'write'):
        stopped('create', stage, rects=RECTS[0])
    stopped('create', 'denoise', denoise=0.5)

    # Stop before the job starts, as for one queued behind an export
    run.job += 1
    reservation, temp = run.hidden(target, run.job)
    reservation.touch()
    run.ok({'cmd': 'export_hold', 'job': run.job, 'imgids': [imgid], 'denoise': True})
    reply = run.ask({'cmd': 'ai_denoise_preview', 'imgid': other, 'u': 0.5, 'v': 0.5, 'size': 128,
                     'out': str(run.work / 'preview.bin')})
    check(not reply['ok'] and 'still writing' in reply['error'], 'a preview is refused while the job waits', reply)
    second = run.ask({'cmd': 'export_hold', 'job': run.job + 1000, 'imgids': [other], 'denoise': True})
    check(not second['ok'], 'a second denoise cannot claim the model', second)
    run.tagged({'cmd': 'export_release', 'job': run.job + 1000})
    reply = run.ask({'cmd': 'ai_denoise_preview', 'imgid': other, 'u': 0.5, 'v': 0.5, 'size': 128,
                     'out': str(run.work / 'preview.bin')})
    check(not reply['ok'], "another job's release does not drop the claim", reply)
    run.cancel()
    reply = run.tagged({'cmd': 'enhance_apply', 'job': run.job, 'imgid': imgid, 'denoise': 0.5,
                        'out': str(temp), 'target': str(target), 'reservation': str(reservation)})
    check(not reply['ok'] and reply['error'] == 'stopped', 'a stopped queued job ends at once', reply)
    run.preview_works(other, 'after a stopped queued job')
    run.tagged({'cmd': 'export_release', 'job': run.job})

    # held and never run: the release drops the claim
    run.job += 1
    run.ok({'cmd': 'export_hold', 'job': run.job, 'imgids': [imgid], 'denoise': True})
    run.tagged({'cmd': 'export_release', 'job': run.job})
    run.preview_works(other, 'after a job held and released without running')

    # an error inside a claimed job
    reply = run.enhance(imgid, target, denoise=0.5, request={'target': str(target), 'out': '/nonexistent'})
    check(not reply['ok'], 'a job with wrong paths fails', reply)
    run.preview_works(other, 'after a failed job')
    for p in run.photos.glob('.immage-*'):
        p.unlink()

    # Stop on an update, then Stop after publishing is ignored
    reply = run.enhance(imgid, target, rects=RECTS[0])
    check(reply['ok'], 'create for the update cases', reply.get('error'))
    for stage in ('inference', 'write'):
        stopped('update', stage, rects=RECTS[1])
    reply = run.enhance(imgid, target, rects=RECTS[1], on_stage=stop_at('created'))
    check(reply['ok'], 'Stop after publishing is ignored', reply.get('error'))
    check(len(recipe_of(target)['removals']) == 2, 'and the removal is there')


def group_safety(run):
    raw = run.copy(ORF)
    imgid = run.edit(raw)
    target = target_of(raw)

    # an unrelated file under the name is never written
    target.write_bytes(b'not a DNG of this photo')
    held = digest(target)
    asked = run.tagged({'cmd': 'enhance_check', 'imgid': imgid})
    check(asked['ok'] and asked['update'] is False, 'an unrelated file is not the shared DNG', asked)
    reply = run.enhance(imgid, target, rects=RECTS[0])
    check(not reply['ok'] and digest(target) == held, 'a job aimed at it is refused', reply)
    second = target_of(raw, 1)
    reply = run.enhance(imgid, second, rects=RECTS[0])
    check(reply['ok'], 'the DNG goes to _1', reply.get('error'))
    asked = run.tagged({'cmd': 'enhance_check', 'imgid': imgid})
    check(asked.get('target') == str(second), 'and is found again there', asked)
    reply = run.enhance(imgid, target_of(raw, 2), rects=RECTS[1])
    check(not reply['ok'] and not target_of(raw, 2).exists(), 'no second shared DNG is made', reply)
    target.unlink()
    reply = run.enhance(imgid, target, rects=RECTS[1])
    check(not reply['ok'] and not target.exists(), 'nor when the base name is free again', reply)
    target = second

    # the DNG cannot be read for now, or its recipe is damaged: no second one is started
    if os.name == 'posix' and os.geteuid():
        mode = target.stat().st_mode
        target.chmod(0)
        asked = run.tagged({'cmd': 'enhance_check', 'imgid': imgid})
        target.chmod(mode)
        check(not asked['ok'], 'an unreadable DNG is not passed over', asked)
    held = target.read_bytes()
    recipes.set_tag(target, MAGIC + b'{', run.work)
    asked = run.tagged({'cmd': 'enhance_check', 'imgid': imgid})
    check(not asked['ok'] and 'JSON' in asked['error'], 'nor one with a damaged recipe', asked)
    target.write_bytes(held)

    # changed or gone while the job runs
    saved = target.read_bytes()
    for label, change in (('touched', lambda: os.utime(target, ns=(1, 1))),
                          ('grown', lambda: target.write_bytes(saved + b'x')),
                          ('moved', lambda: target.rename(run.photos / 'moved.dng'))):
        done = []

        def on_stage(stage, change=change, done=done):
            if stage == 'inference' and not done:
                done.append(change())
        reply = run.enhance(imgid, target, rects=RECTS[1], on_stage=on_stage)
        # a moved file is missed before the publish gets to compare stamps
        why = ('not replacing', 'cannot copy') if label == 'moved' else ('not replacing',)
        check(not reply['ok'] and any(w in reply['error'] for w in why), f'target {label} mid-job is not replaced', reply)
        if label == 'moved':
            check(not target.exists() and (run.photos / 'moved.dng').read_bytes() == saved, 'the moved file stays')
            (run.photos / 'moved.dng').rename(target)
        else:
            check(target.read_bytes() == (saved if label == 'touched' else saved + b'x'),
                  f'the {label} file stays as the other program left it')
            target.write_bytes(saved)
        run.clean(f'after a {label} target')

    reply = run.enhance(imgid, target, request={'mask': {'gray': base64.b64encode(bytes(64)).decode(),
                                                         'width': 8, 'height': 8}})
    check(not reply['ok'] and 'nothing to remove' in reply['error'], 'an empty mask is refused', reply)
    reply = run.enhance(imgid, target)
    check(not reply['ok'] and 'nothing to do' in reply['error'], 'nothing asked for is refused', reply)
    check(target.read_bytes() == saved, 'the DNG is as it was')

    # a later version's recipe
    newer = run.photos / 'NEWER.dng'
    newer.write_bytes(saved)
    value = MAGIC + json.dumps(recipe_of(target) | {'version': 2}).encode()
    recipes.set_tag(newer, value, run.work)
    other = run.open(newer)['imgid']
    run.ok({'cmd': 'close'})
    held = digest(newer)
    asked = run.tagged({'cmd': 'enhance_check', 'imgid': other})
    check(not asked['ok'] and 'newer version' in asked['error'], 'a newer recipe is refused by the check', asked)
    reply = run.enhance(other, newer, rects=RECTS[0])
    check(not reply['ok'] and 'newer version' in reply['error'] and digest(newer) == held,
          'and by the job, which leaves it alone', reply)

    jpeg = run.copy(JPEG)
    jpg = run.open(jpeg)['imgid']
    run.ok({'cmd': 'close'})
    asked = run.tagged({'cmd': 'enhance_check', 'imgid': jpg})
    check(not asked['ok'] and 'Bayer' in asked['error'], 'JPEG refused by the check', asked)
    reply = run.enhance(jpg, target_of(jpeg), rects=RECTS[0])
    check(not reply['ok'] and 'Bayer' in reply['error'] and not target_of(jpeg).exists(),
          'JPEG refused by the job', reply)

    linear = run.photos / 'LINEAR.dng'
    linear.write_bytes(linear_dng())
    opened = run.open(linear)
    run.ok({'cmd': 'close'})
    for label, kw in (('removal', {'rects': RECTS[0]}), ('denoise', {'denoise': 0.5})):
        reply = run.enhance(opened['imgid'], target_of(linear), **kw)
        check(not reply['ok'] and reply['error'].startswith('enhance_unsupported') and 'linear' in reply['error']
              and not target_of(linear).exists(), f'a linear raw is refused clearly ({label})', reply)
    run.clean('after the refusals')


def linear_dng(width=384, height=384):
    """A small uncompressed linear (demosaiced) DNG."""
    pixels = b''.join(struct.pack('<H', (x * 97) % 4000 + 100) * 3 for x in range(width)) * height
    matrix = [(10000, 10000) if i % 4 == 0 else (0, 10000) for i in range(9)]
    entries = [
        (254, 4, [0]), (256, 4, [width]), (257, 4, [height]), (258, 3, [16, 16, 16]), (259, 3, [1]),
        (262, 3, [34892]), (271, 2, b'Fujifilm\0'), (272, 2, b'X-T2\0'), (273, 4, None), (274, 3, [1]),
        (277, 3, [3]), (278, 4, [height]), (279, 4, [len(pixels)]), (284, 3, [1]),
        (50706, 1, bytes([1, 4, 0, 0])), (50708, 2, b'Fujifilm X-T2\0'), (50714, 3, [0, 0, 0]),
        (50717, 3, [4095, 4095, 4095]), (50721, 10, matrix), (50778, 3, [21]),
    ]
    sizes = {1: 1, 2: 1, 3: 2, 4: 4, 10: 8}
    table = 8 + 2 + 12 * len(entries) + 4

    def pack(kind, values):
        if kind in (1, 2):
            return bytes(values)
        if kind == 10:
            return b''.join(struct.pack('<ii', *v) for v in values)
        return b''.join(struct.pack('<H' if kind == 3 else '<I', v) for v in values)

    extra, ifd, where = b'', b'', {}
    for tag, kind, values in entries:
        data = pack(kind, [0] if values is None else values)
        count = len(data) // sizes[kind]
        if values is None:
            where[tag] = 8 + 2 + len(ifd) + 8
        if len(data) > 4:
            field = struct.pack('<I', table + len(extra))
            extra += data + b'\0' * (len(data) & 1)
        else:
            field = data.ljust(4, b'\0')
        ifd += struct.pack('<HHI', tag, kind, count) + field
    out = bytearray(b'II*\0' + struct.pack('<I', 8) + struct.pack('<H', len(entries)) + ifd
                    + b'\0\0\0\0' + extra)
    out[where[273]:where[273] + 4] = struct.pack('<I', len(out))
    return bytes(out) + pixels


def group_kill(run):
    raw = run.copy(ORF)
    imgid = run.edit(raw)
    target = target_of(raw)

    def kill_at(stage):
        def on_stage(now):
            if now == stage:
                run.sample()
                run.engine.child.kill()
                run.engine.child.wait(timeout=30)
                return 'killed'
        return on_stage

    def restart():
        run.start()
        return run.edit(raw)

    def leftovers():
        for p in run.photos.glob('.immage-*'):
            p.unlink()

    run.enhance(imgid, target, rects=RECTS[0], on_stage=kill_at('write'))
    check(not target.exists(), 'killed before the first rename: no DNG')
    leftovers()
    imgid = restart()
    run.enhance(imgid, target, rects=RECTS[0], on_stage=kill_at('created'))
    check(target.exists() and len(recipe_of(target)['removals']) == 1, 'killed after the rename: the whole DNG')
    width, height, _ = run.cfa(target)
    check(width > 0, 'and it reads')
    leftovers()

    imgid = restart()
    held = digest(target)
    run.enhance(imgid, target, rects=RECTS[1], on_stage=kill_at('write'))
    check(digest(target) == held, 'update killed before the rename: the old DNG, byte for byte')
    leftovers()
    imgid = restart()
    run.enhance(imgid, target, rects=RECTS[1], on_stage=kill_at('created'))
    check(digest(target) != held and len(recipe_of(target)['removals']) == 2,
          'update killed after the rename: the new DNG')
    run.cfa(target)
    leftovers()

    # quit with a job running and another still queued: the queued one is
    # dropped and the engine leaves cleanly
    imgid = restart()
    held = digest(target)
    run.job += 1
    first, temp = run.hidden(target, run.job)
    first.touch()
    run.ok({'cmd': 'export_hold', 'job': run.job, 'imgids': [imgid], 'denoise': False})
    run.engine.tagged_send({'cmd': 'enhance_apply', 'job': run.job, 'imgid': imgid, 'rects': RECTS[2],
                            'out': str(temp), 'target': str(target), 'reservation': str(first)})
    queued = run.job + 1
    run.ok({'cmd': 'export_hold', 'job': queued, 'imgids': [imgid], 'denoise': True})
    run.engine.tagged_send({'cmd': 'enhance_apply', 'job': queued, 'imgid': imgid, 'denoise': 0.5,
                            'out': str(run.hidden(target, queued)[1]), 'target': str(target),
                            'reservation': str(first)})
    run.engine.send({'cmd': 'quit'})
    end = time.monotonic() + 300
    while run.engine.child.poll() is None and time.monotonic() < end:
        run.engine.sel.select(0.2) and os.read(run.engine.fd, 1 << 16)
    check(run.engine.child.poll() == 0, 'quit with a queued job exits cleanly', run.engine.child.poll())
    removals = len(recipe_of(target)['removals'])
    check(removals in (2, 3) and (removals == 3 or digest(target) == held),
          'the DNG is either the old or the finished one', removals)


def group_derived(run):
    one, two = run.copy(CR2, 'ONE.CR2'), run.copy(CR2, 'TWO.CR2')
    shared = []
    for raw in (one, two):
        reply = run.enhance(run.edit(raw), target_of(raw), rects=RECTS[0])
        if not check(reply['ok'], f'a shared DNG of {raw.name}', reply.get('error')):
            return
        shared.append((target_of(raw), reply['imgid']))
    path, imgid = shared[0]

    reply = run.ok({'cmd': 'ai_denoise', 'imgid': imgid, 'strength': 0.2}, 900)
    check(recipe_of(Path(reply['path'])) is None, 'AI Denoise of a shared DNG leaves the recipe behind')

    run.job += 1
    removed = path.parent / f'{path.stem}-removed.dng'
    reservation, temp = run.hidden(removed, run.job)
    reservation.touch()
    run.ok({'cmd': 'export_hold', 'job': run.job, 'imgids': [imgid]})
    reply = run.tagged({'cmd': 'lama_apply', 'job': run.job, 'imgid': imgid, 'rects': RECTS[1],
                        'out': str(temp), 'target': str(removed), 'reservation': str(reservation)})
    check(reply['ok'] and recipe_of(removed) is None, 'a removal copy of it has no recipe', reply.get('error'))
    run.tagged({'cmd': 'export_release', 'job': run.job})

    # the merge's early check knows a DNG as raw only once it has been decoded
    for dng, _ in shared:
        run.open(dng)
        run.ok({'cmd': 'close'})
    reply = run.ask({'cmd': 'hdr_merge', 'imgids': [i for _, i in shared], 'align': False})
    if check(reply['ok'], 'HDR merge of two shared DNGs', reply.get('error')):
        check(recipe_of(Path(reply['path'])) is None, 'the merge has no recipe')

    # an older derivative as the base of a new shared DNG
    old = run.ok({'cmd': 'ai_denoise', 'imgid': run.edit(one), 'strength': 0.0}, 900)
    old_path = Path(old['path'])
    held = digest(old_path)
    source = old['image']['imgid']
    if XTRANS:
        reply = run.enhance(source, target_of(old_path), rects=RECTS[1])
        check(not reply['ok'] and reply['error'].startswith('enhance_unsupported')
              and not target_of(old_path).exists() and digest(old_path) == held,
              'an older linear X-Trans DNG starts no shared DNG', reply)
        return
    asked = run.tagged({'cmd': 'enhance_check', 'imgid': source})
    check(asked['ok'] and asked['update'] is False, 'a never-opened DNG is not refused as non-raw', asked)
    reply = run.enhance(source, target_of(old_path), rects=RECTS[1])
    if check(reply['ok'], 'an older denoised DNG starts a shared DNG', reply.get('error')):
        recipe = recipe_of(target_of(old_path))
        check(recipe['base']['name'] == old_path.name and recipe['base']['sha256'] == held, 'with it as base')
        check(digest(old_path) == held, 'and left untouched')
        check(tags(target_of(old_path)).get('Xmp.darktable.neural_restore') == 'raw-denoise', 'still marked denoised')
        outside_identical(run.cfa(old_path), run.cfa(target_of(old_path)), recipe['removals'], 'from an older DNG')


# ---------------------------------------------------- undo and changed amount

# a removal, two that overlap it in a chain, and one on its own
CHAIN = ([[0.45, 0.45, 0.04, 0.04]], [[0.475, 0.46, 0.04, 0.04]], [[0.505, 0.47, 0.04, 0.04]],
         [[0.2, 0.3, 0.03, 0.03]])


def build(run, name, rects, denoise=None, source=CR2):
    """A copy of a raw and its shared DNG: (raw, imgid, target, dng imgid)."""
    raw = run.copy(source, name)
    imgid = run.edit(raw)
    target = target_of(raw)
    dng = None
    for n, r in enumerate(rects or [None]):
        reply = run.enhance(imgid, target, rects=r, denoise=denoise if n == 0 else None)
        if not check(reply['ok'], f'build {name}: step {n + 1}', reply.get('error')):
            raise AssertionError('cannot build the DNG to test with')
        dng = reply['imgid']
    return raw, imgid, target, dng


def ids(target):
    return [r['id'] for r in recipe_of(target)['removals']]


def same_pixels(run, one, two, label):
    check(run.cfa(one) == run.cfa(two), label)


def refused(run, imgid, target, code, label, **kw):
    """A job that ends in `code` and leaves the DNG alone, as the check does."""
    held = digest(target)
    asked = run.check_job(imgid, kw.get('denoise'), kw.get('rects'), kw.get('off', False), kw.get('undo'))
    if code not in ('enhance_base_missing', 'enhance_base_changed'):
        check(not asked['ok'] and asked['error'].startswith(code), f'{label}: the check says {code}', asked)
    reply = run.enhance(imgid, target, **kw)
    check(not reply['ok'] and reply['error'].startswith(code), f'{label}: {code}', reply)
    check(target.exists() and digest(target) == held, f'{label}: the DNG is untouched')
    run.clean(f'after {label}')
    return reply


def group_undo(run):
    raw, imgid, target, dng = build(run, 'UNDO.CR2', RECTS)
    before = digest(raw), digest(f'{raw}.xmp')
    original = run.cfa(raw)
    first, middle, last = ids(target)

    run.open(target)
    run.ok({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': 1.1}, 'enabled': True})
    run.ok({'cmd': 'save'})
    run.ok({'cmd': 'close'})
    run.ok({'cmd': 'meta_set', 'imgid': dng, 'rating': 4})
    sidecar = digest(f'{target}.xmp')

    asked = run.check_job(imgid, undo=middle)
    check(asked['ok'] and asked['claim'] is False and asked['update'], 'undo without denoise claims nothing', asked)
    full = run.cfa(target)
    reply = run.enhance(dng, target, undo=middle)
    if not check(reply['ok'] and reply['updated'] and reply['imgid'] == dng, 'undo the middle removal', reply):
        return
    check(reply['reinferred'] == [] and ids(target) == [first, last], 'nothing is inferred again', reply['reinferred'])
    now = run.cfa(target)
    outside_identical(original, now, recipe_of(target)['removals'], 'undone area is the base')
    # the two kept fills are the very samples they were
    kept = recipe_of(target)['removals']
    check(masked(full, kept) == masked(now, kept), "the other removals' samples are identical")
    check(digest(f'{target}.xmp') == sidecar, "the DNG's sidecar is untouched")

    check((digest(raw), digest(f'{raw}.xmp')) == before, 'raw and its sidecar untouched')
    opened = run.open(target)
    check(opened['imgid'] == dng, 'same imgid')
    exposure = run.ok({'cmd': 'get', 'modules': {'exposure': ['exposure']}})['modules']['exposure']
    check(abs(exposure['params']['exposure'] - 1.1) < 1e-4, "the DNG's own edit survives", exposure)
    run.ok({'cmd': 'close'})
    check('"rating": 4' in json.dumps(run.ok({'cmd': 'meta', 'imgid': dng})), 'the rating survives')


def group_ends(run):
    raw, imgid, target, dng = build(run, 'ENDS.CR2', (RECTS[0], RECTS[1]))
    other = run.edit(run.copy(CR2, 'OTHER.CR2'))
    original = run.cfa(raw)
    first, last = ids(target)
    reply = run.enhance(imgid, target, undo=first)
    check(reply['ok'] and ids(target) == [last], 'undo the first, asked from the raw', reply)
    outside_identical(original, run.cfa(target), recipe_of(target)['removals'], 'one removal left')
    refused(run, dng, target, 'enhance_no_removal', 'an unknown removal', undo=first)
    refused(run, dng, target, 'enhance_last_step', 'undoing the only step left', undo=last)
    refused(run, dng, target, 'enhance_no_denoise', 'turning off a denoise that is not on', off=True)
    run.preview_works(other, 'after the refusals')

    reply = run.enhance(dng, target, rects=RECTS[1])
    check(reply['ok'], 'add again after undoing', reply.get('error'))
    reply = run.enhance(dng, target, undo=ids(target)[-1])
    check(reply['ok'] and ids(target) == [last], 'and undo the last one added', reply)

def masked(cfa, removals):
    """The samples under `removals`' masks."""
    width, _, body = cfa
    out = []
    for removal in removals:
        x, y, w, h = removal['box']
        mask = png_gray(base64.b64decode(removal['mask']))[2]
        for row in range(h):
            for col in range(w):
                if mask[row * w + col]:
                    at = ((y + row) * width + x + col) * 2
                    out.append(body[at:at + 2])
    return b''.join(out)


def group_overlap(run):
    raw, imgid, target, dng = build(run, 'CHAIN.CR2', CHAIN)
    one, two, three, four = ids(target)
    reply = run.enhance(dng, target, undo=two)
    if not check(reply['ok'], 'undo the middle of an overlapping chain', reply.get('error')):
        return
    check(reply['reinferred'] == [one, three] and ids(target) == [one, three, four],
          'the joined removals are inferred again, the lone one is not', reply['reinferred'])
    outside_identical(run.cfa(raw), run.cfa(target), recipe_of(target)['removals'], 'chain')
    # as if the undone one had never been made
    fresh = build(run, 'FRESH.CR2', (CHAIN[0], CHAIN[2], CHAIN[3]))[2]
    same_pixels(run, target, fresh, 'the same pixels as never having made it')



def group_pair(run):
    # the later of two that overlap: the earlier one's own samples come back
    _, imgid, target, dng = build(run, 'PAIR.CR2', (CHAIN[0], CHAIN[1]))
    one, two = ids(target)
    reply = run.enhance(dng, target, undo=two)
    check(reply['ok'] and reply['reinferred'] == [one], 'undo the later of an overlapping pair', reply)
    only = build(run, 'ONLY.CR2', (CHAIN[0],))[2]
    same_pixels(run, target, only, 'the earlier one as it was on its own')


def group_amount(run):
    raw, imgid, target, dng = build(run, 'AMOUNT.CR2', (RECTS[0],), denoise=0.3)
    other = run.edit(run.copy(CR2, 'OTHER.CR2'))
    asked = run.check_job(dng, denoise=1.0)
    check(asked['ok'] and asked['claim'] is True and asked['update'], 'a changed amount claims the model', asked)
    reply = run.enhance(dng, target, denoise=1.0)
    if not check(reply['ok'], 'change the amount', reply.get('error')):
        return
    recipe = recipe_of(target)
    check(recipe['denoise']['strength'] == 1.0 and len(recipe['removals']) == 1
          and reply['reinferred'] == ids(target), 'the recipe has the new amount and the removal', recipe)
    run.preview_works(other, 'after a changed amount')
    denoised = build(run, 'BASE.CR2', None, denoise=1.0)[2]
    outside_identical(run.cfa(denoised), run.cfa(target), recipe['removals'], 'against the denoised base')
    fresh = build(run, 'FRESH.CR2', (RECTS[0],), denoise=1.0)[2]
    same_pixels(run, target, fresh, 'the same pixels as made at that amount')



def group_redo(run):
    raw, imgid, target, dng = build(run, 'REDO.CR2', (RECTS[0],), denoise=1.0)
    fresh = run.photos / 'fresh.dng'
    shutil.copyfile(target, fresh)
    # undo on a denoised DNG runs the model, so it claims it
    reply = run.enhance(imgid, target, rects=RECTS[1])
    check(reply['ok'], 'a second removal', reply.get('error'))
    asked = run.check_job(dng, undo=ids(target)[1])
    check(asked['ok'] and asked['claim'] is True, 'an undo on a denoised DNG claims the model', asked)
    reply = run.enhance(dng, target, undo=ids(target)[1])
    check(reply['ok'], 'undo on a denoised DNG', reply.get('error'))
    same_pixels(run, target, fresh, 'back to the same pixels')
    check(tags(target).get('Xmp.darktable.neural_restore') == 'raw-denoise', 'still marked denoised')


def group_toggle(run):
    raw, imgid, target, dng = build(run, 'TOGGLE.CR2', (RECTS[0], RECTS[1]))
    removals = ids(target)
    plain = run.cfa(target)
    check('Xmp.darktable.neural_restore' not in tags(target), 'not marked denoised')
    reply = run.enhance(dng, target, denoise=0.5)
    if not check(reply['ok'], 'denoise added after removals', reply.get('error')):
        return
    check(reply['reinferred'] == removals == ids(target), 'every removal is inferred again', reply['reinferred'])
    check(tags(target).get('Xmp.darktable.neural_restore') == 'raw-denoise', 'marked denoised')
    check(tags(target).get('Xmp.immage.generativeRemove') == 'generative-remove', 'still marked removed')
    denoised = build(run, 'BASE.CR2', None, denoise=0.5)[2]
    outside_identical(run.cfa(denoised), run.cfa(target), recipe_of(target)['removals'], 'denoise after removals')

    asked = run.check_job(dng, off=True)
    check(asked['ok'] and asked['claim'] is False, 'turning denoise off claims nothing', asked)
    reply = run.enhance(dng, target, off=True)
    check(reply['ok'] and recipe_of(target)['denoise'] is None, 'denoise off, removals kept', reply)
    check('Xmp.darktable.neural_restore' not in tags(target), 'no longer marked denoised')
    check(run.cfa(target) == plain, 'the same pixels as before denoise')



def group_order(run):
    """Denoise then remove, and remove then denoise, give one file's samples.

    to 1 ADC under the mask: a removal added to a DNG is filled with the DNG's
    own metadata, one inferred again with the raw's, and a few samples round
    the other way (on Bayer too)."""
    _, _, first, dng = build(run, 'FIRST.CR2', None, denoise=0.6)
    reply = run.enhance(dng, first, rects=RECTS[0])
    check(reply['ok'], 'remove after denoise', reply.get('error'))
    _, _, second, dng = build(run, 'SECOND.CR2', (RECTS[0],))
    reply = run.enhance(dng, second, denoise=0.6)
    check(reply['ok'], 'denoise after remove', reply.get('error'))
    one, two = run.cfa(first), run.cfa(second)
    if one[2] != two[2]:
        outside_identical(one, two, recipe_of(first)['removals'], 'both orders')
    # 16-bit, big-endian
    a, b = array.array('H', one[2]), array.array('H', two[2])
    a.byteswap()
    b.byteswap()
    off = [abs(x - y) for x, y in zip(a, b) if x != y]
    check(len(off) < 64 and max(off, default=0) <= 1, 'both orders give the same samples',
          f'{len(off)} differ, by up to {max(off, default=0)}')
    check(recipe_of(first)['denoise'] == recipe_of(second)['denoise'], 'and the same denoise in the recipe')


def group_edit(run):
    """A rebuild does not depend on what the raw's edit says by then."""
    raw, imgid, target, dng = build(run, 'EDIT.CR2', (RECTS[0], RECTS[1]), denoise=0.8)
    first, second = ids(target)
    before = run.cfa(target)
    removals = recipe_of(target)['removals']
    run.open(raw)
    xtrans = bool(XTRANS)
    # highlights: clip; demosaic: another method of this sensor
    run.ok({'cmd': 'set', 'op': 'highlights', 'params': {'mode': 0}, 'enabled': True})
    run.ok({'cmd': 'set', 'op': 'demosaic',
            'params': {'demosaicing_method': 1024 | 2 if xtrans else 0, 'color_smoothing': 3}, 'enabled': True})
    run.ok({'cmd': 'set', 'op': 'temperature', 'params': {'red': 1.4, 'blue': 2.8}, 'enabled': True})
    run.ok({'cmd': 'save'})
    run.ok({'cmd': 'close'})
    reply = run.enhance(dng, target, undo=first)
    if not check(reply['ok'] and ids(target) == [second], "undo after the raw's edit changed", reply):
        return
    # everything but the undone mask: the denoised base and the kept fill
    outside_identical(before, run.cfa(target), removals[:1], "changed raw edit, outside the undone removal's mask")


def group_combined(run):
    raw, imgid, target, dng = build(run, 'BOTH.CR2', (RECTS[0], RECTS[1]))
    denoised = build(run, 'BASE.CR2', None, denoise=0.5)[2]
    # a new amount and a new removal in one job
    reply = run.enhance(dng, target, denoise=0.5, rects=RECTS[2])
    check(reply['ok'] and len(ids(target)) == 3 and reply['removal'] == ids(target)[-1]
          and recipe_of(target)['denoise']['strength'] == 0.5, 'amount and removal together', reply)
    outside_identical(run.cfa(denoised), run.cfa(target), recipe_of(target)['removals'], 'combined')

    # undoing every removal leaves the denoised base, then denoise is the last step
    for one in ids(target):
        reply = run.enhance(dng, target, undo=one)
        check(reply['ok'], 'undo on the way down', reply.get('error'))
    same_pixels(run, target, denoised, 'only denoise left: the denoised base')
    check('Xmp.immage.generativeRemove' not in tags(target), 'no longer marked removed')
    refused(run, dng, target, 'enhance_last_step', 'turning off the only step left', off=True)


def group_base(run):
    raw, imgid, target, dng = build(run, 'NAME.CR2', (CHAIN[0], CHAIN[1]))
    first, second = ids(target)

    def read(path):
        return run.tagged({'cmd': 'enhance_recipe', 'path': str(path), 'foreground': True})

    got = read(target)
    check(got['ok'] and got['shared'] and got['denoise'] is None and got['base_available'] is True
          and got['removals'] == [{k: r[k] for k in ('id', 'box', 'mask')} for r in recipe_of(target)['removals']],
          'enhance_recipe gives the recipe', got)
    check(read(raw).get('shared') is False, 'a raw has none')

    original = raw.read_bytes()
    raw.rename(run.photos / 'elsewhere.bin')
    check(read(target)['base_available'] is False, 'base gone: said so')
    reply = refused(run, dng, target, 'enhance_base_missing', 'the base is gone', undo=first)
    check(raw.name in reply['error'], 'and named', reply)
    reply = run.enhance(dng, target, rects=RECTS[2])
    check(reply['ok'], 'adding a removal needs no base', reply.get('error'))
    third = ids(target)[-1]
    raw.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
    check(read(target)['base_available'] is True, 'same size: the job is what checks the bytes')
    reply = refused(run, dng, target, 'enhance_base_changed', 'the base has other bytes', undo=first)
    check(raw.name in reply['error'], 'and named', reply)
    refused(run, dng, target, 'enhance_base_changed', 'denoise with a changed base', denoise=0.5)
    raw.write_bytes(original + b'x')
    refused(run, dng, target, 'enhance_base_changed', 'the base has grown', undo=first)
    raw.write_bytes(original)

    # renamed together, as Immage's Rename does: found by the DNG's own name
    renamed = run.photos / f'HOLIDAY{raw.suffix}'
    raw.rename(renamed)
    Path(f'{raw}.xmp').rename(f'{renamed}.xmp')
    moved = target_of(renamed)
    target.rename(moved)
    Path(f'{target}.xmp').rename(f'{moved}.xmp')
    (run.photos / 'elsewhere.bin').unlink()
    opened = run.open(moved)
    check(read(moved)['base_available'] is True, 'found after a rename')

    # a crop, rotation and lens correction on the DNG's edit must not move anything
    run.ok({'cmd': 'set', 'op': 'flip', 'params': {'orientation': 6}, 'enabled': True})
    run.ok({'cmd': 'set', 'op': 'crop', 'params': {'cx': 0.1, 'cy': 0.2, 'cw': 0.7, 'ch': 0.8}, 'enabled': True})
    run.ok({'cmd': 'set', 'op': 'ashift', 'params': {'rotation': 7.0}, 'enabled': True})
    run.ok({'cmd': 'save'})
    run.ok({'cmd': 'close'})
    held = recipe_of(moved)['removals']
    copied = masked(run.cfa(moved), held[2:])
    reply = run.enhance(opened['imgid'], moved, undo=first)
    if not check(reply['ok'] and ids(moved) == [second, third] and reply['reinferred'] == [second],
                 'undo after a rename together', reply):
        return
    now = run.cfa(moved)
    outside_identical(run.cfa(renamed), now, recipe_of(moved)['removals'], 'on the renamed base')
    check(masked(now, held[2:]) == copied, 'the copied fill is the same')
    alone = build(run, 'FRESH.CR2', (CHAIN[1],))[2]
    check(masked(now, held[1:2]) == masked(run.cfa(alone), held[1:2]),
          "inferred again as on its own: the DNG's crop and rotation do not move the mask")


def group_restop(run):
    raw, imgid, target, dng = build(run, 'RESTOP.CR2', (RECTS[0],))
    other = run.edit(run.copy(CR2, 'OTHER.CR2'))

    # the recipe changes after the check decided no claim was needed
    reply = run.enhance(dng, target, rects=RECTS[1])
    check(reply['ok'], 'a second removal', reply.get('error'))
    asked = run.check_job(dng, undo=ids(target)[0])
    check(asked['ok'] and asked['claim'] is False, 'no claim is needed yet', asked)
    reply = run.enhance(dng, target, denoise=0.5)
    check(reply['ok'], 'denoise is added meanwhile', reply.get('error'))
    held = digest(target)
    reply = run.enhance(dng, target, undo=ids(target)[0], claim=asked['claim'])
    check(not reply['ok'] and reply['error'].startswith('enhance_recipe_changed') and digest(target) == held,
          'the model is not run unclaimed', reply)
    run.clean('after a changed recipe')
    run.preview_works(other, 'after a changed recipe')

    for stage in ('denoise', 'inference', 'write'):
        stages = []
        held = digest(target)

        def on_stage(now, stage=stage):
            if now == stage:
                run.cancel()
        reply = run.enhance(dng, target, undo=ids(target)[0], on_stage=on_stage, stages=stages)
        check(not reply['ok'] and reply['error'] == 'stopped', f'Stop at {stage} of an undo', f'{reply} {stages}')
        check(digest(target) == held, f'Stop at {stage}: the DNG is untouched')
        run.clean(f'after Stop at {stage}')
        run.preview_works(other, f'after Stop at {stage}')

    # a failure inside a claimed rebuild
    raw.rename(run.photos / 'away.bin')
    reply = run.enhance(dng, target, denoise=0.7)
    check(not reply['ok'] and reply['error'].startswith('enhance_base_missing'), 'a claimed job fails', reply)
    run.preview_works(other, 'after a failed rebuild')
    (run.photos / 'away.bin').rename(raw)
    reply = run.enhance(dng, target, undo=ids(target)[0])
    check(reply['ok'], 'and the undo then succeeds', reply.get('error'))
    run.preview_works(other, 'after a successful undo')


def group_growth(run):
    raw, imgid, target, dng = build(run, 'GROW.CR2', (RECTS[0],))
    sizes = [target.stat().st_size]
    for n in range(10):
        if n % 2:
            reply = run.enhance(dng, target, undo=ids(target)[-1])
        else:
            reply = run.enhance(dng, target, rects=RECTS[1 + n // 2 % 2])
        if not check(reply['ok'], f'update {n + 1}', reply.get('error')):
            return
        sizes.append(target.stat().st_size)
    print(f'       sizes over ten updates: {sizes}', flush=True)
    # the same recipe every other step: any pile of old tiles would show
    # a tile that no longer fits goes to the end of the file. the X-Trans cut is
    # 25 tiles, so the two under a removal alone are 8% of it
    check(max(sizes) < sizes[0] * (1.10 if XTRANS == 'cut' else 1.05), 'the file does not grow', sizes)
    check(abs(sizes[10] - sizes[2]) < 4096, 'nor creep between equal states', sizes)


GROUPS = {'denoise': group_denoise, 'both': group_both, 'remove': group_remove, 'keeps': group_keeps,
          'stop': group_stop,
          'safety': group_safety, 'kill': group_kill, 'derived': group_derived,
          'undo': group_undo, 'ends': group_ends, 'overlap': group_overlap, 'pair': group_pair,
          'amount': group_amount, 'redo': group_redo, 'toggle': group_toggle, 'order': group_order, 'edit': group_edit,
          'combined': group_combined,
          'base': group_base, 'restop': group_restop, 'growth': group_growth}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('groups', nargs='*', help=', '.join(GROUPS))
    parser.add_argument('--keep', action='store_true', help='keep the work folders')
    sensor = parser.add_mutually_exclusive_group()
    sensor.add_argument('--xtrans', action='store_true', help='on a cut of an X-Trans raw')
    sensor.add_argument('--raf', action='store_true', help='on a whole X-Trans raw')
    args = parser.parse_args()
    global XTRANS
    XTRANS = 'cut' if args.xtrans else 'raf' if args.raf else None
    unknown = set(args.groups) - set(GROUPS)
    assert not unknown, f'unknown groups {unknown}'
    top = ROOT / 'build/enhance-apply'
    top.mkdir(exist_ok=True)
    for name in args.groups or GROUPS:
        available = next(int(line.split()[1]) for line in Path('/proc/meminfo').read_text().splitlines()
                         if line.startswith('MemAvailable:'))
        assert available >= 4 * 1024 * 1024, f'only {available // 1024} MiB available'
        work = Path(tempfile.mkdtemp(dir=top, prefix=f'{name}-{XTRANS or "bayer"}-'))
        print(f'== {name} ({work})', flush=True)
        start, before = time.monotonic(), len(failures)
        run = Run(work)
        try:
            GROUPS[name](run)
        except Exception as error:  # a group's crash is its failure; go on
            import traceback
            traceback.print_exc()
            failures.append(f'{name}: {error}')
        finally:
            try:
                run.stop()
            except Exception as error:
                failures.append(f'{name}: the engine did not quit: {error}')
        print(f'== {name}: {len(failures) - before} failures, {time.monotonic() - start:.0f} s, '
              f'engine peak {run.peak // 1024} MiB', flush=True)
        if not args.keep and len(failures) == before:
            shutil.rmtree(work)
    print('FAILED: ' + '; '.join(failures) if failures else 'all passed')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
