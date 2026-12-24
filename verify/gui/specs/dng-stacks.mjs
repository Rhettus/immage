// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Stacks of a RAW, its JPEG and the DNGs Immage made from it: A.ORF, A.JPG, A_raw-denoise.dng, A-removed.dng and
// chains such as A-enhanced.dng (library.ts stackGroups, stacking.ts). The DNGs are real ones: run.mjs has the
// headless engine apply an empty removal mask (no model) to a copy of a corpus RAW. Five cases, each alone:
//   dng-stacks         one tile with the DNG on top, expand and collapse, export name, open, rating, new DNG
//   dng-stacks-rename  renaming a collapsed stack keeps each file's ending and the stack
//   dng-stacks-view    a filter that hides the DNGs, and the lightbox's RAW/JPEG choice, stacked and not
//   dng-stacks-cull    Auto Cull: every stack stays visible, headed by the RAW, while it fills and in review
//   dng-stacks-move    moving a collapsed stack keeps the RAW and the DNGs together
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { click, inspect, reveal } from '../support/controls.mjs';
import { textButton } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { openFind } from './find.mjs';
import { settledPhoto } from './smoke.mjs';
import { arrange, openCulling } from './auto-cull.mjs';
import { foldersCard, grip, rowAt, cell as moveCell } from './move-photos.mjs';

const RAWS = ['P6060404.ORF', 'P9222390.ORF', 'P9252078.ORF'];
export const DNG_STACK_CASES = ['dng-stacks', 'dng-stacks-rename', 'dng-stacks-view', 'dng-stacks-cull', 'dng-stacks-move'];
const ESC = '\uE00C';

// laid out by run.mjs before launch, beside the launch photo (a JPEG of its own)
export async function dngStackFixtures(name, fixtures, root, work) {
  const corpus = join(root, 'benchmarking/corpus'), have = await readdir(corpus).catch(() => []);
  if (!RAWS.every(n => have.includes(n))) return { blocked: `needs ${RAWS.join(', ')} in benchmarking/corpus/` };
  const sample = join(root, 'app/sample/stairs-to-mountain.jpg');
  // one real DNG of a RAW copy, made in `work` and left there for the caller to remove
  const dng = async (raw, i) => {
    const dir = join(work, `r${i}`);
    await mkdir(dir, { recursive: true });
    await copyFile(join(corpus, raw), join(dir, 'M.ORF'));
    execFileSync('python3', ['-I', join(root, 'verify/lama-apply-engine.py'), '--raw', join(dir, 'M.ORF'), '--raw-only',
      '--skip-inference', '--skip-cli', '--skip-cfa', '--keep', dir], { stdio: 'pipe', timeout: 600000 });
    return join(dir, 'photos', 'M-removed.dng');
  };
  const put = (from, to) => copyFile(from, join(fixtures, to));
  const cull = name === 'dng-stacks-cull';
  const a = await dng(RAWS[0], 0);
  await put(join(corpus, RAWS[0]), 'A.ORF');
  await put(sample, 'A.JPG');
  await put(a, 'A_raw-denoise.dng');
  await put(a, 'A-removed.dng');
  const c = await dng(RAWS[1], 1);
  await put(join(corpus, RAWS[1]), 'C.ORF');
  await put(c, 'C-removed.dng');
  if (cull) {
    await put(join(corpus, RAWS[2]), 'D.ORF');
    await put(sample, 'D.JPG');
    // E repeats A's picture, so the two stacks make one set
    await put(join(corpus, RAWS[0]), 'E.ORF');
    await put(a, 'E_raw-denoise.dng');
  }
  if (name === 'dng-stacks-move') await mkdir(join(fixtures, 'moved'));
  await rm(work, { recursive: true, force: true });
  return { raws: cull ? RAWS : RAWS.slice(0, 2), files: (await readdir(fixtures)).sort() };
}

const GRID = '.filmstrip.grid';
const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const exists = path => access(path).then(() => true, () => false);
// the stem of a file's stack: its name without the extension and the endings Immage adds
const stemOf = name => name.replace(/\.[^.]+$/, '').replace(/(_raw-denoise|-removed|-enhanced)(_\d+)?/g, '');

// read only: the grid's tiles
const readTiles = () => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(e => {
  const toggle = e.querySelector('.thumb-stack-toggle'), img = e.querySelector('.thumb-image canvas, .thumb-image img');
  return { name: e.title.split(',')[0], id: e.dataset.imgid,
    types: (toggle ?? e.querySelector('.thumb-type'))?.textContent.replace(/[▸▾]/g, '').trim() ?? null,
    expanded: toggle?.getAttribute('aria-expanded') ?? null, stars: e.querySelectorAll('.thumb-stars button.on').length,
    drawn: !!img && img.getBoundingClientRect().width > 0 };
});
const tiles = t => t.driver.observe(readTiles);
const names = list => list.map(x => x.name).sort();
const tileCell = name => `${GRID} .thumb[data-imgid][title^="${name}"]`;
const toggleOf = name => `${tileCell(name)} .thumb-stack-toggle`;
const typeSet = tile => tile.types.split('+').sort();

async function grid(t) {
  await until(() => present(t, '.filmstrip .thumb[data-imgid]'), 'the folder is listed', 120000);
  if (!await present(t, GRID)) await t.driver.keys('g');
  await until(() => present(t, GRID), 'grid view');
}
// the tiles once the grid holds `count` of them and nothing is left to read
async function settledTiles(t, count, label) {
  let seen = [];
  await until(async () => {
    seen = await tiles(t);
    return seen.length === count && !await present(t, `${GRID} .thumb[data-known], ${GRID} .thumb.ghost`);
  }, `${label}: ${count} tiles`, 120000).catch(e => { throw Error(`${e.message}; seen ${JSON.stringify(names(seen))}`); });
  await pause(1500);
  seen = await tiles(t);
  assert.equal(seen.length, count, `${label}: still ${count} tiles ${JSON.stringify(names(seen))}`);
  return seen;
}
const tileFor = (list, stem) => {
  const found = list.filter(x => stemOf(x.name) === stem);
  assert.equal(found.length, 1, `one tile for stack ${stem}: ${JSON.stringify(names(list))}`);
  return found[0];
};
async function selectTile(t, name) {
  await click(t, `${tileCell(name)} .thumb-image`);
  await until(() => present(t, `${tileCell(name)}.active`), `${name} is selected`);
}
// the collapsed stacks of the two-stack folder: A with four files, C with two, and the launch photo
async function startStacks(t, label) {
  await grid(t);
  const list = await settledTiles(t, 3, label);
  const a = tileFor(list, 'A'), c = tileFor(list, 'C');
  assert.match(a.name, /^A(_raw-denoise|-removed)\.dng$/, `${label}: A's cover is a DNG (${a.name})`);
  assert.equal(c.name, 'C-removed.dng', `${label}: C's cover is its DNG`);
  assert.deepEqual(typeSet(a), ['DNG', 'JPG', 'ORF'], `${label}: A's badge ${a.types}`);
  assert.deepEqual(typeSet(c), ['DNG', 'ORF'], `${label}: C's badge ${c.types}`);
  assert.equal(a.expanded, 'false', `${label}: A starts collapsed`);
  return { list, a, c };
}
const FOUR = ['A-removed.dng', 'A.JPG', 'A.ORF', 'A_raw-denoise.dng'];
const ofA = list => names(list.filter(x => stemOf(x.name) === 'A'));
async function setExpanded(t, name, on) {
  await click(t, toggleOf(name));
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded'), toggleOf(name))
    .then(v => v === String(on)), `${name} ${on ? 'expands' : 'collapses'}`);
}
const rated = async (dir, file) => /xmp:Rating="3"|<xmp:Rating>3</.test(await readFile(join(dir, `${file}.xmp`), 'utf8').catch(() => ''));
async function rateCover(t, cover, files) {
  await selectTile(t, cover);
  await t.driver.keys('3');
  for (const n of files) await until(() => rated(t.fixtureDir, n), `${n}.xmp has three stars`, 30000);
}

export async function dngStacks(t) {
  const { a } = await startStacks(t, 'start');
  await until(async () => (await tiles(t)).every(x => x.drawn), 'the thumbnails are drawn', 60000);
  await pause(2000);
  await t.evidence('1-collapsed');

  // 1. expand, collapse
  await setExpanded(t, a.name, true);
  let list = await settledTiles(t, 6, '1: expanded');
  assert.deepEqual(ofA(list), FOUR, '1: every file of the stack shows');
  assert.equal(list.filter(x => stemOf(x.name) === 'A')[0].name, a.name, '1: the cover heads the expanded stack');
  await pause(2000);
  await t.evidence('1-expanded');
  await setExpanded(t, a.name, false);
  list = await settledTiles(t, 3, '1: collapsed again');
  assert.equal(tileFor(list, 'A').name, a.name, '1: the same cover');
  t.subcheck('1: one tile with a DNG cover, expand and collapse', true, { cover: a.name, badge: a.types });

  // 4. rating the collapsed stack
  await rateCover(t, a.name, FOUR);
  await setExpanded(t, a.name, true);
  list = await settledTiles(t, 6, '4: expanded');
  for (const x of list.filter(x => stemOf(x.name) === 'A')) assert.equal(x.stars, 3, `4: ${x.name} shows three stars`);
  for (const x of list.filter(x => stemOf(x.name) !== 'A')) assert.equal(x.stars, 0, `4: ${x.name} is not rated`);
  await t.evidence('4-rated');
  await setExpanded(t, a.name, false);
  await settledTiles(t, 3, '4: collapsed');
  t.subcheck('4: a rating on the collapsed stack rates every file', true);

  // 2. the export dialog names the DNG, double-click opens it
  await selectTile(t, a.name);
  await click(t, 'button[data-tour="export"]');
  const caption = await until(() => t.driver.observe(() => document.querySelector('.modal.export .preview-caption')?.textContent || null),
    '2: the export dialog names a photo', 60000);
  t.measure({ name: 'export-caption', caption, cover: a.name });
  await until(() => present(t, '.modal.export .preview-box img'), '2: the export preview', 60000);
  await t.evidence('2-export');
  assert(caption.startsWith(a.name.replace(/\.dng$/, '.')), `2: the export names the DNG (${caption})`);
  await t.driver.keys(ESC);
  await until(async () => !await present(t, '.modal.export'), '2: the export dialog closes');
  const thumb = await reveal(t, `${tileCell(a.name)} .thumb-image`);
  await t.driver.point(thumb.x, thumb.y, 2);
  await until(async () => !await present(t, GRID) && await present(t, '.filmstrip:not(.grid) .thumb.active'), '2: the editor opens', 60000);
  await settledPhoto(t);
  const opened = await t.driver.observe(() => document.querySelector('.filmstrip:not(.grid) .thumb.active').title.split(',')[0]);
  await t.evidence('2-opened');
  assert.equal(opened, a.name, '2: the DNG is the open photo');
  assert((await t.engineLog()).includes(a.name), '2: the engine opened the DNG');
  t.subcheck('2: double-click opens the DNG and Export names it', true, { opened, caption });

  // 3. a newer DNG appears while the stack is expanded
  await grid(t);
  await setExpanded(t, a.name, true);
  await settledTiles(t, 6, '3: expanded');
  await copyFile(join(t.fixtureDir, 'A-removed.dng'), join(t.fixtureDir, 'A-enhanced.dng'));
  await foldersCard(t);
  await click(t, 'button[aria-label^="read the folders"]');
  list = await settledTiles(t, 7, '3: the new DNG is read');
  await t.evidence('3-new-dng-expanded');
  const stack = list.filter(x => stemOf(x.name) === 'A');
  assert.deepEqual(names(stack), ['A-enhanced.dng', ...FOUR].sort(), '3: all five files show');
  assert.equal(stack[0].name, 'A-enhanced.dng', '3: the new DNG is the cover');
  assert.equal(stack[0].expanded, 'true', '3: the stack is still expanded');
  await setExpanded(t, 'A-enhanced.dng', false);
  list = await settledTiles(t, 3, '3: collapsed');
  assert.equal(tileFor(list, 'A').name, 'A-enhanced.dng', '3: the collapsed cover');
  await t.evidence('3-new-dng-collapsed');
  t.subcheck('3: the stack stays expanded as a newer DNG becomes its cover', true);
}

export async function dngStacksRename(t) {
  const { a } = await startStacks(t, 'start');
  await rateCover(t, a.name, FOUR);
  const { x, y } = await reveal(t, `${tileCell(a.name)} .thumb-image`);
  await t.driver.rightClick(x, y);
  const menu = '.context-menu:not(.submenu)';
  await until(() => present(t, menu), 'the photo context menu');
  await textButton(t, menu, 'Rename…');
  const field = '.modal.rename-photos input.field', apply = '.modal.rename-photos .modal-foot .btn.primary';
  await until(() => present(t, field), 'the rename dialog');
  await click(t, field);
  await t.driver.chord('\uE009', 'a');
  await t.driver.keys('B');
  await until(() => t.driver.observe(s => document.querySelector(s)?.value === 'B', field), 'the new name is typed');
  await until(() => t.driver.observe(s => document.querySelector(s)?.disabled === false, apply), 'Rename is enabled', 30000);
  await pause(800);
  t.measure({ name: 'rename-dialog', text: await t.driver.observe(() => document.querySelector('.modal.rename-photos').textContent) });
  await t.evidence('5-rename-dialog');
  await click(t, apply);
  const want = ['B.ORF', 'B.JPG', 'B_raw-denoise.dng', 'B-removed.dng'];
  for (const n of want) await until(() => exists(join(t.fixtureDir, n)), `${n} is on disk`, 30000);
  await until(async () => !await present(t, '.modal.rename-photos'), 'the rename dialog closes');
  const disk = (await t.fixtureFiles()).sort();
  t.measure({ name: 'files-after-rename', disk });
  for (const n of want) assert(disk.includes(`${n}.xmp`), `5: the sidecar ${n}.xmp moved with its file`);
  assert.deepEqual(disk.filter(n => /^A[._-]/.test(n)), [], '5: nothing keeps the old name');
  const list = await settledTiles(t, 3, '5: renamed');
  const b = tileFor(list, 'B');
  assert.match(b.name, /^B(_raw-denoise|-removed)\.dng$/, '5: the cover is still a DNG');
  assert.deepEqual(typeSet(b), ['DNG', 'JPG', 'ORF'], '5: the badge');
  await setExpanded(t, b.name, true);
  const all = await settledTiles(t, 6, '5: expanded');
  assert.deepEqual(names(all.filter(x => stemOf(x.name) === 'B')), [...want].sort(), '5: still one stack of four');
  for (const x of all.filter(x => stemOf(x.name) === 'B')) assert.equal(x.stars, 3, `5: ${x.name} keeps its stars`);
  await t.evidence('5-renamed');
}

const PREVIEW = '.modal-backdrop[aria-label="Culling preview"]';
const lightbox = () => {
  const root = document.querySelector('.modal-backdrop[aria-label="Culling preview"]');
  if (!root) return null;
  const select = root.querySelector('select.culling-stack-file'), canvas = root.querySelector('canvas');
  return { file: select ? select.selectedOptions[0]?.textContent.trim() : root.querySelector('.culling-filename')?.textContent.trim(),
    options: select ? [...select.options].map(o => o.label).sort() : null,
    format: root.querySelector('[data-culling-pair-format]')?.getAttribute('data-culling-pair-format') ?? null,
    drawn: !!canvas && canvas.width > 16 };
};
async function openPreview(t, name) {
  await selectTile(t, name);
  await t.driver.keys('f');
  await until(() => t.driver.observe(lightbox), `F opens ${name}`);
}
async function closePreview(t) {
  await t.driver.keys(ESC);
  await until(async () => !await present(t, PREVIEW), 'Escape closes the lightbox');
}
async function shows(t, want, label) {
  let seen;
  await until(async () => { seen = await t.driver.observe(lightbox); return seen?.file === want && seen.drawn; }, label)
    .catch(e => { throw Error(`${e.message}: want ${want}, seen ${JSON.stringify(seen)}`); });
  await pause(1200);
  return seen;
}
const format = async (t, which) => {
  await click(t, `${PREVIEW} [data-culling-pair-format] button[role="radio"]:nth-of-type(${which === 'raw' ? 1 : 2})`);
  await until(() => t.driver.observe(lightbox).then(s => s?.format === which), `the choice is ${which}`);
};
// the File type filter through Find: tick or clear one extension
async function typeFilter(t, title, on) {
  await openFind(t);
  const remove = '.find-pop .fr-x[aria-label="Remove File type"]';
  if (!on) {
    await click(t, remove);
    return until(async () => !await present(t, remove), 'the File type filter is removed');
  }
  const row = '.find-pop #find-row-kinds';
  await until(() => present(t, row), 'the File type row');
  if (!await t.driver.observe(s => document.querySelector(s).getAttribute('aria-expanded') === 'true', row)) await click(t, row);
  const tick = `.find-pop .fr-editor .filter-ticks button:has(.name[title="${title}"])`;
  await until(() => present(t, tick), `the ${title} tick`);
  await click(t, tick);
  await until(() => present(t, remove), 'the File type row shows a value');
}

export async function dngStacksView(t) {
  const { a, c } = await startStacks(t, 'start');

  // 7a. lightbox, stacked
  const members = FOUR.slice().sort();
  await openPreview(t, a.name);
  let seen = await shows(t, a.name, '7: the DNG cover opens as itself');
  assert.equal(seen.format, 'raw', '7: RAW is the default');
  assert.deepEqual(seen.options, members, '7: the file picker lists the stack');
  await t.evidence('7-stacked-raw');
  await format(t, 'jpeg');
  await shows(t, 'A.JPG', '7: JPEG shows the JPEG');
  await t.evidence('7-stacked-jpeg');
  await format(t, 'raw');
  seen = await shows(t, a.name, '7: RAW shows the DNG cover again');
  t.measure({ name: 'lightbox-raw-choice-on-dng-cover', cover: a.name, raw: seen.file });
  await closePreview(t);
  t.subcheck('7: lightbox choice on a stacked DNG cover', true);

  // 7b. stacking off: every file is its own tile and shows itself
  const toggle = 'button[aria-label="stack RAW, JPEG and DNG versions in this view"]';
  await click(t, toggle);
  await settledTiles(t, 7, '7: unstacked');
  for (const name of ['A-removed.dng', 'A_raw-denoise.dng', 'C-removed.dng']) {
    await openPreview(t, name);
    await shows(t, name, `7: the ${name} tile shows itself`);
    if (name === 'A-removed.dng') {
      await format(t, 'jpeg');
      await shows(t, name, '7: with JPEG chosen a DNG tile still shows the DNG');
      await t.evidence('7-unstacked-dng-jpeg-choice');
      await format(t, 'raw');
      await shows(t, name, '7: and with RAW chosen');
    }
    await closePreview(t);
  }
  await click(t, toggle);
  await settledTiles(t, 3, '7: stacked again');
  t.subcheck('7: with stacking off a DNG tile shows the DNG', true);

  // 6. filters that hide the DNGs
  await typeFilter(t, 'ORF', true);
  let list = await settledTiles(t, 2, '6: ORF only');
  await until(async () => (await tiles(t)).every(x => x.drawn), '6: thumbnails', 60000);
  await pause(1500);
  await t.evidence('6-orf-only');
  assert.deepEqual(names(list), ['A.ORF', 'C.ORF'], '6: each RAW tops its stack');
  assert.equal(c.name, 'C-removed.dng', 'the premise');
  await openPreview(t, 'A.ORF');
  await shows(t, 'A.ORF', '6: the RAW on top opens as itself');
  await closePreview(t);
  await typeFilter(t, 'ORF', false);
  await settledTiles(t, 3, '6: filter removed');
  await typeFilter(t, 'JPG', true);
  list = await until(async () => { const l = await tiles(t); return l.length > 0 && l.every(x => /\.jpg$/i.test(x.name)) && l; }, '6: JPG only');
  await pause(1500);
  list = await tiles(t);
  await t.evidence('6-jpg-only');
  assert.deepEqual(names(list), ['A.JPG', 'stairs-to-mountain.jpg'], '6: a JPEG shows when the filter passes nothing else of its stack');
  t.subcheck('6: a filter that hides the DNGs puts the RAW on top', true);
}

// read only, one instant of a cull: the grid's tiles and what the review shows
const cullSample = () => ({
  pill: !!document.querySelector('.cull-pill-main'), bar: !!document.querySelector('.cull-bar'),
  badges: document.querySelectorAll('.filmstrip.grid .cull-badge').length,
  names: [...document.querySelectorAll('.filmstrip.grid .thumb')].map(e => (e.title || '').split(',')[0]),
  cards: document.querySelectorAll('.cg-card').length,
});

export async function dngStacksCull(t) {
  await grid(t);
  const start = await settledTiles(t, 5, 'start');
  for (const s of ['A', 'C', 'E']) assert.match(tileFor(start, s).name, /\.dng$/, `before the cull ${s} is headed by a DNG`);
  assert.equal(tileFor(start, 'D').name, 'D.ORF');
  await until(async () => (await tiles(t)).every(x => x.drawn), 'the thumbnails are drawn', 60000);
  await pause(1500);
  await t.evidence('8-before');

  const stems = ['A', 'C', 'D', 'E', 'stairs-to-mountain'];
  const heads = ['A.ORF', 'C.ORF', 'D.ORF', 'E.ORF', 'stairs-to-mountain.jpg'];
  await openCulling(t);
  const go = '.culling-card .cull-go';
  await until(async () => !(await t.driver.observe(inspect, go))?.disabled, 'Run is enabled', 30000);
  await click(t, go);
  const changes = [], problems = [];
  let filling = 0, shot = false;
  const began = Date.now();
  for (;;) {
    const s = await t.driver.observe(cullSample);
    const key = JSON.stringify(s);
    if (changes.at(-1)?.key !== key) changes.push({ key, ms: Date.now() - began, ...s });
    const done = !s.pill && s.bar && (s.badges || s.cards);
    if (!done) {
      // the run's own arrangement by set draws cards, not tiles; only tiles are judged here
      if (s.names.length) {
        const missing = stems.filter(stem => !s.names.some(n => stemOf(n) === stem));
        if (missing.length) problems.push({ ms: Date.now() - began, missing, names: s.names, pill: s.pill, bar: s.bar });
        if (s.names.includes('A.ORF')) {
          filling++;
          if (JSON.stringify([...s.names].sort()) !== JSON.stringify(heads))
            problems.push({ ms: Date.now() - began, heads: s.names, pill: s.pill, bar: s.bar });
          if (!shot) { shot = true; await t.evidence('8-filling'); }
        }
      }
    }
    if (done) break;
    if (Date.now() - began > 300000) throw Error('the Auto Cull run did not finish');
    if (await present(t, '.cull-pill .failed, .cull-finish.failed, .cull-run-note.warn')) throw Error('the Auto Cull run failed');
  }
  t.measure({ name: 'cull-samples', fillingSamples: filling, changes: changes.map(({ key, ...rest }) => rest) });
  await pause(1500);
  await t.evidence('8-review-first');
  assert.deepEqual(problems.filter(p => p.missing && !p.bar), [], '8: no stack goes missing while the run fills');
  assert.deepEqual(problems.filter(p => p.heads), [], '8: while filling each stack is headed by its RAW');

  // the review by folder: one tile per stack, the RAW on top
  await arrange(t, 'folder');
  const review = await settledTiles(t, 5, '8: review by folder');
  assert.deepEqual(names(review), heads, '8: every stack is in review, headed by its RAW');
  await until(async () => (await tiles(t)).every(x => x.drawn), '8: review thumbnails', 60000);
  await pause(2000);
  await t.evidence('8-review-folder');
  t.measure({ name: 'review-tiles', review });
  t.measure({ name: 'fill-samples-with-raw-heads', filling });

  // a stack's other files stay reachable in review
  await openPreview(t, 'A.ORF');
  const seen = await shows(t, 'A.ORF', '8: the review opens the RAW');
  await t.evidence('8-review-lightbox');
  assert.deepEqual(seen.options, FOUR.slice().sort(), '8: the review lightbox lists the whole stack');
  await closePreview(t);

  // by set: cards and singles together still hold all five
  await arrange(t, 'set');
  // the photos in no set are in a section that starts folded
  const loners = '.cg-section[data-section="singles"] button[aria-expanded="false"]';
  if (await t.driver.observe(s => !!document.querySelector(s), loners)) await click(t, loners);
  await pause(2500);
  const bySet = await t.driver.observe(() => ({
    cards: [...document.querySelectorAll('.cg-card')].map(c => ({ id: c.dataset.setMenu,
      n: c.querySelector('.cg-card-stack')?.textContent, counts: c.querySelector('.cg-card-counts')?.textContent })),
    singles: [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(e => e.title.split(',')[0]),
  }));
  t.measure({ name: 'by-set', ...bySet });
  await t.evidence('8-review-by-set');
  const inCards = bySet.cards.reduce((sum, c) => sum + Number(c.n || 0), 0);
  const loose = new Set(bySet.singles.map(stemOf));
  assert(inCards + loose.size >= 5, `8: by set holds every stack ${JSON.stringify(bySet)}`);
  for (const n of bySet.singles) assert(!/\.dng$/i.test(n), `8: by set shows no DNG head (${n})`);

  // Done, which the bar offers once the cull is applied, gives the DNG covers back
  await arrange(t, 'folder');
  const applyButton = '.cull-bar [data-bar-action="apply"]';
  await until(async () => !(await t.driver.observe(inspect, applyButton))?.disabled, '8: Apply is enabled');
  await click(t, applyButton);
  const confirm = '.modal-backdrop .modal .modal-foot .btn.primary';
  await until(() => present(t, confirm), '8: Apply asks first', 10000);
  await click(t, confirm);
  await until(() => t.driver.observe(() => {
    const done = document.querySelector('.cull-bar [data-bar-action="done"]');
    return !!done && !done.disabled;
  }), '8: the cull is applied', 120000);
  const applied = await settledTiles(t, 5, '8: applied');
  assert.deepEqual(names(applied), heads, '8: after Apply each stack is still headed by its RAW');
  await t.evidence('8-applied');
  await click(t, '.cull-bar [data-bar-action="done"]');
  await until(async () => !await present(t, `${GRID} .cull-badge`), 'the review closes');
  const after = await settledTiles(t, 5, '8: after the review');
  for (const s of ['A', 'C', 'E']) assert.match(tileFor(after, s).name, /\.dng$/, `8: ${s} is headed by a DNG again`);
  await pause(1500);
  await t.evidence('8-closed');
}

export async function dngStacksMove(t) {
  const { a } = await startStacks(t, 'start');
  await rateCover(t, a.name, FOUR);
  const dest = join(t.fixtureDir, 'moved'), row = `.folders [data-folder-path=${JSON.stringify(dest)}]`;
  await foldersCard(t);
  if (!await present(t, row)) {
    const twisty = await reveal(t, `.folders [data-folder-path=${JSON.stringify(t.fixtureDir)}] .twisty`);
    await t.driver.point(twisty.x, twisty.y);
  }
  await until(() => present(t, row), 'the destination is listed in Folders');
  const from = await grip(t, a.name), to = await rowAt(t, dest);
  await t.driver.drag(from, to);
  const primary = () => t.driver.observe(() => {
    const b = document.querySelector('.modal.move-photos .btn.primary');
    return b && !b.disabled ? b.textContent.trim() : null;
  });
  await until(async () => /^Move \d+ photos?$/.test(await primary() ?? ''), 'the confirmation with its plan', 30000);
  await pause(800);
  const label = await primary();
  t.measure({ name: 'move-dialog', label, text: await t.driver.observe(() => document.querySelector('.modal.move-photos').textContent) });
  await t.evidence('9-move-dialog');
  assert.equal(label, 'Move 4 photos', '9: the whole stack is planned');
  await textButton(t, '.modal.move-photos .modal-foot', label);
  for (const n of FOUR) await until(() => exists(join(dest, n)), `${n} arrives`, 60000);
  await until(async () => !await present(t, '.modal.move-photos'), 'the confirmation closes');
  const left = (await t.fixtureFiles()).sort(), moved = (await readdir(dest)).sort();
  t.measure({ name: 'files-after-move', left, moved });
  assert.deepEqual(left.filter(n => /^A[._-]/.test(n)), [], '9: nothing of A stays');
  assert.deepEqual(moved, FOUR.flatMap(n => [n, `${n}.xmp`]).sort(), '9: the files and their sidecars arrived');
  let list = await settledTiles(t, 2, '9: the source folder');
  assert.equal(tileFor(list, 'C').name, 'C-removed.dng', '9: the other stack stays');
  await click(t, row);
  list = await until(async () => { const l = await tiles(t); return l.length === 1 && l[0].name.startsWith('A') && l; }, '9: one tile in the destination', 60000);
  assert.match(list[0].name, /\.dng$/, '9: with the DNG on top');
  assert.deepEqual(typeSet(list[0]), ['DNG', 'JPG', 'ORF'], '9: still one stack');
  await until(async () => (await tiles(t)).every(x => x.drawn), '9: thumbnail', 60000);
  await pause(1500);
  await t.evidence('9-destination');
}
