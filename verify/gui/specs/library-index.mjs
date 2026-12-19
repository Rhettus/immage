// SPDX-License-Identifier: GPL-3.0-or-later
// Library Index coverage for commits 46446be4 (the index itself: status icons,
// the popover with progress and actions, indexing a folder, browsing with the
// drive away), c71f398b (RemoveSourceDialog preview loop, the stopped state,
// the Stop button only while a job runs) and f63842a2 (the Folders card
// All folders / Index only switch, monochrome badged folder icons, Index only
// order). Everything is driven through real WebDriver pointer/keyboard input on
// the visible app; DOM observation is read-only.
//
// CASES
//   library-index       icons, hover add icon, popover progress and
//                       Pause/Resume/Stop, the folded-card header status, the
//                       stopped state, RemoveSourceDialog cancel/confirm, the
//                       partly-indexed popover, monochrome badged icons, and
//                       Index only ordering against All folders.
//   library-index-away  an indexed folder whose drive is made away with the
//                       Immich path mapping (the unmounted-share pattern): the
//                       row stays listed, dimmed, with its index icon and count,
//                       and what a click does.
//
// FIXTURE SUPPORT NEEDED IN run.mjs (central file; not edited here). Add this
// block beside the unmounted-share one, before the first launch:
//
//   if (selectedCases.includes('library-index') || selectedCases.includes('library-index-away')) {
//     const { libraryIndexFixtures } = await import('./specs/library-index.mjs');
//     const paths = await libraryIndexFixtures(fixtures, copiedFixture);
//     const runtime = join(profile, 'data', 'app.immage');
//     await mkdir(runtime, { recursive: true });
//     await writeFile(join(runtime, 'settings.json'), JSON.stringify({ 'immage.tour.done': '1',
//       'immage.library': JSON.stringify({ folders: [fixtures, paths.second, paths.gamma], expanded: [] }) }, null, 2));
//     report.libraryIndexFixtures = { root: paths.root, second: paths.second, gamma: paths.gamma,
//       first: paths.first, small: paths.small, bulk: paths.bulk, bulkCount: paths.bulkCount };
//   }
//
// REGISTRY (registry.mjs, central): import { libraryIndex, libraryIndexAway }
// from './specs/library-index.mjs' and add 'library-index': libraryIndex and
// 'library-index-away': libraryIndexAway to implementations. suites.mjs needs
// one entry per case (scope/fixture/commits 46446be4, c71f398b, f63842a2,
// liveValidated false until a real run passes).
//
// The second listed root cannot be added through the UI (the Add Folder button
// opens a native chooser, outside the app-only boundary), so it is seeded in
// the isolated profile exactly like unmounted-share seeds nas/ and local/.
// Both cases Block with a clear reason when the runner did not seed it.
//
// FINDING (reported, not masked): with the drive made away through the Immich
// path mapping, an indexed folder's row dims and keeps its icon and count, but
// clicking it still says "not answering" and clears the grid, and its icon
// popover shows the ordinary card, not the "not connected" card with
// "Check again" that app/docs/library-index.md promises under "When a drive is
// away". Reason, from current source: the mapping only makes volumes.rs
// (folder_volumes, the row's offline flag) refuse the folder; the catalog's
// availability (catalog_sources.rs, from /proc/self/mountinfo) stays Online, so
// catalogUi's away() never fires and index.kids() never serves the catalog
// tree. The documented behavior needs a real unmount (the mount table losing
// the volume), which is outside the app-only boundary and needs a
// user-authorized mount fixture (e.g. a udisksctl loop mount unmounted around
// the run). library-index-away asserts the current behavior and records it.
//
// BULK is tunable: the bulk folder holds hard links of the copied fixture so a
// first index runs long enough to pause, resume and stop through the popover.
// If a run host indexes faster than the case can click, raise BULK; if fixture
// setup or memory is tight, lower it (the pause lands in the scan phase, the
// stop in the reading phase, both waited for explicitly).

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, link, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import { Blocked, textButton } from '../support/scenario.mjs';
import { click, reveal } from '../support/controls.mjs';
import { pause, until } from '../support/webdriver.mjs';
import { readSetting, waitSetting } from '../support/settings.mjs';
import { dismissTour, startup } from './smoke.mjs';

const ESC = '\uE00C', ENTER = '\uE007';
// the app formats counts with Intl.NumberFormat in its language (en): grouping
const grouped = n => n.toLocaleString('en-US');
const MAP_KEY = 'immage.immichPathMap';
const IMMICH_SIDE = '/photos';
// copies in each small folder (alpha, beta, gamma, index-first)
export const SMALL = 3;
// hard links in bulk/, so one first index runs long enough to pause and stop.
// BULK stays well under the filesystem's per-inode hard-link limit (~65000 on
// ext4 and btrfs; 100000 failed fixture setup with EMLINK at bulk-065535):
// every bulk name links the one copied fixture inode, so BULK + 1 must fit.
export const BULK = 60000;

const cells = '.filmstrip.grid .thumb[data-imgid]';
const row = path => `.folder-row[data-folder-path=${JSON.stringify(path)}]`;
const popover = '.idx-popover';
const dialog = '.modal-backdrop .modal.cat-dialog';
const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const count = (t, selector) => t.driver.observe(s => document.querySelectorAll(s).length, selector);
const statusText = t => t.driver.observe(() => document.querySelector('.status')?.textContent ?? '');

// the disposable tree: a second listed root with the index targets, one target
// inside the default listed root (the run's fixture folder), and gamma as its
// own listed root under the mapping root. gamma is a listed root, not a child
// of second: a child row lives in its parent's subfolder read, which fails
// while the drive is away, so only a listed root stays visible after a relaunch.
export function libraryIndexPaths(fixtureDir) {
  const root = join(dirname(fixtureDir), 'library-index-fixtures');
  const second = join(root, 'second');
  return { root, second,
    alpha: join(second, 'alpha'), beta: join(second, 'beta'),
    gamma: join(root, 'gamma'),
    bulk: join(second, 'bulk'), first: join(fixtureDir, 'index-first') };
}

// run.mjs calls this before the first launch (see the header): small folders of
// copies, and bulk/ as hard links of the copied fixture (never the original).
// gamma sits directly under the mapping root so the away case can make its
// drive go away without touching the other roots
export async function libraryIndexFixtures(fixtureDir, fixture) {
  const p = libraryIndexPaths(fixtureDir);
  const ext = extname(fixture);
  await rm(p.root, { recursive: true, force: true });
  await rm(p.first, { recursive: true, force: true });
  for (const [dir, stem] of [[p.alpha, 'alpha'], [p.beta, 'beta'], [p.gamma, 'gamma'], [p.first, 'first']]) {
    await mkdir(dir, { recursive: true });
    for (let n = 1; n <= SMALL; n++) await copyFile(fixture, join(dir, `${stem}-${String(n).padStart(2, '0')}${ext}`));
  }
  await mkdir(p.bulk, { recursive: true });
  for (let n = 1; n <= BULK; n++) await link(fixture, join(p.bulk, `bulk-${String(n).padStart(6, '0')}${ext}`));
  return { ...p, small: SMALL, bulkCount: BULK };
}

// file names, sizes, mtimes and (for small folders) SHA-256 of a folder:
// indexing must never write next to the photos, so a written sidecar or a
// touched file shows as a difference. bulk is too big to hash: names, sizes
// and mtimes only.
async function snapshot(dir, hash = true) {
  const out = {};
  for (const name of (await readdir(dir)).sort()) {
    const path = join(dir, name), s = await stat(path);
    out[name] = hash ? { size: s.size, mtimeMs: s.mtimeMs, sha256: createHash('sha256').update(await readFile(path)).digest('hex') }
                     : { size: s.size, mtimeMs: s.mtimeMs };
  }
  return out;
}

const rowState = (t, path) => t.driver.observe(s => { const e = document.querySelector(s);
  return e && { offline: e.classList.contains('offline'), title: e.getAttribute('title') ?? '' }; }, row(path));

const rowCount = (t, path) => t.driver.observe(s => { const e = document.querySelector(`${s} .idx-count`);
  return e && { text: e.textContent.trim(), title: e.getAttribute('title') ?? '' }; }, row(path));

// the row's index icon: its state classes, tooltip, the badged folder shape,
// the progress ring, the monochrome color and the hover swap of the add icon
const iconOf = (t, path) => t.driver.observe(s => {
  const b = document.querySelector(`${s} button.idx-icon`);
  if (!b) return null;
  const op = sel => { const e = b.querySelector(sel); return e ? getComputedStyle(e).opacity : null; };
  return { cls: b.className, title: b.getAttribute('title') ?? '',
    badged: !!b.querySelector('svg.idx-folder:not(.idx-folder-plain):not(.idx-folder-add)'),
    ring: !!b.querySelector('svg.idx-ring'), slash: !!b.querySelector('svg.slash'),
    color: getComputedStyle(b).color, plain: op('svg.idx-folder-plain'), add: op('svg.idx-folder-add') };
}, row(path));

// the open popover's card: variant, texts, the two phases, the action buttons
const cardState = t => t.driver.observe(() => {
  const c = document.querySelector('.idx-popover .cat-card');
  if (!c) return null;
  return { variant: c.dataset.variant ?? null,
    title: c.querySelector('.cat-title')?.textContent ?? null,
    sub: c.querySelector('.cat-sub')?.textContent ?? null,
    phases: [...c.querySelectorAll('.cat-phase')].map(p => ({ id: p.dataset.phase, cls: p.className,
      num: p.querySelector('.cat-phase-num')?.textContent ?? '' })),
    buttons: [...c.querySelectorAll('.cat-acts button')].map(b => ({ text: b.textContent.trim(), disabled: b.disabled })),
    footA: c.querySelector('.cat-foot-a')?.textContent ?? '', footB: c.querySelector('.cat-foot-b')?.textContent ?? '' };
});

const dialogState = t => t.driver.observe(s => {
  const d = document.querySelector(s);
  if (!d) return null;
  return { title: d.querySelector('.modal-head h2')?.textContent ?? '',
    body: [...d.querySelectorAll('.modal-body p')].map(p => p.textContent),
    buttons: [...d.querySelectorAll('.modal-foot button')].map(b => ({ text: b.textContent.trim(), disabled: b.disabled,
      focused: document.activeElement === b })) };
}, dialog);

// the Folders card's index summary: the total line and the All folders / Index
// only switch (a SegmentedControl: data-value, aria-checked, .active)
const summaryState = t => t.driver.observe(() => {
  const s = document.querySelector('.idx-summary');
  if (!s) return null;
  return { total: s.querySelector('.idx-total')?.textContent ?? null,
    view: [...s.querySelectorAll('.segmented.idx-view button')].map(b => ({ value: b.dataset.value,
      text: b.textContent.trim(), checked: b.getAttribute('aria-checked'), active: b.classList.contains('active') })) };
});

// the top-level folder rows, in order (one drive: a flat list, no headings)
const topRows = t => t.driver.observe(() =>
  [...document.querySelectorAll('.folders > li > .folder-row')].map(e => e.getAttribute('data-folder-path')));

async function foldersCard(t) {
  if (!await t.driver.observe(() => document.querySelector('.folders-panel > .panel-title')?.classList.contains('open')))
    await click(t, '.folders-panel > .panel-title');
  await until(() => t.driver.observe(() => document.querySelector('.folders-panel > .panel-title')?.classList.contains('open')),
    'the Folders card open');
}

// expand a row through its twisty (a real click), unless it is already open;
// wait for childPath when given (the subfolder read is async)
async function expand(t, path, childPath) {
  const open = () => t.driver.observe(s => document.querySelector(s)?.classList.contains('open'), `${row(path)} .twisty`);
  if (!await present(t, row(path))) throw new Blocked(`no Folders row for ${path}; the runner did not seed the library-index fixtures (see the run.mjs block in this file's header)`);
  if (!await open()) await click(t, `${row(path)} .twisty`);
  await until(open, `${basename(path)} expanded`);
  if (childPath) await until(() => present(t, row(childPath)), `${basename(childPath)} listed under ${basename(path)}`, 30000);
}

// park the pointer where no row hover applies, so computed colors are rest colors
const park = t => t.driver.move(4, 4);

async function hoverRow(t, path) {
  const r = await reveal(t, row(path));
  await t.driver.move(r.x, r.y);
}

// add a folder to the Library Index the way the guide describes: rest the
// pointer on the unindexed row and click its folder icon with the +. The add
// button names the action in its aria-label (catalog.folder.addNamed); indexing
// progress shows in the popover that opens next, not in the status line
// (app/docs/library-index.md: "a small window shows its progress").
async function addViaIcon(t, path) {
  await hoverRow(t, path);
  const label = await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-label') ?? null,
    `${row(path)} button.idx-icon.add`);
  assert.equal(label, `Add ${basename(path)} to the Library Index`, 'the add icon names the folder');
  await click(t, `${row(path)} button.idx-icon.add`);
  await until(() => present(t, popover), `the index popover for ${basename(path)}`, 30000);
}

const closePopover = async t => {
  await t.driver.keys(ESC);
  await until(() => present(t, popover).then(p => !p), 'the popover closed');
};

// wait for the popover card to reach a variant, and return its state
const waitVariant = (t, variant, label, timeout = 60000) =>
  until(async () => { const c = await cardState(t); return c && c.variant === variant && c; }, label, timeout);

// real key input into the field the pointer click just focused (as immich-prefs
// and unmounted-share); the Choose button (a native dialog) is never used
async function typeInto(t, label, text) {
  const selector = `[data-pref-label=${JSON.stringify(label)}] input.field`;
  await click(t, selector);
  await t.driver.guard();
  const found = await t.driver.command('POST', '/element', { using: 'css selector', value: selector });
  await t.driver.command('POST', `/element/${Object.values(found)[0]}/value`, { text });
  await until(() => t.driver.observe((s, v) => document.querySelector(s)?.value === v, selector, text), `${label} holds ${text}`);
}

// the Immich path mapping, set live through Preferences > Immich exactly like
// unmounted-share: both fields write immage.immichPathMap through settings.set.
// Typing is key by key, so a prefix of the path is briefly the mapping's local
// root and folders under it read offline until the next 10 s volume read; the
// case waits for the final state.
async function setMapping(t, local) {
  await click(t, 'button[data-tour="prefs"]');
  const tab = await until(() => t.driver.observe(() => {
    const e = [...document.querySelectorAll('.prefs-tabs button')].find(e => e.textContent.trim() === 'Immich');
    if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }), 'the Immich preferences tab');
  await t.driver.point(tab.x, tab.y);
  await until(() => present(t, '[data-pref-label="External library path"]'), 'the Immich tab');
  await typeInto(t, 'External library path', IMMICH_SIDE);
  await typeInto(t, 'Folder on this computer', local);
  await waitSetting(t, MAP_KEY, v => { try { const m = JSON.parse(v); return m.immich === IMMICH_SIDE && m.local === local; } catch { return false; } },
    'the path mapping in settings.json');
  await click(t, '.prefs-foot button');
  await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
}

// the pre-f63842a2 icon colors (teal index, purple Accelerator, both schemes):
// the badged icons must be monochrome now, never these
const OLD_ICON_COLORS = ['rgb(79, 209, 197)', 'rgb(183, 148, 244)', 'rgb(15, 118, 110)', 'rgb(109, 63, 196)'];

export async function libraryIndex(t) {
  if (!t.fixtureDir) throw new Blocked('no fixture folder');
  const p = libraryIndexPaths(t.fixtureDir);
  if (!(await stat(p.second).catch(() => null))?.isDirectory())
    throw new Blocked('the library-index fixtures were not made by the runner (see the run.mjs block in this file\'s header)');
  await dismissTour(t);
  await foldersCard(t);
  if (await present(t, '.idx-summary')) throw new Blocked('the profile already holds Library Index sources; run this case in a fresh launch');
  await expand(t, p.second, p.beta);
  await expand(t, t.fixtureDir, p.first);
  const before = { alpha: await snapshot(p.alpha), beta: await snapshot(p.beta), gamma: await snapshot(p.gamma),
    first: await snapshot(p.first), bulk: await snapshot(p.bulk, false) };
  t.measure({ name: 'fixtures', small: SMALL, bulk: BULK, second: p.second });

  // 1. the hover add icon (f63842a2): the plain folder swaps for the folder
  // with a + while the pointer rests on the unindexed row, and swaps back
  await hoverRow(t, p.beta);
  const hovered = await until(async () => { const i = await iconOf(t, p.beta);
    return i && i.plain === '0' && i.add === '1' && i; }, 'the + folder on hover');
  assert(hovered.cls.includes('add'), `the unindexed row offers the add icon (${hovered.cls})`);
  assert.equal(hovered.badged, false, 'the add icon is a plain folder, not a badged one');
  await park(t);
  const rested = await until(async () => { const i = await iconOf(t, p.beta);
    return i && i.plain === '1' && i.add === '0' && i; }, 'the plain folder at rest');
  t.measure({ name: 'add-icon-hover', hovered: { plain: hovered.plain, add: hovered.add }, rested: { plain: rested.plain, add: rested.add } });
  await t.evidence('add-icon-hover', row(p.beta));

  // 2. index beta through the hover icon: the status line, the popover, and
  // the finished card with its Open action
  await addViaIcon(t, p.beta);
  t.measure({ name: 'added-status', status: await statusText(t) });
  const done = await waitVariant(t, 'done', 'beta indexed', 120000);
  assert.equal(done.title, 'beta is ready', `the finished card names the folder (${done.title})`);
  assert.deepEqual(done.buttons.map(b => b.text), ['Open'], `the finished card offers Open (${JSON.stringify(done.buttons)})`);
  assert.match(done.footA, /3 photos read\./, `the finished card counts the reads (${done.footA})`);
  const betaIcon = await until(async () => { const i = await iconOf(t, p.beta);
    return i && i.cls.includes('online') && i; }, 'beta\'s indexed icon');
  assert(betaIcon.cls.includes('indexed') && betaIcon.badged, `beta shows the badged folder icon (${betaIcon.cls})`);
  assert.equal(betaIcon.title, 'Fully indexed. 3 photos', `the icon says what it is (${betaIcon.title})`);
  assert.equal(betaIcon.ring, false, 'no progress ring once indexed');
  const betaCount = await rowCount(t, p.beta);
  assert.equal(betaCount.text, '3', `the row shows the indexed photo count (${JSON.stringify(betaCount)})`);
  let summary = await until(() => summaryState(t), 'the index summary');
  assert.equal(summary.total, '1 indexed · 3 photos', `the summary counts the index (${summary.total})`);
  assert.deepEqual(summary.view.map(v => [v.value, v.checked, v.active]), [['all', 'true', true], ['only', 'false', false]],
    `the switch starts on All folders (${JSON.stringify(summary.view)})`);
  await t.evidence('beta-ready', popover);

  // 3. monochrome badged icons (f63842a2): the indexed icon and the unindexed
  // add icon share the text color, and neither wears the old teal or purple
  await closePopover(t);
  await park(t);
  const indexed = await iconOf(t, p.beta), addable = await iconOf(t, p.alpha);
  assert(indexed && addable, 'both icons are mounted');
  assert.equal(indexed.color, addable.color, `indexed and addable icons share one monochrome color (${indexed.color} vs ${addable.color})`);
  assert(!OLD_ICON_COLORS.includes(indexed.color), `the indexed icon is not the old teal or purple (${indexed.color})`);
  assert(!OLD_ICON_COLORS.includes(addable.color), `the add icon is not the old teal or purple (${addable.color})`);
  t.measure({ name: 'monochrome', indexed: indexed.color, addable: addable.color, old: OLD_ICON_COLORS });

  // 4. the partly indexed parent: second holds beta, so its row shows the
  // half-filled badge and its popover lists the indexed folder inside
  const part = await until(async () => { const i = await iconOf(t, p.second);
    return i && i.cls.includes('part') && i; }, 'second\'s partly indexed icon');
  assert.match(part.title, /^Partly indexed\./, `the parent icon says it is partly indexed (${part.title})`);
  await click(t, `${row(p.second)} button.idx-icon.part`);
  await until(() => present(t, `${popover} .idx-parts`), 'the partly indexed popover');
  // the selector goes in as an argument: an observed function is stringified
  // into the page, so it cannot see module constants
  const parts = await t.driver.observe(s => ({
    title: document.querySelector(`${s} .cat-title`)?.textContent ?? '',
    items: [...document.querySelectorAll(`${s} .idx-parts li button`)].map(b => ({
      name: b.querySelector('.name')?.textContent ?? '', count: b.querySelector('.idx-count')?.textContent ?? '' })),
    whole: [...document.querySelectorAll(`${s} .idx-popover-foot button`)].map(b => b.textContent.trim()) }), popover);
  assert.equal(parts.title, 'second is partly indexed', `the popover names the parent (${parts.title})`);
  assert.deepEqual(parts.items, [{ name: 'beta', count: '3' }], `the popover lists the indexed folder inside (${JSON.stringify(parts.items)})`);
  assert.deepEqual(parts.whole, ['Index all of second'], `the popover offers indexing the whole folder (${JSON.stringify(parts.whole)})`);
  t.measure({ name: 'partly', ...parts });
  await t.evidence('partly-popover', popover);
  await closePopover(t);

  // 5. index the bulk folder and drive the popover's progress and actions
  const addedAt = Date.now();
  await addViaIcon(t, p.bulk);
  const indexing = await waitVariant(t, 'indexing', 'bulk indexing', 30000);
  assert.deepEqual(indexing.phases.map(ph => ph.id), ['finding', 'reading'], `the card shows both phases (${JSON.stringify(indexing.phases)})`);
  // the Stop button only exists while a job runs (c71f398b): its appearance
  // is the signal that a job can be paused
  await until(async () => (await cardState(t))?.buttons.some(b => b.text === 'Stop'), 'a running job (the Stop button)', 60000);
  t.measure({ name: 'bulk-job-started', msAfterAdd: Date.now() - addedAt });
  const ringIcon = await until(async () => { const i = await iconOf(t, p.bulk);
    return i && i.cls.includes('indexing') && i.ring && i; }, 'bulk\'s progress ring');
  t.measure({ name: 'bulk-indexing', icon: ringIcon.cls, title: ringIcon.title, phases: indexing.phases });
  await t.evidence('bulk-indexing', popover);

  // Pause: the card and the row icon say paused, and everything done is kept
  await textButton(t, popover, 'Pause');
  const paused = await waitVariant(t, 'paused', 'bulk paused', 30000);
  assert.equal(paused.title, 'bulk is paused', `the paused card says so (${paused.title})`);
  assert.deepEqual(paused.buttons.map(b => b.text), ['Resume', 'Stop'], `the paused card offers Resume and Stop (${JSON.stringify(paused.buttons)})`);
  assert.match(paused.footA, /^Paused\..*read\.$/, `the paused card counts what is read (${paused.footA})`);
  const pausedIcon = await until(async () => { const i = await iconOf(t, p.bulk);
    return i && i.cls.includes('paused') && i; }, 'bulk\'s paused icon');
  assert.equal(pausedIcon.ring, true, 'the paused icon keeps its ring');
  t.measure({ name: 'bulk-paused', card: paused, icon: pausedIcon.cls });
  await t.evidence('bulk-paused', popover);

  // the folded card's header still shows the index state (SectionStatus);
  // folding clicks outside the popover, which closes it (a dismissal check).
  // the label button always toggles (the row's center can land on the refresh action)
  const panelLabel = '.folders-panel > .panel-title .panel-title-label';
  await click(t, panelLabel);
  await until(() => present(t, popover).then(p => !p), 'the popover closed by the outside press');
  const header = await until(() => t.driver.observe(() => {
    const e = document.querySelector('.folders-panel .section-status');
    return e && e.dataset.kind === 'paused' && { kind: e.dataset.kind, text: e.textContent, label: e.getAttribute('aria-label') };
  }), 'the folded header\'s paused status');
  assert.match(header.text, /Paused/, `the folded header says paused (${header.text})`);
  t.measure({ name: 'header-paused', ...header });
  await t.evidence('header-paused', '.folders-panel > .panel-title');
  await click(t, panelLabel);
  await until(() => t.driver.observe(() => document.querySelector('.folders-panel > .panel-title')?.classList.contains('open')),
    'the Folders card open again');

  // Resume from the row icon, then stop in the reading phase
  await click(t, `${row(p.bulk)} button.idx-icon`);
  await waitVariant(t, 'paused', 'the popover reopened on the paused source', 30000);
  await textButton(t, popover, 'Resume');
  await waitVariant(t, 'indexing', 'bulk indexing again', 30000);
  await until(async () => (await cardState(t))?.phases.some(ph => ph.id === 'reading' && ph.cls.includes('active')),
    'the reading phase', 240000);
  await textButton(t, popover, 'Stop');
  const stopped = await until(async () => { const c = await cardState(t);
    return c && !['indexing', 'paused'].includes(c.variant) && c; }, 'the stopped card', 60000);
  // the stopped state (c71f398b): not stuck paused, and a later index is offered.
  // The backend commits the scanned photos asynchronously after the stop; until
  // the count lands the idle card transiently offers "Index now" (IndexCard.tsx
  // offers the rescan only once src.photos > 0), so wait for the settled card
  // before asserting its offer.
  const settled = await until(async () => { const c = await cardState(t);
    return c && c.variant === 'idle' && c.buttons.some(b => b.text === 'Check for changes') && c; },
    'the stopped card settled with its rescan offer', 60000);
  assert.equal(settled.variant, 'idle', `the stopped card is idle, not paused (${settled.variant})`);
  assert.deepEqual(settled.buttons.map(b => b.text), ['Check for changes'], `the stopped card offers Check for changes (${JSON.stringify(settled.buttons)})`);
  assert.equal(settled.footA, 'Check for changes to pick up new photos.', `the stopped card says how to continue (${settled.footA})`);
  const stoppedIcon = await iconOf(t, p.bulk);
  assert(stoppedIcon.cls.includes('indexed') && !stoppedIcon.cls.includes('paused') && !stoppedIcon.cls.includes('indexing'),
    `the stopped row is not stuck paused (${stoppedIcon.cls})`);
  t.measure({ name: 'bulk-stopped', card: settled, icon: { cls: stoppedIcon.cls, title: stoppedIcon.title } });
  await t.evidence('bulk-stopped', popover);

  // 6. RemoveSourceDialog: cancel keeps the source, confirm takes it out
  // (c71f398b: the preview effect must not loop; the counts settle and stay)
  await textButton(t, popover, 'Remove from Library Index…');
  await until(() => present(t, dialog), 'the remove dialog');
  // the counts come from an async preview: wait for them before reading the body
  await until(async () => /photos leave the Library Index\./.test((await dialogState(t))?.body[0] ?? ''),
    'the removal counts in the dialog', 30000);
  const dlg = await dialogState(t);
  assert.equal(dlg.title, 'Remove bulk from the Library Index?', `the dialog names the folder (${dlg.title})`);
  assert.match(dlg.body[0], /photos leave the Library Index\./, `the dialog counts what leaves (${dlg.body[0]})`);
  assert(dlg.body[1].includes('Your files, sidecars and edits are not touched.'), `the dialog promises no writes (${dlg.body[1]})`);
  assert(dlg.body[1].includes('bulk stays in your Folders list.'), `the folder stays listed (${dlg.body[1]})`);
  assert(dlg.buttons.find(b => b.text === 'Cancel')?.focused, 'Cancel receives focus when the dialog opens');
  const removeButton = '.modal.cat-dialog .modal-foot .btn.danger';
  await until(() => t.driver.observe(s => { const b = document.querySelector(s); return b && !b.disabled; }, removeButton),
    'the Remove button enabled once the counts arrived');
  await pause(1200);
  const dlg2 = await dialogState(t);
  assert.deepEqual(dlg2.body, dlg.body, 'the dialog body is stable (the preview does not loop)');
  t.measure({ name: 'remove-dialog', ...dlg });
  await t.evidence('remove-dialog', dialog);
  // cancel with the keyboard on the focused Cancel button (as remove-drive)
  await t.driver.keys(ENTER);
  await until(() => present(t, dialog).then(p => !p), 'Cancel closes the dialog');
  assert((await iconOf(t, p.bulk)).cls.includes('indexed'), 'Cancel keeps the folder in the index');
  assert.equal((await summaryState(t)).total, `2 indexed · ${grouped(BULK + SMALL)} photos`, 'the summary still counts bulk');

  // confirm: the folder leaves the index, stays on disk, untouched
  await click(t, `${row(p.bulk)} button.idx-icon`);
  await until(() => present(t, popover), 'the popover reopened');
  await textButton(t, popover, 'Remove from Library Index…');
  await until(() => present(t, dialog), 'the remove dialog again');
  await until(() => t.driver.observe(s => { const b = document.querySelector(s); return b && !b.disabled; }, removeButton),
    'the Remove button enabled');
  await click(t, removeButton);
  await until(() => present(t, dialog).then(p => !p), 'the dialog closed after Remove', 60000);
  await until(() => present(t, `${row(p.bulk)} button.idx-icon.add`), 'bulk\'s row back to the add icon', 30000);
  summary = await summaryState(t);
  assert.equal(summary.total, '1 indexed · 3 photos', `the summary no longer counts bulk (${summary.total})`);
  assert.deepEqual(await snapshot(p.bulk, false), before.bulk, 'bulk files are untouched (names, sizes, mtimes)');
  assert(!(await readdir(p.bulk)).some(n => n.endsWith('.xmp')), 'indexing wrote no sidecar in bulk');
  await t.evidence('after-remove', '.folders-panel');

  // 7. index alpha (inside second) and then index-first (inside the fixture
  // folder): created in that order, so source order and list order disagree
  await addViaIcon(t, p.alpha);
  await waitVariant(t, 'done', 'alpha indexed', 120000);
  await closePopover(t);
  await addViaIcon(t, p.first);
  await waitVariant(t, 'done', 'index-first indexed', 120000);
  await closePopover(t);

  // 8. Index only order (f63842a2): the switch lists the indexed folders in
  // the All folders order (a folder keeps the position of the listed folder
  // that holds it), not in the order they were indexed
  const all = await topRows(t);
  assert.deepEqual(all, [t.fixtureDir, p.second, p.gamma], `All folders lists the listed roots (${JSON.stringify(all)})`);
  await click(t, '.segmented.idx-view button[data-value="only"]');
  const only = await until(async () => { const r = await topRows(t);
    return JSON.stringify(r) === JSON.stringify([p.first, p.beta, p.alpha]) && r; }, 'Index only in the All folders order');
  // index-first was indexed last but sits in the fixture folder's slot (first)
  assert.deepEqual(only, [p.first, p.beta, p.alpha], `Index only keeps the list order (${JSON.stringify(only)})`);
  summary = await summaryState(t);
  assert.deepEqual(summary.view.map(v => [v.value, v.checked, v.active]), [['all', 'false', false], ['only', 'true', true]],
    `the switch moved to Index only (${JSON.stringify(summary.view)})`);
  assert.equal(summary.total, '3 indexed · 9 photos', `the summary counts all three (${summary.total})`);
  t.measure({ name: 'index-only-order', all, only });
  await t.evidence('index-only', '.folders-panel');
  await click(t, '.segmented.idx-view button[data-value="all"]');
  await until(async () => JSON.stringify(await topRows(t)) === JSON.stringify([t.fixtureDir, p.second, p.gamma]), 'All folders again');
  summary = await summaryState(t);
  assert.deepEqual(summary.view.map(v => [v.value, v.checked]), [['all', 'true'], ['only', 'false']], 'the switch moved back');

  // 9. nothing was written next to the photos anywhere in the tree
  for (const [dir, key] of [[p.alpha, 'alpha'], [p.beta, 'beta'], [p.gamma, 'gamma'], [p.first, 'first']])
    assert.deepEqual(await snapshot(dir), before[key], `${basename(dir)} is byte-for-byte unchanged`);
  assert.deepEqual(await snapshot(p.bulk, false), before.bulk, 'bulk is unchanged after its index was removed');
  t.measure({ name: 'library-index', sources: 3, photos: 9 });
}

export async function libraryIndexAway(t) {
  if (!t.fixtureDir) throw new Blocked('no fixture folder');
  const p = libraryIndexPaths(t.fixtureDir);
  if (!(await stat(p.gamma).catch(() => null))?.isDirectory())
    throw new Blocked('the library-index fixtures were not made by the runner (see the run.mjs block in this file\'s header)');
  if (await readSetting(t, MAP_KEY)) throw new Blocked('the profile already holds an Immich path mapping');
  await dismissTour(t);
  await foldersCard(t);
  // gamma is a listed root of its own: its row is top-level, so it stays
  // visible while its drive is away and after a relaunch (a child row would
  // depend on its parent's subfolder read, which fails while away)
  await until(() => present(t, row(p.gamma)), 'gamma listed in Folders', 30000);
  const gammaIcon = await iconOf(t, p.gamma);
  if (!gammaIcon || !gammaIcon.cls.includes('add')) throw new Blocked('gamma is already indexed; run this case in a fresh launch');
  const before = await snapshot(p.gamma);

  // 1. index gamma and browse it while its drive answers
  await addViaIcon(t, p.gamma);
  const done = await waitVariant(t, 'done', 'gamma indexed', 120000);
  assert.equal(done.title, 'gamma is ready', `the finished card names the folder (${done.title})`);
  await closePopover(t);
  await until(async () => (await iconOf(t, p.gamma))?.cls.includes('online'), 'gamma\'s indexed icon');
  await click(t, `${row(p.gamma)} .name`);
  await until(async () => await count(t, cells) === SMALL, 'gamma\'s photos listed', 60000);
  t.measure({ name: 'gamma-browsing', photos: await count(t, cells) });
  await t.evidence('gamma-browsing', '.folders-panel');

  // 2. the mapping made live (the unmounted-share pattern): the whole
  // disposable root becomes a share that is not on a network mount
  await setMapping(t, p.root);
  const away = await until(async () => {
    const g = await rowState(t, p.gamma), s = await rowState(t, p.second), f = await rowState(t, t.fixtureDir);
    const dots = await count(t, '.folders .drive-dot.off');
    return g?.offline && s?.offline && f && !f.offline && dots === 1 && { gamma: g, second: s, fixture: f, dots };
  }, 'gamma offline, the fixture folder online, one drive dot off', 40000);
  t.measure({ name: 'mapped-away', ...away });
  // the row stays listed and browsable, dimmed, with its index icon and count
  const icon = await iconOf(t, p.gamma);
  assert(icon.cls.includes('indexed'), `the indexed icon stays while away (${icon.cls})`);
  assert.equal((await rowCount(t, p.gamma)).text, String(SMALL), 'the indexed count stays while away');
  assert(away.gamma.title.includes('not connected'), `the dimmed row says why (${away.gamma.title})`);
  await t.evidence('mapped-away', '.folders-panel');

  // 3. clicking the row: current source keeps the catalog availability Online
  // (the mapping only moves volumes.rs), so away() never fires and the click
  // still tries to open the folder and says "not answering" — see the header
  await click(t, `${row(p.gamma)} .name`);
  const notice = await until(async () => { const s = await statusText(t);
    return /not answering/.test(s) && s; }, 'the "not answering" status for gamma', 20000);
  await until(async () => await count(t, cells) === 0, 'the grid cleared', 10000);
  t.measure({ name: 'away-open-refused', notice, gridPhotos: 0 });
  await t.evidence('away-open-refused');

  // 4. the icon popover while away: the ordinary card, not the offline card
  // with "Check again" (the catalog availability never left Online) — recorded
  await click(t, `${row(p.gamma)} button.idx-icon`);
  const card = await until(() => cardState(t), 'the popover card while away', 30000);
  assert.equal(card.variant, 'done', `the card while away is the finished card, not the offline one (${card.variant})`);
  assert.equal(card.title, 'gamma is ready', `the card still names the finished index (${card.title})`);
  t.measure({ name: 'away-popover', variant: card.variant, title: card.title,
    note: 'docs promise the not-connected card with Check again here; the mapping does not move the catalog availability (see header)' });
  await t.evidence('away-popover', popover);
  await closePopover(t);

  // 5. nothing was written to the folder
  assert.deepEqual(await snapshot(p.gamma), before, 'gamma is byte-for-byte unchanged');

  // 6. relaunch with the mapping saved: the index survives while the drive is away
  await t.restart();
  await startup(t);
  await foldersCard(t);
  await until(() => present(t, row(p.gamma)), 'gamma listed after the relaunch', 30000);
  const again = await until(async () => {
    const g = await rowState(t, p.gamma), f = await rowState(t, t.fixtureDir);
    const dots = await count(t, '.folders .drive-dot.off');
    return g?.offline && f && !f.offline && dots === 1 && { gamma: g, fixture: f, dots };
  }, 'gamma offline after the relaunch', 40000);
  const iconAgain = await iconOf(t, p.gamma);
  assert(iconAgain.cls.includes('indexed') && iconAgain.cls.includes('online'),
    `the index survives the relaunch while away (${iconAgain.cls})`);
  assert.equal((await rowCount(t, p.gamma)).text, String(SMALL), 'the count survives the relaunch');
  assert.deepEqual(await snapshot(p.gamma), before, 'gamma is unchanged after the relaunch');
  t.measure({ name: 'away-relaunched', ...again, icon: iconAgain.cls });
  await t.evidence('away-relaunched', '.folders-panel');
}
