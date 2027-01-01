#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 the Immage authors
"""Headless check of fast whole-image detail mask previews (masks_mask_map).

Checks that a detail-only module mask (Sharpening Masking / NR Detail) using
the cached warped-scharr fast path:
- narrows monotonically as blend.details rises (> 0) and tracks flat areas (< 0),
- stays close to the full darktable pixelpipe mask_map (via zoomed vscale > 0),
- invalidates its cache when framing/crop changes,
- rejects blend.details == 0 and disabled modules cleanly.
"""
import argparse
import array
import json
import os
from pathlib import Path
import selectors
import struct
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parent.parent
W, H = 320, 200


def make_dng():
    """Synthetic 16-bit Bayer DNG: left half stripes of varying contrast, right half flat gray."""
    raw = array.array('H', [0]) * (W * H)
    for y in range(H):
        # Contrast varies vertically so different detail thresholds select different fractions
        amp = int(2000 + 18000 * (y / max(1, H - 1)))
        for x in range(W):
            if x < W // 2:
                v = 20000 + amp if (x // 4) % 2 == 0 else max(500, 20000 - amp)
            else:
                v = 20000
            raw[y * W + x] = v

    tags = []

    def tag(k, t, values):
        if t == 2:
            b = values.encode() + b'\0'
            n = len(b)
        elif t == 1:
            b = bytes(values)
            n = len(values)
        elif t in (3, 4):
            b = struct.pack('<' + ('H' if t == 3 else 'I') * len(values), *values)
            n = len(values)
        else:
            b = b''.join(struct.pack('<' + ('ii' if t == 10 else 'II'), a, c) for a, c in values)
            n = len(values)
        tags.append([k, t, n, b])

    for k, v in [(254, 0), (256, W), (257, H), (273, 0), (278, H), (279, len(raw) * 2), (50717, 65535)]:
        tag(k, 4, [v])
    for k, v in [(258, 16), (259, 1), (262, 32803), (274, 1), (277, 1), (284, 1), (50711, 1), (50778, 21)]:
        tag(k, 3, [v])
    tag(271, 2, 'Immage')
    tag(272, 2, 'Detail mask fixture')
    tag(50708, 2, 'Immage Detail Mask Fixture')
    tag(33421, 3, [2, 2])
    tag(33422, 1, [0, 1, 1, 2])
    tag(50706, 1, [1, 4, 0, 0])
    tag(50707, 1, [1, 1, 0, 0])
    tag(50710, 1, [0, 1, 2])
    tag(50714, 5, [(0, 1)])
    tag(50721, 10, [(1 if i in (0, 4, 8) else 0, 1) for i in range(9)])
    tag(50728, 5, [(1, 1)] * 3)
    tags.sort()
    offset = 8 + 2 + 12 * len(tags) + 4
    extra = bytearray()
    entries = []
    for k, t, n, b in tags:
        if len(b) > 4:
            field = struct.pack('<I', offset + len(extra))
            extra += b
            if len(extra) % 2:
                extra += b'\0'
        else:
            field = b.ljust(4, b'\0')
        entries.append([k, t, n, field])
    raw_offset = offset + len(extra)
    for e in entries:
        if e[0] == 273:
            e[3] = struct.pack('<I', raw_offset)
    return (b'II' + struct.pack('<HI', 42, 8) + struct.pack('<H', len(entries))
            + b''.join(struct.pack('<HHI', k, t, n) + b for k, t, n, b in entries)
            + struct.pack('<I', 0) + extra + raw.tobytes())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build', type=Path, default=ROOT / 'build')
    parser.add_argument('--raw', type=Path, default=None)
    args = parser.parse_args()
    build = args.build.resolve()

    with tempfile.TemporaryDirectory(prefix='immage-detail-mask-') as td:
        tmp = Path(td)
        if args.raw:
            photo = tmp / ('photo' + args.raw.suffix)
            photo.write_bytes(args.raw.read_bytes())
        else:
            photo = tmp / 'edges.dng'
            photo.write_bytes(make_dng())

        child = subprocess.Popen(
            [str(build / 'bin/darktable-engine'), '--core', '--configdir', str(tmp / 'config'),
             '--cachedir', str(tmp / 'cache'), '--datadir', str(build / 'share/darktable'),
             '--moduledir', str(build / 'lib/darktable'), '--disable-opencl', '--conf', 'opencl=false'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=(tmp / 'engine.log').open('w'),
            text=True, env=os.environ | {'XDG_DATA_HOME': str(tmp / 'data')})
        poll = selectors.DefaultSelector()
        poll.register(child.stdout, selectors.EVENT_READ)

        def ask(**req):
            child.stdin.write(json.dumps(req) + '\n')
            child.stdin.flush()
            assert poll.select(120), 'engine response timed out'
            return json.loads(child.stdout.readline())

        def read_map(op, gw, gh, **extra):
            out = tmp / 'mask.bin'
            t0 = time.perf_counter()
            r = ask(cmd='mask_map', op=op, width=gw, height=gh, out=str(out), **extra)
            dt_ms = (time.perf_counter() - t0) * 1000.0
            return r, (out.read_bytes() if r.get('ok') else b''), dt_ms

        try:
            r = ask(cmd='open', path=str(photo))
            assert r.get('ok'), r
            fw, fh = r['width'], r['height']
            gw = 160
            gh = max(1, round(gw * fh / fw))

            def set_sharpen(details, enabled=True):
                res = ask(cmd='set', op='sharpen', enabled=enabled,
                          params={'amount': 0.5, 'radius': 2.0, 'threshold': 0.5, 'blend.details': details})
                assert res.get('ok'), res

            set_sharpen(0.2)
            r20, m20, dt_first = read_map('sharpen', gw, gh)
            assert r20.get('ok'), r20
            assert len(m20) == gw * gh, (len(m20), gw * gh)

            set_sharpen(0.5)
            r50, m50, dt_hit1 = read_map('sharpen', gw, gh)
            assert r50.get('ok'), r50

            set_sharpen(0.8)
            r80, m80, dt_hit2 = read_map('sharpen', gw, gh)
            assert r80.get('ok'), r80

            mean20 = sum(m20) / len(m20)
            mean50 = sum(m50) / len(m50)
            mean80 = sum(m80) / len(m80)
            print(f'sharpen means: 0.2={mean20:.1f}, 0.5={mean50:.1f}, 0.8={mean80:.1f} '
                  f'(first={dt_first:.1f}ms, hits={dt_hit1:.1f}ms, {dt_hit2:.1f}ms)')
            assert mean20 > mean50 > mean80, f'expected monotonic decrease: {mean20}, {mean50}, {mean80}'

            if not args.raw:
                left = [m50[y * gw + x] for y in range(gh // 2, gh - 10) for x in range(10, gw // 2 - 10)]
                right = [m50[y * gw + x] for y in range(gh // 2, gh - 10) for x in range(gw // 2 + 10, gw - 10)]
                assert sum(left) / len(left) > 100, f'left edges too dark: {sum(left)/len(left):.1f}'
                assert sum(right) / len(right) < 30, f'right flat too bright: {sum(right)/len(right):.1f}'

            # Compare fast path (vscale=0) with exact darktable path (vscale > 0)
            set_sharpen(0.5)
            r_ref, m_ref, dt_ref = read_map('sharpen', gw, gh, scale=gw / fw, x=0, y=0)
            assert r_ref.get('ok'), r_ref
            mean_ref = sum(m_ref) / len(m_ref)
            mean_diff = abs(mean50 - mean_ref)
            print(f'fast vs exact mean at 0.5: fast={mean50:.1f}, exact={mean_ref:.1f}, diff={mean_diff:.1f} (exact={dt_ref:.1f}ms)')
            assert mean_diff < 15.0, f'fast path diverged from exact mask_map: {mean50} vs {mean_ref}'

            # Negative blend.details (flat areas white, edges black, as used by NR Detail)
            set_sharpen(-0.5)
            r_neg, m_neg, _ = read_map('sharpen', gw, gh)
            assert r_neg.get('ok'), r_neg
            if not args.raw:
                left_neg = [m_neg[y * gw + x] for y in range(gh // 2, gh - 10) for x in range(10, gw // 2 - 10)]
                right_neg = [m_neg[y * gw + x] for y in range(gh // 2, gh - 10) for x in range(gw // 2 + 10, gw - 10)]
                assert sum(right_neg) / len(right_neg) > 200, f'flat area should be white: {sum(right_neg)/len(right_neg):.1f}'
                assert sum(left_neg) / len(left_neg) < 150, f'edges should be dark: {sum(left_neg)/len(left_neg):.1f}'

            # Cache invalidation on crop: cropping to the right (flat) half must turn the mask dark
            if not args.raw:
                set_sharpen(0.5)
                rc = ask(cmd='set', op='crop', enabled=True,
                         params={'cx': 0.55, 'cy': 0.0, 'cw': 1.0, 'ch': 1.0})
                assert rc.get('ok'), rc
                r_crop, m_crop, _ = read_map('sharpen', gw, gh)
                assert r_crop.get('ok'), r_crop
                crop_mean = sum(m_crop) / len(m_crop)
                print(f'cropped flat-half mean: {crop_mean:.1f}')
                assert crop_mean < 30, f'crop did not invalidate detail mask cache: mean={crop_mean:.1f}'

            # blend.details == 0 -> no mask error
            set_sharpen(0.0)
            r0, _, _ = read_map('sharpen', gw, gh)
            assert not r0.get('ok'), f'expected error for details=0: {r0}'

            # Disabled module -> drives nothing that is on
            set_sharpen(0.5, enabled=False)
            roff, _, _ = read_map('sharpen', gw, gh)
            assert not roff.get('ok'), f'expected error for disabled module: {roff}'

            print('detail mask map checks passed; no GUI launched')
        finally:
            try:
                child.stdin.write('{"cmd":"quit"}\n')
                child.stdin.flush()
            except OSError:
                pass
            child.wait(timeout=15)


if __name__ == '__main__':
    main()
