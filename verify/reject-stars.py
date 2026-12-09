#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check that a rejected photo keeps its stars (library.c: the reject
flag sits beside the stars in one field). Before the fix `meta` reported 0
stars for a rejected photo and un-rejecting without a rating wrote 0 back.
In a temporary folder, no GUI:

  - rejecting keeps the stars `meta` reports, and `rejected` is true
  - un-rejecting with `rejected: false` alone restores the same stars
  - un-rejecting with an explicit rating writes that rating
  - a photo with no stars rejects and un-rejects to no stars
  - Auto Cull's Apply write (`rejected` with the photo's own `labels`, as
    cull_cmds.rs EngineLibrary::write sends it) leaves the photo rejected in a
    folder read, in its XMP sidecar and after the engine restarts

    python3 -I verify/reject-stars.py [--engine build/bin/darktable-engine]"""
import argparse
from pathlib import Path
import shutil
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
background = __import__('background-priority')
ROOT = background.ROOT
failures = []


def check(cond, text):
    print(('PASS ' if cond else 'FAIL ') + text)
    if not cond:
        failures.append(text)


def folder(e, work):
    return {Path(i['path']).name: i for i in e.call({'cmd': 'folder', 'path': str(work)})['images']}


def apply_write(e, work, photos):
    """Auto Cull's Apply: read each photo, then write the reject with its labels unchanged (cull_cmds.rs)."""
    for p in photos:
        imgid = folder(e, work)[p.name]['imgid']
        e.call({'cmd': 'meta_set', 'imgid': imgid, 'rating': 0, 'rejected': False, 'labels': 0})
        before = e.call({'cmd': 'meta', 'imgid': imgid})['image']
        e.call({'cmd': 'meta_set', 'imgid': imgid, 'rejected': True, 'labels': before.get('labels', 0)})
    listed = folder(e, work)
    check(all(listed[p.name]['rejected'] for p in photos), f'a folder read has every Apply reject (got {dict((k, v["rejected"]) for k, v in listed.items())})')
    sidecar = (work / photos[0].name).with_name(photos[0].name + '.xmp')
    check(sidecar.exists() and 'xmp:Rating="-1"' in sidecar.read_text(), 'the XMP sidecar records the Apply reject')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--engine', default=str(ROOT / 'build/bin/darktable-engine'))
    args = ap.parse_args()
    work = Path(tempfile.mkdtemp(prefix='immage-reject-stars-'))
    try:
        photos = []
        for name in ('a.tif', 'b.tif'):
            path = work / name
            path.write_bytes(background.tiff(16, 16))
            photos.append(path)
        e = background.Engine(Path(args.engine), work)
        try:
            ids = [e.call({'cmd': 'import', 'files': [str(p)]})['images'][0]['imgid'] for p in photos]

            def image(imgid):
                return e.call({'cmd': 'meta', 'imgid': imgid})['image']

            def set_meta(imgid, **fields):
                e.call({'cmd': 'meta_set', 'imgid': imgid, **fields})

            starred, plain = ids
            set_meta(starred, rating=4)
            check(image(starred)['rating'] == 4 and not image(starred)['rejected'], 'a photo starts at 4 stars, not rejected')
            set_meta(starred, rejected=True)
            info = image(starred)
            check(info['rejected'] is True, 'rejecting sets the reject flag')
            check(info['rating'] == 4, f'a rejected photo still reports its 4 stars (got {info["rating"]})')
            set_meta(starred, rejected=False)
            info = image(starred)
            check(info['rejected'] is False and info['rating'] == 4,
                  f'un-rejecting alone restores 4 stars (got {info["rating"]}, rejected {info["rejected"]})')
            set_meta(starred, rejected=True)
            set_meta(starred, rating=2)
            info = image(starred)
            check(info['rejected'] is False and info['rating'] == 2,
                  f'un-rejecting with a rating writes that rating (got {info["rating"]})')
            check(image(plain)['rating'] == 0, 'an untouched photo has no stars')
            set_meta(plain, rejected=True)
            check(image(plain)['rejected'] is True and image(plain)['rating'] == 0, 'a photo without stars rejects with 0 stars')
            set_meta(plain, rejected=False)
            check(image(plain)['rejected'] is False and image(plain)['rating'] == 0, 'and un-rejects to 0 stars')
            apply_write(e, work, photos)
        finally:
            e.close()
        # a fresh engine on the same library: the flag is in the database, not only the image cache
        e = background.Engine(Path(args.engine), work)
        try:
            listed = folder(e, work)
            check(all(listed[p.name]['rejected'] for p in photos),
                  f'after a restart a folder read still has every Apply reject (got {dict((k, v["rejected"]) for k, v in listed.items())})')
        finally:
            e.close()
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print(f'{len(failures)} failure(s)' if failures else 'all passed')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
