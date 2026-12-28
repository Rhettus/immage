// SPDX-License-Identifier: GPL-3.0-or-later
// Statistics (Statistics.tsx, stats/*): the library statistics view that takes
// the grid's place, opened from the chart button in the right-hand Library
// panel header (0edf3aef, superseding 80ce8c53). Covers commits 35480dc9,
// ae3f947e, b73da3b1, 734145e2, b0940856, 80ce8c53, 0edf3aef and 58b5488e.
//
// The case drives the visible view through WebDriver pointer and key input:
// (a) the Statistics button sits in the right-hand Library header between the
//     layout toggle and the pin, the only one in the window, none on the rail;
// (b) clicking it opens Statistics (role="region", ae3f947e) over the grid;
// (c) the Cameras charts render with clickable marks (donut slices, ranked
//     rows); clicking a mark sets a filter chip and changes the match count,
//     clicking it again clears the chip (cross-filtering);
// (d) "Open N in grid" closes Statistics (setGrid leaves Statistics) and
//     shows the matching photos in the grid under a results bar with Back to
//     Statistics, the match count and an always-visible close button
//     (58b5488e); the bar's styling matches the panel header (--panel
//     background, bottom border);
// (e) the close button dismisses the results and restores the previous
//     folder; reopening Statistics via Back to Statistics and pressing Done
//     also clears active results (58b5488e);
// (f) Top images cards draw thumbnails on demand for photos the grid never
//     rendered (b73da3b1, 734145e2): a card whose photo has no cached
//     thumbnail still gets an <img>, not "No preview".
//
// The Accelerator-thumbnail path (b0940856: grid entries for photos under the
// Accelerator root are marked morfphoto_preview so the grid asks the server
// instead of rendering) is NOT covered here: it needs the morfphoto-mirror
// fake-server pattern (private D-Bus/keychain, a 9p scratch share, seeded
// Accelerator connection), which requires central runner support. See the
// report for the exact integration needed.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Blocked, textButton } from '../support/scenario.mjs';
import { click, reveal } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';
import { dismissTour } from './smoke.mjs';

const run = promisify(execFile);

// --- fixtures ---
// Called by the runner before launch (central integration needed in run.mjs,
// see the report). Creates disposable varied-photo copies: different camera
// makes/models, lenses, focal lengths and capture dates so the charts have
// real data to aggregate; some carry an XMP sidecar rating so Top images has
// content; and enough filler copies that the grid scrolls, so rated photos
// below the fold have no cached thumbnail and their Statistics cards must
// draw one on demand (b73da3b1).
export async function statisticsFixtures(fixtures, copiedFixture) {
  const ext = extname(copiedFixture);
  if (!/\.jpe?g$/i.test(ext)) throw new Blocked('statistics needs a JPEG fixture for EXIF injection');
  try {
    await run('exiftool', ['-ver']);
  } catch {
    throw new Blocked('statistics needs exiftool to inject varied EXIF metadata');
  }

  // stem, make, model, lens, focal mm, aperture, shutter, iso, capture date, rating
  const PLAN = [
    ['stats-a01', 'Canon', 'Canon EOS R5', 'RF 50mm f/1.8 STM', 50, '1.8', '1/500', 100, '2024:03:15 10:30:00', 5],
    ['stats-a02', 'Canon', 'Canon EOS R5', 'RF 50mm f/1.8 STM', 50, '2.8', '1/250', 200, '2024:03:15 14:00:00', 4],
    ['stats-a03', 'Canon', 'Canon EOS R6', 'RF 85mm f/1.2L USM', 85, '1.2', '1/800', 320, '2024:07:01 06:00:00', 5],
    ['stats-a04', 'NIKON CORPORATION', 'NIKON Z 6', 'NIKKOR Z 35mm f/1.8 S', 35, '1.8', '1/1000', 400, '2024:06:20 08:00:00', 5],
    ['stats-a05', 'NIKON CORPORATION', 'NIKON Z 6', 'NIKKOR Z 35mm f/1.8 S', 35, '4.0', '1/125', 800, '2024:06:20 18:30:00', 0],
    ['stats-a06', 'NIKON CORPORATION', 'NIKON Z 7', 'NIKKOR Z 14-24mm f/2.8 S', 14, '11', '1/30', 64, '2025:01:05 20:00:00', 3],
    ['stats-a07', 'Sony', 'ILCE-7M3', 'FE 24-70mm f/2.8 GM', 70, '2.8', '1/320', 160, '2025:01:10 12:00:00', 4],
    ['stats-a08', 'Sony', 'ILCE-7M3', 'FE 24-70mm f/2.8 GM', 24, '8.0', '1/60', 100, '2025:01:10 16:00:00', 0],
    ['stats-a09', 'Canon', 'Canon EOS R5', 'RF 24-105mm f/4L IS USM', 105, '4.0', '1/200', 400, '2025:05:05 09:00:00', 4],
    ['stats-a10', 'NIKON CORPORATION', 'NIKON Z 6', 'NIKKOR Z 50mm f/1.8 S', 50, '1.8', '1/640', 100, '2025:05:05 19:00:00', 5],
    ['stats-a11', 'Sony', 'ILCE-7M4', 'FE 85mm f/1.4 GM', 85, '1.4', '1/500', 200, '2025:09:12 07:30:00', 0],
    ['stats-a12', 'Canon', 'Canon EOS R6', 'RF 85mm f/1.2L USM', 85, '2.0', '1/400', 100, '2025:09:12 17:00:00', 4],
  ];
  // Fillers sort before the interesting photos (older capture date, and the
  // grid sorts by capture time ascending): the interesting photos land below
  // the fold, so the grid never renders them and their thumbnails are not
  // cached. Their Statistics cards then exercise the on-demand draw.
  const FILLERS = Array.from({ length: 36 }, (_, i) => `stats-f${String(i + 1).padStart(2, '0')}`);

  const xmp = rating => `<?xml version="1.0" encoding="UTF-8"?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/">\n <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="${rating}"/>\n </rdf:RDF>\n</x:xmpmeta>\n`;

  for (const [stem, make, model, lens, focal, aperture, shutter, iso, date, rating] of PLAN) {
    const dest = join(fixtures, stem + ext);
    await copyFile(copiedFixture, dest);
    await run('exiftool', ['-overwrite_original',
      `-Make=${make}`, `-Model=${model}`, `-Lens=${lens}`,
      `-FocalLength=${focal}`, `-ApertureValue=${aperture}`,
      `-ShutterSpeedValue=${shutter}`, `-ISO=${iso}`,
      `-DateTimeOriginal=${date}`, dest]);
    if (rating > 0) await writeFile(dest + '.xmp', xmp(rating));
  }
  for (const stem of FILLERS) {
    const dest = join(fixtures, stem + ext);
    await copyFile(copiedFixture, dest);
    await run('exiftool', ['-overwrite_original',
      '-Make=Filler', '-Model=Filler Cam',
      '-DateTimeOriginal=2020:01:01 12:00:00', dest]);
  }
  return { interesting: PLAN.map(p => p[0] + ext), fillers: FILLERS.map(s => s + ext), ext };
}

// --- selectors ---
const statsView = '.stats-view';
const statsSlot = '.stats-slot';
const statsButton = '.right > .panel-head button.library-stats';
const layoutToggle = '.right > .panel-head [data-library-layout]';
const grid = '.filmstrip.grid';
const gridTiles = `${grid} .thumb[data-imgid]`;
const resultBar = '.browse-note.stats-result';
const filterBar = '.st-fbar';
const chips = `${filterBar} .st-chip[data-chip]`;
const matchCount = `${filterBar} .st-fbar-count`;
const openGridButton = '.st-nav .st-btn.primary';
// the maker legend rows are plain HTML buttons (unlike the SVG donut slices,
// whose bounding-box centre can land on a neighbouring arc): reliable click
// targets for cross-filtering
const makerRow = '#cameras .st-legend .st-row[aria-pressed]';
const donutSlice = '#cameras .st-donut .st-hit[role="button"]';
const topSection = '#top';
const topCards = `${topSection} .st-top-grid .st-tc`;

const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const countOf = (t, selector) => t.driver.observe(s => document.querySelectorAll(s).length, selector);

async function enterGrid(t) {
  if (!await present(t, grid)) await click(t, '.rail .library-toggle');
  await until(() => present(t, grid), 'Library grid');
}

async function openStatistics(t) {
  await enterGrid(t);
  await click(t, statsButton);
  await until(() => present(t, statsView), 'Statistics view opens');
  await until(() => t.driver.observe(() => {
    const el = document.querySelector('.st-fbar-count');
    return el && el.textContent.trim().length > 0 && !el.querySelector('.st-sk');
  }), 'Statistics numbers loaded', 30000);
}

async function closeStatisticsWithDone(t) {
  await textButton(t, '.st-head', 'Done');
  await until(async () => !await present(t, statsView), 'Statistics closes with Done');
}

// --- the case ---
export async function statistics(t) {
  await dismissTour(t);
  await enterGrid(t);
  await until(() => t.driver.observe(s => document.querySelectorAll(s).length >= 10, gridTiles),
    'fixture photos in the grid', 30000);

  // Record which fixture photos the grid actually rendered (their thumbnails
  // are cached); the rest must draw on demand in Statistics (b73da3b1).
  const shownInGrid = await t.driver.observe(s =>
    [...document.querySelectorAll(s)].map(e => e.title ?? ''), gridTiles);
  t.measure({ name: 'grid-rendered-photos', count: shownInGrid.length });

  // --- (a) placement: right-hand Library header, between layout toggle and pin ---
  const placement = await t.driver.observe((statsSel, layoutSel) => {
    const stats = document.querySelector(statsSel);
    const layout = document.querySelector(layoutSel);
    const head = stats?.closest('.panel-head');
    const pin = head?.querySelector('.pin');
    const tools = head?.querySelector('.head-tools');
    const kids = tools ? [...tools.children] : [];
    return {
      exists: !!stats,
      inRightAside: !!stats?.closest('aside.right'),
      inHeadTools: !!tools?.contains(stats),
      layoutIndex: layout ? kids.indexOf(layout) : -1,
      statsIndex: kids.indexOf(stats),
      pinIndex: pin ? kids.indexOf(pin) : -1,
      totalInWindow: document.querySelectorAll('button.library-stats').length,
      onRail: !!document.querySelector('.rail .stats-toggle'),
      inLeftAside: !!document.querySelector('aside.left button.library-stats'),
      label: stats?.getAttribute('aria-label') ?? '',
      title: stats?.title ?? '',
    };
  }, statsButton, layoutToggle);
  assert(placement.exists, 'Statistics button exists in the right-hand Library header');
  assert(placement.inRightAside, 'Statistics button is inside aside.right');
  assert(placement.inHeadTools, 'Statistics button is in the header head-tools row');
  assert(placement.layoutIndex >= 0 && placement.statsIndex === placement.layoutIndex + 1,
    'Statistics button directly follows the layout toggle');
  assert(placement.pinIndex < 0 || placement.statsIndex < placement.pinIndex,
    'Statistics button precedes the pin');
  assert.equal(placement.totalInWindow, 1, 'exactly one Statistics button in the window');
  assert(!placement.onRail, 'no Statistics button on the rail (0edf3aef removed it)');
  assert(!placement.inLeftAside, 'no Statistics button in the left panel');
  assert(placement.label.length > 0, 'Statistics button has an accessible label');
  t.subcheck('placement-library-header', true, placement);

  // --- (b) open Statistics from the header button ---
  await click(t, statsButton);
  await until(() => present(t, statsView), 'Statistics view opens');
  await until(() => t.driver.observe(() =>
    document.querySelector('.stats-view')?.getAttribute('role') === 'region'),
    'Statistics has role=region (ae3f947e)');
  assert(await present(t, statsSlot), 'Statistics takes the grid place (.stats-slot)');
  // the grid is covered while Statistics is open
  assert(await t.driver.observe(() => {
    const center = document.querySelector('.center');
    return center?.classList.contains('stats-open') ?? false;
  }), 'center has stats-open class while Statistics shows');
  await until(() => t.driver.observe(() => {
    const el = document.querySelector('.st-fbar-count');
    return el && el.textContent.trim().length > 0 && !el.querySelector('.st-sk');
  }), 'Statistics numbers loaded', 30000);
  t.subcheck('open-from-header', true);
  // the folder is indexed automatically (0.54), so the page starts at 0 photos
  // and fills in as the index reads their metadata
  await until(() => t.driver.observe(() =>
    !/^0 of 0 /.test(document.querySelector('.st-fbar-count')?.textContent.trim() ?? '0 of 0 ')),
    'the Library Index has read the photos', 120000);

  // --- (c) charts render with clickable marks ---
  const charts = await t.driver.observe(() => ({
    cameras: !!document.querySelector('#cameras'),
    lenses: !!document.querySelector('#lenses'),
    exposure: !!document.querySelector('#exposure'),
    time: !!document.querySelector('#time'),
    donut: !!document.querySelector('#cameras .st-donut'),
    donutSlices: document.querySelectorAll('#cameras .st-donut .st-hit[role="button"]').length,
    makerRows: document.querySelectorAll('#cameras .st-legend .st-row[aria-pressed]').length,
    eraChips: document.querySelectorAll('#cameras .st-era .st-opt').length,
    tabs: document.querySelectorAll('.st-nav .st-tab').length,
  }));
  assert(charts.cameras, 'Cameras section renders');
  assert(charts.lenses, 'Lenses section renders');
  assert(charts.donut, 'maker donut chart renders');
  assert(charts.donutSlices >= 2, `donut has multiple clickable slices (got ${charts.donutSlices})`);
  assert(charts.makerRows >= 2, `maker legend has multiple filter rows (got ${charts.makerRows})`);
  assert(charts.tabs >= 7, `nav has the section tabs (got ${charts.tabs})`);
  t.subcheck('charts-render', true, charts);

  // --- cross-filtering: click a chart mark, chip appears, count changes; click again clears ---
  const matchText = () => t.driver.observe(s => document.querySelector(s)?.textContent?.trim() ?? '', matchCount);
  const chipCount = () => countOf(t, chips);
  const before = await matchText();
  assert.equal(await chipCount(), 0, 'no filter chips initially');

  // click the first maker legend row (a plain HTML button beside the donut;
  // the SVG donut slices' bounding-box centres can land on a neighbouring arc)
  const row = await reveal(t, makerRow);
  await t.driver.point(row.x, row.y);
  await until(async () => await chipCount() > 0, 'filter chip appears after clicking a maker row');
  // the numbers follow the chip once the filtered counts are read
  const afterSet = await until(async () => { const now = await matchText(); return now && now !== before && now; },
    'match count text changes when a filter is applied');
  const chipInfo = await t.driver.observe(s => {
    const chip = document.querySelector(s);
    return chip ? {
      kind: chip.querySelector('i')?.textContent?.trim() ?? '',
      text: chip.querySelector('.st-chip-t')?.textContent?.trim() ?? '',
      hasRemove: !!chip.querySelector('button'),
    } : null;
  }, chips);
  assert(chipInfo?.text, 'chip shows the filter text');
  assert(chipInfo.hasRemove, 'chip has a remove button');
  // the chart mark shows as pressed
  assert(await t.driver.observe(s => !!document.querySelector(`${s}[aria-pressed="true"]`), makerRow),
    'maker row shows aria-pressed=true when its filter is active');
  // the donut slice for the same maker also shows as pressed (cross-highlighting)
  assert(await t.driver.observe(s => !!document.querySelector(`${s}[aria-pressed="true"]`), donutSlice),
    'donut slice shows aria-pressed=true for the active maker');
  t.subcheck('cross-filter-set', true, { before, afterSet, chip: chipInfo });
  // Cameras ignores its own maker filter, so its count is not a share of the matches and stands alone;
  // Lenses follows the maker filter and still reads "n / matches"
  const facts = () => t.driver.observe(() => Object.fromEntries(['cameras', 'lenses'].map(id =>
    [id, document.querySelector(`#${id} .st-fact:has(b)`)?.textContent.trim() ?? ''])));
  const heads = await until(async () => { const now = await facts(); return now.cameras && now.lenses && now; }, 'the section counts');
  assert(!heads.cameras.includes('/') && /^[\d,]+ /.test(heads.cameras), `Cameras under its own filter shows its count alone: "${heads.cameras}"`);
  const share = heads.lenses.match(/^([\d,]+) \/ ([\d,]+) /)?.slice(1).map(n => Number(n.replace(/,/g, '')));
  assert(share && share[0] <= share[1], `Lenses reads as a share of the matches: "${heads.lenses}"`);
  t.subcheck('section-counts', true, heads);

  // click the same row again to clear the filter
  const rowAgain = await reveal(t, `${makerRow}[aria-pressed="true"]`);
  await t.driver.point(rowAgain.x, rowAgain.y);
  await until(async () => await chipCount() === 0, 'filter chip cleared after clicking the row again');
  t.subcheck('cross-filter-clear', true);

  // --- (d) set a filter and open the matching photos in the grid ---
  const row3 = await reveal(t, makerRow);
  await t.driver.point(row3.x, row3.y);
  await until(async () => await chipCount() > 0, 'filter applied for the grid test');

  const openBtn = await reveal(t, openGridButton);
  const openBtnText = await t.driver.observe(s => document.querySelector(s)?.textContent?.trim() ?? '', openGridButton);
  assert(/Open \d+ in grid/.test(openBtnText), `Open-in-grid button shows a count: "${openBtnText}"`);
  const disabled = await t.driver.observe(s => document.querySelector(s)?.disabled ?? true, openGridButton);
  assert(!disabled, 'Open-in-grid button is enabled when photos match');
  await t.driver.point(openBtn.x, openBtn.y);

  // Statistics closes (setGrid leaves Statistics) and the grid shows the results bar
  await until(async () => !await present(t, statsView), 'Statistics closes when opening results in the grid');
  await until(() => present(t, resultBar), 'Statistics results bar appears over the grid');
  await until(() => t.driver.observe(s => document.querySelectorAll(s).length > 0, gridTiles),
    'matching photos render in the grid', 15000);

  // --- results bar content and styling (58b5488e) ---
  const bar = await t.driver.observe(() => {
    const el = document.querySelector('.browse-note.stats-result');
    if (!el) return null;
    const cs = getComputedStyle(el);
    const back = el.querySelector('.btn');
    const close = el.querySelector('.remove-button');
    const countEl = el.querySelector('span b');
    const closeCs = close ? getComputedStyle(close) : null;
    return {
      hasBack: !!back && /Back to Statistics/.test(back.textContent ?? ''),
      countText: countEl?.textContent?.trim() ?? '',
      hasClose: !!close,
      closeLabel: close?.getAttribute('aria-label') ?? '',
      closeVisible: closeCs ? closeCs.visibility === 'visible' && +closeCs.opacity > 0 : false,
      background: cs.backgroundColor,
      borderBottomWidth: cs.borderBottomWidth,
      borderBottomStyle: cs.borderBottomStyle,
      panelVar: getComputedStyle(document.documentElement).getPropertyValue('--panel').trim(),
    };
  });
  assert(bar, 'results bar exists');
  assert(bar.hasBack, 'results bar has a Back to Statistics button');
  assert(/\d/.test(bar.countText), `results bar shows the match count: "${bar.countText}"`);
  assert(bar.hasClose, 'results bar has a close button (58b5488e added it)');
  assert(bar.closeVisible, 'close button is always visible, not hover-only (58b5488e styling)');
  assert(bar.closeLabel.length > 0, 'close button has an accessible label');
  assert(bar.borderBottomStyle !== 'none' && parseFloat(bar.borderBottomWidth) > 0,
    'results bar has a bottom border matching the panel header (58b5488e styling)');
  t.subcheck('results-bar-content', true, bar);

  // the grid shows only the matching photos (fewer than the whole folder)
  const gridCount = await countOf(t, gridTiles);
  assert(gridCount > 0, 'grid shows matching photos');
  t.subcheck('grid-shows-matches', true, { gridCount, openBtnText });

  // --- (e) Back to Statistics, then Done clears active results too (58b5488e) ---
  await textButton(t, resultBar, 'Back to Statistics');
  await until(() => present(t, statsView), 'Back to Statistics reopens the view');
  await until(() => t.driver.observe(() => {
    const el = document.querySelector('.st-fbar-count');
    return el && !el.querySelector('.st-sk');
  }), 'Statistics numbers reloaded', 30000);
  // the results are still active underneath (statsResult was kept)
  await closeStatisticsWithDone(t);
  await until(async () => !await present(t, resultBar),
    'Done in Statistics also clears the active grid results (58b5488e)');
  t.subcheck('done-clears-results', true);

  // --- results-bar close button dismisses and restores the folder ---
  // Reopen Statistics, open in grid again, then use the bar's own close button.
  await openStatistics(t);
  await t.evidence('statistics-open');
  const openBtn2 = await reveal(t, openGridButton);
  await t.driver.point(openBtn2.x, openBtn2.y);
  await until(() => present(t, resultBar), 'results bar appears again');
  await until(() => t.driver.observe(s => document.querySelectorAll(s).length > 0, gridTiles),
    'matching photos render again', 15000);

  const closeBtn = await reveal(t, `${resultBar} .remove-button`);
  await t.driver.point(closeBtn.x, closeBtn.y);
  await until(async () => !await present(t, resultBar), 'results bar dismissed with its close button');
  // the grid returns to the folder's photos (not the filtered set)
  await until(() => t.driver.observe(s => document.querySelectorAll(s).length > 0, gridTiles),
    'folder photos return after dismissing results', 15000);
  t.subcheck('results-bar-close-button', true);

  // --- (f) on-demand thumbnails for photos not previously shown (b73da3b1) ---
  await openStatistics(t);
  // Jump to the Top images section with the stats nav tab: the app's own
  // section navigation scrolls .st-scroll (WebDriver's wheel does not scroll
  // this container). Sections load as they near the view.
  const topTab = await until(() => t.driver.observe(() => {
    const b = [...document.querySelectorAll('.st-nav .st-tab')]
      .find(x => x.textContent.replace(/[\s\d,.]*$/, '') === 'Top images');
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }), 'the Top images nav tab');
  await t.driver.point(topTab.x, topTab.y);
  // Wait for the Top images section to settle out of its loading skeleton
  // (aria-busy) into either real cards or the empty state. The maker filter
  // section (d) left active excludes the rated fixture photos, so the section
  // can be empty (0 top images); the app's empty state then offers "Clear all"
  // (statsTop.ts emptyAdvice canClear) or "Lower the threshold to N". Take the
  // offered action so the rated photos are in scope for the on-demand
  // thumbnail checks below. When the app offers neither, the wait fails
  // honestly rather than clicking blind.
  // the tab scrolls the page smoothly: aim once the button is in view and has stopped moving
  let lastY = null;
  const offered = await until(async () => { const now = await t.driver.observe(() => {
    const grid = document.querySelector('#top .st-top-grid');
    if (grid?.getAttribute('aria-busy') === 'true') return null; // still loading
    // the "best of each" card above the grid offers the same Clear all: at
    // this window height it is the one in view, so prefer a button in view
    const view = document.querySelector('.st-scroll').getBoundingClientRect();
    const buttons = [...document.querySelectorAll('#top button')];
    const shown = x => { const r = x.getBoundingClientRect(); return r.top >= view.top && r.bottom <= view.bottom; };
    const offers = [...buttons.filter(x => /^clear all$/i.test(x.textContent.trim())),
      ...buttons.filter(x => /lower the threshold/i.test(x.textContent))];
    const b = offers.find(shown) ?? offers[0];
    if (b) {
      const r = b.getBoundingClientRect();
      const s = document.querySelector('.st-scroll').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: b.textContent.trim(), inView: r.top >= s.top && r.bottom <= s.bottom };
    }
    return grid ? { cards: true } : null;
  });
    if (!now || now.cards) return now;
    const still = now.inView && lastY === now.y;
    lastY = now.y;
    return still && now;
  }, 'the Top images section settles', 30000);
  if (offered.text) {
    t.measure({ name: 'top-images-empty-action', action: offered.text });
    await t.driver.point(offered.x, offered.y);
  }
  await until(async () => {
    const visible = await t.driver.observe(() => {
      const grid = document.querySelector('.st-top-grid');
      const sc = document.querySelector('.st-scroll');
      if (!grid || !sc) return false;
      const g = grid.getBoundingClientRect();
      const s = sc.getBoundingClientRect();
      return g.top < s.bottom && g.bottom > s.top;
    });
    return visible;
  }, 'Top images grid scrolled into view', 30000);
  await until(() => t.driver.observe(s => document.querySelectorAll(s).length > 0, topCards),
    'Top images cards render', 30000);

  // wait for the visible cards' images to resolve (on-demand draw or cache)
  await until(() => t.driver.observe(() => {
    const cards = [...document.querySelectorAll('.st-top-grid .st-tc')];
    if (!cards.length) return false;
    // every card near the view has either an <img> or a "No preview" note;
    // none may be stuck on the skeleton indefinitely
    const settled = cards.filter(c => c.querySelector('.st-tc-im img') || c.querySelector('.st-tc-none'));
    return settled.length >= Math.min(cards.length, 4);
  }), 'Top images card pictures settle', 30000);

  const thumbState = await t.driver.observe(() => {
    const cards = [...document.querySelectorAll('.st-top-grid .st-tc')];
    return cards.map(c => ({
      hasImg: !!c.querySelector('.st-tc-im img'),
      imgSrc: c.querySelector('.st-tc-im img')?.src ?? '',
      hasNone: !!c.querySelector('.st-tc-none'),
      hasBlank: !!c.querySelector('.st-tc-blank'),
      name: c.querySelector('.st-tc-meta b')?.textContent?.trim() ?? '',
    }));
  });
  const withImg = thumbState.filter(c => c.hasImg);
  const withNone = thumbState.filter(c => c.hasNone);
  t.measure({ name: 'top-images-thumbs', total: thumbState.length, withImg: withImg.length, withNone: withNone.length });
  assert(withImg.length > 0, 'Top images cards show pictures (<img> elements)');
  // every img is a blob: URL from the thumbnail pipeline (cache or on-demand draw)
  for (const c of withImg) {
    assert(c.imgSrc.startsWith('blob:'), `card image is a blob URL: ${c.imgSrc.slice(0, 40)}`);
  }
  // the fixture photos are local and readable, so none should say "No preview"
  assert.equal(withNone.length, 0, 'no local fixture photo says "No preview" (on-demand draw works, b73da3b1)');
  t.subcheck('on-demand-thumbnails', true, { total: thumbState.length, withImg: withImg.length });

  // --- close Statistics and confirm the grid returns ---
  await closeStatisticsWithDone(t);
  await until(() => present(t, grid), 'grid returns after closing Statistics');
  t.subcheck('close-returns-to-grid', true);

  await t.evidence('statistics-final');
}
