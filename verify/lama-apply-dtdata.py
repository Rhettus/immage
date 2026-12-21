#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Real-engine verification of generative Apply raster-mask (dtdata) inheritance
and its failure injection (design rev 4, "Raster-mask inheritance is checked,
not assumed"; engine/library.c library_inherit_generative_remove).

A source photo carries a REAL raster mask: an ai_object selection with
`pixels: true` writes a mask-<sha1>.png entry into the photo's .dtdata sidecar
and a `mask` form references it (the verify/pixel-masks.py path). Apply then
runs through the engine's JSON protocol on a disposable copy of a real JPEG or
Bayer RAW: export_hold -> tagged lama_apply -> export_release, with the
driver-side O_EXCL reservation and the derived .immage-remove-<hash>[-<job>]
names, exactly as verify/lama-apply-engine.py drives it. Each Apply uses its
own job and hold (a hold is single-consumption: session_hold_take removes the
photo from the job when lama_apply takes the snapshot).

SCENARIOS (each in its own Case work folder and engine, per fixture kind)

  ok      Apply with an all-zero removal mask (no-op: no LaMa inference needed)
          must reply ok with path == target, a valid image.imgid, stale false
          and snapshot_hash == current_hash. The source photo bytes and its
          .dtdata entries are unchanged. The derivative's .dtdata
          (<target>.dtdata) holds exactly the source's entries: same names,
          same PNG dimensions (IHDR), same pixel bytes. The derivative reopens,
          its masks read back with the same entry reference (not missing) and
          the same history as the reopened source, its mask map matches the
          source's, and the inherited mask remains EDITABLE: a feather edit and
          an exposure change save, survive an engine quit/restart, and still
          read back with the entry intact.

  corrupt The source .dtdata is rewritten so the raster entry keeps its name
          (the SHA-1 of its original PNG bytes, dtdata.c _entry_name) but holds
          different bytes -- verify/lama-apply-foundation.py's checksum-mismatch
          fixture, made in Python. The hold-time snapshot must carry the corrupt
          bytes verbatim (checked). Real Apply must then NOT reply success: the
          error must name the created target and the inheritance/raster read
          failure, the published target is KEPT, the reservation and temp are
          cleaned, and the source photo and .dtdata are untouched.

  merge   An unreadable (non-zip) file is placed at the derivative's future
          .dtdata path after export_hold, so the checked pre-merge
          dt_dtdata_merge(snapshot, dst) fails listing the destination
          (dtdata.c dt_dtdata_file_merge's both-exist branch). The same
          post-publication contract as `corrupt` is required, with the
          merge-failure wording. A MISSING source sidecar cannot fail the merge
          (dt_dtdata_file_merge answers success by contract), so the unreadable
          destination is the feasible injection.

The in-engine dtdata_sweep command is deliberately not used anywhere (it is
inert in the engine, notes/preexisting-dtdata-sweep-bug.md); both injections
are file-level, done by this driver between engine requests.

REUSE
  verify/pixel-masks.py     Case (work folder, fixture copy, engine
                            start/quit/stop, mask/map/render helpers), imported
                            with importlib because of the hyphenated name.
  verify/lama-apply-engine.py sha256_file, remove_hash, zero_mask, ApplyDriver
                            (wait_final, capture_open_state), history_signature,
                            diff_text, DEFAULT_RAW/DEFAULT_JPEG.
  verify/engine_session.py  Eng (via Case), require_memory, EngineDied.

WHAT IS NOT VERIFIED
  - Native-pixel equality of the derivative (the no-op Apply patch); that is
    verify/lama-apply-engine.py's job, including the native CFA comparison.
  - LaMa inference itself (all-zero mask: no tiles, no model load).
  - The source .xmp bytes (the export_hold history flush may rewrite the
    sidecar); the source photo bytes and .dtdata entry names+bytes are checked.
  - Behavior when the baseline/reprojection phases meet a corrupt raster entry:
    they are expected to treat it as a soft "missing mask" so the hard failure
    surfaces in the checked inheritance after publication. If the engine fails
    earlier instead, the scenario FAILs and prints the actual error -- a
    finding, not a silent pass.

USAGE
  python3 -I verify/lama-apply-dtdata.py [--engine build/bin/darktable-engine]
      [--raw /path/to/file.ORF] [--jpeg /path/to/file.jpg]
      [--models build/ai-models] [--point 0.5,0.5,1] [--keep DIR]
      [--jpeg-only | --raw-only] [--skip-merge-failure]
      [--map-tolerance 16] [--apply-timeout 900]

  --point is the ai_object click (u, v, label) that produces the real raster
  mask; the segmented subject on a real photo is whatever the model finds
  there, and only its storage/inheritance/editability is asserted, never its
  content. The Select Object model (mask-object-sam21-small) must be in
  --models; without it no real raster mask can be created and the run exits 2.

  Everything happens in a temp tree (or --keep DIR): fixtures are copied
  first, so the originals are never written beside. Artifacts are kept on
  failure. Every engine is quit/killed in a finally block. No GUI is launched.

  Exit code 0 = all checks passed; 1 = at least one FAIL; 2 = driver error
  (engine/fixture/model missing, memory gate, bad arguments).
"""
import argparse
import hashlib
import importlib.util
import itertools
import json
import os
from pathlib import Path
import shutil
import struct
import sys
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import engine_session as es


def _load_verify_module(filename, modname):
    """Import a hyphenated verify/*.py sibling (not importable by name); each
    inserts verify/ into sys.path itself at module level."""
    path = Path(__file__).resolve().parent / filename
    spec = importlib.util.spec_from_file_location(modname, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


pm = _load_verify_module('pixel-masks.py', 'pixel_masks')
lae = _load_verify_module('lama-apply-engine.py', 'lama_apply_engine')

ROOT = es.ROOT
SAM = 'mask-object-sam21-small'
VERSION_ENTRY = 'version'  # dtdata.c DTDATA_VERSION_ENTRY, excluded from listings
MASK_PREFIX = 'mask-'      # dtdata.c _kind_prefix(DT_DTDATA_KIND_MASK)

FAILURES = []


def check(ok, what, detail=''):
    print(('PASS ' if ok else 'FAIL ') + what + (f': {detail}' if detail and not ok else ''))
    if not ok:
        FAILURES.append(what)
    return ok


# ---------------------------------------------------- dtdata zip helpers
# Python mirrors of darktable/src/common/dtdata.c, used to inspect and to
# inject failures at the file level between engine requests.

def dtdata_path_of(image_path):
    """The version-0 .dtdata path beside an image (dt_dtdata_path)."""
    return image_path.with_name(image_path.name + '.dtdata')


def dtdata_entries(path):
    """{entry name: bytes} of a .dtdata zip, the 'version' entry excluded
    (dt_dtdata_file_list_entries), or None when the file does not exist."""
    if not path.exists():
        return None
    with zipfile.ZipFile(path) as z:
        return {i.filename: z.read(i.filename) for i in z.infolist()
                if i.filename != VERSION_ENTRY}


def png_ihdr(data):
    """(width, height, bit depth) from a PNG's IHDR, or None."""
    if len(data) < 26 or data[:8] != b'\x89PNG\r\n\x1a\n' or data[12:16] != b'IHDR':
        return None
    width, height = struct.unpack('>II', data[16:24])
    return width, height, data[24]


def entry_checksum_ok(name, data):
    """Whether the SHA-1 embedded in the entry name matches the bytes -- the
    validation dt_dtdata_file_read_gray performs before decoding."""
    dash = name.find('-')
    dot = name.rfind('.')
    if dash < 0 or dot <= dash + 1:
        return False
    return name[dash + 1:dot] == hashlib.sha1(data).hexdigest()


def corrupt_dtdata_entry(path, entry):
    """Rewrite the .dtdata zip so `entry` keeps its name but holds different
    bytes: the checksum-mismatch fixture of verify/lama-apply-foundation.py.
    The merge copies entry bytes verbatim without validating them, while the
    reader refuses the entry (NULL, dimensions 0) -- exactly the pair of
    behaviors the checked inheritance relies on. Returns (before, after) entry
    dicts for the caller's assertions."""
    before = dtdata_entries(path)
    assert before and entry in before, f'{entry} not in {path}'
    with zipfile.ZipFile(path) as z:
        items = [(i.filename, z.read(i.filename), i.compress_type) for i in z.infolist()]
    tmp = path.with_name(path.name + '.corrupting')
    with zipfile.ZipFile(tmp, 'w') as z:
        for name, data, ctype in items:
            if name == entry:
                pos = len(data) // 2
                data = data[:pos] + bytes([data[pos] ^ 0xFF]) + data[pos + 1:]
            z.writestr(zipfile.ZipInfo(name), data, compress_type=ctype)
    os.replace(tmp, path)
    return before, dtdata_entries(path)


def write_unreadable_dtdata(path):
    """A file that exists but cannot be listed as a zip, so the checked
    pre-merge fails on the destination side (dtdata.c _zip_list_unlocked
    answers ok=FALSE and dt_dtdata_file_merge returns FALSE)."""
    path.write_bytes(b'not a zip archive: injected unreadable dtdata '
                     b'for the Apply merge-failure case\n' * 3)
    try:
        with zipfile.ZipFile(path) as z:
            z.namelist()
    except zipfile.BadZipFile:
        return
    raise AssertionError(f'{path} is unexpectedly readable as a zip')


# ---------------------------------------------------- engine-side helpers

def masks_signature(c):
    """[(name, [shapes without form ids])] of the open image; form ids are
    per-image bookkeeping, everything else must travel verbatim."""
    out = []
    for m in c.eng.ok({'cmd': 'masks', 'fields': {}}, 60)['masks']:
        shapes = [{k: v for k, v in s.items() if k != 'id'} for s in m.get('shapes', [])]
        out.append((m['name'], shapes))
    return out


def object_shapes(c, name):
    """The read-back shapes of mask `name` of the open image."""
    for m in c.eng.ok({'cmd': 'masks', 'fields': {}}, 60)['masks']:
        if m['name'] == name:
            return m.get('shapes', [])
    return []


def map_worst_diff(a, b):
    return max(abs(x - y) for x, y in zip(a, b)) if a and b and len(a) == len(b) else None


def top_level_files(c):
    return {p.name for p in c.work.iterdir() if p.is_file()}


def check_snapshot_propagation(c, label, before_names, source_entries):
    """After export_hold: exactly one new .dtdata (the hold-time snapshot's,
    beside the photo under its snapshot version) and it must carry the source's
    entries byte for byte -- the hold-time merge copies verbatim. Returns the
    snapshot .dtdata Path or None."""
    new = sorted(top_level_files(c) - before_names)
    data = [n for n in new if n.endswith('.dtdata')]
    if not check(len(data) == 1, f'{label}: the hold created one snapshot .dtdata', str(new)):
        return None
    snap = c.work / data[0]
    check(dtdata_entries(snap) == source_entries,
          f'{label}: the hold-time snapshot carries the source raster entries verbatim')
    return snap


def check_snapshot_cleaned(c, label, snap):
    """The export dispatch removes the hold-time snapshot (row and its .dtdata)
    after lama_apply returns, on success and on failure alike."""
    if snap is not None:
        check(not snap.exists(), f'{label}: the engine removed the snapshot .dtdata after Apply',
              str(snap))


# ---------------------------------------------------- Apply driving

def begin_apply(c, job, imgid, target):
    """The driver's side of the Apply protocol: the O_EXCL reservation, then
    export_hold (which flushes the open edit and snapshots it). Returns
    (reservation, temp, names-before-hold)."""
    h = lae.remove_hash(target)
    reservation = target.parent / f'.immage-remove-{h}.reserve'
    temp = target.parent / f'.immage-remove-{h}-{job}.part'
    fd = os.open(str(reservation), os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    before = top_level_files(c)
    c.eng.ok({'cmd': 'export_hold', 'job': job, 'imgids': [imgid]}, 60)
    return reservation, temp, before


def send_apply(c, driver, job, imgid, target, reservation, temp, mask, timeout):
    """The tagged lama_apply and its export_release; the final reply (ok or
    error), or a TimeoutError/EngineDied/AssertionError from wait_final."""
    e = c.eng
    tag = e.tagged_send_raw({'cmd': 'lama_apply', 'job': job, 'imgid': imgid,
                             'mask': mask, 'out': str(temp), 'target': str(target),
                             'reservation': str(reservation), 'request': job})
    final = driver.wait_final(tag, timeout)
    rel = e.tagged_send_raw({'cmd': 'export_release', 'job': job})
    driver.wait_final(rel, 60)
    return final


def end_apply(c, driver, job, reservation, target):
    """Always release the hold; remove a reservation the engine did not
    consume (pre-publication failure or a dead engine)."""
    try:
        if c.eng is not None and c.eng.alive():
            rel = c.eng.tagged_send_raw({'cmd': 'export_release', 'job': job})
            driver.wait_final(rel, 30)
    except Exception:
        pass
    if reservation is not None and target is not None \
            and reservation.exists() and not target.exists():
        try:
            reservation.unlink()
        except OSError:
            pass


def check_failed_apply_contract(c, label, final, target, reservation, temp,
                                photo_hash, photo, dtdata_before, extra_error_text=None):
    """The post-publication failure contract (lama_remove.c lama_apply_run:
    once published, the target is never deleted and errors name it)."""
    if not check(final is not None, f'{label}: lama_apply replied (no timeout)'):
        return
    error = str(final.get('error', ''))
    print(f'  error: {error}')
    check(final.get('ok') is False, f'{label}: Apply did not reply success', str(final)[:300])
    check(str(target) in error, f'{label}: the error names the created target', error[:300])
    check('inheritance failed' in error, f'{label}: the error names the inheritance failure',
          error[:300])
    check('raster' in error, f'{label}: the error names the raster/dtdata step', error[:300])
    if extra_error_text:
        check(extra_error_text in error, f'{label}: the error names the injected step',
              error[:300])
    check(target.exists() and target.stat().st_size > 0,
          f'{label}: the created target is kept', str(target))
    check(not reservation.exists(), f'{label}: reservation cleaned', str(reservation))
    check(not temp.exists(), f'{label}: temp cleaned', str(temp))
    check(lae.sha256_file(photo) == photo_hash, f'{label}: source photo bytes unchanged')
    check(dtdata_entries(dtdata_path_of(photo)) == dtdata_before,
          f'{label}: source .dtdata untouched by Apply')
    check(c.eng.responsive(30), f'{label}: engine still responsive after the failed Apply')


# ---------------------------------------------------- shared scenario setup

def setup_source(c, label, point, kind):
    """Open photo -> real raster mask (ai_object with pixels) -> mask form ->
    masked exposure -> save. Returns a state dict, or None after a failed
    check (the scenario then aborts)."""
    e = c.eng
    opened = e.ok({'cmd': 'open', 'path': str(c.photo)}, 120)
    imgid = opened['imgid']
    print(f'  imgid={imgid} {opened.get("width")}x{opened.get("height")} '
          f'raw={opened.get("raw")} sensor={opened.get("sensor")}')
    if kind == 'raw' and not check(opened.get('sensor') == 'bayer',
                                   f'{label}: the RAW fixture is Bayer',
                                   str(opened.get('sensor'))):
        return None
    c.render()  # warm the pipe, as verify/pixel-masks.py case a does
    r = e.ask_tagged({'cmd': 'ai_object', 'pixels': True, 'points': [point]}, 300)
    if not check(r is not None and r.get('ok') and r.get('pixels') and r.get('paths'),
                 f'{label}: ai_object wrote a real raster mask',
                 str(r)[:300] if r else 'timeout'):
        return None
    entry = r['pixels']['entry']
    if not check(entry.startswith(MASK_PREFIX) and entry.endswith('.png'),
                 f'{label}: the reply names a mask-<sha1>.png entry', entry):
        return None
    c.mask('Obj', [c.object_shape(r, points=(tuple(point),))])
    e.ok({'cmd': 'save'}, 60)
    entries = dtdata_entries(c.dtdata)
    if not check(entries is not None and entry in entries,
                 f'{label}: the entry is in the source .dtdata', str(sorted(entries or {}))):
        return None
    check(entry_checksum_ok(entry, entries[entry]),
          f'{label}: the entry name matches its bytes (a valid raster entry)')
    check(c.xmp.exists(), f'{label}: the source .xmp exists')
    return {'imgid': imgid, 'entry': entry, 'pixels': r['pixels'],
            'photo_hash': lae.sha256_file(c.photo), 'entries': entries,
            'opened': opened}


def target_for(c, kind):
    ext = 'dng' if kind == 'raw' else 'jpg'
    return c.photo.parent / f'{c.photo.stem}-removed.{ext}'


# ---------------------------------------------------- scenarios

def scenario_success(base, engine, models, fixture, kind, point, job, args):
    label = f'ok/{kind}'
    print(f'\n=== {label}: {fixture.name} ===')
    c = pm.Case(base, f'ok-{kind}', engine, models, source=fixture)
    driver = None
    reservation = temp = target = snap = None
    job_active = False
    try:
        c.start()
        driver = lae.ApplyDriver(c.eng, c.work)
        st = setup_source(c, label, point, kind)
        if st is None:
            return
        entry = st['entry']
        target = target_for(c, kind)
        print(f'  target={target.name} mask=all-zero 8x8 (no-op, no inference)')

        reservation, temp, before = begin_apply(c, job, st['imgid'], target)
        job_active = True
        try:
            snap = check_snapshot_propagation(c, label, before, st['entries'])
            hold = driver.capture_open_state()
            print(f'  hold-time source history: '
                  f'{len(lae.history_signature(hold["history"]))} items')
            final = send_apply(c, driver, job, st['imgid'], target, reservation, temp,
                               lae.zero_mask(), args.apply_timeout)
        finally:
            end_apply(c, driver, job, reservation, target)
            job_active = False
        check_snapshot_cleaned(c, label, snap)

        # ---- the reply
        check(final.get('ok') is True, f'{label}: lama_apply ok', str(final)[:300])
        if not final.get('ok'):
            print(f'  error: {final.get("error", "?")}')
            return
        check(final.get('path') == str(target), f'{label}: path == target',
              f'{final.get("path")} != {target}')
        check(final.get('original') == str(c.photo), f'{label}: original == source',
              str(final.get('original')))
        image = final.get('image', {})
        check(isinstance(image.get('imgid'), int) and image['imgid'] > 0,
              f'{label}: image.imgid valid', str(image.get('imgid')))
        check(final.get('stale') is False, f'{label}: stale == false', str(final.get('stale')))
        check(final.get('snapshot_hash', '') == final.get('current_hash', ''),
              f'{label}: snapshot_hash == current_hash',
              f'{final.get("snapshot_hash", "")[:16]} vs {final.get("current_hash", "")[:16]}')

        # ---- source unchanged, publication artifacts
        check(lae.sha256_file(c.photo) == st['photo_hash'],
              f'{label}: source photo bytes unchanged')
        src_entries_after = dtdata_entries(c.dtdata)
        check(src_entries_after == st['entries'], f'{label}: source .dtdata entries unchanged')
        check(not reservation.exists(), f'{label}: reservation gone')
        check(not temp.exists(), f'{label}: temp consumed')
        check(target.exists(), f'{label}: target exists', str(target))
        check(Path(str(target) + '.xmp').exists(), f'{label}: target .xmp exists')

        # ---- the derivative's .dtdata: entries, dimensions, pixels
        dst_dtdata = dtdata_path_of(target)
        dst_entries = dtdata_entries(dst_dtdata)
        check(dst_entries is not None, f'{label}: derivative .dtdata exists', str(dst_dtdata))
        if dst_entries is not None:
            check(dst_entries == src_entries_after,
                  f'{label}: derivative .dtdata entries match the source (names and pixel bytes)',
                  f'{sorted(dst_entries)} vs {sorted(src_entries_after or {})}')
            for name in sorted(src_entries_after or {}):
                if name not in dst_entries:
                    continue
                s_dim, d_dim = png_ihdr(src_entries_after[name]), png_ihdr(dst_entries[name])
                print(f'  entry {name}: source {s_dim} derivative {d_dim} '
                      f'{len(src_entries_after[name])} bytes')
                check(s_dim is not None and s_dim == d_dim,
                      f'{label}: entry {name} dimensions match', f'{s_dim} vs {d_dim}')
            check(any(n.startswith(MASK_PREFIX) for n in dst_entries),
                  f'{label}: the derivative holds a real raster mask entry',
                  str(sorted(dst_entries)))

        # ---- readback: derivative vs source, both through a reopen
        e = c.eng
        e.ok({'cmd': 'open', 'path': str(target)}, 120)
        dst_masks = masks_signature(c)
        dst_hist = lae.history_signature(driver.capture_open_state()['history'])
        dst_obj = [s for s in object_shapes(c, 'Obj') if s.get('type') == 'object']
        check(len(dst_obj) == 1
              and dst_obj[0].get('pixels', {}).get('entry') == entry
              and not dst_obj[0].get('missing'),
              f'{label}: the derivative reads the mask back with its entry',
              str(dst_obj)[:300])
        dst_map, dw, dh = c.map('Obj')

        e.ok({'cmd': 'open', 'path': str(c.photo)}, 120)
        src_masks = masks_signature(c)
        src_hist = lae.history_signature(driver.capture_open_state()['history'])
        src_map, sw, sh = c.map('Obj')
        if not check(json.dumps(src_masks, sort_keys=True) == json.dumps(dst_masks, sort_keys=True),
                     f'{label}: masks read back identically on source and derivative'):
            print(lae.diff_text(src_masks, dst_masks, 'masks'))
        if not check(src_hist == dst_hist,
                     f'{label}: saved history matches ({len(dst_hist)} items)'):
            print(lae.diff_text(src_hist, dst_hist, 'history'))
        worst = map_worst_diff(src_map, dst_map)
        check((sw, sh) == (dw, dh) and worst is not None and worst <= args.map_tolerance,
              f'{label}: the inherited mask map matches the source (worst {worst}/255)',
              f'{sw}x{sh} vs {dw}x{dh}, worst {worst}')

        # ---- the inherited mask remains editable
        e.ok({'cmd': 'open', 'path': str(target)}, 120)
        shapes = object_shapes(c, 'Obj')
        edited = [dict(s, feather=0.02) if s.get('type') == 'object' else s for s in shapes]
        e.ok({'cmd': 'mask', 'name': 'Obj', 'shapes': edited}, 60)
        back = [s for s in object_shapes(c, 'Obj') if s.get('type') == 'object']
        feather = back[0].get('feather') if back else None
        check(feather is not None and abs(feather - 0.02) < 0.002,
              f'{label}: the inherited mask takes an edit (feather 0.02)', str(feather))
        e.ok({'cmd': 'set', 'op': 'exposure', 'instance': 'Obj', 'mask': 'Obj', 'invert': False,
              'opacity': 100, 'enabled': True, 'params': {'exposure': 0.7}}, 60)
        e.ok({'cmd': 'save'}, 60)
        check(entry in (dtdata_entries(dst_dtdata) or {}),
              f'{label}: the entry survives the edit save')
        back = [s for s in object_shapes(c, 'Obj') if s.get('type') == 'object']
        check(len(back) == 1 and back[0].get('pixels', {}).get('entry') == entry
              and not back[0].get('missing'),
              f'{label}: the edited mask still reads back with its entry', str(back)[:300])
        edited_map, ew, eh = c.map('Obj')

        # ---- and the edit survives a real engine restart
        code = c.quit()
        check(code == 0, f'{label}: the engine exits cleanly for the restart', f'exit {code}')
        c.start()
        driver = lae.ApplyDriver(c.eng, c.work)
        c.eng.ok({'cmd': 'open', 'path': str(target)}, 120)
        back = [s for s in object_shapes(c, 'Obj') if s.get('type') == 'object']
        feather = back[0].get('feather') if back else None
        check(len(back) == 1 and back[0].get('pixels', {}).get('entry') == entry
              and not back[0].get('missing')
              and feather is not None and abs(feather - 0.02) < 0.002,
              f'{label}: after a restart the edited mask reads back with its entry',
              str(back)[:300])
        check(entry in (dtdata_entries(dst_dtdata) or {}),
              f'{label}: the entry is still in the derivative .dtdata after the restart')
        again, aw, ah = c.map('Obj')
        worst = map_worst_diff(edited_map, again)
        check((ew, eh) == (aw, ah) and worst is not None and worst <= 2,
              f'{label}: the edited mask renders identically after the restart',
              f'worst {worst}')
    finally:
        if job_active and driver is not None and c.eng is not None:
            end_apply(c, driver, job, reservation, target)
        c.stop()


def scenario_corrupt(base, engine, models, fixture, kind, point, job, args):
    """Checksum-corrupt source raster entry: the entry keeps its name (the
    SHA-1 of its original bytes) but holds different bytes. The hold-time
    snapshot must carry the corrupt bytes; the checked inheritance's dual read
    then refuses the entry, after publication."""
    label = f'corrupt/{kind}'
    print(f'\n=== {label}: {fixture.name} ===')
    c = pm.Case(base, f'corrupt-{kind}', engine, models, source=fixture)
    driver = None
    reservation = temp = target = snap = None
    job_active = False
    try:
        c.start()
        driver = lae.ApplyDriver(c.eng, c.work)
        st = setup_source(c, label, point, kind)
        if st is None:
            return
        entry = st['entry']
        target = target_for(c, kind)

        before, after = corrupt_dtdata_entry(c.dtdata, entry)
        check(sorted(before) == sorted(after),
              f'{label}: the corruption keeps every entry name')
        check(after[entry] != before[entry] and not entry_checksum_ok(entry, after[entry]),
              f'{label}: the entry name no longer matches its bytes (checksum mismatch)')
        check(all(after[n] == before[n] for n in before if n != entry),
              f'{label}: the other entries are byte-identical')
        corrupted = after

        reservation, temp, names_before = begin_apply(c, job, st['imgid'], target)
        job_active = True
        try:
            snap = check_snapshot_propagation(c, label, names_before, corrupted)
            final = send_apply(c, driver, job, st['imgid'], target, reservation, temp,
                               lae.zero_mask(), args.apply_timeout)
        finally:
            end_apply(c, driver, job, reservation, target)
            job_active = False
        check_snapshot_cleaned(c, label, snap)
        check_failed_apply_contract(c, label, final, target, reservation, temp,
                                    st['photo_hash'], c.photo, corrupted,
                                    extra_error_text='raster mask entry')
    finally:
        if job_active and driver is not None and c.eng is not None:
            end_apply(c, driver, job, reservation, target)
        c.stop()


def scenario_merge_failure(base, engine, models, fixture, kind, point, job, args):
    """Unreadable destination .dtdata at the checked pre-merge: a non-zip file
    at the derivative's future .dtdata path makes dt_dtdata_merge(snapshot,
    dst) fail listing the destination, after publication. (A missing source
    sidecar is success by contract and cannot fail the merge.)"""
    label = f'merge/{kind}'
    print(f'\n=== {label}: {fixture.name} ===')
    c = pm.Case(base, f'merge-{kind}', engine, models, source=fixture)
    driver = None
    reservation = temp = target = snap = None
    job_active = False
    try:
        c.start()
        driver = lae.ApplyDriver(c.eng, c.work)
        st = setup_source(c, label, point, kind)
        if st is None:
            return
        target = target_for(c, kind)

        reservation, temp, names_before = begin_apply(c, job, st['imgid'], target)
        job_active = True
        try:
            snap = check_snapshot_propagation(c, label, names_before, st['entries'])
            garbage = dtdata_path_of(target)
            write_unreadable_dtdata(garbage)
            garbage_bytes = garbage.read_bytes()
            print(f'  injected unreadable {garbage.name} beside the future target')
            final = send_apply(c, driver, job, st['imgid'], target, reservation, temp,
                               lae.zero_mask(), args.apply_timeout)
        finally:
            end_apply(c, driver, job, reservation, target)
            job_active = False
        check_snapshot_cleaned(c, label, snap)
        check_failed_apply_contract(c, label, final, target, reservation, temp,
                                    st['photo_hash'], c.photo, st['entries'],
                                    extra_error_text='could not be merged')
        check(garbage.exists() and garbage.read_bytes() == garbage_bytes,
              f'{label}: the unreadable destination .dtdata is left untouched',
              str(garbage))
    finally:
        if job_active and driver is not None and c.eng is not None:
            end_apply(c, driver, job, reservation, target)
        c.stop()


# ---------------------------------------------------- main

def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0],
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--engine', default=str(ROOT / 'build/bin/darktable-engine'))
    ap.add_argument('--raw', default=str(lae.DEFAULT_RAW))
    ap.add_argument('--jpeg', default=str(lae.DEFAULT_JPEG))
    ap.add_argument('--models', default=str(ROOT / 'build/ai-models'))
    ap.add_argument('--point', default='0.5,0.5,1',
                    help='ai_object click u,v,label that produces the real raster mask')
    ap.add_argument('--keep', default=None, help='artifact dir to keep always')
    ap.add_argument('--jpeg-only', action='store_true')
    ap.add_argument('--raw-only', action='store_true')
    ap.add_argument('--skip-merge-failure', action='store_true',
                    help='skip the unreadable-destination merge-failure scenario')
    ap.add_argument('--map-tolerance', type=int, default=16, metavar='N',
                    help='worst allowed mask-map difference, of 255 (default 16)')
    ap.add_argument('--apply-timeout', type=int, default=900, metavar='SECONDS')
    args = ap.parse_args()
    if args.jpeg_only and args.raw_only:
        ap.error('--jpeg-only and --raw-only are mutually exclusive')
    if args.map_tolerance < 0 or args.apply_timeout <= 0:
        ap.error('--map-tolerance must be >= 0 and --apply-timeout must be > 0')
    try:
        point = [float(v) for v in args.point.split(',')]
        if len(point) != 3:
            raise ValueError
    except ValueError:
        ap.error('--point must be three numbers: u,v,label')

    engine = Path(args.engine)
    if not engine.exists():
        print(f'FAIL engine binary not found: {engine}')
        return 2
    models = Path(args.models)
    if not (models / SAM).is_dir():
        print(f'FAIL the Select Object model is required to create a real raster mask: '
              f'{models / SAM} not found (--models)')
        return 2

    fixtures = []
    if not args.jpeg_only:
        raw = Path(args.raw)
        if not raw.exists():
            print(f'FAIL raw fixture not found: {raw}')
            return 2
        fixtures.append((raw, 'raw'))
    if not args.raw_only:
        jpeg = Path(args.jpeg)
        if not jpeg.exists():
            print(f'FAIL jpeg fixture not found: {jpeg}')
            return 2
        fixtures.append((jpeg, 'jpeg'))

    es.require_memory('running the Apply dtdata verification')

    # a development engine has no ONNX Runtime beside it; select the pinned
    # build dependency unless the caller chose another library
    ort = ROOT / 'build/_deps/onnxruntime/lib/libonnxruntime.so'
    if not os.environ.get('DT_ORT_LIBRARY') and ort.exists():
        os.environ['DT_ORT_LIBRARY'] = str(ort)
        print(f'ONNX Runtime: {ort}')

    if args.keep:
        work = Path(args.keep).resolve()
        work.mkdir(parents=True, exist_ok=True)
        print(f'artifacts: {work} (--keep)')
    else:
        work = Path(tempfile.mkdtemp(prefix='immage-apply-dtdata-')).resolve()
        print(f'artifacts: {work} (temp; kept on failure)')

    jobs = itertools.count(9001)
    for fixture, kind in fixtures:
        scenarios = [('ok', scenario_success), ('corrupt', scenario_corrupt)]
        if not args.skip_merge_failure:
            scenarios.append(('merge', scenario_merge_failure))
        for tag, fn in scenarios:
            label = f'{tag}/{kind}'
            try:
                fn(work, engine, models, fixture, kind, point, next(jobs), args)
            except es.EngineDied as e:
                check(False, f'{label}: the engine died', str(e)[:300])
            except Exception as e:
                check(False, f'{label}: unexpected {type(e).__name__}', str(e)[:400])

    if FAILURES and not args.keep:
        print(f'\nartifacts kept for diagnosis: {work}')
    elif not FAILURES and not args.keep:
        shutil.rmtree(work, ignore_errors=True)

    print()
    if FAILURES:
        print(f'{len(FAILURES)} check(s) FAILED:')
        for f in FAILURES:
            print(f'  - {f}')
        return 1
    print('all lama-apply-dtdata checks passed; no GUI launched')
    return 0


if __name__ == '__main__':
    sys.exit(main())
