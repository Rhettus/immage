# SPDX-License-Identifier: GPL-3.0-or-later
"""Real-RAW generative Apply geometry and native CFA verification.

Runs no-op and real-inference Apply on disposable ORF copies with EXIF 6/8,
flip, crop, crop+rotation, an odd rawprepare crop with edited per-phase black
levels and white point, and `lens` (flip, crop and lens correction, for a
source that carries correction data). Every case checks the complete native CFA grid
for no-op, or geometry-backtransformed outside-mask equality and unexpanded
mask-core change for inference, plus hold-time history, EXIF and external darktable
rendering through verify/lama-apply-engine.py. No GUI is launched.

An X-Trans source is a DNG of a whole RAF, as exiv2 cannot set a RAF's
orientation:

    build/bin/immage-xtrans-dng-check DIR SOURCE.RAF OUT.dng --crop 7 10
    python3 -I verify/lama-apply-raw-geometry.py --raw OUT.dng --mask MASK.json \
        --cases orient6-flip,orient8,orient6-croprot,lens,rawprepare-odd
"""
import argparse
import base64
import os
from pathlib import Path
import shutil
import struct
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
background = __import__('background-priority')
engine_session = __import__('engine_session')
apply_engine = __import__('lama-apply-engine')
geometry = __import__('lama-apply-geometry')
ROOT = background.ROOT

def rawprepare_params(state):
    raw = base64.b64decode(state['now']['params'])
    if len(raw) != 32:
        raise RuntimeError(f'unexpected rawprepare params size {len(raw)}')
    values = struct.unpack('<4i4HH2xi', raw)
    return {
        'left': values[0], 'top': values[1], 'right': values[2], 'bottom': values[3],
        'raw_black_level_separate': list(values[4:8]),
        'raw_white_point': values[8], 'flat_field': values[9],
    }


def edited_rawprepare(e, opened):
    """Exercise and prove snapshot params rather than image-cache defaults."""
    params = rawprepare_params(e.ok({'cmd': 'module_state', 'op': 'rawprepare'}, 60))
    print(f'  rawprepare before: {params}')
    black = list(params['raw_black_level_separate'])
    changed_black = [value + delta for value, delta in zip(black, (11, 22, 33, 44))]
    white = min(65535, int(params['raw_white_point']) + 1000)
    if white <= max(changed_black):
        raise RuntimeError(f'cannot make a valid edited white point: {white} <= {max(changed_black)}')
    expected = {
        'left': int(params['left']) + 1,
        'top': int(params['top']) + 1,
        'right': params['right'],
        'bottom': params['bottom'],
        'raw_black_level_separate': changed_black,
        'raw_white_point': white,
        'flat_field': params['flat_field'],
    }
    edit = {key: expected[key] for key in ('left', 'top', 'raw_white_point')}
    e.ok({'cmd': 'set', 'op': 'rawprepare', 'params': edit, 'enabled': True}, 60)
    for i, value in enumerate(changed_black):
        e.ok({'cmd': 'set', 'op': 'rawprepare',
              'field': f'raw_black_level_separate[{i}]', 'value': value}, 60)
    after = rawprepare_params(e.ok({'cmd': 'module_state', 'op': 'rawprepare'}, 60))
    apply_engine.check(after == expected, 'rawprepare: committed params match the intended edit',
                       f'expected={expected} actual={after}')
    print(f'  rawprepare odd-crop/black/white edit: {edit}, black={changed_black}; '
          f'committed={after}')
    return expected


def lens_correction(e, opened):
    """Flip, crop and lens correction, shown to move the image."""
    def corner():
        return e.ok({'cmd': 'points', 'to': 'input', 'points': [0.05, 0.05]}, 60)['points']
    e.ok({'cmd': 'set', 'op': 'flip', 'enabled': True, 'params': {'orientation': geometry.FLIP_ROT_CW}}, 60)
    e.ok({'cmd': 'set', 'op': 'crop', 'enabled': True, 'params': geometry.CROP_PARAMS}, 60)
    e.ok({'cmd': 'set', 'op': 'lens', 'enabled': False}, 60)
    plain = corner()
    e.ok({'cmd': 'set', 'op': 'lens', 'enabled': True}, 60)
    moved = max(abs(a - b) for a, b in zip(plain, corner()))
    apply_engine.check(moved > 1e-4, 'lens: the correction moves a corner of the photo', str(moved))


def run_identity(driver, fixture, mask, setup, prefix, case_dir):
    """Known-pixel forward/identity/inverse round trip on the native CFA."""
    e = driver.e
    failures_before = len(apply_engine.FAILURES)
    before = apply_engine.sha256_file(fixture)
    opened = e.ok({'cmd': 'open', 'path': str(fixture)}, 120)
    expected_rawprepare = setup(e, opened)
    e.ok({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': 0.3}, 'enabled': True}, 60)
    e.ok({'cmd': 'save'}, 60)
    job = driver.job
    e.ok({'cmd': 'export_hold', 'job': job, 'imgids': [opened['imgid']]}, 60)
    tag = e.tagged_send_raw({'cmd': 'lama_identity_check', 'job': job,
                             'imgid': opened['imgid'], 'rects': [],
                             'max_edge': 0, 'mask': mask})
    final = driver.wait_final(tag, 600)
    rel = e.tagged_send_raw({'cmd': 'export_release', 'job': job})
    driver.wait_final(rel, 60)
    print(f'  identity reply: {final}')
    ok = final.get('ok') is True
    apply_engine.check(ok, f'{prefix}: identity probe completed', str(final)[:500])
    if not ok:
        return False
    mean = final.get('domain_mean_normalized', 1.0)
    maximum = final.get('domain_max_normalized', 1.0)
    domain_samples = final.get('domain_masked_samples', 0)
    masked_samples = final.get('masked_samples', 0)
    apply_engine.check(final.get('tiles', 0) > 0 and masked_samples > 0,
                       f'{prefix}: identity inference covered the mask', str(final))
    apply_engine.check(domain_samples >= 100 and domain_samples * 100 >= masked_samples,
                       f'{prefix}: valid domain has enough non-vacuous samples',
                       f'domain={domain_samples} masked={masked_samples}')
    apply_engine.check(final.get('outside_max_adc') == 0,
                       f'{prefix}: identity leaves every outside CFA sample exact',
                       str(final.get('outside_max_adc')))
    apply_engine.check(mean <= 0.001,
                       f'{prefix}: valid-domain mean CFA error <= 0.001 of range', str(mean))
    apply_engine.check(maximum <= 0.01,
                       f'{prefix}: valid-domain max CFA error <= 0.01 of range', str(maximum))
    apply_engine.check(final.get('pass') is True,
                       f'{prefix}: engine identity gate passes', str(final.get('pass')))
    apply_engine.check(final.get('work_crop_x', -1) == final.get('crop_x', -2)
                       and final.get('work_crop_y', -1) == final.get('crop_y', -2),
                       f'{prefix}: working crop uses actual rawprepare offset', str(final))
    apply_engine.check(final.get('work_width', -1) == final.get('p_width', -2)
                       and final.get('work_height', -1) == final.get('p_height', -2),
                       f'{prefix}: working dimensions match rawprepare crop', str(final))
    white = final.get('white', 0.0)
    black = final.get('black', [])
    ranges = final.get('range', [])
    if expected_rawprepare is not None:
        expected = expected_rawprepare
        expected_width = final.get('width', -1) - expected['left'] - expected['right']
        expected_height = final.get('height', -1) - expected['top'] - expected['bottom']
        apply_engine.check(final.get('crop_x', -1) == expected['left']
                           and final.get('crop_y', -1) == expected['top']
                           and final.get('p_width', -1) == expected_width
                           and final.get('p_height', -1) == expected_height
                           and final.get('white') == expected['raw_white_point']
                           and final.get('black') == expected['raw_black_level_separate'],
                           f'{prefix}: identity reply uses the intended edited rawprepare values',
                           f'expected={expected} reply={final}')
    apply_engine.check(len(black) == len(ranges) == 4
                       and all(abs(ranges[i] - (white - black[i])) < 0.01 for i in range(4)),
                       f'{prefix}: re-mosaic range matches replied black/white', str(final))
    apply_engine.check(apply_engine.sha256_file(fixture) == before,
                       f'{prefix}: identity probe leaves source bytes unchanged')
    print(f'  identity metrics: domain_mean={mean:.6g} domain_max={maximum:.6g} '
          f'domain_p99={final.get("domain_p99_normalized"):.6g} '
          f'domain_excluded={final.get("domain_excluded_samples")} '
          f'overall_mean={final.get("inside_mean_normalized"):.6g} '
          f'overall_max={final.get("inside_max_normalized"):.6g} '
          f'full_mean={final.get("full_mean_normalized"):.6g} '
          f'full_p99={final.get("full_p99_normalized"):.6g} '
          f'full_max={final.get("full_max_normalized"):.6g} '
          f'boundary={final.get("band_boundary_max_normalized"):.6g} '
          f'interior={final.get("band_interior_max_normalized"):.6g} '
          f'max_adc={final.get("inside_max_adc")} alpha={final.get("inside_max_alpha")} at '
          f'({final.get("inside_max_x")},{final.get("inside_max_y")})')
    return len(apply_engine.FAILURES) == failures_before


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--engine', default=str(ROOT / 'build/bin/darktable-engine'))
    ap.add_argument('--raw', default='/home/siftu/Pictures/2EM10375.ORF')
    ap.add_argument('--models', default=str(ROOT / 'build/ai-models'))
    ap.add_argument('--mask', default=str(ROOT / 'notes/lama-mask-small.json'))
    ap.add_argument('--keep', default=None)
    ap.add_argument('--cases', default='orient6,orient8,orient6-flip,orient6-crop,orient6-croprot,rawprepare-odd')
    ap.add_argument('--masked-only', action='store_true')
    ap.add_argument('--identity-only', action='store_true')
    ap.add_argument('--skip-identity', action='store_true')
    args = ap.parse_args()
    if args.identity_only and args.skip_identity:
        ap.error('--identity-only and --skip-identity are mutually exclusive')

    raw = Path(args.raw)
    engine_bin = Path(args.engine)
    mask_path = Path(args.mask)
    if not raw.exists() or not engine_bin.exists() or not mask_path.exists():
        print(f'FAIL fixture missing: raw={raw.exists()} engine={engine_bin.exists()} mask={mask_path.exists()}')
        return 2
    cli = apply_engine.find_darktable_cli()
    if not cli or not shutil.which('exiv2') or not shutil.which('unprocessed_raw'):
        print(f'FAIL required tools: cli={cli} exiv2={shutil.which("exiv2")} unprocessed_raw={shutil.which("unprocessed_raw")}')
        return 2

    selected = args.cases.split(',')
    cases = []
    for name in selected:
        if name == 'rawprepare-odd':
            cases.append((name, 1, edited_rawprepare))
        elif name == 'lens':
            cases.append((name, 6, lens_correction))
        elif name in geometry.CASES:
            orientation, edits = geometry.CASES[name]
            def setup(e, opened, edits=edits):
                for edit in edits:
                    e.ok({'cmd': 'set', **edit}, 60)
            cases.append((name, orientation, setup))
        else:
            print(f'FAIL unknown case {name}')
            return 2

    work = Path(args.keep).resolve() if args.keep else Path(tempfile.mkdtemp(prefix='immage-lama-raw-geometry-')).resolve()
    work.mkdir(parents=True, exist_ok=True)
    print(f'artifacts: {work}' + (' (--keep)' if args.keep else ' (temp; kept on failure)'))
    mask = apply_engine.load_mask(mask_path)
    # The Apply fixture is deliberately small and entirely feathered. Identity
    # metrics also need a solid core, so use a 16x16 full-strength center whose
    # interior remains 255 after the production two-pass radius-2 feather.
    identity_mask = geometry.default_mask(w=64, h=64, bw=16, bh=16)
    zero = apply_engine.zero_mask()
    ort = ROOT / 'build/_deps/onnxruntime/lib/libonnxruntime.so'
    if not os.environ.get('DT_ORT_LIBRARY') and ort.exists():
        os.environ['DT_ORT_LIBRARY'] = str(ort)
        print(f'ONNX Runtime: {ort}')

    engine = None
    all_ok = True
    try:
        engine = engine_session.Eng(engine_bin, work / 'engine', models=Path(args.models))
        print(f'engine started (pid={engine.child.pid}) models={args.models}')
        if not engine.responsive(30):
            print('FAIL engine did not respond')
            return 2
        driver = apply_engine.ApplyDriver(engine, work / 'engine', job=9200,
                                          cli=cli, require_cli=True,
                                          require_cfa=True, require_exif=True)
        modes = [] if args.identity_only else (['masked'] if args.masked_only else ['noop', 'masked'])
        for name, orientation, setup in cases:
            if not args.skip_identity:
                case_dir = work / name / 'identity'
                photos = case_dir / 'photos'
                photos.mkdir(parents=True, exist_ok=True)
                fixture = apply_engine.copy_with_sidecars(raw, photos)
                geometry.set_exif_orientation(fixture, orientation)
                driver.job += 1
                driver.progress_lines.clear()
                prefix = f'{name}/identity'
                print(f'\n=== {prefix}: EXIF {orientation} ===')
                try:
                    ok = run_identity(driver, fixture, identity_mask, setup, prefix, case_dir)
                    all_ok = ok and all_ok
                except Exception as ex:
                    apply_engine.check(False, f'{prefix}: unexpected driver error', str(ex)[:800])
                    all_ok = False
            for mode in modes:
                case_dir = work / name / mode
                photos = case_dir / 'photos'
                photos.mkdir(parents=True, exist_ok=True)
                fixture = apply_engine.copy_with_sidecars(raw, photos)
                geometry.set_exif_orientation(fixture, orientation)
                driver.job += 1
                driver.progress_lines.clear()
                prefix = f'{name}/{mode}'
                print(f'\n=== {prefix}: EXIF {orientation} ===')
                try:
                    ok = apply_engine.run_one(
                        driver, fixture, 'raw', zero if mode == 'noop' else mask,
                        mode == 'noop', case_dir, prefix, setup=setup)
                    all_ok = ok and all_ok
                except Exception as ex:
                    apply_engine.check(False, f'{prefix}: unexpected driver error', str(ex)[:800])
                    all_ok = False
    finally:
        if engine:
            engine.shutdown()

    if all_ok and not args.keep:
        shutil.rmtree(work, ignore_errors=True)
    else:
        print(f'artifacts kept: {work}')
    failures = apply_engine.FAILURES
    if failures:
        print(f'\n{len(failures)} check(s) FAILED:')
        for failure in failures:
            print(f'  - {failure}')
        return 1
    print('\nall real-RAW geometry/CFA checks passed; no GUI launched')
    return 0 if all_ok else 1


if __name__ == '__main__':
    sys.exit(main())
