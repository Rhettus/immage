#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless real-engine geometry gate for generative Apply on real JPEG fixtures.

Exercises the generative-removal Apply path (lama_apply) on disposable copies
of a real camera JPEG whose EXIF orientation is set to 6 and 8 with exiv2,
under explicit flip, crop and rotation edits. The Apply baseline does not
support TIFF, so every fixture is a real JPEG; no synthetic TIFF is used as
an Apply source.

WHAT IS VERIFIED, per (EXIF orientation x edit) case
  - The engine's own points command maps a mask landmark between shown and
    native coordinates; processed dimensions are never assumed to equal
    sensor dimensions (open reports both; they differ under crop/rotation).
  - A small real nonzero-mask preview (lama_remove) and Apply (lama_apply)
    run with separate export_hold/export_release pairs.
  - Apply returns ok, the derivative exists, and the source bytes are
    unchanged (sha256 before/after).
  - The derivative reopens; pipe orientation and the EXIF orientation tag
    are preserved (exiv2 readback); embedded ICC bytes are preserved when
    the source carries a profile; saved history items match the source.
  - The mask landmark maps to the same native location on the source and on
    the reopened derivative (geometry inherited unchanged).
  - Rendered at one fixed output size, source vs derivative pixels inside
    the conservative mask region (the shown-space bbox plus the engine's
    two-cell feather and a 5% reprojection/tile margin) change,
    and pixels outside it stay within a pre-declared JPEG quantization
    tolerance (--jpeg-tolerance, default 12/255 per channel, covering the
    q95 re-encode of untouched native pixels).
  - Preview (lama_remove at max_edge) and the Apply derivative exported as
    display sRGB at the same output size agree OUTSIDE the conservative mask
    within --preview-tolerance (default 24/255). Inside-mask max/mean/p99
    differences are recorded separately for reduced-resolution inference;
    they are not hidden by the outside-mask gate.

WHAT IS NOT VERIFIED
  - RAW/DNG Apply geometry (this gate is JPEG-only; see
    verify/lama-apply-raw-geometry.py for transformed RAW identity/no-op/
    masked checks and verify/lama-apply-engine.py for complete-grid CFA).
  - Bit-identical JPEG output (the derivative is a q95 re-encode).
  - Lens/ashift/liquify warps beyond a single rotation; those need their
    own fixtures.

USAGE
  python3 -I verify/lama-apply-geometry.py [--engine build/bin/darktable-engine]
      [--jpeg /path/to/file.jpg] [--models build/ai-models]
      [--keep /path/to/artifacts] [--mask /path/to/mask.json]
      [--jpeg-tolerance N] [--preview-tolerance N] [--render-edge PX]
      [--preview-edge PX] [--require-exif] [--cases orient6,orient8,flip,crop,rot,croprot]

  --jpeg defaults to app/sample/stairs-to-mountain.jpg in this repo, then
  /home/siftu/Pictures/stairs-to-mountain.jpg. --mask is a JSON file
  {"gray": <base64>, "width": W, "height": H} with a small nonzero region;
  the default is a 16x16 mask with a centered 4x4 nonzero block. Fixtures
  are always disposable copies; the original is never modified.

  Artifacts are kept on failure (or always with --keep). The engine is
  always quit/killed in a finally block. No GUI is launched.

  Exit code 0 = all checks passed; 1 = at least one FAIL; 2 = driver error
  (fixture missing, engine won't start, exiv2 missing).
"""
import argparse
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
background = __import__('background-priority')
engine_session = __import__('engine_session')
export_output = __import__('export-output')
lama_apply_engine = __import__('lama-apply-engine')
ROOT = background.ROOT

DEFAULT_JPEG_REPO = ROOT / 'app/sample/stairs-to-mountain.jpg'
DEFAULT_JPEG_HOME = Path('/home/siftu/Pictures/stairs-to-mountain.jpg')

FAILURES = []


def check(ok, what, detail=''):
    print(('PASS ' if ok else 'FAIL ') + what + (f': {detail}' if detail and not ok else ''))
    if not ok:
        FAILURES.append(what)
    return ok


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def default_mask(w=16, h=16, bw=4, bh=4):
    """A small mask with a centered nonzero block, in shown-image coords."""
    gray = bytearray(w * h)
    x0, y0 = (w - bw) // 2, (h - bh) // 2
    for y in range(y0, y0 + bh):
        for x in range(x0, x0 + bw):
            gray[y * w + x] = 255
    return {'gray': base64.b64encode(bytes(gray)).decode(), 'width': w, 'height': h}


def mask_nonzero_bbox(mask):
    """(min_x, min_y, max_x, max_y) inclusive pixel bbox of nonzero mask cells."""
    gray = base64.b64decode(mask['gray'])
    mw, mh = mask['width'], mask['height']
    nz = [i for i, v in enumerate(gray) if v]
    if not nz:
        return None
    xs = [i % mw for i in nz]
    ys = [i // mw for i in nz]
    return min(xs), min(ys), max(xs), max(ys)


def mask_center_shown(mask):
    """The mask's nonzero bbox center as (x, y) in shown-image 0-1 coordinates."""
    bbox = mask_nonzero_bbox(mask)
    if bbox is None:
        return 0.5, 0.5
    mw, mh = mask['width'], mask['height']
    x0, y0, x1, y1 = bbox
    return (x0 + x1 + 1) / 2.0 / mw, (y0 + y1 + 1) / 2.0 / mh


def mask_bbox_shown(mask):
    """The mask's nonzero bbox as (x0, y0, x1, y1) in shown-image 0-1 coordinates."""
    bbox = mask_nonzero_bbox(mask)
    if bbox is None:
        return 0.0, 0.0, 1.0, 1.0
    mw, mh = mask['width'], mask['height']
    x0, y0, x1, y1 = bbox
    return x0 / mw, y0 / mh, (x1 + 1) / mw, (y1 + 1) / mh


def set_exif_orientation(path, orientation):
    """Set Exif.Image.Orientation on a disposable copy with exiv2."""
    tool = shutil.which('exiv2')
    if not tool:
        raise RuntimeError('exiv2 is required to set fixture orientation')
    result = subprocess.run([tool, '-M', f'set Exif.Image.Orientation {orientation}',
                             str(path)], capture_output=True, text=True, timeout=60)
    if result.returncode != 0:
        raise RuntimeError(f'exiv2 failed on {path}: {result.stderr[-300:]}')


def read_exif_orientation(path):
    """The EXIF orientation tag value, or None when absent/unreadable."""
    tool = shutil.which('exiv2')
    if not tool:
        return None
    result = subprocess.run([tool, '-g', 'Exif.Image.Orientation', '-Pv', str(path)],
                            capture_output=True, text=True, timeout=60)
    if result.returncode != 0:
        return None
    text = result.stdout.strip()
    return int(text) if text else None


def read_rgba(path):
    """Raw RGBA bytes written by the engine's render command."""
    return Path(path).read_bytes()


def rgba_max_diff_outside(a, b, width, height, rx0, ry0, rx1, ry1):
    """Max per-channel diff between two RGBA buffers outside [rx0,rx1)x[ry0,ry1)."""
    max_diff = 0
    for y in range(height):
        row = y * width * 4
        in_y = ry0 <= y < ry1
        for x in range(width):
            if in_y and rx0 <= x < rx1:
                continue
            i = row + x * 4
            d = max(abs(a[i + c] - b[i + c]) for c in range(4))
            if d > max_diff:
                max_diff = d
    return max_diff


def rgba_max_diff_inside(a, b, width, height, rx0, ry0, rx1, ry1):
    """(max_diff, changed_count) inside [rx0,rx1)x[ry0,ry1) of two RGBA buffers."""
    max_diff = 0
    changed = 0
    for y in range(max(0, ry0), min(ry1, height)):
        row = y * width * 4
        for x in range(max(0, rx0), min(rx1, width)):
            i = row + x * 4
            d = max(abs(a[i + c] - b[i + c]) for c in range(4))
            if d > max_diff:
                max_diff = d
            if d > 2:
                changed += 1
    return max_diff, changed


def rgb_diff_metrics(a, b, width, height, rx0, ry0, rx1, ry1, inside):
    """(max, mean, p99) per-channel absolute RGB differences in a region."""
    samples = []
    for y in range(height):
        in_y = ry0 <= y < ry1
        for x in range(width):
            if (in_y and rx0 <= x < rx1) != inside:
                continue
            i = (y * width + x) * 3
            for c in range(3):
                samples.append(abs(a[i + c] - b[i + c]))
    if not samples:
        return 0, 0.0, 0
    samples.sort()
    return (samples[-1], sum(samples) / len(samples),
            samples[min(len(samples) - 1, int(0.99 * len(samples)))])


# ---------------------------------------------------------------- geometry cases
# Each case is (name, exif_orientation, edits) where edits is a list of
# engine `set` requests applied after open. Flip orientation values follow
# darktable's dt_image_orientation_t: 0 none, 1 flip Y, 2 flip X, 3 rot180,
# 4 transpose, 5 rot CW 90, 6 rot CCW 90, 7 transverse; -1 is auto (EXIF).
FLIP_ROT_CW = 5   # ORIENTATION_ROTATE_CW_90_DEG = FLIP_Y | SWAP_XY
FLIP_ROT_CCW = 6  # ORIENTATION_ROTATE_CCW_90_DEG = FLIP_X | SWAP_XY

CROP_PARAMS = {'cx': 0.1, 'cy': 0.15, 'cw': 0.8, 'ch': 0.7}

CASES = {
    'orient6': (6, []),
    'orient8': (8, []),
    'orient6-flip': (6, [{'op': 'flip', 'enabled': True, 'params': {'orientation': FLIP_ROT_CW}}]),
    'orient8-flip': (8, [{'op': 'flip', 'enabled': True, 'params': {'orientation': FLIP_ROT_CCW}}]),
    'orient6-crop': (6, [{'op': 'crop', 'enabled': True, 'params': CROP_PARAMS}]),
    'orient8-crop': (8, [{'op': 'crop', 'enabled': True, 'params': CROP_PARAMS}]),
    'orient6-rot': (6, [{'op': 'ashift', 'enabled': True,
                         'params': {'rotation': 7.5, 'lensshift_v': 0.0,
                                    'lensshift_h': 0.0, 'shear': 0.0}}]),
    'orient8-rot': (8, [{'op': 'ashift', 'enabled': True,
                         'params': {'rotation': -7.5, 'lensshift_v': 0.0,
                                    'lensshift_h': 0.0, 'shear': 0.0}}]),
    'orient6-croprot': (6, [{'op': 'crop', 'enabled': True, 'params': CROP_PARAMS},
                            {'op': 'ashift', 'enabled': True,
                             'params': {'rotation': 5.0, 'lensshift_v': 0.0,
                                        'lensshift_h': 0.0, 'shear': 0.0}}]),
    'orient8-croprot': (8, [{'op': 'crop', 'enabled': True, 'params': CROP_PARAMS},
                            {'op': 'ashift', 'enabled': True,
                             'params': {'rotation': -5.0, 'lensshift_v': 0.0,
                                        'lensshift_h': 0.0, 'shear': 0.0}}]),
}


class GeometryDriver:
    """One engine session running the geometry cases."""

    def __init__(self, engine, work, args):
        self.e = engine
        self.work = work
        self.args = args
        self.job = 9100
        self.progress_lines = []

    def wait_final(self, tag, timeout=300):
        """Read until the reply with this tag has 'ok' and no 'progress'."""
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            self.progress_lines.extend(self.e.drain_progress())
            if tag in self.e.tagged:
                _, reply = self.e.tagged[tag]
                if 'progress' not in reply and 'ok' in reply:
                    del self.e.tagged[tag]
                    return reply
                if 'progress' in reply:
                    del self.e.tagged[tag]
            reply = self.e.pump(0.5)
            if reply is not None:
                continue
            if not self.e.alive():
                raise engine_session.EngineDied(self.e.exit_text())
        raise TimeoutError(f'tag {tag}: no final reply within {timeout}s')

    def points(self, pts, to):
        """Map 0-1 points between native ('input') and shown ('shown') space.

        to='shown' forward-transforms native->shown; to='input' backtransforms
        shown->native. Both use the open image's current geometry pipe.
        """
        flat = [c for p in pts for c in p]
        reply = self.e.ok({'cmd': 'points', 'points': flat, 'to': to}, 60)
        out = reply['points']
        return [(out[2 * i], out[2 * i + 1]) for i in range(len(out) // 2)]

    def render_rgba(self, path, edge):
        """Render the open image fitted within edge x edge; return (reply, bytes)."""
        reply = self.e.ok({'cmd': 'render', 'width': edge, 'height': edge,
                           'rgba': str(path)}, 300)
        return reply, read_rgba(path)

    def export_rgb(self, imgid, path, edge):
        """Export display sRGB PNG and decode to packed RGB for preview comparison."""
        self.e.ok({'cmd': 'export', 'imgid': imgid, 'out': str(path),
                   'format': 'png', 'bpp': 8, 'color_space': 'srgb',
                   'long_edge': edge}, 300)
        facts = export_output.facts(path)
        result = subprocess.run(['magick', str(path), '-depth', '8', 'rgb:-'],
                                capture_output=True, timeout=120)
        if result.returncode != 0 or not facts:
            raise RuntimeError(f'cannot decode sRGB export {path}: '
                               f'{result.stderr.decode(errors="replace")[-300:]}')
        return facts[:2], result.stdout

    def run_case(self, name, exif_orientation, edits, source_jpeg, mask):
        """Run one geometry case end to end. Returns True on success."""
        e = self.e
        args = self.args
        prefix = name
        failures_before = len(FAILURES)
        print(f'\n=== {prefix}: EXIF orientation {exif_orientation}, '
              f'{len(edits)} edit(s) ===')

        # -- disposable fixture copy with the requested EXIF orientation
        photos = self.work / 'photos'
        photos.mkdir(parents=True, exist_ok=True)
        fixture = photos / f'{prefix}.jpg'
        shutil.copy2(source_jpeg, fixture)
        set_exif_orientation(fixture, exif_orientation)
        src_hash = sha256_file(fixture)

        # -- open, record native vs processed dimensions (they differ under
        #    crop/rotation; never assume processed == sensor)
        opened = e.ok({'cmd': 'open', 'path': str(fixture)}, 120)
        imgid = opened['imgid']
        sw, sh = opened.get('sensor_width', opened['width']), opened.get('sensor_height', opened['height'])
        pipe_orient = opened.get('orientation')
        print(f'  imgid={imgid} processed={opened["width"]}x{opened["height"]} '
              f'sensor={sw}x{sh} orientation={pipe_orient} '
              f'raw={opened.get("raw")} ldr={opened.get("ldr")}')
        check(opened.get('ldr') is True and opened.get('raw') is False,
              f'{prefix}: fixture opens as JPEG LDR',
              f'raw={opened.get("raw")} ldr={opened.get("ldr")}')

        # -- apply the case's geometry edits, then save and reopen so the
        #    processed dimensions reflect the edits
        for edit in edits:
            e.ok({'cmd': 'set', **edit}, 60)
        if edits:
            e.ok({'cmd': 'save'}, 60)
            reopened = e.ok({'cmd': 'open', 'path': str(fixture)}, 120)
            imgid = reopened['imgid']
            print(f'  after edits: imgid={imgid} '
                  f'processed={reopened["width"]}x{reopened["height"]}')

        # -- source history for later comparison
        src_history = lama_apply_engine.history_signature(
            e.ok({'cmd': 'history', 'saved': True}, 60).get('items', []))

        # -- mask landmark: shown -> native -> shown round trip on the source.
        #    Uses the engine's own points mapping, not assumed dimensions.
        cx, cy = mask_center_shown(mask)
        native = self.points([(cx, cy)], to='input')[0]
        back = self.points([native], to='shown')[0]
        roundtrip_err = max(abs(back[0] - cx), abs(back[1] - cy))
        check(roundtrip_err < 0.01,
              f'{prefix}: mask landmark shown->native->shown round trip',
              f'shown=({cx:.4f},{cy:.4f}) native=({native[0]:.4f},{native[1]:.4f}) '
              f'back=({back[0]:.4f},{back[1]:.4f}) err={roundtrip_err:.5f}')
        print(f'  landmark shown=({cx:.4f},{cy:.4f}) native=({native[0]:.4f},{native[1]:.4f})')

        # -- baseline render of the source at the comparison output size.
        #    The source stays open through preview and Apply (both operate
        #    on hold snapshots), so this render remains valid for comparison.
        base_reply, src_rgba = self.render_rgba(self.work / f'{prefix}-source.rgba',
                                                args.render_edge)
        out_w, out_h = base_reply['width'], base_reply['height']
        print(f'  baseline render {out_w}x{out_h} '
              f'(full {base_reply["full_width"]}x{base_reply["full_height"]})')

        # -- preview with its own hold
        self.job += 1
        job = self.job
        e.ok({'cmd': 'export_hold', 'job': job, 'imgids': [imgid]}, 60)
        preview_ok = False
        preview_rgb = preview_w = preview_h = None
        try:
            tag = e.tagged_send_raw({'cmd': 'lama_remove', 'job': job, 'imgid': imgid,
                                     'rects': [], 'max_edge': args.preview_edge,
                                     'mask': mask})
            final = self.wait_final(tag, 600)
            preview_ok = final.get('ok') is True
            check(preview_ok, f'{prefix}: preview lama_remove ok', str(final)[:300])
            if preview_ok:
                preview_rgb = base64.b64decode(final['rgb'])
                preview_w, preview_h = final['w'], final['h']
                preview_path = self.work / f'{prefix}-preview.ppm'
                preview_path.write_bytes(f'P6\n{preview_w} {preview_h}\n255\n'.encode()
                                         + preview_rgb)
                check(final.get('infer_ms', 0) > 0 and final.get('tiles', 0) > 0,
                      f'{prefix}: preview ran real inference',
                      f'infer_ms={final.get("infer_ms")} tiles={final.get("tiles")}')
                print(f'  preview {preview_w}x{preview_h} '
                      f'infer_ms={final.get("infer_ms"):.0f} tiles={final.get("tiles")}')
        finally:
            try:
                rel = e.tagged_send_raw({'cmd': 'export_release', 'job': job})
                self.wait_final(rel, 60)
            except Exception:
                pass
        if not preview_ok:
            return False

        # -- Apply with a separate hold
        self.job += 1
        job = self.job
        target = fixture.parent / f'{fixture.stem}-removed.jpg'
        h = lama_apply_engine.remove_hash(target)
        reservation = fixture.parent / f'.immage-remove-{h}.reserve'
        temp = fixture.parent / f'.immage-remove-{h}-{job}.part'
        try:
            fd = os.open(str(reservation), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
        except FileExistsError:
            check(False, f'{prefix}: reservation already exists', str(reservation))
            return False

        apply_ok = False
        try:
            e.ok({'cmd': 'export_hold', 'job': job, 'imgids': [imgid]}, 60)
            tag = e.tagged_send_raw({
                'cmd': 'lama_apply', 'job': job, 'imgid': imgid,
                'mask': mask, 'out': str(temp), 'target': str(target),
                'reservation': str(reservation), 'request': 1,
            })
            final = self.wait_final(tag, 900)
            rel = e.tagged_send_raw({'cmd': 'export_release', 'job': job})
            self.wait_final(rel, 60)

            apply_ok = final.get('ok') is True
            check(apply_ok, f'{prefix}: lama_apply ok', str(final)[:300])
            if not apply_ok:
                print(f'  error: {final.get("error", "?")}')
                return False
            check(final.get('path') == str(target), f'{prefix}: path == target',
                  f'{final.get("path")} != {target}')
            check(final.get('stale') is False, f'{prefix}: stale == false',
                  str(final.get('stale')))
            check(final.get('snapshot_hash') == final.get('current_hash'),
                  f'{prefix}: snapshot_hash == current_hash')
            dst_imgid = final.get('image', {}).get('imgid', 0)
            check(isinstance(dst_imgid, int) and dst_imgid > 0,
                  f'{prefix}: derivative imgid valid', str(dst_imgid))
            check(final.get('infer_ms', 0) > 0,
                  f'{prefix}: Apply ran real inference', str(final.get('infer_ms')))
        finally:
            try:
                if e.alive():
                    rel = e.tagged_send_raw({'cmd': 'export_release', 'job': job})
                    self.wait_final(rel, 30)
            except Exception:
                pass
            if reservation.exists() and not target.exists():
                try:
                    reservation.unlink()
                except OSError:
                    pass
        if not apply_ok:
            return False

        # -- file-system assertions
        check(sha256_file(fixture) == src_hash, f'{prefix}: source bytes unchanged')
        check(not reservation.exists(), f'{prefix}: reservation gone')
        check(target.exists(), f'{prefix}: target exists', str(target))
        check(Path(str(target) + '.xmp').exists(), f'{prefix}: target .xmp exists')
        check(not temp.exists(), f'{prefix}: temp consumed')

        # -- reopen the derivative; orientation and history must survive
        dst_opened = e.ok({'cmd': 'open', 'path': str(target)}, 120)
        check(dst_opened.get('orientation') == pipe_orient,
              f'{prefix}: pipe orientation preserved',
              f'{pipe_orient} != {dst_opened.get("orientation")}')
        src_exif = read_exif_orientation(fixture)
        dst_exif = read_exif_orientation(target)
        if src_exif is not None or args.require_exif:
            check(src_exif == dst_exif == exif_orientation,
                  f'{prefix}: EXIF orientation tag preserved',
                  f'source={src_exif} derivative={dst_exif} expected={exif_orientation}')
        # Embedded ICC bytes must survive the JPEG Apply (the design writes
        # them back from a separate decompress handle via embed_profile).
        src_icc = export_output.icc_of(fixture)
        dst_icc = export_output.icc_of(target)
        if src_icc is not None:
            check(dst_icc == src_icc,
                  f'{prefix}: embedded ICC bytes preserved',
                  f'source {len(src_icc)}B/{hashlib.sha256(src_icc).hexdigest()[:16]} '
                  f'derivative {len(dst_icc) if dst_icc else None}B/'
                  f'{hashlib.sha256(dst_icc).hexdigest()[:16] if dst_icc else None}')
        else:
            print(f'SKIP {prefix}: source JPEG has no embedded ICC profile')
        dst_history = lama_apply_engine.history_signature(
            e.ok({'cmd': 'history', 'saved': True}, 60).get('items', []))
        check(dst_history == src_history,
              f'{prefix}: saved history preserved ({len(src_history)} items)')

        # -- the same shown landmark must map to the same native point on
        #    the derivative (geometry inherited unchanged). Native coords
        #    are 0-1 of the stored grid; allow 2 px of full-res slack per
        #    the design's landmark tolerance.
        dst_native = self.points([(cx, cy)], to='input')[0]
        landmark_err = max(abs(dst_native[0] - native[0]), abs(dst_native[1] - native[1]))
        slack = 2.0 / max(sw, sh)
        check(landmark_err <= slack,
              f'{prefix}: mask landmark maps to same native point on derivative',
              f'source native=({native[0]:.5f},{native[1]:.5f}) '
              f'derivative native=({dst_native[0]:.5f},{dst_native[1]:.5f}) '
              f'err={landmark_err:.6f} slack={slack:.6f}')

        # -- render the derivative at the same output size and compare.
        #    The render output is the shown image at the render scale, so
        #    the mask's shown-space bbox maps to render pixels by simple
        #    multiplication; the conservative margin covers the engine's
        #    two-cell feather plus reprojection resampling and tile bounds.
        dst_reply, dst_rgba = self.render_rgba(self.work / f'{prefix}-derivative.rgba',
                                               args.render_edge)
        check((dst_reply['width'], dst_reply['height']) == (out_w, out_h),
              f'{prefix}: derivative renders at the same output size',
              f'{dst_reply["width"]}x{dst_reply["height"]} != {out_w}x{out_h}')

        bx0, by0, bx1, by1 = mask_bbox_shown(mask)
        # _lama_decode_mask hard-cuts two mask cells beyond the original
        # nonzero region. Add 5% for reprojection/resampling/tile bounds.
        margin_x = 2.0 / mask['width'] + 0.05
        margin_y = 2.0 / mask['height'] + 0.05
        rx0 = max(0.0, bx0 - margin_x)
        ry0 = max(0.0, by0 - margin_y)
        rx1 = min(1.0, bx1 + margin_x)
        ry1 = min(1.0, by1 + margin_y)
        print(f'  mask support margins: x={margin_x:.3f} y={margin_y:.3f} '
              '(two mask cells plus 5%)')
        px0 = int(math.floor(rx0 * out_w))
        py0 = int(math.floor(ry0 * out_h))
        px1 = int(math.ceil(rx1 * out_w))
        py1 = int(math.ceil(ry1 * out_h))
        print(f'  conservative mask region in render: x={px0}..{px1 - 1} '
              f'y={py0}..{py1 - 1} of {out_w}x{out_h}')

        in_max, in_changed = rgba_max_diff_inside(src_rgba, dst_rgba, out_w, out_h,
                                                  px0, py0, px1, py1)
        check(in_changed > 0,
              f'{prefix}: pixels change inside the conservative mask region',
              f'max_diff={in_max} changed={in_changed}')

        out_max = rgba_max_diff_outside(src_rgba, dst_rgba, out_w, out_h,
                                        px0, py0, px1, py1)
        print(f'  source/Apply outside max channel diff={out_max}')
        check(out_max <= args.jpeg_tolerance,
              f'{prefix}: outside mask region within JPEG tolerance '
              f'(<= {args.jpeg_tolerance}/255)',
              f'max outside diff={out_max}')

        # -- preview vs Apply at the same output size and in the SAME display
        #    sRGB space. lama_remove replies with sRGB RGB; engine `render`
        #    RGBA is linear Rec.2020 and must not be compared to it directly.
        (aw, ah), cmp_rgb = self.export_rgb(
            dst_opened['imgid'], self.work / f'{prefix}-apply-at-preview.png',
            args.preview_edge)
        dimensions_match = (aw, ah) == (preview_w, preview_h)
        check(dimensions_match, f'{prefix}: preview and Apply output dimensions match',
              f'preview={preview_w}x{preview_h} Apply={aw}x{ah}')
        if dimensions_match:
            pvx0 = max(0, int(math.floor((bx0 - margin_x) * aw)))
            pvy0 = max(0, int(math.floor((by0 - margin_y) * ah)))
            pvx1 = min(aw, int(math.ceil((bx1 + margin_x) * aw)))
            pvy1 = min(ah, int(math.ceil((by1 + margin_y) * ah)))
            out_max, out_mean, out_p99 = rgb_diff_metrics(
                preview_rgb, cmp_rgb, aw, ah, pvx0, pvy0, pvx1, pvy1, False)
            in_max, in_mean, in_p99 = rgb_diff_metrics(
                preview_rgb, cmp_rgb, aw, ah, pvx0, pvy0, pvx1, pvy1, True)
            print(f'  preview/Apply outside: max={out_max} mean={out_mean:.3f} p99={out_p99}; '
                  f'inside: max={in_max} mean={in_mean:.3f} p99={in_p99}')
            check(out_max <= args.preview_tolerance,
                  f'{prefix}: preview and Apply agree OUTSIDE the mask at {aw}x{ah} '
                  f'(<= {args.preview_tolerance}/255)',
                  f'max={out_max} mean={out_mean:.3f} p99={out_p99}')

        return len(FAILURES) == failures_before


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--engine', default=str(ROOT / 'build/bin/darktable-engine'))
    ap.add_argument('--jpeg', default=None,
                    help='real JPEG fixture (default: repo sample, then ~/Pictures)')
    ap.add_argument('--models', default=str(ROOT / 'build/ai-models'))
    ap.add_argument('--keep', default=None, help='artifact dir to keep always')
    ap.add_argument('--mask', default=None, help='JSON mask file (default: centered 4x4 in 16x16)')
    ap.add_argument('--jpeg-tolerance', type=int, default=12, metavar='N',
                    help='max per-channel diff outside the mask region (default 12/255)')
    ap.add_argument('--preview-tolerance', type=int, default=24, metavar='N',
                    help='max per-channel sRGB diff outside mask between preview and Apply (default 24/255)')
    ap.add_argument('--render-edge', type=int, default=480, metavar='PX',
                    help='output size for source/derivative comparison renders')
    ap.add_argument('--preview-edge', type=int, default=256, metavar='PX',
                    help='max_edge for the lama_remove preview')
    ap.add_argument('--require-exif', action='store_true',
                    help='fail when exiv2 orientation readback cannot run')
    ap.add_argument('--cases', default=','.join(CASES),
                    help='comma-separated case names (default: all)')
    args = ap.parse_args()

    engine_bin = Path(args.engine)
    if not engine_bin.exists():
        print(f'FAIL engine binary not found: {engine_bin}')
        return 2

    # -- fixture
    jpeg = None
    for candidate in ([Path(args.jpeg)] if args.jpeg
                      else [DEFAULT_JPEG_REPO, DEFAULT_JPEG_HOME]):
        if candidate.exists():
            jpeg = candidate
            break
    if jpeg is None:
        print('FAIL no JPEG fixture found (tried repo sample and ~/Pictures)')
        return 2
    print(f'fixture: {jpeg}')

    if not shutil.which('exiv2'):
        print('FAIL exiv2 is required to set EXIF orientation on fixtures')
        return 2

    # -- mask
    if args.mask:
        mask = lama_apply_engine.load_mask(args.mask)
    else:
        mask = default_mask()
    print(f'mask: {mask["width"]}x{mask["height"]} bbox={mask_nonzero_bbox(mask)}')

    # -- cases
    names = [n for n in args.cases.split(',') if n]
    unknown = [n for n in names if n not in CASES]
    if unknown:
        print(f'FAIL unknown case(s): {unknown} (have {sorted(CASES)})')
        return 2

    # -- work dir
    if args.keep:
        work = Path(args.keep).resolve()
        work.mkdir(parents=True, exist_ok=True)
        print(f'artifacts: {work} (--keep)')
    else:
        work = Path(tempfile.mkdtemp(prefix='immage-lama-geometry-')).resolve()
        print(f'artifacts: {work} (temp; kept on failure)')

    engine = None
    all_ok = True
    try:
        ort = ROOT / 'build/_deps/onnxruntime/lib/libonnxruntime.so'
        if not os.environ.get('DT_ORT_LIBRARY') and ort.exists():
            os.environ['DT_ORT_LIBRARY'] = str(ort)
            print(f'ONNX Runtime: {ort}')
        models = Path(args.models) if args.models and Path(args.models).exists() else None
        engine = engine_session.Eng(engine_bin, work / 'engine', models=models)
        print(f'engine started (pid={engine.child.pid})'
              + (f' models={models}' if models else ' (no models dir)'))
        if not engine.responsive(30):
            print('FAIL engine did not respond to version request')
            return 2

        driver = GeometryDriver(engine, work, args)
        for name in names:
            exif_orientation, edits = CASES[name]
            try:
                ok = driver.run_case(name, exif_orientation, edits, jpeg, mask)
                all_ok = all_ok and ok
            except (engine_session.EngineDied, TimeoutError) as ex:
                check(False, f'{name}: engine alive through case', str(ex)[:300])
                all_ok = False
            except Exception as ex:
                check(False, f'{name}: unexpected driver error', str(ex)[:500])
                all_ok = False
    finally:
        if engine is not None:
            engine.shutdown()

    if not all_ok and not args.keep:
        print(f'\nartifacts kept for diagnosis: {work}')
    elif all_ok and not args.keep:
        shutil.rmtree(work, ignore_errors=True)

    print()
    if FAILURES:
        print(f'{len(FAILURES)} check(s) FAILED:')
        for f in FAILURES:
            print(f'  - {f}')
        return 1
    print('all lama-apply-geometry checks passed; no GUI launched')
    return 0


if __name__ == '__main__':
    sys.exit(main())
