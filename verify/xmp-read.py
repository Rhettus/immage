#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""The edit of another photo's sidecar (`immage process --xmp FILE`) is the one used and saved.

Headless, on the engine's `xmp_read`, with ImageMagick to read the exports. The
photo's rating and title stay its own, with and without a sidecar of its own,
opened or only exported, and a file without an edit is an error.

    python3 -I verify/xmp-read.py [--engine PATH]
"""
import argparse, re, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
base = __import__('background-priority')


def sidecar(photo):
    text = Path(f'{photo}.xmp').read_text()
    rating = re.search(r'Rating="(-?\d)"', text)
    return {'edit': re.findall(r'operation="exposure".*?params="([^"]*)"', text, re.S),
            'rating': rating and rating[1], 'titles': re.findall('TITLE-[A-Z]+', text)}


def case(engine_bin, own_sidecar, opened):
    with tempfile.TemporaryDirectory(prefix='immage-xmp-read-') as tmp:
        work = Path(tmp)
        given, photo, plain = work / 'given.tif', work / 'photo.tif', work / 'plain.tif'
        for p in (given, photo, plain):
            p.write_bytes(base.tiff(320, 240))

        def mean(engine, imgid, name):
            out = work / f'{name}.png'
            engine.call({'cmd': 'export', 'imgid': imgid, 'out': str(out), 'format': 'png', 'color_space': 'srgb', 'long_edge': 160})
            return float(subprocess.run(['magick', str(out), '-format', '%[fx:mean]', 'info:'], capture_output=True, text=True, check=True).stdout)

        (work / 'before').mkdir()
        engine = base.Engine(engine_bin, work / 'before')
        means = {}
        try:
            for p, ev, rating, title in ((given, 1.0, 5, 'TITLE-GIVEN'), (photo, -2.0, 2, 'TITLE-OWN')):
                if p == photo and not own_sidecar:
                    continue
                imgid = engine.call({'cmd': 'open', 'path': str(p)})['imgid']
                engine.call({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': ev}, 'enabled': True})
                engine.call({'cmd': 'meta_set', 'imgid': imgid, 'rating': rating, 'title': title})
                engine.call({'cmd': 'save'})
                means[p] = mean(engine, imgid, p.stem)
        finally:
            engine.close()

        # as `immage process` does it, on an engine that has not seen the photos
        (work / 'process').mkdir()
        engine = base.Engine(engine_bin, work / 'process')
        try:
            imgid = engine.call({'cmd': 'import', 'files': [str(photo)]})['images'][0]['imgid']
            engine.call({'cmd': 'xmp_read', 'imgid': imgid, 'path': f'{given}.xmp'})
            if opened:
                engine.call({'cmd': 'open', 'path': str(photo), 'imgid': imgid})
                engine.call({'cmd': 'save'})
            got = mean(engine, imgid, 'out')
            assert abs(got - means[given]) < 1e-3, f'exported {got}, the given edit is {means}'
            if opened:
                now, want = sidecar(photo), sidecar(given)
                assert now['edit'] == want['edit'], (now, want)
                assert now['rating'] == ('2' if own_sidecar else now['rating']) and now['rating'] != '5', now
                assert set(now['titles']) == ({'TITLE-OWN'} if own_sidecar else set()), now
            # a sidecar with a rating and no edit
            empty = work / 'empty.xmp'
            empty.write_text('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
                             '<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="3"/></rdf:RDF></x:xmpmeta>')
            other = engine.call({'cmd': 'import', 'files': [str(plain)]})['images'][0]['imgid']
            try:
                engine.call({'cmd': 'xmp_read', 'imgid': other, 'path': str(empty)})
            except AssertionError as e:
                assert 'there is no edit in' in str(e), e
            else:
                raise AssertionError('a file without an edit was taken')
        finally:
            engine.close()
    return f"ok   {'its own sidecar' if own_sidecar else 'no sidecar'}, {'opened and saved' if opened else 'exported only'}"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--engine', type=Path, default=base.ROOT / 'build/bin/darktable-engine')
    args = ap.parse_args()
    failed = 0
    with ThreadPoolExecutor(2) as pool:
        runs = {(own, opened): pool.submit(case, args.engine, own, opened) for own in (True, False) for opened in (True, False)}
        for (own, opened), run in runs.items():
            try:
                print(run.result())
            except Exception as e:
                failed += 1
                print(f'FAIL own sidecar {own}, opened {opened}: {e}')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
