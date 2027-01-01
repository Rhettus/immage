#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Headless golden-reply check of the engine's JSON line protocol.

Starts build/bin/darktable-engine with temporary state and sends every
command (the `!g_strcmp0(cmd, ...)` names in _handle() and _read_requests()
of engine/main.c, read at run time and compared with COMMANDS below, so a
new or removed command fails the check until the script is updated) in four
states: no photo and an empty library, a library of two photos, a photo
open, and after `close`. Also an unknown command, a missing one, a line that
is not JSON, a request that is not an object, tagged requests that run on
the engine's thread pools, and the reader thread's cancels.

Each reply is normalized (timings, the temporary folder, the build's version
string and file times dropped or replaced; frame hashes numbered by first
use; the size of each file a request writes kept, and its hash too except
for exported JPEG and TIFF files and PDFs, which hold run-specific data) and `--record FILE` writes them, keyed by state and command;
`--compare FILE` diffs a later run against that file and exits 1 on any
difference. Use it to prove a refactor of the engine changes no reply.

It checks the protocol: member names, types, values and error texts, and the
frames' hashes on a tiny TIFF, on the CPU. It does not check a raw
photo's pixels, OpenCL, the AI models (none are given, so the ai_* commands
run only their error path), heavy work (HDR and panorama merges, Denoise,
Upload) beyond argument errors, nor timing. `quit` is sent last. No GUI is
launched and nothing is written outside a temporary folder.

`--fixtures DIR` writes the raw `ok` replies, per command, to DIR/<command>.json
(a list of {label, reply}) for the Rust layer's reply-type tests
(app/src-tauri/src/bindings.rs). Types stay real: only the temporary folder,
timings, hashes, ids and the build's version string are replaced, and long
arrays are cut to a few elements, so a run on any machine writes the same files.

    python3 -I verify/engine-protocol.py [--engine build/bin/darktable-engine]
        [--record FILE | --compare FILE | --fixtures DIR]"""
import argparse
import collections
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parent))
background = __import__('background-priority')
ROOT = background.ROOT

# every command the engine answers; keep in step with engine/main.c
COMMANDS = sorted('''
agx_auto agx_pick agx_presets ai_accel ai_denoise ai_denoise_preview ai_depth ai_mask aidenoise_cache aidenoise_cancel aidenoise_prepare aidenoise_status
ai_object analysis_preview baseline_end borders_pick before cancel_base cancel_render capture_times clip_embed close color_profiles enhance_apply enhance_check enhance_recipe
checker_analyze colorchecker_pick colorbalance_lgg_pick colormapping_acquire combine copy data_backup dtdata_sweep export export_formats export_hold export_release exposure_info exposure_pick faces_infer filmic_pick folder fonts forget forget_folder get
hdr_merge history history_discard hsl_custom import instance instances keywords keywords_set lenses lama_apply lama_apply_check lama_identity_check lama_remove liquify_get liquify_set location_set look lut_files lut_folder look_amount mask match_camera
mask_delete mask_map mask_rename masks merge_cancel meta meta_set module_schema module_state monochrome_pick
open opencl order order_info pano_merge pano_preview parity paste_batch points prefetch preview
colorbalance_pick colorequal_hue_pick colorequal_white_pick colorharmonizer_auto colorharmonizer_pick colorize_pick colorzones_pick channelmixerrgb_pick graduatednd_pick graduatednd_points presets print print_profile_add print_profiles printer printers profilegamma_auto profilegamma_pick quit range_map rasterfile_clear rasterfile_import rasterfile_info rawoverexposed
removal_masks remove_copy remove_inplace render rest rgblevels_pick rgbcurve_pick rgbcurve_set_values roundtrip_test sample satcurvergb_histogram satcurvergb_pick save set sidecars snapshot softproof spektra_fetch
spektra_packs spektra_stocks splittoning_pick spot_source spots spots_enable spots_fill style_forget subject_mask thumb thumb_threads tone_key tonecurve_pick toneequal_auto watermark_pick watermarks wb_presets xmp_read
unpack upright version zones
'''.split())

# members that vary from run to run or build to build
TIMING = re.compile(r'(^|_)(ms|seconds|elapsed)$')
VOLATILE = {'version': '<VERSION>', 'file_datetime': '<FILE-TIME>'}


def source_commands(engine_c):
    """The command names main.c's _handle() and _read_requests() compare."""
    text = engine_c.read_text()
    names = set()
    lines = text.split('\n')
    if 'static const eng_cmd_t _commands[] =' in lines:
        start = lines.index('static const eng_cmd_t _commands[] =')
        end = lines.index('};', start)
        for line in lines[start + 1:end]:
            m = re.match(r'\s*\{\s*"([a-z_0-9]+)"\s*,', line)
            if m:
                names.add(m.group(1))
        starts = ('static gpointer _read_requests(',)
    else:
        starts = ('static void _handle(', 'static gpointer _read_requests(')
    for start in starts:
        i = text.index(start)
        names |= set(re.findall(r'g_strcmp0\(cmd, "([^"]+)"\)', text[i:text.index('\n}\n', i)]))
    return sorted(names)


FIXTURE_TMP = '/tmp/immage-fixture'
DATED = '2026:10:31 23:59:58.125'
FIXTURE_KEEP = 4       # distinct reply shapes kept per command
FIXTURE_ITEMS = 3      # elements kept of a long array


def shape(value):
    """The member names and types of a reply, to keep fixtures that differ."""
    if isinstance(value, dict):
        return {k: shape(v) for k, v in value.items()}
    if isinstance(value, list):
        return [shape(value[0])] if value else []
    return type(value).__name__


class Req:
    """One request: its label, the JSON (or raw line), the files whose hash it
    records, whether it is tagged (answered by a pool thread), and whether the
    engine answers it at all."""

    def __init__(self, label, req, files=(), tagged=False, silent=False, raw=False):
        self.label, self.req, self.files = label, req, files
        self.tagged, self.silent, self.raw = tagged, silent, raw


def R(cmd, *files, label=None, **args):
    return Req(label or cmd, {'cmd': cmd} | args, files)


def T(cmd, *files, label=None, **args):
    return Req(label or cmd + ' (tagged)', {'cmd': cmd} | args, files, tagged=True)


PAGE = {'width': 6.0, 'height': 4.0}
AREA = {'x': 0.5, 'y': 0.5, 'width': 5.0, 'height': 3.0}
CIRCLE = {'type': 'ellipse', 'x': 0.5, 'y': 0.5, 'rx': 0.2, 'ry': 0.2}


def anywhere(img):
    """Requests whose reply does not depend on a photo being open: library,
    metadata, settings and information commands, and the argument errors of
    the heavy ones. `img` is a photo id that exists or not."""
    return [
        R('version'), R('opencl'), R('ai_accel'), R('fonts'), R('export_formats'), R('keywords'),
        R('data_backup', label='data_backup no path'),
        R('data_backup', path='{tmp}/no-such-folder/data.db', label='data_backup unwritable'),
        R('spektra_stocks'),
        R('spektra_packs'), R('spektra_packs', use='', label='spektra_packs darktable'),
        R('spektra_packs', use='89d780cd', label='spektra_packs not installed'),
        R('spektra_packs', use='../x', label='spektra_packs bad id'),
        R('spektra_fetch', label='spektra_fetch status'),
        R('spektra_fetch', action='cancel', label='spektra_fetch cancel'),
        R('spektra_fetch', action='bogus', label='spektra_fetch bogus'),
        R('print_profiles'), R('printers'),
        R('printer', label='printer none'),
        R('printer', name='immage-no-such-printer', label='printer unknown'),
        R('print_profile_add', label='print_profile_add none'),
        R('print_profile_add', path='{tmp}/none.icc', label='print_profile_add missing'),
        R('softproof', label='softproof default'),
        R('softproof', mode='bogus', label='softproof bogus'),
        R('softproof', mode='off', label='softproof off'),
        R('rawoverexposed', label='rawoverexposed default'),
        R('rawoverexposed', mode=99, label='rawoverexposed bogus mode'),
        R('rawoverexposed', colorscheme=99, label='rawoverexposed bogus colorscheme'),
        R('rawoverexposed', enabled=True, mode=1, colorscheme=2, threshold=1.25, label='rawoverexposed on'),
        R('rawoverexposed', enabled=False, mode=0, colorscheme=0, threshold=1.0, label='rawoverexposed off'),
        R('style_forget', label='style_forget none'),
        R('style_forget', name='immage-no-such-look', label='style_forget unknown'),
        R('history_discard', label='history_discard none'),
        R('snapshot', label='snapshot none'),
        R('snapshot', action='take', imgid=0, label='snapshot take not open'),
        R('snapshot', action='restore', id=999, label='snapshot restore unknown'),
        R('snapshot', action='delete', id=999, label='snapshot delete unknown'),
        R('paste_batch', label='paste_batch none'),
        R('paste_batch', action='begin', token=1, label='paste_batch begin empty'),
        R('paste_batch', action='begin', token=1, imgids=[0], label='paste_batch begin missing'),
        R('paste_batch', action='undo', token=77, label='paste_batch unknown token'),
        R('paste_batch', action='rebase', token=77, imgids=[1], label='paste_batch rebase unknown token'),
        R('export_hold', job=5, imgids=[0]),
        R('folder', label='folder none'),
        R('folder', path='{tmp}/no-such-folder', label='folder missing'),
        R('folder', path='{tmp}/empty', label='folder empty'),
        R('unpack', label='unpack none'),
        R('unpack', archive='{tmp}/none.zip', dir='{out}/unpacked', label='unpack missing'),
        R('import', label='import none'),
        R('import', files=['{tmp}/no-such.tif'], label='import missing'),
        R('prefetch', imgid=0),
        R('prefetch', imgids=[0, 0], label='prefetch list'),
        R('rest', label='rest none'),
        R('meta', imgid=0, label='meta unknown'),
        R('aidenoise_status', imgids=[0], label='aidenoise_status unknown'),
        # not 0, which is the open photo: that one is prepared, and answers later
        R('aidenoise_prepare', imgid=987654, tag=1, label='aidenoise_prepare unknown'),
        R('aidenoise_cache', label='aidenoise_cache'),
        R('aidenoise_cancel', label='aidenoise_cancel idle'),
        R('keywords_set', imgid=0, add=['x'], label='keywords_set unknown'),
        R('meta_set', imgid=0, label='meta_set unknown'),
        R('location_set', imgid=0, expected=None, after=None, label='location_set unknown'),
        R('capture_times', label='capture_times none'),
        R('capture_times', entries=[{'imgid': 0, 'before': '', 'after': ''}],
          label='capture_times stale'),
        R('thumb', imgid=0, label='thumb no out'),
        R('analysis_preview', imgid=0, subject='bogus', out='{out}/a-bad.jpg',
          label='analysis_preview invalid subject'),
        R('thumb', '{out}/t-missing.rgba', imgid=0, size=64, out='{out}/t-missing.rgba',
          label='thumb unknown'),
        R('copy', imgid=0, label='copy unknown'),
        R('remove_copy', imgid=0, label='remove_copy unknown'),
        R('forget', imgid=0, label='forget unknown'),
        R('xmp_read', imgid=0, path='{tmp}/no-such.xmp', label='xmp_read unknown'),
        R('xmp_read', imgid=img, path='{tmp}/no-such.xmp', label='xmp_read no file'),
        R('sidecars', imgid=0, label='sidecars unknown'),
        R('export', imgid=0, label='export no out'),
        R('export', imgid=0, out='{out}/e.jpg', label='export invalid id'),
        R('export', imgid=img, out='{out}/e.jpg', format='bogus', label='export bad format'),
        R('export', imgid=img, out='{out}/e.jpg', transient=True, quality=50,
          label='export transient mismatch'),
        R('export_release', label='export_release'),
        R('print', label='print none'),
        R('print', imgid=0, pdf='{out}/p.pdf', label='print no page'),
        R('print', imgid=0, printer='immage-no-such-printer', page=PAGE,
          label='print unknown printer'),
        R('print', pages=[], pdf='{out}/p.pdf', page=PAGE, label='print empty sheet'),
        R('hdr_merge', label='hdr_merge none'),
        R('hdr_merge', imgids=[0], label='hdr_merge invalid'),
        R('pano_merge', label='pano_merge none'),
        R('pano_merge', imgids=[0, 0], label='pano_merge invalid'),
        R('pano_preview', imgids=[img], label='pano_preview one'),
        R('lama_remove', imgid=0, rects=[], label='lama_remove untagged rejected'),
        R('lama_identity_check', imgid=0, rects=[], label='lama_identity_check untagged rejected'),
        R('lama_apply', imgid=0, rects=[], label='lama_apply untagged rejected'),
        R('lama_apply_check', label='lama_apply_check untagged rejected'),
        R('enhance_apply', label='enhance_apply untagged rejected'),
        R('remove_inplace', label='remove_inplace untagged rejected'),
        R('removal_masks', label='removal_masks untagged rejected'),
        R('roundtrip_test', label='roundtrip_test no path'),
    ]


def photo_edits(img):
    """Requests on the open photo's edit: every one answers `no image open`
    with none."""
    return [
        R('checker_analyze', chart=0, layout=True, label='checker_analyze chart layout'),
        R('checker_analyze', box=[0.1, 0.1, 0.9, 0.1, 0.9, 0.9, 0.1, 0.9], scale=0.9,
          label='checker_analyze profile estimate'),
        R('history'), R('history', saved=True, label='history saved'),
        R('get', label='get none'),
        R('get', modules={'exposure': ['exposure']}, label='get exposure'),
        R('get', modules={'nosuchmodule': []}, label='get unknown module'),
        R('set', label='set none'),
        R('set', op='exposure', enabled=True, params={'exposure': 0.5}, label='set exposure'),
        R('set', op='nosuchmodule', enabled=True, label='set unknown module'),
        R('set', op='exposure', field='nosuchfield', value=1, label='set unknown field'),
        R('module_state', label='module_state none'),
        R('module_state', op='exposure', label='module_state exposure'),
        R('module_state', op='exposure', enabled=False, label='module_state off'),
        R('module_state', op='exposure', enabled=True, label='module_state on'),
        R('module_state', op='nosuchmodule', label='module_state unknown'),
        R('module_schema', label='module_schema none'),
        R('module_schema', op='nosuchmodule', label='module_schema unknown'),
        R('module_schema', op='exposure', label='module_schema exposure'),
        R('module_schema', op='tonecurve', label='module_schema tonecurve'),
        R('instances'),
        R('presets', op='exposure', priority=0, label='presets exposure'),
        R('presets', op='nosuchmodule', priority=0, label='presets unknown'),
        R('module_state', op='exposure', priority=0, preset='no such preset', label='module_state preset unknown'),
        R('module_state', op='exposure', priority=0, preset='_builtin_magic lantern defaults', reset=True, label='module_state preset and reset'),
        R('instance', label='instance none'),
        R('order_info'),
        R('order', label='order none'),
        R('order', modules=[], label='order wrong count'),
        R('order', modules=[{'op': 'nosuchmodule', 'priority': 0}], label='order unknown module'),
        R('order', reset=True, label='order reset'),
        R('instance', action='new', op='exposure', priority=0, label='instance new'),
        R('instance', action='rename', op='exposure', priority=1, name='second', label='instance rename'),
        R('instance', action='move', op='exposure', priority=1, other=0, after=False, label='instance move'),
        R('instance', action='delete', op='exposure', priority=0, label='instance delete first'),
        R('instance', action='delete', op='exposure', priority=1, label='instance delete'),
        R('instance', action='restore', op='exposure', priority=1, label='instance restore'),
        R('instance', action='nosuch', op='exposure', priority=0, label='instance unknown action'),
        R('set', op='exposure', priority=7, enabled=True, params={'exposure': 0.5},
          label='set exposure priority unknown'),
        R('set', op='exposure', priority=1, instance='x', params={'exposure': 0.5},
          label='set exposure priority and instance'),
        R('get', modules={'exposure@7': ['exposure']}, label='get exposure priority unknown'),
        R('get', modules={'exposure@0': ['exposure']}, label='get exposure priority 0'),
        R('color_profiles'), R('dtdata_sweep'), R('lenses'), R('wb_presets'), R('lut_files', folder='{tmp}/luts'), R('lut_folder', folder=''), R('thumb_threads', threads=2), R('watermarks'),
        R('rasterfile_info'), R('rasterfile_import', label='rasterfile_import none'), R('rasterfile_clear'),
        R('liquify_get'), R('liquify_set', label='liquify_set none'),
        R('render', '{out}/r.ppm', width=64, height=48, out='{out}/r.ppm', label='render ppm'),
        R('render', '{out}/r.rgba', width=64, height=48, rgba='{out}/r.rgba', label='render rgba'),
        R('render', '{out}/r.ppm', width=32, height=24, scale=1.0, x=8, y=8, out='{out}/r.ppm',
          label='render zoomed'),
        R('render', '{out}/r.ppm', width=64, height=48, draft=True, out='{out}/r.ppm',
          label='render draft'),
        R('render', '{out}/r.ppm', width=64, height=48, base=True, id=0, out='{out}/r.ppm',
          label='render base'),
        R('render', '{out}/r.ppm', width=64, height=48, skip=['exposure'], out='{out}/r.ppm',
          label='render skip'),
        R('render', width=64, height=48, have=['0000000000000000'], label='render have'),
        R('render', width=64, height=48, out='{tmp}/no-such-folder/r.ppm', label='render unwritable'),
        R('mask', label='mask none'),
        R('mask', name='m1', shapes=[CIRCLE], label='mask add'),
        R('mask', name='m2', shapes=[{'type': 'bogus'}], label='mask bad shape'),
        R('combine', label='combine none'),
        R('combine', name='c1', members=[{'mask': 'nosuchmask'}], label='combine unknown mask'),
        R('combine', name='c1', members=[{'mask': 'm1'}], label='combine add'),
        R('masks', label='masks none'),
        R('masks', fields={}, label='masks empty'),
        R('set', op='exposure', instance='m1', mask='m1', enabled=True, params={'exposure': 0.5},
          label='set masked exposure'),
        R('masks', fields={'exposure': ['exposure']}, label='masks instance'),
        R('mask_map', label='mask_map none'),
        R('mask_map', '{out}/m.rgba', name='m1', width=32, height=24, out='{out}/m.rgba',
          label='mask_map m1'),
        R('mask_rename', label='mask_rename none'),
        R('mask_rename', name='m1', to='m3', label='mask_rename'),
        R('mask_rename', name='nosuchmask', to='m4', label='mask_rename unknown'),
        R('mask_delete', label='mask_delete none'),
        R('mask_delete', name='c1', label='mask_delete c1'),
        R('mask_delete', name='m3', label='mask_delete m3'),
        R('mask_delete', name='nosuchmask', label='mask_delete unknown'),
        R('spots'), R('spots_enable', on=False, label='spots_enable off'),
        R('spots', spots=[{'type': 'circle', 'x': 0.5, 'y': 0.5, 'r': 0.1, 'sx': 0.3, 'sy': 0.3,
                           'mode': 'clone', 'feather': 0.5, 'opacity': 100},
                          {'type': 'brush', 'points': [[0.2, 0.2], [0.4, 0.3]], 'size': 0.05, 'sx': 0.6,
                           'sy': 0.6, 'mode': 'heal', 'feather': 0.5, 'opacity': 100}],
          label='spots set'),
        R('spots', label='spots read'),
        R('spots', spots=[{'type': 'circle', 'x': 0.5, 'y': 0.5, 'r': 0.1, 'sx': 0.3, 'sy': 0.3,
                           'mode': 'heal', 'feather': 0.5, 'opacity': 1},
                          {'type': 'circle', 'x': 0.4, 'y': 0.4, 'r': 0.1, 'mode': 'fill', 'fill_mode': 1,
                           'fill_color': [0.5, 0.3, 0.2], 'fill_brightness': 0.1, 'feather': 0.5, 'opacity': 1},
                          {'type': 'brush', 'points': [[0.2, 0.2], [0.4, 0.3]], 'size': 0.05, 'mode': 'blur',
                           'blur_type': 1, 'blur_radius': 12.5, 'feather': 0.5, 'opacity': 1}],
          label='spots set with fill and blur'),
        R('spots_fill', label='spots_fill read'),
        R('spots_fill', blend='normal', opacity=49, ranges=[{'type': 'color', 'hue': 0.05, 'width': 0.1,
                                                          'feather': 0.05, 'chroma': 0.002}],
          label='spots_fill set'),
        R('spots_fill', blend='screen', label='spots_fill unknown blend'),
        R('spot_source', spot={'type': 'circle', 'x': 0.5, 'y': 0.5, 'r': 0.1, 'mode': 'fill'},
          label='spot_source fill'),
        R('sample', stage='retouch', label='sample retouch'),
        R('spots_enable', on=False, label='spots_enable off with fill'),
        R('spots', spots=[], label='spots clear with fill'),
        R('spot_source', label='spot_source none'),
        R('spot_source', spot={'type': 'circle', 'x': 0.5, 'y': 0.5, 'radius': 0.1},
          label='spot_source circle'),
        R('sample', label='sample default'),
        R('sample', x=0.25, y=0.75, box=[0.2, 0.2, 0.4, 0.4], label='sample box'),
        R('hsl_custom', label='hsl_custom read empty'),
        R('hsl_custom', colors=[{'id': 1, 'ucsHue': 0.5, 'fulcrum': 0.1845, 'hue': 10.0,
                                 'saturation': 20.0, 'lightness': -5.0, 'uniformity': 15.0,
                                 'hidden': False,
                                 'range': {'type': 'color', 'hue': 0.5, 'width': 0.05, 'feather': 0.04, 'chroma': 0.01}},
                                {'id': 2, 'ucsHue': 0.2, 'fulcrum': 0.1845, 'hue': 0.0,
                                 'saturation': 0.0, 'lightness': 0.0, 'uniformity': 0.0,
                                 'hidden': False, 'range': None}],
          label='hsl_custom set global'),
        R('hsl_custom', bwMode=True, label='hsl_custom bwMode on'),
        R('hsl_custom', bwMode=False, label='hsl_custom bwMode off'),
        R('hsl_custom', colors=[], label='hsl_custom clear global'),
        R('checker_analyze', chart=6, layout=True, label='checker_analyze unknown chart'),
        R('checker_analyze', box=[0.5] * 8, label='checker_analyze invalid box'),
        R('colormapping_acquire', which='source', n=3, label='colormapping_acquire source'),
        R('colormapping_acquire', which='target', n=5, label='colormapping_acquire target'),
        R('colormapping_acquire', which='bogus', n=3, label='colormapping_acquire unknown side'),
        R('colormapping_acquire', which='source', n=9, label='colormapping_acquire too many clusters'),
        R('match_camera', fields=['curve_gamma'], label='match_camera without a camera JPEG'),
        R('tone_key'), R('agx_auto', label='agx_auto without agx'),
        R('set', op='agx', enabled=True, params={}, label='set agx'), R('agx_auto'),
        R('upright', label='upright default'),
        R('upright', mode='bogus', label='upright bogus mode'),
        R('points', label='points none'),
        R('points', points=[[0.5, 0.5], [0.1, 0.9]], to='shown', label='points shown'),
        R('points', points=[[0.5, 0.5]], to='input', label='points input'),
        R('range_map', label='range_map none'),
        R('range_map', '{out}/rm.rgba', ranges=[{'type': 'luminance', 'lo': -2, 'hi': 2}],
          width=16, height=12, out='{out}/rm.rgba', label='range_map luminance'),
        R('zones', label='zones none'),
        R('zones', '{out}/z.rgba', width=16, height=12, out='{out}/z.rgba', label='zones before'),
        R('zones', width=0, height=12, out='{out}/z.rgba', label='zones empty'),
        R('look', label='look none'),
        R('look', path='{tmp}/no-such-look.dtstyle', label='look missing'),
        R('look_amount', amount=50.0),
        R('agx_presets', label='agx_presets none'),
        R('agx_presets', fields=[], label='agx_presets empty'),
        R('preview', label='preview none'),
        R('preview', '{out}/pv.rgba', rgba='{out}/pv.rgba', width=32, height=24,
          label='preview rgba'),
        R('parity', size=64, self=True, label='parity self'),
        R('parity', size=64, label='parity opencl'),
        R('ai_object', label='ai_object none'),
        R('ai_object', kind='subject', label='ai_object subject'),
        R('ai_object', kind='subject', tag=1, label='ai_object tagged'),
        R('ai_mask', kind='sky', label='ai_mask sky'),
        R('ai_depth', label='ai_depth'),
        R('ai_denoise', strength=1.0, label='ai_denoise'),
        R('ai_denoise_preview', out='{out}/dn.rgba', label='ai_denoise_preview'),
        R('before', on=True, label='before on'), R('before', on=False, label='before off'),
        R('baseline_end'),
        R('save'),
        R('module_state', op='exposure', priority=0, preset='_builtin_magic lantern defaults', label='module_state preset'),
    ]


def photo_files(img):
    """The photo's own commands, with files written to the temporary folder."""
    return [
        R('meta', imgid=img),
        R('sidecars', imgid=img),
        R('thumb', '{out}/t.rgba', imgid=img, size=64, out='{out}/t.rgba'),
        R('thumb', '{out}/t.rgba', imgid=img, size=64, proof=True, out='{out}/t.rgba',
          label='thumb proof'),
        R('thumb', imgid=img, size=64, label='thumb no out'),
        R('export', '{out}/e.jpg', imgid=img, out='{out}/e.jpg', label='export jpeg'),
        R('export', '{out}/e.tif', imgid=img, out='{out}/e.tif', format='tiff', bpp=8,
          label='export tiff'),
        R('export', '{out}/e.jpg', imgid=img, out='{out}/e.jpg', transient=True, quality=85,
          label='export transient'),
        R('print', '{out}/p.pdf', imgid=img, pdf='{out}/p.pdf', page=PAGE, area=AREA,
          label='print pdf'),
        R('print', '{out}/s.pdf', pages=[{'cells': []}], pdf='{out}/s.pdf', page=PAGE,
          label='print sheet pdf'),
        R('print', imgid=img, pdf='{out}/p.pdf', page=PAGE, area={'x': 0, 'y': 0, 'width': 99, 'height': 1},
          label='print area off page'),
        R('hdr_merge', imgids=[img], label='hdr_merge one'),
        R('pano_merge', imgids=[img], label='pano_merge one'),
        R('prefetch', imgid=img, label='prefetch photo'),
        R('keywords_set', imgid=img, add=['golden', 'golden/child'], label='keywords_set add'),
        R('keywords'),
        R('keywords_set', imgid=img, remove=['golden'], label='keywords_set remove'),
        R('meta_set', imgid=img, location={'latitude': 1.5, 'longitude': 2.5}, label='meta_set location'),
        R('meta_set', imgid=img, location={'latitude': 'x'}, label='meta_set bad location'),
        R('meta_set', imgid=img, location=None, label='meta_set clear location'),
        R('meta', imgid=img, label='meta after edits'),
        R('capture_times', entries=[{'imgid': img, 'before': '', 'after': ''}],
          label='capture_times no time'),
        R('export_hold', job=6, imgids=[img], label='export_hold photo'),
        R('paste_batch', action='begin', token=2, imgids=[img, img], label='paste_batch duplicate'),
    ]


def tagged(img):
    """Requests handed to the engine's thread pools, answered with their tag,
    and the reader thread's cancels (no reply of their own)."""
    return [
        T('thumb', '{out}/tt.rgba', imgid=img, size=64, out='{out}/tt.rgba'),
        T('analysis_preview', '{out}/ta.jpg', imgid=img, subject='edited', out='{out}/ta.jpg'),
        T('analysis_preview', imgid=img, subject='bogus', out='{out}/ta.jpg',
          label='analysis_preview tagged invalid subject'),
        T('analysis_preview', imgid=img, subject='original', label='analysis_preview tagged no out'),
        T('clip_embed', tower='bogus', model_root='{tmp}/no-model', input='{tmp}/no-input',
          label='clip_embed tagged invalid'),
        T('clip_embed', tower='text', model_root='/', input='/no-such-clip-tensor',
          label='clip_embed tagged missing tensor'),
        T('faces_infer', model_root='{tmp}/no-model', model_id='bogus', model_file='none.onnx',
          input='{tmp}/no-input', label='faces_infer tagged invalid'),
        T('subject_mask', input='{tmp}/no-input', out='{out}/ts.png', width=0, height=0,
          label='subject_mask tagged invalid'),
        T('export', '{out}/te.jpg', imgid=img, out='{out}/te.jpg'),
        T('export', imgid=0, out='{out}/te.jpg', label='export tagged invalid id'),
        T('export_release', job=9),
        T('lama_remove', job=9, imgid=img, rects=[], label='lama_remove tagged no hold'),
        T('lama_identity_check', job=9, imgid=img, rects=[], label='lama_identity_check tagged no hold'),
        T('lama_apply', job=9, imgid=img, rects=[], label='lama_apply tagged no hold'),
        T('lama_apply_check', label='lama_apply_check tagged no target'),
        T('enhance_check', imgid=0, label='enhance_check tagged no photo'),
        T('enhance_recipe', label='enhance_recipe tagged no path'),
        T('enhance_recipe', path='{tmp}/no-photo.tif', label='enhance_recipe tagged not an enhanced DNG'),
        T('enhance_apply', job=9, imgid=img, label='enhance_apply tagged no hold'),
        T('remove_inplace', job=9, imgid=img, rects=[], label='remove_inplace tagged no hold'),
        T('removal_masks', imgid=img, params='', label='removal_masks tagged none'),
        T('roundtrip_test', label='roundtrip_test tagged no path'),
        T('print', imgid=0, page=PAGE, label='print tagged no target'),
        T('hdr_merge', imgids=[], label='hdr_merge tagged none'),
        T('pano_merge', imgids=[], label='pano_merge tagged none'),
        T('pano_preview', imgids=[], label='pano_preview tagged none'),
        T('import', files=['{tmp}/photos/a.tif'], job=3),
        T('import', files=['{tmp}/no-such.tif'], job=4, label='import tagged missing'),
        Req('cancel_base', {'cmd': 'cancel_base', 'id': 1}, silent=True),
        Req('cancel_render', {'cmd': 'cancel_render', 'id': 1}, silent=True),
        Req('merge_cancel', {'cmd': 'merge_cancel', 'job': 1}, silent=True),
    ]


def malformed():
    return [
        Req('unknown cmd', {'cmd': 'immage-no-such-command'}),
        Req('missing cmd', {'no': 'cmd'}),
        Req('cmd not a string', {'cmd': 7}),
        Req('invalid json', '{"cmd": "version"', raw=True),
        Req('not an object', '[1, 2]', raw=True),
        Req('rid not an int', {'cmd': 'version', 'rid': 'x'}),
    ]


def library_work(a, b, copy):
    """With no photo open and photos in the library: copies, forgetting."""
    return [
        R('keywords_set', imgid=a, add=['one'], label='keywords_set add'),
        R('capture_times', entries=[{'imgid': a, 'before': '', 'after': ''}], label='capture_times'),
        R('copy', imgid=a, label='copy a'),
        R('sidecars', imgid=a, label='sidecars after copy'),
        R('meta', imgid=copy, label='meta copy'),
        R('remove_copy', imgid=copy, label='remove_copy copy'),
        R('folder', path='{tmp}/photos', recursive=True, label='folder recursive'),
        R('forget', imgid=b, label='forget b'),
        R('meta', imgid=b, label='meta forgotten'),
    ]


class Engine:
    """The engine child and its replies, by line."""

    def __init__(self, binary, work):
        self.log_path = work / 'engine.log'
        self.log = self.log_path.open('w')
        args = [str(binary.resolve()), '--core', '--configdir', str(work / 'config'),
                '--cachedir', str(work / 'cache'), '--conf', 'opencl=false',
                '--conf', 'resourcelevel=0']
        env = os.environ | {'XDG_DATA_HOME': str(work / 'data'), 'OMP_NUM_THREADS': '2'}
        self.child = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=self.log, text=True, env=env)
        self.fd = self.child.stdout.fileno()
        self.sel = selectors.DefaultSelector()
        self.sel.register(self.child.stdout, selectors.EVENT_READ)
        self.pending = b''
        self.replies = collections.deque()

    def write(self, line):
        self.child.stdin.write(line + '\n')
        self.child.stdin.flush()

    def read(self, timeout):
        """The next reply line, parsed, or None on timeout."""
        end = time.monotonic() + timeout
        while True:
            if b'\n' in self.pending:
                line, _, self.pending = self.pending.partition(b'\n')
                if line.strip():
                    return json.loads(line)
                continue
            left = end - time.monotonic()
            if left <= 0 or not self.sel.select(left):
                return None
            data = os.read(self.fd, 1 << 16)
            if not data:
                self.log.flush()
                tail = self.log_path.read_text(errors='replace').splitlines()[-15:]
                raise AssertionError('engine closed its output; its log ends:\n' + '\n'.join(tail))
            self.pending += data

    def stop(self):
        if self.child.poll() is None:
            self.child.kill()
        self.child.wait(timeout=30)
        self.log.close()


class Run:
    def __init__(self, args, work):
        self.work = work
        self.tmp = str(work.resolve())
        self.out = work / 'out'
        self.rid = 0
        self.timeout = args.timeout
        self.engine = Engine(args.engine, work)
        self.results = {}
        self.counts = collections.Counter()
        self.commands = set()
        self.hashes = {}
        self.fixtures = {}
        self.last_token = 0

    def norm(self, value, key=None):
        if isinstance(value, dict):
            return {k: self.norm(v, k) for k, v in value.items() if not TIMING.search(k)}
        if isinstance(value, list):
            # watermarks' folders, which are the build's and the user's
            return ['<DIR>'] * len(value) if key == 'dirs' else [self.norm(v) for v in value]
        if key == 'hash' and isinstance(value, str):
            # a frame's hash differs from run to run; which frames share one does not
            return self.hashes.setdefault(value, f'<HASH-{len(self.hashes) + 1}>')
        if isinstance(value, str):
            return VOLATILE.get(key, value.replace(self.tmp, '<TMP>'))
        return VOLATILE.get(key, value) if key in VOLATILE else value

    def fixture(self, value, key=None):
        """A reply as a fixture: real member types, run-specific values fixed."""
        if isinstance(value, dict):
            return {k: self.fixture(v, k) for k, v in value.items() if k not in ('rid', 'tag')}
        if isinstance(value, list):
            if key == 'dirs':
                return ['<DATADIR>/watermarks', '<CONFIGDIR>/watermarks']
            return [self.fixture(v) for v in value[:FIXTURE_ITEMS]]
        if key == 'hash' and isinstance(value, str):
            n = self.hashes.setdefault(value, f'<HASH-{len(self.hashes) + 1}>')
            return f'{int(n[6:-1]):016x}'
        if isinstance(value, float) and key and TIMING.search(key):
            return 0.0
        if isinstance(value, str):
            if key == 'version':
                return '<version>'
            if key == 'file_datetime':
                return '2000-01-01 00:00:00'
            return value.replace(self.tmp, FIXTURE_TMP)
        if isinstance(value, int) and not isinstance(value, bool) and key and TIMING.search(key):
            return 0
        return value

    def keep_fixture(self, cmd, label, reply):
        if not cmd or reply.get('ok') is not True:
            return
        reply = self.fixture(reply)
        kept = self.fixtures.setdefault(cmd, [])
        sig = json.dumps(shape(reply), sort_keys=True)
        # location_set's outcomes carry different nullable before/after/current
        # shapes; keep them all rather than letting the first four hide one.
        limit = 8 if cmd == 'location_set' else FIXTURE_KEEP
        if len(kept) < limit and all(sig != k[0] for k in kept):
            kept.append((sig, {'label': label, 'reply': reply}))

    def fill(self, value):
        if isinstance(value, dict):
            return {k: self.fill(v) for k, v in value.items()}
        if isinstance(value, list):
            return [self.fill(v) for v in value]
        if isinstance(value, str):
            return value.replace('{tmp}', self.tmp).replace('{out}', str(self.out))
        return value

    def files(self, names):
        """What a request wrote: each file's size and hash. The photo's own
        folder is not listed, and the files are removed after."""
        found = {}
        for name in names:
            path = Path(self.fill(name))
            if path.is_file():
                data = path.read_bytes()
                found[path.name] = {'bytes': len(data)}
                # exported files and PDFs carry times and ids that differ per run
                if path.suffix not in ('.jpg', '.tif', '.pdf'):
                    found[path.name]['sha256'] = hashlib.sha256(data).hexdigest()
        shutil.rmtree(self.out, ignore_errors=True)
        self.out.mkdir()
        return found

    def send(self, req):
        if req.raw:
            self.engine.write(req.req)
            return
        data = self.fill(req.req)
        if data.get('token') == '<last-token>':
            data['token'] = self.last_token
        if not req.silent:
            self.rid += 1
            if data.get('rid') is None and 'rid' not in data:
                data['rid'] = self.rid
        if req.tagged:
            self.rid += 1
            data['tag'] = 1000 + self.rid
        self.engine.write(json.dumps(data))

    def collect(self, req):
        """The replies a request gets: its one untagged reply, or for a
        tagged one the replies carrying its tag up to the last."""
        replies = []
        if req.silent:
            # nothing answers a cancel: a later request's reply is the next
            # line, so a line that comes first is the answer to this
            self.engine.write(json.dumps({'cmd': 'version', 'rid': 0}))
            first = self.engine.read(self.timeout)
            return [first] if first and first.get('rid') != 0 else []
        while True:
            reply = self.engine.read(self.timeout)
            if reply is None:
                raise AssertionError(f'no reply in {self.timeout:.0f} s to {req.req}; the engine is stuck')
            replies.append(reply)
            if not req.tagged or 'tag' not in reply or 'ok' not in reply:
                if not req.tagged or 'tag' not in reply:
                    return replies
                continue
            if reply['ok'] is False or not ({'progress', 'step', 'stage'} & set(reply)):
                return replies

    def run_one(self, state, req):
        cmd = req.req['cmd'] if isinstance(req.req, dict) and isinstance(req.req.get('cmd'), str) else None
        if cmd:
            self.commands.add(cmd)
        self.send(req)
        replies = self.collect(req)
        if cmd == 'paste_batch' and replies and 'token' in replies[0]:
            self.last_token = replies[0]['token']
        record = {'replies': [self.norm(r) for r in replies]}
        if req.files:
            record['files'] = self.files(req.files)
        elif self.out.exists() and any(self.out.iterdir()):
            shutil.rmtree(self.out)
            self.out.mkdir()
        key = f'{state} / {req.label}'
        for r in replies:
            self.keep_fixture(cmd, key, r)
        while key in self.results:
            key += ' again'
        self.results[key] = record
        self.counts[state] += 1
        return replies

    def state(self, name, reqs):
        for req in reqs:
            self.run_one(name, req)

    def rating_toggle_cases(self):
        """Setting the rating or reject flag a photo already has keeps it:
        darktable toggles one star and reject, `meta_set` is absolute."""
        def ask(cmd, **fields):
            reply = self.run_one('7 ratings', R(cmd, **fields))[0]
            assert reply['ok'], reply
            return reply

        photo = Path(self.tmp) / 'ratings.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('import', files=[str(photo)])['images'][0]['imgid']

        def marks():
            image = ask('meta', imgid=imgid)['image']
            return image['rating'], image['rejected'], image['labels']

        def put(want, **fields):
            ask('meta_set', imgid=imgid, **fields)
            got = marks()
            assert got[:len(want)] == want, f'meta_set {fields}: {got}, wanted {want}'

        put((1, False), rating=1)
        put((1, False), rating=1)
        # an Auto Cull apply and its undo send all three of a photo's marks
        put((1, False, 2), rating=1, rejected=False, labels=2)
        put((1, False, 0), rating=1, rejected=False, labels=0)
        put((1, False), rejected=False)
        ask('meta_set', imgid=imgid, rejected=True)
        rejected = marks()
        assert rejected[1], rejected
        put(rejected, rejected=True)
        put(rejected, rejected=True, labels=0)
        put((1, False), rating=1, rejected=False)
        ask('meta_set', imgid=imgid, rejected=True)
        # undoing a metadata paste restores the stars beside the reject flag
        token = ask('paste_batch', action='begin-metadata-only', imgids=[imgid])['token']
        put((1, False), rating=1, rejected=False)
        ask('paste_batch', action='commit', token=token)
        ask('paste_batch', action='undo', token=token)
        assert marks() == rejected, f'undo: {marks()}, wanted {rejected}'
        put((1, False), rating=1, rejected=False)
        ask('paste_batch', action='release', token=token)

    def exposure_area_cases(self):
        def ask(cmd, **fields):
            return self.run_one('8 Exposure mapping', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'exposure-area.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='exposure', enabled=True,
                   params={'mode': 0, 'exposure': 0, 'black': 0, 'compensate_exposure_bias': 0})['ok']
        instance = next(m for m in ask('instances')['instances'] if m['op'] == 'exposure' and m['priority'] == 0)
        identity = dict(imgid=imgid, priority=0, name=instance['name'])
        info = ask('exposure_info', **identity)
        assert info['ok'] and info['highlight_bias'] == 0 and info['computed_ec'] is None, info
        box = [.15, .15, .85, .85]
        result = ask('exposure_pick', **identity, box=box, target_lightness=50)
        assert result['ok'] and abs(result['input_lightness'] - result['output_lightness']) < .01, result
        assert ask('set', op='exposure', priority=0, enabled=True,
                   params={key: result[key] for key in ('exposure', 'black')})['ok']
        measured = ask('exposure_pick', **identity, box=box, target_lightness=50, label='measure adjusted area')
        assert measured['ok'] and abs(measured['output_lightness'] - 50) < .01, measured
        zero = ask('exposure_pick', **identity, box=box, target_lightness=0, label='zero target')
        assert zero['ok'] and zero['exposure'] is None and zero['black'] is None, zero
        assert not ask('exposure_pick', **identity, box=box, target_lightness=101, label='invalid target')['ok']
        assert not ask('exposure_pick', **identity, box=[1, 1, 0, 0], target_lightness=50, label='invalid rectangle')['ok']

    def rgblevels_cases(self):
        def ask(cmd, **fields):
            return self.run_one('8 RGB levels', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'rgblevels.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='rgblevels', enabled=True,
                   params={'autoscale': 0, 'levels[0][0]': 0, 'levels[0][1]': .5, 'levels[0][2]': 1})['ok']
        target = next(m for m in ask('instances')['instances'] if m['op'] == 'rgblevels')
        identity = {k: target[k] for k in ('priority', 'name')} | {'imgid': imgid}

        def levels(reply, channel):
            assert reply['ok'], reply
            return [reply[f'levels[{channel}][{k}]'] for k in range(3)]

        auto = levels(ask('rgblevels_pick', **identity, channel=0, mode=0), 0)
        assert 0 <= auto[0] <= auto[1] <= auto[2] <= 1, auto
        assert abs(auto[1] - (auto[0] + auto[2]) / 2) < 1e-6
        box = [.1, .1, .4, .4]
        region = levels(ask('rgblevels_pick', **identity, channel=0, mode=0, box=box), 0)
        assert auto[0] <= region[0] <= region[2] <= auto[2], region
        for mode in (1, 2, 3):
            pick = levels(ask('rgblevels_pick', **identity, channel=0, mode=mode, box=[.25, .25, .25, .25]), 0)
            for k in range(3):
                if k != mode - 1:
                    assert pick[k] == [0, .5, 1][k], pick
        assert ask('set', op='rgblevels', params={'autoscale': 1})['ok']
        for channel in range(3):
            levels(ask('rgblevels_pick', **identity, channel=channel, mode=0), channel)
        assert not ask('rgblevels_pick', **identity, channel=3, mode=0)['ok']
        assert not ask('rgblevels_pick', **identity, channel=0, mode=1)['ok']
        assert not ask('rgblevels_pick', **(identity | {'name': 'wrong'}), channel=0, mode=0)['ok']
        ask('close')

    def filmic_cases(self):
        def ask(cmd, **fields):
            return self.run_one('8 Filmic RGB', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'filmic.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='filmicrgb', enabled=True, params={'custom_grey': 1})['ok']
        target = next(m for m in ask('instances')['instances'] if m['op'] == 'filmicrgb')
        identity = {k: target[k] for k in ('priority', 'name')} | {'imgid': imgid}
        key = f"filmicrgb@{target['priority']}"
        def graph():
            return ask('get', modules={key: []})['modules'][key]

        original = graph()
        for field in ('filmic_curve', 'filmic_mapping'):
            assert len(original[field]) == 201 and all(0 <= v <= 1 for v in original[field])
        assert len(original['filmic_saturation']) == 201
        assert len(original['filmic_ranges']) == 33
        assert original['filmic_mapping'] != original['filmic_curve']
        assert ask('set', op='filmicrgb', params={'contrast': 2.0})['ok']
        edited = graph()
        for field in ('filmic_curve', 'filmic_mapping', 'filmic_ranges'):
            assert edited[field] != original[field], field
        assert ask('set', op='filmicrgb', params={'version': 0, 'saturation': -10})['ok']
        legacy = graph()
        assert legacy['filmic_curve_info'][9] == 1
        assert legacy['filmic_saturation'] != edited['filmic_saturation']
        assert ask('set', op='filmicrgb', params={'version': 4})['ok']
        assert graph()['filmic_curve_info'][9] == 0
        auto = ask('filmic_pick', **identity, mode=0, label='auto levels')
        assert auto['ok'] and auto['black_point_source'] < 0 < auto['white_point_source'], auto
        for mode in (1, 2, 3):
            pick = ask('filmic_pick', **identity, mode=mode, box=[.1, .1, .4, .4], label=f'pick mode {mode}')
            assert pick['ok'] and 1 <= pick['output_power'] <= 10, pick
        assert not ask('filmic_pick', **identity, mode=4, label='invalid mode')['ok']
        assert not ask('filmic_pick', **identity, mode=1.5, box=[.1, .1, .4, .4],
                       label='fractional mode')['ok']
        assert not ask('filmic_pick', **identity, mode=1, label='missing area')['ok']
        frame = Path(self.tmp) / 'filmic-mask.rgba'
        def render(**options):
            reply = ask('render', width=64, height=48, draft=True, rgba=str(frame), **options)
            assert reply['ok'], reply
            return frame.read_bytes()
        assert ask('set', op='filmicrgb', params={'enable_highlight_reconstruction': 1,
                                                 'reconstruct_threshold': -2})['ok']
        before = render()
        params = ask('module_state', op='filmicrgb', priority=identity['priority'])['now']
        mask = render(filmic_mask=identity)
        assert mask != before
        assert render(filmic_mask=identity) == mask
        assert render() == before
        assert ask('module_state', op='filmicrgb', priority=identity['priority'])['now'] == params
        assert not ask('render', filmic_mask=identity | {'name': 'wrong'}, label='wrong mask instance')['ok']
        assert not ask('render', filmic_mask=identity, tone_mask=identity, label='mixed diagnostics')['ok']
        ask('close')

    def agx_own_presets_cases(self):
        """AgX presets saved from the module card's menu, as the Profile menu reads them."""
        def ask(cmd, **fields):
            return self.run_one('8 AgX own presets', R(cmd, **fields))[0]

        fields = ['look_saturation', 'curve_contrast_around_pivot']
        photo = Path(self.tmp) / 'agx-own.tif'
        photo.write_bytes(background.tiff(64, 48))
        ask('open', path=str(photo))
        assert ask('agx_presets', own=True, fields=fields, label='no own presets')['presets'] == []
        assert ask('set', op='agx', enabled=True, params={'look_saturation': 1.25}, label='set AgX saturation')['ok']
        saved = ask('presets', op='agx', priority=0, action='save', name='Mine', label='save own AgX preset')
        mine = next(p for p in saved['presets'] if p['name'] == 'Mine')
        own = ask('agx_presets', own=True, fields=fields, label='own presets')['presets']
        assert [p['name'] for p in own] == ['Mine'], own
        assert abs(own[0]['params']['look_saturation'] - 1.25) < 1e-6, own
        assert ask('presets', op='agx', priority=0, action='delete', name='Mine', version=mine['version'],
                   label='delete own AgX preset')
        assert ask('agx_presets', own=True, fields=fields, label='own preset deleted')['presets'] == []
        ask('close')

    def agx_auto_cases(self):
        def ask(cmd, **fields):
            return self.run_one('8 AgX auto', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'agx.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='agx', enabled=True, params={}, label='enable base AgX')['ok']
        assert ask('set', op='agx', instance='Target', enabled=True,
                   params={'dynamic_range_scaling': 0.5}, label='enable second AgX')['ok']
        modules = ask('instances')['instances']
        base = next(m for m in modules if m['op'] == 'agx' and m['priority'] == 0)
        target = next(m for m in modules if m['op'] == 'agx' and m['name'] == 'Target')

        def tune(instance, label, **overrides):
            fields = {'imgid': imgid, 'priority': instance['priority'], 'name': instance['name']}
            return ask('agx_auto', label=label, **(fields | overrides))

        legacy = ask('agx_auto', label='legacy AgX')
        first = tune(base, 'target base AgX')
        second = tune(target, 'target second AgX')
        assert legacy['ok'] and first['ok'] and second['ok'], (legacy, first, second)
        assert first['black_ev'] != second['black_ev'], (first, second)
        identity = {'imgid': imgid, 'priority': base['priority'], 'name': base['name']}
        sampled = ask('agx_pick', **identity, box=[.02, .02, .98, .98], label='pick default box')
        assert sampled['ok'] and all(sampled[field] == first[field] for field in ('black_ev', 'white_ev')), sampled
        area = ask('agx_pick', **identity, box=[.1, .1, .3, .3], label='pick smaller area')
        assert area['ok'] and any(area[field] != sampled[field] for field in ('black_ev', 'white_ev')), area
        pivot = ask('agx_pick', **identity, pivot=True, box=[.1, .1, .3, .3], label='pick pivot')
        assert pivot['ok'] and 0 < pivot['pivot_x'] < 1 and 0 < pivot['pivot_y'] < 1, pivot
        other_pivot = ask('agx_pick', **identity, pivot=True, box=[.7, .7, .9, .9], label='pick another pivot')
        assert other_pivot['ok'] and other_pivot['pivot_x'] != pivot['pivot_x'], other_pivot
        assert 'pivot_x' not in area and 'pivot_y' not in area, area
        assert not ask('agx_pick', **identity, box=[1, 0, 0, 1], label='invalid picker rectangle')['ok']
        assert not tune(target, 'wrong AgX name', name='Old name')['ok']
        assert not tune(target, 'wrong AgX photo', imgid=imgid + 1)['ok']
        key = 'agx@0'
        def diagnostics():
            return ask('get', modules={key: []})['modules'][key]
        initial = diagnostics()
        assert len(initial['agx_curve']) == 201
        assert all(0 <= y <= 1 for y in initial['agx_curve'])
        info = initial['agx_curve_info']
        assert 0 < info['toe_x'] <= info['pivot_x'] <= info['shoulder_x'] < 1, info
        assert 0.01 <= info['gamma'] <= 100, info
        noise = ask('get', modules={'denoiseprofile@0': ['a[0]', 'a[1]', 'a[2]', 'b[0]', 'b[1]', 'b[2]']})['modules']['denoiseprofile@0']
        assert noise['noise_profiles'][0]['automatic'] and noise['noise_profiles'][0]['coefficients'] == noise['defaults'], noise
        assert ask('set', op='agx', priority=0, enabled=True,
                   params={'curve_contrast_around_pivot': 2.0, 'dynamic_range_scaling': 0})['ok']
        edited_curve = diagnostics()['agx_curve']
        assert edited_curve != initial['agx_curve']
        target_key = f"agx@{target['priority']}"
        other = ask('get', modules={target_key: []})['modules'][target_key]
        assert other['agx_curve'] != diagnostics()['agx_curve']
        assert ask('set', op='agx', priority=target['priority'], params={'curve_contrast_around_pivot': 4.0})['ok']
        assert ask('get', modules={target_key: []})['modules'][target_key]['agx_curve'] != other['agx_curve']
        assert diagnostics()['agx_curve'] == edited_curve
        assert ask('set', op='exposure', enabled=True,
                   params={'mode': 0, 'exposure': 2, 'compensate_exposure_bias': 0, 'compensate_hilite_pres': 0})['ok']
        state = diagnostics()['agx_read_exposure']
        assert abs(state['range_black_relative_ev'] + 7) < 0.0001, state
        assert abs(state['range_white_relative_ev'] - 5.6) < 0.0001, state
        assert 0 <= state['curve_pivot_x'] <= 1 and 0.01 <= state['curve_gamma'] <= 100, state
        assert diagnostics()['agx_read_exposure'] == state
        assert ask('set', op='crop', enabled=True, params={'cx': 0.2, 'cy': 0.1, 'cw': 0.8, 'ch': 0.9})['ok']
        assert tune(target, 'target second AgX on cropped photo')['ok']
        assert ask('set', op='agx', priority=target['priority'], enabled=False, label='disable second AgX')['ok']
        assert not tune(target, 'disabled AgX')['ok']
        ask('close')

    def toneequal_auto_cases(self):
        def ask(cmd, **fields):
            return self.run_one('9 Tone equalizer auto', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'toneequal.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='toneequal', enabled=True, params={'details': 4}, label='enable EIGF')['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'toneequal')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        frame = Path(self.tmp) / 'tone-preview.rgba'

        def render(**options):
            assert ask('render', width=64, height=48, rgba=str(frame), **options)['ok']
            return frame.read_bytes()

        def saved_params():
            return ask('module_state', op='toneequal', priority=target['priority'])['now']

        original_params = saved_params()
        normal = render()
        diagnostic = render(tone_mask=target)
        assert diagnostic != normal
        assert render(draft=True) == normal, 'mask display must not affect draft renders'
        assert render() == normal, 'mask display must not affect ordinary renders'
        assert not ask('render', tone_mask=target | {'imgid': imgid + 1}, label='stale mask photo')['ok']
        histogram = ask('toneequal_auto', **target, action='histogram', label='mask histogram')['bins']
        assert len(histogram) == 256 and sum(histogram) == 64 * 48
        assert sum(count > 0 for count in histogram) > 1
        assert saved_params() == original_params, 'diagnostics must leave module settings unchanged'
        assert ask('set', op='toneequal', params={'exposure_boost': 1}, label='shift mask exposure')['ok']
        assert ask('toneequal_auto', **target, action='histogram')['bins'] != histogram
        assert render(tone_mask=target) != diagnostic
        for action in ('exposure', 'contrast'):
            result = ask('toneequal_auto', **target, action=action, label=f'auto {action}')
            assert result['ok'] and -16 <= result['value'] <= 16, result
        assert not ask('toneequal_auto', **(target | {'name': 'wrong'}), action='exposure', label='stale target')['ok']
        assert ask('set', op='toneequal', params={'details': 0}, label='no guided filter')['ok']
        assert not ask('toneequal_auto', **target, action='contrast', label='contrast without guided filter')['ok']
        assert ask('toneequal_auto', **target, action='exposure', label='exposure without guided filter')['ok']
        assert ask('set', op='toneequal', enabled=False, params={}, label='disable tone equalizer')['ok']
        assert not ask('toneequal_auto', **target, action='exposure', label='disabled target')['ok']
        ask('close')

        flat = Path(self.tmp) / 'toneequal-flat.tif'
        pixels = 64 * 48 * 3
        flat.write_bytes(background.tiff(64, 48)[:-pixels] + bytes([128]) * pixels)
        target['imgid'] = ask('open', path=str(flat), label='open flat photo')['imgid']
        assert ask('set', op='toneequal', enabled=True, params={'details': 2}, label='enable guided filter')['ok']
        flat_contrast = ask('toneequal_auto', **target, action='contrast', label='contrast on flat photo')
        assert not flat_contrast['ok'], flat_contrast
        assert ask('toneequal_auto', **target, action='exposure', label='exposure on flat photo')['ok']
        ask('close')

    def profilegamma_auto_cases(self):
        def ask(cmd, **fields):
            return self.run_one('10 Input profile auto', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'profilegamma.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='profile_gamma', enabled=True,
                   params={'mode': 0, 'security_factor': 0}, label='enable logarithmic mode')['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'profile_gamma')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        initial = ask('profilegamma_auto', **target, label='auto tune levels')
        assert initial['ok'] and initial['grey_point'] > 0 and initial['dynamic_range'] > 0, initial
        assert ask('set', op='profile_gamma', params={'security_factor': 50}, label='set safety factor')['ok']
        adjusted = ask('profilegamma_auto', **target, label='auto tune with safety factor')
        assert adjusted['ok'] and adjusted['grey_point'] == initial['grey_point'], adjusted
        for field in ('shadows_range', 'dynamic_range'):
            assert abs(adjusted[field] - 1.5 * initial[field]) < 1e-5, (initial, adjusted)
        # All three picks over the default area reproduce Auto when each
        # subsequent pick is given the previous field's measured value.
        area = [.02, .02, .98, .98]

        def pick(field, label=None, **overrides):
            return ask('profilegamma_pick', label=label or field,
                       **(target | {'field': field, 'box': area} | overrides))

        for field in ('grey_point', 'shadows_range', 'dynamic_range'):
            result = pick(field)
            assert result['ok'] and abs(result['value'] - adjusted[field]) < 1e-5, result
            assert ask('set', op='profile_gamma', params={field: result['value']},
                       label=f'apply {field}')['ok']
        local = pick('grey_point', 'pick a different area', box=[.1, .1, .3, .3])
        assert local['ok'] and abs(local['value'] - adjusted['grey_point']) > 1e-3, local
        assert not pick('security_factor', 'unknown picker field')['ok']
        assert not pick('grey_point', 'empty picker area', box=[.2, .2, .2, .6])['ok']
        assert not pick('grey_point', 'stale picker target', name='wrong')['ok']
        assert not ask('profilegamma_auto', **(target | {'name': 'wrong'}), label='stale target')['ok']
        assert ask('set', op='profile_gamma', params={'mode': 1}, label='enable gamma mode')['ok']
        assert not ask('profilegamma_auto', **target, label='auto tune in gamma mode')['ok']
        assert not pick('grey_point', 'picker in gamma mode')['ok']
        assert ask('set', op='profile_gamma', enabled=False, label='disable input profile correction')['ok']
        assert not ask('profilegamma_auto', **target, label='disabled target')['ok']
        ask('close')

    def colorequal_white_pick_cases(self):
        def ask(cmd, **fields):
            return self.run_one('12 Color equalizer white level', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'colorequal.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='colorequal', enabled=True, params={})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'colorequal')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left_box, right_box = [0.05, 0.1, 0.2, 0.9], [0.7, 0.1, 0.9, 0.9]
        left = ask('colorequal_white_pick', **target, box=left_box)
        right = ask('colorequal_white_pick', **target, box=right_box)
        assert left['ok'] and right['ok'] and left['value'] < right['value'], (left, right)
        left_hue = ask('colorequal_hue_pick', **target, box=left_box)
        right_hue = ask('colorequal_hue_pick', **target, box=right_box)
        for result in (left_hue, right_hue):
            assert result['ok'] and len(result['hue']) == 3, result
            assert all(0 <= value < 1 for value in result['hue']), result
        assert abs(left_hue['hue'][0] - right_hue['hue'][0]) > .05, (left_hue, right_hue)
        assert ask('set', op='exposure', enabled=True, params={'exposure': 1})['ok']
        exposed = ask('colorequal_white_pick', **target, box=left_box)
        assert exposed['ok'] and abs(exposed['value'] - left['value'] - 1) < 1e-4, (exposed, left)
        assert not ask('colorequal_white_pick', **(target | {'name': 'wrong'}), box=left_box)['ok']
        assert not ask('colorequal_white_pick', **target, box=[0, 0, 0, 1])['ok']
        frame = Path(self.tmp) / 'color-preview.rgba'

        def render(**options):
            assert ask('render', width=64, height=48, rgba=str(frame), **options)['ok']
            return frame.read_bytes()

        assert ask('set', op='colorequal', params={
            'hue_red': 30, 'sat_red': 1.8, 'bright_red': 0.6,
        })['ok']
        normal = render()
        params = ask('module_state', op='colorequal', priority=target['priority'])['now']
        previews = {}
        for mode in (1, 2, 3, 5, 6, 7):
            previews[mode] = render(color_mask=target | {'mode': mode})
            assert previews[mode] != normal, mode
            assert render(draft=True) == normal, ('diagnostic leaked into draft', mode)
        assert previews[2] != previews[3]
        assert previews[6] != previews[7]
        assert render() == normal
        assert ask('module_state', op='colorequal', priority=target['priority'])['now'] == params
        for invalid in ({'mode': 0}, {'mode': 4}, {'mode': 8}, {'imgid': imgid + 1}, {'name': 'wrong'}):
            assert not ask('render', color_mask=target | {'mode': 1} | invalid)['ok'], invalid
        assert not ask('render', color_mask=target | {'mode': 1}, tone_mask=target)['ok']
        assert ask('set', op='colorequal', enabled=False, params={})['ok']
        assert not ask('colorequal_white_pick', **target, box=left_box)['ok']
        ask('close')

    def colorbalance_pick_cases(self):
        def ask(cmd, **fields):
            return self.run_one('12 Color balance RGB', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'colorbalance.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='colorbalancergb', enabled=True, params={})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'colorbalancergb')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left, right = [0.05, 0.1, 0.2, 0.9], [0.7, 0.1, 0.9, 0.9]
        for region in ('global', 'shadows', 'midtones', 'highlights'):
            hue, chroma = f'{region}_H', f'{region}_C'
            direct = ask('colorbalance_pick', **target, field=hue, box=left, sample_hue=True)['edit']
            opposite = ask('colorbalance_pick', **target, field=hue, box=left)['edit']
            assert set(direct) == set(opposite) == {hue, chroma}
            assert 0 <= direct[hue] < 360 and 0 <= opposite[hue] < 360
            assert abs(abs(direct[hue] - opposite[hue]) - 180) < 1e-4
            assert direct[chroma] == opposite[chroma] > 0
        for field in ('white_fulcrum', 'grey_fulcrum'):
            low = ask('colorbalance_pick', **target, field=field, box=left)['edit'][field]
            high = ask('colorbalance_pick', **target, field=field, box=right)['edit'][field]
            assert low < high, (field, low, high)
        assert not ask('colorbalance_pick', **target, field='contrast', box=left)['ok']
        assert not ask('colorbalance_pick', **(target | {'name': 'wrong'}), field='global_H', box=left)['ok']
        frame = Path(self.tmp) / 'color-balance-mask.rgba'

        def render(**options):
            reply = ask('render', width=64, height=48, draft=True, rgba=str(frame), **options)
            assert reply['ok'], reply
            assert (reply['width'], reply['height']) == (64, 48), reply
            data = frame.read_bytes()
            assert len(data) == 64 * 48 * 4
            return data

        before = render()
        params = ask('module_state', op='colorbalancergb', priority=target['priority'])['now']
        mask = target | {'mode': 1, 'checkerSize': 8, 'checker1': [1, 1, 1], 'checker2': [.18, .18, .18]}
        previews = [render(color_balance_mask=mask | {'mode': mode}) for mode in (1, 2, 3)]
        assert len(set([before, *previews])) == 4
        assert render(color_balance_mask=mask) == previews[0]
        assert render(color_balance_mask=mask | {'checkerSize': 16}) != previews[0]
        assert render(color_balance_mask=mask | {'checker1': [1, 0, 0]}) != previews[0]
        assert ask('module_state', op='colorbalancergb', priority=target['priority'])['now'] == params
        assert render() == before
        assert ask('set', op='colorbalancergb', params={'shadows_weight': 1.5})['ok']
        assert render(color_balance_mask=mask) != previews[0]
        for invalid in ({'mode': 4}, {'mode': 1.5}, {'checkerSize': 1}, {'checkerSize': 8.5},
                        {'checker1': ['1', 0, 0]}, {'checker2': [0, 0, 2]}, {'checker2': [0, 0]},
                        {'imgid': imgid + 1}, {'name': 'wrong'}):
            assert not ask('render', color_balance_mask=mask | invalid)['ok'], invalid
        assert not ask('render', color_balance_mask=mask, tone_mask=target)['ok']
        assert ask('set', op='colorbalancergb', enabled=False, params={})['ok']
        assert not ask('render', color_balance_mask=mask)['ok']
        assert not ask('colorbalance_pick', **target, field='global_H', box=left)['ok']
        ask('close')

    def colorharmonizer_cases(self):
        def ask(cmd, **fields):
            return self.run_one('13 Color harmonizer', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'colorharmonizer.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='colorharmonizer', enabled=True, params={})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'colorharmonizer')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left_box, right_box = [0.05, 0.1, 0.2, 0.9], [0.7, 0.1, 0.9, 0.9]
        left = ask('colorharmonizer_pick', **target, box=left_box, label='pick left')
        right = ask('colorharmonizer_pick', **target, box=right_box, label='pick right')
        assert left['ok'] and 0 <= left['hue'] < 1, left
        assert right['ok'] and 0 <= right['hue'] < 1, right
        assert abs(left['hue'] - right['hue']) > 0.05, (left, right)
        point = ask('colorharmonizer_pick', **target, box=[0.25, 0.25, 0.25, 0.25], label='pick point')
        assert point['ok'] and 0 <= point['hue'] < 1, point
        auto = ask('colorharmonizer_auto', **target, label='auto detect')
        assert auto['ok'] and isinstance(auto['rule'], int) and 0 <= auto['rule'] <= 8 and 0 <= auto['anchor_hue'] < 1, auto
        assert not ask('colorharmonizer_pick', **(target | {'name': 'wrong'}), box=left_box, label='stale pick target')['ok']
        assert not ask('colorharmonizer_auto', **(target | {'name': 'wrong'}), label='stale auto target')['ok']
        for box in ('bad', [0, 0, 1], [0, 0, '1', 1], [0, 0, 2, 1], [0.5, 0.5, 0.1, 0.5]):
            assert not ask('colorharmonizer_pick', **target, box=box, label=f'invalid box {box}')['ok']
        assert ask('set', op='colorharmonizer', enabled=False, params={})['ok']
        assert not ask('colorharmonizer_pick', **target, box=left_box, label='disabled pick')['ok']
        assert not ask('colorharmonizer_auto', **target, label='disabled auto')['ok']
        ask('close')

        flat = Path(self.tmp) / 'colorharmonizer-flat.tif'
        pixels = 64 * 48 * 3
        flat.write_bytes(background.tiff(64, 48)[:-pixels] + bytes([128]) * pixels)
        flat_id = ask('open', path=str(flat), label='open flat photo')['imgid']
        assert ask('set', op='colorharmonizer', enabled=True, params={})['ok']
        flat_mod = next(m for m in ask('instances')['instances'] if m['op'] == 'colorharmonizer')
        flat_target = {'imgid': flat_id, 'priority': flat_mod['priority'], 'name': flat_mod['name']}
        assert not ask('colorharmonizer_auto', **flat_target, label='auto on flat photo')['ok']
        ask('close')

    def graduatednd_cases(self):
        def ask(cmd, **fields):
            return self.run_one('14 Graduated density', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'graduatednd.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='graduatednd', enabled=True, params={})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'graduatednd')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left_box, right_box = [0.05, 0.1, 0.2, 0.9], [0.7, 0.1, 0.9, 0.9]
        left = ask('graduatednd_pick', **target, box=left_box, label='pick left')
        right = ask('graduatednd_pick', **target, box=right_box, label='pick right')
        assert left['ok'] and 0 <= left['hue'] <= 1 and 0 <= left['saturation'] <= 1, left
        assert right['ok'] and 0 <= right['hue'] <= 1 and 0 <= right['saturation'] <= 1, right
        assert abs(left['hue'] - right['hue']) > 0.05 or abs(left['saturation'] - right['saturation']) > 0.05, (left, right)
        point = ask('graduatednd_pick', **target, box=[0.25, 0.25, 0.25, 0.25], label='pick point')
        assert point['ok'] and 0 <= point['hue'] <= 1 and 0 <= point['saturation'] <= 1, point

        fg = ask('graduatednd_points', **target, mode='from_grad', rotation=0.0, offset=50.0, label='from_grad horizontal')
        assert fg['ok'] and all(k in fg for k in ('xa', 'ya', 'xb', 'yb')), fg
        assert abs(fg['ya'] - 0.5) < 1e-4 and abs(fg['yb'] - 0.5) < 1e-4 and fg['xa'] < fg['xb'], fg
        tg = ask('graduatednd_points', **target, mode='to_grad', xa=fg['xa'], ya=fg['ya'], xb=fg['xb'], yb=fg['yb'],
                 label='to_grad horizontal')
        assert tg['ok'] and abs(tg['rotation']) < 1e-3 and abs(tg['offset'] - 50.0) < 1e-3, tg

        for rot, off in ((30.0, 40.0), (90.0, 30.0)):
            fg_case = ask('graduatednd_points', **target, mode='from_grad', rotation=rot, offset=off,
                          label=f'from_grad {rot}')
            assert fg_case['ok'] and all(k in fg_case for k in ('xa', 'ya', 'xb', 'yb')), fg_case
            tg_case = ask('graduatednd_points', **target, mode='to_grad',
                          xa=fg_case['xa'], ya=fg_case['ya'], xb=fg_case['xb'], yb=fg_case['yb'],
                          label=f'to_grad {rot}')
            assert tg_case['ok'] and abs(tg_case['rotation'] - rot) < 1e-2 and abs(tg_case['offset'] - off) < 1e-2, tg_case

        assert ask('set', op='crop', enabled=True, params={'cx': 0.2, 'cy': 0.1, 'cw': 0.8, 'ch': 0.9})['ok']
        fg_crop = ask('graduatednd_points', **target, mode='from_grad', rotation=15.0, offset=55.0,
                      label='from_grad cropped')
        assert fg_crop['ok'], fg_crop
        tg_crop = ask('graduatednd_points', **target, mode='to_grad',
                      xa=fg_crop['xa'], ya=fg_crop['ya'], xb=fg_crop['xb'], yb=fg_crop['yb'],
                      label='to_grad cropped')
        assert tg_crop['ok'] and abs(tg_crop['rotation'] - 15.0) < 1e-1 and abs(tg_crop['offset'] - 55.0) < 1e-1, (fg_crop, tg_crop)

        assert not ask('graduatednd_pick', **(target | {'name': 'wrong'}), box=left_box, label='stale pick target')['ok']
        assert not ask('graduatednd_points', **(target | {'name': 'wrong'}), mode='from_grad', rotation=0.0, offset=50.0,
                       label='stale points target')['ok']
        for box in ('bad', [0, 0, 1], [0, 0, '1', 1], [0, 0, 2, 1], [0.5, 0.5, 0.1, 0.5]):
            assert not ask('graduatednd_pick', **target, box=box, label=f'invalid box {box}')['ok']
        assert ask('set', op='graduatednd', enabled=False, params={})['ok']
        assert not ask('graduatednd_pick', **target, box=left_box, label='disabled pick')['ok']
        ask('close')

    def channelmixerrgb_pick_cases(self):
        def ask(cmd, **fields):
            return self.run_one('15 Color calibration CAT pick', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'channelmixerrgb-pick.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='channelmixerrgb', enabled=True, params={'adaptation': 1})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'channelmixerrgb')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left_box, right_box = [0.05, 0.1, 0.2, 0.9], [0.7, 0.1, 0.9, 0.9]
        left = ask('channelmixerrgb_pick', **target, box=left_box, label='pick left')
        right = ask('channelmixerrgb_pick', **target, box=right_box, label='pick right')
        assert left['ok'] and left['illuminant'] == 7 and 0 < left['x'] < 1 and 0 < left['y'] < 1 and 1667 <= left['temperature'] <= 25000, left
        assert right['ok'] and right['illuminant'] == 7 and 0 < right['x'] < 1 and 0 < right['y'] < 1 and 1667 <= right['temperature'] <= 25000, right
        assert abs(left['x'] - right['x']) > 1e-3 or abs(left['y'] - right['y']) > 1e-3, (left, right)
        point = ask('channelmixerrgb_pick', **target, box=[0.25, 0.25, 0.25, 0.25], label='pick point')
        assert point['ok'] and point['illuminant'] == 7, point

        # Custom x/y edit without temperature updates temperature
        assert ask('set', op='channelmixerrgb', enabled=True, params={'illuminant': 7, 'x': left['x'], 'y': left['y']})['ok']
        got = ask('get', modules={'channelmixerrgb@0': ['x', 'y', 'temperature']})['modules']['channelmixerrgb@0']['params']
        assert abs(got['x'] - left['x']) < 1e-5 and abs(got['y'] - left['y']) < 1e-5, got
        assert abs(got['temperature'] - left['temperature']) < 2.0, got

        assert not ask('channelmixerrgb_pick', **(target | {'name': 'wrong'}), box=left_box, label='stale pick target')['ok']
        for box in ('bad', [0, 0, 1], [0, 0, '1', 1], [0, 0, 2, 1], [0.5, 0.5, 0.1, 0.5]):
            assert not ask('channelmixerrgb_pick', **target, box=box, label=f'invalid box {box}')['ok']
        assert ask('set', op='channelmixerrgb', enabled=True, params={'adaptation': 4})['ok']
        assert not ask('channelmixerrgb_pick', **target, box=left_box, label='bypassed adaptation pick')['ok']
        assert ask('set', op='channelmixerrgb', enabled=False, params={})['ok']
        assert not ask('channelmixerrgb_pick', **target, box=left_box, label='disabled pick')['ok']
        ask('close')

    def splittoning_pick_cases(self):
        def ask(cmd, **fields):
            return self.run_one('16 Split-toning pick', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'splittoning-pick.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='splittoning', enabled=True, params={})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'splittoning')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left_box, right_box = [0.05, 0.1, 0.2, 0.9], [0.7, 0.1, 0.9, 0.9]
        left = ask('splittoning_pick', **target, box=left_box, label='pick left')
        right = ask('splittoning_pick', **target, box=right_box, label='pick right')
        assert left['ok'] and 0 <= left['hue'] <= 1 and 0 <= left['saturation'] <= 1, left
        assert right['ok'] and 0 <= right['hue'] <= 1 and 0 <= right['saturation'] <= 1, right
        assert abs(left['hue'] - right['hue']) > 0.05 or abs(left['saturation'] - right['saturation']) > 0.05, (left, right)
        point = ask('splittoning_pick', **target, box=[0.25, 0.25, 0.25, 0.25], label='pick point')
        assert point['ok'] and 0 <= point['hue'] <= 1 and 0 <= point['saturation'] <= 1, point
        assert not ask('splittoning_pick', **(target | {'name': 'wrong'}), box=left_box, label='stale pick target')['ok']
        for box in ('bad', [0, 0, 1], [0, 0, '1', 1], [0, 0, 2, 1], [0.5, 0.5, 0.1, 0.5]):
            assert not ask('splittoning_pick', **target, box=box, label=f'invalid box {box}')['ok']
        assert ask('set', op='splittoning', enabled=False, params={})['ok']
        assert not ask('splittoning_pick', **target, box=left_box, label='disabled pick')['ok']
        ask('close')

    def colorize_pick_cases(self):
        def ask(cmd, **fields):
            return self.run_one('17 Colorize pick', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'colorize-pick.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='colorize', enabled=True, params={})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'colorize')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left_box, right_box = [0.05, 0.1, 0.2, 0.9], [0.7, 0.1, 0.9, 0.9]
        left = ask('colorize_pick', **target, box=left_box, label='pick left')
        right = ask('colorize_pick', **target, box=right_box, label='pick right')
        assert left['ok'] and 0 <= left['hue'] <= 1 and 0 <= left['saturation'] <= 1, left
        assert right['ok'] and 0 <= right['hue'] <= 1 and 0 <= right['saturation'] <= 1, right
        assert abs(left['hue'] - right['hue']) > 0.05 or abs(left['saturation'] - right['saturation']) > 0.05, (left, right)
        point = ask('colorize_pick', **target, box=[0.25, 0.25, 0.25, 0.25], label='pick point')
        assert point['ok'] and 0 <= point['hue'] <= 1 and 0 <= point['saturation'] <= 1, point
        assert not ask('colorize_pick', **(target | {'name': 'wrong'}), box=left_box, label='stale pick target')['ok']
        for box in ('bad', [0, 0, 1], [0, 0, '1', 1], [0, 0, 2, 1], [0.5, 0.5, 0.1, 0.5]):
            assert not ask('colorize_pick', **target, box=box, label=f'invalid box {box}')['ok']
        assert ask('set', op='colorize', enabled=False, params={})['ok']
        assert not ask('colorize_pick', **target, box=left_box, label='disabled pick')['ok']
        ask('close')

    def borders_pick_cases(self):
        def ask(cmd, **fields):
            return self.run_one('18 Framing pick', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'borders-pick.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='borders', enabled=True, params={})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'borders')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left = ask('borders_pick', **target, box=[0.1, 0.1, 0.25, 0.9], label='pick left')
        right = ask('borders_pick', **target, box=[0.75, 0.1, 0.9, 0.9], label='pick right')
        assert left['ok'] and all(0 <= left[c] <= 1 for c in ('r', 'g', 'b')), left
        assert right['ok'] and all(0 <= right[c] <= 1 for c in ('r', 'g', 'b')), right
        assert any(abs(left[c] - right[c]) > 0.05 for c in ('r', 'g', 'b')), (left, right)
        point = ask('borders_pick', **target, box=[0.25, 0.25, 0.25, 0.25], label='pick point')
        assert point['ok'] and all(0 <= point[c] <= 1 for c in ('r', 'g', 'b')), point
        assert not ask('borders_pick', **(target | {'name': 'wrong'}), box=[0.1, 0.1, 0.2, 0.2], label='stale target')['ok']
        for box in ('bad', [0, 0, 1], [0, 0, '1', 1], [0, 0, 2, 1], [0.5, 0.5, 0.1, 0.5]):
            assert not ask('borders_pick', **target, box=box, label=f'invalid box {box}')['ok']
        assert ask('set', op='borders', enabled=False, params={})['ok']
        assert not ask('borders_pick', **target, box=[0.1, 0.1, 0.2, 0.2], label='disabled pick')['ok']
        ask('close')

    def tonecurve_pick_cases(self):
        def ask(cmd, **fields):
            return self.run_one('19 Tone curve pick', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'tonecurve-pick.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='tonecurve', enabled=True, params={})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'tonecurve')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left = ask('tonecurve_pick', **target, box=[0.05, 0.1, 0.2, 0.9], label='pick left')
        right = ask('tonecurve_pick', **target, box=[0.7, 0.1, 0.9, 0.9], label='pick right')
        for r in (left, right):
            assert r['ok'] and all(len(r[k]) == 3 for k in ('min', 'mean', 'max')), r
            for ch in range(3):
                assert 0 <= r['min'][ch] <= r['mean'][ch] + 1e-6 and r['mean'][ch] <= r['max'][ch] + 1e-6 and r['max'][ch] <= 1, r
        assert any(abs(left['mean'][ch] - right['mean'][ch]) > 0.05 for ch in range(3)), (left, right)
        point = ask('tonecurve_pick', **target, box=[0.25, 0.25, 0.25, 0.25], label='pick point')
        assert point['ok'] and all(0 <= v <= 1 for v in point['mean']), point
        assert not ask('tonecurve_pick', **(target | {'name': 'wrong'}), box=[0.1, 0.1, 0.2, 0.2], label='stale target')['ok']
        for box in ('bad', [0, 0, 1], [0, 0, '1', 1], [0, 0, 2, 1], [0.5, 0.5, 0.1, 0.5]):
            assert not ask('tonecurve_pick', **target, box=box, label=f'invalid box {box}')['ok']
        assert ask('set', op='tonecurve', enabled=False, params={})['ok']
        assert not ask('tonecurve_pick', **target, box=[0.1, 0.1, 0.2, 0.2], label='disabled pick')['ok']
        ask('close')

    def rgbcurve_pick_cases(self):
        def ask(cmd, **fields):
            return self.run_one('20 RGB curve pick', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'rgbcurve-pick.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='rgbcurve', enabled=True, params={'curve_autoscale': 1})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'rgbcurve')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        area = [0.1, 0.1, 0.9, 0.9]
        picked = ask('rgbcurve_pick', **target, box=area, label='pick area')
        assert picked['ok'] and all(len(picked[k]) == 3 for k in ('min', 'mean', 'max')), picked
        for ch in range(3):
            assert 0 <= picked['min'][ch] <= picked['mean'][ch] + 1e-6 and picked['mean'][ch] <= picked['max'][ch] + 1e-6 and picked['max'][ch] <= 1, picked
        point = ask('rgbcurve_pick', **target, box=[0.25, 0.25, 0.25, 0.25], label='pick point')
        assert point['ok'] and all(0 <= v <= 1 for v in point['mean']), point
        for mode in (0, 1, -1):
            built = ask('rgbcurve_set_values', **target, channel=1, mode=mode, box=area, label=f'set values mode={mode}')
            assert built['ok'] and built.get('curve_num_nodes[1]', 0) >= 3 and built.get('curve_type[1]') == 2, built
        assert not ask('rgbcurve_set_values', **target, channel=3, mode=0, box=area, label='bad channel')['ok']
        assert not ask('rgbcurve_set_values', **target, channel=0, mode=2, box=area, label='bad mode')['ok']
        assert not ask('rgbcurve_set_values', **target, channel=0, mode=0, box=[0.5, 0.5, 0.5, 0.5], label='point box rejected')['ok']
        assert not ask('rgbcurve_pick', **(target | {'name': 'wrong'}), box=area, label='stale target')['ok']
        assert ask('set', op='rgbcurve', enabled=False, params={})['ok']
        assert not ask('rgbcurve_pick', **target, box=area, label='disabled pick')['ok']
        assert not ask('rgbcurve_set_values', **target, channel=0, mode=0, box=area, label='disabled set')['ok']
        ask('close')

    def watermark_pick_cases(self):
        def ask(cmd, **fields):
            return self.run_one('21 Watermark pick', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'watermark-pick.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='watermark', enabled=True, params={})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'watermark')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left = ask('watermark_pick', **target, box=[0.1, 0.1, 0.25, 0.9], label='pick left')
        right = ask('watermark_pick', **target, box=[0.75, 0.1, 0.9, 0.9], label='pick right')
        assert left['ok'] and all(0 <= left[c] <= 1 for c in ('r', 'g', 'b')), left
        assert right['ok'] and all(0 <= right[c] <= 1 for c in ('r', 'g', 'b')), right
        assert any(abs(left[c] - right[c]) > 0.05 for c in ('r', 'g', 'b')), (left, right)
        point = ask('watermark_pick', **target, box=[0.25, 0.25, 0.25, 0.25], label='pick point')
        assert point['ok'] and all(0 <= point[c] <= 1 for c in ('r', 'g', 'b')), point
        assert not ask('watermark_pick', **(target | {'name': 'wrong'}), box=[0.1, 0.1, 0.2, 0.2], label='stale target')['ok']
        assert ask('set', op='watermark', enabled=False, params={})['ok']
        assert not ask('watermark_pick', **target, box=[0.1, 0.1, 0.2, 0.2], label='disabled pick')['ok']
        ask('close')

    def colorzones_cases(self):
        def ask(cmd, **fields):
            return self.run_one('22 Color zones', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'colorzones.tif'
        photo.write_bytes(background.tiff(64, 48))
        frame = Path(self.tmp) / 'colorzones.rgba'
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='colorzones', enabled=True, params={'curve[2][0].y': 0.85, 'curve[0][0].y': 0.65})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'colorzones')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        picked = ask('colorzones_pick', **target, box=[0.1, 0.1, 0.9, 0.9], label='pick area')
        assert picked['ok'] and all(len(picked[k]) == 3 for k in ('min', 'mean', 'max')), picked
        for ch in range(3):
            assert 0 <= picked['min'][ch] <= picked['mean'][ch] + 1e-6 and picked['mean'][ch] <= picked['max'][ch] + 1e-6 and picked['max'][ch] <= 1, picked

        def render(draft=True, **options):
            reply = ask('render', width=64, height=48, draft=draft, rgba=str(frame), **options)
            assert reply['ok'], reply
            return frame.read_bytes()

        before = render()
        params = ask('module_state', op='colorzones', priority=target['priority'])['now']
        mask_h = render(colorzones_mask=target | {'mode': 2})
        mask_l = render(colorzones_mask=target | {'mode': 0})
        assert mask_h != before and mask_l != before and mask_h != mask_l
        assert render(draft=True) == before and render(draft=False) == before
        # a quick frame (session.ts, RAW_STAGE) only from a reduced raw, which a small TIFF has none of
        quick = ask('render', width=64, height=48, draft=True, quick=True, rgba=str(frame), label='quick declined')
        assert not quick['ok'] and 'no reduced raw' in quick['error'], quick
        assert ask('module_state', op='colorzones', priority=target['priority'])['now'] == params
        assert not ask('render', colorzones_mask=target | {'mode': 3}, label='bad channel')['ok']
        assert not ask('render', colorzones_mask=target | {'name': 'wrong', 'mode': 2}, label='stale target')['ok']
        assert ask('set', op='colorzones', enabled=False, params={})['ok']
        assert not ask('colorzones_pick', **target, box=[0.1, 0.1, 0.9, 0.9], label='disabled pick')['ok']
        assert not ask('render', colorzones_mask=target | {'mode': 2}, label='disabled mask')['ok']
        ask('close')

    def satcurvergb_cases(self):
        def ask(cmd, **fields):
            return self.run_one('23 Saturation curve', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'satcurvergb.tif'
        photo.write_bytes(background.tiff(64, 48))
        frame = Path(self.tmp) / 'satcurvergb.rgba'
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='satcurvergb', enabled=True, params={
            'formula': 1, 'use_guided_filter': 1, 'gf_protect_from': 0.05, 'gf_protect_to': 0.25,
        })['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'satcurvergb')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        picked = ask('satcurvergb_pick', **target, box=[0.1, 0.1, 0.9, 0.9], label='pick area')
        assert picked['ok'] and 0 <= picked['min'] <= picked['max'] <= 1 and 0 <= picked['mean'] <= 1, picked
        point = ask('satcurvergb_pick', **target, box=[0.25, 0.25, 0.25, 0.25], label='pick point')
        assert point['ok'] and 0 <= point['mean'] <= 1, point
        hist = ask('satcurvergb_histogram', **target)
        assert hist['ok'] and isinstance(hist['bins'], list), hist

        def render(draft=True, **options):
            reply = ask('render', width=64, height=48, draft=draft, rgba=str(frame), **options)
            assert reply['ok'], reply
            return frame.read_bytes()

        before = render()
        params = ask('module_state', op='satcurvergb', priority=target['priority'])['now']
        mask = render(satcurvergb_mask=target)
        assert mask != before
        assert render(draft=True) == before and render(draft=False) == before
        assert ask('module_state', op='satcurvergb', priority=target['priority'])['now'] == params
        assert not ask('render', satcurvergb_mask=target | {'name': 'wrong'}, label='stale target')['ok']
        assert not ask('render', satcurvergb_mask=target, tone_mask=target, label='mixed diagnostics')['ok']
        assert ask('set', op='satcurvergb', enabled=False, params={})['ok']
        assert not ask('satcurvergb_pick', **target, box=[0.1, 0.1, 0.9, 0.9], label='disabled pick')['ok']
        assert not ask('render', satcurvergb_mask=target, label='disabled mask')['ok']
        ask('close')

    def lab_pick_and_contrast_cases(self):
        def ask(cmd, **fields):
            return self.run_one('24 Lab pickers and Contrast & texture', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'labpick.tif'
        photo.write_bytes(background.tiff(64, 48))
        frame = Path(self.tmp) / 'labpick.rgba'
        imgid = ask('open', path=str(photo))['imgid']
        for op, cmd in (('colorchecker', 'colorchecker_pick'), ('colorbalance', 'colorbalance_lgg_pick')):
            module = next(m for m in ask('instances')['instances'] if m['op'] == op)
            target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
            assert not ask(cmd, **target, box=[0.1, 0.1, 0.9, 0.9], label=f'{op} disabled pick')['ok']
            assert ask('set', op=op, enabled=True, params={})['ok']
            picked = ask(cmd, **target, box=[0.1, 0.1, 0.9, 0.9], label=f'{op} pick area')
            assert picked['ok'] and all(len(picked[k]) == 3 for k in ('min', 'mean', 'max')), picked
            assert picked['min'][0] <= picked['mean'][0] + 1e-4 <= picked['max'][0] + 2e-4, picked
            point = ask(cmd, **target, box=[0.25, 0.25, 0.25, 0.25], label=f'{op} pick point')
            assert point['ok'], point
            assert not ask(cmd, **(target | {'name': 'wrong'}), box=[0.1, 0.1, 0.9, 0.9], label=f'{op} stale target')['ok']
            assert ask('set', op=op, enabled=False, params={})['ok']
        assert ask('set', op='contrastntexture', enabled=True, params={'gain_fine': 0.6, 'gain_medium': 0.4, 'gain_coarse': 0.3})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'contrastntexture')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}

        def render(draft=True, **options):
            reply = ask('render', width=64, height=48, draft=draft, rgba=str(frame), **options)
            assert reply['ok'], reply
            return frame.read_bytes()

        before = render()
        params = ask('module_state', op='contrastntexture', priority=target['priority'])['now']
        bands = [render(contrastntexture_mask=target | {'mode': mode}) for mode in range(4)]
        assert all(band != before for band in bands) and bands[3] != bands[0], 'every band previews and the low pass differs from a detail band'
        assert render(draft=True) == before and render(draft=False) == before
        assert ask('module_state', op='contrastntexture', priority=target['priority'])['now'] == params
        assert not ask('render', contrastntexture_mask=target | {'mode': 4}, label='bad band')['ok']
        assert not ask('render', contrastntexture_mask=target | {'name': 'wrong'}, label='stale target')['ok']
        assert not ask('render', contrastntexture_mask=target, satcurvergb_mask=target, label='mixed diagnostics')['ok']
        assert ask('set', op='contrastntexture', enabled=False, params={})['ok']
        assert not ask('render', contrastntexture_mask=target, label='disabled mask')['ok']
        ask('close')

    def rasterfile_cases(self):
        def ask(cmd, **fields):
            return self.run_one('12 External raster masks', R(cmd, **fields))[0]

        def png_rgb8(width, height, r=128, g=200, b=64):
            def chunk(tag, data):
                return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
            ihdr = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
            row = b'\x00' + bytes([r, g, b]) * width
            idat = zlib.compress(row * height)
            return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', idat) + chunk(b'IEND', b'')

        photo = Path(self.tmp) / 'raster-photo.tif'
        photo.write_bytes(background.tiff(64, 48))
        mask_png = Path(self.tmp) / 'raster-mask.png'
        mask_png.write_bytes(png_rgb8(4, 4))
        assert ask('open', path=str(photo))['ok']
        empty = ask('rasterfile_info', priority=0, label='rasterfile_info empty')
        assert empty['ok'] and not empty['has_source'] and empty['kind'] == 'none' and not empty['present'], empty
        imported = ask('rasterfile_import', priority=0, path=str(mask_png), label='rasterfile_import png')
        assert imported['ok'] and imported['has_source'] and imported['kind'] == 'entry', imported
        assert imported['present'] and imported['width'] == 4 and imported['height'] == 4 and imported['bpc'] == 8, imported
        assert imported['producer'] == 'rasterfile import' and imported['entry'].startswith('mask-'), imported
        checked = ask('rasterfile_info', priority=0, label='rasterfile_info imported')
        assert checked['ok'] and checked['has_source'] and checked['present'] and checked['entry'] == imported['entry'], checked
        cleared = ask('rasterfile_clear', priority=0, label='rasterfile_clear mask')
        assert cleared['ok'] and not cleared['has_source'] and cleared['kind'] == 'none' and not cleared['present'], cleared
        assert not ask('rasterfile_import', priority=0, path=str(Path(self.tmp) / 'missing-mask.png'), label='rasterfile_import missing')['ok']
        ask('close')

    def liquify_cases(self):
        def ask(cmd, **fields):
            return self.run_one('12 Liquify', R(cmd, **fields))[0]

        def node(kind, point, strength, radius, *, node_type=0, warp_type=0,
                 ctrl1=(0.0, 0.0), ctrl2=(0.0, 0.0), control1=0.5, control2=0.75):
            return {
                'type': kind,
                'node_type': node_type,
                'point': list(point),
                'strength': list(strength),
                'radius': list(radius),
                'ctrl1': list(ctrl1),
                'ctrl2': list(ctrl2),
                'control1': control1,
                'control2': control2,
                'warp_type': warp_type,
            }

        photo = Path(self.tmp) / 'liquify.tif'
        photo.write_bytes(background.tiff(64, 48))
        assert ask('open', path=str(photo))['ok']

        empty = ask('liquify_get', priority=0, label='liquify_get empty')
        assert empty['ok'] and empty['priority'] == 0 and not empty['enabled'], empty
        assert empty['max_nodes'] == 100 and empty['node_count'] == 0 and empty['paths'] == [], empty

        paths = [
            [node('move', (0.25, 0.30), (0.35, 0.40), (0.25, 0.50), warp_type=0)],
            [node('move', (0.60, 0.50), (0.70, 0.50), (0.60, 0.65), warp_type=1, control1=0.4, control2=0.8)],
            [
                node('move', (0.15, 0.70), (0.20, 0.75), (0.15, 0.85), node_type=1, warp_type=0),
                node('curve', (0.45, 0.75), (0.50, 0.80), (0.45, 0.90), node_type=1, warp_type=2,
                     ctrl1=(0.25, 0.65), ctrl2=(0.35, 0.82)),
            ],
        ]
        applied = ask('liquify_set', priority=0, paths=paths, label='liquify_set paths')
        assert applied['ok'] and applied['enabled'] and applied['node_count'] == 4, applied
        assert len(applied['paths']) == 3, applied

        read_back = ask('liquify_get', priority=0, label='liquify_get populated')
        assert read_back['ok'] and read_back['enabled'] and read_back['node_count'] == 4, read_back
        for p_exp, p_got in zip(paths, read_back['paths']):
            assert len(p_exp) == len(p_got)
            for n_exp, n_got in zip(p_exp, p_got):
                assert n_exp['type'] == n_got['type']
                assert n_exp['node_type'] == n_got['node_type']
                assert n_exp['warp_type'] == n_got['warp_type']
                for key in ('point', 'strength', 'radius', 'ctrl1', 'ctrl2'):
                    assert all(abs(a - b) < 1e-4 for a, b in zip(n_exp[key], n_got[key])), (key, n_exp[key], n_got[key])

        auto_paths = [[
            node('move', (0.2, 0.2), (0.25, 0.25), (0.2, 0.35), node_type=3),
            node('curve', (0.6, 0.4), (0.65, 0.45), (0.6, 0.55), node_type=3),
        ]]
        auto_res = ask('liquify_set', priority=0, paths=auto_paths, label='liquify_set autosmooth')
        assert auto_res['ok'] and auto_res['node_count'] == 2, auto_res
        c1 = auto_res['paths'][0][1]['ctrl1']
        assert abs(c1[0] - 0.2) > 1e-3 or abs(c1[1] - 0.2) > 1e-3, auto_res

        assert not ask('liquify_set', priority=0, paths=[[]], label='liquify_set empty path')['ok']
        assert not ask('liquify_set', priority=0, paths=[[node('line', (0.5, 0.5), (0.5, 0.5), (0.5, 0.6))]],
                       label='liquify_set line first')['ok']
        assert not ask('liquify_set', priority=0, paths=[[node('move', (0.5, 0.5), (0.5, 0.5), (0.5, 0.6), warp_type=9)]],
                       label='liquify_set bad warp_type')['ok']
        assert not ask('liquify_set', priority=0, paths=[[node('move', (0.5, 0.5), (0.5, 0.5), (0.5, 0.6))] * 101],
                       label='liquify_set too many nodes')['ok']

        cleared = ask('liquify_set', priority=0, paths=[], enabled=False, label='liquify_set clear')
        assert cleared['ok'] and not cleared['enabled'] and cleared['node_count'] == 0 and cleared['paths'] == [], cleared
        ask('close')

    def monochrome_pick_cases(self):
        def ask(cmd, **fields):
            return self.run_one('11 Monochrome pick', R(cmd, **fields))[0]

        photo = Path(self.tmp) / 'monochrome.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', path=str(photo))['imgid']
        assert ask('set', op='monochrome', enabled=True, params={})['ok']
        module = next(m for m in ask('instances')['instances'] if m['op'] == 'monochrome')
        target = {'imgid': imgid, 'priority': module['priority'], 'name': module['name']}
        left_box, right_box = [0.05, 0.1, 0.2, 0.9], [0.7, 0.1, 0.9, 0.9]
        left = ask('monochrome_pick', **target, box=left_box, label='pick left')
        right = ask('monochrome_pick', **target, box=right_box, label='pick right')
        assert left['ok'] and right['ok'], (left, right)
        assert 0.5 <= left['size'] <= 3 and 0.5 <= right['size'] <= 3, (left, right)
        assert abs(left['a'] - right['a']) + abs(left['b'] - right['b']) > 5, (left, right)
        assert ask('set', op='exposure', enabled=True, params={'exposure': 1})['ok']
        exposed = ask('monochrome_pick', **target, box=left_box, label='pick after RGB exposure')
        assert exposed['ok'], exposed
        assert ask('set', op='crop', enabled=True, params={'cx': 0.2, 'cy': 0.1, 'cw': 0.8, 'ch': 0.9})['ok']
        assert ask('monochrome_pick', **target, box=right_box, label='pick cropped photo')['ok']
        assert not ask('monochrome_pick', **(target | {'name': 'wrong'}), box=left_box, label='stale target')['ok']
        for box in ('bad', [0, 0, 1], [0, 0, '1', 1], [0, 0, 2, 1], [0, 0, 0, 1]):
            assert not ask('monochrome_pick', **target, box=box, label=f'invalid area {box}')['ok']
        ask('close')

    def order_cases(self, photo):
        """A module's move, a refused one, the reset, and a custom order that
        survives a save and reopen, each read back with `order_info`."""
        def listing(label):
            return self.run_one('3 open', R('order_info', label=label))[0]['modules']

        def names(mods):
            return [(m['op'], m['priority']) for m in mods]

        def want(mods):
            return [{'op': m['op'], 'priority': m['priority']} for m in mods]

        start = listing('order_info before moves')
        assert all(m['name'].strip() for m in start if m['enabled']), start
        display = next(m for m in start if m['op'] == 'gamma' and m['enabled'])
        assert display['name'] != display['label'], display
        ops = names(start)
        i = ops.index(('colorbalancergb', 0))
        assert start[i]['hi'] > i and not start[i]['locked'], start[i]
        # a legal swap with the module behind it
        target = want(start)
        target[i], target[i + 1] = target[i + 1], target[i]
        reply = self.run_one('3 open', R('order', modules=target, label='order swap'))[0]
        assert reply['ok'] and names(reply['modules']) == [(t['op'], t['priority']) for t in target], reply
        assert 'instances' in reply
        assert names(listing('order_info after swap')) == names(reply['modules'])
        # the same target again changes nothing
        again = self.run_one('3 open', R('order', modules=target, label='order same'))[0]
        assert again['ok'] and names(again['modules']) == names(reply['modules']), again
        # colorin may not go to the start: refused, order unchanged
        moved = want(reply['modules'])
        j = names(reply['modules']).index(('colorin', 0))
        moved.insert(0, moved.pop(j))
        refused = self.run_one('3 open', R('order', modules=moved, label='order refused'))[0]
        assert not refused['ok'] and 'colorin' in refused['error'], refused
        assert names(listing('order_info after refusal')) == names(reply['modules'])
        # the custom order is saved and read back after a reopen
        self.run_one('3 open', R('save', label='save custom order'))
        self.run_one('3 open', R('close', label='close custom order'))
        self.run_one('3 open', R('open', path=str(photo), label='open custom order'))
        reopened = listing('order_info reopened')
        assert names(reopened) == names(reply['modules']), 'custom order lost on reopen'
        # reset returns to darktable's default
        done = self.run_one('3 open', R('order', reset=True, label='order reset custom'))[0]
        assert done['ok'] and names(done['modules']) == ops, done
        # leave the photo as the other cases found it
        self.run_one('3 open', R('close', label='close order'))
        self.run_one('3 open', R('history_discard', imgid=1, label='history_discard order'))
        self.run_one('3 open', R('open', path=str(photo), label='open after order'))

    def location_set_cases(self):
        """Real location_set replies, including null locations and elevation."""
        photo = Path(self.tmp) / 'location.tif'
        photo.write_bytes(background.tiff(64, 48))
        opened = self.run_one('15 Location set', R('open', path=str(photo)))[0]
        assert opened['ok'], opened
        imgid = opened['imgid']

        def ask(label, expected, after, restoring=False):
            reply = self.run_one('15 Location set', R(
                'location_set', imgid=imgid, expected=expected, after=after,
                restoring=restoring, force=False, label=label))[0]
            assert reply['ok'], (label, reply)
            return reply

        initial = {'latitude': 40.0, 'longitude': -70.0, 'elevation': 50.0}
        moved = {'latitude': 10.0, 'longitude': 20.0}
        applied = ask('location_set applied', None, initial, True)
        assert applied['outcome'] == 'applied' and applied['before'] is None
        assert applied['after']['elevation'] == 50.0
        conflict = ask('location_set conflict', None, moved)
        assert conflict['outcome'] == 'conflict' and conflict['current']['elevation'] == 50.0
        unchanged = ask('location_set unchanged', None, initial, True)
        assert unchanged['outcome'] == 'unchanged'
        removed = ask('location_set removed', initial, None)
        assert removed['outcome'] == 'applied' and removed['after'] is None
        reapplied = ask('location_set reapplied', None, initial, True)
        assert reapplied['outcome'] == 'applied' and reapplied['before'] is None
        moved_reply = ask('location_set moved', initial, moved)
        assert moved_reply['outcome'] == 'applied' and moved_reply['after']['elevation'] is None
        undone = ask('location_set undo', moved, initial, True)
        assert undone['outcome'] == 'applied' and undone['after']['elevation'] == 50.0
        invalid = self.run_one('15 Location set', R(
            'location_set', imgid=imgid, expected=initial,
            after={'latitude': 91.0, 'longitude': 0.0}, label='location_set invalid'))[0]
        assert not invalid['ok'], invalid
        self.run_one('15 Location set', R('close'))

    def snapshot_cases(self):
        """A snapshot's whole life, on a photo of its own as a restore leaves
        it with a history. Ids count from 1 in each engine run."""
        def ask(label, req):
            reply = self.run_one('14 Snapshots', req)[0]
            assert reply['ok'], (label, reply)
            return reply

        photo = Path(self.tmp) / 'snapshot.tif'
        photo.write_bytes(background.tiff(64, 48))
        imgid = ask('open', R('open', path=str(photo)))['imgid']
        for label, req in (('take', R('snapshot', action='take', imgid=imgid, label='snapshot take')),
                           ('list', R('snapshot', action='list', imgid=imgid, label='snapshot list')),
                           ('restore', R('snapshot', action='restore', id=1, label='snapshot restore')),
                           ('delete', R('snapshot', action='delete', id=1, label='snapshot delete'))):
            ask(label, req)

    def go(self, photos):
        a, b = photos
        self.out.mkdir()
        # no photo, nothing in the library
        self.state('1 empty', anywhere(0) + photo_edits(0) + malformed())
        self.state('1 empty', [r for r in tagged(0) if r.label not in ('import (tagged)',)])
        # two photos in the library, none open
        self.state('2 library', [
            R('import', files=[str(a)], label='import a'),
            R('import', files=[str(b), str(a)], label='import b and a'),
        ])
        self.state('2 library', [
            T('ai_denoise', strength=1.0, imgid=1, label='denoise library TIFF (tagged)'),
            R('ai_denoise_preview', imgid=1, out='{out}/dn.rgba', label='denoise preview library TIFF'),
        ])
        for label in ('denoise library TIFF (tagged)', 'denoise preview library TIFF'):
            reply = self.results[f'2 library / {label}']['replies'][0]
            assert not reply['ok'] and reply['error'] in (
                'AI denoise works on raw photos only',
                'this engine was built without AI (USE_AI=OFF)',
            ), reply
        work = library_work(1, 2, 0)
        self.state('2 library', work[:3])
        copy = self.results['2 library / copy a']['replies'][0]['image']['imgid']
        self.state('2 library', library_work(1, 2, copy)[3:6])
        # the original stays: the photo opened below is its id
        self.state('2 library', library_work(1, 2, copy)[6:])
        # a paste batch's whole life, with the token the begin reply gave
        last = '<last-token>'
        self.state('2 library', [
            R('paste_batch', action='begin', token=0, imgids=[1], label='paste_batch begin'),
            R('history_discard', imgid=1, label='history_discard'),
            R('paste_batch', action='rebase', token=last, imgids=[1], label='paste_batch rebase'),
            R('paste_batch', action='rebase', token=last, imgids=[2], label='paste_batch rebase not a target'),
            R('paste_batch', action='commit', token=last, label='paste_batch commit'),
            R('paste_batch', action='rebase', token=last, imgids=[1], label='paste_batch rebase committed'),
            R('paste_batch', action='undo', token=last, label='paste_batch undo'),
            R('paste_batch', action='redo', token=last, label='paste_batch redo'),
            R('paste_batch', action='release', token=last, label='paste_batch release'),
        ])
        # a photo open
        self.state('3 open', [R('open', path=str(a)), R('open', path=str(a), imgid=1, pipe='preview',
                                                         label='open preview pipe'),
                              R('open', label='open no path'),
                              R('open', path='{tmp}/no-such.tif', label='open missing'),
                              # a photo with no edit opens with its pipe all the same
                              R('open', path=str(a), imgid=1, pipe='none', needs_decoded=False,
                                label='open edit only')])
        self.state('3 open', [R('open', path=str(a), label='open again'),
                              R('history_discard', imgid=1, label='history_discard open')])
        self.order_cases(a)
        self.state('3 open', anywhere(1) + photo_files(1) + photo_edits(1) + tagged(1)
                   + malformed())
        untagged = self.results['3 open / lama_remove untagged rejected']['replies'][0]
        assert not untagged['ok'] and untagged['error'] == 'lama_remove requires a tagged export request', untagged
        no_hold = self.results['3 open / lama_remove tagged no hold']['replies'][0]
        assert not no_hold['ok'] and no_hold['error'] == 'the removal was not asked for this photo', no_hold
        for name in ('remove_inplace', 'removal_masks'):
            untagged = self.results[f'3 open / {name} untagged rejected']['replies'][0]
            assert not untagged['ok'] and untagged['error'].endswith('need a tag'), untagged
        no_hold = self.results['3 open / remove_inplace tagged no hold']['replies'][0]
        assert not no_hold['ok'] and no_hold['error'] == 'the removal was not asked for this photo', no_hold
        untagged_identity = self.results['3 open / lama_identity_check untagged rejected']['replies'][0]
        assert not untagged_identity['ok'] and untagged_identity['error'] == 'lama_identity_check requires a tagged export request', untagged_identity
        no_hold_identity = self.results['3 open / lama_identity_check tagged no hold']['replies'][0]
        assert not no_hold_identity['ok'] and no_hold_identity['error'] == 'the removal was not asked for this photo', no_hold_identity
        untagged_apply = self.results['3 open / lama_apply untagged rejected']['replies'][0]
        assert not untagged_apply['ok'] and untagged_apply['error'] == 'lama_apply requires a tagged export request', untagged_apply
        no_hold_apply = self.results['3 open / lama_apply tagged no hold']['replies'][0]
        assert not no_hold_apply['ok'] and no_hold_apply['error'] == 'the removal was not asked for this photo', no_hold_apply
        untagged_check = self.results['3 open / lama_apply_check untagged rejected']['replies'][0]
        assert not untagged_check['ok'] and untagged_check['error'] == 'lama_apply_check requires a tagged export request', untagged_check
        no_target_check = self.results['3 open / lama_apply_check tagged no target']['replies'][0]
        assert not no_target_check['ok'] and no_target_check['error'] == 'lama_apply_check requires a target path', no_target_check
        # closed again
        self.state('4 closed', [R('close'), R('close', label='close again')])
        self.state('4 closed', anywhere(1) + photo_files(1) + photo_edits(1) + tagged(1)
                   + malformed())
        # a photo with a capture time (a sidecar's, as capture-time.test.mjs does), whose
        # change is the one capture_times reply that says ok
        dated = Path(self.tmp) / 'dated' / 'c.tif'
        self.state('5 dated', [R('import', files=[str(dated)], label='import dated')])
        c = self.results['5 dated / import dated']['replies'][0]['images'][0]['imgid']
        self.state('5 dated', [R('capture_times', entries=[{'imgid': c, 'before': DATED, 'after': '2026:10:31 23:59:59.625'}],
                                 label='capture_times dated')])
        # A nested row goes, a sibling whose name begins with the same
        # string remains, and the engine leaves both directories on disk.
        nested = a.parent / 'nested' / 'child.tif'
        sibling = a.parent.with_name(a.parent.name + '-extra') / 'sibling.tif'
        for file in [nested, sibling]:
            file.parent.mkdir()
            shutil.copyfile(a, file)
        ids = {}
        for file, label in [(nested, 'nested'), (sibling, 'sibling')]:
            self.state('6 forget folder', [R('import', files=[str(file)], label=label)])
            ids[label] = self.results[f'6 forget folder / {label}']['replies'][0]['images'][0]['imgid']
        for n in range(1, 6):
            label = f'create version {n}'
            self.state('6 forget folder', [R('copy', imgid=ids['nested'], label=label)])
            reply = self.results[f'6 forget folder / {label}']['replies'][0]
            assert reply['ok'], reply
        self.state('6 forget folder', [
            R('forget_folder', path=str(a.parent), label='forget photos folder'),
            R('meta', imgid=ids['nested'], label='forgot nested photo'),
            R('meta', imgid=ids['sibling'], label='kept sibling photo'),
        ])
        assert self.results['6 forget folder / forget photos folder']['replies'][0]['ok']
        assert not self.results['6 forget folder / forgot nested photo']['replies'][0]['ok']
        assert self.results['6 forget folder / kept sibling photo']['replies'][0]['ok']
        assert nested.is_file() and sibling.is_file()
        archived = a.parent.with_name('archived')
        a.parent.rename(archived)
        moved = archived / nested.relative_to(a.parent)
        reply = self.run_one('6 forget folder', R('import', files=[str(moved)], label='import moved versions'))[0]
        images = reply['images']
        actual_versions = sorted(image['version'] for image in images)
        assert actual_versions == list(range(6)), actual_versions
        for image in images:
            version = image['version']
            label = f'open moved version {version}'
            self.state('6 forget folder', [R('open', path=str(moved), imgid=image['imgid'], label=label)])
            assert self.results[f'6 forget folder / {label}']['replies'][0]['ok']
        self.state('6 forget folder', [R('close', label='close moved photo')])
        # The catalog lists text for each copy after it has re-read its XMP.
        copy_id = next(image['imgid'] for image in images if image['version'] == 1)
        metadata = {'title': 'Dawn', 'creator': 'Élodie', 'notes': 'First pass'}
        edit = self.run_one('7 library metadata', R('meta_set', imgid=copy_id, **metadata))[0]
        assert edit['ok'], edit
        forget = self.run_one('7 library metadata', R('forget_folder', path=str(archived)))[0]
        assert forget['ok'], forget
        reloaded = self.run_one('7 library metadata', R('import', files=[str(moved)]))[0]['images']
        copy = next(image for image in reloaded if image['version'] == 1)
        original = next(image for image in reloaded if image['version'] == 0)
        assert {key: copy['metadata'][key] for key in metadata} == metadata, copy
        assert original['metadata']['title'] == '', original
        self.rating_toggle_cases()
        self.exposure_area_cases()
        self.agx_auto_cases()
        self.agx_own_presets_cases()
        self.filmic_cases()
        self.rgblevels_cases()
        self.toneequal_auto_cases()
        self.profilegamma_auto_cases()
        self.monochrome_pick_cases()
        self.colorequal_white_pick_cases()
        self.colorbalance_pick_cases()
        self.colorharmonizer_cases()
        self.graduatednd_cases()
        self.channelmixerrgb_pick_cases()
        self.splittoning_pick_cases()
        self.colorize_pick_cases()
        self.borders_pick_cases()
        self.tonecurve_pick_cases()
        self.rgbcurve_pick_cases()
        self.watermark_pick_cases()
        self.colorzones_cases()
        self.satcurvergb_cases()
        self.lab_pick_and_contrast_cases()
        self.rasterfile_cases()
        self.liquify_cases()
        self.location_set_cases()
        self.snapshot_cases()
        self.state('5 dated', [R('quit')])


def summary(results):
    return collections.Counter(k.split(' / ')[0] for k in results)


def diff(old, new):
    problems = []
    for key in sorted(set(old) | set(new)):
        if key not in new:
            problems.append(f'{key}: missing from this run')
        elif key not in old:
            problems.append(f'{key}: not in the recording')
        elif old[key] != new[key]:
            problems.append(f'{key}:\n    was {json.dumps(old[key], sort_keys=True)[:600]}'
                            f'\n    now {json.dumps(new[key], sort_keys=True)[:600]}')
    return problems


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--engine', type=Path, default=ROOT / 'build/bin/darktable-engine')
    parser.add_argument('--timeout', type=float, default=60, help='seconds a reply may take')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--record', type=Path, metavar='FILE', help='write the normalized replies')
    mode.add_argument('--fixtures', type=Path, metavar='DIR', help='write the raw replies, per command')
    mode.add_argument('--compare', type=Path, metavar='FILE', help='diff against a recording; exit 1 on a difference')
    args = parser.parse_args()

    found = source_commands(ROOT / 'engine/main.c')
    if found != COMMANDS:
        print('engine/main.c commands differ from COMMANDS in this script:')
        print('  only in main.c:', sorted(set(found) - set(COMMANDS)))
        print('  only in script:', sorted(set(COMMANDS) - set(found)))
        return 1

    with tempfile.TemporaryDirectory(prefix='immage-protocol-') as tmp:
        work = Path(tmp).resolve()
        photos = work / 'photos'
        photos.mkdir()
        (work / 'empty').mkdir()
        files = [photos / 'a.tif', photos / 'b.tif']
        files[0].write_bytes(background.tiff(64, 48))
        (work / 'dated').mkdir()
        (work / 'dated' / 'c.tif').write_bytes(background.tiff(64, 48))
        (work / 'dated' / 'c.tif.xmp').write_text(
            '<?xml version="1.0"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF '
            'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" '
            f'xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:DateTimeOriginal="{DATED}"/></rdf:RDF></x:xmpmeta>')
        files[1].write_bytes(background.tiff(48, 64))
        run = Run(args, work)
        try:
            run.go(files)
            code = run.engine.child.wait(timeout=30)
            assert code == 0, f'engine exited with {code} after quit'
        except BaseException:
            run.engine.log.flush()
            print(run.engine.log_path.read_text(errors='replace')[-3000:], file=sys.stderr)
            raise
        finally:
            run.engine.stop()
        results = run.results

    missed = sorted(set(COMMANDS) - run.commands)
    print(f'{len(results)} requests over {len(COMMANDS)} commands in {len(summary(results))} states: '
          + ', '.join(f'{s}: {n}' for s, n in sorted(summary(results).items())))
    if missed:
        print('commands never sent:', missed)
        return 1
    if args.record:
        args.record.write_text(json.dumps(results, indent=1, sort_keys=True) + '\n')
        print(f'recorded to {args.record}')
    elif args.fixtures:
        args.fixtures.mkdir(parents=True, exist_ok=True)
        for old in args.fixtures.glob('*.json'):
            old.unlink()
        for cmd, kept in sorted(run.fixtures.items()):
            text = json.dumps([k[1] for k in kept], indent=1, sort_keys=True) + '\n'
            (args.fixtures / f'{cmd}.json').write_text(text)
        print(f'wrote fixtures for {len(run.fixtures)} commands to {args.fixtures}')
    elif args.compare:
        problems = diff(json.loads(args.compare.read_text()), results)
        for p in problems:
            print('DIFFERS', p)
        print(f'{len(problems)} of {len(results)} requests differ from {args.compare}'
              if problems else f'all {len(results)} replies match {args.compare}')
        return 1 if problems else 0
    return 0


if __name__ == '__main__':
    sys.exit(main())
