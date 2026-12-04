#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Write the sidecars of a photo whose mask holds an object darktable made.

The engine runs Select Object on the photo and stores the mask as a pixel form
without an Immage recipe (no `ai` member), which is what darktable's own object
tool leaves: `masks` reads it back as {type: pixel}. The XMP and the .dtdata are
written beside the photo, so the GUI case pixel-mask-darktable can open it. Needs
the Select Object model; exits 2 without it. Headless; no GUI.
"""
import argparse
import importlib.util
from pathlib import Path
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent.parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('photo', type=Path)
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    parser.add_argument('--models', type=Path, default=ROOT / 'build/ai-models')
    parser.add_argument('--click', type=float, nargs=2, default=(0.5, 0.5))
    args = parser.parse_args()
    if not (args.models / 'mask-object-sam21-small').is_dir():
        print('the Select Object model is not installed', file=sys.stderr)
        return 2
    spec = importlib.util.spec_from_file_location('pixel_masks', ROOT / 'verify/pixel-masks.py')
    pm = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(pm)
    with tempfile.TemporaryDirectory(prefix='immage-pixel-fixture-') as tmp:
        work = Path(tmp) / 'engine'
        work.mkdir()
        eng = pm.es.Eng(args.engine, work, models=args.models)
        try:
            eng.ok({'cmd': 'open', 'path': str(args.photo)})
            reply = eng.ask_tagged({'cmd': 'ai_object', 'pixels': True, 'points': [[args.click[0], args.click[1], 1]]}, 300)
            if not reply or not reply.get('ok') or not reply.get('pixels'):
                print(f'no pixels from the model: {reply}', file=sys.stderr)
                return 1
            shape = {'type': 'object', 'mode': 'add', 'feather': 0.0, 'pixels': reply['pixels'], 'paths': reply['paths']}
            eng.ok({'cmd': 'mask', 'name': 'darktable object', 'shapes': [shape]})
            eng.ok({'cmd': 'set', 'op': 'exposure', 'instance': 'darktable object', 'mask': 'darktable object',
                    'invert': False, 'opacity': 100, 'enabled': True, 'params': {'exposure': 0.3}})
            eng.ok({'cmd': 'save'})
            kinds = [s.get('type') for m in eng.ok({'cmd': 'masks', 'fields': {}})['masks'] for s in m['shapes']]
            if kinds != ['pixel']:
                print(f'the object did not read back as a darktable pixel mask: {kinds}', file=sys.stderr)
                return 1
        finally:
            eng.shutdown()
    print(f'wrote {args.photo.name}.xmp and {args.photo.name}.dtdata')
    return 0


if __name__ == '__main__':
    sys.exit(main())
