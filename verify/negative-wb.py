#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check of the Negative panel's white balance: a color calibration
instance named `negative`, placed directly after negadoctor, neutral at D50,
and kept switched off (not pruned) when the conversion is turned off and the
photo saved and reopened. CPU only, on a disposable PNG (a non-raw scan)."""
import argparse
import json
import os
from pathlib import Path
import selectors
import struct
import subprocess
import tempfile
import zlib

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--build', type=Path, default=Path('build'))
args = parser.parse_args()
build = args.build.resolve()
# D50 and a warmer point, as manifest.ts' localIlluminant writes them
D50 = {'illuminant': 7, 'x': 0.3457, 'y': 0.3585}
WARM = {'illuminant': 7, 'x': 0.3300, 'y': 0.3450}
with tempfile.TemporaryDirectory(prefix='immage-negative-wb-') as tmp:
    p = Path(tmp)
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    photo = p / 'negative.png'
    rows = b''.join(b'\0' + bytes(v for x in range(64) for v in (80 + x * 2, 40 + y * 2, 30 + x)) for y in range(64))
    photo.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 64, 64, 8, 2, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))
    def start():
        log = (p / 'engine.log').open('a')
        child = subprocess.Popen([str(build / 'bin/darktable-engine'), '--core', '--configdir', str(p / 'config'),
            '--cachedir', str(p / 'cache'), '--datadir', str(build / 'share/darktable'),
            '--moduledir', str(build / 'lib/darktable'), '--conf', 'opencl=false', '--conf', 'resourcelevel=0'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True,
            env=os.environ | {'OMP_NUM_THREADS': '2', 'XDG_DATA_HOME': str(p / 'data')})
        poll = selectors.DefaultSelector()
        poll.register(child.stdout, selectors.EVENT_READ)
        def req(data, ok=True):
            child.stdin.write(json.dumps(data) + '\n')
            child.stdin.flush()
            assert poll.select(60), 'engine timed out'
            reply = json.loads(child.stdout.readline())
            assert bool(reply.get('ok')) == ok, reply
            return reply
        return child, log, req
    child, log, req = start()
    def pixels():
        path = p / 'frame.rgba'
        req({'cmd': 'render', 'width': 64, 'height': 64, 'rgba': str(path)})
        return path.read_bytes()
    def order():
        return [(m['op'], m.get('name') or m.get('multi_name') or '') for m in req({'cmd': 'order_info'})['modules']]
    def negative(**kw):
        req({'cmd': 'set', 'op': 'channelmixerrgb', 'instance': 'negative', 'after': 'negadoctor', **kw})
    def entries():
        return [h for h in req({'cmd': 'history'})['items'] if h['op'] == 'channelmixerrgb' and h.get('label') == 'negative']
    try:
        req({'cmd': 'open', 'path': str(photo)})
        for op in ('channelmixerrgb', 'exposure', 'toneequal', 'hazeremoval', 'agx', 'sigmoid', 'filmicrgb', 'basecurve'):
            req({'cmd': 'set', 'op': op, 'enabled': False, 'params': {}})
        req({'cmd': 'set', 'op': 'negadoctor', 'enabled': True, 'params': {}})
        plain = pixels()
        negative(enabled=True, params=D50)
        mods = req({'cmd': 'order_info'})['modules']
        ops = [m['op'] for m in mods]
        i = ops.index('negadoctor')
        assert ops[i + 1] == 'channelmixerrgb', ops[i - 1:i + 4]
        assert mods[i + 1]['priority'] > 0, mods[i + 1]
        # the Adjust step's other controls run on modules after negadoctor
        for later in ('colorbalancergb', 'shadhi'):
            assert later in ops and ops.index(later) > i, (later, ops)
        neutral = pixels()
        gap = max(abs(a - b) for a, b in zip(neutral, plain))
        # D50 is the pipeline's white to within the matrix's rounding
        assert gap <= 3, 'D50 instance changed the render'
        negative(enabled=True, params=WARM)
        warm = pixels()
        assert max(abs(a - b) for a, b in zip(warm, plain)) > 10, 'a warmer illuminant changed little'
        # the Whites of the Adjust step: a color balance rgb instance of its
        # own, after the white balance's; fresh, it changes nothing
        req({'cmd': 'set', 'op': 'colorbalancergb', 'instance': 'negative', 'enabled': True, 'params': {},
             'after': 'channelmixerrgb#negative,negadoctor'})
        def spots():
            # the position of each instance of a priority above 0
            return {m['op']: k for k, m in enumerate(req({'cmd': 'order_info'})['modules']) if m['priority'] > 0}
        now = spots()
        assert now['colorbalancergb'] > now['channelmixerrgb'] > [m['op'] for m in req({'cmd': 'order_info'})['modules']].index('negadoctor'), now
        # the module's own round trip through its working space rounds, as D50's does
        assert max(abs(a - b) for a, b in zip(pixels(), warm)) <= 3, 'a fresh color balance rgb instance is not neutral'
        req({'cmd': 'set', 'op': 'colorbalancergb', 'instance': 'negative', 'enabled': True,
             'params': {'brilliance_highlights': 0.2}, 'after': 'channelmixerrgb#negative,negadoctor'})
        assert max(abs(a - b) for a, b in zip(pixels(), warm)) > 3, 'Whites changed little'
        # the conversion off: the instances go off with their settings kept
        req({'cmd': 'set', 'op': 'colorbalancergb', 'instance': 'negative', 'enabled': False,
             'params': {'brilliance_highlights': 0.2}})
        negative(enabled=False, params=WARM)
        req({'cmd': 'set', 'op': 'negadoctor', 'enabled': False, 'params': {}})
        req({'cmd': 'save'})
        req({'cmd': 'close'})
        req({'cmd': 'open', 'path': str(photo)})
        kept = entries()
        assert kept, 'the negative instance was pruned from the history'
        got = req({'cmd': 'get', 'modules': {'channelmixerrgb#negative': ['x', 'y']}})['modules']['channelmixerrgb#negative']
        assert abs(got['params']['x'] - WARM['x']) < 1e-4 and abs(got['params']['y'] - WARM['y']) < 1e-4, got
        assert not got['enabled'], got
        ops = [m['op'] for m in req({'cmd': 'order_info'})['modules']]
        assert ops[ops.index('negadoctor') + 1] == 'channelmixerrgb', 'placement lost on reopen'
        now = spots()
        assert now['colorbalancergb'] > now['channelmixerrgb'], now
        cb = req({'cmd': 'get', 'modules': {'colorbalancergb#negative': ['brilliance_highlights']}})['modules']['colorbalancergb#negative']
        assert abs(cb['params']['brilliance_highlights'] - 0.2) < 1e-4 and not cb['enabled'], cb
        req({'cmd': 'quit'})
        child.wait(timeout=15)
        log.close()
    finally:
        if child.poll() is None:
            child.kill()
print('negative-wb ok')
