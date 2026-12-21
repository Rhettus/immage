#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Real-imgid headless driver for the generative-removal Apply path (lama_apply).

Exercises the full Apply pipeline on COPIES of real camera files through the
engine's JSON protocol: export_hold -> tagged lama_apply -> export_release,
then reopens the derivative and compares user-visible history, masks, meta
and sidecars against the source. The engine's inherit helper already
deep-checks DB rows and dtdata; this driver focuses on what the user sees.

WHAT IS VERIFIED
  - Apply returns ok, path == target, image.imgid valid, stale == false,
    snapshot_hash == current_hash (no edits during Apply).
  - Source file bytes are unchanged (sha256 before/after).
  - Pipe orientation and the actual EXIF orientation tag are preserved;
    --require-exif makes missing exiv2 a failure. JPEG embedded ICC bytes are
    compared exactly when present; --require-icc requires a real ICC fixture.
  - Reservation file is gone after publication; target and <target>.xmp exist.
  - The derivative reopens and its saved history items (op/name/label/
    enabled/priority) match the source's, allowing only imgid/path/filename/
    version bookkeeping differences. Masks and sidecar lists are compared.
  - All-zero mask (default): the no-op path succeeds without a model; for RAW
    the derivative is a valid DNG that reopens and all four native CFA channels
    are sample-identical over the complete grid. DNG container bytes are NOT
    expected to be bit-identical -- metadata/container may differ. For JPEG
    the derivative is a q95 re-encode (bytes will differ).
  - --mask <file>: a real nonzero mask exercises actual LaMa inference;
    nonzero infer_ms and inference progress are required. All four native CFA
    channels must be identical outside the nonzero mask bounding box plus a
    conservative margin, and must change inside the unexpanded mask core.
    --require-cfa makes a
    missing tool, unsupported sensor or coordinate-mapping mismatch a failure.
    This comparison currently requires an unrotated, uncropped RAW fixture.
  - --availability-only: a real imported-then-deleted target leaves a stale
    library row; the base name must be refused and the next suffix available.
  - --unsupported-only: an unsupported preview (generated TIFF by default,
    or --unsupported-file) is refused with the --unsupported-error substring,
    not a misleading JPEG header/decode error.
  - When darktable-cli is available, it renders the derivative and its sidecar;
    the render must match Immage within 0.5/255 normalized MAE and leave both
    files unchanged. --require-cli makes a missing CLI/comparison a failure.
  - RSS/HWM from /proc/<pid>/status and Anonymous from /proc/<pid>/smaps are
    printed before/during/after Apply (Linux only). --warmup-renders N fills
    full/draft/base caches, then runs a small real preview on the SAME open
    target to make LaMa resident without dropping those caches. Pre-preview,
    sampled preview-peak, post-preview and pre-Apply memory are printed. With
    --memory-limit-mib,
    both peak-RSS growth and lifetime-HWM growth over that
    baseline are asserted. --repeat N uses distinct target suffixes;
    --idle-wait records open-photo idle release. Use --skip-cli/--skip-cfa for
    memory-only runs; those gates are independent.

WHAT IS NOT VERIFIED
  - Bit-identical DNG output (container/metadata bytes may legitimately
    differ from the source even for a no-op).
  - Geometry-aware native CFA mask mapping for cropped/rotated fixtures.
  - The 50 MP RSS/HWM memory gate unless the caller supplies a 50 MP fixture,
    --warmup-renders and --memory-limit-mib 1280.
  - X-Trans / 4-color sensors (engine returns unsupported-sensor error).

USAGE
  python3 -I verify/lama-apply-engine.py [--engine build/bin/darktable-engine]
      [--raw /path/to/file.ORF] [--jpeg /path/to/file.jpg]
      [--models build/ai-models] [--keep /path/to/artifacts]
      [--mask /path/to/mask.json] [--skip-inference] [--raw-only|--jpeg-only]
      [--availability-only] [--unsupported-only] [--unsupported-file PATH]
      [--unsupported-error TEXT] [--strict] [--require-cli] [--require-cfa]
      [--require-exif] [--require-icc]
      [--warmup-renders N] [--memory-limit-mib MiB] [--repeat N]
      [--idle-wait SECONDS] [--skip-cli] [--skip-cfa]

  --mask is a JSON file {"gray": <base64>, "width": W, "height": H} with a
  small centered nonzero region. Default: all-zero 8x8 mask (no-op, no model
  needed). --skip-inference also uses the all-zero mask even if --mask given.
  --strict fails on every collected SKIP, including unavailable optional
  external comparison tools; the explicit --require-* flags remain useful for
  individual gates.

  Artifacts are kept on failure (or always with --keep) for diagnosis.
  The engine is always quit/killed in a finally block. No GUI is launched.

  Exit code 0 = all checks passed; 1 = at least one FAIL; 2 = driver error
  (fixture missing, engine won't start, etc.).
"""
import argparse
import base64
import difflib
import filecmp
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
background = __import__('background-priority')
engine_session = __import__('engine_session')
export_output = __import__('export-output')
ROOT = background.ROOT

DEFAULT_RAW = Path('/home/siftu/Pictures/2EM10375.ORF')
DEFAULT_JPEG = Path('/home/siftu/Pictures/stairs-to-mountain.jpg')

FAILURES = []
SKIPPED = []


def skip(what):
    print(f'SKIP {what}')
    SKIPPED.append(what)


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


def remove_hash(target):
    """Mirror of engine/files.c files_remove_hash and Rust remove_hash:
    sha256(exact absolute target string UTF-8), first 16 hex chars."""
    return hashlib.sha256(str(target).encode('utf-8')).hexdigest()[:16]


def rss_hwm(pid):
    """(VmRSS KiB, VmHWM KiB) from /proc/<pid>/status, or (None, None)."""
    rss = hwm = None
    try:
        for line in Path(f'/proc/{pid}/status').read_text().splitlines():
            if line.startswith('VmRSS:'):
                rss = int(line.split()[1])
            elif line.startswith('VmHWM:'):
                hwm = int(line.split()[1])
    except (OSError, ValueError, IndexError):
        pass
    return rss, hwm


def smaps_anonymous(pid):
    """Sum of Anonymous kB from /proc/<pid>/smaps, or None (Linux only)."""
    total = 0
    try:
        for line in Path(f'/proc/{pid}/smaps').read_text().splitlines():
            if line.startswith('Anonymous:'):
                total += int(line.split()[1])
        return total
    except (OSError, ValueError, IndexError):
        return None


def copy_with_sidecars(src, dst_dir):
    """Copy src and its .xmp/.dtdata sidecars into dst_dir. Returns the copy."""
    dst_dir.mkdir(parents=True, exist_ok=True)
    dst = dst_dir / src.name
    shutil.copy2(src, dst)
    for suffix in ('.xmp', '.dtdata'):
        side = src.with_name(src.name + suffix)
        if side.exists():
            shutil.copy2(side, dst_dir / side.name)
    # also copy any versioned sidecars like name_01.xmp
    stem = src.stem
    for side in src.parent.glob(f'{stem}_*.xmp'):
        shutil.copy2(side, dst_dir / side.name)
    for side in src.parent.glob(f'{src.name}*.dtdata'):
        if side.name != src.name + '.dtdata':
            shutil.copy2(side, dst_dir / side.name)
    return dst


def zero_mask(w=8, h=8):
    return {'gray': base64.b64encode(bytes(w * h)).decode(), 'width': w, 'height': h}


def load_mask(path):
    data = json.loads(Path(path).read_text())
    raw = base64.b64decode(data['gray'])
    assert len(raw) == data['width'] * data['height'], 'mask gray size mismatch'
    assert any(raw), '--mask must be nonzero to exercise inference'
    return data


def history_signature(items):
    """User-visible history fields, excluding bookkeeping."""
    return [
        {'op': it.get('op'), 'name': it.get('name'), 'label': it.get('label'),
         'enabled': it.get('enabled'), 'priority': it.get('priority')}
        for it in items
    ]


def diff_text(a, b, label):
    a_s = json.dumps(a, indent=1, sort_keys=True).splitlines()
    b_s = json.dumps(b, indent=1, sort_keys=True).splitlines()
    return '\n'.join(difflib.unified_diff(a_s, b_s, fromfile=f'source-{label}',
                                           tofile=f'derivative-{label}', lineterm=''))


# ---------------------------------------------------------------- engine driver
class ApplyDriver:
    def __init__(self, engine, work, job=9001, cli=None, require_cli=False,
                 require_cfa=False, require_exif=False, require_icc=False,
                 warmup_renders=0, memory_limit_mib=None, skip_cfa=False):
        self.e = engine
        self.work = work
        self.job = job
        self.cli = cli
        self.require_cli = require_cli
        self.require_cfa = require_cfa
        self.require_exif = require_exif
        self.require_icc = require_icc
        self.warmup_renders = warmup_renders
        self.memory_limit_mib = memory_limit_mib
        self.skip_cfa = skip_cfa
        self.progress_lines = []

    def wait_final(self, tag, timeout=300):
        """Read until the reply with this tag has 'ok' and no 'progress'.
        Progress lines share the tag and must not be mistaken for final."""
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            self.progress_lines.extend(self.e.drain_progress())
            # drain any already-filed tagged replies for this tag
            if tag in self.e.tagged:
                _, reply = self.e.tagged[tag]
                if 'progress' not in reply and 'ok' in reply:
                    del self.e.tagged[tag]
                    return reply
                if 'progress' in reply:
                    del self.e.tagged[tag]
            reply = self.e.pump(0.5)
            if reply is not None:
                continue  # untagged; keep waiting
            if not self.e.alive():
                raise engine_session.EngineDied(self.e.exit_text())
        raise TimeoutError(f'tag {tag}: no final reply within {timeout}s')

    def wait_final_memory(self, tag, timeout=300):
        """Wait for a final reply while sampling RSS and lifetime HWM.

        Returns (reply, sampled peak RSS KiB, peak HWM KiB). Sampled RSS is a
        lower bound between polls; lifetime HWM is monotonic. This does not
        infer savings from buffer-size arithmetic.
        """
        end = time.monotonic() + timeout
        peak_rss, peak_hwm = rss_hwm(self.e.child.pid)
        while time.monotonic() < end:
            rss, hwm = rss_hwm(self.e.child.pid)
            if rss is not None and (peak_rss is None or rss > peak_rss):
                peak_rss = rss
            if hwm is not None and (peak_hwm is None or hwm > peak_hwm):
                peak_hwm = hwm
            self.progress_lines.extend(self.e.drain_progress())
            if tag in self.e.tagged:
                _, reply = self.e.tagged[tag]
                if 'progress' not in reply and 'ok' in reply:
                    del self.e.tagged[tag]
                    return reply, peak_rss, peak_hwm
                if 'progress' in reply:
                    del self.e.tagged[tag]
            reply = self.e.pump(0.1)
            if reply is not None:
                continue
            if not self.e.alive():
                raise engine_session.EngineDied(self.e.exit_text())
        raise TimeoutError(f'tag {tag}: no final reply within {timeout}s')

    def capture_state(self, imgid):
        """History (saved), masks, meta, sidecars for an imgid."""
        e = self.e
        state = {}
        # saved history needs the image open; use meta for imgid-keyed data
        state['meta'] = e.ok({'cmd': 'meta', 'imgid': imgid}, 60).get('image', {})
        state['sidecars'] = e.ok({'cmd': 'sidecars', 'imgid': imgid}, 60).get('files', [])
        return state

    def capture_open_state(self):
        """History + masks for the currently open image."""
        e = self.e
        state = {}
        state['history'] = e.ok({'cmd': 'history', 'saved': True}, 60).get('items', [])
        state['masks'] = e.ok({'cmd': 'masks'}, 60).get('masks', [])
        return state


def find_rawtextdump():
    """rawtextdump from the pinned darktable tools, or None."""
    local = ROOT / 'build/bin/rawtextdump'
    if local.exists():
        return str(local)
    return shutil.which('rawtextdump')


def normalize_raw_dump(raw_path, normalized_path, awk, exclusion, keep_inside):
    """Drop rawtextdump's two header lines and blank the unwanted region.

    With keep_inside false, samples inside exclusion are blanked so the remaining
    outside-mask samples can be compared exactly. With keep_inside true, samples
    outside exclusion are blanked so the edited region can be compared. A None
    exclusion disables blanking and compares the complete native sample grid.
    """
    x0, y0, x1, y1 = exclusion if exclusion is not None else (0, 0, 0, 0)
    program = r'''
BEGIN { OFS = " " }
{
  y = $1
  for (i = 2; i <= NF; i++) {
    x = i - 2
    inside = (x >= x0 && x < x1 && y >= y0 && y < y1)
    if ((keep_inside && !inside) || (!keep_inside && inside)) $i = "X"
  }
  print
}
'''
    # Unbuffered binary files are intentional: TextIOWrapper.readline() reads
    # ahead on the shared file description, which would skip input when awk
    # inherits the descriptor after the two Python header reads.
    with open(raw_path, 'rb', buffering=0) as src, \
            open(normalized_path, 'wb', buffering=0) as dst:
        if not src.readline() or not src.readline():
            raise ValueError(f'rawtextdump header missing in {raw_path}')
        result = subprocess.run(
            [awk, '-v', f'x0={x0}', '-v', f'y0={y0}',
             '-v', f'x1={x1}', '-v', f'y1={y1}',
             '-v', f'keep_inside={1 if keep_inside else 0}', program],
            stdin=src, stdout=dst, stderr=subprocess.PIPE, timeout=240)
        if result.returncode != 0:
            error = result.stderr.decode(errors='replace')
            raise RuntimeError(f'awk failed for {raw_path}: {error[-500:]}')


def verify_native_cfa(driver, source, target, mask, opened, keep_dir, artifact_prefix):
    """Compare native CFA samples, not a demosaicked/RGB derivative.

    Unrotated fixtures use a direct shown-to-sensor bbox. Transformed fixtures
    back-transform the shown mask corners through the engine's current geometry
    pipe, then use their conservative native bounding box at sensor dimensions.
    """
    prefix = f'{artifact_prefix}: native CFA'
    tool = find_rawtextdump()
    awk = shutil.which('awk')
    if not tool or not awk:
        message = f'{prefix} comparison tools unavailable (rawtextdump={tool}, awk={awk})'
        if driver.require_cfa:
            check(False, prefix, message)
        else:
            skip(message)
        return
    if opened.get('sensor') != 'bayer':
        message = f'{prefix} requires a Bayer fixture, got {opened.get("sensor")}'
        if driver.require_cfa:
            check(False, prefix, message)
        else:
            skip(message)
        return
    width = opened.get('sensor_width', opened.get('width'))
    height = opened.get('sensor_height', opened.get('height'))
    direct_mapping = (width, height) == (opened.get('width'), opened.get('height'))

    gray = base64.b64decode(mask['gray'])
    mask_w, mask_h = mask['width'], mask['height']
    nonzero = [i for i, value in enumerate(gray) if value]
    exclusion = None
    core = None
    if nonzero:
        min_x = min(i % mask_w for i in nonzero)
        max_x = max(i % mask_w for i in nonzero)
        min_y = min(i // mask_w for i in nonzero)
        max_y = max(i // mask_w for i in nonzero)
        # Cover mask resampling, feathering and patch/tile reprojection. This
        # conservative margin is deliberately much larger than the 4x4 mask.
        margin = max(256, int(0.08 * max(width, height)))
        if direct_mapping:
            native_x0, native_y0 = min_x * width / mask_w, min_y * height / mask_h
            native_x1 = (max_x + 1) * width / mask_w
            native_y1 = (max_y + 1) * height / mask_h
            mapping = 'direct'
        else:
            x0, y0 = min_x / mask_w, min_y / mask_h
            x1, y1 = (max_x + 1) / mask_w, (max_y + 1) / mask_h
            mapped = driver.e.ok({'cmd': 'points', 'to': 'input',
                                  'points': [x0, y0, x1, y0, x1, y1, x0, y1]}, 60)['points']
            xs = [v * width for v in mapped[0::2]]
            ys = [v * height for v in mapped[1::2]]
            native_x0, native_x1 = min(xs), max(xs)
            native_y0, native_y1 = min(ys), max(ys)
            mapping = 'geometry-backtransformed'
        # The unexpanded core proves that the patch really changed the masked
        # samples. The larger exclusion is used only to keep feather/tile
        # reprojection tolerance out of the outside-equality comparison.
        core = (
            max(0, math.floor(native_x0)),
            max(0, math.floor(native_y0)),
            min(width, math.ceil(native_x1)),
            min(height, math.ceil(native_y1)),
        )
        exclusion = (
            max(0, core[0] - margin),
            max(0, core[1] - margin),
            min(width, core[2] + margin),
            min(height, core[3] + margin),
        )
        print(f'  CFA core x={core[0]}..{core[2]-1} y={core[1]}..{core[3]-1}; '
              f'exclusion x={exclusion[0]}..{exclusion[2]-1} '
              f'y={exclusion[1]}..{exclusion[3]-1} (margin={margin}, {mapping})')

    with tempfile.TemporaryDirectory(prefix=f'{artifact_prefix}-cfa-', dir=keep_dir) as tmp:
        tmp = Path(tmp)
        for channel in range(4):
            source_raw = tmp / f'source-{channel}.txt'
            target_raw = tmp / f'target-{channel}.txt'
            dumps_ok = True
            for path, output in ((source, source_raw), (target, target_raw)):
                with open(output, 'wb') as stdout:
                    result = subprocess.run(
                        [tool, str(path), '0', '0', str(channel), str(width), str(height)],
                        stdout=stdout, stderr=subprocess.PIPE, timeout=240)
                if result.returncode != 0:
                    check(False, f'{prefix} channel {channel} dump',
                          f'{path.name}: {result.stderr.decode(errors="replace")[-500:]}')
                    dumps_ok = False
            if not dumps_ok:
                continue

            source_outside = tmp / f'source-{channel}-outside.txt'
            target_outside = tmp / f'target-{channel}-outside.txt'
            normalize_raw_dump(source_raw, source_outside, awk, exclusion, False)
            normalize_raw_dump(target_raw, target_outside, awk, exclusion, False)
            outside_equal = filecmp.cmp(source_outside, target_outside, shallow=False)
            scope = 'complete grid' if exclusion is None else 'outside conservative exclusion'
            check(outside_equal, f'{prefix} channel {channel} identical {scope}')

            if core is not None:
                source_inside = tmp / f'source-{channel}-inside.txt'
                target_inside = tmp / f'target-{channel}-inside.txt'
                normalize_raw_dump(source_raw, source_inside, awk, core, True)
                normalize_raw_dump(target_raw, target_inside, awk, core, True)
                inside_equal = filecmp.cmp(source_inside, target_inside, shallow=False)
                check(not inside_equal, f'{prefix} channel {channel} changes inside the unexpanded mask core')

            # Do not retain hundreds of MiB of derived text per channel.
            for path in tmp.iterdir():
                path.unlink()


def verify_external_cli(driver, target, dst_imgid, keep_dir, artifact_prefix):
    """External darktable must render the derivative's own sidecar like Immage."""
    if not driver.cli:
        message = f'{artifact_prefix}: external darktable-cli render/sidecar compatibility'
        if driver.require_cli:
            check(False, message, 'build/bin/darktable-cli or system darktable-cli is required')
        else:
            skip(f'{message} (no darktable-cli; use --require-cli for the final gate)')
        return
    e = driver.e
    engine_png = keep_dir / f'{artifact_prefix}-engine.png'
    cli_png = keep_dir / f'{artifact_prefix}-cli.png'
    exported = e.ask({'cmd': 'export', 'imgid': dst_imgid, 'out': str(engine_png),
                      'format': 'png', 'bpp': 8, 'color_space': 'srgb', 'long_edge': 600}, 180)
    check(exported and exported.get('ok') and engine_png.exists(),
          f'{artifact_prefix}: Immage rendered the derivative for CLI comparison', str(exported)[:300])
    before = (sha256_file(target), sha256_file(str(target) + '.xmp'))
    result = subprocess.run([driver.cli, str(target), str(target) + '.xmp', str(cli_png),
                             '--width', '600', '--height', '600', '--hq', 'true', '--core',
                             '--configdir', str(keep_dir / f'{artifact_prefix}-cli-config'),
                             '--cachedir', str(keep_dir / f'{artifact_prefix}-cli-cache'),
                             '--library', ':memory:', '--conf', 'opencl=false',
                             '--conf', 'plugins/lighttable/export/force_lcms2=false'],
                            capture_output=True, text=True, timeout=600)
    check(result.returncode == 0 and cli_png.exists(),
          f'{artifact_prefix}: external darktable-cli rendered the derivative and its sidecar',
          f'status {result.returncode}: {result.stderr[-800:]}')
    check(before == (sha256_file(target), sha256_file(str(target) + '.xmp')),
          f'{artifact_prefix}: external darktable-cli left derivative and sidecar bytes unchanged')
    compare = shutil.which('compare')
    if engine_png.exists() and cli_png.exists() and compare:
        diff = subprocess.run([compare, '-metric', 'MAE', str(engine_png), str(cli_png), 'null:'],
                              capture_output=True, text=True, timeout=120)
        match = re.search(r'\(([0-9.eE+-]+)\)', diff.stderr)
        check(diff.returncode in (0, 1) and bool(match)
              and float(match.group(1)) < 0.5 / 255,
              f'{artifact_prefix}: Immage and external darktable-cli renders match',
              f'status {diff.returncode}: {diff.stderr.strip()}')
    elif driver.require_cli:
        check(False, f'{artifact_prefix}: render comparison inputs are available',
              f'engine={engine_png.exists()} cli={cli_png.exists()} compare={compare}')
    else:
        skip(f'{artifact_prefix}: render comparison inputs are unavailable '
             f'(engine={engine_png.exists()} cli={cli_png.exists()} compare={compare})')


def memory_pressure():
    """Whether the engine would empty rather than keep caches when idle."""
    try:
        info = {}
        for line in Path('/proc/meminfo').read_text().splitlines():
            key, _, rest = line.partition(':')
            info[key] = int(rest.split()[0])
        return info.get('MemAvailable', 0) < info.get('MemTotal', 0) / 10
    except (OSError, ValueError, IndexError):
        return True


def warm_render_cache(driver, opened, keep_dir, artifact_prefix):
    """Fill render caches with distinct edits, as verify/memory.py does."""
    e = driver.e
    width, height = opened['width'], opened['height']
    fit = min(1400 / width, 900 / height)
    frame = str(keep_dir / f'{artifact_prefix}-warmup.rgba')
    common = {'cmd': 'render', 'width': 1400, 'height': 900, 'scale': fit,
              'x': 0, 'y': 0, 'rgba': frame}
    for k in range(driver.warmup_renders):
        e.ok({'cmd': 'set', 'op': 'exposure', 'enabled': True,
              'params': {'exposure': 0.2 + 0.07 * k}}, 60)
        e.ok(dict(common), 300)
        e.ok(common | {'draft': True}, 300)
        e.ok(common | {'base': True, 'id': k + 1}, 300)
    e.ok({'cmd': 'set', 'op': 'exposure', 'enabled': True,
          'params': {'exposure': 0.3}}, 60)
    rss, hwm = rss_hwm(e.child.pid)
    anon = smaps_anonymous(e.child.pid)
    print(f'  warmed renders: {driver.warmup_renders} full/draft/base cycles; '
          f'RSS={rss} KiB HWM={hwm} KiB Anonymous={anon} KiB')
    return rss, hwm, anon


def warm_model_on_target(driver, opened, mask, artifact_prefix):
    """Run a small real preview without closing the warmed target.

    This is the actual user preview -> Apply sequence. It loads/refreshes LaMa
    while preserving the target's render caches. Pre-preview and post-preview
    RSS/HWM/Anonymous are all printed so the warmed baseline is explicit.
    """
    e = driver.e
    imgid = opened['imgid']
    job = driver.job
    e.ok({'cmd': 'save'}, 60)
    e.ok({'cmd': 'export_hold', 'job': job, 'imgids': [imgid]}, 60)
    pre_rss, pre_hwm = rss_hwm(e.child.pid)
    pre_anon = smaps_anonymous(e.child.pid)
    print(f'  pre-preview: RSS={pre_rss} KiB HWM={pre_hwm} KiB '
          f'Anonymous={pre_anon} KiB')
    tag = e.tagged_send_raw({'cmd': 'lama_remove', 'job': job, 'imgid': imgid,
                             'rects': [], 'max_edge': 64, 'mask': mask})
    final, peak_rss, peak_hwm = driver.wait_final_memory(tag, 600)
    growth = (None if pre_rss is None or peak_rss is None
              else peak_rss - pre_rss)
    print(f'  sampled preview peak (RSS lower bound): RSS={peak_rss} KiB '
          f'HWM={peak_hwm} KiB; RSS growth>={growth} KiB')
    rel_tag = e.tagged_send_raw({'cmd': 'export_release', 'job': job})
    driver.wait_final(rel_tag, 60)
    good = (final.get('ok') is True and final.get('infer_ms', 0) > 0
            and final.get('tiles', 0) > 0)
    check(good, f'{artifact_prefix}: real target preview warmed the model', str(final)[:300])
    rss, hwm = rss_hwm(e.child.pid)
    anon = smaps_anonymous(e.child.pid)
    print(f'  post-preview warmed baseline candidate: RSS={rss} KiB '
          f'HWM={hwm} KiB Anonymous={anon} KiB; target remains open')
    driver.progress_lines.clear()
    driver.job += 1
    return good


def record_idle_release(driver, seconds, report_prefix):
    """Record open-photo idle trim/model release without requests in between."""
    e = driver.e
    rss_before, hwm_before = rss_hwm(e.child.pid)
    anon_before = smaps_anonymous(e.child.pid)
    pressed = False
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        pressed |= memory_pressure()
        time.sleep(0.5)
    rss_after, hwm_after = rss_hwm(e.child.pid)
    anon_after = smaps_anonymous(e.child.pid)
    print(f'  idle {seconds:g}s: RSS {rss_before} -> {rss_after} KiB, '
          f'HWM {hwm_before} -> {hwm_after} KiB, '
          f'Anonymous {anon_before} -> {anon_after} KiB, pressure={pressed}')
    check(rss_after is not None and rss_before is not None
          and rss_after <= rss_before + 50 * 1024,
          f'{report_prefix}: idle RSS does not grow',
          f'{rss_before} -> {rss_after} KiB')
    check(e.responsive(30), f'{report_prefix}: engine responsive after idle release')


def verify_orientation(driver, source, target, src_opened, dst_opened, artifact_prefix):
    """Effective pipe orientation and the actual EXIF tag must both survive."""
    check(src_opened.get('orientation') == dst_opened.get('orientation'),
          f'{artifact_prefix}: pipe orientation preserved',
          f'{src_opened.get("orientation")} != {dst_opened.get("orientation")}')
    tool = shutil.which('exiv2')
    if not tool:
        if driver.require_exif:
            check(False, f'{artifact_prefix}: EXIF orientation readback', 'exiv2 is required')
        else:
            skip(f'{artifact_prefix}: EXIF orientation readback (no exiv2)')
        return
    values = []
    for path in (source, target):
        result = subprocess.run([tool, '-g', 'Exif.Image.Orientation', '-Pv', str(path)],
                                capture_output=True, text=True, timeout=60)
        if result.returncode != 0:
            # exiv2 uses status 1 with no output when this tag is absent.
            if result.returncode == 1 and not result.stdout.strip() and not result.stderr.strip():
                values.append(None)
                continue
            check(False, f'{artifact_prefix}: EXIF orientation readback',
                  f'{path.name}: status {result.returncode}: {result.stderr[-300:]}')
            return
        text = result.stdout.strip()
        values.append(int(text) if text else None)
    check(values[0] == values[1], f'{artifact_prefix}: EXIF orientation tag preserved',
          f'{values[0]} != {values[1]} (None means no tag)')


def icc_is_srgb(icc):
    """Mirror lama_baseline_icc_is_srgb's RGB colorant check, or None if invalid."""
    if not icc or len(icc) < 132 or icc[16:20] != b'RGB ':
        return None
    count = struct.unpack_from('>I', icc, 128)[0]
    if count > 128 or 132 + count * 12 > len(icc):
        return None
    tags = {}
    for i in range(count):
        sig, offset, size = struct.unpack_from('>4sII', icc, 132 + i * 12)
        tags[sig] = (offset, size)
    expected = {
        b'rXYZ': (0.4360747, 0.2225045, 0.0139322),
        b'gXYZ': (0.3850649, 0.7168786, 0.0971045),
        b'bXYZ': (0.1430804, 0.0606169, 0.7141733),
    }
    for sig, wanted in expected.items():
        if sig not in tags:
            return None
        offset, size = tags[sig]
        if size < 20 or offset + size > len(icc) or icc[offset:offset + 4] != b'XYZ ':
            return None
        values = struct.unpack_from('>iii', icc, offset + 8)
        actual = tuple(v / 65536.0 for v in values)
        if any(abs(a - w) > 0.01 for a, w in zip(actual, wanted)):
            return False
    return True


def verify_jpeg_icc(driver, source, target, artifact_prefix):
    """Preserve exact ICC bytes and write the matching EXIF ColorSpace tag."""
    source_icc = export_output.icc_of(source)
    target_icc = export_output.icc_of(target)
    if source_icc is None:
        if driver.require_icc:
            check(False, f'{artifact_prefix}: real embedded ICC fixture',
                  'source JPEG has no embedded ICC profile')
        else:
            check(True, f'{artifact_prefix}: no embedded ICC profile; sRGB ColorSpace checked')
    else:
        check(target_icc == source_icc, f'{artifact_prefix}: embedded ICC bytes preserved',
              f'source {len(source_icc)} bytes/{hashlib.sha256(source_icc).hexdigest()[:16]}, '
              f'target {len(target_icc) if target_icc else None} bytes/'
              f'{hashlib.sha256(target_icc).hexdigest()[:16] if target_icc else None}')

    tool = shutil.which('exiv2')
    if not tool:
        if driver.require_exif:
            check(False, f'{artifact_prefix}: EXIF ColorSpace readback', 'exiv2 is required')
        else:
            skip(f'{artifact_prefix}: EXIF ColorSpace readback (no exiv2)')
        return
    result = subprocess.run([tool, '-g', 'Exif.Photo.ColorSpace', '-Pv', str(target)],
                            capture_output=True, text=True, timeout=60)
    if result.returncode != 0 or not result.stdout.strip():
        check(False, f'{artifact_prefix}: EXIF ColorSpace readback',
              f'status {result.returncode}: {result.stderr[-300:]}')
        return
    srgb = True if target_icc is None else icc_is_srgb(target_icc)
    if srgb is None:
        check(False, f'{artifact_prefix}: target ICC is a valid RGB profile')
        return
    expected = 1 if srgb else 65535
    actual = int(result.stdout.strip())
    check(actual == expected, f'{artifact_prefix}: EXIF ColorSpace matches ICC',
          f'{actual} != {expected} (1=sRGB, 65535=Uncalibrated)')


def run_one(driver, source_copy, kind, mask, skip_inference, keep_dir, report_prefix,
            target_suffix='', setup=None):
    """Run the full Apply cycle for one source. Returns True on success."""
    e = driver.e
    work = driver.work
    tag_prefix = report_prefix
    artifact_prefix = report_prefix.replace('/', '-')

    print(f'\n=== {tag_prefix}: {source_copy.name} ===')
    failures_before = len(FAILURES)

    # -- source bytes before
    src_hash_before = sha256_file(source_copy)

    # -- open the source, set a simple exposure edit, save
    opened = e.ok({'cmd': 'open', 'path': str(source_copy)}, 120)
    imgid = opened['imgid']
    print(f'  imgid={imgid} {opened.get("width")}x{opened.get("height")} '
          f'raw={opened.get("raw")} sensor={opened.get("sensor")}')

    if setup:
        setup(e, opened)
    e.ok({'cmd': 'set', 'op': 'exposure', 'params': {'exposure': 0.3}, 'enabled': True}, 60)
    e.ok({'cmd': 'save'}, 60)

    if driver.warmup_renders:
        warm_render_cache(driver, opened, keep_dir, artifact_prefix)
        if not warm_model_on_target(driver, opened, mask, artifact_prefix):
            return False
        print('  model context resident; warmed target was not closed or reopened')

    job = driver.job

    # -- capture source state before Apply
    src_open_state = driver.capture_open_state()
    src_state = driver.capture_state(imgid)
    src_history_sig = history_signature(src_open_state['history'])
    print(f'  source history: {len(src_history_sig)} items, '
          f'{len(src_open_state["masks"])} masks, '
          f'{len(src_state["sidecars"])} sidecars')
    shutil.copy2(str(source_copy) + '.xmp',
                 keep_dir / f'{artifact_prefix}-source-before-apply.xmp')

    # -- compute target/reservation/temp paths
    stem = source_copy.stem
    ext = 'dng' if kind == 'raw' else 'jpg'
    target = source_copy.parent / f'{stem}-removed{target_suffix}.{ext}'
    h = remove_hash(target)
    reservation = source_copy.parent / f'.immage-remove-{h}.reserve'
    temp = source_copy.parent / f'.immage-remove-{h}-{job}.part'
    print(f'  target={target.name}')
    print(f'  reservation={reservation.name} temp={temp.name}')

    # -- create reservation O_CREAT|O_EXCL before export_hold
    try:
        fd = os.open(str(reservation), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        os.close(fd)
    except FileExistsError:
        check(False, f'{tag_prefix}: reservation already exists', str(reservation))
        return False

    # -- RSS before Apply
    rss_before, hwm_before = rss_hwm(e.child.pid)
    anon_before = smaps_anonymous(e.child.pid)
    print(f'  RSS before: {rss_before} KiB, HWM: {hwm_before} KiB, '
          f'smaps Anonymous: {anon_before} KiB')

    ok = False
    try:
        # -- export_hold writes the editor's current in-memory history before
        # taking the snapshot. Capture the source AFTER that write: comparing
        # with the earlier saved/compressed stack would test a different edit.
        e.ok({'cmd': 'export_hold', 'job': job, 'imgids': [imgid]}, 60)
        src_open_state = driver.capture_open_state()
        src_state = driver.capture_state(imgid)
        src_history_sig = history_signature(src_open_state['history'])
        print(f'  hold-time source history: {len(src_history_sig)} items, '
              f'{len(src_open_state["masks"])} masks')

        # -- tagged lama_apply
        apply_req = {
            'cmd': 'lama_apply', 'job': job, 'imgid': imgid,
            'mask': mask,
            'out': str(temp), 'target': str(target),
            'reservation': str(reservation), 'request': 1,
        }
        tag = e.tagged_send_raw(apply_req)
        print(f'  lama_apply sent (tag={tag}), waiting for final...')

        # -- sample RSS and Anonymous memory during Apply
        rss_during_samples = []
        anon_during_samples = []
        final = None
        apply_timeout = 1800 if driver.warmup_renders else 600
        end = time.monotonic() + apply_timeout
        while time.monotonic() < end:
            driver.progress_lines.extend(e.drain_progress())
            if tag in e.tagged:
                _, reply = e.tagged[tag]
                if 'progress' not in reply and 'ok' in reply:
                    final = reply
                    del e.tagged[tag]
                    break
                if 'progress' in reply:
                    del e.tagged[tag]
            rss, hwm = rss_hwm(e.child.pid)
            if rss is not None:
                rss_during_samples.append(rss)
            anon = smaps_anonymous(e.child.pid)
            if anon is not None:
                anon_during_samples.append(anon)
            reply = e.pump(0.5)
            if not e.alive():
                raise engine_session.EngineDied(e.exit_text())
        if final is None:
            raise TimeoutError(f'{tag_prefix}: lama_apply did not finish within {apply_timeout}s')
        apply_progress = list(driver.progress_lines)

        rss_after, hwm_after = rss_hwm(e.child.pid)
        anon_after = smaps_anonymous(e.child.pid)
        rss_peak = max(rss_during_samples) if rss_during_samples else None
        anon_peak = max(anon_during_samples) if anon_during_samples else None
        print(f'  RSS during peak: {rss_peak} KiB, after: {rss_after} KiB, HWM: {hwm_after} KiB')
        print(f'  smaps Anonymous during peak: {anon_peak} KiB, after: {anon_after} KiB')
        if driver.warmup_renders:
            rss_growth = (rss_peak - rss_before
                          if rss_peak is not None and rss_before is not None else None)
            hwm_growth = (hwm_after - hwm_before
                          if hwm_after is not None and hwm_before is not None else None)
            anon_growth = (anon_peak - anon_before
                           if anon_peak is not None and anon_before is not None else None)
            print(f'  warmed-baseline growth: RSS={rss_growth} KiB, '
                  f'HWM={hwm_growth} KiB, Anonymous={anon_growth} KiB')
            if driver.memory_limit_mib is not None:
                limit_kib = driver.memory_limit_mib * 1024
                check(rss_growth is not None and rss_growth <= limit_kib,
                      f'{tag_prefix}: incremental Apply RSS within {driver.memory_limit_mib:g} MiB',
                      f'growth={rss_growth} KiB limit={limit_kib} KiB')
                check(hwm_growth is not None and hwm_growth <= limit_kib,
                      f'{tag_prefix}: incremental Apply HWM within {driver.memory_limit_mib:g} MiB',
                      f'growth={hwm_growth} KiB limit={limit_kib} KiB')

        # -- export_release
        rel_tag = e.tagged_send_raw({'cmd': 'export_release', 'job': job})
        driver.wait_final(rel_tag, 60)

        # ---- assertions on the final reply
        check(final.get('ok') is True, f'{tag_prefix}: lama_apply ok', str(final)[:300])
        if not final.get('ok'):
            print(f'  error: {final.get("error", "?")}')
            return False

        created = [p for p in apply_progress if p.get('stage') == 'created']
        check(len(created) == 1 and created[0].get('last') is False,
              f'{tag_prefix}: created progress is immediate and nonterminal', str(created))
        terminal = [i for i, p in enumerate(apply_progress) if p.get('last') is True]
        check(len(terminal) == 1
              and terminal[0] == len(apply_progress) - 1
              and apply_progress[terminal[0]].get('stage') == 'inherit',
              f'{tag_prefix}: only completed inheritance is terminal progress',
              str(apply_progress))

        check(final.get('path') == str(target), f'{tag_prefix}: path == target',
              f'{final.get("path")} != {target}')
        image = final.get('image', {})
        dst_imgid = image.get('imgid', 0)
        check(isinstance(dst_imgid, int) and dst_imgid > 0,
              f'{tag_prefix}: image.imgid valid', str(dst_imgid))
        check(final.get('stale') is False, f'{tag_prefix}: stale == false',
              str(final.get('stale')))
        snap_hash = final.get('snapshot_hash', '')
        cur_hash = final.get('current_hash', '')
        check(bool(snap_hash) and snap_hash == cur_hash,
              f'{tag_prefix}: snapshot_hash == current_hash',
              f'{snap_hash[:16]}... vs {cur_hash[:16]}...')
        print(f'  snapshot_hash={snap_hash[:32]}... current_hash={cur_hash[:32]}...')

        # ---- file-system assertions
        check(sha256_file(source_copy) == src_hash_before,
              f'{tag_prefix}: source bytes unchanged')
        check(not reservation.exists(), f'{tag_prefix}: reservation gone')
        check(target.exists(), f'{tag_prefix}: target exists', str(target))
        check(Path(str(target) + '.xmp').exists(), f'{tag_prefix}: target .xmp exists')
        check(not temp.exists(), f'{tag_prefix}: temp consumed')
        before_reopen_xmp = keep_dir / f'{artifact_prefix}-derivative-before-reopen.xmp'
        shutil.copy2(str(target) + '.xmp', before_reopen_xmp)
        before_text = before_reopen_xmp.read_text()
        before_ops = re.findall(r'darktable:operation="([^"]+)"', before_text)
        hold_ops = [item['op'] for item in src_history_sig]
        check(before_ops == hold_ops,
              f'{tag_prefix}: pre-reopen sidecar has the exact hold-time operation stack',
              f'{before_ops} != {hold_ops}')
        before_end = re.findall(r'darktable:history_end="([^"]+)"', before_text)
        check(before_end == [str(len(hold_ops))],
              f'{tag_prefix}: pre-reopen history_end matches the hold-time stack',
              f'{before_end} != {[str(len(hold_ops))]}')
        before_auto = re.findall(r'darktable:auto_presets_applied="([^"]+)"', before_text)
        check(before_auto == ['1'],
              f'{tag_prefix}: pre-reopen sidecar prevents a second auto-preset pass',
              str(before_auto))

        if kind == 'jpeg':
            verify_jpeg_icc(driver, source_copy, target, artifact_prefix)
        if kind == 'raw' and not driver.skip_cfa:
            verify_native_cfa(driver, source_copy, target, mask, opened,
                              keep_dir, artifact_prefix)

        # ---- inference evidence for --mask runs
        if not skip_inference and any(base64.b64decode(mask['gray'])):
            check(final.get('infer_ms', 0) > 0,
                  f'{tag_prefix}: nonzero inference time reported', str(final.get('infer_ms')))
            n_progress = len([p for p in driver.progress_lines
                             if p.get('stage') == 'inference'])
            print(f'  inference progress lines: {n_progress}, infer_ms: {final.get("infer_ms")}')
            check(n_progress > 0, f'{tag_prefix}: inference progress reported')
        else:
            print(f'  no-op mask: inference not expected')

        # ---- reopen derivative and compare
        dst_opened = e.ok({'cmd': 'open', 'path': str(target)}, 120)
        verify_orientation(driver, source_copy, target, opened, dst_opened, artifact_prefix)
        dst_open_state = driver.capture_open_state()
        dst_state = driver.capture_state(dst_imgid)
        dst_history_sig = history_signature(dst_open_state['history'])
        shutil.copy2(str(target) + '.xmp',
                     keep_dir / f'{artifact_prefix}-derivative-after-reopen.xmp')
        verify_external_cli(driver, target, dst_imgid, keep_dir, artifact_prefix)

        # Reopen the source too. Immage compresses a bloated stack on open,
        # so post-reopen source and derivative must undergo the same normal
        # path; the exact uncompressed stack was already checked above.
        e.ok({'cmd': 'open', 'path': str(source_copy)}, 120)
        src_reopen_state = driver.capture_open_state()
        src_reopen_sig = history_signature(src_reopen_state['history'])
        if src_reopen_sig == dst_history_sig:
            check(True, f'{tag_prefix}: reopened history items match ({len(dst_history_sig)} items)')
        else:
            check(False, f'{tag_prefix}: reopened history items match')
            print(diff_text(src_reopen_sig, dst_history_sig, 'history'))

        # masks comparison after the same reopen path
        src_masks = src_reopen_state['masks']
        dst_masks = dst_open_state['masks']
        if json.dumps(src_masks, sort_keys=True) == json.dumps(dst_masks, sort_keys=True):
            check(True, f'{tag_prefix}: masks match ({len(src_masks)} masks)')
        else:
            check(False, f'{tag_prefix}: masks match')
            print(diff_text(src_masks, dst_masks, 'masks'))

        # sidecars: derivative should have its own .xmp
        check(len(dst_state['sidecars']) >= 1,
              f'{tag_prefix}: derivative has sidecars',
              str(dst_state['sidecars']))

        # meta: path/filename will differ (expected); exif should match
        src_exif = src_state['meta'].get('exif', {})
        dst_exif = dst_state['meta'].get('exif', {})
        exif_keys = ['maker', 'model', 'lens', 'exposure', 'aperture', 'iso',
                     'focal_length', 'datetime']
        exif_diffs = {k: (src_exif.get(k), dst_exif.get(k)) for k in exif_keys
                      if src_exif.get(k) != dst_exif.get(k)}
        if not exif_diffs:
            check(True, f'{tag_prefix}: exif metadata preserved')
        else:
            # DNG re-write may normalize some fields; report but don't fail
            # on sub-second datetime or crop_factor differences
            significant = {k: v for k, v in exif_diffs.items()
                           if k not in ('datetime', 'crop_factor')}
            check(not significant, f'{tag_prefix}: exif metadata preserved',
                  str(significant) if significant else '')

        # check() records failures globally; this file succeeds only when it
        # added none, so failed runs keep their artifacts for diagnosis.
        ok = len(FAILURES) == failures_before
    except (engine_session.EngineDied, TimeoutError) as ex:
        check(False, f'{tag_prefix}: engine alive through Apply', str(ex)[:300])
    finally:
        # always try to release the hold
        try:
            if e.alive():
                rel_tag = e.tagged_send_raw({'cmd': 'export_release', 'job': job})
                driver.wait_final(rel_tag, 30)
        except Exception:
            pass
        # clean up reservation if still present and Apply did not publish
        if reservation.exists() and not target.exists():
            try:
                reservation.unlink()
            except OSError:
                pass

    return ok


def run_availability(driver, source_copy):
    """A deleted file's library row must refuse its name, not the next suffix."""
    e = driver.e
    failures_before = len(FAILURES)
    stem = source_copy.stem
    target = source_copy.parent / f'{stem}-removed.jpg'
    suffix = source_copy.parent / f'{stem}-removed_1.jpg'
    print(f'\n=== availability/{source_copy.stem}: real stale library row ===')
    src_hash = sha256_file(source_copy)

    # Import the candidate, then close it and delete only its file. The row
    # remains in the engine's in-memory library, exactly like a file removed
    # outside Immage. No forget/remove-library command is used.
    shutil.copy2(source_copy, target)
    e.ok({'cmd': 'open', 'path': str(target)}, 120)
    e.ok({'cmd': 'open', 'path': str(source_copy)}, 120)

    occupied = e.ask_tagged({'cmd': 'lama_apply_check', 'target': str(target)}, 60)
    check(occupied and occupied.get('ok') and occupied.get('available') is False,
          'availability: an existing target is unavailable', str(occupied))

    target.unlink()
    Path(str(target) + '.xmp').unlink(missing_ok=True)
    check(not target.exists(), 'availability: target file is absent while its row remains')
    stale = e.ask_tagged({'cmd': 'lama_apply_check', 'target': str(target)}, 60)
    check(stale and stale.get('ok') and stale.get('available') is False
          and 'stale library row' in stale.get('reason', ''),
          'availability: the absent target with a library row is refused as stale', str(stale))
    next_name = e.ask_tagged({'cmd': 'lama_apply_check', 'target': str(suffix)}, 60)
    check(next_name and next_name.get('ok') and next_name.get('available') is True,
          'availability: the next suffix is available', str(next_name))
    check(sha256_file(source_copy) == src_hash, 'availability: source bytes unchanged')
    return len(FAILURES) == failures_before


def run_unsupported(driver, keep_dir, fixture=None,
                    expected='only JPEG LDR images are supported'):
    """An unsupported source must fail clearly before decode/inference."""
    e = driver.e
    failures_before = len(FAILURES)
    photos = keep_dir / 'photos'
    photos.mkdir(parents=True, exist_ok=True)
    if fixture:
        source = photos / Path(fixture).name
        shutil.copyfile(fixture, source)
    else:
        source = photos / 'unsupported.tif'
        source.write_bytes(background.tiff(16, 16))
    src_hash = sha256_file(source)
    opened = e.ok({'cmd': 'open', 'path': str(source)}, 120)
    imgid = opened['imgid']
    job = driver.job + 1
    driver.job = job
    e.ok({'cmd': 'export_hold', 'job': job, 'imgids': [imgid]}, 60)
    gray = bytearray(8 * 8)
    gray[27] = 255
    mask = {'gray': base64.b64encode(gray).decode(), 'width': 8, 'height': 8}
    tag = e.tagged_send_raw({'cmd': 'lama_remove', 'job': job, 'imgid': imgid,
                             'rects': [], 'max_edge': 64, 'mask': mask})
    final = driver.wait_final(tag, 120)
    rel_tag = e.tagged_send_raw({'cmd': 'export_release', 'job': job})
    driver.wait_final(rel_tag, 60)
    e.ok({'cmd': 'close'}, 60)
    error = final.get('error', '')
    check(final.get('ok') is False, 'unsupported source: preview refused', str(final)[:300])
    check(expected in error and 'cannot read JPEG header' not in error,
          'unsupported source: clear format error, not a misleading JPEG decode error', error)
    check(sha256_file(source) == src_hash, 'unsupported source: source bytes unchanged')
    return len(FAILURES) == failures_before


def find_darktable_cli():
    """build/bin/darktable-cli or system darktable-cli, or None."""
    local = ROOT / 'build/bin/darktable-cli'
    if local.exists():
        return str(local)
    found = shutil.which('darktable-cli')
    return found


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--engine', default=str(ROOT / 'build/bin/darktable-engine'))
    ap.add_argument('--raw', default=str(DEFAULT_RAW))
    ap.add_argument('--jpeg', default=str(DEFAULT_JPEG))
    ap.add_argument('--models', default=str(ROOT / 'build/ai-models'))
    ap.add_argument('--keep', default=None, help='artifact dir to keep always')
    ap.add_argument('--mask', default=None, help='JSON mask file for real inference')
    ap.add_argument('--skip-inference', action='store_true',
                    help='force all-zero mask even if --mask given')
    ap.add_argument('--raw-only', action='store_true')
    ap.add_argument('--jpeg-only', action='store_true')
    ap.add_argument('--availability-only', action='store_true',
                    help='only test occupied/stale-row target availability on a JPEG copy')
    ap.add_argument('--unsupported-only', action='store_true',
                    help='only verify clear refusal of an unsupported source')
    ap.add_argument('--unsupported-file', default=None,
                    help='fixture for --unsupported-only (default: generated TIFF)')
    ap.add_argument('--unsupported-error', default='only JPEG LDR images are supported',
                    help='required error substring for --unsupported-only')
    ap.add_argument('--strict', action='store_true',
                    help='fail when any optional validation is skipped')
    ap.add_argument('--require-cli', action='store_true',
                    help='fail when external darktable-cli validation cannot run')
    ap.add_argument('--require-cfa', action='store_true',
                    help='fail when native CFA comparison cannot run')
    ap.add_argument('--require-exif', action='store_true',
                    help='fail when exiv2 orientation readback cannot run')
    ap.add_argument('--require-icc', action='store_true',
                    help='require a real embedded ICC JPEG and exact profile preservation')
    ap.add_argument('--warmup-renders', type=int, default=0, metavar='N',
                    help='warm N full/draft/base cycles and load LaMa before each Apply')
    ap.add_argument('--memory-limit-mib', type=float, default=None,
                    help='assert warmed-baseline RSS and HWM growth stay within this MiB')
    ap.add_argument('--repeat', type=int, default=1, metavar='N',
                    help='Apply N times per fixture, using _1, _2... target suffixes')
    ap.add_argument('--idle-wait', type=float, default=0, metavar='SECONDS',
                    help='record open-photo idle RSS/HWM/Anonymous after each fixture')
    ap.add_argument('--skip-cli', action='store_true',
                    help='skip external CLI renders (for memory-only runs)')
    ap.add_argument('--skip-cfa', action='store_true',
                    help='skip native CFA dumps (for memory-only runs)')
    args = ap.parse_args()
    if args.availability_only and args.raw_only:
        ap.error('--availability-only uses the JPEG fixture and cannot be combined with --raw-only')
    if args.require_cfa and (args.jpeg_only or args.availability_only):
        ap.error('--require-cfa needs the RAW fixture')
    if args.require_cfa and args.skip_cfa:
        ap.error('--require-cfa and --skip-cfa are mutually exclusive')
    if args.require_icc and (args.raw_only or args.unsupported_only or args.availability_only):
        ap.error('--require-icc needs the JPEG fixture')
    if (args.require_exif or args.require_icc) and (args.unsupported_only or args.availability_only):
        ap.error('--require-exif/--require-icc need a successful Apply derivative')
    if args.require_cli and args.skip_cli:
        ap.error('--require-cli and --skip-cli are mutually exclusive')
    if args.warmup_renders < 0 or args.repeat < 1 or args.idle_wait < 0:
        ap.error('--warmup-renders/--idle-wait must be >= 0 and --repeat must be >= 1')
    if args.memory_limit_mib is not None:
        if args.memory_limit_mib <= 0 or not args.warmup_renders:
            ap.error('--memory-limit-mib needs a positive limit and --warmup-renders N')
        if args.skip_inference or not args.mask:
            ap.error('--memory-limit-mib requires a nonzero --mask so real Apply inference is measured')
        if not sys.platform.startswith('linux'):
            ap.error('--memory-limit-mib needs Linux /proc RSS/HWM/smaps')
    if args.availability_only and (args.warmup_renders or args.repeat != 1
                                   or args.idle_wait or args.memory_limit_mib is not None):
        ap.error('--availability-only cannot be combined with memory/repeat options')
    if args.unsupported_only and (args.availability_only or args.raw_only or args.jpeg_only
                                  or args.warmup_renders or args.repeat != 1 or args.idle_wait
                                  or args.memory_limit_mib is not None):
        ap.error('--unsupported-only cannot be combined with fixture/memory modes')
    if not args.unsupported_only and (args.unsupported_file
                                      or args.unsupported_error != 'only JPEG LDR images are supported'):
        ap.error('--unsupported-file/--unsupported-error require --unsupported-only')

    engine_bin = Path(args.engine)
    if not engine_bin.exists():
        print(f'FAIL engine binary not found: {engine_bin}')
        return 2

    # -- mask
    if args.skip_inference:
        mask = zero_mask()
        print('mask: all-zero 8x8 (--skip-inference)')
    elif args.mask:
        mask = load_mask(args.mask)
        print(f'mask: loaded from {args.mask} '
              f'({mask["width"]}x{mask["height"]}, nonzero)')
    else:
        mask = zero_mask()
        print('mask: all-zero 8x8 (default no-op)')

    # -- fixtures
    fixtures = []
    if not args.jpeg_only and not args.availability_only and not args.unsupported_only:
        raw = Path(args.raw)
        if raw.exists():
            fixtures.append((raw, 'raw'))
        else:
            print(f'FAIL raw fixture not found: {raw}')
            return 2
    if not args.raw_only and not args.unsupported_only:
        jpeg = Path(args.jpeg)
        if jpeg.exists():
            fixtures.append((jpeg, 'jpeg'))
        else:
            print(f'FAIL jpeg fixture not found: {jpeg}')
            return 2

    # -- external darktable-cli detection
    dt_cli = None if args.skip_cli else find_darktable_cli()
    if args.skip_cli:
        skip('external darktable-cli: SKIPPED (--skip-cli)')
    elif dt_cli:
        print(f'external darktable-cli: {dt_cli} (invoked after each Apply)')
    else:
        skip('external darktable-cli: NOT RUN (none found; --require-cli makes this a failure)')
    if args.skip_cfa:
        skip('native CFA dumps: SKIPPED (--skip-cfa)')

    # -- work dir
    if args.keep:
        work = Path(args.keep).resolve()
        work.mkdir(parents=True, exist_ok=True)
        print(f'artifacts: {work} (--keep)')
    else:
        work = Path(tempfile.mkdtemp(prefix='immage-lama-apply-')).resolve()
        print(f'artifacts: {work} (temp; kept on failure)')

    photos = work / 'photos'
    engine_work = work / 'engine'

    engine = None
    all_ok = True
    try:
        # -- copy fixtures
        copies = []
        for src, kind in fixtures:
            copy = copy_with_sidecars(src, photos)
            copies.append((copy, kind))
            print(f'  copied {src.name} -> {copy}')

        # -- start engine with fresh config/cache. A development engine does
        # not have ONNX Runtime beside it as a packaged app does; select the
        # pinned build dependency unless the caller chose another library.
        ort = ROOT / 'build/_deps/onnxruntime/lib/libonnxruntime.so'
        if not os.environ.get('DT_ORT_LIBRARY') and ort.exists():
            os.environ['DT_ORT_LIBRARY'] = str(ort)
            print(f'ONNX Runtime: {ort}')
        models = Path(args.models) if args.models and Path(args.models).exists() else None
        engine = engine_session.Eng(engine_bin, engine_work, models=models)
        print(f'engine started (pid={engine.child.pid})'
              + (f' models={models}' if models else ' (no models dir)'))

        if not engine.responsive(30):
            print('FAIL engine did not respond to version request')
            return 2

        driver = ApplyDriver(engine, engine_work, job=9001,
                             cli=dt_cli, require_cli=args.require_cli,
                             require_cfa=args.require_cfa,
                             require_exif=args.require_exif,
                             require_icc=args.require_icc,
                             warmup_renders=args.warmup_renders,
                             memory_limit_mib=args.memory_limit_mib,
                             skip_cfa=args.skip_cfa)

        if args.unsupported_only:
            try:
                all_ok = run_unsupported(driver, work, args.unsupported_file,
                                         args.unsupported_error) and all_ok
            except Exception as ex:
                check(False, 'unsupported source: unexpected driver error', str(ex)[:500])
                all_ok = False
        elif args.availability_only:
            copy, kind = copies[0]
            try:
                all_ok = run_availability(driver, copy) and all_ok
            except Exception as ex:
                check(False, f'availability/{copy.stem}: unexpected driver error', str(ex)[:500])
                all_ok = False
        else:
            for copy, kind in copies:
                base_prefix = f'{kind}/{copy.stem}'
                for repetition in range(args.repeat):
                    driver.job += 1
                    driver.progress_lines.clear()
                    prefix = (base_prefix if args.repeat == 1
                              else f'{base_prefix}-r{repetition + 1}')
                    suffix = '' if repetition == 0 else f'_{repetition}'
                    try:
                        ok = run_one(driver, copy, kind, mask,
                                     args.skip_inference or not any(base64.b64decode(mask['gray'])),
                                     work, prefix, target_suffix=suffix)
                        all_ok = all_ok and ok
                    except Exception as ex:
                        check(False, f'{prefix}: unexpected driver error', str(ex)[:500])
                        all_ok = False
                if args.idle_wait:
                    try:
                        record_idle_release(driver, args.idle_wait, base_prefix)
                    except Exception as ex:
                        check(False, f'{base_prefix}: idle release driver error', str(ex)[:500])
                        all_ok = False

    finally:
        if engine is not None:
            engine.shutdown()

    if args.strict and SKIPPED:
        all_ok = False
        for message in SKIPPED:
            FAILURES.append(f'strict mode: {message}')

    # -- keep artifacts on failure
    if not all_ok and not args.keep:
        print(f'\nartifacts kept for diagnosis: {work}')
    elif all_ok and not args.keep:
        shutil.rmtree(work, ignore_errors=True)

    print()
    if FAILURES or not all_ok:
        if FAILURES:
            print(f'{len(FAILURES)} check(s) FAILED:')
            for f in FAILURES:
                print(f'  - {f}')
        else:
            print('one or more lama-apply-engine checks failed')
        return 1
    print('all lama-apply-engine checks passed')
    return 0


if __name__ == '__main__':
    sys.exit(main())
