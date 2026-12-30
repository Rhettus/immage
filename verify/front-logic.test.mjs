// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free unit tests of exportTokens.ts, paths.ts, filter.ts, library.ts
// (pairing, withKnown) and keys.ts (fieldKeeps)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=async()=>({});', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    // library.ts only uses immich.ts for thumbnails, which these tests never fetch
    if (spec === './immich' && ctx.parentURL?.endsWith('/library.ts')) return { url: 'data:text/javascript,export const fetchImmichThumb=async()=>null;', shortCircuit: true };
    if (spec.startsWith('./') || spec.startsWith('../')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    const source = withNodeLocales(url, readFileSync(path, 'utf8'));
    return { format: 'module', source: transformSync(path, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
});
const T = await import('../app/src/exportTokens.ts');
const P = await import('../app/src/paths.ts');
const F = await import('../app/src/filter.ts');
const L = await import('../app/src/library.ts');
const K = await import('../app/src/keys.ts');
const M = await import('../app/src/manifest.ts');
const AL = await import('../app/src/advancedLayout.ts');
const PN = await import('../app/src/presetName.ts');
const TR = await import('../app/src/transform.ts');
const S = await import('../app/src/spots.ts');
const MA = await import('../app/src/masks.ts');

// The mask rasterizer uses the browser's ImageData and base64 globals. These
// small Node equivalents keep these tests engine- and GUI-free.
globalThis.ImageData ??= class {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Uint8ClampedArray(width * height * 4);
  }
};
globalThis.btoa ??= (value) => Buffer.from(value, 'binary').toString('base64');
globalThis.atob ??= (value) => Buffer.from(value, 'base64').toString('binary');

const exif = (o = {}) => ({ maker: 'Canon', model: 'EOS R5', lens: 'RF 50mm F1.8', exposure: 1 / 250, aperture: 2.79,
  iso: 400.4, focal_length: 50, exposure_bias: 0, focus_distance: 0, datetime: '2024:03:05 14:07:09', ...o });
const img = (o = {}) => ({ imgid: 1, path: '/p/IMG_0001.CR3', filename: 'IMG_0001.CR3', rating: 3, rejected: false, labels: 0,
  edited: false, width: 10, height: 10, exif: exif(o.exif), ...o, ...(o.exif ? { exif: exif(o.exif) } : {}) });
const meta = { title: 'T', description: 'D', creator: 'C', rights: 'R' };

// ---- exportTokens
test('every file name token expands', () => {
  const i = img();
  const x = (t, n = 7, tot = 20) => T.expand(t, i, meta, n, tot, 'YYYY-MM-DD');
  assert.equal(x('{filename}'), 'IMG_0001');
  assert.equal(x('{title}'), 'T');
  assert.equal(x('{caption}'), 'D');
  assert.equal(x('{creator}'), 'C');
  assert.equal(x('{copyright}'), 'R');
  assert.equal(x('{datecaptured}'), '2024-03-05');
  assert.equal(x('{timecaptured}'), '140709');
  assert.equal(x('{year}{month}{day}'), '20240305');
  assert.equal(x('{camera}'), 'EOS R5');
  assert.equal(x('{lens}'), 'RF 50mm F1.8');
  assert.equal(x('{iso}'), '400');
  assert.equal(x('{rating}'), '3');
  assert.equal(x('{seq}'), '007');
  for (const t of T.TOKENS) assert.notEqual(x(`a{${t}}`), `a{${t}}`, t);
});
test('token formats, unknown tokens and sequence padding', () => {
  const i = img();
  assert.equal(T.expand('{datecaptured:YY.MM.DD}_{timecaptured:HH-mm-ss}', i, meta, 1, 1, 'YYYY'), '24.03.05_14-07-09');
  assert.equal(T.expand('{filename}_{nope}', i, meta, 1, 1, 'YYYY'), 'IMG_0001_{nope}');
  assert.equal(T.expand('{seq}', i, meta, 5, 99, 'YYYY'), '005');
  assert.equal(T.expand('{seq}', i, meta, 5, 1000, 'YYYY'), '0005');
  assert.equal(T.expand('{seq}', i, meta, 12345, 12345, 'YYYY'), '12345');
});
test('characters illegal in file names become underscores, runs collapse', () => {
  const m = { ...meta, title: 'a/b\\c:d*e?f"g<h>i|j' };
  assert.equal(T.expand('{title}', img(), m, 1, 1, 'YYYY'), 'a_b_c_d_e_f_g_h_i_j');
  assert.equal(T.expand('{title}', img(), { ...meta, title: 'a//::b' }, 1, 1, 'YYYY'), 'a_b');
  assert.equal(T.expand('x{title}', img(), { ...meta, title: 'l1\nl2\tz' }, 1, 1, 'YYYY'), 'xl1_l2_z');
  assert.equal(T.expand('a/b', img(), meta, 1, 1, 'YYYY'), 'a_b');
});
test('empty metadata trims separators and falls back to the original name', () => {
  const i = img({ filename: 'DSC.NEF', exif: { datetime: '', lens: 'n/a', iso: 0 } });
  const e = T.EMPTY_META;
  assert.equal(T.expand('{title}', i, e, 1, 1, 'YYYY'), 'DSC');
  assert.equal(T.expand('{title}-{creator}', i, e, 1, 1, 'YYYY'), 'DSC');
  assert.equal(T.expand('{title}_{seq}', i, e, 2, 3, 'YYYY'), '002');
  assert.equal(T.expand('{year}-{lens}-{iso}-{filename}', i, e, 1, 1, 'YYYY'), 'DSC');
  assert.equal(T.expand('{datecaptured}', i, e, 1, 1, 'YYYY'), 'DSC');
  assert.equal(T.expand('', i, e, 1, 1, 'YYYY'), 'DSC');
  assert.equal(T.expand('a__b  c--d', i, e, 1, 1, 'YYYY'), 'a__b  c--d', 'typed separators stay');
  assert.equal(T.expand('{filename}', img({ filename: 'a.b.c.jpg' }), e, 1, 1, ''), 'a.b.c');
  assert.equal(T.expand('{filename}', img({ filename: 'noext' }), e, 1, 1, ''), 'noext');
});
test('separators typed or in a value stay; an empty token takes one along', () => {
  const x = (t, filename = '_DSC1234.NEF', m = meta) => T.expand(t, img({ filename }), m, 1, 1, 'YYYYMMDD');
  assert.equal(x('{filename}-{seq}'), '_DSC1234-001');
  assert.equal(x('{filename}', 'IMG__12.NEF'), 'IMG__12');
  assert.equal(x('{datecaptured} - {title}'), '20240305 - T');
  assert.equal(T.folderPath('{datecaptured} - {title}', img(), meta, 1, 1, 'YYYYMMDD'), '20240305 - T');
  const none = T.EMPTY_META;
  assert.equal(x('{datecaptured} - {title}', 'a.NEF', none), '20240305');
  assert.equal(x('{datecaptured} - {title} - {seq}', 'a.NEF', none), '20240305 - 001');
  assert.equal(x('{title}_{filename}', '_DSC1.NEF', none), '_DSC1');
  assert.equal(x('{filename}{title}-{seq}', 'IMG_.NEF', none), 'IMG_-001');
  assert.equal(x('{title}', 'a.NEF', { ...meta, title: 'Why?' }), 'Why');
  assert.equal(x('..{seq}.'), '001', 'no hidden name');
});
test('a malformed capture time yields empty date tokens', () => {
  const i = img({ exif: { datetime: 'garbage' } });
  assert.equal(T.expand('{year}x', i, meta, 1, 1, 'YYYY'), 'x');
});
test('shutter text', () => {
  assert.equal(T.shutter(0), ''); assert.equal(T.shutter(-1), ''); assert.equal(T.shutter(NaN), '');
  assert.equal(T.shutter(1 / 250), '1/250'); assert.equal(T.shutter(0.3), '0.3s');
  assert.equal(T.shutter(2), '2s'); assert.equal(T.shutter(1.25), '1.3s');
});
test('every caption token expands, with fallbacks and unknown tokens kept', () => {
  const i = img({ exif: { exposure_bias: -0.7, focus_distance: 2.5, maker: 'Canon', focal_length: 50 } });
  const x = (t, m = meta) => T.expandText(t, i, m);
  assert.equal(x('{title}|{caption}|{creator}|{copyright}|{filename}'), 'T|D|C|R|IMG_0001');
  assert.equal(x('{dateCaptured}'), '2024/03/05');
  assert.equal(x('{dateCaptured:YYYY.MM.DD}'), '2024.03.05');
  assert.equal(x('{timeCaptured}'), '14:07');
  assert.equal(x('{timeCaptured:HH:mm:ss}'), '14:07:09');
  assert.equal(x('{cameraMake}/{cameraModel}/{lens}'), 'Canon/EOS R5/RF 50mm F1.8');
  assert.equal(x('{focalLength} {aperture} {shutterSpeed} {isoSpeedRating}'), '50 mm f/2.8 1/250 ISO 400');
  assert.equal(x('{shootingInfo}'), '50 mm · f/2.8 · 1/250 · ISO 400');
  assert.equal(x('{exposureBias}'), '-0.7 EV');
  assert.equal(x('{subjectDistance}'), '2.50 m');
  assert.equal(x('{rating}'), '\u2605\u2605\u2605');
  assert.equal(x('{bogus}'), '{bogus}');
  assert.equal(x('{title, none}', T.EMPTY_META), 'none');
  assert.equal(x('{title, none}'), 'T');
  assert.equal(x('{title}', T.EMPTY_META), '');
  assert.equal(T.expandText('{exposureBias}', img({ exif: { exposure_bias: 1 } }), meta), '+1 EV');
  const unrecorded = img({ exif: { exposure_bias: -3.4028234663852886e38 } });
  assert.equal(T.expandText('{exposureBias}', unrecorded, meta), '');
  assert.equal(T.expandText('{exposureBias, none}', unrecorded, meta), 'none');
  for (const [, items] of T.TEXT_TOKENS) for (const [k] of items) assert.notEqual(x(`{${k}}`), `{${k}}`, k);
});
test('caption tokens on a photo without exposure data', () => {
  const i = img({ rating: 0, exif: { lens: 'n/a', exposure: 0, aperture: 0, iso: 0, focal_length: 0, datetime: '' } });
  assert.equal(T.expandText('{lens}{shootingInfo}{rating}{dateCaptured}[{aperture, no f}]', i, meta), '[no f]');
});

// ---- paths
test('baseName', () => {
  assert.equal(P.baseName('/a/b/c.jpg'), 'c.jpg');
  assert.equal(P.baseName('C:\\Users\\me\\c.jpg'), 'c.jpg');
  assert.equal(P.baseName('C:/mixed\\sep/c.jpg'), 'c.jpg');
  assert.equal(P.baseName('/a/b/'), 'b');
  assert.equal(P.baseName('C:\\a\\b\\\\'), 'b');
  assert.equal(P.baseName('\\\\server\\share\\f\\x.raw'), 'x.raw');
  assert.equal(P.baseName('\\\\server\\share'), 'share');
  assert.equal(P.baseName('C:\\'), 'C:');
  assert.equal(P.baseName('name'), 'name');
  assert.equal(P.baseName('/'), '/');
  assert.equal(P.baseName(''), '');
});
test('parentDir', () => {
  assert.equal(P.parentDir('/a/b/c.jpg'), '/a/b');
  assert.equal(P.parentDir('C:\\Users\\me\\c.jpg'), 'C:\\Users\\me');
  assert.equal(P.parentDir('C:/x/c.jpg'), 'C:/x');
  assert.equal(P.parentDir('\\\\srv\\share\\c.jpg'), '\\\\srv\\share');
  assert.equal(P.parentDir('name'), 'name');
  // a file at the root loses its separator: the root is "", not "/"
  assert.equal(P.parentDir('/c.jpg'), '');
  assert.equal(P.parentDir('C:\\c.jpg'), 'C:');
  // a trailing separator is the folder's own: its "parent" is the folder
  assert.equal(P.parentDir('/a/b/'), '/a/b');
});
test('within', () => {
  assert.ok(P.within('/a/b', '/a/b'));
  assert.ok(P.within('/a/b/c', '/a/b'));
  assert.ok(P.within('/a/b/c', '/a/b/'));
  assert.ok(P.within('/a/b/c', '/a/b///'));
  assert.ok(!P.within('/a/bc', '/a/b'));
  assert.ok(!P.within('/a', '/a/b'));
  assert.ok(P.within('C:\\a\\b\\c', 'C:\\a\\b'));
  // separators are not normalized: a path and base must use the same one
  assert.ok(!P.within('C:\\a\\b\\c', 'C:/a/b'));
  assert.ok(!P.within('C:\\a\\bc', 'C:\\a\\b'));
  assert.ok(P.within('\\\\srv\\share\\x', '\\\\srv\\share'));
  assert.ok(P.within('/a', '/'), 'root');
  // the comparison is case-sensitive, also for drive letters
  assert.ok(!P.within('c:\\a\\b', 'C:\\a'));
});

// ---- keys
test('fieldKeeps', () => {
  const t = (tagName, type) => ({ tagName, type });
  assert.equal(K.fieldKeeps(null, 'a'), false);
  assert.equal(K.fieldKeeps(t('DIV'), 'a'), false);
  assert.equal(K.fieldKeeps(t('BUTTON'), ' '), false);
  assert.equal(K.fieldKeeps(t('TEXTAREA'), 'x'), true);
  assert.equal(K.fieldKeeps(t('INPUT', 'text'), 'x'), true);
  assert.equal(K.fieldKeeps(t('INPUT', 'number'), 'Delete'), true);
  assert.equal(K.fieldKeeps(t('INPUT', 'range'), 'ArrowLeft'), true);
  assert.equal(K.fieldKeeps(t('INPUT', 'range'), 'o'), false);
  assert.equal(K.fieldKeeps(t('INPUT', 'checkbox'), ' '), true);
  assert.equal(K.fieldKeeps(t('INPUT', 'checkbox'), 'o'), false);
  assert.equal(K.fieldKeeps(t('INPUT', 'checkbox'), 'ArrowLeft'), false);
  for (const k of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' '])
    assert.equal(K.fieldKeeps(t('SELECT'), k), true, k);
  assert.equal(K.fieldKeeps(t('SELECT'), 'a'), false);
  assert.equal(K.fieldKeeps(t('SELECT'), 'Escape'), false);
});
test('keys() writes shortcuts for a non-Mac platform', () => {
  assert.equal(K.IS_MAC, false);
  assert.equal(K.keys('\u21e7\u2318E'), 'Ctrl+Shift+E');
  assert.equal(K.keys('\u2325-click'), 'Alt-click');
  assert.equal(K.keys('hold \u2325'), 'hold Alt');
  assert.equal(K.keys('(hold \u2325)'), '(hold Alt)');
});

// ---- library: kinds, pairing, ordering
test('fileKind', () => {
  assert.equal(L.fileKind('a.JPG'), 'JPEG'); assert.equal(L.fileKind('a.heic'), 'HEIF');
  assert.equal(L.fileKind('a.CR3'), 'RAW'); assert.equal(L.fileKind('a.tiff'), 'TIFF');
  assert.equal(L.fileKind('noext'), 'RAW'); assert.equal(L.fileKind('a.b.jpeg'), 'JPEG');
  assert.equal(L.fileKind('a.pgm'), 'PNM');
});
test('pairKey, isCompanion, isPrimaryRaw', () => {
  assert.equal(L.pairKey('/p/IMG_1.CR3'), L.pairKey('/p/img_1.jpg'));
  assert.notEqual(L.pairKey('/p/IMG_1.CR3'), L.pairKey('/q/IMG_1.CR3'));
  assert.equal(L.pairKey('C:\\p.d\\IMG_1.CR3'), 'c:\\p.d\\img_1');
  assert.ok(L.isCompanion('a.jpg') && L.isCompanion('a.HIF') && L.isCompanion('a.ORI'));
  assert.ok(!L.isCompanion('a.cr3') && !L.isCompanion('a.png'));
  assert.ok(L.isPrimaryRaw('a.orf') && !L.isPrimaryRaw('a.ori') && !L.isPrimaryRaw('a.jpg'));
});
const e = (imgid, path, o = {}) => img({ imgid, path, filename: path.split('/').pop(), ...o });
const partnersOf = (list, passes = () => true) => L.coverPartners(L.stackGroups(list), passes);
const ids = (list) => list.map((x) => x.imgid);
test('stacks: companions behind a single raw', () => {
  const raw = e(1, '/p/A.CR3'), jpg = e(2, '/p/a.jpg'), heif = e(3, '/p/A.heic'), lone = e(4, '/p/B.jpg');
  const m = partnersOf([raw, jpg, heif, lone]);
  assert.deepEqual([...m.keys()], [1]);
  assert.deepEqual(ids(m.get(1)), [2, 3]);
});
test('stacks: two raws, a virtual copy, .ORI, other folder and PNG pair nothing wrongly', () => {
  assert.equal(partnersOf([e(1, '/p/A.CR3'), e(2, '/p/A.NEF'), e(3, '/p/A.jpg')]).size, 0);
  assert.equal(partnersOf([e(1, '/p/A.CR3'), e(2, '/p/A.jpg', { copy: true })]).size, 0);
  assert.equal(partnersOf([e(1, '/p/A.CR3'), e(2, '/q/A.jpg')]).size, 0);
  assert.equal(partnersOf([e(1, '/p/A.CR3'), e(2, '/p/A.png')]).size, 0);
  assert.deepEqual(ids(partnersOf([e(1, '/p/A.ORF'), e(2, '/p/A.ORI')]).get(1)), [2]);
  assert.equal(partnersOf([e(1, '/p/A.ORI')]).size, 0);
});
test('stacks: every generated name and chain resolves to the original raw', () => {
  const names = ['A_raw-denoise.dng', 'A_raw-denoise_1.DNG', 'A-removed.dng', 'A-removed_1.dng', 'A-removed.jpg',
    'A-enhanced.dng', 'A-enhanced_1.dng', 'A_raw-denoise-removed.dng', 'A-removed_raw-denoise.dng', 'A-removed-removed.dng'];
  for (const name of names) {
    // alone beside the raw, so an intermediate file that was deleted makes no difference
    const m = partnersOf([e(1, '/p/A.ORF'), e(2, '/p/' + name)]);
    assert.deepEqual([...m.values()].flat().length, 1, name);
    assert.deepEqual(L.originalPartners(L.stackGroups([e(1, '/p/A.ORF'), e(2, '/p/' + name)])).has(1), true, name);
  }
  const all = [e(1, '/p/A.ORF'), ...names.map((n, k) => e(k + 2, '/p/' + n))];
  const groups = L.stackGroups(all);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].original.imgid, 1);
  assert.equal(L.groupFiles(groups[0]).length, all.length);
  // no original, two raws, a virtual copy or another folder: nothing is taken
  assert.equal(partnersOf([e(1, '/p/A.jpg'), e(2, '/p/A-removed.jpg')]).size, 0);
  assert.equal(partnersOf([e(1, '/p/A.CR3'), e(2, '/p/A.NEF'), e(3, '/p/A-removed.dng')]).size, 0);
  assert.equal(partnersOf([e(1, '/p/A.CR3'), e(2, '/p/A-removed.dng', { copy: true })]).size, 0);
  assert.equal(partnersOf([e(1, '/p/A.CR3'), e(2, '/q/A-removed.dng')]).size, 0);
  assert.equal(partnersOf([e(1, '/p/A.CR3'), e(2, '/p/A-removed.tif'), e(3, '/p/A_removed.dng')]).size, 0);
  // a JPEG or HEIF beside a generated DNG joins the stack
  const beside = L.stackGroups([e(1, '/p/A.ORF'), e(2, '/p/A_raw-denoise.dng'), e(3, '/p/A_raw-denoise.heic')]);
  assert.equal(beside.length, 1);
  assert.deepEqual(ids(beside[0].others), [3]);
});
test('stacks: the cover is the most finished DNG that passes the filter, else the raw', () => {
  const list = [e(1, '/p/A.ORF'), e(2, '/p/A.jpg'), e(3, '/p/A_raw-denoise.dng'), e(4, '/p/A_raw-denoise_1.dng'),
    e(5, '/p/A_raw-denoise-removed.dng'), e(6, '/p/A-enhanced.dng'), e(7, '/p/A-removed.jpg')];
  const cover = (passes) => [...partnersOf(list, passes).keys()][0];
  const without = (...gone) => cover((i) => !gone.includes(i.imgid));
  assert.equal(cover(), 6, 'enhanced first');
  assert.equal(without(6), 5, 'then the longer chain');
  assert.equal(without(6, 5), 4, 'then the higher number');
  assert.equal(without(6, 5, 4), 3);
  assert.equal(without(6, 5, 4, 3), 1, 'then the raw');
  assert.equal(cover((i) => i.imgid === 2 || i.imgid === 7), undefined, 'a JPEG is never the cover');
  assert.equal(partnersOf(list, () => false).size, 0);
  assert.equal(partnersOf(list, (i) => i.imgid === 1).get(1).length, 6, 'files the filter drops stay behind');
  // the camera's JPEG leads the JPEGs, as the lightbox's JPEG choice takes the first
  assert.deepEqual(ids(L.stackGroups(list)[0].others), [2, 7]);
  // a review keeps the raw at the head, whatever the filter
  assert.deepEqual([...L.originalPartners(L.stackGroups(list)).keys()], [1]);
  const hidden = L.behindCover(L.stackGroups(list), () => true, true);
  assert.equal(hidden.has(list[0]), false);
  assert.equal(hidden.size, 6);
});
test('stacks: files hidden behind a cover, read and unread together', () => {
  const raw = e(1, '/p/A.ORF'), jpg = e(2, '/p/A.jpg');
  const dng = { path: '/p/A_raw-denoise.dng', filename: 'A_raw-denoise.dng', copy: false };
  const groups = L.stackGroups([raw, jpg, dng]);
  assert.deepEqual([...L.behindCover(groups, () => true)], [raw, jpg], 'an unread DNG hides the read raw');
  assert.deepEqual([...L.behindCover(groups, (i) => i !== dng)], [dng, jpg]);
  assert.equal(L.behindCover(groups, () => false).size, 0);
});
test('renamedStem keeps a generated file\'s own ending', () => {
  assert.equal(L.renamedStem('B', 'A.ORF', 'A_raw-denoise.dng'), 'B_raw-denoise');
  assert.equal(L.renamedStem('B', 'a.ORF', 'A-Removed_1.dng'), 'B-Removed_1');
  assert.equal(L.renamedStem('B', 'A.ORF', 'a.JPG'), 'B');
  assert.equal(L.renamedStem('B', 'A.ORF', 'A.ORF'), 'B');
  assert.equal(L.renamedStem('B', 'A.ORF', 'other.jpg'), 'B');
});
test('stacks stay linear on 140,000 photos', () => {
  const list = [];
  for (let n = 0; list.length < 140000; n++) {
    for (const name of [`IMG_${n}.ORF`, `IMG_${n}.JPG`, `IMG_${n}_raw-denoise.dng`, `IMG_${n}-removed.dng`]) {
      list.push(e(list.length + 1, '/p/' + name));
    }
  }
  const start = performance.now();
  const covers = partnersOf(list);
  L.behindCover(L.stackGroups(list), () => true);
  assert.equal(covers.size, 35000);
  assert.ok(performance.now() - start < 3000);
});
test('Auto Cull stacks numbered denoise DNGs and JPEGs with the original RAW', async () => {
  const { scopeFor } = await import('../app/src/cullModel.ts');
  const raw = e(1, '/p/A.CR3'), jpg = e(2, '/p/a.jpg', { rating: 2 });
  const dn = e(3, '/p/A_raw-denoise.dng'), numbered = e(4, '/p/A_raw-denoise_1.DNG');
  const again = e(5, '/p/A_raw-denoise_raw-denoise.dng');
  const other = e(6, '/q/A_raw-denoise.dng', { rating: 1 });
  const copy = e(7, dn.path, { version: 1, copy: true });
  const all = [again, raw, jpg, dn, numbered, other, copy];
  const stacks = L.cullStackPartners(all);
  assert.deepEqual([...stacks.keys()], [1]);
  assert.deepEqual(stacks.get(1).map(i => i.imgid).sort(), [2, 3, 4, 5]);
  const { items, selected } = scopeFor(all, new Set([4, 6]), stacks, undefined, all);
  assert.equal(selected, true);
  assert.deepEqual(items[0], { path: raw.path, version: 0, starred: true,
    backing: stacks.get(1).map(i => ({ path: i.path, version: 0 })) });
  assert.deepEqual(items[1], { path: other.path, version: 0, starred: true });
});
test('byCaptureTime and withKnown ordering', () => {
  const k = (path, datetime, file_datetime) => ({ ...e(0, path), imgid: undefined, exif: exif({ datetime, file_datetime }) });
  const a = k('/a', '2024:01:02 00:00:00'), b = k('/b', '2024:01:01 00:00:00'), c = k('/c', '', '2023:12:31 00:00:00'),
    n1 = k('/n1', ''), n2 = k('/n2', ''), t1 = k('/t1', '2024:01:02 00:00:00');
  assert.deepEqual(L.byCaptureTime([n1, a, c, b, n2]).map((x) => x.path), ['/c', '/b', '/a', '/n1', '/n2']);
  const input = [a, b]; L.byCaptureTime(input);
  assert.deepEqual(input.map((x) => x.path), ['/a', '/b'], 'does not mutate');
  // ties: read ones go first
  assert.deepEqual(L.withKnown([a], [t1, b]).map((x) => x.path), ['/b', '/a', '/t1']);
  assert.deepEqual(L.withKnown([], []), []);
  assert.deepEqual(L.withKnown([n1], [n2, c]).map((x) => x.path), ['/c', '/n1', '/n2']);
  assert.equal(L.knownKey({ path: '/x' }), '0:/x'); assert.equal(L.knownKey({ path: '/x', version: 2 }), '2:/x');
  assert.equal(L.takenAt({ exif: { datetime: '', file_datetime: 'f' } }), 'f');
});

test('unreadable metadata IDs guard only their own automatic writes', () => {
  const offset = { metadata_incomplete: true, metadata_incomplete_fields: ['exif.capture_offset'] };
  assert.equal(L.metadataFieldIncomplete(offset, 'metadata.rights'), false);
  assert.equal(L.metadataFieldIncomplete(offset, 'exif.capture_offset'), true);
  assert.equal(L.metadataFieldIncomplete({ metadata_incomplete: true }, 'metadata.rights'), true);
  assert.equal(L.metadataFieldIncomplete({ metadata_incomplete: true, metadata_incomplete_fields: [] }, 'metadata.rights'), true);

  const state = { metadata_incomplete: true,
    metadata_incomplete_fields: ['exif.capture_offset', 'metadata.rights'] };
  assert.deepEqual(L.clearedMetadataFields(state, ['rights']), {
    metadata_incomplete: true, metadata_incomplete_fields: ['exif.capture_offset'],
  });
  assert.deepEqual(L.clearedMetadataFields({ metadata_incomplete: true,
    metadata_incomplete_fields: ['exif.datetime'] }, ['captureTime']), {
    metadata_incomplete: null, metadata_incomplete_fields: null,
  });
  assert.deepEqual(L.clearedMetadataFields({ metadata_incomplete: true }, ['rights']), {});
  assert.equal(L.metadataFieldId('rejected'), 'rating');
  assert.equal(L.metadataFieldId('lens_override'), 'metadata.lens_override');

  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  const guards = app.match(/incomplete: inspectedEntry \?\? \{ metadata_incomplete: true \}/g) ?? [];
  assert.equal(guards.length, 2, 'metadata and keyword refs use the current inspected entry and fail closed');
  assert.ok(!app.includes('incomplete: imagesRef.current.find((i) => i.imgid === inspectedId)'));

  const start = app.indexOf('  const currentEntryOf =');
  const end = app.indexOf('\n  };', start) + 5;
  assert.ok(start >= 0 && end > 5);
  const source = transformSync('app.ts', app.slice(start, end)).code;
  const open = { imgid: 1 }, listed = { imgid: 2 };
  const lookup = new Function('env', `with(env) { ${source}; return currentEntryOf; }`)({
    openCellRef: { current: open }, entryOf: (id) => id === 2 ? listed : undefined,
  });
  assert.equal(lookup(1), open, 'the open cell survives its removal from the list');
  assert.equal(lookup(2), listed);
  assert.equal(lookup(3), null, 'another photo’s flags never authorize this write');
  assert.ok(app.includes('void metadataReady.then((ready) => {'), 'automatic writes wait for fresh metadata');
  const remote = app.slice(app.indexOf('const opened: Partial<ImageEntry> = m ?'));
  assert.ok(remote.includes('metadata: m.metadata') && remote.includes('metadata_incomplete: m.metadata_incomplete')
    && remote.includes('metadata_incomplete_fields: m.metadata_incomplete_fields'),
  'resolving a remote photo keeps its fresh metadata flags in the open cell');
  assert.ok(remote.includes(': { metadata_incomplete: true }'), 'a failed remote metadata read fails closed');
});

test('named metadata save errors use localized Metadata panel labels', () => {
  const text = L.metadataErrorText('could not write; unreadable metadata fields: metadata.creator, metadata.rights\n');
  assert.equal(text, 'Could not save because Creator, Copyright could not be read. Type a new value for each named field in the Metadata panel, then save again.');
  const other = L.metadataErrorText('unreadable metadata fields: metadata.publisher, metadata.notes, key.99');
  assert.ok(other.includes('Publisher, Notes, key.99'), other);
  assert.equal(L.metadataErrorText('a different error'), 'a different error');
  const encoding = 'Immage could not read the engine’s reply. Check the photo before trying the action again.';
  assert.equal(L.metadataErrorText('engine reply was not valid UTF-8'), encoding);
  assert.equal(L.metadataErrorText('engine reply was not valid UTF-8; batch rolled back'), encoding + '; batch rolled back');
  const rolled = L.metadataErrorText('unreadable metadata fields: metadata.creator, metadata.rights; batch rolled back');
  assert.equal(rolled, text + '; batch rolled back');
  const recovery = L.metadataErrorText('unreadable metadata fields: metadata.rights ; recovery failed for 2 photo(s). Undo retries recovery.\n');
  assert.ok(recovery.includes('Copyright') && recovery.endsWith('; recovery failed for 2 photo(s). Undo retries recovery.'), recovery);
  assert.equal(L.metadataErrorText(new Error('unreadable metadata fields: metadata.rights; batch rolled back')),
    L.metadataErrorText('unreadable metadata fields: metadata.rights') + '; batch rolled back');
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  assert.ok(app.includes('t("app.status.historyDiscardError", { error: metadataErrorText(e) })'));
  assert.ok(app.includes('t("app.status.resetError", { error: metadataErrorText(e) })'));
  assert.ok(app.includes('commands.pasteBatch("begin-reset"'));
});

test('Preferences metadata uses fresh open-cell flags and fills valid fields beside an unreadable one', async () => {
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  const start = app.indexOf('  const fillEditedMeta = async');
  const end = app.indexOf('\n  };', start) + 5;
  assert.ok(start >= 0 && end > 5);
  const source = transformSync('app.ts', app.slice(start, end)).code;
  const run = async (incomplete, options = {}) => {
    const writes = [];
    const text = { rights: '', creator: '' };
    const entry = { imgid: 1, exif: { datetime: '' },
      metadata: options.entryText ?? text, ...(options.entryIncomplete ?? incomplete) };
    const image = { metadata: text, exif: { datetime: '' }, ...incomplete };
    const env = {
      loadEditedMeta: () => ({ rights: 'Default copyright', creator: 'Default creator' }),
      metaTextRef: { current: options.fallback ? null : { imgid: 1,
        text: options.refText ?? text, incomplete: options.refIncomplete ?? incomplete } },
      // No listed entry: currentEntryOf supplies the kept open cell instead.
      imagesRef: { current: [] },
      currentEntryOf: () => options.fallback ? null : entry,
      commands: {
        meta: async () => {
          if (options.readFails) throw Error('read failed');
          return { image };
        },
        metaSet: async (imgid, fields) => writes.push({ imgid, fields }),
      },
      editedMetaFor: () => ({ rights: 'Default copyright', creator: 'Default creator' }),
      metadataFieldIncomplete: L.metadataFieldIncomplete,
      metadataErrorText: L.metadataErrorText,
      patchImage: () => {}, session: { current: null }, setMetaText: () => {},
      setStatus: () => {}, t: (key) => key,
    };
    const fill = new Function('env', `with(env) { ${source}; return fillEditedMeta; }`)(env);
    await fill(1);
    return writes;
  };
  const both = [{ imgid: 1, fields: { rights: 'Default copyright', creator: 'Default creator' } }];
  const offset = { metadata_incomplete: true, metadata_incomplete_fields: ['exif.capture_offset'] };
  assert.deepEqual(await run(offset), both);
  assert.deepEqual(await run(offset, { fallback: true }), both, 'a fresh read still allows valid fields');
  assert.deepEqual(await run({ metadata_incomplete: true,
    metadata_incomplete_fields: ['metadata.rights'] }), [{ imgid: 1, fields: { creator: 'Default creator' } }]);
  assert.deepEqual(await run({ metadata_incomplete: true }), []);
  assert.deepEqual(await run({ metadata_incomplete: false }, { entryIncomplete: { metadata_incomplete: true,
    metadata_incomplete_fields: ['metadata.rights'] } }), [{ imgid: 1, fields: { creator: 'Default creator' } }],
  'a same-render entry patch supersedes the stale complete ref');
  assert.deepEqual(await run({ metadata_incomplete: false },
    { entryText: { rights: 'Camera copyright', creator: '' } }), [{ imgid: 1, fields: { creator: 'Default creator' } }],
  'a fresh nonempty value is not overwritten from the stale empty ref');
  assert.deepEqual(await run({ metadata_incomplete: false }, { fallback: true, readFails: true }), [],
    'a failed fresh read fails closed');
});

test('Preferences keywords use the latest open-cell list and never replace an unreadable one', async () => {
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  const start = app.indexOf('  const syncEditedKeywords = async');
  const end = app.indexOf('\n  };', start) + 5;
  assert.ok(start >= 0 && end > 5);
  const source = transformSync('app.ts', app.slice(start, end)).code;
  const run = async (incomplete, options = {}) => {
    const writes = [];
    const entry = { imgid: 1, keywords: options.entryKeywords ?? [],
      ...(options.entryIncomplete ?? incomplete) };
    const env = {
      loadEditedKeywords: () => ['Pick'],
      keywordsRef: { current: options.fallback ? null : { imgid: 1,
        list: options.refKeywords ?? [], incomplete: options.refIncomplete ?? incomplete } },
      currentEntryOf: () => options.fallback ? null : entry,
      commands: {
        meta: async () => {
          if (options.readFails) throw Error('read failed');
          return { image: { keywords: options.fetchKeywords ?? [], ...incomplete } };
        },
        keywordsSet: async (imgid, add, remove) => { writes.push({ imgid, add, remove }); return ['Pick']; },
      },
      metadataFieldIncomplete: L.metadataFieldIncomplete,
      metadataErrorText: L.metadataErrorText,
      patchImage: () => {}, session: { current: null }, setKeywords: () => {},
      setKnownKeywords: () => {}, setStatus: () => {}, t: (key) => key,
    };
    const sync = new Function('env', `with(env) { ${source}; return syncEditedKeywords; }`)(env);
    await sync(1, options.edited ?? true);
    return writes;
  };
  const added = [{ imgid: 1, add: ['Pick'], remove: [] }];
  const offset = { metadata_incomplete: true, metadata_incomplete_fields: ['exif.capture_offset'] };
  assert.deepEqual(await run(offset), added);
  assert.deepEqual(await run(offset, { fallback: true }), added, 'a fresh read still allows valid keywords');
  assert.deepEqual(await run({ metadata_incomplete: true, metadata_incomplete_fields: ['keywords'] }), []);
  assert.deepEqual(await run({ metadata_incomplete: true }), []);
  assert.deepEqual(await run({ metadata_incomplete: false }, { entryIncomplete: { metadata_incomplete: true,
    metadata_incomplete_fields: ['keywords'] } }), [], 'a same-render flag patch supersedes the stale complete ref');
  assert.deepEqual(await run({ metadata_incomplete: false }, { entryKeywords: ['Pick'] }), [],
    'a fresh keyword list is not read from the stale empty ref');
  assert.deepEqual(await run({ metadata_incomplete: false }, { fallback: true, readFails: true }), [],
    'a failed fresh read fails closed');
});

test('Edit In results and RAW copies follow their original in default folder order', () => {
  const photo = (imgid, name, year, fields = {}) => img({
    imgid, filename: name, path: '/p/' + name, exif: { datetime: year + ':01:01 00:00:00' }, ...fields,
  });
  const early = photo(1, 'Early.tif', 2022);
  const source = photo(2, 'Source.orf', 2023);
  const copy = { ...source, imgid: 3, version: 1, copy: true };
  const tied = photo(4, 'Tied.tif', 2023);
  const late = photo(5, 'Late.tif', 2024);
  const dng = photo(6, 'Source-DxO.dng', 2025, { derived_from: source.path });
  const tiff = photo(7, 'Source-Edit.tif', 2026, { derived_from: source.path });
  const orphan = photo(8, 'Other-Edit.tif', 2025, { derived_from: '/p/Other.orf' });
  const rawCopy = photo(9, 'Source-1.orf', 2026, { derived_from: source.path });
  const ids = (photos) => photos.map(p => p.imgid);
  const reordered = { ...dng, exif: { datetime: '' } };
  const earlierCopy = { ...copy, exif: { datetime: '2021:01:01 00:00:00' } };
  assert.deepEqual(ids(L.byCaptureTime([tiff, early, source, copy, tied, dng, late, orphan, rawCopy])), [1, 2, 3, 9, 6, 7, 4, 5, 8]);
  assert.deepEqual(ids(L.byCaptureTime([tiff, early, source, earlierCopy, dng, late])), [3, 1, 2, 6, 7, 5]);
  assert.deepEqual(ids(L.withKnown([late, source], [tiff, reordered, early])), [1, 2, 6, 7, 5]);
  assert.deepEqual(ids(L.byCaptureTime([dng, late, orphan])), [5, 6, 8]);
  assert.equal(L.takenAt(dng), '2025:01:01 00:00:00');
});

test('a same-folder PhotoCraft Save As TIFF follows its matching TIFF', () => {
  const source = img({ path: '/p/Source.tif', exif: { datetime: '2023:01:01 00:00:00' } });
  const late = img({ path: '/p/Late.tif', exif: { datetime: '2024:01:01 00:00:00' } });
  const saved = img({ path: '/p/Source-Edit.tif', exif: { datetime: '', file_datetime: '2025:01:01 00:00:00' } });
  const elsewhere = { ...saved, path: '/other/Source-Edit.tif' };
  assert.deepEqual(L.byCaptureTime([late, saved, source, elsewhere]), [source, saved, late, elsewhere]);
  const recorded = { ...saved, derived_from: late.path };
  assert.deepEqual(L.byCaptureTime([recorded, late, source]), [source, late, recorded]);
});

// ---- filter
const NF = F.NO_FILTER;
const f = (o) => ({ ...NF, ...o });
test('passes: every field', () => {
  const i = img({ rating: 3, labels: 5, keywords: ['a|b|c', 'x'], exif: { body_serial: ' 123 ' } });
  assert.ok(F.passes(i, NF));
  assert.ok(F.passes(i, f({ minRating: 3 })) && !F.passes(i, f({ minRating: 4 })));
  assert.ok(!F.passes(img({ rejected: true, rating: 5 }), f({ minRating: 1 })), 'rejected never meets a star filter');
  assert.ok(!F.passes(i, f({ rejected: 'only' })) && F.passes(i, f({ rejected: 'hide' })));
  assert.ok(F.passes(img({ rejected: true }), f({ rejected: 'only' })));
  assert.ok(!F.passes(img({ rejected: true }), f({ rejected: 'hide' })));
  assert.ok(!F.passes(i, f({ edited: 'edited' })) && F.passes(i, f({ edited: 'unedited' })));
  assert.ok(F.passes(i, f({ labels: 1 })) && F.passes(i, f({ labels: 2 | 4 })) && !F.passes(i, f({ labels: 2 })));
  assert.ok(!F.passes(i, f({ unlabeled: true })) && F.passes(img(), f({ unlabeled: true })));
  assert.ok(F.passes(i, f({ unlabeled: true, labels: 1 })));
  assert.ok(F.passes(i, f({ kinds: ['RAW'] })) && !F.passes(i, f({ kinds: ['JPEG', 'TIFF'] })));
  assert.ok(F.passes(i, f({ cameras: ['Canon EOS R5'] })) && !F.passes(i, f({ cameras: ['Nikon Z6'] })));
  assert.ok(F.passes(i, f({ lenses: ['RF 50mm F1.8'] })) && !F.passes(i, f({ lenses: ['x'] })));
  assert.ok(F.passes(i, f({ bodies: [F.bodyOf(i)] })) && !F.passes(img(), f({ bodies: [F.bodyOf(i)] })));
  assert.ok(F.passes(img(), f({ bodies: [''] })), 'no serial is the "not recorded" body');
});
test('passes: keywords nest, all must match', () => {
  const i = img({ keywords: ['a|b|c', 'x'] });
  assert.ok(F.passes(i, f({ keywords: ['a'] })) && F.passes(i, f({ keywords: ['a|b'] })) && F.passes(i, f({ keywords: ['a', 'x'] })));
  assert.ok(!F.passes(i, f({ keywords: ['a', 'y'] })) && !F.passes(i, f({ keywords: ['a|bb'] })) && !F.passes(i, f({ keywords: ['b'] })));
  assert.ok(!F.passes(img(), f({ keywords: ['a'] })));
});
test('passes: dates and exposure', () => {
  const i = img();
  assert.ok(F.passes(i, f({ takenFrom: '2024-03-05', takenTo: '2024-03-05' })));
  assert.ok(!F.passes(i, f({ takenFrom: '2024-03-06' })) && !F.passes(i, f({ takenTo: '2024-03-04' })));
  const none = img({ exif: { datetime: '' } });
  assert.ok(!F.passes(none, f({ takenFrom: '2000-01-01' })) && !F.passes(none, f({ takenTo: '2999-01-01' })));
  const fileOnly = img({ exif: { datetime: '', file_datetime: '2024:03:05 01:00:00' } });
  assert.ok(F.passes(fileOnly, f({ takenFrom: '2024-03-05' })));
  assert.ok(F.passes(i, f({ iso: ['400'], aperture: ['f/2.8'], focal: ['50 mm'], shutter: ['1/250'] })));
  assert.ok(!F.passes(i, f({ iso: ['800'] })));
  assert.ok(!F.passes(img({ exif: { iso: 0 } }), f({ iso: ['0'] })));
});
test('passesSearch reacts to current rating, label and reject metadata', () => {
  const i = img({ rating: 4, labels: 1, rejected: false });
  const threeStars = f({ minRating: 3 });
  assert.ok(F.passesSearch(i, threeStars), 'a four-star result meets the selected threshold');
  assert.ok(!F.passesSearch({ ...i, rating: 2 }, threeStars), 'a re-rated result below the threshold disappears');
  assert.ok(!F.passesSearch({ ...i, labels: 0 }, f({ labels: 1 })), 'removing the selected label hides the result');
  assert.ok(!F.passesSearch({ ...i, rejected: true }, f({ rejected: 'hide' })), 'rejecting the result hides it when rejects are hidden');
  assert.ok(F.passesSearch({ ...i, rejected: true }, f({ rejected: 'only' })), 'a rejected result appears when only rejects are shown');
});
test('passesSearch uses capture time only, never the file modification fallback', () => {
  const modifiedOnly = img({ exif: { datetime: '', file_datetime: '2024:03:05 01:00:00' } });
  assert.ok(!F.passesSearch(modifiedOnly, f({ takenFrom: '2024-03-05' })));
  const precise = img({ exif: { datetime: '2024:03:05 14:07:09', capture_time_raw: '2024:03:05 14:07:09.123456789', file_datetime: '2030:01:01 00:00:00' } });
  assert.ok(F.passesSearch(precise, f({ takenFrom: '2024-03-05', takenTo: '2024-03-05' })));
  assert.ok(!F.passesSearch(precise, f({ takenFrom: '2030-01-01' })));
});
test('capture-minute filters include the end minute and require recorded capture time', () => {
  const range = f({ takenFrom: '2024-03-05T14:06', takenTo: '2024-03-05T14:07' });
  for (const datetime of ['2024:03:05 14:06:00', '2024:03:05 14:07:59.999', '2024-03-05T14:07:59+04:00']) {
    assert.ok(F.passes(img({ exif: { datetime } }), range));
  }
  for (const datetime of ['2024:03:05', '2024:03:05 14:05:59', '2024:03:05 14:08:00', '']) {
    assert.ok(!F.passes(img({ exif: { datetime, file_datetime: '2024:03:05 14:07:00' } }), range));
  }
  assert.ok(F.passes(img({ exif: { datetime: '2024:03:06 23:59:59' } }), { ...range, takenTo: '2024-03-06' }));
});
test('GPS, original geometry and text filter local photos together', () => {
  const i = img({
    location: { latitude: 0, longitude: 0 },
    width: 100, height: 200,
    exif: { file_width: 6000, file_height: 3999 },
    metadata: { title: 'Été à Paris', creator: 'John Doe' },
    version_name: 'BW proof',
  });
  const criteria = f({
    gps: 'has', orientations: ['landscape'], aspectRatios: ['2:3'], width: 6000, height: 3999,
    minMegapixels: 23.9, maxMegapixels: 24, textQuery: ' été ', textField: 'title',
  });
  assert.ok(F.passes(i, criteria));
  for (const patch of [{ gps: 'none' }, { orientations: ['portrait'] }, { aspectRatios: ['4:3'] },
    { width: 100 }, { minMegapixels: 24.1 }, { maxMegapixels: 23.9 }, { textField: 'creator' }]) {
    assert.ok(!F.passes(i, { ...criteria, ...patch }));
  }
  assert.ok(F.passes(i, f({ textQuery: ' bw ' })));
  assert.ok(F.passes(i, f({ textQuery: 'PROOF', textField: 'version_name' })));
  assert.ok(F.passes({ ...i, location: null }, f({ gps: 'none' })));
  assert.ok(F.passes({ ...i, location: { latitude: 91, longitude: 0 } }, f({ gps: 'none' })));
  assert.ok(!F.passes(img({ width: 6000, height: 3999 }), f({ width: 6000 })));
});
test('exposureLabel, popupCount, needsRead, bodyLabel', () => {
  assert.equal(F.exposureLabel('iso', 0), ''); assert.equal(F.exposureLabel('aperture', 2.79), 'f/2.8');
  assert.equal(F.exposureLabel('aperture', 4), 'f/4'); assert.equal(F.exposureLabel('focal', 24.4), '24 mm');
  assert.equal(F.exposureLabel('shutter', 1 / 250), '1/250');
  assert.equal(F.popupCount(NF), 0);
  assert.equal(F.popupCount(f({ rejected: 'hide', kinds: ['RAW'], iso: ['1'], takenTo: '2020-01-01' })), 4);
  assert.equal(F.needsRead(NF), false);
  assert.equal(F.needsRead(f({ kinds: ['RAW'] })), false, 'a file type needs no read');
  assert.equal(F.needsRead(f({ kinds: ['RAW'], cameras: ['x'] })), true);
  assert.equal(F.needsRead(f({ minRating: 1 })), true);
  assert.equal(F.needsRead(f({ cameras: ['x'] })), true);
  assert.equal(F.bodyLabel(''), 'Serial not recorded');
  assert.equal(F.bodyLabel(F.bodyOf(img({ exif: { body_serial: '9' } }))), 'Canon EOS R5 \u00b7 Serial 9');
});
test('facets: counts, order, nesting', () => {
  const imgs = [
    img({ imgid: 1, filename: 'a.cr3', keywords: ['a|b'], exif: { datetime: '2024:03:05 10:00:00', iso: 800, exposure: 1 / 60 } }),
    img({ imgid: 2, filename: 'b.jpg', keywords: ['a|b', 'a|c', 'a|b'], exif: { datetime: '2023:12:05 10:00:00', iso: 100, lens: 'Z' } }),
    img({ imgid: 3, filename: 'c.png', keywords: undefined, exif: { datetime: '', file_datetime: '2024:01:01 00:00:00', maker: '', model: '' } }),
    img({ imgid: 4, filename: 'd.nef', exif: { iso: 0 } }),
  ];
  const r = F.facets(imgs);
  assert.deepEqual(r.kinds, [['RAW', 2], ['CR3', 1], ['NEF', 1], ['JPG', 1], ['PNG', 1]]);
  assert.deepEqual(r.keywords, [['a', 2], ['a|b', 2], ['a|c', 1]]);
  assert.deepEqual(r.months, [['2024-03', 2], ['2024-01', 1], ['2023-12', 1]]);
  assert.deepEqual(r.iso, [['100', 1], ['400', 1], ['800', 1]]);
  assert.deepEqual(r.cameras.find(([n]) => n === 'Canon EOS R5'), ['Canon EOS R5', 3]);
  assert.ok(!r.cameras.some(([n]) => n === ''), 'a photo without a camera is not a facet');
  assert.deepEqual(r.bodies, [['', 4]], 'photos without a serial form the not-recorded body');
  assert.deepEqual(F.facets([]).kinds, []);
});
test('facetsWithin narrows by the rest of the filter, not the list shown', () => {
  const imgs = [img({ imgid: 1, exif: { model: 'A', lens: 'L1' } }), img({ imgid: 2, exif: { model: 'B', lens: 'L2' } })];
  const flt = f({ cameras: ['Canon A'] });
  assert.deepEqual(F.facetsWithin(imgs, flt, {}).lenses, [['L1', 1]]);
  assert.deepEqual(F.facetsWithin(imgs, flt, { cameras: [] }).lenses, [['L1', 1], ['L2', 1]]);
});

test('presetLabel shows darktable preset names for the menu', () => {
  assert.equal(PN.presetLabel('_builtin_magic lantern defaults'), 'magic lantern defaults');
  assert.equal(PN.presetLabel('_builtin_film|neutral'), 'film › neutral');
  assert.equal(PN.presetLabel('my look | warm'), 'my look › warm');
  assert.equal(PN.presetLabel('plain'), 'plain');
});

test('autoCrop returns an interior rectangle when shear is non-zero', () => {
  assert.deepEqual(TR.autoCrop(0, 0, 0, 1800, 1200, 1, 0), { cl: 0, cr: 1, ct: 0, cb: 1 });
  const crop = TR.autoCrop(0, 0, 0, 1800, 1200, 1, 0.1);
  assert.ok(crop.cl > 0 && crop.cr < 1 && crop.cl < crop.cr, JSON.stringify(crop));
  assert.ok(crop.ct > 0 && crop.cb < 1 && crop.ct < crop.cb, JSON.stringify(crop));
  for (const v of [crop.cl, crop.cr, crop.ct, crop.cb]) {
    assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, JSON.stringify(crop));
  }
});

test('transformMap Shear adds to the Upright fit, round-trips and mirrors', () => {
  const map = M.mapsFor('ashift')[0];
  const ctx = { orientation: 0, camera: 0, sensorWidth: 1800, sensorHeight: 1200 };
  const base = {
    tf_vertical: 0, tf_horizontal: 0, tf_shear: 0, tf_rotate: 0, tf_aspect: 0, tf_constrain: 0,
    tf_upright: 0, tf_base_r: 0, tf_base_v: 0, tf_base_h: 0, tf_base_s: 0, tf_gn: 0,
  };
  assert.equal(map.enabled({ ...base, tf_shear: 10 }), true);
  const w = map.write({ ...base, tf_shear: 40 }, {}, ctx);
  assert.ok(Math.abs(w.shear - 0.2) < 1e-9);
  assert.ok(Math.abs(map.read(w, {}, ctx).tf_shear - 40) < 1e-9);
  assert.equal(map.write({ ...base, tf_shear: 100, tf_base_s: 0.3 }, {}, ctx).shear, 0.5);
  // with an Upright fit the slider is the part on top of it
  const fit = map.write({ ...base, tf_upright: 1, tf_base_s: 0.1, tf_shear: 20 }, {}, ctx);
  assert.ok(Math.abs(fit.shear - 0.2) < 1e-9);
  const back = map.read(fit, {}, ctx);
  assert.ok(Math.abs(back.tf_shear - 20) < 1e-9 && Math.abs(back.tf_base_s - 0.1) < 1e-9);
  // an untagged shear from darktable shows in the slider
  assert.ok(Math.abs(map.read({ ...w, last_quad_lines_0: 0 }, {}, ctx).tf_shear - 40) < 1e-9);
  // one mirrored axis flips the sign; a transpose does not
  assert.ok(map.write({ ...base, tf_shear: 40 }, {}, { ...ctx, orientation: 2 }).shear < 0);
  assert.ok(map.write({ ...base, tf_shear: 40 }, {}, { ...ctx, orientation: 4 }).shear > 0);
});

test('transformMap Constrain crop toggles ashift auto-cropping and keeps ashift off when idle', () => {
  const map = M.mapsFor('ashift')[0];
  const ctx = { orientation: 0, camera: 0, sensorWidth: 1800, sensorHeight: 1200 };
  const base = {
    tf_vertical: 0, tf_horizontal: 0, tf_rotate: 0, tf_aspect: 0, tf_constrain: 1,
    tf_upright: 0, tf_base_r: 0, tf_base_v: 0, tf_base_h: 0, tf_base_s: 0, tf_gn: 0,
  };
  assert.equal(map.enabled(base), false);
  assert.equal(map.enabled({ ...base, tf_constrain: 0 }), false, 'turning Constrain crop off alone does not enable ashift');
  assert.equal(map.enabled({ ...base, tf_rotate: 5, tf_constrain: 0 }), true);

  const constrained = map.write({ ...base, tf_rotate: 5, tf_horizontal: 30, tf_constrain: 1 }, {}, ctx);
  assert.equal(constrained.cropmode, 2);
  assert.ok(constrained.cl > 0 || constrained.cr < 1 || constrained.ct > 0 || constrained.cb < 1);

  const full = map.write({ ...base, tf_rotate: 5, tf_horizontal: 30, tf_constrain: 0 }, {}, ctx);
  assert.equal(full.cropmode, 0);
  assert.deepEqual({ cl: full.cl, cr: full.cr, ct: full.ct, cb: full.cb }, { cl: 0, cr: 1, ct: 0, cb: 1 });

  assert.equal(map.read(full, {}, ctx).tf_constrain, 0);
  assert.equal(map.read(constrained, {}, ctx).tf_constrain, 1);
  assert.equal(map.read({ ...constrained, cropmode: 1 }, {}, ctx).tf_constrain, 1);

  const adv = AL.layoutFor('ashift', 'transform');
  assert.deepEqual(
    adv.derive({ rotation: 5, lensshift_v: 0, lensshift_h: 0.3, aspect: 1, shear: 0, cropmode: 0 }, { width: 1800, height: 1200 }),
    { cl: 0, cr: 1, ct: 0, cb: 1 },
  );
  const advCropped = adv.derive({ rotation: 5, lensshift_v: 0, lensshift_h: 0.3, aspect: 1, shear: 0, cropmode: 2 }, { width: 1800, height: 1200 });
  assert.ok(advCropped.cl > 0 || advCropped.cr < 1 || advCropped.ct > 0 || advCropped.cb < 1);
});

// ---- generative removal masks and replies (engine-free)
test('spotsToMask keeps circle and brush shapes and their feather', () => {
  const circle = { type: 'circle', x: 0.5, y: 0.5, r: 0.1, mode: 'heal', feather: 0.25, opacity: 1 };
  const brush = { type: 'brush', points: [[0.2, 0.3], [0.4, 0.5]], size: 0.08, mode: 'heal', feather: 0.5, opacity: 1 };
  const mask = S.spotsToMask([circle, brush]);
  assert.equal(mask.shapes.length, 2);
  assert.deepEqual(mask.shapes[0], { type: 'ellipse', x: 0.5, y: 0.5, rx: 0.1, ry: 0.1,
    angle: 0, feather: 0.25, mode: 'add' });
  assert.equal(mask.shapes[1].type, 'brush');
  assert.equal(mask.shapes[1].hardness, 0.5);
  assert.equal(mask.shapes[1].density, 1);
  assert.equal(S.spotsToMask([{ ...brush, points: [] }]).shapes.length, 0);
});

const removeObject = (x0, y0, x1, y1) => ({
  type: 'object', feather: 0, mode: 'add', paths: [{ hole: false, points: [
    [x0, y0, x0, y0, x0, y0], [x1, y0, x1, y0, x1, y0],
    [x1, y1, x1, y1, x1, y1], [x0, y1, x0, y1, x0, y1],
  ] }],
});
const removeStroke = (x0, x1, y, mode = 'add', size = .2) =>
  ({ type: 'brush', points: [[x0, y], [x1, y]], size, hardness: 1, density: 1, mode });
const grayOf = (raster) => Buffer.from(raster.gray, 'base64');

test('removalRaster joins strokes and objects, and expands only the objects', () => {
  const object = removeObject(.1, .1, .3, .3), stroke = removeStroke(.6, .8, .7);
  const joined = S.removalRaster([object, stroke], 100, 100, 100);
  assert.deepEqual([joined.width, joined.height], [100, 100]);
  const one = (shape) => MA.maskGrayBase64({ name: '', shapes: [shape], invert: false, values: {} }, 100, 100, 100);
  const objectBytes = grayOf(MA.dilateGrayMask(one(object), S.lamaObjectExpansion(100))), strokeBytes = grayOf(one(stroke));
  const bytes = grayOf(joined);
  for (let k = 0; k < bytes.length; k++) assert.equal(bytes[k], Math.max(objectBytes[k], strokeBytes[k]), `byte ${k}`);
  assert.deepEqual(grayOf(S.removalRaster([stroke], 100, 100, 100)), strokeBytes, 'a stroke covers what was painted');
  assert(bytes[20 * 100 + 20] === 255 && bytes[70 * 100 + 70] === 255 && bytes[50 * 100 + 50] === 0);
});

test('removalRaster erases in the order painted', () => {
  const add = removeStroke(.2, .8, .5), erase = removeStroke(.5, .8, .5, 'subtract', .3);
  const erased = grayOf(S.removalRaster([add, erase], 100, 100, 100));
  assert.equal(erased[50 * 100 + 20], 255, 'outside the erasing stroke stays');
  assert.equal(erased[50 * 100 + 70], 0, 'under the erasing stroke goes');
  const again = grayOf(S.removalRaster([add, erase, removeStroke(.7, .7, .5)], 100, 100, 100));
  assert.equal(again[50 * 100 + 70], 255, 'painting again after erasing adds it back');
  const twice = S.removalRaster([add, erase, removeStroke(.1, .4, .5, 'subtract', .3)], 100, 100, 100);
  assert.equal(twice, null, 'erasing it all leaves nothing to remove');
});

test('an erasing stroke alone removes nothing, in the raster and the overlay', () => {
  const erase = removeStroke(.4, .6, .5, 'subtract');
  assert.equal(S.removalRaster([], 100, 100, 100), null);
  assert.equal(S.removalRaster([erase], 100, 100, 100), null);
  for (const shapes of [[], [erase]])
    assert.equal(MA.maskAt(S.removalMask(shapes), .1, .1, 100, 100, null), 0, 'the overlay does not tint the whole photo');
});

test('a removal selection counts its objects and lets a click take one out', () => {
  const a = removeObject(.1, .1, .3, .3), b = removeObject(.6, .6, .8, .8), stroke = removeStroke(.4, .5, .5);
  const erase = removeStroke(.6, .8, .7, 'subtract', .4);
  assert.equal(S.removalObjects([]), 0);
  assert.equal(S.removalObjects([a, b]), 2);
  assert.equal(S.removalObjects([a, stroke]), null, 'a painted area is not a number of objects');
  assert.deepEqual(S.withoutObjectAt([a, stroke, b], .2, .2, 100, 100), [stroke, b]);
  assert.equal(S.withoutObjectAt([a, b], .5, .9, 100, 100), null, 'a click elsewhere looks for a new object');
  assert.equal(S.withoutObjectAt([a, stroke], .45, .5, 100, 100), null, 'a stroke is not an object');
  assert.equal(S.withoutObjectAt([b, erase], .7, .7, 100, 100), null, 'an erased part is not selected');
  assert.deepEqual(S.withoutObjectAt([a, erase], .2, .2, 100, 100), [], 'erasing strokes do not stay alone');
});

test('enhancedCopy names the file a removal is saved in', () => {
  const names = new Set(['a.jpg', 'a-removed.jpg', 'b.ORF', 'b-enhanced.dng', 'c.ORF']);
  assert.deepEqual(S.enhancedCopy('a.jpg', false, names), { name: 'a-removed_1.jpg', update: false });
  assert.deepEqual(S.enhancedCopy('x.JPEG', false, names), { name: 'x-removed.jpg', update: false });
  assert.deepEqual(S.enhancedCopy('b.ORF', false, names), { name: 'b-enhanced.dng', update: true });
  assert.deepEqual(S.enhancedCopy('c.ORF', false, names), { name: 'c-enhanced.dng', update: false });
  assert.deepEqual(S.enhancedCopy('c-enhanced.dng', true, names), { name: 'c-enhanced.dng', update: true });
});

test('spotsOverRemoval finds the spots that would hide the fill', () => {
  const spot = (x, y) => ({ type: 'circle', x, y, r: .05, sx: .1, sy: .1, mode: 'heal', feather: .5, opacity: 1 });
  const spots = [spot(.5, .5), spot(.9, .1), { type: 'brush', points: [[.2, .55], [.3, .55]], size: .1, mode: 'clone', feather: 0, opacity: 1 }];
  const stroke = removeStroke(.3, .6, .5);
  assert.deepEqual(S.spotsOverRemoval(spots, [stroke], 300, 200), [0, 2]);
  assert.deepEqual(S.spotsOverRemoval(spots, [], 300, 200), []);
  assert.deepEqual(S.spotsOverRemoval([], [stroke], 300, 200), []);
});

test('maskGrayBase64 rasterizes coverage and encodes every byte', () => {
  const mask = { name: '', invert: false, values: {}, shapes: [
    { type: 'ellipse', x: 0.5, y: 0.5, rx: 0.25, ry: 0.25, angle: 0, feather: 0, mode: 'add' },
  ] };
  const raster = MA.maskGrayBase64(mask, 4, 4, 2);
  assert.equal(raster.width, 4);
  assert.equal(raster.height, 2);
  const bytes = Buffer.from(raster.gray, 'base64');
  assert.equal(bytes.length, 8);
  assert.equal(bytes[0], 0, 'the corner is outside the ellipse');
  assert.ok(bytes[1] > 0 && bytes[5] > 0, 'the center is inside the ellipse');

  const large = new Uint8Array(32769);
  large[0] = 1;
  large[32768] = 2;
  assert.deepEqual([...Buffer.from(MA.bytesToBase64(large), 'base64')], [...large]);

  const tall = MA.maskGrayBase64(mask, 768, 100, 10000);
  assert.equal(tall.height, 768, 'the long edge is capped for a vertical panorama');
  assert.ok(tall.width > 0 && tall.width <= 768);
  assert.equal(Buffer.from(tall.gray, 'base64').length, tall.width * tall.height);
  const wide = MA.maskGrayBase64(mask, 768, 10000, 100);
  assert.equal(wide.width, 768, 'the long edge is capped for a horizontal panorama');
  assert.ok(wide.height > 0 && wide.height <= 768);
});

test('dilateGrayMask matches a naive square max-filter including zero-padded edges', () => {
  const width = 7, height = 5;
  const bytes = Uint8Array.from({ length: width * height }, (_, k) => (k * 37) % 256);
  bytes.fill(0); bytes[2 * width + 3] = 255; bytes[4 * width + 1] = 93;
  const mask = { gray: Buffer.from(bytes).toString('base64'), width, height };
  for (const radius of [1, 2, 3]) {
    const actual = Buffer.from(MA.dilateGrayMask(mask, radius).gray, 'base64');
    const expected = new Uint8Array(bytes.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      let value = 0;
      for (let yy = Math.max(0, y - radius); yy <= Math.min(height - 1, y + radius); yy++)
        for (let xx = Math.max(0, x - radius); xx <= Math.min(width - 1, x + radius); xx++)
          value = Math.max(value, bytes[yy * width + xx]);
      expected[y * width + x] = value;
    }
    assert.deepEqual([...actual], [...expected], `radius ${radius}`);
  }
  assert.equal(MA.dilateGrayMask(mask, 0), mask, 'zero radius preserves the original raster object');
});

test('lamaPreviewEdge follows viewer device pixels without upscaling or exceeding its cap', () => {
  assert.equal(S.lamaPreviewEdge({ w: 5184, h: 2916 }, .25), 1296);
  assert.equal(S.lamaPreviewEdge({ w: 2916, h: 5184 }, .25), 1296, 'portrait uses the long edge');
  assert.equal(S.lamaPreviewEdge({ w: 5184, h: 2916 }, .5), 2048, 'large or retina views are capped');
  assert.equal(S.lamaPreviewEdge({ w: 5184, h: 2916 }, 1), 2048, 'zoom is capped too');
  assert.equal(S.lamaPreviewEdge({ w: 5184, h: 2916 }, 0), 768, 'an unset view keeps the old minimum');
  assert.equal(S.lamaPreviewEdge({ w: 5184, h: 2916 }, Number.NaN), 768);
  assert.equal(S.lamaPreviewEdge({ w: 640, h: 480 }, 1), 640, 'a small photo is not upscaled');
});

test('lama object expansion uses the validated half-percent whole-bird radius', () => {
  assert.equal(S.lamaObjectExpansion(768), 4);
  assert.equal(S.lamaObjectExpansion(2048), 10);
  assert.equal(S.lamaObjectExpansion(100), 1, 'tiny previews retain a one-pixel minimum');
});

test('decodeLamaRgb expands RGB to RGBA and rejects malformed replies', () => {
  const reply = { rgb: Buffer.from([1, 2, 3, 4, 5, 6]).toString('base64'), w: 2, h: 1, tiles: 1, infer_ms: 0 };
  const decoded = S.decodeLamaRgb(reply);
  assert.equal(decoded.width, 2);
  assert.equal(decoded.height, 1);
  assert.deepEqual([...decoded.pixels], [1, 2, 3, 255, 4, 5, 6, 255]);
  assert.throws(() => S.decodeLamaRgb({ ...reply, rgb: Buffer.from([1]).toString('base64') }), /RGB length/);
  assert.throws(() => S.decodeLamaRgb({ ...reply, w: 0 }), /dimensions/);
});

test('lama model availability errors are distinguished from other failures', () => {
  assert(S.isLamaModelUnavailable('lama model not found (config.json under --models dir)'));
  assert(S.isLamaModelUnavailable('AI environment unavailable (USE_AI build?)'));
  assert(!S.isLamaModelUnavailable('not-answering:/share'));
  assert(!S.isLamaModelUnavailable('invalid lama_remove mask data'));
});

test('lamaApplyStale labels a derivative made from an earlier edit', () => {
  assert.equal(S.lamaApplyStale({ stale: false, snapshot_hash: '123', current_hash: '123' }), false);
  assert.equal(S.lamaApplyStale({ stale: true, snapshot_hash: '123', current_hash: '123' }), true,
    'the engine saw the photo edited while the job ran');
  assert.equal(S.lamaApplyStale({ stale: false, snapshot_hash: '123', current_hash: '124' }), true,
    'the hold-time and current history hashes differ');
  assert.equal(S.lamaApplyStale({ stale: false, snapshot_hash: '', current_hash: '' }), false);
});
