#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check of AI masks stored as pixels (darktable pixel forms), no GUI.

A tagged ai_object (or ai_mask) with `pixels: true` writes the soft mask as an
entry of the photo's .dtdata sidecar and replies `pixels` plus a coarse `paths`
outline. `mask` builds a DT_MASKS_OBJECT form from them, `masks` reads it back.
Cases (each prints PASS, FAIL or SKIP):

  a  object -> mask -> save: one entry beside the photo, the mask applies
     inside the subject and not outside (mask map and render)
  b  the edit survives a real engine quit and a restart (XMP, .dtdata, library)
  c  refine adds an entry, a save keeps both, dtdata_sweep keeps the used one
  d  a brush with the object subtracted; the object with a luminance range
  e  a pixel object without an Immage recipe (as darktable makes one) reads
     back as {type: pixel, id}, is kept by a re-save, and an unknown id errors
  f  a deleted .dtdata: `masks` says missing, the form is kept by a re-save
  g  a backdrop request stores pixels too; the mask keeps less on the backdrop
     just outside than the plain matte, reads back, turns off, survives a restart
     and serves second in a mask
  h  a held drive refuses the write (IMMAGE_TEST_STALL_DIR)
  i  the feather reads back
  j  a paste: two targets, each with its own tagged pixel mask written while it is
     open inside a paste batch; commit, undo, redo and abort keep each target's
     saved .dtdata and mask consistent
  k  a save that compresses history (a module switched off) while the mask is
     not yet used by an adjustment keeps the entry; the adjustment set after it
     applies inside the subject
  l  an AI write landing while a save compresses history waits for it and is
     kept (the compress held open by IMMAGE_TEST_COMPRESS_DELAY_MS)
  m  the stored pixel mask aligns with the guide outline through lens
     correction, rotation and crop, then survives a restart (--transformed-raw)
  n  a selection after a flip, or after a crop moved at the same size, is made
     on the photo as it is now, not on the framing of the selection before
  o  a darktable pixel shape, or its whole mask, comes back after a delete, at its
     place among the others and with its pixels after a save and restart; a refused
     mask write leaves the mask, or the lack of one, as it was

The cases that run the Select Object model are skipped when it is not in
build/ai-models (or --models). Exit 1 on any FAIL. Photos are synthetic and
live in a temp directory. Case m uses a copy of the supplied RAW.
"""
import argparse
import json
import math
import os
from pathlib import Path
import shutil
import struct
import sys
import tempfile
import time
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import engine_session as es

ROOT = es.ROOT
SAM = 'mask-object-sam21-small'
W, H = 800, 600
TOL = 6  # of 255: maps are 8 bit and resampled

results = {'PASS': 0, 'FAIL': 0, 'SKIP': 0}


def say(kind, label, detail=''):
    results[kind] += 1
    print(f'{kind} {label}' + (f' ({detail})' if detail else ''), flush=True)


def check(label, ok, detail=''):
    say('PASS' if ok else 'FAIL', label, detail if not ok or detail else '')
    return ok


def tiff(w, h, pixel):
    tags = [(256, 4, w), (257, 4, h), (258, 3, 0), (259, 3, 1), (262, 3, 2), (273, 4, 0), (274, 3, 1),
            (277, 3, 3), (278, 4, h), (279, 4, w * h * 3), (284, 3, 1)]
    extra = 8 + 2 + 12 * len(tags) + 4
    out = b'II' + struct.pack('<HIH', 42, 8, len(tags))
    for tag, kind, value in tags:
        count = 3 if tag == 258 else 1
        if tag == 258:
            value = extra
        elif tag == 273:
            value = extra + 6
        out += struct.pack('<HHI', tag, kind, count)
        out += struct.pack('<I', value) if kind == 4 or count > 1 else struct.pack('<H', value) + b'\0\0'
    out += struct.pack('<IHHH', 0, 8, 8, 8)
    rows = bytearray()
    for y in range(h):
        for x in range(w):
            rows += bytes(pixel(x / w, y / h))
    return out + bytes(rows)


def ramp_subject(u, v):
    """A grey horizontal ramp with a red ellipse (the subject) at the centre."""
    g = 20 + int(u * 220)
    if ((u - 0.5) / 0.2) ** 2 + ((v - 0.5) / 0.3) ** 2 < 1:
        return (min(255, g + 90), g // 2, g // 3)
    return (g, g, g)


def flat_subject(u, v):
    """A flat blue backdrop with the same subject: the plain, colorful backdrop
    ai.c _backdrop looks for (a grey one is not colorful enough)."""
    if ((u - 0.5) / 0.2) ** 2 + ((v - 0.5) / 0.3) ** 2 < 1:
        return (230, 70, 50)
    return (40, 110, 220)


def left_subject(u, v):
    """flat_subject with the subject left of the centre: a flip moves it."""
    return flat_subject(u + 0.25, v)


class Case:
    """One photo, one work folder, engines started on demand."""

    def __init__(self, base, name, engine, models, pixel=ramp_subject, env=None, source=None):
        self.work = base / name
        self.work.mkdir()
        if source:
            self.photo = self.work / f'photo{source.suffix}'
            shutil.copyfile(source, self.photo)
        else:
            self.photo = self.work / 'photo.tif'
            self.photo.write_bytes(tiff(W, H, pixel))
        self.engine = engine
        self.models = models
        self.env = env or {}
        self.eng = None

    def start(self):
        old = {k: os.environ.get(k) for k in self.env}
        os.environ.update(self.env)
        try:
            self.eng = es.Eng(self.engine, self.work, models=self.models)
        finally:
            for k, v in old.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
        self.eng.ok({'cmd': 'open', 'path': str(self.photo)})
        return self.eng

    def quit(self):
        """A real quit: the engine exits by itself and its code is returned."""
        eng = self.eng
        eng.ask({'cmd': 'quit'}, 60)
        code = eng.child.wait(60)
        eng.log.close()
        self.eng = None
        return code

    def stop(self):
        if self.eng:
            self.eng.shutdown()
            self.eng = None

    @property
    def xmp(self):
        return self.photo.with_name(self.photo.name + '.xmp')

    @property
    def dtdata(self):
        return self.photo.with_name(self.photo.name + '.dtdata')

    def entries(self):
        if not self.dtdata.exists():
            return []
        with zipfile.ZipFile(self.dtdata) as z:
            return sorted(n for n in z.namelist() if n.startswith('mask-') and n.endswith('.png'))

    # engine helpers
    def ai(self, **req):
        """A tagged AI request with pixels, its reply."""
        reply = self.eng.ask_tagged({'cmd': 'ai_object', 'pixels': True} | req, 180)
        assert reply is not None, 'no reply to the AI request (timeout)'
        return reply

    def object_shape(self, reply, mode='add', feather=0.0, recipe=True, points=((0.5, 0.5, 1),)):
        s = {'type': 'object', 'mode': mode, 'feather': feather, 'pixels': reply['pixels'],
             'paths': reply['paths']}
        if recipe:
            s['ai'] = {'kind': 'object', 'points': [list(p) for p in points]}
        return s

    def mask(self, name, shapes, expose=1.0):
        self.eng.ok({'cmd': 'mask', 'name': name, 'shapes': shapes})
        self.eng.ok({'cmd': 'set', 'op': 'exposure', 'instance': name, 'mask': name, 'invert': False,
                     'opacity': 100, 'enabled': True, 'params': {'exposure': expose}})

    def map(self, name, w=80, h=60):
        out = self.work / f'{name}-{w}.u8'
        reply = self.eng.ok({'cmd': 'mask_map', 'op': f'exposure#{name}', 'width': w, 'height': h,
                             'out': str(out)})
        data = out.read_bytes()
        assert len(data) == reply['width'] * reply['height'], (len(data), reply)
        return list(data), reply['width'], reply['height']

    def shapes(self, name):
        masks = self.eng.ok({'cmd': 'masks', 'fields': {}})['masks']
        found = [m for m in masks if m['name'] == name]
        return found[0]['shapes'] if found else None

    def render(self, w=160, h=120):
        out = self.work / 'frame.rgba'
        reply = self.eng.ok({'cmd': 'render', 'width': w, 'height': h, 'rgba': str(out)})
        data = out.read_bytes()
        rw, rh = reply.get('width', w), reply.get('height', h)
        return data, rw, rh


def close_to(got, want, tol=TOL):
    return max(abs(a - b) for a, b in zip(got, want))


def at(data, w, h, x, y):
    return data[int(y * h) * w + int(x * w)]


def subject_ok(case, label='the object mask'):
    """The model found the synthetic subject: on at its centre, off at a corner."""
    m, w, h = case.map('Obj')
    on, off = at(m, w, h, 0.5, 0.5), at(m, w, h, 0.05, 0.05)
    return check(f'{label} covers the subject and not the corner', on > 240 and off < 15,
                f'centre {on}, corner {off}')


# ----------------------------------------------------------------- cases


def case_a(base, engine, models):
    c = Case(base, 'a', engine, models)
    try:
        c.start()
        before, rw, rh = c.render()
        r = c.ai(points=[[0.5, 0.5, 1]])
        if not check('a: the reply carries pixels and a coarse outline',
                     r.get('ok') and r.get('pixels') and r.get('paths'), str(r)[:200]):
            return
        px = r['pixels']
        check('a: pixels describe a stored 8-bit entry',
              px['entry'].endswith('.png') and px['bpc'] == 8 and px['width'] > 0 and px['height'] > 0
              and px['producer'] == SAM, str(px))
        c.mask('Obj', [c.object_shape(r)])
        subject_ok(c)
        c.eng.ok({'cmd': 'save'})
        entries = c.entries()
        check('a: one .dtdata entry beside the photo, the one replied',
              entries == [px['entry']], str(entries))
        shown = c.shapes('Obj') or []
        obj = [s for s in shown if s.get('type') == 'object']
        check('a: masks reads one object back with pixels and paths',
              len(obj) == 1 and obj[0].get('pixels') == px and obj[0].get('paths')
              and obj[0].get('mode') == 'add', str([s.get('type') for s in shown]))
        after, _, _ = c.render()
        # RGBA: compare a pixel in the subject and one in the corner
        def px_at(d, x, y):
            i = (int(y * rh) * rw + int(x * rw)) * 4
            return sum(d[i:i + 3])
        check('a: the render is brighter inside the subject', px_at(after, 0.5, 0.5) > px_at(before, 0.5, 0.5) + 30,
              f'{px_at(before, 0.5, 0.5)} -> {px_at(after, 0.5, 0.5)}')
        check('a: the render is unchanged outside', px_at(after, 0.05, 0.05) == px_at(before, 0.05, 0.05),
              f'{px_at(before, 0.05, 0.05)} -> {px_at(after, 0.05, 0.05)}')
    finally:
        c.stop()


def case_b(base, engine, models):
    c = Case(base, 'b', engine, models)
    try:
        c.start()
        r = c.ai(points=[[0.5, 0.5, 1]])
        c.mask('Obj', [c.object_shape(r)])
        c.eng.ok({'cmd': 'save'})
        first, _, _ = c.map('Obj')
        code = c.quit()
        check('b: the engine exits by itself on quit', code == 0, f'exit code {code}')
        check('b: the XMP is still beside the photo after quit', c.xmp.exists() and c.xmp.stat().st_size > 0,
              f'{c.xmp.name} exists: {c.xmp.exists()}')
        check('b: the .dtdata is still beside the photo after quit', c.entries() == [r['pixels']['entry']],
              str(c.entries()))
        c.start()
        shown = c.shapes('Obj') or []
        obj = [s for s in shown if s.get('type') == 'object']
        check('b: a fresh engine reads the object back',
              len(obj) == 1 and obj[0].get('pixels', {}).get('entry') == r['pixels']['entry']
              and not obj[0].get('missing'), str(shown)[:200])
        again, _, _ = c.map('Obj')
        check('b: and renders the same mask', close_to(first, again) <= 2, f'worst {close_to(first, again)}')
        # the other way an engine ends: its input closes (the app dying)
        # an edit made after the last save, then a quit: both masks must come through (it once lost the
        # new mask's shapes: form ids from the clock collided with the loaded edit's, masks.c _new_form)
        c.quit()
        c.start()
        c.eng.ok({'cmd': 'mask', 'name': 'Unsaved', 'shapes': [c.object_shape(r)]})
        c.eng.ok({'cmd': 'set', 'op': 'exposure', 'instance': 'Unsaved', 'mask': 'Unsaved', 'invert': False,
                  'opacity': 100, 'enabled': True, 'params': {'exposure': 1}})
        c.quit()
        c.start()
        kept = [s for s in (c.shapes('Obj') or []) if s.get('type') == 'object']
        check('b: after an unsaved edit and a quit the saved object is intact',
              len(kept) == 1 and kept[0].get('pixels', {}).get('entry') == r['pixels']['entry'] and not kept[0].get('missing'),
              str(kept)[:200])
        c.eng.child.stdin.close()
        try:
            code = c.eng.child.wait(60)
        except Exception:
            code = None
        c.eng.log.close()
        c.eng = None
        check('b: the XMP survives the engine ending on a closed input', c.xmp.exists() and c.xmp.stat().st_size > 0,
              f'exit {code}')
    finally:
        c.stop()


def case_c(base, engine, models):
    c = Case(base, 'c', engine, models)
    try:
        c.start()
        r1 = c.ai(points=[[0.5, 0.5, 1]])
        c.mask('Obj', [c.object_shape(r1)])
        c.eng.ok({'cmd': 'save'})
        # the refine: another click, so another entry
        r2 = c.ai(points=[[0.5, 0.5, 1], [0.6, 0.5, 0]])
        if not check('c: a refine with a negative click writes a different entry',
                     r2.get('ok') and r2['pixels']['entry'] != r1['pixels']['entry'], str(r2)[:160]):
            return
        c.mask('Obj', [c.object_shape(r2, points=((0.5, 0.5, 1), (0.6, 0.5, 0)))], expose=1.0)
        c.eng.ok({'cmd': 'save'})
        check('c: both entries are present after the save (no sweep on save)',
              set(c.entries()) == {r1['pixels']['entry'], r2['pixels']['entry']}, str(c.entries()))
        both = set(c.entries())
        xmp = next(c.dtdata.parent.glob('*.xmp'))

        def kept(what):
            c.eng.ok({'cmd': 'dtdata_sweep', 'imgid': 1})
            time.sleep(1.5)
            check(f'c: dtdata_sweep leaves {what} alone', set(c.entries()) == both, str(c.entries()))
        # its undo steps, or a mask not in the history yet, may name either
        kept('an open photo')
        c.eng.ok({'cmd': 'close'})
        # a sidecar another program or computer wrote may name either too
        ours, stat = xmp.read_bytes(), xmp.stat()
        xmp.write_bytes(ours + b'\n')
        kept('a photo whose sidecar is not ours')
        xmp.write_bytes(ours)
        os.utime(xmp, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        # the sweep is queued on the AI thread and has no reply: wait for it
        c.eng.ok({'cmd': 'dtdata_sweep', 'imgid': 1})
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline and r1['pixels']['entry'] in c.entries():
            time.sleep(0.2)
        entries = c.entries()
        check('c: dtdata_sweep leaves only the referenced entry',
              entries == [r2['pixels']['entry']], str(entries))
    finally:
        c.stop()


def case_d(base, engine, models):
    c = Case(base, 'd', engine, models)
    luma = {'type': 'luminance', 'lo': -3.0, 'hi': -1.0, 'feather': 1.0}
    brush = {'type': 'brush', 'points': [[0.2, 0.5], [0.8, 0.5]], 'size': 0.3, 'hardness': 1.0, 'mode': 'add',
             'feather': 0.0}
    try:
        c.start()
        r = c.ai(points=[[0.5, 0.5, 1]])
        c.mask('O', [c.object_shape(r)])
        subject_ok_map = c.map('O')
        o, w, h = subject_ok_map
        if not check('d: the object alone covers the subject', at(o, w, h, 0.5, 0.5) > 240 and at(o, w, h, 0.05, 0.05) < 15):
            return
        c.mask('B', [brush])
        b, _, _ = c.map('B')
        check('d: the brush covers the middle band', at(b, w, h, 0.3, 0.5) > 240 and at(b, w, h, 0.5, 0.05) < 15)
        c.mask('L', [luma])
        lm, _, _ = c.map('L')
        check('d: the range is partial', min(lm) < 60 and max(lm) > 200, f'{min(lm)}..{max(lm)}')
        sub = dict(c.object_shape(r), mode='subtract')
        c.mask('BO', [brush, sub])
        bo, _, _ = c.map('BO')
        want = [bb * (255 - oo) // 255 for bb, oo in zip(b, o)]
        check('d: brush minus the pixel object is B * (1 - O)', close_to(bo, want) <= TOL,
              f'worst {close_to(bo, want)}')
        check('d: inside the subject the subtracted brush is off, outside it stays on',
              at(bo, w, h, 0.5, 0.5) < 15 and at(bo, w, h, 0.25, 0.5) > 240,
              f'{at(bo, w, h, 0.5, 0.5)} / {at(bo, w, h, 0.25, 0.5)}')
        c.mask('OL', [c.object_shape(r), luma])
        ol, _, _ = c.map('OL')
        want = [oo * ll // 255 for oo, ll in zip(o, lm)]
        check('d: the object with a luminance range is O * r', close_to(ol, want) <= TOL,
              f'worst {close_to(ol, want)}')
        shown = c.shapes('BO') or []
        check('d: the combination reads back as a brush and a subtracted object',
              [(s.get('type'), s.get('mode')) for s in shown] == [('brush', 'add'), ('object', 'subtract')],
              str([(s.get('type'), s.get('mode')) for s in shown]))
    finally:
        c.stop()


def case_e(base, engine, models):
    c = Case(base, 'e', engine, models)
    try:
        c.start()
        r = c.ai(points=[[0.5, 0.5, 1]])
        # no `ai` recipe: the form is what darktable's own object tool leaves
        c.mask('Pix', [c.object_shape(r, recipe=False)])
        shown = c.shapes('Pix') or []
        pix = [s for s in shown if s.get('type') == 'pixel']
        if not check('e: an object without a recipe reads back as {type: pixel, id}',
                     len(pix) == 1 and isinstance(pix[0].get('id'), int), str(shown)[:200]):
            return
        before, w, h = c.map('Pix')
        # a re-save: the shape goes back with its id, the pixels stay
        shape = {'type': 'pixel', 'id': pix[0]['id'], 'mode': 'add'}
        c.mask('Pix', [shape])
        again, _, _ = c.map('Pix')
        check('e: re-saving the {type: pixel, id} shape keeps the mask',
              close_to(before, again) <= 2 and at(again, w, h, 0.5, 0.5) > 240,
              f'worst {close_to(before, again)}')
        shown = c.shapes('Pix') or []
        check('e: and it still reads back as a pixel object',
              [s.get('type') for s in shown] == ['pixel'] and shown[0]['id'] == pix[0]['id'],
              str([(s.get('type'), s.get('id')) for s in shown]))
        # the id must be one of this mask's
        bad = c.eng.ask({'cmd': 'mask', 'name': 'Pix', 'shapes': [{'type': 'pixel', 'id': 987654, 'mode': 'add'}]}, 60)
        check('e: an unknown pixel id is refused', bad and not bad.get('ok') and 'not in mask' in str(bad.get('error')),
              str(bad)[:160])
    finally:
        c.stop()


def case_f(base, engine, models):
    c = Case(base, 'f', engine, models)
    try:
        c.start()
        r = c.ai(points=[[0.5, 0.5, 1]])
        c.mask('Obj', [c.object_shape(r)])
        c.eng.ok({'cmd': 'save'})
        c.quit()
        c.dtdata.unlink()
        c.start()
        shown = c.shapes('Obj') or []
        obj = [s for s in shown if s.get('type') == 'object']
        check('f: with the .dtdata gone the object reads back as missing',
              len(obj) == 1 and obj[0].get('missing') is True and obj[0].get('pixels', {}).get('entry'),
              str(shown)[:200])
        # the page re-saves what it read, at once after the open. (darktable numbers forms from the
        # clock, so a restart within seconds made ids the loaded edit already held, and the re-saved
        # object was lost: masks.c _new_form picks a free id)
        objects = [s for s in shown if s.get('type') == 'object']
        c.eng.ok({'cmd': 'mask', 'name': 'Obj', 'shapes': objects})
        now = c.shapes('Obj') or []
        check('f: a re-save right after the open keeps the form',
              len(now) == 1 and now[0].get('type') == 'object', str(now)[:200])
        c.eng.ok({'cmd': 'mask', 'name': 'Obj', 'shapes': objects})
        c.eng.ok({'cmd': 'save'})
        shown = c.shapes('Obj') or []
        check('f: a re-save keeps the form (still an object, still missing)',
              len(shown) == 1 and shown[0].get('type') == 'object' and shown[0].get('missing') is True,
              str(shown)[:200])
    finally:
        c.stop()


def ring_mean(m, w, h, r0, r1):
    """The mask's mean over the band r0-r1 pixels outside (negative: inside)
    the synthetic subject's ellipse, in a full-size map."""
    rx, ry, mean = 0.2 * w, 0.3 * h, 0.5 * (0.2 * w + 0.3 * h)
    total = n = 0
    for y in range(h):
        for x in range(w):
            d = (math.hypot((x + 0.5 - w / 2) / rx, (y + 0.5 - h / 2) / ry) - 1) * mean
            if r0 <= d < r1:
                total += m[y * w + x]
                n += 1
    return total / n / 255


def case_g(base, engine, models):
    c = Case(base, 'g', engine, models, pixel=flat_subject)
    try:
        c.start()
        r = c.ai(points=[[0.5, 0.5, 1]], backdrop=True)
        if not check('g: a backdrop request replies', r.get('ok'), str(r)[:200]):
            return
        bd = r.get('backdrop') or {}
        if not check('g: a backdrop request returns pixels and the backdrop',
                     bool(r.get('pixels')) and len(bd.get('range', [])) == 4 and bool(r.get('paths')),
                     f'keys {sorted(r)}'):
            return
        check('g: it wrote one sidecar entry', c.entries() == [r['pixels']['entry']], str(c.entries()))
        shape = c.object_shape(r) | {'backdrop': {'range': bd['range'], 'paths': bd['paths'],
                                                  'plain': bd.get('plain', [])}}
        c.mask('Obj', [shape])
        subject_ok(c, 'g: the backdrop pixel mask')
        on, w, h = c.map('Obj', W, H)
        back = [s for s in c.shapes('Obj') or [] if s.get('type') == 'object']
        got = back[0] if back else {}
        check('g: masks reads back one pixel object with its backdrop on',
              len(back) == 1 and got.get('pixels') == r['pixels'] and got.get('backdrop', {}).get('off') is False
              and all(abs(a - b) < 1e-4 for a, b in zip(got.get('backdrop', {}).get('range', []), bd['range'])),
              str(got)[:300])
        # turned off, the plain matte: the backdrop holds the mask off the color
        c.mask('Obj', [got | {'backdrop': got['backdrop'] | {'off': True}}])
        off_back = [s for s in c.shapes('Obj') or [] if s.get('type') == 'object']
        check('g: turned off, it reads back off', len(off_back) == 1
              and off_back[0].get('backdrop', {}).get('off') is True, str(off_back)[:200])
        subject_ok(c, 'g: the plain matte, backdrop off')
        off, _, _ = c.map('Obj', W, H)
        halo_on, halo_off = ring_mean(on, w, h, 1, 4), ring_mean(off, w, h, 1, 4)
        check('g: on, less of the mask falls on the backdrop just outside', halo_on < halo_off,
              f'{halo_on:.3f} on, {halo_off:.3f} off')
        rim_on, rim_off = ring_mean(on, w, h, -4, -1), ring_mean(off, w, h, -4, -1)
        check('g: on, the rim just inside stays in the mask', rim_on > 0.8, f'{rim_on:.3f} on, {rim_off:.3f} off')
        # back on, saved, and read back after a restart
        c.mask('Obj', [got])
        c.eng.ok({'cmd': 'save'})
        c.quit()
        c.start()
        again = [s for s in c.shapes('Obj') or [] if s.get('type') == 'object']
        check('g: after a restart it reads back with its backdrop on', len(again) == 1
              and again[0].get('pixels') == r['pixels'] and again[0].get('backdrop', {}).get('off') is False,
              str(again)[:200])
        subject_ok(c, 'g: after a restart, the backdrop pixel mask')
        # elsewhere in a mask, after a brush, the plain matte serves
        brush = {'type': 'ellipse', 'mode': 'add', 'x': 0.1, 'y': 0.1, 'rx': 0.05, 'ry': 0.05, 'feather': 0.0}
        c.mask('Obj', [brush, again[0]])
        second = [s for s in c.shapes('Obj') or [] if s.get('type') == 'object']
        check('g: second in a mask it reads back with its backdrop', len(second) == 1
              and second[0].get('backdrop', {}).get('off') is False, str(second)[:200])
        subject_ok(c, 'g: second in a mask, the plain matte')
    finally:
        c.stop()


def case_h(base, engine, models):
    stall = base / 'h-stall'
    stall.mkdir()
    (stall / '.release').touch()
    c = Case(stall, 'h', engine, models, env={'IMMAGE_TEST_STALL_DIR': str(stall)})
    try:
        c.start()
        ok = c.ai(points=[[0.5, 0.5, 1]])
        check('h: while the drive answers, pixels are written', bool(ok.get('pixels')), str(ok)[:160])
        # a second photo whose read is stuck holds the drive (about 5 s)
        other = c.work / 'other.tif'
        other.write_bytes(tiff(64, 48, flat_subject))
        (stall / '.release').unlink()
        held = c.eng.ask({'cmd': 'import', 'files': [str(other)]}, 60)
        check('h: a stuck read holds the drive', bool(held) and held.get('held') == [str(stall)], str(held)[:200])
        n = len(c.entries())
        r = c.ai(points=[[0.4, 0.5, 1]])
        check('h: a held drive refuses the write',
              r.get('ok') is False and 'not answering' in str(r.get('error')), str(r)[:200])
        check('h: and writes no entry', len(c.entries()) == n, f'{n} -> {len(c.entries())}')
        (stall / '.release').touch()
    finally:
        (stall / '.release').touch()
        c.stop()


def case_i(base, engine, models):
    c = Case(base, 'i', engine, models)
    try:
        c.start()
        r = c.ai(points=[[0.5, 0.5, 1]])
        c.mask('Obj', [c.object_shape(r, feather=0.02)])
        c.eng.ok({'cmd': 'save'})
        got = (c.shapes('Obj') or [{}])[0].get('feather')
        check('i: the feather reads back (0.02)', got is not None and abs(got - 0.02) < 0.002, f'got {got}')
        sharp, w, h = c.map('Obj')
        c.quit()
        c.start()
        got = (c.shapes('Obj') or [{}])[0].get('feather')
        check('i: and after a restart', got is not None and abs(got - 0.02) < 0.002, f'got {got}')
        # a feather widens the edge: the same mask without one is harder
        c.mask('Hard', [c.object_shape(r, feather=0.0)])
        hard, _, _ = c.map('Hard')
        soft = sum(1 for v in sharp if 8 < v < 247)
        crisp = sum(1 for v in hard if 8 < v < 247)
        check('i: the feather softens the edge in the mask map', soft > crisp, f'{crisp} -> {soft} partial pixels')
    finally:
        c.stop()


def case_j(base, engine, models):
    """Mirror batchPaste.runPaste: pasteBatch begin, per target open (real imgid),
    tagged ai_object with pixels, mask, save and close, then commit."""
    c = Case(base, 'j', engine, models)
    try:
        c.start()
        first = c.photo
        second = c.work / 'second.tif'
        second.write_bytes(tiff(W, H, ramp_subject))
        ids = {first: c.eng.ok({'cmd': 'open', 'path': str(first)})['imgid']}
        c.eng.ok({'cmd': 'close'})
        ids[second] = c.eng.ok({'cmd': 'open', 'path': str(second)})['imgid']
        c.eng.ok({'cmd': 'close'})
        targets = [first, second]

        def sidecar(p):
            return p.with_name(p.name + '.dtdata')

        def entries(p):
            if not sidecar(p).exists():
                return []
            with zipfile.ZipFile(sidecar(p)) as z:
                return sorted(n for n in z.namelist() if n.startswith('mask-') and n.endswith('.png'))

        def objects(p):
            c.eng.ok({'cmd': 'open', 'path': str(p), 'imgid': ids[p]})
            try:
                masks = c.eng.ok({'cmd': 'masks', 'fields': {}})['masks']
                return {m['name']: [x for x in m['shapes'] if x.get('type') == 'object'] for m in masks}
            finally:
                c.eng.ok({'cmd': 'close'})

        def brightness(p):
            c.eng.ok({'cmd': 'open', 'path': str(p), 'imgid': ids[p]})
            try:
                data, rw, rh = c.render()
            finally:
                c.eng.ok({'cmd': 'close'})
            i = (int(0.5 * rh) * rw + int(0.5 * rw)) * 4
            j = (int(0.05 * rh) * rw + int(0.05 * rw)) * 4
            return sum(data[i:i + 3]), sum(data[j:j + 3])

        plain = {p: brightness(p) for p in targets}
        batch = c.eng.ok({'cmd': 'paste_batch', 'action': 'begin', 'imgids': [ids[p] for p in targets]})['token']
        made = {}
        for p in targets:
            c.eng.ok({'cmd': 'open', 'path': str(p), 'imgid': ids[p]})
            r = c.ai(points=[[0.5, 0.5, 1]])
            if not check(f'j: {p.name}: the paste run replies with pixels', r.get('ok') and r.get('pixels'), str(r)[:200]):
                return
            made[p] = r['pixels']['entry']
            c.mask('Obj', [c.object_shape(r)])
            c.eng.ok({'cmd': 'save'})
            c.eng.ok({'cmd': 'close'})
            check(f'j: {p.name}: the entry is in its own .dtdata before the commit', made[p] in entries(p), str(entries(p)))
        c.eng.ok({'cmd': 'paste_batch', 'action': 'commit', 'token': batch})
        for p in targets:
            check(f'j: {p.name}: after the commit its .dtdata holds the entry', entries(p) == [made[p]], str(entries(p)))
            got = objects(p).get('Obj', [])
            check(f'j: {p.name}: masks reads the object back with pixels',
                  len(got) == 1 and got[0].get('pixels', {}).get('entry') == made[p] and not got[0].get('missing'),
                  str(got)[:200])
            on, off = brightness(p)
            check(f'j: {p.name}: the render lifts inside the object only',
                  on > plain[p][0] + 30 and off == plain[p][1], f'{plain[p]} -> {(on, off)}')
        # undo returns each target's history; what it referenced stays
        undo = c.eng.ok({'cmd': 'paste_batch', 'action': 'undo', 'token': batch})
        check('j: undo reports no failures', not any(u.get('error') for u in undo.get('updates', [])), str(undo)[:200])
        for p in targets:
            check(f'j: {p.name}: undo removes the mask', not objects(p).get('Obj'), str(objects(p))[:160])
            check(f'j: {p.name}: undo drops no entry (an unreferenced leftover is fine)', made[p] in entries(p), str(entries(p)))
        redo = c.eng.ok({'cmd': 'paste_batch', 'action': 'redo', 'token': batch})
        check('j: redo reports no failures', not any(u.get('error') for u in redo.get('updates', [])), str(redo)[:200])
        for p in targets:
            got = objects(p).get('Obj', [])
            check(f'j: {p.name}: redo brings the object back with its entry',
                  len(got) == 1 and got[0].get('pixels', {}).get('entry') == made[p] and not got[0].get('missing')
                  and made[p] in entries(p), f'{str(got)[:160]} {entries(p)}')
        c.eng.ok({'cmd': 'paste_batch', 'action': 'release', 'token': batch})
        # an aborted paste: the second run's mask is rolled back, the first stays whole
        batch = c.eng.ok({'cmd': 'paste_batch', 'action': 'begin', 'imgids': [ids[first]]})['token']
        c.eng.ok({'cmd': 'open', 'path': str(first), 'imgid': ids[first]})
        r = c.ai(points=[[0.5, 0.5, 1]])
        c.mask('Obj2', [c.object_shape(r)])
        c.eng.ok({'cmd': 'save'})
        c.eng.ok({'cmd': 'close'})
        abort = c.eng.ok({'cmd': 'paste_batch', 'action': 'abort', 'token': batch})
        check('j: abort reports no failures', not any(u.get('error') for u in abort.get('updates', [])), str(abort)[:200])
        left = objects(first)
        check('j: abort removes the new mask and keeps the pasted one',
              not left.get('Obj2') and len(left.get('Obj', [])) == 1
              and left['Obj'][0].get('pixels', {}).get('entry') == made[first] and made[first] in entries(first),
              f'{sorted(left)} {entries(first)}')
        c.eng.ok({'cmd': 'paste_batch', 'action': 'release', 'token': batch})
    finally:
        c.stop()


def case_k(base, engine, models):
    c = Case(base, 'k', engine, models)
    try:
        c.start()
        c.eng.ok({'cmd': 'set', 'op': 'colorbalancergb', 'enabled': True, 'params': {'saturation_global': 0.2}})
        c.eng.ok({'cmd': 'save'})
        r = c.ai(points=[[0.5, 0.5, 1]])
        if not check('k: the reply carries pixels', r.get('ok') and r.get('pixels'), str(r)[:200]):
            return
        c.eng.ok({'cmd': 'mask', 'name': 'Obj', 'shapes': [c.object_shape(r)]})
        # An unadjusted pixel mask has no module instance yet; mask_map still
        # renders its stored pixels (both plain and inverted) without adding
        # instances or history.
        out = c.work / 'unadj.u8'
        c.eng.ok({'cmd': 'mask_map', 'name': 'Obj', 'width': 80, 'height': 60, 'out': str(out)})
        unadj = list(out.read_bytes())
        check('k: unadjusted pixel mask_map covers the subject and not the corner',
              at(unadj, 80, 60, 0.5, 0.5) > 240 and at(unadj, 80, 60, 0.05, 0.05) < 15,
              f'centre {at(unadj, 80, 60, 0.5, 0.5)}, corner {at(unadj, 80, 60, 0.05, 0.05)}')
        c.eng.ok({'cmd': 'mask_map', 'name': 'Obj', 'width': 80, 'height': 60, 'invert': True, 'out': str(out)})
        unadj_inv = list(out.read_bytes())
        check('k: unadjusted inverted pixel mask_map flips subject and corner',
              at(unadj_inv, 80, 60, 0.5, 0.5) < 15 and at(unadj_inv, 80, 60, 0.05, 0.05) > 240,
              f'centre {at(unadj_inv, 80, 60, 0.5, 0.5)}, corner {at(unadj_inv, 80, 60, 0.05, 0.05)}')
        masks_list = c.eng.ok({'cmd': 'masks', 'fields': {}})['masks']
        obj_entry = [m for m in masks_list if m['name'] == 'Obj'][0]
        check('k: unadjusted mask_map adds no module instances', obj_entry['instances'] == {}, str(obj_entry))
        # the page saves the new mask before a slider attaches an adjustment.
        # a module in the history switched off makes that save compress it,
        # which sweeps the entries no saved history row references (history.c)
        c.eng.ok({'cmd': 'set', 'op': 'colorbalancergb', 'enabled': False, 'params': {'saturation_global': 0.2}})
        c.eng.ok({'cmd': 'save'})
        check('k: a compressing save keeps the entry no history uses yet',
              c.entries() == [r['pixels']['entry']], str(c.entries()))
        check('k: and leaves no kept copy beside the photo',
              not c.dtdata.with_name(c.dtdata.name + '.keep').exists())
        c.eng.ok({'cmd': 'set', 'op': 'exposure', 'instance': 'Obj', 'mask': 'Obj', 'invert': False,
                  'opacity': 100, 'enabled': True, 'params': {'exposure': 1.0}})
        subject_ok(c, 'k: the adjustment set after the save')
    finally:
        c.stop()


def case_l(base, engine, models):
    """An AI write that lands while a save compresses history waits for it,
    so the sweep cannot take it (IMMAGE_TEST_COMPRESS_DELAY_MS holds the
    compress between keeping the sidecar and sweeping it)."""
    c = Case(base, 'l', engine, models, env={'IMMAGE_TEST_COMPRESS_DELAY_MS': '8000'})
    try:
        c.start()
        c.eng.ok({'cmd': 'set', 'op': 'colorbalancergb', 'enabled': True, 'params': {'saturation_global': 0.2}})
        c.eng.ok({'cmd': 'set', 'op': 'colorbalancergb', 'enabled': False, 'params': {'saturation_global': 0.2}})
        tag = c.eng.tagged_send_raw({'cmd': 'ai_object', 'pixels': True, 'points': [[0.5, 0.5, 1]]})
        started = time.monotonic()
        c.eng.ok({'cmd': 'save'}, 60)
        saved = time.monotonic()
        early = tag in c.eng.tagged
        end = saved + 180
        while tag not in c.eng.tagged and time.monotonic() < end:
            c.eng._pump(0.1)
        replied = time.monotonic()
        r = c.eng.tagged.pop(tag, (None, {}))[1]
        if not check('l: the reply carries pixels', r.get('ok') and r.get('pixels'), str(r)[:200]):
            return
        check('l: the save held its compress open long enough', saved - started > 7.5, f'{saved - started:.1f} s')
        # the model finished while the compress was held, so its write waited
        # for it: the reply follows the save's at once. later, the write missed
        # the window and the case proves nothing
        check('l: the AI write landed while the compress held the sidecar',
              not early and replied - saved < 2.0, f'reply {replied - saved:.1f} s after the save')
        check('l: the entry written during the compress is kept', c.entries() == [r['pixels']['entry']],
              str(c.entries()))
        c.eng.ok({'cmd': 'save'}, 60)
        check('l: and survives the next compressing save', c.entries() == [r['pixels']['entry']], str(c.entries()))
    finally:
        c.stop()


def case_m(base, engine, models, source):
    if source is None:
        say('SKIP', 'm: no lens-correctable RAW supplied (--transformed-raw)')
        return

    c = Case(base, 'm', engine, models, source=source)
    try:
        eng = c.start()
        eng.ok({'cmd': 'set', 'op': 'ashift', 'enabled': True, 'params': {'rotation': 5.0}})
        eng.ok({'cmd': 'set', 'op': 'crop', 'enabled': True,
                'params': {'cx': 0.10, 'cy': 0.14, 'cw': 0.85, 'ch': 0.83}})
        eng.ok({'cmd': 'set', 'op': 'lens', 'enabled': False, 'params': {}})
        uncorrected = c.render()
        eng.ok({'cmd': 'set', 'op': 'lens', 'enabled': True, 'params': {}})
        corrected = c.render()
        if not check('m: lens correction changes the cropped and rotated RAW', corrected != uncorrected):
            return

        reply = c.ai(points=[[0.5, 0.5, 1]], inset=False)
        if not check('m: AI returns a stored mask and its guide outline', reply.get('pixels') and reply.get('paths'),
                     reply.get('error', '')):
            return
        pixel_shape = c.object_shape(reply)
        outline_shape = dict(pixel_shape)
        del outline_shape['pixels']
        c.mask('Obj', [pixel_shape])
        c.mask('Outline', [outline_shape], expose=0.0)
        pixels, w, h = c.map('Obj', 1000, 1000)
        outline, ow, oh = c.map('Outline', 1000, 1000)
        assert (w, h) == (ow, oh), ((w, h), (ow, oh))
        assert 0.01 < sum(value >= 128 for value in outline) / len(outline) < 0.99, 'unsuitable centered subject'
        # The outlines are traced from the same guide, but the bezier fit
        # and feather round the contour a little at the half-opacity edge.
        union = sum(a >= 128 or b >= 128 for a, b in zip(pixels, outline))
        overlap = sum(a >= 128 and b >= 128 for a, b in zip(pixels, outline)) / union
        check('m: stored pixels align with the outline on the transformed RAW', overlap > 0.97, f'{overlap:.2%}')

        rendered = c.render()
        eng.ok({'cmd': 'save'})
        assert c.quit() == 0, 'engine failed to quit'
        c.start()
        check('m: saved mask keeps its position after reopening', c.map('Obj', 1000, 1000) == (pixels, w, h))
        check('m: saved edit renders identically after reopening', c.render() == rendered)
    finally:
        c.stop()


def case_n(base, engine, models):
    c = Case(base, 'n', engine, models, pixel=left_subject)
    try:
        eng = c.start()

        def select(label, x, beside):
            """The object at x, and the mask it stores: on at x, off at `beside`, where the
            framing before has the subject."""
            r = c.ai(points=[[x, 0.5, 1]])
            if not check(f'n: {label}: a mask is made', r.get('pixels'), r.get('error', '')):
                return
            c.mask('Obj', [c.object_shape(r, points=((x, 0.5, 1),))])
            m, w, h = c.map('Obj')
            on, off = at(m, w, h, x, 0.5), at(m, w, h, beside, 0.5)
            area = sum(v >= 128 for v in m) / len(m)
            # the ellipse, 0.2 by 0.3 of the photo, is 19% of it; the crops below are 0.7 of it each way
            check(f'n: {label}: the mask is on the subject', on > 240 and off < 15 and area < 0.5,
                  f'subject {on}, beside it {off}, area {area:.2f}')

        select('as opened', 0.25, 0.75)
        eng.ok({'cmd': 'set', 'op': 'flip', 'enabled': True, 'params': {'orientation': 2}})
        select('flipped', 0.75, 0.25)
        eng.ok({'cmd': 'set', 'op': 'flip', 'enabled': True, 'params': {'orientation': 0}})
        # the subject's centre, 0.25 of the photo, in crops of one size
        eng.ok({'cmd': 'set', 'op': 'crop', 'enabled': True, 'params': {'cx': 0.0, 'cy': 0.15, 'cw': 0.7, 'ch': 0.85}})
        select('cropped', 0.25 / 0.7, 0.95)
        eng.ok({'cmd': 'set', 'op': 'crop', 'enabled': True, 'params': {'cx': 0.2, 'cy': 0.15, 'cw': 0.9, 'ch': 0.85}})
        select('crop moved', 0.05 / 0.7, 0.5)
    finally:
        c.stop()


def case_o(base, engine, models):
    c = Case(base, 'o', engine, models)

    def ellipse(x):
        return {'type': 'ellipse', 'x': x, 'y': 0.2, 'rx': 0.05, 'ry': 0.05, 'angle': 0, 'feather': 0.02, 'mode': 'add'}

    def kinds():
        return [(s['type'], s.get('id')) for s in c.shapes('Pix') or []]

    try:
        eng = c.start()
        r = c.ai(points=[[0.5, 0.5, 1]])
        c.mask('Pix', [c.object_shape(r, recipe=False)])
        eng.ok({'cmd': 'save'})
        pid = [s['id'] for s in c.shapes('Pix') if s['type'] == 'pixel'][0]
        shapes = [ellipse(0.2), {'type': 'pixel', 'id': pid, 'mode': 'add'}, ellipse(0.8)]
        c.mask('Pix', shapes)
        want, (before, w, h) = kinds(), c.map('Pix')
        check('o: the mask has its three shapes', [k for k, _ in want] == ['ellipse', 'pixel', 'ellipse'], str(want))

        c.mask('Pix', [ellipse(0.2), ellipse(0.8)])
        check('o: the pixel shape is deleted', [k for k, _ in kinds()] == ['ellipse', 'ellipse'], str(kinds()))
        c.mask('Pix', shapes)
        again = c.map('Pix')[0]
        check('o: and comes back at its place', kinds() == want and close_to(before, again) <= 2,
              f'{kinds()}, worst {close_to(before, again)}')

        for label, bad in (('an unknown pixel id', {'type': 'pixel', 'id': 987654, 'mode': 'add'}),
                           ('an unknown type', {'type': 'nosuchshape', 'mode': 'add'})):
            a = eng.ask({'cmd': 'mask', 'name': 'Pix', 'shapes': [ellipse(0.5), bad, ellipse(0.8)]}, 60)
            kept = c.map('Pix')[0]
            check(f'o: {label} is refused and the mask unchanged',
                  not a.get('ok') and kinds() == want and close_to(before, kept) <= 2, f'{a.get("error")}, {kinds()}')
            a = eng.ask({'cmd': 'mask', 'name': 'New', 'shapes': [ellipse(0.5), bad]}, 60)
            check(f'o: {label} makes no new mask', not a.get('ok') and c.shapes('New') is None, str(c.shapes('New')))

        eng.ok({'cmd': 'mask_delete', 'name': 'Pix'})
        check('o: the mask is deleted', c.shapes('Pix') is None)
        eng.ok({'cmd': 'save'})
        c.mask('Pix', shapes)
        again = c.map('Pix')[0]
        check('o: and comes back whole', kinds() == want and close_to(before, again) <= 2,
              f'{kinds()}, worst {close_to(before, again)}')
        eng.ok({'cmd': 'save'})
        assert c.quit() == 0, 'engine failed to quit'
        c.start()
        again = c.map('Pix')[0]
        check('o: and is there after a restart', [k for k, _ in kinds()] == ['ellipse', 'pixel', 'ellipse']
              and close_to(before, again) <= 2, f'{kinds()}, worst {close_to(before, again)}')
    finally:
        c.stop()


CASES = [case_a, case_b, case_c, case_d, case_e, case_f, case_g, case_h, case_i, case_j, case_k, case_l, case_m, case_n, case_o]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    parser.add_argument('--models', type=Path, default=ROOT / 'build/ai-models')
    parser.add_argument('--only', help='run the cases whose letters are in this text, e.g. abd')
    parser.add_argument('--transformed-raw', type=Path, help='RAW with lens correction and a centered subject for case m')
    args = parser.parse_args()
    if args.transformed_raw and not args.transformed_raw.is_file():
        parser.error(f'RAW is not a file: {args.transformed_raw}')
    if not args.engine.exists():
        print(f'SKIP everything: no engine at {args.engine}')
        return 0
    if not (args.models / SAM).is_dir():
        print(f'SKIP everything: the Select Object model is not in {args.models / SAM}')
        return 0
    es.require_memory('running the pixel mask check')
    with tempfile.TemporaryDirectory(prefix='immage-pixel-masks-') as tmp:
        base = Path(tmp)
        for fn in CASES:
            letter = fn.__name__[-1]
            if args.only and letter not in args.only:
                continue
            try:
                if fn is case_m:
                    fn(base, args.engine, args.models, args.transformed_raw)
                else:
                    fn(base, args.engine, args.models)
            except es.EngineDied as e:
                say('FAIL', f'{letter}: the engine died', str(e)[:300])
            except (AssertionError, KeyError, IndexError, TypeError) as e:
                say('FAIL', f'{letter}: {type(e).__name__}', str(e)[:300])
    print(f"{results['PASS']} passed, {results['FAIL']} failed, {results['SKIP']} skipped; no GUI launched")
    return 1 if results['FAIL'] else 0


if __name__ == '__main__':
    sys.exit(main())
