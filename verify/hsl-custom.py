#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless check of Custom Picked Colors in HSL (global and per-mask):
sampling at hsl_in (including ucsHue), independent H/S/L adjustments,
uniformity via colorharmonizer + colorbalancergb contrast, range_map both
globally and intersected with a drawn mask, masked custom HSL readback /
rename / delete, XMP/history save & reopen round-trip, and bwMode toggle.
No GUI is launched."""
import argparse
import json
import math
import os
from pathlib import Path
import selectors
import struct
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent


def make_patch_tiff(width: int, height: int) -> bytes:
    """Build an uncompressed 8-bit RGB TIFF with four colored quadrants:
    TL = red, TR = green, BL = two-tone blue (for uniformity), BR = yellow."""
    pixels = bytearray(width * height * 3)
    hw, hh = width // 2, height // 2
    qb = width // 4
    for y in range(height):
        row = y * width * 3
        for x in range(width):
            if y < hh:
                if x < hw:
                    r, g, b = 200, 40, 40      # TL: red
                else:
                    r, g, b = 40, 190, 50      # TR: green
            else:
                if x < hw:
                    if x < qb:
                        r, g, b = 30, 115, 225  # BL-left: cyan-ish bright blue
                    else:
                        r, g, b = 85, 55, 170   # BL-right: violet-ish darker blue
                else:
                    r, g, b = 215, 190, 35     # BR: yellow
            i = row + x * 3
            pixels[i] = r
            pixels[i + 1] = g
            pixels[i + 2] = b
    # Minimal baseline RGB TIFF
    strip_off = 8 + 2 + 11 * 12 + 4 + 6
    entries = [
        (256, 4, 1, width),
        (257, 4, 1, height),
        (258, 3, 3, strip_off - 6),
        (259, 3, 1, 1),
        (262, 3, 1, 2),
        (273, 4, 1, strip_off),
        (277, 3, 1, 3),
        (278, 4, 1, height),
        (279, 4, 1, len(pixels)),
        (284, 3, 1, 1),
        (338, 3, 1, 0),
    ]
    header = struct.pack('<2sHIH', b'II', 42, 8, len(entries))
    ifd = b''.join(struct.pack('<HHII', tag, typ, cnt, val) for tag, typ, cnt, val in entries)
    return header + ifd + struct.pack('<IHHH', 0, 8, 8, 8) + bytes(pixels)


def rgb_at(buf: bytes, w: int, h: int, u: float, v: float) -> tuple[float, float, float]:
    """Average RGBA pixel (RGB 0..255) in a 5x5 neighborhood around (u, v)."""
    cx = min(max(int(u * w), 2), w - 3)
    cy = min(max(int(v * h), 2), h - 3)
    sr = sg = sb = 0.0
    n = 0
    for y in range(cy - 2, cy + 3):
        for x in range(cx - 2, cx + 3):
            i = (y * w + x) * 4
            sr += buf[i]
            sg += buf[i + 1]
            sb += buf[i + 2]
            n += 1
    return sr / n, sg / n, sb / n


def rgb_diff(a: tuple[float, float, float], b: tuple[float, float, float]) -> float:
    return math.sqrt(sum((x - y) ** 2 for x, y in zip(a, b)))


def rgb_hue_deg(rgb: tuple[float, float, float]) -> float:
    r, g, b = [c / 255.0 for c in rgb]
    mx, mn = max(r, g, b), min(r, g, b)
    d = mx - mn
    if d < 1e-6:
        return 0.0
    if mx == r:
        h = ((g - b) / d) % 6.0
    elif mx == g:
        h = (b - r) / d + 2.0
    else:
        h = (r - g) / d + 4.0
    return (h * 60.0) % 360.0


def hue_dist_deg(a: float, b: float) -> float:
    d = abs(a - b) % 360.0
    return min(d, 360.0 - d)


def rgb_luma(rgb: tuple[float, float, float]) -> float:
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='immage-hsl-custom-') as tmp:
        work = Path(tmp)
        photo = work / 'patches.tif'
        photo.write_bytes(make_patch_tiff(640, 480))
        other = work / 'other.tif'
        other.write_bytes(make_patch_tiff(320, 240))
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
            W, H = 320, 240

            def render(**options) -> bytes:
                request({'cmd': 'render', 'width': W, 'height': H, 'rgba': str(frame), **options})
                return frame.read_bytes()

            try:
                request({'cmd': 'open', 'path': str(photo)})
                base_frame = render()
                base_red = rgb_at(base_frame, W, H, 0.25, 0.25)
                base_green = rgb_at(base_frame, W, H, 0.75, 0.25)
                base_blue_l = rgb_at(base_frame, W, H, 0.125, 0.75)
                base_blue_r = rgb_at(base_frame, W, H, 0.375, 0.75)
                base_yellow_l = rgb_at(base_frame, W, H, 0.625, 0.75)
                base_yellow_r = rgb_at(base_frame, W, H, 0.875, 0.75)

                # 1. Sample with stage="hsl_in" returns valid hue, chroma, luminance, ucsHue
                s_red = request({'cmd': 'sample', 'x': 0.25, 'y': 0.25, 'stage': 'hsl_in', 'layer': 0})
                s_green = request({'cmd': 'sample', 'x': 0.75, 'y': 0.25, 'stage': 'hsl_in', 'layer': 1})
                s_blue = request({'cmd': 'sample', 'box': [0.05, 0.6, 0.45, 0.9], 'stage': 'hsl_in', 'layer': 2})
                s_yellow = request({'cmd': 'sample', 'x': 0.625, 'y': 0.75, 'stage': 'hsl_in', 'layer': 0})
                for name, s in [('red', s_red), ('green', s_green), ('blue', s_blue), ('yellow', s_yellow)]:
                    assert 0.0 <= s['hue'] <= 1.0, f'{name} hue: {s}'
                    assert 0.0 <= s['ucsHue'] <= 1.0, f'{name} ucsHue: {s}'
                    assert s['chroma'] > 0.01, f'{name} chroma: {s}'
                    assert s['luminance'] > 0.0, f'{name} luminance: {s}'

                # 2. Global custom HSL: pick 2 colors (red & green), adjust H/S/L
                red_color = {
                    'id': 1,
                    'ucsHue': s_red['ucsHue'],
                    'fulcrum': s_red['luminance'],
                    'hue': 80.0,
                    'saturation': -40.0,
                    'lightness': 35.0,
                    'uniformity': 0.0,
                    'hidden': False,
                    'range': {'type': 'color', 'hue': s_red['hue'], 'width': 0.05, 'feather': 0.04,
                              'chroma': s_red['chroma'] * 0.5},
                }
                green_color = {
                    'id': 2,
                    'ucsHue': s_green['ucsHue'],
                    'fulcrum': s_green['luminance'],
                    'hue': -70.0,
                    'saturation': 30.0,
                    'lightness': -30.0,
                    'uniformity': 0.0,
                    'hidden': False,
                    'range': {'type': 'color', 'hue': s_green['hue'], 'width': 0.05, 'feather': 0.04,
                              'chroma': s_green['chroma'] * 0.5},
                }
                res = request({'cmd': 'hsl_custom', 'mask': None, 'colors': [red_color, green_color]})
                assert len(res['colors']) == 2, res

                # Check ownership is "hsl" and no colorharmonizer exists at uniformity=0
                insts = request({'cmd': 'instances'})['instances']
                hsl_cb = [i for i in insts if i['op'] == 'colorbalancergb' and i.get('owner') == 'hsl']
                hsl_ch = [i for i in insts if i['op'] == 'colorharmonizer' and i.get('owner') == 'hsl']
                assert len(hsl_cb) == 2, f'expected 2 hsl colorbalancergb instances: {hsl_cb}'
                assert len(hsl_ch) == 0, f'colorharmonizer must not be active at uniformity=0: {hsl_ch}'

                global_frame = render()
                assert rgb_diff(rgb_at(global_frame, W, H, 0.25, 0.25), base_red) > 15.0, 'red must shift'
                assert rgb_diff(rgb_at(global_frame, W, H, 0.75, 0.25), base_green) > 15.0, 'green must shift'
                assert rgb_diff(rgb_at(global_frame, W, H, 0.625, 0.75), base_yellow_l) < 1.5, 'yellow must stay unchanged'

                # 3. Uniformity (> 0): colorharmonizer + colorbalancergb contrast reduce hue & luma spread
                blue_color = {
                    'id': 3,
                    'ucsHue': s_blue['ucsHue'],
                    'fulcrum': s_blue['luminance'],
                    'hue': 0.0,
                    'saturation': 0.0,
                    'lightness': 0.0,
                    'uniformity': 90.0,
                    'hidden': False,
                    'range': {'type': 'color', 'hue': s_blue['hue'], 'width': 0.12, 'feather': 0.05,
                              'chroma': 0.01},
                }
                request({'cmd': 'hsl_custom', 'mask': None, 'colors': [red_color, green_color, blue_color]})
                insts = request({'cmd': 'instances'})['instances']
                hsl_ch = [i for i in insts if i['op'] == 'colorharmonizer' and i.get('owner') == 'hsl']
                assert len(hsl_ch) == 1 and hsl_ch[0]['enabled'], f'expected 1 enabled colorharmonizer: {hsl_ch}'

                unif_frame = render()
                unif_bl = rgb_at(unif_frame, W, H, 0.125, 0.75)
                unif_br = rgb_at(unif_frame, W, H, 0.375, 0.75)
                base_hue_spread = hue_dist_deg(rgb_hue_deg(base_blue_l), rgb_hue_deg(base_blue_r))
                unif_hue_spread = hue_dist_deg(rgb_hue_deg(unif_bl), rgb_hue_deg(unif_br))
                base_luma_spread = abs(rgb_luma(base_blue_l) - rgb_luma(base_blue_r))
                unif_luma_spread = abs(rgb_luma(unif_bl) - rgb_luma(unif_br))
                assert unif_hue_spread < base_hue_spread * 0.6, (
                    f'uniformity must reduce hue spread: {base_hue_spread:.1f} -> {unif_hue_spread:.1f}')
                assert unif_luma_spread < base_luma_spread * 0.9, (
                    f'uniformity must reduce luma spread: {base_luma_spread:.1f} -> {unif_luma_spread:.1f}')

                # Turning uniformity back to 0 disables/removes colorharmonizer
                blue_zero = dict(blue_color, uniformity=0.0)
                request({'cmd': 'hsl_custom', 'mask': None, 'colors': [red_color, green_color, blue_zero]})
                insts = request({'cmd': 'instances'})['instances']
                hsl_ch = [i for i in insts if i['op'] == 'colorharmonizer' and i.get('owner') == 'hsl']
                assert len(hsl_ch) == 0, f'colorharmonizer must be retired at uniformity=0: {hsl_ch}'

                # Restore uniformity on slot 3 for round-trip test later
                request({'cmd': 'hsl_custom', 'mask': None, 'colors': [red_color, green_color, blue_color]})

                # 4. range_map with stage="hsl_in" (global and intersected with a drawn mask)
                rm_global_path = work / 'rm_global.bin'
                rw, rh = 64, 48
                request({'cmd': 'range_map', 'stage': 'hsl_in', 'layer': 0, 'width': rw, 'height': rh,
                         'ranges': [red_color['range']], 'out': str(rm_global_path)})
                rm_global = rm_global_path.read_bytes()
                assert len(rm_global) == rw * rh
                assert rm_global[int(0.25 * rh) * rw + int(0.25 * rw)] > 200, 'global range_map must select red'
                assert rm_global[int(0.25 * rh) * rw + int(0.75 * rw)] < 20, 'global range_map must exclude green'

                # Create a drawn ellipse mask covering only the left part of the yellow quadrant
                request({'cmd': 'mask', 'name': 'YellowSpot', 'shapes': [
                    {'type': 'ellipse', 'x': 0.625, 'y': 0.75, 'rx': 0.10, 'ry': 0.10, 'feather': 0.1}
                ]})
                rm_masked_path = work / 'rm_masked.bin'
                request({'cmd': 'range_map', 'stage': 'hsl_in', 'mask': 'YellowSpot', 'layer': 0,
                         'width': rw, 'height': rh, 'ranges': [
                             {'type': 'color', 'hue': s_yellow['hue'], 'width': 0.05, 'feather': 0.04,
                              'chroma': s_yellow['chroma'] * 0.5}],
                         'out': str(rm_masked_path)})
                rm_masked = rm_masked_path.read_bytes()
                assert rm_masked[int(0.75 * rh) * rw + int(0.625 * rw)] > 200, (
                    'masked range_map must select yellow inside mask')
                assert rm_masked[int(0.75 * rh) * rw + int(0.875 * rw)] < 20, (
                    'masked range_map must exclude yellow outside mask')
                assert rm_masked[int(0.25 * rh) * rw + int(0.25 * rw)] < 20, (
                    'masked range_map must exclude red outside mask')

                # 5. Masked custom HSL: add custom color on YellowSpot
                yellow_color = {
                    'id': 1,
                    'ucsHue': s_yellow['ucsHue'],
                    'fulcrum': s_yellow['luminance'],
                    'hue': -90.0,
                    'saturation': 25.0,
                    'lightness': -25.0,
                    'uniformity': 0.0,
                    'hidden': False,
                    'range': {'type': 'color', 'hue': s_yellow['hue'], 'width': 0.05, 'feather': 0.04,
                              'chroma': s_yellow['chroma'] * 0.5},
                }
                mres = request({'cmd': 'hsl_custom', 'mask': 'YellowSpot', 'colors': [yellow_color]})
                assert len(mres['colors']) == 1, mres

                masked_frame = render()
                assert rgb_diff(rgb_at(masked_frame, W, H, 0.625, 0.75), base_yellow_l) > 15.0, (
                    'yellow inside mask must shift')
                assert rgb_diff(rgb_at(masked_frame, W, H, 0.875, 0.75), base_yellow_r) < 1.5, (
                    'yellow outside mask must NOT shift')

                # Verify masks readback includes customHsl and does not list #hsl1 as extra
                mlist = request({'cmd': 'masks'})['masks']
                ys = [m for m in mlist if m['name'] == 'YellowSpot']
                assert len(ys) == 1, mlist
                assert len(ys[0]['customHsl']) == 1, ys[0]
                assert abs(ys[0]['customHsl'][0]['hue'] - (-90.0)) < 0.5, ys[0]['customHsl']
                assert not any('hsl' in k for k in ys[0]['instances'].keys()), (
                    f'hsl instance leaked into mask.instances: {ys[0]["instances"]}')

                # 6. Save, close (open other), reopen original: verify full round-trip
                request({'cmd': 'save'})
                request({'cmd': 'open', 'path': str(other)})
                request({'cmd': 'open', 'path': str(photo)})

                reopened_global = request({'cmd': 'hsl_custom', 'mask': None})['colors']
                assert len(reopened_global) == 3, reopened_global
                assert abs(reopened_global[0]['hue'] - 80.0) < 0.5, reopened_global[0]
                assert abs(reopened_global[1]['saturation'] - 30.0) < 0.5, reopened_global[1]
                assert abs(reopened_global[2]['uniformity'] - 90.0) < 1.0, reopened_global[2]
                assert reopened_global[0]['range'] and reopened_global[0]['range']['type'] == 'color', reopened_global[0]

                reopened_masks = request({'cmd': 'masks'})['masks']
                ys2 = [m for m in reopened_masks if m['name'] == 'YellowSpot']
                assert len(ys2) == 1 and len(ys2[0]['customHsl']) == 1, reopened_masks
                assert abs(ys2[0]['customHsl'][0]['hue'] - (-90.0)) < 0.5, ys2[0]['customHsl']

                reopened_frame = render()
                assert rgb_diff(rgb_at(reopened_frame, W, H, 0.25, 0.25),
                                rgb_at(masked_frame, W, H, 0.25, 0.25)) < 1.0, 'reopened red must match'
                assert rgb_diff(rgb_at(reopened_frame, W, H, 0.625, 0.75),
                                rgb_at(masked_frame, W, H, 0.625, 0.75)) < 1.0, 'reopened masked yellow must match'

                # 5b. mask_rename preserves customHsl, mask_delete cleans up <mask>#hsl<k>
                request({'cmd': 'mask_rename', 'name': 'YellowSpot', 'to': 'RenamedSpot'})
                rm_list = request({'cmd': 'masks'})['masks']
                rs = [m for m in rm_list if m['name'] == 'RenamedSpot']
                assert len(rs) == 1 and len(rs[0]['customHsl']) == 1, rm_list
                assert abs(rs[0]['customHsl'][0]['hue'] - (-90.0)) < 0.5, rs[0]['customHsl']

                request({'cmd': 'mask_delete', 'name': 'RenamedSpot'})
                after_del_frame = render()
                assert rgb_diff(rgb_at(after_del_frame, W, H, 0.625, 0.75), base_yellow_l) < 1.5, (
                    'deleting mask must revert masked yellow')
                insts_after_del = request({'cmd': 'instances'})['instances']
                assert not any('RenamedSpot#hsl' in i.get('multi_name', '') for i in insts_after_del), (
                    f'deleted mask hsl instance remained: {insts_after_del}')

                # 7. bwMode: true disables global custom HSL, bwMode: false restores them
                request({'cmd': 'hsl_custom', 'mask': None, 'bwMode': True})
                bw_off_frame = render()
                assert rgb_diff(rgb_at(bw_off_frame, W, H, 0.25, 0.25), base_red) < 1.5, (
                    'bwMode=true must disable global custom HSL red')
                assert rgb_diff(rgb_at(bw_off_frame, W, H, 0.75, 0.25), base_green) < 1.5, (
                    'bwMode=true must disable global custom HSL green')

                request({'cmd': 'hsl_custom', 'mask': None, 'bwMode': False})
                bw_on_frame = render()
                assert rgb_diff(rgb_at(bw_on_frame, W, H, 0.25, 0.25),
                                rgb_at(after_del_frame, W, H, 0.25, 0.25)) < 1.0, (
                    'bwMode=false must restore global custom HSL red')
                assert rgb_diff(rgb_at(bw_on_frame, W, H, 0.75, 0.25),
                                rgb_at(after_del_frame, W, H, 0.75, 0.25)) < 1.0, (
                    'bwMode=false must restore global custom HSL green')

                request({'cmd': 'quit'})
                child.wait(timeout=15)
                assert child.returncode == 0
                print('Custom HSL headless verification passed; no GUI launched')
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
