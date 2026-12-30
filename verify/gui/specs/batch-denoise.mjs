// SPDX-License-Identifier: GPL-3.0-or-later
// Batch AI Denoise on two copied RAW fixtures with a selected JPEG that is
// skipped (9e2b5478, b6d0efbc). Beyond the dialog, progress and refreshed-grid
// flow, the case first edits the first RAW through real WebDriver input — a
// grid Transform flip, a Basic Exposure drag, and a drawn gradient mask with a
// masked Exposure nudge — then verifies the written files independently of the
// app, from the run's own fixture copies only (no DOM state mutation, no Tauri
// calls, read-only file inspection the runner allows):
//
//  - 9e2b5478: the denoised DNG's own TIFF bytes are parsed for OpcodeList3
//    (tag 51022). A DNG source's own opcode list is parsed too and must
//    reappear in the output's IFD0 with the same opcode ids and coefficients
//    (equal within darktable's float round-trip); a source format whose
//    embedded correction darktable does not read as DNG opcodes (Sony,
//    Panasonic, Canon, Nikon) must produce none. For an Olympus ORF source the
//    correction data lives in the makernote (Exif.OlympusIp.0x150a/0x150c),
//    which this spec deliberately does not parse: whatever the DNG carries is
//    structure-checked and measured, and the hard presence assert needs the
//    runner to record the source's correction type (reported with the case).
//  - shared DNG: both XMP sidecars are parsed. The enhanced DNG's history must
//    carry the source's active stack, including its RAW modules, carried
//    verbatim per module instance (params and blend/mask data equal), with nums
//    renumbered contiguously from 0 and history_end matching the stack — the
//    old safe-paste gaps that truncated later edits must not reappear. The
//    unedited second RAW's DNG must carry none of the first photo's edits.
//
// Prerequisite: the runner copies the rawdenoise-nind model into the isolated
// profile before launch; while build/ai-models/rawdenoise-nind is missing
// (currently a dangling symlink) the run cannot start — a blocked
// prerequisite, never a pass.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { click, inspect, openTool, rangeSelector, reveal } from '../support/controls.mjs';
import { Blocked, panel, textButton, openMaskGroup } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import * as read from '../support/observations.mjs';
import { settledPhoto } from './smoke.mjs';

const en = JSON.parse(await readFile(new URL('../../../app/src/locales/en.json', import.meta.url), 'utf8'));
const say = (key, fallback) => en[key] ?? fallback;
const RIGHT = '\uE014'; // WebDriver right-arrow key

function outgoingRequests(log) {
  const markers = ['[engine] > ', '[engine] export ', '[engine] import ', '[engine] thumb ', '[engine] meta '];
  return log.split('\n').flatMap(line => {
    const found = markers.map(marker => ({ marker, at: line.indexOf(marker) })).filter(item => item.at >= 0)
      .sort((a, b) => a.at - b.at)[0];
    if (!found) return [];
    try { return [JSON.parse(line.slice(found.at + found.marker.length))]; } catch { return []; }
  });
}
const requestAfter = (log, offset, predicate) => outgoingRequests(log.slice(offset)).find(predicate);

// ---------------------------------------------------------------------------
// Read-only TIFF/DNG inspection of this run's own fixture copies.
// ---------------------------------------------------------------------------

const TYPE_SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };
const TAG_SUBIFDS = 330, TAG_ORIENTATION = 274, TAG_OPCODE_LIST3 = 51022;
const OPCODE_WARP_RECTILINEAR = 1, OPCODE_VIGNETTE_RADIAL = 3;
// darktable also reads opcode 9 (gain map) from OpcodeList3, but denoised_metadata
// (engine/strip.cc) carries only warp and vignette; other ids are measured, not asserted.
const CARRIED_OPCODES = [OPCODE_WARP_RECTILINEAR, OPCODE_VIGNETTE_RADIAL];

function ifdEntries(buf, offset, little) {
  const u16 = o => little ? buf.readUInt16LE(o) : buf.readUInt16BE(o);
  const u32 = o => little ? buf.readUInt32LE(o) : buf.readUInt32BE(o);
  const count = u16(offset);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const at = offset + 2 + i * 12;
    const type = u16(at + 2), n = u32(at + 4);
    const size = (TYPE_SIZE[type] ?? 1) * n;
    entries.push({ tag: u16(at), type, count: n, at: size <= 4 ? at + 8 : u32(at + 8), size });
  }
  return { entries, next: u32(offset + 2 + count * 12) };
}

// IFD0, its chain and every SubIFD (tag 330), depth- and count-limited.
// Accepts the raw containers' TIFF magics: 42 (TIFF/DNG/CR2/NEF/ARW), 0x4f52
// (Olympus ORF, 'IIRO') and 0x55 (Panasonic RW2, 'IIU').
export function tiffIfds(buf) {
  const little = buf.toString('latin1', 0, 2) === 'II';
  const magic = little ? buf.readUInt16LE(2) : buf.readUInt16BE(2);
  if (![42, 0x4f52, 0x55].includes(magic)) throw new Error('not a TIFF/DNG raw file');
  const u32 = o => little ? buf.readUInt32LE(o) : buf.readUInt32BE(o);
  const ifds = [];
  const walk = (offset, depth) => {
    if (!offset || depth > 6 || ifds.length >= 64 || offset + 2 > buf.length) return;
    const { entries, next } = ifdEntries(buf, offset, little);
    ifds.push({ offset, entries, byTag: new Map(entries.map(e => [e.tag, e])) });
    for (const e of entries)
      if (e.tag === TAG_SUBIFDS)
        for (let i = 0; i < e.count; i++) walk(u32(e.at + i * 4), depth + 1);
    walk(next, depth);
  };
  walk(u32(4), 0);
  return { little, ifds };
}

function tagUint(buf, ifd, tag, little) {
  const e = ifd.byTag.get(tag);
  if (!e) return null;
  if (e.type === 3) return little ? buf.readUInt16LE(e.at) : buf.readUInt16BE(e.at);
  if (e.type === 4 || e.type === 13) return little ? buf.readUInt32LE(e.at) : buf.readUInt32BE(e.at);
  return null;
}

function tagBytes(buf, ifd, tag) {
  const e = ifd.byTag.get(tag);
  return e ? buf.subarray(e.at, e.at + e.size) : null;
}

// DNG opcode list: u32be count, then per opcode u32be id, version, flags, size
// and payload (all big-endian, darktable/src/common/dng_opcode.c).
export function parseOpcodeList(bytes) {
  const u32 = o => bytes.readUInt32BE(o);
  const count = u32(0);
  const out = [];
  let at = 4;
  for (let i = 0; i < count; i++) {
    if (at + 16 > bytes.length) throw new Error('opcode list header past end of tag');
    const id = u32(at), version = u32(at + 4), flags = u32(at + 8), size = u32(at + 12);
    if (at + 16 + size > bytes.length) throw new Error(`opcode ${id} payload past end of tag`);
    out.push({ id, version, flags, payload: bytes.subarray(at + 16, at + 16 + size) });
    at += 16 + size;
  }
  return out;
}

// WarpRectilinear payload: u32be planes, planes * 6 f64be terms, 2 f64be centre.
function warpDoubles(payload) {
  const planes = payload.readUInt32BE(0);
  const doubles = [];
  for (let i = 0; i < planes * 6 + 2; i++) doubles.push(payload.readDoubleBE(4 + i * 8));
  return { planes, coefficients: doubles.slice(0, planes * 6), centre: doubles.slice(planes * 6) };
}

// VignetteRadial payload: 5 f64be terms and 2 f64be centre.
function vignetteDoubles(payload) {
  const doubles = [];
  for (let i = 0; i < 7; i++) doubles.push(payload.readDoubleBE(i * 8));
  return { coefficients: doubles.slice(0, 5), centre: doubles.slice(5) };
}

// Every OpcodeList3 in the file, with the index of the IFD holding it (0 = IFD0).
export function fileOpcodeLists(buf) {
  const { little, ifds } = tiffIfds(buf);
  const found = [];
  ifds.forEach((ifd, index) => {
    const bytes = tagBytes(buf, ifd, TAG_OPCODE_LIST3);
    if (bytes) found.push({ ifd: index, opcodes: parseOpcodeList(bytes) });
  });
  return { little, ifds, found };
}

// ---------------------------------------------------------------------------
// Read-only XMP sidecar history inspection (darktable's own attribute format).
// ---------------------------------------------------------------------------

export function historyOf(text) {
  const end = Number(text.match(/darktable:history_end="(\d+)"/)?.[1] ?? 0);
  const entries = [];
  for (const m of text.matchAll(/<rdf:li\s+([^>]*?)\/>/gs)) {
    const a = m[1];
    const operation = a.match(/darktable:operation="([^"]*)"/)?.[1];
    if (operation == null) continue;
    entries.push({
      num: Number(a.match(/darktable:num="(\d+)"/)?.[1] ?? NaN),
      operation,
      enabled: a.match(/darktable:enabled="(\d)"/)?.[1] === '1',
      multiPriority: Number(a.match(/darktable:multi_priority="(\d+)"/)?.[1] ?? 0),
      params: a.match(/darktable:params="([^"]*)"/)?.[1] ?? '',
      blendopParams: a.match(/darktable:blendop_params="([^"]*)"/)?.[1] ?? '',
    });
  }
  return { end, entries: entries.sort((x, y) => x.num - y.num) };
}

// The active stack (below history_end), one latest entry per module instance.
export function activeGroups(history) {
  const groups = new Map();
  for (const e of history.entries) {
    if (!(e.num < history.end)) continue;
    const key = `${e.operation}#${e.multiPriority}`;
    const cur = groups.get(key);
    if (!cur || e.num > cur.num) groups.set(key, e);
  }
  return groups;
}

// A stable serialization of an activeGroups map (JSON.stringify drops Maps).
const groupsKey = g => JSON.stringify(Object.fromEntries([...g.entries()].sort(([a], [b]) => (a < b ? -1 : 1))));

const sidecarText = async (t, file) => (await t.sidecarsNamed()).find(s => s.file === file)?.text ?? null;

// Wait until the sidecar exists, satisfies test, and four reads in a row agree.
async function settledHistory(t, file, test, what, timeout = 90000) {
  let last = null, same = 0;
  return until(async () => {
    const text = await sidecarText(t, file);
    if (!text) return false;
    const now = historyOf(text);
    if (!test(now)) { same = 0; last = null; return false; }
    const serialized = JSON.stringify(now);
    same = serialized === last ? same + 1 : 0;
    last = serialized;
    return same >= 3 ? now : false;
  }, what, timeout);
}

// ---------------------------------------------------------------------------
// Real WebDriver edit steps on the first RAW.
// ---------------------------------------------------------------------------

// Flip the only selected photo from the grid's Transform submenu (release-0510's
// gridTransform path), so no crop mode is entered.
async function flipInGrid(t, thumb) {
  const c = await reveal(t, thumb);
  await t.driver.rightClick(c.x, c.y);
  await until(() => t.driver.observe(() => !!document.querySelector('.context-menu')), 'the photo menu');
  const p = await reveal(t, '.context-menu .has-sub > button', say('library.menu.transform', 'Transform'));
  await t.driver.move(p.x, p.y);
  await until(() => t.driver.observe(() => [...document.querySelectorAll('.context-menu.submenu')]
    .some(e => getComputedStyle(e).display !== 'none')), 'the Transform submenu');
  await textButton(t, '.context-menu.submenu', say('library.menu.flipH', 'Flip Horizontal'));
  await until(() => t.driver.observe(() => !document.querySelector('.context-menu')), 'the menu closes after the flip');
  await t.evidence('denoise-first-flipped');
}

async function openInEdit(t, thumbImage) {
  const c = await reveal(t, thumbImage);
  await t.driver.point(c.x, c.y, 2);
  await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')),
    'the double-click opens the photo and leaves the grid');
  await settledPhoto(t);
}

// Drag the Basic panel's Exposure slider up by one stop (smoke's exposure path).
async function editExposure(t) {
  await panel(t, 'basic');
  const slider = await until(async () => {
    const s = await t.driver.observe(read.exposure);
    return s?.visible && s.hit && !s.disabled && s;
  }, 'a visible Exposure slider');
  const baseline = await settledPhoto(t);
  const target = Math.min(slider.max, slider.value + 1);
  const { x, y, width, height } = slider.bounds;
  const at = v => ({ x: x + 8 + (width - 16) * (v - slider.min) / (slider.max - slider.min), y: y + height / 2 });
  await t.driver.drag(at(slider.value), at(target));
  await until(async () => Math.abs((await t.driver.observe(read.exposure)).value - target) < .3, `Exposure near ${target}`);
  await settledPhoto(t, p => p.hash !== baseline.hash);
  await t.evidence('denoise-first-exposure');
}

// Draw a linear-gradient mask on the photo and raise the exposure through it
// (mask-fold's draw and mask-menu's Tone nudge), so the source history carries
// mask data that b6d0efbc must carry over.
async function editMask(t) {
  await openTool(t, 'masks');
  const baseline = await settledPhoto(t);
  // Arm the Linear Gradient tool and verify it took: the shape menu's button
  // toggles the tool, and the photo's svg.mask-svg carries the .drawing class
  // only while a tool is armed. A dropped menu click leaves the tool unarmed
  // and the drag below pans the viewer instead of drawing, so re-click only
  // while unarmed (never re-click an armed tool: it would disarm it).
  const armed = () => t.driver.observe(() => !!document.querySelector('svg.mask-svg.drawing'));
  const pickGradient = async (label) => {
    if (!await t.driver.observe(() => !!document.querySelector('.shape-menu-list'))) await click(t, '.create-mask');
    await textButton(t, '.shape-menu-list', say('fields.text.Linear Gradient', 'Linear Gradient'));
    await until(armed, label, 5000);
  };
  if (!await armed()) {
    await pickGradient('the Linear Gradient tool armed').catch(async () => {
      if (await armed()) return;
      await pickGradient('the Linear Gradient tool armed (retried)');
    });
  }
  const photo = await reveal(t, 'svg.mask-svg');
  const rows = () => t.driver.observe(() => document.querySelectorAll('.mask-list .mask-row').length);
  const masksBefore = await rows();
  const draw = () => t.driver.drag({ x: photo.x - photo.bounds.width * .15, y: photo.y },
                                   { x: photo.x + photo.bounds.width * .15, y: photo.y + photo.bounds.height * .12 });
  // what the drag did, for the report when no mask comes of it: the pointer events, and each change of the overlay's state
  await t.driver.observe(() => {
    const t0 = performance.now(), log = window.__maskDraw = [];
    const add = x => { if (log.length < 80) log.push(`${Math.round(performance.now() - t0)} ${x}`); };
    const state = () => { const v = document.querySelector('svg.mask-svg'); return v ? v.getAttribute('class') : 'no overlay'; };
    let was = state(); add(`state ${was}`);
    for (const k of ['pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture', 'click', 'keydown'])
      window.addEventListener(k, e => add(`${k} ${e.target?.tagName}.${e.target?.getAttribute?.('class')} ${Math.round(e.clientX)},${Math.round(e.clientY)} ${state()}`), true);
    new MutationObserver(() => { const now = state(); if (now !== was) add(`state ${was = now}`); })
      .observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  });
  await draw();
  // The drag must draw a mask. A dropped drag is retried once with the tool
  // still armed; a second miss fails the case rather than masking an app bug.
  if (!await until(async () => (await rows()) > masksBefore, 'the drag drew a mask', 5000).catch(() => false)) {
    await draw();
    await until(async () => (await rows()) > masksBefore, 'the drag drew a mask (retried)', 5000).catch(async e => {
      t.measure({ name: 'mask-draw', log: await t.driver.observe(() => window.__maskDraw) });
      throw e;
    });
  }
  // the new mask folds its settings card, moving the groups: openMaskGroup aims once they stop
  await openMaskGroup(t, 'Tone');
  await until(() => t.driver.observe(() => !!document.querySelector('[data-control-id="l_exposure"] input[type=range]')),
    'the mask Tone group open');
  // the Tone group unfolds with an animation: aim only once the slider has stopped moving, and send the arrow keys
  // only to a focused slider (elsewhere they step to the next photo)
  let slider, lastY;
  await until(async () => {
    slider = await reveal(t, rangeSelector('l_exposure'));
    const still = slider.bounds.y === lastY;
    lastY = slider.bounds.y;
    if (!still) await new Promise(r => setTimeout(r, 400));
    return still;
  }, 'the mask Exposure slider stops moving');
  const before = +slider.value;
  await t.driver.point(slider.bounds.x + slider.bounds.width * (before - slider.min) / (slider.max - slider.min), slider.y);
  await until(() => t.driver.observe(s => document.activeElement === document.querySelector(s), rangeSelector('l_exposure')),
    'the mask Exposure slider has focus');
  await t.driver.keys(...Array(8).fill(RIGHT));
  await until(async () => +(await t.driver.observe(inspect, rangeSelector('l_exposure'))).value > before + .05,
    'the masked exposure raised');
  await settledPhoto(t, p => p.hash !== baseline.hash);
  await t.evidence('denoise-first-mask');
}

// ---------------------------------------------------------------------------
// File-derived expectations and assertions.
// ---------------------------------------------------------------------------

const close = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

function assertOpcodeStructure(stem, opcodes) {
  for (const o of opcodes) {
    assert(CARRIED_OPCODES.includes(o.id), `${stem}: unexpected opcode id ${o.id} in the denoised DNG`);
    assert.equal(o.version, 0x01030000, `${stem}: opcode ${o.id} declares DNG 1.3.0.0`);
    if (o.id === OPCODE_WARP_RECTILINEAR) {
      assert(o.payload.length >= 4, `${stem}: warp payload holds its plane count`);
      const { planes, coefficients, centre } = warpDoubles(o.payload);
      assert([1, 3].includes(planes), `${stem}: warp plane count ${planes}`);
      assert.equal(o.payload.length, 4 + 8 * (planes * 6 + 2), `${stem}: warp payload size`);
      assert([...coefficients, ...centre].every(Number.isFinite), `${stem}: warp coefficients are finite`);
    } else {
      assert.equal(o.payload.length, 56, `${stem}: vignette payload size`);
      const { coefficients, centre } = vignetteDoubles(o.payload);
      assert([...coefficients, ...centre].every(Number.isFinite), `${stem}: vignette coefficients are finite`);
    }
  }
}

// 9e2b5478: what the denoised DNG must carry, derived from the source's own bytes.
function checkLensOpcodes(t, stem, src, dng) {
  const out = fileOpcodeLists(dng);
  const ifd0 = out.found.find(f => f.ifd === 0);
  const ext = src.ext;
  const measure = { name: `${stem}-lens-opcodes`, source: ext,
    ifd0: ifd0 ? ifd0.opcodes.map(o => o.id) : [],
    otherIfds: out.found.filter(f => f.ifd !== 0).map(f => ({ ifd: f.ifd, ids: f.opcodes.map(o => o.id) })) };
  if (ext === '.dng') {
    // A DNG source's own list is parsed independently; darktable reads ids 1, 3
    // (and 9, which denoised_metadata does not carry — measured, not asserted).
    const srcLists = fileOpcodeLists(src.buf).found.flatMap(f => f.opcodes);
    const expected = srcLists.filter(o => CARRIED_OPCODES.includes(o.id));
    measure.sourceIds = srcLists.map(o => o.id);
    if (expected.length) {
      assert(ifd0, `${stem}: the source DNG's OpcodeList3 is rewritten into the denoised DNG's IFD0`);
      assertOpcodeStructure(stem, ifd0.opcodes);
      assert.deepEqual(ifd0.opcodes.map(o => o.id).sort((a, b) => a - b), expected.map(o => o.id).sort((a, b) => a - b),
        `${stem}: the same lens-correction opcode ids carry over`);
      for (const o of ifd0.opcodes) {
        const s = expected.find(x => x.id === o.id);
        if (o.id === OPCODE_WARP_RECTILINEAR) {
          const a = warpDoubles(o.payload), b = warpDoubles(s.payload);
          assert.equal(a.planes, b.planes, `${stem}: the warp plane count carries over`);
          assert(a.coefficients.every((v, i) => close(v, b.coefficients[i])),
            `${stem}: the warp coefficients carry over (darktable stores them as float)`);
          assert(a.centre.every((v, i) => close(v, b.centre[i])), `${stem}: the warp centre carries over`);
        } else {
          const a = vignetteDoubles(o.payload), b = vignetteDoubles(s.payload);
          assert(a.coefficients.every((v, i) => close(v, b.coefficients[i])),
            `${stem}: the vignette coefficients carry over`);
          assert(a.centre.every((v, i) => close(v, b.centre[i])), `${stem}: the vignette centre carries over`);
        }
      }
    } else {
      assert(!ifd0, `${stem}: a source DNG without lens-correction opcodes produces none`);
    }
  } else if (ext === '.orf') {
    // Olympus correction data is in the makernote (Exif.OlympusIp.0x150a/0x150c),
    // not parsed here: structure-check whatever appeared and measure the rest.
    // The hard presence assert needs the runner to record the source's
    // correction type; both locally available ORFs shoot with it Off.
    if (ifd0) assertOpcodeStructure(stem, ifd0.opcodes);
    measure.note = 'ORF makernote not parsed in-spec; presence asserted only structurally';
  } else {
    // Sony/Panasonic travel in IFD0 natively and Canon/Nikon carry no embedded
    // correction darktable reads: _lens_opcodes writes no OpcodeList3.
    assert(!ifd0, `${stem}: no OpcodeList3 is written for a ${ext} source`);
  }
  t.measure(measure);
  return out;
}

// The enhanced sidecar's history must preserve the source's complete active stack.
function checkHistoryCarryOver(t, stem, srcHistory, dstHistory) {
  const src = activeGroups(srcHistory);
  const expected = new Map(src);
  const dst = dstHistory.entries;
  // the renumbering the commit added: contiguous from 0, history_end on the stack
  assert.deepEqual(dst.map(e => e.num), dst.map((_, i) => i),
    `${stem}: the denoised history is renumbered contiguously from 0`);
  assert.equal(dstHistory.end, dst.length,
    `${stem}: history_end matches the contiguous stack (no truncation of later edits)`);
  // every edited module instance carries over verbatim
  for (const [key, e] of expected) {
    const d = dst.find(x => x.operation === e.operation && x.multiPriority === e.multiPriority);
    assert(d, `${stem}: ${key} carries over to the denoised DNG`);
    assert.equal(d.enabled, e.enabled, `${stem}: ${key} keeps its enabled state`);
    // mask_manager is only the marker darktable keeps the drawn shapes under: it has
    // no settings or blending, and the import fills its empty fields with defaults
    if (e.operation === 'mask_manager') {
      assert.match(e.params + d.params, /^0*$/, `${stem}: ${key} holds no settings`);
      continue;
    }
    assert.equal(d.params, e.params, `${stem}: ${key} params carry over verbatim`);
    assert.equal(d.blendopParams, e.blendopParams, `${stem}: ${key} blend/mask data carries over verbatim`);
  }
  // The shared DNG remains a RAW-derived edit stack, including its RAW modules.
  for (const op of ['rawprepare', 'demosaic'])
    if ([...src.values()].some(e => e.operation === op))
      assert(dst.some(e => e.operation === op), `${stem}: RAW module ${op} carries over`);
  // the last active edit sits below history_end (the old gap-truncation bug)
  const last = [...expected.values()].sort((a, b) => a.num - b.num).at(-1);
  if (last) {
    const d = dst.find(x => x.operation === last.operation && x.multiPriority === last.multiPriority);
    assert(d && d.num < dstHistory.end, `${stem}: the last edit (${last.operation}) is below history_end`);
  }
  t.measure({ name: `${stem}-history`, source: [...src.keys()], denoised: dst.map(e => `${e.operation}#${e.multiPriority}`),
    historyEnd: dstHistory.end, carried: [...expected.keys()] });
  return expected;
}

// ---------------------------------------------------------------------------

export async function batchDenoise(t) {
  const tile = stem => `.filmstrip.grid .thumb[title^="${stem}"]`;
  const first = `${tile('denoise-first.')} .thumb-image`;
  const dialog = '.modal.denoise';
  await click(t, '.rail .library-toggle');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'the Library grid');

  // The copied sources of this run, discovered from the fixture folder itself.
  const sources = {};
  for (const stem of ['denoise-first', 'denoise-second']) {
    const name = (await t.fixtureFiles()).find(n => n.startsWith(`${stem}.`) && !n.endsWith('.xmp'));
    if (!name) throw new Blocked(`${stem}: no copied source in the run's fixture folder`);
    sources[stem] = { name, ext: name.slice(stem.length).toLowerCase(), buf: await readFile(join(t.fixtureDir, name)) };
  }
  const firstSrc = sources['denoise-first'];
  t.measure({ name: 'batch-denoise-sources', files: Object.values(sources).map(s => s.name) });
  // snapshot before any edit: a fresh copy has no sidecar, so every entry found
  // later came from this case's own WebDriver input
  const preEdit = await sidecarText(t, `${firstSrc.name}.xmp`);

  // --- edit the first RAW through real input (flips/masks the fixture supports) ---
  // The flip goes last: it right-clicks, after which WebKitWebDriver leaves out a
  // drag's press (webdriver.mjs rightClick), and the mask would never be drawn.
  await openInEdit(t, first);
  await editExposure(t);
  await editMask(t);
  await click(t, '.rail .library-toggle');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'back in the Library grid');
  await click(t, first);
  await flipInGrid(t, first);

  // The source sidecar must record the edits (file-derived preconditions).
  const srcHistory = await settledHistory(t, `${firstSrc.name}.xmp`, h => {
    const active = [...activeGroups(h).values()];
    return active.some(e => e.operation === 'flip')
      && active.some(e => e.operation === 'mask_manager')
      && active.some(e => e.operation === 'exposure');
  }, 'the source sidecar records the flip, mask and exposure edits');
  const srcActive = activeGroups(srcHistory);
  assert([...srcActive.values()].some(e => e.operation === 'flip'), 'the grid flip is in the source sidecar');
  assert([...srcActive.values()].some(e => e.operation === 'mask_manager'), 'the drawn mask is in the source sidecar');
  assert([...srcActive.values()].some(e => e.operation === 'exposure'), 'the exposure edit is in the source sidecar');
  if (preEdit) {
    const before = activeGroups(historyOf(preEdit));
    assert([...srcActive].some(([k, e]) => !before.has(k) || before.get(k).params !== e.params
      || before.get(k).blendopParams !== e.blendopParams), 'the edits changed the source sidecar history');
  }

  // --- the existing batch flow ---
  await click(t, first);
  await t.driver.chord('\uE009', 'a');
  const { x, y } = await reveal(t, first);
  await t.driver.rightClick(x, y);
  const menuButton = await until(() => t.driver.observe(() =>
    [...document.querySelectorAll('.context-menu:not(.submenu) > button')].findIndex(button =>
      button.textContent.trim() === 'AI Denoise…') + 1), 'Library AI Denoise action');
  await click(t, `.context-menu:not(.submenu) > button:nth-of-type(${menuButton})`);
  await until(() => t.driver.observe(selector => {
    const modal = document.querySelector(selector);
    const canvas = modal?.querySelector('.denoise-view canvas');
    if (!canvas || modal.querySelector('.denoise-state')) return false;
    const pixel = canvas.getContext('2d').getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
    return pixel[3] > 0;
  }, dialog), 'selected RAW preview', 90000);
  const summary = await t.driver.observe(selector => document.querySelector(selector).textContent, dialog);
  assert.match(summary, /Denoise 2 RAW photos/);
  assert.match(summary, /1 selected photo will be skipped/);
  await t.evidence('batch-preview', dialog);
  await click(t, `${dialog} button.primary`);
  await until(() => t.driver.observe(() =>
    [...document.querySelectorAll('.activity')].some(el => /AI Denoise [01] of 2/.test(el.textContent))),
  'batch progress');
  await until(() => t.driver.observe(() =>
    [...document.querySelectorAll('.activity')].some(el => el.textContent.includes('AI Denoise completed for 2 of 2 photos'))),
  'successful batch outcome', 240000);
  for (const stem of ['denoise-first', 'denoise-second']) {
    assert((await t.fixtureFiles()).includes(`${stem}-enhanced.dng`), `${stem} DNG written`);
    await until(() => t.driver.observe(selector => !!document.querySelector(selector),
      tile(`${stem}-enhanced.dng`)), `${stem} DNG in refreshed Library`);
  }

  // --- independent file inspection of what the batch wrote ---
  let firstExpected = null;
  for (const stem of ['denoise-first', 'denoise-second']) {
    const src = sources[stem];
    const dngName = `${stem}-enhanced.dng`;
    const dng = await readFile(join(t.fixtureDir, dngName));
    // the marker denoised_metadata stamps into the DNG's own XMP
    assert(dng.includes('neural_restore') && dng.includes('raw-denoise'),
      `${stem}: the DNG carries the raw-denoise marker`);
    // the orientation stamp denoised_metadata writes matches the source's tag
    const srcTiff = tiffIfds(src.buf), outTiff = tiffIfds(dng);
    const srcOrientation = tagUint(src.buf, srcTiff.ifds[0], TAG_ORIENTATION, srcTiff.little);
    if (srcOrientation != null)
      assert.equal(tagUint(dng, outTiff.ifds[0], TAG_ORIENTATION, outTiff.little), srcOrientation,
        `${stem}: the DNG keeps the source orientation tag`);
    checkLensOpcodes(t, stem, src, dng);

    const dstHistory = await settledHistory(t, `${dngName}.xmp`, () => true, `${stem} denoised sidecar written`);
    if (stem === 'denoise-first') {
      firstExpected = checkHistoryCarryOver(t, stem, srcHistory, dstHistory);
      // the batch must not have rewritten the source's own sidecar
      const after = await sidecarText(t, `${src.name}.xmp`);
      assert(after && groupsKey(activeGroups(historyOf(after))) === groupsKey(srcActive),
        'the source sidecar is unchanged by the batch');
    } else {
      // the unedited second RAW: it has no sidecar, before the batch or after it,
      // so there is no structural requirement beyond contiguity, and none of the
      // first photo's edits may appear
      assert.equal(await sidecarText(t, `${src.name}.xmp`), null, `${stem}: the batch leaves an unedited source without a sidecar`);
      assert.deepEqual(dstHistory.entries.map(e => e.num), dstHistory.entries.map((_, i) => i),
        `${stem}: the denoised history is contiguous from 0`);
      assert.equal(dstHistory.end, dstHistory.entries.length, `${stem}: history_end matches the stack`);
      // the edits this case makes. both files are copies of one RAW, so the
      // modules set up for the camera are the same in both
      const edits = [...firstExpected.values()].filter(x => ['exposure', 'flip', 'mask_manager'].includes(x.operation));
      assert(edits.length >= 3, `the first photo has its Exposure, flip and mask: ${edits.map(x => x.operation)}`);
      for (const x of edits)
        assert(!dstHistory.entries.some(e => x.operation === e.operation && x.multiPriority === e.multiPriority && x.params === e.params),
          `${stem}: no edit of the first photo leaked into the unedited second DNG (${x.operation})`);
      t.measure({ name: `${stem}-history`, denoised: dstHistory.entries.map(e => `${e.operation}#${e.multiPriority}`),
        historyEnd: dstHistory.end });
    }
  }
}

// One visible end-to-end check that AI Denoise and Heal share the same DNG.
// The runner stages the pinned RawNIND and LaMa models into this case's
// isolated profile; all edits below are made through the actual app controls.
export async function sharedEnhanceRaw(t) {
  if (!t.fixture.raw || !/\.(orf|arw|cr2|nef|rw2|raf|dng)$/i.test(t.fixture.file))
    throw new Blocked('shared-enhance-raw requires a configured Bayer or X-Trans RAW fixture');
  const source = t.fixture.file;
  const stem = source.replace(/\.[^.]+$/, '');
  const derivative = `${stem}-enhanced.dng`;
  const sourceHash = (await readFile(join(t.fixtureDir, source))).toString('base64');
  const tile = name => `.filmstrip.grid .thumb[title^="${name}"]`;

  // Start in Edit and use Detail's Denoise… action. The separate batch case
  // covers Library context-menu input; keeping a right-click out of this
  // sequence avoids WebKitWebDriver's known stuck secondary-button state
  // before the real Heal brush gesture below.
  await settledPhoto(t);
  await panel(t, 'detail');
  await textButton(t, '.denoise-tools', 'Denoise…');
  const amount = await reveal(t, '.modal.denoise #denoise-amount');
  const amountAt = value => ({
    x: amount.bounds.x + 8 + (amount.bounds.width - 16) * (value - amount.min) / (amount.max - amount.min),
    y: amount.y,
  });
  await t.driver.drag(amountAt(+amount.value), amountAt(40));
  await until(async () => await t.driver.observe(selector => document.querySelector(selector)?.value, '.modal.denoise #denoise-amount') === '40',
    'AI Denoise Amount is 40');
  const denoiseLog = (await t.engineLog()).length;
  // Color noise goes on the RAW's edit and with it into the DNG
  const tint = await reveal(t, '.modal.denoise #denoise-color');
  await t.driver.drag({ x: tint.bounds.x + 8, y: tint.y }, { x: tint.bounds.x + tint.bounds.width / 2, y: tint.y });
  const tinted = Number(await until(() => t.driver.observe(() => {
    const v = document.querySelector('.modal.denoise #denoise-color')?.value;
    return v !== '0' && v;
  }), 'Color noise moves in the dialog'));
  await click(t, '.modal.denoise button.primary');
  const inDetail = () => t.driver.observe(() => ({
    color: Number(document.querySelector('[data-control-id="cn_amount"] input[type="range"]')?.value ?? NaN),
    action: [...document.querySelectorAll('.denoise-tools button')].some(b => b.textContent.trim() === 'Denoise…') }));
  await until(async () => { const d = await inDetail(); return d.color === tinted && d.action; }, 'the RAW has Color noise in Detail, beside Denoise…');
  const creationRequest = await until(async () => requestAfter(await t.engineLog(), denoiseLog,
    request => request.cmd === 'enhance_apply'), 'the RAW enhance_apply denoise request', 60000);
  assert.equal(creationRequest.denoise, .4, 'the selected amount reaches enhance_apply as 40 percent');
  assert(creationRequest.target.endsWith(`/${derivative}`), `denoise creates the shared path: ${creationRequest.target}`);
  await until(async () => (await t.fixtureFiles()).includes(derivative), 'the shared enhanced DNG is written', 240000);
  const createdHash = (await readFile(join(t.fixtureDir, derivative))).toString('base64');
  assert.notEqual(createdHash, sourceHash, 'AI Denoise writes real DNG pixels without changing the source RAW');

  // Open the DNG, verify its saved Amount in the Denoise dialog, then return to
  // the DNG and make a real Heal spot for the generative brush preview.
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid')))
    await click(t, '.rail .library-toggle');
  await until(() => t.driver.observe(selector => !!document.querySelector(selector), tile(derivative)), 'the enhanced DNG appears in the Library');
  await click(t, tile(derivative), 2);
  await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')),
    'the double-click opens the enhanced DNG in the editor', 60000);
  await settledPhoto(t);
  const sameDngIdentity = await until(() => t.driver.observe(name => {
    const active = document.querySelector('.filmstrip .thumb.active[data-imgid]');
    const title = active?.getAttribute('title') ?? '';
    return active && title === name ? { imgid: Number(active.getAttribute('data-imgid')), title } : false;
  }, derivative), `the editor opens ${derivative}`, 60000);
  await settledPhoto(t);
  assert.equal(sameDngIdentity.title, derivative, `the editor is on ${derivative}`);

  await panel(t, 'detail');
  await until(async () => { const d = await inDetail(); return d.color === tinted && d.action; }, 'the DNG has the same Color noise in Detail');
  await textButton(t, '.denoise-tools', 'Denoise…');
  await until(async () => await t.driver.observe(selector => document.querySelector(selector)?.value,
    '.modal.denoise #denoise-amount') === '40', 'the enhanced DNG displays its saved Amount of 40');
  // the same loupe as a RAW's, made from the RAW the DNG came from
  if (!await t.driver.observe(() => document.querySelector('.modal.denoise .denoise-sharpening-head')?.getAttribute('aria-expanded') === 'true'))
    await click(t, '.modal.denoise .denoise-sharpening-head');
  await until(() => t.driver.observe(() => {
    const error = document.querySelector('.modal.denoise .denoise-state.error');
    if (error) throw new Error(error.textContent);
    const canvas = document.querySelector('.modal.denoise .denoise-view canvas');
    return !!canvas && canvas.width > 100 && !document.querySelector('.modal.denoise .denoise-state')
      && !!document.querySelector('.modal.denoise .nav-rect') && !!document.querySelector('.denoise-sharpening [data-control-id]');
  }), 'the enhanced DNG has the loupe and Sharpening', 120000);
  await t.evidence('shared-dng-dialog');
  const savedAmount = await reveal(t, '.modal.denoise #denoise-amount');
  const updateAt = value => ({
    x: savedAmount.bounds.x + 8 + (savedAmount.bounds.width - 16) * (value - savedAmount.min) / (savedAmount.max - savedAmount.min),
    y: savedAmount.y,
  });
  await t.driver.drag(updateAt(+savedAmount.value), updateAt(55));
  await until(async () => await t.driver.observe(selector => document.querySelector(selector)?.value,
    '.modal.denoise #denoise-amount') === '55', 'AI Denoise Amount changes to 55 on the shared DNG');
  const updateDenoiseLog = (await t.engineLog()).length;
  await click(t, '.modal.denoise button.primary');
  const denoiseRequest = await until(async () => requestAfter(await t.engineLog(), updateDenoiseLog,
    request => request.cmd === 'enhance_apply'), 'the existing shared DNG denoise update', 60000);
  assert.equal(denoiseRequest.denoise, .55, 'the changed amount reaches enhance_apply as 55 percent');
  assert.equal(denoiseRequest.target, creationRequest.target, 'the second Denoise updates the same DNG path');
  assert.equal(denoiseRequest.imgid, sameDngIdentity.imgid, 'the second Denoise uses the enhanced DNG imgid');
  const denoiseUpdatedText = `AI Denoise saved ${derivative}`;
  await until(() => t.driver.observe(text => [...document.querySelectorAll('[role="status"]')]
    .some(node => node.textContent.trim() === text), denoiseUpdatedText), 'the shared Denoise update completes', 300000);
  const amountUpdatedHash = await until(async () => {
    const bytes = (await readFile(join(t.fixtureDir, derivative))).toString('base64');
    return bytes !== createdHash && bytes;
  }, 'the Amount 55 update replaces the existing DNG pixels', 240000);
  assert.notEqual(amountUpdatedHash, createdHash, 'changing Amount updates the existing DNG pixels');
  const updatedPhoto = await settledPhoto(t);
  assert(updatedPhoto.hash, 'the updated shared DNG has settled final pixels before Heal input');
  const updatedIdentity = await until(() => t.driver.observe(name => {
    const active = document.querySelector('.filmstrip .thumb.active[data-imgid]');
    const title = active?.getAttribute('title') ?? '';
    return active && title === name ? { imgid: Number(active.getAttribute('data-imgid')), title } : false;
  }, derivative), `the Denoise update returns to ${derivative}`, 60000);
  assert(updatedIdentity?.title === derivative && updatedIdentity.imgid === denoiseRequest.imgid,
    'the Denoise update reopens the same DNG row and imgid');

  await openTool(t, 'heal');
  await settledPhoto(t);
  const size = await reveal(t, '[data-control-id="spot_size"] input[type="range"]');
  const sizeAt = value => ({
    x: size.bounds.x + 8 + (size.bounds.width - 16) * (value - size.min) / (size.max - size.min), y: size.y,
  });
  await t.driver.drag(sizeAt(+size.value), sizeAt(12));
  await until(async () => Math.abs(+(await t.driver.observe(inspect,
    '[data-control-id="spot_size"] input[type="range"]'))?.value - 12) < .11,
  'Heal brush size is set to 12 percent');
  await textButton(t, '.heal-generative', 'Brush');
  const canvas = await reveal(t, '[data-removal-shapes] svg.mask-svg');
  const spotStart = { x: canvas.bounds.x + canvas.bounds.width * .45, y: canvas.bounds.y + canvas.bounds.height * .52 };
  const spotEnd = { x: canvas.bounds.x + canvas.bounds.width * .51, y: spotStart.y };
  const spotHit = await t.driver.observe((start, end) => {
    const svg = document.querySelector('[data-removal-shapes] svg.mask-svg');
    const hit = p => {
      const node = document.elementFromPoint(p.x, p.y);
      return !!node && (node === svg || svg.contains(node));
    };
    return !!svg && hit(start) && hit(end);
  }, spotStart, spotEnd);
  t.measure({ name: 'shared-enhance-brush-hit', spotStart, spotEnd, spotHit });
  assert(spotHit, `the short removal brush stroke hits the photo overlay: ${JSON.stringify({ spotStart, spotEnd })}`);
  // Record what WebKit actually delivers and whether React replaces the SVG
  // during the gesture. This observes the real WebDriver input; it does not
  // synthesize or modify app events.
  const healWatch = await t.driver.observe(() => {
    const svg = document.querySelector('[data-removal-shapes] svg.mask-svg');
    const ids = new WeakMap();
    let nextId = 1;
    const id = node => {
      if (!node) return null;
      if (!ids.has(node)) ids.set(node, nextId++);
      return ids.get(node);
    };
    const log = window.__sharedHealPointer = [];
    const add = (type, detail = {}) => {
      if (log.length < 120) log.push({ at: Math.round(performance.now()), type, ...detail });
    };
    const overlay = () => document.querySelector('[data-removal-shapes] svg.mask-svg');
    const initialId = id(svg);
    add('watch-start', { initialId, connected: !!svg?.isConnected });
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel',
      'gotpointercapture', 'lostpointercapture']) {
      window.addEventListener(type, event => add(type, {
        pointerId: event.pointerId, pointerType: event.pointerType,
        button: event.button, buttons: event.buttons,
        x: Math.round(event.clientX), y: Math.round(event.clientY),
        target: `${event.target?.tagName ?? ''}.${event.target?.getAttribute?.('class') ?? ''}`,
        targetHasCapture: !!event.target?.hasPointerCapture?.(event.pointerId),
        targetInOverlay: !!overlay()?.contains(event.target),
        currentOverlayId: id(overlay()), sameOverlay: overlay() === svg,
      }), true);
    }
    new MutationObserver(() => {
      const current = overlay();
      if (current !== svg) add('overlay-identity-change', {
        initialId, initialConnected: !!svg?.isConnected,
        currentId: id(current), currentConnected: !!current?.isConnected,
      });
    }).observe(document.body, { subtree: true, childList: true });
    return { initialId, connected: !!svg?.isConnected };
  });
  await t.driver.drag(spotStart, spotEnd, 80);
  const pointerTrace = await t.driver.observe(() => window.__sharedHealPointer ?? []);
  t.measure({ name: 'shared-enhance-brush-pointer-events', initialOverlay: healWatch, pointer: pointerTrace });
  try {
    await until(() => t.driver.observe(() => document.querySelector('[data-removal-shapes]')?.getAttribute('data-removal-shapes') === '1'),
      'one removal stroke on the enhanced DNG');
    assert.equal(await t.driver.observe(() => document.querySelectorAll('.heal-selection-list input[type="checkbox"]').length), 0,
      'the removal stroke makes no Heal spot');
  } catch (error) {
    const pointer = await t.driver.observe(() => window.__sharedHealPointer ?? []);
    t.measure({ name: 'shared-enhance-brush-pointer-events', pointer });
    t.measure({ name: 'shared-enhance-brush-overlay-after', overlay: await t.driver.observe(() => {
      const svg = document.querySelector('[data-removal-shapes] svg.mask-svg');
      return svg && { connected: svg.isConnected, classes: svg.getAttribute('class'),
        rect: (() => { const r = svg.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })(),
        shapes: document.querySelector('[data-removal-shapes]')?.getAttribute('data-removal-shapes') };
    }) });
    throw error;
  }
  const previewLog = (await t.engineLog()).length;
  await textButton(t, '.heal-generative', 'Remove selection');
  const previewRequest = await until(async () => requestAfter(await t.engineLog(), previewLog,
    request => request.cmd === 'lama_remove'), 'the real brush LaMa preview on the enhanced DNG', 300000);
  await until(() => t.driver.observe(selector => {
    const node = document.querySelector(selector);
    return node && node.width > 0 && node.height > 0;
  }, 'canvas.lama-remove-preview'), 'the changed brush preview renders', 300000);
  await t.evidence('shared-enhance-brush-preview');

  const removalLog = (await t.engineLog()).length;
  await textButton(t, '.heal-generative', 'Update enhanced copy');
  const removalRequest = await until(async () => requestAfter(await t.engineLog(), removalLog,
    request => request.cmd === 'enhance_apply'), 'the enhanced DNG removal update', 60000);
  assert.equal(removalRequest.imgid, previewRequest.imgid, 'removal updates the previewed DNG imgid');
  assert.equal(removalRequest.imgid, denoiseRequest.imgid, 'both tools address the same library row');
  assert.equal(removalRequest.target, denoiseRequest.target, 'both tools write the same enhanced path');
  assert.deepEqual(removalRequest.mask, previewRequest.mask, 'Apply reuses the brush preview mask');
  const updated = `Updated ${derivative}`;
  await until(() => t.driver.observe(text => [...document.querySelectorAll('[role="status"]')]
    .some(node => node.textContent.trim() === text), updated), `the visible ${updated} status`, 300000);
  await settledPhoto(t);
  await openTool(t, 'heal');
  await until(() => t.driver.observe(() => !!document.querySelector('button[aria-label="Undo removal 1"]')),
    'one Applied removal on the shared DNG');
  const afterRemoval = await until(async () => {
    const bytes = (await readFile(join(t.fixtureDir, derivative))).toString('base64');
    return bytes !== amountUpdatedHash && bytes;
  }, 'the removal update replaces the denoised DNG pixels', 300000);
  assert.notEqual(afterRemoval, amountUpdatedHash, 'removal updates the existing DNG in place');
  assert((await t.fixtureFiles()).includes(derivative), 'the shared DNG still exists after removal');
  await t.evidence('shared-enhance-applied-removal');

  const removalLabel = await reveal(t, '.heal-layer-kind', 'Removal 1');
  await t.driver.move(removalLabel.x, removalLabel.y);
  await until(() => t.driver.observe(() => {
    const mask = [...document.querySelectorAll('img')].find(img => img.alt === 'Mask for removal 1');
    const button = document.querySelector('button[aria-label="Undo removal 1"]');
    return !!mask?.complete && mask.naturalWidth > 0 && !!button && getComputedStyle(button).visibility === 'visible';
  }), 'the applied-removal mask and hover-only undo button are visible');
  const undoLog = (await t.engineLog()).length;
  await click(t, 'button[aria-label="Undo removal 1"]');
  const undoRequest = await until(async () => requestAfter(await t.engineLog(), undoLog,
    request => request.cmd === 'enhance_apply'), 'the shared DNG undo update', 60000);
  assert.equal(undoRequest.target, denoiseRequest.target, 'undo updates the same enhanced DNG path');
  assert.equal(undoRequest.imgid, denoiseRequest.imgid, 'undo keeps the same enhanced DNG imgid');
  await until(async () => (await readFile(join(t.fixtureDir, derivative))).toString('base64') !== afterRemoval,
    'undo rewrites the enhanced DNG without its removal', 300000);
  await settledPhoto(t);
  await openTool(t, 'heal');
  await until(() => t.driver.observe(() => !document.querySelector('button[aria-label="Undo removal 1"]')),
    'undo removes the only applied removal');
  assert((await t.fixtureFiles()).includes(derivative), 'undo keeps the denoised shared DNG in place');
  await panel(t, 'detail');
  await textButton(t, '.denoise-tools', 'Denoise…');
  await until(async () => await t.driver.observe(selector => document.querySelector(selector)?.value,
    '.modal.denoise #denoise-amount') === '55', 'undo keeps the updated denoise Amount');
  await textButton(t, '.modal.denoise', 'Cancel');
  await panel(t, 'detail');
  await textButton(t, '.denoise-tools', 'Denoise…');
  await until(async () => await t.driver.observe(selector => document.querySelector(selector)?.value,
    '.modal.denoise #denoise-amount') === '55', 'the restored DNG still has Amount 55');
  // Undo Denoise is offered, but not clicked: with one enhancement left it asks
  // in a native dialog, outside the app-only boundary. enhance-apply.py covers
  // the engine's refusal; Cancel and the move to the Trash are a manual check.
  const undoDenoise = await t.driver.observe(() => {
    const button = [...document.querySelectorAll('.modal.denoise .modal-foot button')]
      .find(node => node.textContent.trim() === 'Undo Denoise');
    return button ? { disabled: button.disabled } : null;
  });
  assert.deepEqual(undoDenoise, { disabled: false }, 'Undo Denoise is offered for the saved denoise');
  await t.evidence('shared-enhance-undo-denoise-offered', '.modal.denoise');
  await textButton(t, '.modal.denoise', 'Cancel');
  assert((await t.fixtureFiles()).includes(derivative), 'closing the dialog keeps the enhanced DNG');
  assert.equal((await readFile(join(t.fixtureDir, source))).toString('base64'), sourceHash,
    'the original Bayer RAW remains byte-identical throughout shared DNG updates');
  await t.evidence('shared-enhance-undo-removal');
  t.measure({ name: 'shared-enhance-raw', derivative, imgid: denoiseRequest.imgid,
    denoiseAmount: denoiseRequest.denoise, previewRequest: previewRequest.request,
    removalJob: removalRequest.job, undoJob: undoRequest.job });
}
