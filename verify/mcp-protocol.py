#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""`immage mcp` against a real engine, with no display.

    python3 -I verify/mcp-protocol.py PHOTO [--immage BIN] [--engine BIN] [--work DIR]

PHOTO is a RAW; it is copied into a folder under --work (default: the system
temp folder) and the original is never touched. The app's data folder is the
build's own (build/app-runtime for a debug build); the run refuses to start while a
Immage serves the assistant there (assistant/window.json), as `immage mcp` would then use its window. Checks the handshake, the
tools, the mask tools, both framings, that stdout carries nothing but protocol, that the
end of the input stops the server and removes its private copy, that no
file appears beside the photo, export, and save_edits (on a second copy).
"""
import argparse
import base64
import hashlib
import json
import os
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import zlib
import fcntl
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RUNTIME = ROOT / 'build/app-runtime'


def snapshot(folder):
    return {str(p.relative_to(folder)): (hashlib.sha1(p.read_bytes()).hexdigest(), p.stat().st_mtime_ns)
            for p in sorted(folder.rglob('*')) if p.is_file()}


def jpeg_size(data):
    assert data[:2] == b'\xff\xd8', 'not a JPEG'
    i = 2
    while i < len(data):
        assert data[i] == 0xff, 'bad marker'
        marker, length = data[i + 1], struct.unpack('>H', data[i + 2:i + 4])[0]
        if marker in (0xc0, 0xc1, 0xc2):
            h, w = struct.unpack('>HH', data[i + 5:i + 9])
            return w, h
        i += 2 + length
    raise AssertionError('no frame header')


class Server:
    def __init__(self, cmd, env, cwd):
        self.p = subprocess.Popen(cmd, env=env, cwd=cwd, stdin=-1, stdout=-1, stderr=-1)
        self.n = 0
        self.err = []
        threading.Thread(target=lambda: self.err.append(self.p.stderr.read()), daemon=True).start()
        # a hung server must fail the run, not hold it
        self.timer = threading.Timer(600, self.p.kill)
        self.timer.start()

    def send(self, msg, framed=False):
        body = json.dumps(msg).encode()
        self.p.stdin.write(b'Content-Length: %d\r\n\r\n' % len(body) + body if framed else body + b'\n')
        self.p.stdin.flush()

    def read(self):
        line = self.p.stdout.readline()
        assert line, b''.join(self.err)
        if line.lower().startswith(b'content-length:'):
            n = int(line.split(b':')[1])
            assert self.p.stdout.readline().strip() == b''
            return json.loads(self.p.stdout.read(n)), True
        return json.loads(line), False

    def rpc(self, method, params=None, framed=False):
        self.n += 1
        self.send({'jsonrpc': '2.0', 'id': self.n, 'method': method, **({'params': params} if params is not None else {})}, framed)
        reply, was_framed = self.read()
        assert reply['id'] == self.n and was_framed == framed, reply
        return reply

    def tool(self, tool_name, /, **args):
        reply = self.rpc('tools/call', {'name': tool_name, 'arguments': args})
        assert 'result' in reply, reply
        return reply['result']

    def end(self):
        self.p.stdin.close()
        code = self.p.wait(timeout=60)
        self.timer.cancel()
        rest = self.p.stdout.read()
        assert rest == b'', rest
        return code


def j(result):
    assert not result['isError'], result
    return json.loads(result['content'][0]['text'])


def rejected(result, *words):
    assert result['isError'], result
    text = result['content'][0]['text']
    assert 'nothing was changed' in text and all(w in text for w in words), text
    return text


def luminance_mean(s):
    return j(s.tool('image_stats', size=256))['luminance']['mean']


def png_rows(data):
    """An 8-bit RGB or RGBA PNG's rows as lists of (r, g, b)."""
    assert data[:8] == b'\x89PNG\r\n\x1a\n', 'not a PNG'
    i, idat = 8, b''
    while i < len(data):
        n, kind = struct.unpack('>I4s', data[i:i + 8])
        body = data[i + 8:i + 8 + n]
        if kind == b'IHDR':
            w, h, depth, color, _, _, interlace = struct.unpack('>IIBBBBB', body)
            assert depth == 8 and color in (2, 6) and not interlace, (depth, color, interlace)
            bpp = 3 if color == 2 else 4
        elif kind == b'IDAT':
            idat += body
        i += 12 + n
    raw, stride, above, rows = zlib.decompress(idat), w * bpp, bytearray(w * bpp), []
    for y in range(h):
        kind, line = raw[y * (stride + 1)], bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        for x in range(stride):
            a, b, c = line[x - bpp] if x >= bpp else 0, above[x], above[x - bpp] if x >= bpp else 0
            if kind == 1:
                line[x] = (line[x] + a) & 255
            elif kind == 2:
                line[x] = (line[x] + b) & 255
            elif kind == 3:
                line[x] = (line[x] + (a + b) // 2) & 255
            elif kind == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        above = line
        rows.append([tuple(line[x:x + 3]) for x in range(0, stride, bpp)])
    return rows


def ppm_of(jpeg):
    """A render's JPEG as rows of (r, g, b), through ImageMagick."""
    out = subprocess.run(['magick', 'jpg:-', '-depth', '8', 'ppm:-'], input=jpeg, capture_output=True, check=True).stdout
    magic, w, h, _, data = out.split(maxsplit=4)
    assert magic == b'P6'
    w, h = int(w), int(h)
    return [[tuple(data[(y * w + x) * 3:(y * w + x) * 3 + 3]) for x in range(w)] for y in range(h)]


def band(rows, lo, hi):
    """The mean value of the rows from lo to hi (fractions of the height)."""
    part = rows[int(len(rows) * lo):int(len(rows) * hi)]
    return sum(sum(px) for row in part for px in row) / (3 * sum(len(row) for row in part))


def mask_tools(env, args, work, photos, source):
    """The mask tools, on a copy of its own."""
    mine = photos / f'masks{source.suffix}'
    shutil.copy(source, mine)
    before_files = snapshot(photos)
    shots = work / 'mask-shots'
    shots.mkdir()
    s = Server([args.immage, 'mcp', '--allow-save'], env, work)
    count = [0]

    def picture():
        count[0] += 1
        done = j(s.tool('export', out=str(shots / f'{count[0]}.png'), long_edge=300, bpp=8))
        data = Path(done['output']).read_bytes()
        Path(done['output']).unlink()
        return png_rows(data)

    def top(rows):
        return band(rows, 0.0, 0.15)

    def bottom(rows):
        return band(rows, 0.85, 1.0)

    def masks(**kw):
        return j(s.tool('list_masks', **kw))['masks']

    def overlay(name):
        r = s.tool('render', size=300, **({'mask': name} if name else {}))
        assert not r['isError'], r
        return base64.b64decode(r['content'][0]['data'])

    def redness(rows, lo, hi):
        part = rows[int(len(rows) * lo):int(len(rows) * hi)]
        return sum(px[0] - px[1] for row in part for px in row) / sum(len(row) for row in part)

    try:
        s.rpc('initialize', {})
        assert s.tool('list_masks')['isError']
        j(s.tool('open_photo', path=str(mine)))
        assert masks() == []
        listed = j(s.tool('list_masks', controls=True))['controls']
        assert any(c['id'] == 'l_exposure' for c in listed['sliders']) and listed['choices'], listed
        start = picture()

        gradient = {'type': 'gradient', 'x': 0.5, 'y': 0.5, 'angle': 90, 'width': 0.2}
        rejected(s.tool('add_mask', parts=[gradient, {'type': 'ellipse', 'x': 0.5}], values={'l_exposure': -2}), 'rx')
        rejected(s.tool('add_mask', parts=[gradient], values={'l_exposure': 9, 'nope': 1}), 'l_exposure', 'nope')
        assert masks() == [] and picture() == start, 'a refused call changed something'
        assert s.tool('save_edits')['isError'], 'refused calls counted as an edit'

        done = j(s.tool('add_mask', parts=[gradient], name='Sky', values={'l_exposure': -2}))
        assert done['mask']['name'] == 'Sky' and done['mask']['adjustments'][0]['value'] == -2, done
        dark = picture()
        assert top(dark) < top(start) - 10 and abs(bottom(dark) - bottom(start)) < 1.5, (top(start), top(dark), bottom(start), bottom(dark))
        print('ok  add_mask: a gradient darkens the top', round(top(start)), '->', round(top(dark)), 'and leaves the bottom')

        plain, red = ppm_of(overlay(None)), ppm_of(overlay('Sky'))
        assert redness(red, 0, 0.15) > redness(plain, 0, 0.15) + 40, 'the mask is not drawn'
        assert abs(redness(red, 0.85, 1) - redness(plain, 0.85, 1)) < 3, 'the overlay reaches where the mask is not'
        r = s.tool('render', mask='nope')
        assert r['isError'] and 'Sky' in r['content'][0]['text'], r
        j(s.tool('edit_mask', mask='Sky', hidden=True))
        assert abs(top(picture()) - top(start)) < 1, 'a hidden mask still adjusts'
        assert redness(ppm_of(overlay('Sky')), 0, 0.15) > redness(plain, 0, 0.15) + 40, 'a hidden mask is not drawn'
        j(s.tool('edit_mask', mask='Sky', hidden=False))
        assert picture() == dark, 'showing the mask did not bring it back'
        print('ok  render with mask draws it in red, hidden too; an unknown name is an error')

        kept = masks()
        rejected(s.tool('edit_mask', mask='Sky', opacity=50, remove_parts=[0]), 'delete_mask')
        rejected(s.tool('edit_mask', mask='Sky', opacity=50, values={'l_exposure': 'x'}), 'l_exposure')
        rejected(s.tool('delete_mask', mask='nope'), 'Sky')
        assert masks() == kept and picture() == dark, 'a refused call changed the mask'

        j(s.tool('edit_mask', mask='Sky', opacity=50))
        half = picture()
        assert top(dark) + 3 < top(half) < top(start) - 3, (top(dark), top(half), top(start))
        j(s.tool('edit_mask', mask='Sky', opacity=100, invert=True))
        turned = picture()
        assert abs(top(turned) - top(start)) < 1.5 and bottom(turned) < bottom(start) - 10, (top(turned), bottom(turned))
        inverted = ppm_of(overlay('Sky'))
        assert redness(inverted, 0.85, 1) > redness(plain, 0.85, 1) + 40, 'the overlay is not inverted'
        print('ok  edit_mask: opacity and invert')

        # an inverted mask with no adjustment yet is drawn inverted too. the picture
        # under it is another than before: Sky now darkens the bottom, not the top
        plain = ppm_of(overlay(None))
        j(s.tool('add_mask', parts=[gradient], name='Bare', invert=True))
        bare = ppm_of(overlay('Bare'))
        assert redness(bare, 0.85, 1) > redness(plain, 0.85, 1) + 40 and abs(redness(bare, 0, 0.15) - redness(plain, 0, 0.15)) < 3
        j(s.tool('delete_mask', mask='Bare'))
        print('ok  a mask with no adjustment yet is drawn, inverted as it is')

        j(s.tool('edit_mask', mask='Sky', invert=False, rename='Top',
                 add_parts=[{'type': 'ellipse', 'x': 0.5, 'y': 0.08, 'rx': 0.6, 'ry': 0.4, 'mode': 'subtract', 'feather': 0}]))
        got = masks()
        assert [m['name'] for m in got] == ['Top'] and got[0]['parts'][1]['mode'] == 'subtract', got
        assert abs(top(picture()) - top(start)) < top(start) - top(dark), 'the subtracted part changed nothing'
        j(s.tool('edit_mask', mask='Top', remove_parts=[1]))
        assert abs(top(picture()) - top(dark)) < 1, 'removing the part did not restore the mask'

        j(s.tool('edit_mask', mask='Top', reset_adjustments=True))
        assert abs(top(picture()) - top(start)) < 1.5, 'reset left an adjustment'
        again = j(s.tool('edit_mask', mask='Top', values={'l_exposure': -2}))
        assert not again.get('also_changed') and 'module_off' not in again['mask']['adjustments'][0], again
        assert abs(top(picture()) - top(dark)) < 1, 'a slider after Reset does nothing'
        j(s.tool('edit_mask', mask='Top', reset_adjustments=True, values={'l_exposure': -1}))
        assert top(dark) + 3 < top(picture()) < top(start) - 3, 'Reset with a value in one call'
        j(s.tool('edit_mask', mask='Top', values={'l_exposure': -2}))
        print('ok  edit_mask: parts, rename, reset')

        copy = j(s.tool('edit_mask', mask='Top', duplicate_as='Copy', invert=True))
        assert copy['mask']['adjustments'][0]['value'] == -2 and copy['mask']['invert'], copy
        both = picture()
        assert bottom(both) < bottom(start) - 10 and abs(top(both) - top(dark)) < 2, (top(both), bottom(both))
        j(s.tool('delete_mask', mask='Copy'))
        assert abs(bottom(picture()) - bottom(start)) < 1.5
        ranged = j(s.tool('add_mask', parts=[{'type': 'luminance', 'at': [0.5, 0.5], 'half_width': 0.5},
                                             {'type': 'color', 'at': [0.5, 0.5]}], values={'l_exposure': 1}))
        assert [p['type'] for p in ranged['mask']['parts']] == ['luminance', 'color'], ranged
        assert ranged['mask']['parts'][0]['hi'] - ranged['mask']['parts'][0]['lo'] - 1 < 0.02, ranged
        ppm_of(overlay(ranged['mask']['name']))
        j(s.tool('delete_mask', mask=ranged['mask']['name']))
        brush = j(s.tool('add_mask', parts=[{'type': 'brush', 'points': [[0.2, 0.9], [0.8, 0.9]], 'size': 0.2}], values={'l_exposure': -2}))
        assert bottom(picture()) < bottom(start) - 3, 'the brush changed nothing'
        j(s.tool('delete_mask', mask=brush['mask']['name']))
        print('ok  duplicate, ranges picked at a point, brush')

        saved = masks()
        assert j(s.tool('save_edits'))['saved']
        assert s.end() == 0, b''.join(s.err)
        after_files = snapshot(photos)
        assert set(after_files) - set(before_files) == {mine.name + '.xmp'}, set(after_files) - set(before_files)
        assert all(after_files[k] == v for k, v in before_files.items()), 'a file beside the photo changed'
        s = Server([args.immage, 'mcp'], env, work)
        s.rpc('initialize', {})
        j(s.tool('open_photo', path=str(mine)))
        got = masks()
        assert [m['name'] for m in got] == ['Top'] and got[0]['adjustments'] == saved[0]['adjustments'], (saved, got)
        assert abs(top(picture()) - top(dark)) < 1, 'the reopened mask renders differently'
        assert j(s.tool('delete_mask', mask='Top')) == {'deleted': 'Top', 'masks': []}
        assert abs(top(picture()) - top(start)) < 1 and abs(bottom(picture()) - bottom(start)) < 1, 'deleting does not return to the start'
        assert s.end() == 0
    finally:
        s.timer.cancel()
        s.p.kill()
    mine.unlink()
    Path(str(mine) + '.xmp').unlink()
    print('ok  save_edits keeps the mask, only the XMP appears beside the photo, delete returns to the start')


# the models a debug immage looks in (model_dirs.rs)
MODELS = ROOT / 'build/ai-models'


def ai_masks(env, args, work, photos, source):
    """AI selections headless, with whatever models are installed; on a copy of its own."""
    has = {kind: (MODELS / model / 'config.json').exists() for kind, model in (
        ('subject', 'mask-subject-birefnet-lite'), ('sky', 'mask-scene-segformer-b2'),
        ('object', 'mask-object-sam21-small'), ('depth', 'mask-depth-da2-small'), ('face', 'mask-face-parsing'))}
    mine = photos / f'ai{source.suffix}'
    shutil.copy(source, mine)
    before_files = snapshot(photos)
    shots = work / 'ai-shots'
    shots.mkdir()
    s = Server([args.immage, 'mcp', '--allow-save'], env, work)
    count = [0]

    def picture():
        count[0] += 1
        done = j(s.tool('export', out=str(shots / f'{count[0]}.png'), long_edge=300, bpp=8))
        data = Path(done['output']).read_bytes()
        Path(done['output']).unlink()
        return png_rows(data)

    def differs(a, b):
        return sum(1 for ra, rb in zip(a, b) for x, y in zip(ra, rb) if sum(abs(p - q) for p, q in zip(x, y)) > 12) \
            / sum(len(r) for r in a)

    def nothing_beside(what):
        new = set(snapshot(photos)) - set(before_files)
        assert not [n for n in new if n.endswith('.dtdata')], (what, new)
        assert new <= {mine.name + '.xmp'}, (what, new)

    try:
        s.rpc('initialize', {})
        j(s.tool('open_photo', path=str(mine)))
        start = picture()
        refused = [('sky', {'type': 'sky'}), ('depth', {'type': 'depth', 'near': 0, 'far': 0.5})]
        for kind, part in refused:
            if not has[kind]:
                rejected(s.tool('add_mask', parts=[part], values={'l_exposure': -2}), 'not installed', "Masks panel")
                print(f'ok  AI: a missing {kind} model is refused')
        rejected(s.tool('add_mask', parts=[{'type': 'face', 'parts': ['eyes']}]), 'only in the Immage window')
        assert j(s.tool('list_masks'))['masks'] == [] and picture() == start, 'a refused call changed the photo'
        assert s.tool('save_edits')['isError'], 'refused calls counted as an edit'

        runs = [('object', {'type': 'object', 'box': [0.25, 0.2, 0.75, 0.9]}), ('subject', {'type': 'subject'}),
                ('sky', {'type': 'sky'}), ('depth', {'type': 'depth', 'at': [0.5, 0.5]})]
        ran = []
        for kind, part in runs:
            if not has[kind]:
                print(f'skip AI {kind}: its model is not in {MODELS}')
                continue
            print(f'.. AI {kind} running', flush=True)
            began = time.monotonic()
            result = s.tool('add_mask', parts=[part], name=kind, values={'l_exposure': -2})
            took = time.monotonic() - began
            if result['isError'] and 'nothing was found' in result['content'][0]['text']:
                print(f'skip AI {kind}: nothing was found in this photo ({took:.1f} s)')
                continue
            done = j(result)
            if kind != 'depth':
                assert 'traced outlines' in done['edges'], done
            changed = differs(start, picture())
            assert 0.005 < changed < 0.995, (kind, changed)
            drawn = s.tool('render', size=300, mask=kind)
            assert not drawn['isError'], drawn
            nothing_beside(kind)
            j(s.tool('delete_mask', mask=kind))
            assert picture() == start, f'deleting the {kind} mask did not restore the photo'
            print(f'ok  AI {kind}: {took:.1f} s, {changed:.0%} of the picture changed, nothing beside the photo')
            ran.append((kind, part))
        if not ran:
            print('skip AI save and reopen: no selection ran')
            assert s.end() == 0
            return
        kind, part = ran[-1]
        j(s.tool('add_mask', parts=[part], name='Kept', values={'l_exposure': -2}))
        kept = picture()
        nothing_beside('before save_edits')
        assert j(s.tool('save_edits'))['saved']
        nothing_beside('after save_edits')
        assert s.end() == 0, b''.join(s.err)
        s = Server([args.immage, 'mcp'], env, work)
        s.rpc('initialize', {})
        j(s.tool('open_photo', path=str(mine)))
        assert [m['name'] for m in j(s.tool('list_masks'))['masks']] == ['Kept']
        assert differs(kept, picture()) < 0.002, 'the reopened AI mask renders differently'
        assert s.end() == 0
        nothing_beside('after reopening')
        print(f'ok  AI {kind} mask saved and reopened; no .dtdata beside the photo')
    finally:
        s.timer.cancel()
        s.p.kill()
    mine.unlink()
    Path(str(mine) + '.xmp').unlink(missing_ok=True)


def films(s):
    """The film simulation tools; skipped when the film data is not installed."""
    s.tool('reset_edits')
    listed = j(s.tool('list_film_simulations'))
    if not listed['available']:
        assert s.tool('apply_film_simulation')['isError']
        print('--  film simulations: the film data is not installed, skipped')
        return
    assert listed['current']['enabled'] is False and listed['papers'], listed['current']
    negative = next(f for f in listed['films'] if f['type'] == 'color negative' and f['id'] != 'kodak_gold_200')
    slide = next(f for f in listed['films'] if f['type'] == 'color slide')
    paper = next(p for p in listed['papers'] if p['name'] != negative['auto_paper'])
    rejected_film = s.tool('set_adjustments', values={'sf_on': 1})
    assert 'apply_film_simulation' in rejected(rejected_film), rejected_film
    rejected(s.tool('set_adjustments', values={'sf_grain_amount': 1}), 'apply_film_simulation')
    plain = j(s.tool('image_stats', size=256))
    for args in ({'film': 'no such film'}, {'paper': 'no such paper'}, {'preset': 'no such preset'}, {'film': 5},
                 {'film': slide['id'], 'paper': paper['id']}, {'enabled': False, 'film': negative['id']}):
        assert s.tool('apply_film_simulation', **args)['isError'], args
    assert j(s.tool('image_stats', size=256)) == plain, 'a refused call changed the picture'

    r = j(s.tool('apply_film_simulation', film=negative['name']))
    assert r['enabled'] and r['film'] == negative['name'] and r['paper'] == negative['auto_paper'] and r['paper_auto'], r
    printed = j(s.tool('image_stats', size=256))
    assert printed != plain, 'the film changed nothing'
    assert j(s.tool('list_modules', active_only=True)) and not {'agx', 'sigmoid'} & {
        m['op'] for m in j(s.tool('list_modules', active_only=True))['modules']}, 'a tone mapper is still on'
    r = j(s.tool('apply_film_simulation', paper=paper['id']))
    assert r['film'] == negative['name'] and r['paper'] == paper['name'] and 'paper_auto' not in r, r
    assert j(s.tool('image_stats', size=256)) != printed, 'the paper changed nothing'
    controls = {c['id'] for c in j(s.tool('list_controls', panel='film'))['controls']}
    assert 'sf_grain_amount' in controls and not {'sf_on', 'sf_film_hash', 'sf_lut_hash'} & controls, controls
    j(s.tool('set_adjustments', values={'sf_exposure_ev': 1}))
    r = j(s.tool('apply_film_simulation', film=slide['id']))
    assert r['film'] == slide['name'] and r['paper'] == 'scan', r
    if listed['presets']:
        r = j(s.tool('apply_film_simulation', preset='look|vivid'))
        assert r['enabled'] and 'sf_exposure_ev' in r['simple_controls_changed'], r
    assert j(s.tool('apply_film_simulation', enabled=False))['enabled'] is False
    assert j(s.tool('image_stats', size=256)) == plain, 'turning it off did not bring the photo back'
    s.tool('reset_edits')
    print('ok  film simulations:', len(listed['films']), 'films,', len(listed['papers']), 'papers,', len(listed['presets']), 'presets')


def develop(s, raw):
    """The develop tools on one photo."""
    for name, args in [('list_controls', {}), ('set_adjustments', {'values': {'exposure': 1}}), ('auto', {'tool': 'tone'}),
                       ('get_module', {'op': 'exposure'}), ('apply_look', {'name': 'x'}), ('reset_edits', {})]:
        r = s.tool(name, **args)
        assert r['isError'] and 'open_photo' in r['content'][0]['text'], (name, r)
    assert j(s.tool('list_presets'))['presets'], 'no presets'
    assert j(s.tool('open_photo', path=str(raw)))['open']
    start = j(s.tool('get_adjustments'))
    start_stats = luminance_mean(s)

    # list_controls: the index and Basic, then a panel by id
    first = j(s.tool('list_controls'))
    ids = [p['id'] for p in first['panels']]
    assert 'basic' in ids and all(p['controls'] > 0 for p in first['panels']), first['panels']
    exposure = next(c for c in first['basic'] if c['id'] == 'exposure')
    assert exposure['kind'] == 'slider' and exposure['min'] < 0 < exposure['max'] and exposure['step'] > 0, exposure
    assert exposure['panel'] == 'basic' and exposure['label'] and exposure['units_example'] is not None, exposure
    choices = [c for c in first['basic'] if c['kind'] == 'choice']
    assert choices and all(c['options'] for c in choices), choices
    other = next(p['id'] for p in first['panels'] if p['id'] != 'basic')
    assert j(s.tool('list_controls', panel=other))['controls'], other
    assert s.tool('list_controls', panel='nope')['isError']
    print('ok  list_controls:', len(ids), 'panels,', len(first['basic']), 'basic controls')

    # set_adjustments: a change is measured, a bad entry changes nothing
    done = j(s.tool('set_adjustments', values={'exposure': 1.0}))
    assert done['applied'] == ['exposure'] and done['values_after']['exposure'] == 1.0, done
    brighter = luminance_mean(s)
    assert brighter > start_stats + 1, (start_stats, brighter)
    rejected(s.tool('set_adjustments', values={'exposure': exposure['max'] + 1}), 'exposure', 'outside')
    rejected(s.tool('set_adjustments', values={'not_a_control': 1}), 'not_a_control', 'no such control')
    rejected(s.tool('set_adjustments', values={'exposure': 0.2, 'not_a_control': 1}), 'not_a_control')
    rejected(s.tool('set_adjustments', values={'exposure': None}), 'exposure')
    rejected(s.tool('set_adjustments', values={'exposure': '1'}), 'exposure', 'number')
    bad = choices[0]
    rejected(s.tool('set_adjustments', values={bad['id']: max(o['value'] for o in bad['options']) + 17}), bad['id'], 'options')
    rejected(s.tool('set_adjustments', values={}), 'object')
    assert j(s.tool('get_adjustments', ids=['exposure']))['adjustments'][0]['value'] == 1.0, 'a rejected call changed a value'
    assert luminance_mean(s) == brighter, 'a rejected call changed the picture'
    snapped = j(s.tool('set_adjustments', values={'exposure': 0.504}))
    assert snapped['values_after']['exposure'] == 0.5 and snapped['snapped_to_step']['exposure']['applied'] == 0.5, snapped
    set_adj = j(s.tool('get_adjustments'))['adjustments']
    assert [a['value'] for a in set_adj if a['id'] == 'exposure'] == [0.5], set_adj
    assert s.tool('get_adjustments', ids=['nope'])['isError']
    print('ok  set_adjustments: brighter', start_stats, '->', brighter, ', rejections change nothing, snapped to step')

    # auto
    assert s.tool('auto', tool='nope')['isError']
    auto = j(s.tool('auto', tool='tone'))
    assert auto['simple_controls_changed'], auto
    print('ok  auto tone changed', sorted(auto['simple_controls_changed']))
    levels = j(s.tool('auto', tool='agx_levels'))
    assert levels['tool'] == 'agx_levels' and 'simple_controls_changed' in levels, levels
    # the tone equalizer is on once Highlights has been moved
    j(s.tool('set_adjustments', values={'highlights': -30}))
    teq = j(s.tool('auto', tool='toneequal_exposure'))
    assert teq['field'] == 'exposure_boost' and isinstance(teq['value'], (int, float)), teq
    print('ok  auto agx_levels and toneequal_exposure', teq['value'])

    # Advanced modules
    mods = j(s.tool('list_modules'))['modules']
    by = {m['op']: m for m in mods}
    assert 'exposure' in by and by['exposure']['instances'], list(by)
    active = j(s.tool('list_modules', active_only=True))['modules']
    assert active and all(any(i['enabled'] for i in m['instances']) for m in active) and len(active) <= len(mods), active
    schema = j(s.tool('module_schema', op='exposure'))
    fields = {f['path']: f for f in schema['fields']}
    assert 'exposure' in fields and fields['exposure']['type'] == 'float', list(fields)
    assert s.tool('module_schema', op='not_a_module')['isError'] and s.tool('module_schema', op='liquify')['isError']
    got = j(s.tool('get_module', op='exposure'))
    assert got['op'] == 'exposure' and 'enabled' in got, got
    before = luminance_mean(s)
    done = j(s.tool('set_module', op='exposure', params={'exposure': 1.5}))
    assert done['enabled'] and done['applied']['exposure'] == 1.5, done
    assert 'exposure' in done.get('simple_controls_changed', {}), done
    assert j(s.tool('get_adjustments', ids=['exposure']))['adjustments'][0]['value'] != 0.5
    assert luminance_mean(s) > before + 1
    assert j(s.tool('get_module', op='exposure', all=True))['params']['exposure'] == 1.5
    if fields['exposure']['max'] is not None:
        rejected(s.tool('set_module', op='exposure', params={'exposure': fields['exposure']['max'] + 1}), 'exposure', 'outside')
    rejected(s.tool('set_module', op='exposure', params={'nope': 1}), 'nope', 'no such field')
    rejected(s.tool('set_module', op='exposure', params={'exposure': 1, 'nope': 1}), 'nope')
    assert j(s.tool('get_module', op='exposure', all=True))['params']['exposure'] == 1.5
    assert s.tool('set_module', op='exposure')['isError'] and s.tool('set_module', op='exposure', instance=77, enabled=True)['isError']
    # a switch and an enum by name
    vig = j(s.tool('module_schema', op='vignette'))
    enum = next((f for f in vig['fields'] if f['type'] == 'enum'), None)
    assert j(s.tool('set_module', op='vignette', enabled=True))['enabled']
    assert j(s.tool('get_module', op='vignette'))['enabled'] is True
    if enum:
        rejected(s.tool('set_module', op='vignette', params={enum['path']: 'no such name'}), enum['path'])
        name = enum['values'][-1]['name']
        done = j(s.tool('set_module', op='vignette', params={enum['path']: name}))
        assert done['applied'][enum['path']] == enum['values'][-1]['value'], done
    assert j(s.tool('set_module', op='vignette', enabled=False))['enabled'] is False
    print('ok  modules: list, schema, get, set (validated), switch and enum')

    # presets
    presets = j(s.tool('list_presets'))['presets']
    assert presets and all(p['id'] and p['name'] for p in presets), presets[:2]
    assert s.tool('apply_preset', name='no such preset')['isError']
    s.tool('reset_edits')
    changed = None
    for p in [p for p in presets if p['builtin'] and not p.get('raw_only')][:8] or presets[:8]:
        r = j(s.tool('apply_preset', name=p['id']))
        if r['simple_controls_changed']:
            changed = (p['name'], r)
            break
        s.tool('reset_edits')
    assert changed, 'no preset changed anything'
    print('ok  apply_preset', changed[0], 'changed', len(changed[1]['simple_controls_changed']), 'controls')

    # looks
    looks = j(s.tool('list_looks'))['looks']
    s.tool('reset_edits')
    if looks:
        plain = j(s.tool('image_stats', size=256))
        r = j(s.tool('apply_look', name=looks[0]['name'], amount=100))
        assert r['look'] == looks[0]['name'] and r['amount'] == 100, r
        looked = j(s.tool('image_stats', size=256))
        assert any(looked[c]['mean'] != plain[c]['mean'] for c in ('red', 'green', 'blue')), 'the look changed nothing'
        assert j(s.tool('apply_look', name=looks[0]['group'] + '/' + looks[0]['name'], amount=40))['amount'] == 40
        assert s.tool('apply_look', name='no such look')['isError'] and s.tool('apply_look', name=looks[0]['name'], amount=101)['isError']
        print('ok  looks:', len(looks), 'listed;', looks[0]['name'], 'applied')
    else:
        print('--  looks: none installed, skipped')

    films(s)

    # colour direction: the frame's channels are RGBA, so a warm edit raises red
    # over blue and a cool one the reverse (a swapped frame reports the opposite)
    temp = next(c for c in first['basic'] if c['id'] == 'temp')
    means = {}
    for name, value in [('warm', temp['max']), ('cool', temp['min'])]:
        j(s.tool('set_adjustments', values={'temp': value}))
        st = j(s.tool('image_stats', size=256))
        means[name] = (st['red']['mean'], st['blue']['mean'])
    assert means['warm'][0] > means['warm'][1] and means['cool'][1] > means['cool'][0], means
    s.tool('reset_edits')
    print('ok  colour direction: warm red/blue', means['warm'], ', cool red/blue', means['cool'])

    # reset_edits: the photo as it was opened
    j(s.tool('set_adjustments', values={'exposure': -1.0}))
    assert luminance_mean(s) != start_stats
    s.tool('reset_edits')
    assert j(s.tool('get_adjustments')) == start, 'reset_edits did not restore the opened values'
    assert luminance_mean(s) == start_stats, (luminance_mean(s), start_stats)
    assert j(s.tool('photo_info'))['open']
    print('ok  reset_edits returns to the opened values')


def export_tool(s, raw, work):
    """export and its refusals, on the open photo (a copy)."""
    out = work / 'exports'
    s.tool('reset_edits')
    plain = j(s.tool('export', out=str(out), long_edge=300))
    assert plain['status'] == 'saved', plain
    first = Path(plain['output'])
    data = first.read_bytes()
    assert first.parent == out and first.suffix == '.jpg' and max(jpeg_size(data)) == 300, (first, jpeg_size(data))
    # a second export of the same name is numbered, not a replacement
    again = Path(j(s.tool('export', out=str(out), long_edge=300))['output'])
    assert again != first and again.exists() and first.exists() and again.name.startswith(first.stem), (first, again)
    assert sorted(p.name for p in out.iterdir()) == sorted([first.name, again.name])
    assert j(s.tool('export', out=str(out), long_edge=300, conflict='skip'))['status'] == 'skipped'
    named = Path(j(s.tool('export', out=str(out / 'sub' / 'named.png'), long_edge=200, bpp=8))['output'])
    assert named == out / 'sub' / 'named.png' and named.read_bytes()[:4] == b'\x89PNG', named
    # the export is the session's edit, not the stored one
    j(s.tool('set_adjustments', values={'exposure': 2.0}))
    bright = Path(j(s.tool('export', out=str(out / 'bright.jpg'), long_edge=300))['output'])
    assert bright.read_bytes() != data, 'the export did not carry the edit'
    # refusals
    for args, word in [({'out': str(raw)}, 'photo itself'), ({'out': str(out), 'quality': 0}, 'quality'),
                       ({'out': str(out), 'format': 'gif'}, 'format'), ({'out': str(out / 'x.png'), 'format': 'jpeg'}, 'format'),
                       ({'out': str(out), 'format': 'png', 'quality': 50}, 'quality'), ({}, 'out'), ({'out': str(out), 'export_preset': 'nope'}, 'export preset')]:
        r = s.tool('export', **args)
        assert r['isError'] and word in r['content'][0]['text'], (args, r)
    # overwrite replaces an exported copy only when it is not a photo: a photo
    # file in the folder is kept, whatever its name came from
    taken = out / 'taken.jpg'
    taken.write_bytes(b'not to be replaced')
    for name in ('taken.jpg', 'taken.png'):
        (out / name).write_bytes(b'not to be replaced')
        r = s.tool('export', out=str(out / name), conflict='overwrite')
        text = r['content'][0]['text']
        assert r['isError'] and 'will not replace' in text and 'photo' in text, r
        assert (out / name).read_bytes() == b'not to be replaced', 'a photo was overwritten'
    assert sorted(p.name for p in out.iterdir() if p.name.startswith('taken')) == ['taken.jpg', 'taken.png'], 'a numbered copy was made instead'
    # a folder path that is not a photo may be overwritten: the new file replaces it
    fresh = out / 'fresh.jpg'
    assert j(s.tool('export', out=str(fresh), long_edge=300, conflict='overwrite'))['status'] == 'saved' and not fresh.read_bytes().startswith(b'not')
    # a copy this session exported is replaced by an overwrite, with the new edit
    j(s.tool('set_adjustments', values={'exposure': 0.0}))
    mine = out / 'mine.jpg'
    assert j(s.tool('export', out=str(mine), long_edge=300))['status'] == 'saved'
    before = mine.read_bytes()
    j(s.tool('set_adjustments', values={'exposure': 2.0}))
    r = j(s.tool('export', out=str(mine), long_edge=300, conflict='overwrite'))
    assert r['status'] == 'saved' and Path(r['output']) == mine, r
    assert mine.read_bytes() != before, 'the overwrite did not replace the earlier export'
    assert sorted(p.name for p in out.iterdir() if p.name.startswith('mine')) == ['mine.jpg'], 'a numbered copy was made'
    # a relative path is refused, for the export and for the photo
    for args in ({'out': 'exports/rel.jpg'}, {'out': '../rel.jpg'}, {'out': 'rel.jpg'}):
        r = s.tool('export', **args)
        assert r['isError'] and 'full path' in r['content'][0]['text'], (args, r)
    r = s.tool('open_photo', path='one.ORF')
    assert r['isError'] and 'full path' in r['content'][0]['text'], r
    s.tool('close_photo')
    assert s.tool('export', out=str(out))['isError']
    print('ok  export: size, numbering, skip, png, carries the edit, refusals, photos kept, relative paths')


def home_tool(env, args, work, photos, source):
    """`~` is the home folder, for export's out and open_photo's path."""
    home = work / 'home'
    (home / 'Pictures').mkdir(parents=True)
    mine = home / 'Pictures' / f'home{source.suffix}'
    shutil.copy(source, mine)
    s = Server([args.immage, 'mcp'], {**env, 'HOME': str(home)}, work)
    try:
        s.rpc('initialize', {})
        j(s.tool('open_photo', path=f'~/Pictures/{mine.name}', defaults=False))
        done = j(s.tool('export', out='~/Exports/from-home.jpg', long_edge=200))
        assert Path(done['output']) == home / 'Exports' / 'from-home.jpg' and Path(done['output']).is_file(), done
        done = j(s.tool('export', out='~/Exports', long_edge=200))
        assert Path(done['output']).parent == home / 'Exports', done
        assert not (Path.cwd() / '~').exists(), 'a folder named ~ was made'
        assert s.end() == 0
    finally:
        s.timer.cancel()
        s.p.kill()
    print('ok  ~ is the home folder for export and open_photo')


def save_tool(env, args, work, photos, source, runtime):
    """save_edits: off, nothing to save, written, stale, app open."""
    mine = photos / f'save{source.suffix}'
    shutil.copy(source, mine)
    xmp = Path(str(mine) + '.xmp')
    original_dir = source.parent
    others = snapshot(original_dir) if str(original_dir).startswith(str(Path.home())) else None

    s = Server([args.immage, 'mcp'], env, work)
    try:
        s.rpc('initialize', {})
        j(s.tool('open_photo', path=str(mine), defaults=False))
        j(s.tool('set_adjustments', values={'exposure': 1.0}))
        r = s.tool('save_edits')
        assert r['isError'] and '--allow-save' in r['content'][0]['text'], r
        assert not xmp.exists()
        assert s.end() == 0
    finally:
        s.timer.cancel()
        s.p.kill()
    print('ok  save_edits refused without --allow-save')

    s = Server([args.immage, 'mcp', '--allow-save'], env, work)
    try:
        s.rpc('initialize', {})
        assert s.tool('save_edits')['isError']
        j(s.tool('open_photo', path=str(mine), defaults=False))
        r = s.tool('save_edits')
        assert r['isError'] and 'nothing to save' in r['content'][0]['text'], r
        assert not xmp.exists()
        # setting what is already set is no edit
        j(s.tool('set_adjustments', values={'exposure': 0.0}))
        r = s.tool('save_edits')
        assert r['isError'] and 'nothing to save' in r['content'][0]['text'], r
        assert not xmp.exists()
        j(s.tool('set_adjustments', values={'exposure': 1.0}))
        # the app (here a shared hold on instance.lock) keeps a save out
        with open(runtime / 'instance.lock', 'a+') as held:
            fcntl.flock(held, fcntl.LOCK_SH)
            r = s.tool('save_edits')
            assert r['isError'] and 'Quit Immage' in r['content'][0]['text'], r
            assert not xmp.exists()
            fcntl.flock(held, fcntl.LOCK_UN)
        saved = j(s.tool('save_edits'))
        assert saved['saved'] and saved['sidecar'] == str(xmp) and saved['edited'] is True, saved
        text = xmp.read_text(errors='replace')
        assert 'exposure' in text, 'the sidecar has no exposure edit'
        # a second save in the same session is not stale against its own write
        j(s.tool('set_adjustments', values={'exposure': 1.5}))
        j(s.tool('save_edits'))
        # someone else wrote the sidecar since: the picture here is stale
        xmp.write_text(xmp.read_text(errors='replace') + '\n<!-- changed elsewhere -->\n')
        j(s.tool('set_adjustments', values={'exposure': 0.5}))
        before = xmp.read_bytes()
        r = s.tool('save_edits')
        assert r['isError'] and 'changed since it was opened' in r['content'][0]['text'], r
        assert xmp.read_bytes() == before, 'a refused save wrote the sidecar'
        # opening it again reads the new sidecar, and a save goes through
        j(s.tool('open_photo', path=str(mine), defaults=False))
        j(s.tool('set_adjustments', values={'exposure': 0.5}))
        j(s.tool('save_edits'))
        # a sidecar that cannot be read is not a missing one: a save refuses
        # and leaves it alone
        keep = xmp.read_bytes()
        xmp.chmod(0)
        try:
            j(s.tool('open_photo', path=str(mine), defaults=False))
            j(s.tool('set_adjustments', values={'exposure': -0.5}))
            r = s.tool('save_edits')
            assert r['isError'] and 'cannot be read' in r['content'][0]['text'], r
        finally:
            xmp.chmod(0o644)
        assert xmp.read_bytes() == keep, 'a refused save wrote the sidecar'
        assert s.end() == 0, b''.join(s.err)
    finally:
        s.timer.cancel()
        s.p.kill()
    if others is not None:
        assert snapshot(original_dir) == others, 'a save touched the original folder'
    print('ok  save_edits: nothing to save, app open, written, second save, stale')


def failed_open(env, args, work, photos, source):
    """A photo that could not be opened is read again, sidecar included, the next time."""
    mine = photos / f'broken{source.suffix}'
    side = Path(f'{mine}.xmp')
    s = Server([args.immage, 'mcp', '--allow-save'], env, work)
    try:
        s.rpc('initialize', {})
        # an edit in a sidecar, from this server's own save
        shutil.copy(source, mine)
        exposure = lambda: j(s.tool('get_adjustments', ids=['exposure']))['adjustments'][0]['value']
        j(s.tool('open_photo', path=str(mine), defaults=False))
        first = exposure()
        j(s.tool('set_adjustments', values={'exposure': 1.5}))
        j(s.tool('save_edits'))
        s.tool('close_photo')
        # the photo cannot be read now
        whole = mine.read_bytes()
        mine.write_bytes(whole[:2000])
        assert s.tool('open_photo', path=str(mine), defaults=False)['isError']
        # reset in the app since, which removes the sidecar: the edit must not come back
        mine.write_bytes(whole)
        side.unlink()
        j(s.tool('open_photo', path=str(mine), defaults=False))
        assert exposure() == first != 1.5, (exposure(), first)
        assert s.end() == 0, b''.join(s.err)
    finally:
        s.timer.cancel()
        s.p.kill()
        for p in (mine, side):
            p.unlink(missing_ok=True)
    print('ok  a photo that failed to open is read again with its sidecar')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('photo', type=Path)
    ap.add_argument('--immage', type=Path, default=ROOT / 'app/src-tauri/target/debug/immage')
    ap.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    ap.add_argument('--work', type=Path, default=None)
    ap.add_argument('--only', choices=('ai', 'failed-open'), help='run one section alone')
    args = ap.parse_args()

    work = Path(tempfile.mkdtemp(prefix='immage-mcp-', dir=args.work))
    env = {k: v for k, v in os.environ.items() if k not in ('DISPLAY', 'WAYLAND_DISPLAY')}
    env['DT_ENGINE_BIN'] = str(args.engine)
    runs = RUNTIME / 'command-line'
    # a debug immage keeps its data in build/app-runtime, whatever the environment says. A debug
    # Immage running there with the assistant switch on would put `immage mcp` into window mode
    # and change every reply, so the run refuses to start then
    assert not (RUNTIME / 'assistant/window.json').exists(), (
        f'{RUNTIME}/assistant/window.json exists: a debug Immage is serving the assistant; turn the switch off or quit it')

    def left():
        return sorted(p.name for p in runs.iterdir() if p.name.startswith('run-') and not p.name.endswith(('.engine.log', '.lock'))) if runs.exists() else []

    servers = []
    try:
        photos = work / 'my phötos'
        photos.mkdir()
        raw = photos / f'one{args.photo.suffix}'
        shutil.copy(args.photo, raw)
        # a photo's defaults are written when it is first opened, so the
        # comparison needs one never opened
        bare_raw = photos / f'two{args.photo.suffix}'
        shutil.copy(args.photo, bare_raw)
        before = snapshot(photos)
        existing = set(left())
        if args.only == 'ai':
            ai_masks(env, args, work, photos, args.photo)
            return
        if args.only == 'failed-open':
            failed_open(env, args, work, photos, args.photo)
            return

        s = servers.append(Server([args.immage, 'mcp'], env, work)) or servers[-1]
        init = s.rpc('initialize', {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'test', 'version': '0'}})
        info = init['result']
        assert info['protocolVersion'] == '2025-06-18' and info['serverInfo']['name'] == 'immage', info
        assert info['capabilities'] == {'tools': {'listChanged': False}}, info
        s.send({'jsonrpc': '2.0', 'method': 'notifications/initialized'})
        s.send({'jsonrpc': '2.0', 'method': 'notifications/cancelled', 'params': {'requestId': 99}})
        print('ok  initialize')

        # the framing of the request is the reply's; a notification gets none
        assert s.rpc('ping', framed=True)['result'] == {}
        assert s.rpc('ping')['result'] == {}
        print('ok  both framings')

        tools = s.rpc('tools/list')['result']['tools']
        names = [t['name'] for t in tools]
        assert names == ['open_photo', 'photo_info', 'close_photo', 'render', 'image_stats', 'list_controls', 'get_adjustments',
                         'set_adjustments', 'auto', 'list_modules', 'module_schema', 'get_module', 'set_module', 'list_presets',
                         'apply_preset', 'list_looks', 'apply_look', 'list_film_simulations', 'apply_film_simulation', 'list_masks', 'add_mask', 'edit_mask',
                         'delete_mask', 'export', 'save_edits', 'reset_edits'], names
        assert all(t['description'] and t['inputSchema']['type'] == 'object' for t in tools)
        print('ok  tools/list')

        assert s.rpc('nope')['error']['code'] == -32601
        assert s.rpc('tools/call', {'name': 'nope', 'arguments': {}})['error']['code'] == -32602
        r = s.tool('render')
        assert r['isError'] and 'open_photo' in r['content'][0]['text'], r
        r = s.tool('open_photo', path=str(photos / 'missing.orf'))
        assert r['isError'], r
        r = s.tool('photo_info')
        assert not r['isError'] and json.loads(r['content'][0]['text']) == {'open': False, 'mode': 'headless'}, r
        print('ok  errors')

        r = s.tool('open_photo', path=str(raw))
        assert not r['isError'], r
        opened = json.loads(r['content'][0]['text'])
        assert opened['open'] and opened['raw'] and opened['width'] > 0 and opened['height'] > 0, opened
        info = json.loads(s.tool('photo_info')['content'][0]['text'])
        assert info == opened, (info, opened)
        print('ok  open_photo, photo_info:', opened['camera'], f"{opened['width']}x{opened['height']}")

        r = s.tool('render', size=640)
        assert not r['isError'], r
        image = r['content'][0]
        assert image['type'] == 'image' and image['mimeType'] == 'image/jpeg', image['type']
        w, h = jpeg_size(base64.b64decode(image['data']))
        assert max(w, h) == 640 and r['content'][1]['text'] == f'{w}x{h}', (w, h, r['content'][1])
        assert s.tool('render', size=5000)['isError'] and s.tool('render', size=8)['isError']
        print(f'ok  render {w}x{h}')

        stats = json.loads(s.tool('image_stats', size=256)['content'][0]['text'])
        with_defaults = stats
        assert max(stats['width'], stats['height']) == 256, stats
        for c in ('red', 'green', 'blue', 'luminance'):
            v = stats[c]
            assert 0 <= v['min'] <= v['p1'] <= v['p50'] <= v['p99'] <= v['max'] <= 255 and v['min'] <= v['mean'] <= v['max'], (c, v)
        assert 20 < stats['luminance']['mean'] < 235, stats['luminance']
        print('ok  image_stats, luminance mean', stats['luminance']['mean'])

        # the new-photo defaults change the picture of a never-edited photo
        s.tool('open_photo', path=str(bare_raw), defaults=False)
        bare = json.loads(s.tool('image_stats', size=256)['content'][0]['text'])
        assert bare['luminance'] != with_defaults['luminance'], 'the new-photo defaults changed nothing'
        print('ok  defaults')

        assert s.tool('close_photo')['content'][0]['text'] == 'closed'
        assert json.loads(s.tool('photo_info')['content'][0]['text']) == {'open': False, 'mode': 'headless'}
        assert s.tool('render')['isError']
        print('ok  close_photo')

        develop(s, raw)

        export_tool(s, raw, work)
        home_tool(env, args, work, photos, args.photo)

        mine = [n for n in left() if n not in existing]
        assert len(mine) == 1, mine
        assert s.end() == 0, b''.join(s.err)
        assert not [n for n in left() if n not in existing], 'the private copy was left'
        assert snapshot(photos) == before, 'files appeared or changed beside the photo'
        print('ok  end of input: exit 0, private copy removed, nothing beside the photo')

        # shutdown ends it too
        s = servers.append(Server([args.immage, 'mcp'], env, work)) or servers[-1]
        s.rpc('initialize', {})
        assert s.rpc('shutdown')['result'] == {}
        assert s.p.wait(timeout=60) == 0
        s.timer.cancel()
        assert not [n for n in left() if n not in existing]
        print('ok  shutdown')

        save_tool(env, args, work, photos, args.photo, RUNTIME)

        failed_open(env, args, work, photos, args.photo)

        mask_tools(env, args, work, photos, args.photo)

        ai_masks(env, args, work, photos, args.photo)

        # a script that pipes its requests and closes stdin at once still gets every answer
        lines = [{'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {}},
                 {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
                 {'jsonrpc': '2.0', 'id': 3, 'method': 'tools/call', 'params': {'name': 'list_presets', 'arguments': {}}},
                 {'jsonrpc': '2.0', 'id': 4, 'method': 'tools/call', 'params': {'name': 'photo_info', 'arguments': {}}}]
        r = subprocess.run([args.immage, 'mcp'], env=env, cwd=work, input=''.join(json.dumps(m) + '\n' for m in lines),
                           capture_output=True, text=True, timeout=300)
        got = [json.loads(l) for l in r.stdout.splitlines() if l.strip()]
        assert r.returncode == 0 and [g['id'] for g in got] == [1, 2, 3, 4], (r.returncode, r.stdout, r.stderr)
        assert all('error' not in g for g in got), got
        print('ok  piped requests with the input closed: every request answered')

        # an option that does not exist is a usage error, with nothing on stdout
        r = subprocess.run([args.immage, 'mcp', '--bogus'], env=env, cwd=work, stdin=-3, stdout=-1, stderr=-1, text=True)
        assert r.returncode == 2 and r.stdout == '', (r.returncode, r.stdout)
        print('ok  usage error')
    finally:
        for server in servers:
            server.timer.cancel()
            server.p.kill()
        shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    main()
