#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check of Heal's Fill and Blur layers: each layer is its own
retouch instance with its own settings, spots keep their layer through a
save and reopen, the comparison eye hides every layer, and the retouch
pickers read the layer asked for. No GUI is launched."""
import argparse
import base64
from copy import deepcopy
import importlib
import json
import os
from pathlib import Path
import selectors
import struct
import subprocess
import sys
import tempfile
from xml.etree import ElementTree as ET
import zlib

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'verify'))
tiff = importlib.import_module('transform-sampling').tiff

DT = '{http://darktable.sf.net/}'
RDF = '{http://www.w3.org/1999/02/22-rdf-syntax-ns#}'


def xmp_blob(text):
    if text.startswith('gz'):
        return zlib.decompress(base64.b64decode(text[4:]))
    return bytes.fromhex(text)


def xmp_forms(sidecar):
    masks = ET.parse(sidecar).find(f'.//{DT}masks_history/{RDF}Seq')
    return {int(form.get(DT + 'mask_id')): form.attrib for form in masks}


def replace_form_id(blob, before, after):
    old = struct.pack('<i', before)
    assert blob.count(old) == 1
    return blob.replace(old, struct.pack('<i', after))


def populate_native_retouch_instance(source, dest, priority, circle_id, brush_id):
    """Populate a named Retouch instance with a separate ellipse and path group."""
    for _, namespace in ET.iterparse(source, events=['start-ns']):
        ET.register_namespace(*namespace)
    tree = ET.parse(source)
    masks = tree.find(f'.//{DT}masks_history/{RDF}Seq')
    by_id = {int(form.get(DT + 'mask_id')): form for form in masks}
    circle, brush = by_id[circle_id], by_id[brush_id]
    group = next(f for f in masks if f.get(DT + 'mask_name') == 'immage spots')
    group_id = int(group.get(DT + 'mask_id'))
    new_group, ellipse_id, path_id = max(by_id) + 1, max(by_id) + 2, max(by_id) + 3
    group_copy = deepcopy(group)
    members = xmp_blob(group.get(DT + 'mask_points'))
    for original, replacement in [(circle_id, ellipse_id), (brush_id, path_id)]:
        members = replace_form_id(members, original, replacement)
    # Each group's own ID is also stored in both of its points.
    members = members.replace(struct.pack('<i', group_id), struct.pack('<i', new_group))
    group_copy.set(DT + 'mask_id', str(new_group))
    group_copy.set(DT + 'mask_points', members.hex())
    masks.append(group_copy)

    # v7 native mask point layouts from darktable/src/develop/masks.h.
    ellipse = struct.pack('<6fi', .27, .30, .08, .04, 23., .015, 1)
    path = b''.join(struct.pack('<8fi', x, y, x, y, x, y, .015, .02, 2)
                    for x, y in [(.66, .26), (.72, .27), (.74, .36), (.65, .34)])
    for template, form_id, kind, name, points, count in [
        (circle, ellipse_id, 32 | 8, 'Imported ellipse', ellipse, 1),
        (brush, path_id, 2 | 8, 'Imported path', path, 4),
    ]:
        form = deepcopy(template)
        for key, value in dict(mask_id=form_id, mask_type=kind, mask_name=name,
                               mask_points=points.hex(), mask_nb=count).items():
            form.set(DT + key, str(value))
        masks.append(form)

    history = tree.find(f'.//{DT}history/{RDF}Seq')
    base, native = (
        next(f for f in reversed(history) if f.get(DT + 'operation') == 'retouch'
             and f.get(DT + 'multi_priority') == str(index))
        for index in [0, priority])
    params = replace_form_id(xmp_blob(base.get(DT + 'params')), circle_id, ellipse_id)
    params = replace_form_id(params, brush_id, path_id)
    blend = replace_form_id(xmp_blob(base.get(DT + 'blendop_params')), group_id, new_group)
    for key, value in dict(params=params.hex(), blendop_params=blend.hex()).items():
        native.set(DT + key, str(value))
    tree.write(dest, encoding='utf-8', xml_declaration=True)
    return ellipse_id, path_id


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='immage-heal-layers-') as tmp:
        work = Path(tmp)
        photo = work / 'photo.tif'
        photo.write_bytes(tiff(1200, 800, 1))
        other = work / 'other.tif'
        other.write_bytes(tiff(800, 1200, 1))
        with (work / 'engine.log').open('w') as log:
            child = subprocess.Popen(
                [str(args.engine.resolve()), '--core', '--configdir', str(work / 'config'),
                 '--cachedir', str(work / 'cache'), '--conf', 'opencl=false',
                 '--conf', 'resourcelevel=0'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=log, text=True, env=os.environ | {'OMP_NUM_THREADS': '2',
                'OMP_WAIT_POLICY': 'passive', 'XDG_DATA_HOME': str(work / 'data')})
            poll = selectors.DefaultSelector()
            poll.register(child.stdout, selectors.EVENT_READ)

            def request(data):
                child.stdin.write(json.dumps(data) + '\n')
                child.stdin.flush()
                assert poll.select(60), f'engine timeout: {data}'
                reply = json.loads(child.stdout.readline())
                assert reply.get('ok'), f'{data}: {reply}'
                return reply

            frame = work / 'frame.rgba'

            def pixels(**options):
                request({'cmd': 'render', 'width': 300, 'height': 200, 'rgba': str(frame), **options})
                return frame.read_bytes()

            try:
                request({'cmd': 'open', 'path': str(photo)})
                unedited = pixels()
                red = {'type': 'circle', 'mode': 'fill', 'x': .3, 'y': .3, 'r': .1,
                       'fill_mode': 1, 'fill_color': [.8, .05, .05], 'layer': 0}
                blur = {'type': 'circle', 'mode': 'blur', 'x': .7, 'y': .6, 'r': .12,
                        'blur_type': 0, 'blur_radius': 30, 'layer': 1}
                blue = dict(red, x=.5, y=.7, fill_color=[.05, .05, .8], layer=2)
                request({'cmd': 'spots', 'spots': [red, blur, blue]})
                request({'cmd': 'spots_fill', 'layer': 0, 'blend': 'normal', 'opacity': 80})
                request({'cmd': 'spots_fill', 'layer': 1, 'blend': 'normal', 'opacity': 100})
                request({'cmd': 'spots_fill', 'layer': 2, 'opacity': 40,
                         'ranges': [{'type': 'color', 'hue': .6, 'width': .04, 'feather': .04, 'chroma': .002}]})
                edited = pixels()
                assert edited != unedited
                assert pixels(skip=['retouch:fill']) == unedited, 'the eye must hide every layer'
                for layer in range(3):
                    for stage in ['retouch', 'retouch_in']:
                        request({'cmd': 'sample', 'stage': stage, 'layer': layer, 'box': [.25, .25, .35, .35]})
                request({'cmd': 'range_map', 'layer': 2, 'retouchInput': True, 'width': 32, 'height': 24,
                         'ranges': [{'type': 'color', 'hue': .6, 'width': .04, 'feather': .04, 'chroma': .002}],
                         'out': str(work / 'range.bin')})
                request({'cmd': 'save'})
                request({'cmd': 'open', 'path': str(other)})
                request({'cmd': 'open', 'path': str(photo)})
                got = request({'cmd': 'spots'})
                layers = [s.get('layer') for s in got['spots']]
                assert layers == [0, 1, 2], got
                assert [l['opacity'] for l in got['layers']] == [80, 100, 40], got['layers']
                assert [l['blend'] for l in got['layers']] == ['normal', 'normal', 'chromaticity'], got['layers']
                assert not got['layers'][1]['ranges'] and got['layers'][2]['ranges'], got['layers']
                assert pixels() == edited, 'layers must render the same after a reopen'
                # emptying a layer turns its instance off; the others stay
                request({'cmd': 'spots', 'spots': [red, blue]})
                got = request({'cmd': 'spots'})
                assert [s.get('layer') for s in got['spots']] == [0, 2], got
                assert len(got['layers']) == 3, got
                request({'cmd': 'spots', 'spots': []})
                assert pixels() == unedited, 'no spots must leave the photo unedited'
                # Set up a Retouch sidecar, then exercise native field edits
                # on the reopened recipe. Moving a shape must only change its
                # scale and must leave the group and source geometry intact.
                circle = {'type': 'circle', 'mode': 'clone', 'x': .27, 'y': .30,
                          'sx': .36, 'sy': .41, 'r': .07, 'opacity': .65, 'feather': .28}
                brush = {'type': 'brush', 'mode': 'heal', 'points': [[.7, .3], [.74, .34]],
                         'sx': .58, 'sy': .22, 'size': .08, 'opacity': .51, 'feather': .43}
                request({'cmd': 'spots', 'spots': [circle, brush]})

                def set_retouch(params):
                    request({'cmd': 'set', 'op': 'retouch', 'priority': 0, 'params': params})

                def retouch_state():
                    return request({'cmd': 'module_state', 'op': 'retouch', 'priority': 0})['now']

                def reopen():
                    request({'cmd': 'save'})
                    request({'cmd': 'open', 'path': str(other)})
                    request({'cmd': 'open', 'path': str(photo)})

                set_retouch({'num_scales': 3})
                reopen()
                before = retouch_state()
                shapes = request({'cmd': 'spots'})['spots']
                assert all(isinstance(shape['form_id'], int) for shape in shapes)
                sidecar = work / 'photo.tif.xmp'
                original_forms = xmp_forms(sidecar)
                before_frame = pixels()
                wavelet = pixels(wavelet={'priority': 0, 'scale': 1})
                residual = pixels(wavelet={'priority': 0, 'scale': 4})
                assert wavelet != residual and wavelet != before_frame
                assert pixels(draft=True) == before_frame, 'diagnostic frames must not affect draft renders'
                assert retouch_state() == before
                def shape_scales():
                    return request({'cmd': 'get', 'modules': {'retouch@0': ['shape_scales']}})['modules']['retouch@0']['params']

                scales = shape_scales()
                assert list(scales.values()) == [0, 0]
                field = next(iter(scales))
                set_retouch({field: 2})
                moved = retouch_state()
                was_bytes = base64.b64decode(before['params'])
                moved_bytes = base64.b64decode(moved['params'])
                assert len(was_bytes) == len(moved_bytes)
                assert [(a, b) for a, b in zip(was_bytes, moved_bytes) if a != b] == [(0, 2)]
                assert moved['blend'] == before['blend']
                assert request({'cmd': 'spots'})['spots'] == shapes[1:]
                moved_frame = pixels()
                assert moved_frame != before_frame
                reopen()
                assert retouch_state() == moved
                assert shape_scales() == scales | {field: 2}
                assert pixels() == moved_frame
                set_retouch({field: 0})
                assert retouch_state() == before
                assert request({'cmd': 'spots'})['spots'] == shapes
                assert pixels() == before_frame
                reopen()
                assert retouch_state() == before
                assert request({'cmd': 'spots'})['spots'] == shapes
                # A Basic edit can already be queued when the circle moves.
                # The stale projection must not recreate the moved circle.
                set_retouch({field: 2})
                scaled_params = retouch_state()['params']
                adjusted_brush = dict(shapes[1], opacity=.75)
                request({'cmd': 'spots', 'spots': [shapes[0], adjusted_brush]})
                assert shape_scales() == scales | {field: 2}
                assert retouch_state()['params'] == scaled_params
                assert request({'cmd': 'spots'})['spots'] == [adjusted_brush]
                set_retouch({field: 0})
                assert request({'cmd': 'spots'})['spots'] == [shapes[0], adjusted_brush]
                # The reverse crossing can add a spot the Basic edit has
                # never seen. Its omission must not remove that native form.
                request({'cmd': 'spots', 'spots': [adjusted_brush],
                         'observed_form_ids': [adjusted_brush['form_id']]})
                assert request({'cmd': 'spots'})['spots'] == [shapes[0], adjusted_brush]
                reopen()
                assert shape_scales() == scales
                assert request({'cmd': 'spots'})['spots'] == [shapes[0], adjusted_brush]
                saved_forms = xmp_forms(sidecar)
                for shape in shapes:
                    form_id = shape['form_id']
                    assert saved_forms[form_id] == original_forms[form_id]
                moved_source = dict(shapes[0], sx=.41)
                request({'cmd': 'spots', 'spots': [moved_source, adjusted_brush]})
                after = request({'cmd': 'spots'})['spots']
                assert [s['form_id'] for s in after] == [s['form_id'] for s in shapes]
                assert abs(after[0]['sx'] - moved_source['sx']) < 1e-5
                assert after[1] == adjusted_brush

                priority = request({'cmd': 'instance', 'action': 'new', 'op': 'retouch', 'priority': 0})['priority']
                request({'cmd': 'instance', 'action': 'rename', 'op': 'retouch',
                         'priority': priority, 'name': 'Imported details'})
                request({'cmd': 'save'})
                imported = work / 'imported.tif'
                imported.write_bytes(photo.read_bytes())
                ellipse_id, path_id = populate_native_retouch_instance(
                    work / 'photo.tif.xmp', work / 'imported.tif.xmp', priority,
                    shapes[0]['form_id'], shapes[1]['form_id'])
                request({'cmd': 'open', 'path': str(imported)})
                base = retouch_state()
                named = f'retouch@{priority}'
                ellipse, path = f'shape_scale:{ellipse_id}', f'shape_scale:{path_id}'

                def named_state():
                    return request({'cmd': 'module_state', 'op': 'retouch', 'priority': priority})['now']

                def named_scales():
                    return request({'cmd': 'get', 'modules': {named: ['shape_scales']}})['modules'][named]['params']

                def move_named(params):
                    request({'cmd': 'set', 'op': 'retouch', 'priority': priority, 'params': params})

                original = named_state()
                original_frame = pixels()
                assert named_scales() == {ellipse: 0, path: 0}
                move_named({ellipse: 2, path: 4})
                scaled = named_state()
                scaled_frame = pixels()
                assert scaled_frame != original_frame
                assert retouch_state() == base and scaled['blend'] == original['blend']
                assert named_scales() == {ellipse: 2, path: 4}
                request({'cmd': 'save'})
                request({'cmd': 'open', 'path': str(other)})
                request({'cmd': 'open', 'path': str(imported)})
                assert named_state() == scaled and pixels() == scaled_frame
                assert named_scales() == {ellipse: 2, path: 4}
                move_named({ellipse: 0, path: 0})
                assert named_state() == original and pixels() == original_frame
                assert retouch_state() == base
                request({'cmd': 'quit'})
                child.wait(timeout=15)
                assert child.returncode == 0
                print('Heal layers and native Retouch scale moves passed; no GUI launched')
            except BaseException:
                log.flush()
                print((work / 'engine.log').read_text()[-6000:], file=sys.stderr)
                raise
            finally:
                poll.close()
                if child.poll() is None:
                    child.kill()
                    child.wait()


if __name__ == '__main__':
    main()
