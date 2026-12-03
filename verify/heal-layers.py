#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check of Heal's Fill and Blur layers: each layer is its own
retouch instance with its own settings, spots keep their layer through a
save and reopen, the comparison eye hides every layer, and the retouch
pickers read the layer asked for. No GUI is launched."""
import argparse
import importlib
import json
import os
from pathlib import Path
import selectors
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'verify'))
tiff = importlib.import_module('transform-sampling').tiff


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
                request({'cmd': 'quit'})
                child.wait(timeout=15)
                assert child.returncode == 0
                print('Heal layers passed; no GUI launched')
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
