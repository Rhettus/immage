#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Generate the retouch-native fixture for the heal-native-forms GUI case.

Writes a disposable TIFF beside a darktable-native XMP sidecar into --out.
The sidecar's base retouch instance (priority 0, the one Basic maps to) is
enabled and holds a mask group with four heal forms, each with its own
rt_forms entry (algorithm heal, scale 0) and group-point opacity .8, in this
order — the contract verify/gui/specs/workflows.mjs documents for
healNativeForms:

  1. "Imported ellipse" — ELLIPSE|CLONE (mask_type 40), center (.16,.16),
     radii (.07,.05), rotation 23, border .015. Darktable's own ellipse:
     Basic does not project it, but it renders.
  2. "Imported path" — PATH|CLONE (mask_type 10), four points around
     (.84,.16), borders .015. Also not projected, also renders.
  3. "Imported circle" — CIRCLE|CLONE (mask_type 9), center (.16,.84),
     radius .05, border .0005 (a sharp edge), source (.30,.70). Projected
     as a circle spot.
  4. "Imported brush" — BRUSH|CLONE (mask_type 72), points (.80,.80) and
     (.88,.88), size .05 as the projection reports it (spot_size slider 5;
     stored as border .0375 min-dimension units at 1200x800), ctrl points
     off the chord, density .5, unequal borders, source (.66,.66).
     Projected as a brush spot.

Centers, corners and sources are photo fractions; radii, borders and the
brush border are in units of the min image dimension, as darktable's v7
point blobs store them (darktable/src/develop/masks.h).

The forms are minted as plain spots with the engine, saved, and then
masks_history is patched in place keeping the form IDs — the pattern of
verify/heal-layers.py. Only mask_type, mask_name, mask_points and mask_nb
are touched, so every form keeps its rt_forms entry (matched by form ID)
and its mask_src clone source. The circle's sharp border and the brush's
curved ctrl points, lowered density and unequal borders are what a Basic
write that remade the forms from the lossy projection would destroy; the
GUI case asserts those survive.

Before the pair is delivered, fresh engines cold-open it — as the GUI app
does at launch — and verify headlessly:
  * a Basic write submitting the projected spots plus a new one keeps all
    four forms byte-identical in the saved sidecar (run on a throwaway
    copy, so the delivered pair stays pristine);
  * the delivered pair, at its final path, projects exactly the circle and
    the brush with their form IDs, opacity .8 and stable geometry;
  * each of the four forms changes the render inside its FORM_REGIONS box
    below (mirroring workflows.mjs; rendered with the instance enabled vs
    disabled), so the GUI case's intact-region assertions cannot pass
    vacuously.

Runner call contract (verify/gui/run.mjs, not edited here):
  execFileSync('python3', ['-I', join(root,
    'verify/gui/support/retouch-native-fixture.py'),
    '--out', fixtures, '--engine', engine], { stdio: 'pipe' })
  exit 0: stdout's single JSON line describes the fixture; launch the app
          with the reported photo path.
  exit 2: prerequisite missing (engine binary) — map to Blocked, stderr.
  exit 1: generation or verification failure — map to Blocked, stderr.

Exit 0 prints one JSON line on stdout; all diagnostics go to stderr.
Headless; no GUI.
"""
import argparse
import base64
import importlib.util
import json
import math
import os
from pathlib import Path
import selectors
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib
from xml.etree import ElementTree as ET

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent.parent

DT = '{http://darktable.sf.net/}'
RDF = '{http://www.w3.org/1999/02/22-rdf-syntax-ns#}'

# form type bits and point constants from the pinned darktable/src/develop/masks.h
CIRCLE, PATH, GROUP, CLONE, ELLIPSE, BRUSH = 1, 2, 4, 8, 32, 64
POINT_NORMAL = 1          # dt_masks_points_states_t
ELLIPSE_PROPORTIONAL = 1  # dt_masks_ellipse_flags_t

# uv boxes around each form's coverage, mirroring FORM_REGIONS in
# verify/gui/specs/workflows.mjs (healNativeForms). Each form must change the
# render inside its box, or the GUI case's intact-region assertions would
# pass vacuously.
FORM_REGIONS = {
    'ellipse': (.05, .04, .28, .29),
    'path': (.72, .04, .96, .29),
    'circle': (.05, .73, .28, .96),
    'brush': (.70, .70, .98, .98),
}

RENDER_W, RENDER_H = 480, 320  # the 1200x800 fixture's aspect

# minted so every form starts with an rt_forms entry and a mask_src source;
# the patch below retypes their point blobs, keeping IDs and sources
MINT_SPOTS = [
    {'type': 'circle', 'mode': 'heal', 'x': .16, 'y': .16, 'sx': .30, 'sy': .28,
     'r': .05, 'opacity': .8, 'feather': .3},
    {'type': 'circle', 'mode': 'heal', 'x': .84, 'y': .16, 'sx': .70, 'sy': .28,
     'r': .05, 'opacity': .8, 'feather': .3},
    {'type': 'circle', 'mode': 'heal', 'x': .16, 'y': .84, 'sx': .30, 'sy': .70,
     'r': .05, 'opacity': .8, 'feather': .3},
    {'type': 'brush', 'mode': 'heal', 'points': [[.80, .80], [.88, .88]],
     'sx': .66, 'sy': .66, 'size': .05, 'opacity': .8, 'feather': .3},
]

# submitted by the write-preservation check, like the GUI case's new spot
NEW_SPOT = {'type': 'circle', 'mode': 'heal', 'x': .5, 'y': .5, 'sx': .55, 'sy': .55,
            'r': .04, 'opacity': .9, 'feather': .2}

FORM_NAMES = ['Imported ellipse', 'Imported path', 'Imported circle', 'Imported brush']


class FixtureError(Exception):
    pass


class Engine:
    """One headless engine process over its stdin/stdout JSON line protocol."""

    def __init__(self, binary, work):
        self.work = work
        work.mkdir(parents=True, exist_ok=True)
        self.log_path = work / 'engine.log'
        self.log = open(self.log_path, 'w')
        self.child = subprocess.Popen(
            [str(binary), '--core', '--configdir', str(work / 'config'),
             '--cachedir', str(work / 'cache'), '--conf', 'opencl=false',
             '--conf', 'resourcelevel=0'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.log, text=True,
            env=os.environ | {'OMP_NUM_THREADS': '2', 'OMP_WAIT_POLICY': 'passive',
                              'XDG_DATA_HOME': str(work / 'data')})
        self.poll = selectors.DefaultSelector()
        self.poll.register(self.child.stdout, selectors.EVENT_READ)

    def request(self, data, timeout=120):
        self.child.stdin.write(json.dumps(data) + '\n')
        self.child.stdin.flush()
        if not self.poll.select(timeout):
            raise FixtureError(f'engine timeout: {data}')
        reply = json.loads(self.child.stdout.readline())
        if not reply.get('ok'):
            raise FixtureError(f'{data}: {reply}')
        return reply

    def render(self, path, width=RENDER_W, height=RENDER_H):
        self.request({'cmd': 'render', 'width': width, 'height': height, 'rgba': str(path)})
        return path.read_bytes()

    def log_tail(self):
        self.log.flush()
        try:
            return self.log_path.read_text()[-2000:]
        except OSError:
            return ''

    def close(self):
        try:
            self.request({'cmd': 'quit'}, timeout=15)
            self.child.wait(timeout=15)
        except Exception:
            self.child.kill()
        self.log.close()


def xmp_blob(text):
    """Decode a darktable XMP blob attribute: hex, or 'gz'+factor+base64(zlib)."""
    if text.startswith('gz'):
        return zlib.decompress(base64.b64decode(text[4:]))
    return bytes.fromhex(text)


def fnv(data):
    h = 2166136261
    for b in data:
        h = ((h ^ b) * 16777619) & 0xffffffff
    return h


def region(frame, box, width=RENDER_W, height=RENDER_H):
    """The frame's pixels inside a uv box, with the GUI case's floor/ceil edges."""
    u0, v0, u1, v1 = box
    x0, x1 = max(0, math.floor(u0 * width)), min(width, math.ceil(u1 * width))
    y0, y1 = max(0, math.floor(v0 * height)), min(height, math.ceil(v1 * height))
    out = bytearray()
    for y in range(y0, y1):
        i = (y * width + x0) * 4
        out += frame[i:i + (x1 - x0) * 4]
    return bytes(out)


def close(a, b, tol=1e-6):
    """Structural equality with float tolerance, for engine JSON replies."""
    if isinstance(a, dict) and isinstance(b, dict):
        return set(a) == set(b) and all(close(a[k], b[k], tol) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(close(x, y, tol) for x, y in zip(a, b))
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) \
            and not isinstance(a, bool) and not isinstance(b, bool):
        return abs(a - b) <= tol
    return a == b


def load_tiff():
    spec = importlib.util.spec_from_file_location(
        'transform_sampling', ROOT / 'verify' / 'transform-sampling.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.tiff


def form_elements(sidecar):
    """Parse a sidecar, registering its namespaces so a rewrite keeps them."""
    for _, ns in ET.iterparse(sidecar, events=['start-ns']):
        ET.register_namespace(*ns)
    tree = ET.parse(sidecar)
    masks = tree.find(f'.//{DT}masks_history/{RDF}Seq')
    if masks is None:
        raise FixtureError(f'no masks_history in {sidecar}')
    return tree, {int(f.get(DT + 'mask_id')): f for f in masks}


def norm_attribs(form):
    """Comparable form attributes: blob attributes decoded, the rest as text."""
    out = {}
    for key, value in form.attrib.items():
        if key in (DT + 'mask_points', DT + 'mask_src'):
            out[key] = xmp_blob(value).hex()
        else:
            out[key] = value
    return out


def patch_sidecar(sidecar, ids):
    """Retype the four minted forms into the darktable-native forms, keeping
    their IDs — so their rt_forms entries and mask_src sources stay valid.
    Only mask_type, mask_name, mask_points and mask_nb are touched."""
    tree, by_id = form_elements(sidecar)
    ellipse_id, path_id, circle_id, brush_id = ids
    for form_id in ids:
        if form_id not in by_id:
            raise FixtureError(f'minted form {form_id} missing from the sidecar')

    # 1. circle -> darktable's own ellipse: center, radii (min-dimension
    # units), rotation, border, proportional flag — dt_masks_point_ellipse_t.
    form = by_id[ellipse_id]
    form.set(DT + 'mask_type', str(ELLIPSE | CLONE))
    form.set(DT + 'mask_name', FORM_NAMES[0])
    form.set(DT + 'mask_points',
             struct.pack('<6fi', .16, .16, .07, .05, 23., .015, ELLIPSE_PROPORTIONAL).hex())
    form.set(DT + 'mask_nb', '1')

    # 2. circle -> darktable's own path: four corners around (.84,.16) with
    # straight ctrl points and borders — dt_masks_point_path_t each.
    corners = [(.80, .13), (.87, .14), (.88, .21), (.79, .19)]
    form = by_id[path_id]
    form.set(DT + 'mask_type', str(PATH | CLONE))
    form.set(DT + 'mask_name', FORM_NAMES[1])
    form.set(DT + 'mask_points', b''.join(
        struct.pack('<8fi', x, y, x, y, x, y, .015, .015, POINT_NORMAL)
        for x, y in corners).hex())
    form.set(DT + 'mask_nb', str(len(corners)))

    # 3. keep the circle but sharpen its edge: radius .05, border .0005
    # (min-dimension units). A write that remade it from the projection
    # would clamp the border to .001 and shift the projected radius.
    form = by_id[circle_id]
    form.set(DT + 'mask_name', FORM_NAMES[2])
    form.set(DT + 'mask_points', struct.pack('<4f', .16, .84, .05, .0005).hex())
    form.set(DT + 'mask_nb', '1')

    # 4. keep the brush but curve it: ctrl points off the chord, density .5
    # and unequal borders — a remake from the projection flattens all three
    # (ctrl = corner, density 1, border[1] = border[0]). border[0] .0375
    # min-dimension units projects as size .05 at 1200x800.
    perp = (-math.sqrt(.5), math.sqrt(.5))
    points = [struct.pack('<10fi', x, y,
                          x + .03 * perp[0], y + .03 * perp[1],
                          x - .03 * perp[0], y - .03 * perp[1],
                          .0375, .02, .5, .7, POINT_NORMAL)
              for x, y in ((.80, .80), (.88, .88))]
    form = by_id[brush_id]
    form.set(DT + 'mask_name', FORM_NAMES[3])
    form.set(DT + 'mask_points', b''.join(points).hex())
    form.set(DT + 'mask_nb', str(len(points)))

    for form_id in ids:
        if not by_id[form_id].get(DT + 'mask_src'):
            raise FixtureError(f'form {form_id} has no mask_src clone source')
    tree.write(sidecar, encoding='utf-8', xml_declaration=True)


def check_write_preserves(eng, photo, sidecar, ids, frame):
    """A Basic write submitting the projected spots plus a new one must keep
    the four imported forms whole — what the GUI case asserts via pins,
    geometry, render regions and the saved sidecar's form names."""
    eng.request({'cmd': 'open', 'path': str(photo)})
    projected = eng.request({'cmd': 'spots'})['spots']
    if [s.get('form_id') for s in projected] != [ids[2], ids[3]]:
        raise FixtureError(f'expected the circle and brush to project, got {projected}')
    _, before = form_elements(sidecar)
    before = {i: norm_attribs(before[i]) for i in ids}

    eng.request({'cmd': 'spots', 'spots': [projected[0], projected[1], NEW_SPOT]})
    after = eng.request({'cmd': 'spots'})['spots']
    if len(after) != 3 or not close(projected, after[:2]):
        raise FixtureError(f'a Basic write changed the imported projection: '
                           f'{projected} -> {after}')
    eng.request({'cmd': 'save'})

    _, forms = form_elements(sidecar)
    for form_id in ids:
        if form_id not in forms:
            raise FixtureError(f'form {form_id} disappeared from the saved sidecar')
        if norm_attribs(forms[form_id]) != before[form_id]:
            raise FixtureError(f'form {form_id} changed in the saved sidecar after a Basic write')
    text = sidecar.read_text()
    for name in FORM_NAMES:
        if name not in text:
            raise FixtureError(f'the saved sidecar lost the native form name "{name}"')


def check_delivered(eng, photo, sidecar, ids, frame):
    """Cold-open the delivered pair, as the GUI app does at launch, and check
    the projection and that every form renders inside its FORM_REGIONS box."""
    eng.request({'cmd': 'open', 'path': str(photo)})
    projected = eng.request({'cmd': 'spots'})['spots']
    if [s.get('form_id') for s in projected] != [ids[2], ids[3]]:
        raise FixtureError(f'the delivered pair projects {projected}, expected the '
                           f'circle and brush with form IDs {ids[2]} and {ids[3]} '
                           '(was the sidecar read on a cold open?)')
    circle, brush = projected
    if circle.get('type') != 'circle' or brush.get('type') != 'brush':
        raise FixtureError(f'unexpected projected types: {projected}')
    for spot in projected:
        if abs(spot.get('opacity', 0) - .8) > 1e-6:
            raise FixtureError(f'unexpected projected opacity: {spot}')
    if abs(circle.get('x', 0) - .16) > 1e-4 or abs(circle.get('y', 0) - .84) > 1e-4:
        raise FixtureError(f'unexpected circle geometry: {circle}')
    if not close(brush.get('points'), [[.80, .80], [.88, .88]], 1e-4) \
            or abs(brush.get('size', 0) - .05) > 1e-4:
        raise FixtureError(f'unexpected brush geometry: {brush}')

    on = eng.render(frame)
    eng.request({'cmd': 'set', 'op': 'retouch', 'priority': 0, 'params': {}, 'enabled': False})
    off = eng.render(frame)
    eng.request({'cmd': 'set', 'op': 'retouch', 'priority': 0, 'params': {}, 'enabled': True})
    if eng.render(frame) != on:
        raise FixtureError('re-enabling the retouch instance did not restore the render')
    if on == off:
        raise FixtureError('the retouch instance does not change the render at all')

    regions = {}
    for name, box in FORM_REGIONS.items():
        lit, dark = region(on, box), region(off, box)
        if lit == dark:
            raise FixtureError(f'the {name} form does not change the render inside its '
                               f'FORM_REGIONS box {box}; the GUI case would assert vacuously')
        regions[name] = {'on': fnv(lit), 'off': fnv(dark)}
    return projected, regions


def generate(args):
    tiff = load_tiff()
    with tempfile.TemporaryDirectory(prefix='immage-retouch-native-') as tmp:
        work = Path(tmp)
        photo = work / f'{args.name}.tif'
        sidecar = work / f'{args.name}.tif.xmp'
        photo.write_bytes(tiff(args.width, args.height, 1))
        frame = work / 'frame.rgba'

        # phase 1 — mint four plain spots so every form has an rt_forms entry
        # and a mask_src clone source, then save the sidecar to patch
        eng = Engine(args.engine, work / 'e1')
        try:
            eng.request({'cmd': 'open', 'path': str(photo)})
            eng.request({'cmd': 'spots', 'spots': MINT_SPOTS})
            ids = [s['form_id'] for s in eng.request({'cmd': 'spots'})['spots']]
            if len(ids) != 4:
                raise FixtureError(f'expected four minted spots, got {ids}')
            eng.request({'cmd': 'save'})
        except FixtureError as e:
            raise FixtureError(f'{e}\nengine log tail:\n{eng.log_tail()}')
        finally:
            eng.close()
        if not sidecar.is_file():
            raise FixtureError('the engine wrote no sidecar')

        patch_sidecar(sidecar, ids)

        # the write-preservation check runs on a throwaway copy, so the pair
        # in work/ stays pristine for delivery
        destruct = work / 'destruct'
        destruct.mkdir()
        shutil.copy(photo, destruct / photo.name)
        shutil.copy(sidecar, destruct / sidecar.name)
        eng = Engine(args.engine, work / 'e2')
        try:
            check_write_preserves(eng, destruct / photo.name, destruct / sidecar.name,
                                 ids, work / 'frame-destruct.rgba')
        except FixtureError as e:
            raise FixtureError(f'{e}\nengine log tail:\n{eng.log_tail()}')
        finally:
            eng.close()

        # deliver, then verify the delivered pair at its final path with a
        # cold engine, as the GUI app will open it
        args.out.mkdir(parents=True, exist_ok=True)
        out_photo = args.out / photo.name
        out_sidecar = args.out / sidecar.name
        shutil.copy(photo, out_photo)
        shutil.copy(sidecar, out_sidecar)
        try:
            eng = Engine(args.engine, work / 'e3')
            try:
                projected, regions = check_delivered(eng, out_photo, out_sidecar, ids, frame)
            except FixtureError as e:
                raise FixtureError(f'{e}\nengine log tail:\n{eng.log_tail()}')
            finally:
                eng.close()
            # quitting re-saves the sidecar (the enabled toggles mark it
            # dirty), re-encoding blobs; the four forms must survive that
            _, delivered = form_elements(out_sidecar)
            _, pristine = form_elements(sidecar)
            for form_id in ids:
                if norm_attribs(delivered[form_id]) != norm_attribs(pristine[form_id]):
                    raise FixtureError(f'form {form_id} changed when the engine re-saved '
                                       f'the delivered sidecar on quit')
        except Exception:
            out_photo.unlink(missing_ok=True)
            out_sidecar.unlink(missing_ok=True)
            raise

        _, forms = form_elements(out_sidecar)
        return {
            'photo': str(out_photo),
            'sidecar': str(out_sidecar),
            'name': args.name,
            'width': args.width,
            'height': args.height,
            'forms': [{'id': i, 'name': forms[i].get(DT + 'mask_name'),
                       'type': int(forms[i].get(DT + 'mask_type'))} for i in ids],
            'projected': [{'form_id': s['form_id'], 'type': s['type']} for s in projected],
            'regions': regions,
            'write_preserves_forms': True,
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, required=True,
                        help='directory for the generated photo and sidecar')
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    parser.add_argument('--name', default='retouch-native',
                        help='basename for the photo and its sidecar')
    parser.add_argument('--width', type=int, default=1200)
    parser.add_argument('--height', type=int, default=800)
    args = parser.parse_args()
    if not args.engine.is_file():
        print(f'retouch-native-fixture: engine binary not found: {args.engine} '
              f'(build it or pass --engine)', file=sys.stderr)
        return 2
    try:
        summary = generate(args)
    except FixtureError as e:
        print(f'retouch-native-fixture: {e}', file=sys.stderr)
        return 1
    except Exception as e:
        print(f'retouch-native-fixture: unexpected {type(e).__name__}: {e}', file=sys.stderr)
        return 1
    print(json.dumps(summary))
    return 0


if __name__ == '__main__':
    sys.exit(main())
