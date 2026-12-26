#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless AgX import checks against the built engine; only disposable files."""
import argparse
import base64
import json
import os
from pathlib import Path
import selectors
import sqlite3
import struct
import subprocess
import tempfile
import zlib

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--build', type=Path, default=Path('build'))
parser.add_argument('--engine', type=Path)
args = parser.parse_args()
build = args.build.resolve()
engine = (args.engine or build / 'bin/darktable-engine').resolve()
fields = list(json.loads(subprocess.check_output(['node', 'verify/mapped-fields.mjs'], text=True))['agx'])
with tempfile.TemporaryDirectory(prefix='immage-agx-') as tmp:
    p = Path(tmp)
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    photo = p / 'fixture.png'
    rows = b''.join(b'\0' + bytes(v for x in range(64) for v in (x * 4, y * 4, 80)) for y in range(64))
    photo.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 64, 64, 8, 2, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))
    with (p / 'engine.log').open('w') as log:
        child = subprocess.Popen([str(engine), '--core', '--configdir', str(p / 'config'), '--cachedir', str(p / 'cache'),
            '--datadir', str(build / 'share/darktable'), '--moduledir', str(build / 'lib/darktable'),
            '--conf', 'opencl=false'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True,
            env=os.environ | {'OMP_NUM_THREADS': '2', 'XDG_DATA_HOME': str(p / 'data')})
        poll = selectors.DefaultSelector()
        poll.register(child.stdout, selectors.EVENT_READ)
        def req(data, ok=True):
            child.stdin.write(json.dumps(data) + '\n')
            child.stdin.flush()
            assert poll.select(45), 'Engine timed out'
            reply = json.loads(child.stdout.readline())
            assert reply.get('ok') == ok, reply
            return reply
        try:
            req({'cmd': 'open', 'path': str(photo)})
            state = req({'cmd': 'module_state', 'op': 'agx'})
            # Fetch the actual current module blob rather than copying its layout.
            params = req({'cmd': 'get', 'modules': {'agx': fields}})['modules']['agx']['params']
            # module_state returns was/now; use its unchanged current state.
            raw = base64.b64decode(state['now']['params'])
            db = p / 'presets.db'
            with sqlite3.connect(db) as conn:
                conn.execute('CREATE TABLE presets(name, op_version, op_params, operation, writeprotect)')
                conn.executemany('INSERT INTO presets VALUES(?,?,?,?,?)', [
                    ('My AgX', 8, raw, 'agx', 0), ('Builtin', 8, raw, 'agx', 1),
                    ('Other', 8, raw, 'exposure', 0), ('Future', 999, raw, 'agx', 0),
                    ('Truncated', 8, b'x', 'agx', 0), ('Previous', 7, raw[:-8], 'agx', 0), ('Old truncated', 7, b'x', 'agx', 0)])
            before = req({'cmd': 'module_state', 'op': 'agx'})['now']
            found = req({'cmd': 'agx_presets', 'db': str(db), 'fields': fields})['presets']
            good = [x for x in found if x['params'] is not None]
            assert [x['name'] for x in good] == ['My AgX', 'Previous'], found
            assert good[0]['params'] == params
            assert good[1]['params']['look_brightness'] == params['look_brightness']
            gui_db = p / 'gui-darktable' / 'data.db'
            subprocess.run(['python3', 'verify/gui/support/agx-fixture.py', str(gui_db)], check=True, stdout=subprocess.DEVNULL)
            gui_presets = req({'cmd': 'agx_presets', 'db': str(gui_db), 'fields': fields})['presets']
            assert len(gui_presets) == 1 and gui_presets[0]['name'] == 'GUI|AgX test look', gui_presets
            assert abs(gui_presets[0]['params']['look_brightness'] - .65) < 1e-6, gui_presets
            preset = p / 'test.dtpreset'
            preset.write_text('<darktable_preset version="1.0"><preset><name>My &amp; AgX</name>'
                '<operation>agx</operation><op_version>8</op_version><op_params>' + raw.hex()
                + '</op_params></preset></darktable_preset>')
            imported = req({'cmd': 'agx_presets', 'file': str(preset), 'fields': fields})['presets']
            assert imported == [{'name': 'My & AgX', 'params': params}], imported
            compressed = zlib.compress(raw)
            factor = min(len(raw) // len(compressed) + 1, 99)
            encoded = f'gz{factor:02d}' + base64.b64encode(compressed).decode()
            preset.write_text('<darktable_preset version="1.0"><preset><name>Compressed</name>'
                '<operation>agx</operation><op_version>8</op_version><op_params>' + encoded
                + '</op_params></preset></darktable_preset>')
            assert req({'cmd': 'agx_presets', 'file': str(preset), 'fields': fields})['presets'] == [
                {'name': 'Compressed', 'params': params}]
            # a style exported again under the same name: the file picked counts, not the style read before
            blob = list(struct.unpack(f'<{len(raw) // 4}f', raw))
            style = p / 'mine.dtstyle'
            def picked(params_blob):
                style.write_text('<?xml version="1.0" encoding="UTF-8"?><darktable_style version="1.0"><info><name>My AgX style</name>'
                    '<description></description></info><style><plugin><num>0</num><module>8</module><operation>agx</operation>'
                    '<op_params>' + params_blob.hex() + '</op_params><enabled>1</enabled><blendop_params></blendop_params>'
                    '<blendop_version>13</blendop_version><multi_priority>0</multi_priority><multi_name></multi_name>'
                    '<multi_name_hand_edited>0</multi_name_hand_edited></plugin></style></darktable_style>')
                got = req({'cmd': 'agx_presets', 'file': str(style), 'fields': fields})['presets']
                assert len(got) == 1 and got[0]['name'] == 'My AgX style', got
                return got[0]['params']
            assert picked(raw) == params
            i = blob.index(params['look_brightness'], 0) if params['look_brightness'] in blob else None
            assert i is not None
            same = [k for k, v in enumerate(blob) if v == params['look_brightness']]
            changed = []
            for k in same:
                other = bytearray(raw)
                struct.pack_into('<f', other, 4 * k, .65)
                changed.append(picked(bytes(other)))
            assert any(abs(c['look_brightness'] - .65) < 1e-6 for c in changed), 'the older style was read again'
            preset.write_text('<wrong/>')
            req({'cmd': 'agx_presets', 'file': str(preset), 'fields': fields}, ok=False)
            assert req({'cmd': 'module_state', 'op': 'agx'})['now'] == before, 'Import changed photo'
            print('PASS: database filtering, file decoding, invalid versions/sizes/XML, photo unchanged')
        finally:
            child.terminate()
            child.wait(timeout=15)
