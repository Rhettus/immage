// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// 0.49.0 features without a case of their own: Heal's Show overlay switch and
// O key (b7626da), export file-name token completion (1d1a85c), keyword
// removal across a selection (ef6ccd0) with dismissed recent keywords kept out
// of autocomplete (c14322c), and Find's missing-information, GPS and
// orientation filters (27b7902, 8c26730). find-missing also covers the local
// parts of f14e792e and fe8202b0: Find over the Library Index, and a file
// whose header cannot be parsed judged by its sidecar (the Immich merge half
// of fe8202b0 is out of scope). The cases run in English, which the
// isolated profile defaults to.
import assert from 'node:assert/strict';
import { extname } from 'node:path';
import { click, openTool, reveal, inspect } from '../support/controls.mjs';
import { Blocked, choose, textButton } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { dismissTour, settledPhoto } from './smoke.mjs';
import { category, openFind } from './find.mjs';
import { INDEX_SUBFOLDER, indexFolderThroughUi, indexSearchNames, waitFindSettled } from './local-search.mjs';

const ENTER = '', ESC = '', DOWN = '', BACKSPACE = '', CONTROL = '';
const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const appears = (t, selector, timeout) => until(() => present(t, selector), `appears: ${selector}`, timeout);
const disappears = (t, selector) => until(async () => !await present(t, selector), `disappears: ${selector}`);
const count = (t, selector) => t.driver.observe(s => document.querySelectorAll(s).length, selector);

// ---- Heal: Show overlay and O ---------------------------------------------

const spotCount = () => {
  const m = /\((\d+)\)/.exec(document.querySelector('.heal-actions button:nth-child(2)')?.textContent ?? '');
  return m ? +m[1] : 0;
};
const CLEAR = '.heal-actions button:nth-child(2)';
// the Show overlay switch, by its label (fields.heal.showOverlay)
const overlaySwitch = () => [...document.querySelectorAll('label.toggle')]
  .find(l => l.querySelector('span')?.textContent.trim() === 'Show overlay (O)')?.querySelector('input');
// what the overlay draws: coverage tint pixels, round-spot outlines, the selected spot's group
const drawn = () => {
  let tint = 0;
  for (const c of document.querySelectorAll('canvas.mask-tint')) {
    if (!c.width || !c.height) continue;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i]) tint++;
  }
  const s = [...document.querySelectorAll('label.toggle')]
    .find(l => l.querySelector('span')?.textContent.trim() === 'Show overlay (O)')?.querySelector('input');
  return { tint, targets: document.querySelectorAll('svg.spot-svg .spot-target').length,
    selected: !!document.querySelector('svg.spot-svg .spot-sel'), on: s?.checked ?? null };
};

async function healCanvas(t) {
  return until(async () => {
    const c = await t.driver.observe(inspect, 'svg.spot-svg');
    if (!c) throw Error('Heal overlay is not mounted');
    const { left, right, top, bottom } = c.clip;
    return c.hit && right - left > 100 && bottom - top > 100 && { x: (left + right) / 2, y: (top + bottom) / 2, w: right - left };
  }, 'visible Heal overlay', 15000);
}

// Show overlay on: a spot's coverage tint and yellow outline show and stay
// after painting; off (switch or O) hides them without changing the photo;
// O brings them back; the choice survives a restart. Shift+O stays with the
// Fill color range (range-hover covers it).
export async function healOverlay(t) {
  await openTool(t, 'heal');
  await textButton(t, '.heal-show', 'Always');
  if (await t.driver.observe(spotCount)) { await click(t, CLEAR); await until(async () => !await t.driver.observe(spotCount), 'spots cleared'); }
  if (await t.driver.observe(overlaySwitch) === null) throw Error('no Show overlay switch in Heal');
  if (!(await t.driver.observe(drawn)).on) {
    await t.driver.keys('o');
    await until(async () => (await t.driver.observe(drawn)).on, 'Show overlay on before the spot');
  }
  const canvas = await healCanvas(t);
  await t.driver.point(canvas.x, canvas.y);
  await until(async () => await t.driver.observe(spotCount) === 1, 'one heal spot');
  const photo = (await settledPhoto(t)).hash;
  const on = await until(async () => { const d = await t.driver.observe(drawn); return d.tint > 0 && d.targets > 0 && d; },
    'the spot\'s tint and outline show after painting', 15000);
  t.measure({ name: 'heal-overlay-on', ...on });
  await t.evidence('heal-overlay-on');

  // the switch hides the tint and outline; the photo is unchanged. Reveal it
  // through real wheel input: preceding range cases can leave the panel scrolled.
  await click(t, '.heal-show + label.toggle input.switch');
  const off = await until(async () => { const d = await t.driver.observe(drawn); return !d.on && d.tint === 0 && d.targets === 0 && d; },
    'Show overlay off hides the tint and outline', 15000);
  assert.equal(await t.driver.observe(spotCount), 1, 'hiding the overlay keeps the spot');
  assert.equal((await settledPhoto(t)).hash, photo, 'the overlay does not change the rendered photo');
  t.measure({ name: 'heal-overlay-off', ...off });
  await t.evidence('heal-overlay-off');

  // the choice is remembered across a restart
  await t.restart();
  await dismissTour(t);
  await settledPhoto(t);
  await openTool(t, 'heal');
  await until(async () => (await t.driver.observe(drawn)).on === false, 'Show overlay stays off after a restart', 15000);

  // O turns it back on
  await t.driver.keys('o');
  await until(async () => { const d = await t.driver.observe(drawn); return d.on && d.tint > 0 && d.targets > 0; },
    'O shows the tint and outline again', 15000);
  await t.evidence('heal-overlay-key');

  await click(t, CLEAR);
  await until(async () => !await t.driver.observe(spotCount), 'spots cleared');
}

// ---- Export: file-name token completion -------------------------------------

const EXPORT = '.modal.export';
const PATTERN = `${EXPORT} .export-filename-pattern input[role="combobox"]`;
const LIST = `${EXPORT} .export-token-suggestions`;
const options = t => t.driver.observe(s => [...document.querySelectorAll(`${s} [role="option"]`)]
  .map(o => ({ token: o.querySelector('code')?.textContent, selected: o.getAttribute('aria-selected') === 'true' })), LIST);
const patternValue = t => t.driver.observe(s => document.querySelector(s)?.value ?? null, PATTERN);

async function clearPattern(t) {
  await click(t, PATTERN);
  await t.driver.chord(CONTROL, 'a');
  await t.driver.keys(BACKSPACE);
  await until(async () => await patternValue(t) === '', 'the pattern is empty');
}

// `{` lists every token; typing filters; arrows move, Enter inserts a closed
// token; a click inserts too; Escape closes the list and not the dialog
export async function exportTokens(t) {
  await settledPhoto(t);
  await click(t, 'button[data-tour="export"]');
  await appears(t, EXPORT);
  const sec = `${EXPORT} [data-export-section="name"]`;
  if (!await t.driver.observe(s => document.querySelector(s)?.classList.contains('open'), sec)) await click(t, `${sec} > .export-section-head`);
  const naming = `${EXPORT} select[data-export-field="naming"]`;
  await appears(t, naming);
  const before = { naming: await t.driver.observe(s => document.querySelector(s).value, naming) };
  try {
    if (before.naming !== 'template') await choose(t, naming, 'template');
    await appears(t, PATTERN);
    before.template = await patternValue(t);
    await clearPattern(t);

    await t.driver.keys(...'shot-{');
    await appears(t, LIST);
    const all = await options(t);
    assert.equal(all.length, 15, `\`{\` lists every photo-info token (${all.length})`);
    assert.equal(all[0].selected, true, 'the first token is active');
    assert.equal(await t.driver.observe(s => document.querySelector(s).getAttribute('aria-expanded'), PATTERN), 'true');
    await t.evidence('export-tokens-all', EXPORT);

    await t.driver.keys(...'da');
    await until(async () => JSON.stringify((await options(t)).map(o => o.token)) === '["{datecaptured}","{day}"]', 'typing filters to date tokens');
    await t.driver.keys(DOWN);
    await until(async () => (await options(t)).find(o => o.selected)?.token === '{day}', 'ArrowDown moves to {day}');
    await t.driver.keys(ENTER);
    await until(async () => await patternValue(t) === 'shot-{day}', 'Enter inserts a closed {day}');
    await disappears(t, LIST);
    assert(await present(t, EXPORT), 'Enter in the list does not export or close the dialog');

    // a click on a suggestion inserts it at the caret
    await t.driver.keys(...'_{ca');
    await until(async () => (await options(t)).some(o => o.token === '{camera}'), 'typing filters to camera tokens');
    const camera = await t.driver.observe(s => {
      const r = [...document.querySelectorAll(`${s} [role="option"]`)].find(o => o.querySelector('code')?.textContent === '{camera}')?.getBoundingClientRect();
      return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, LIST);
    await t.driver.point(camera.x, camera.y);
    await until(async () => await patternValue(t) === 'shot-{day}_{camera}', 'a click inserts {camera}');
    await t.evidence('export-tokens-inserted', EXPORT);

    // Escape closes only the list; a fragment with no match lists nothing
    await t.driver.keys('{');
    await appears(t, LIST);
    await t.driver.keys(ESC);
    await disappears(t, LIST);
    assert(await present(t, EXPORT), 'Escape in the list leaves the export dialog open');
    await t.driver.keys(...'zz');
    await pause(300);
    assert(!await present(t, LIST), 'an unknown fragment lists no tokens');
    t.measure({ name: 'export-tokens', tokens: all.length, final: await patternValue(t) });
  } finally {
    if (before.template !== undefined) {
      await clearPattern(t);
      if (before.template) await t.driver.keys(...before.template);
      await t.driver.keys(ESC).catch(() => {});
    }
    if (before.naming && before.naming !== 'template') await choose(t, naming, before.naming).catch(() => {});
    if (await present(t, EXPORT)) await textButton(t, `${EXPORT} .modal-foot`, 'Cancel');
    await disappears(t, EXPORT);
  }
}

// ---- Keywords: remove across a selection; dismissed suggestions -------------

export const KEYWORD_FIXTURES = ['kwsel-a', 'kwsel-b'];
const SHARED = 'GUI Sel > Shared', KEPT = 'GUI Sel > Kept';
const grid = '.filmstrip.grid';
const tile = (scope, stem) => `${scope} .thumb[data-imgid][title^="${stem}."]`;
const editor = '.panel.keywording';
const kwDialog = '[data-grid-keywords-dialog]';
const chip = (scope, title) => `${scope} .kw-chip[title="${title}"]`;
const suggestions = t => t.driver.observe(s => [...document.querySelectorAll(`${s} .kw-suggest li > span:first-child`)].map(e => e.textContent.trim()), editor);
const selectedStems = t => t.driver.observe(() => [...document.querySelectorAll('.filmstrip .thumb[data-imgid]')]
  .filter(e => e.matches('.active, .selected')).map(e => e.title.replace(/\.[^.]+$/, '')));

async function editorInput(t) {
  const input = `${editor} .kw-add input`;
  if (!await present(t, `${editor} .panel-title.open`)) {
    // leaving the grid moves the panels: a click before they rest misses it
    let last;
    await until(async () => {
      const top = await t.driver.observe(s => document.querySelector(s)?.getBoundingClientRect().top, `${editor} .panel-title`);
      const still = top !== undefined && top === last;
      last = top;
      if (!still) await pause(150);
      return still;
    }, 'the Keywording card stays in place');
    await click(t, `${editor} .panel-title`);
  }
  await appears(t, input);
  await click(t, input);
  return input;
}
async function clearDraft(t, input) {
  await t.driver.chord(CONTROL, 'a');
  await t.driver.keys(BACKSPACE);
  await until(() => t.driver.observe(s => document.querySelector(s)?.value === '', input), 'the keyword box is empty');
}
async function chipsOf(t, stem) {
  await click(t, tile('.filmstrip', stem));
  await until(async () => (await selectedStems(t)).includes(stem), `${stem} is the open photo`);
  await appears(t, `${editor} .kw-chips`);
  await pause(300);
  return t.driver.observe(s => [...document.querySelectorAll(`${s} .kw-chip`)].map(e => e.title), editor);
}

export async function keywordSelection(t) {
  if (!await present(t, grid)) await t.driver.keys('g');
  for (const stem of KEYWORD_FIXTURES) await appears(t, tile(grid, stem), 120000);

  // both photos get two keywords from the grid dialog
  await click(t, tile(grid, 'kwsel-a'));
  const b = await reveal(t, tile(grid, 'kwsel-b'));
  await t.driver.modifiedPoint(CONTROL, b.x, b.y);
  await until(async () => (await selectedStems(t)).filter(s => KEYWORD_FIXTURES.includes(s)).length === 2, 'both fixtures selected');
  await t.driver.keys('k');
  await appears(t, `${kwDialog} .kw-add input`);
  await click(t, `${kwDialog} .kw-add input`);
  await t.driver.keys(...`${SHARED}, ${KEPT}`, ENTER);
  await appears(t, chip(kwDialog, SHARED));
  await appears(t, chip(kwDialog, KEPT));
  await click(t, `${kwDialog} button[aria-label="Close (F / Esc)"]`);
  await disappears(t, kwDialog);

  // in the editor with both still selected, the Keywording card's × removes
  // the keyword from both photos
  await t.driver.keys('g');
  await appears(t, `${editor} .panel-title`);
  await until(async () => (await selectedStems(t)).length > 0, 'a photo is open');
  const sel = await selectedStems(t);
  for (const stem of KEYWORD_FIXTURES) if (!sel.includes(stem)) {
    const c = await reveal(t, tile('.filmstrip', stem));
    await t.driver.modifiedPoint(CONTROL, c.x, c.y);
  }
  try {
    await until(async () => { const now = await selectedStems(t); return KEYWORD_FIXTURES.every(s => now.includes(s)); }, 'both fixtures still selected');
  } catch { throw new Blocked('could not keep both fixtures selected in the editor'); }
  await editorInput(t);
  await appears(t, chip(editor, SHARED));
  await click(t, `${chip(editor, SHARED)} button`);
  await disappears(t, chip(editor, SHARED));
  await t.evidence('keyword-selection-removed');
  for (const stem of KEYWORD_FIXTURES) {
    const chips = await chipsOf(t, stem);
    assert(!chips.includes(SHARED), `${stem} lost ${SHARED}: ${chips}`);
    assert(chips.includes(KEPT), `${stem} keeps ${KEPT}: ${chips}`);
  }

  // autocomplete offers the removed keyword, until it is dismissed from Recent
  const input = await editorInput(t);
  await t.driver.keys(...'Sha');
  await until(async () => (await suggestions(t)).includes('Shared'), 'Shared is suggested before it is dismissed');
  await clearDraft(t, input);
  const dismiss = `${editor} .kw-recent-remove[aria-label^="Remove ${SHARED} from recent keywords"]`;
  await click(t, dismiss);
  await disappears(t, dismiss);
  await click(t, input);
  await t.driver.keys(...'Sha');
  await until(() => t.driver.observe(s => document.querySelector(s)?.value === 'Sha', input), 'the fragment is typed');
  await pause(500);
  assert.deepEqual(await suggestions(t), [], 'a dismissed recent keyword is not suggested');
  await t.evidence('keyword-dismissed-suggestion');

  // entering it in full restores it to Recent and to suggestions
  await clearDraft(t, input);
  await t.driver.keys(...SHARED, ENTER);
  await appears(t, chip(editor, SHARED));
  await appears(t, `${editor} .kw-recent-keyword[title="${SHARED}"]`);
  await click(t, `${chip(editor, SHARED)} button`);
  await disappears(t, chip(editor, SHARED));
  await click(t, input);
  await t.driver.keys(...'Sha');
  await until(async () => (await suggestions(t)).includes('Shared'), 'Shared is suggested again after it is entered');
  await clearDraft(t, input);
  // leave the box (Escape discards and blurs) so later keys reach the app,
  // and return to the grid the case started in
  await t.driver.keys(ESC);
  await until(() => t.driver.observe(s => document.activeElement !== document.querySelector(s), input), 'the keyword box loses focus');
  await t.driver.keys('g');
  await appears(t, grid);
}

// ---- Find: missing information, GPS and orientation -------------------------

const pop = '.find-pop';
const cells = '.filmstrip .thumb[data-imgid]';
const ids = t => t.driver.observe(s => [...document.querySelectorAll(s)].map(e => e.dataset.imgid), cells);
const rowOn = (t, name) => t.driver.observe(n => [...document.querySelectorAll('.find-pop .fr-row.on')]
  .some(r => r.querySelector('.fr-title')?.textContent.trim() === n), name);
async function removeRow(t, name, all) {
  await click(t, `${pop} .fr-x[aria-label="Remove ${name}"]`);
  await until(async () => !await rowOn(t, name), `${name} off`);
  await until(async () => await count(t, cells) === all, 'the grid is whole again', 30000);
}
async function segment(t, group, label) {
  // the row's editor opens and scrolls into view: wait until the button stops moving
  let last;
  const at = await until(async () => {
    const r = await t.driver.observe((g, l) => {
      const b = [...document.querySelectorAll(`.find-pop [role="group"][aria-label="${g}"] button`)].find(e => e.textContent.trim() === l);
      const r = b?.getBoundingClientRect();
      return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, group, label);
    const still = r && last && r.x === last.x && r.y === last.y;
    last = r; return still && r;
  }, `${group}: ${label}`);
  // WebKitWebDriver occasionally drops a click. The app marks the active
  // segment aria-pressed, so verify the click CHANGED the segment's state and
  // re-click once with fresh coordinates only when nothing changed. Compare
  // against the previous state, not against pressed: the spec also
  // deliberately deactivates toggle segments (Orientation), and expecting
  // pressed there would re-click a deliberate toggle-off back on.
  const pressed = () => t.driver.observe((g, l) => {
    const b = [...document.querySelectorAll(`.find-pop [role="group"][aria-label="${g}"] button`)].find(e => e.textContent.trim() === l);
    return b?.getAttribute('aria-pressed') === 'true';
  }, group, label);
  const was = await pressed();
  await t.driver.point(at.x, at.y);
  if (!await until(async () => (await pressed()) !== was, `${group}: ${label} toggles`, 3000).catch(() => false)) {
    const again = await t.driver.observe((g, l) => {
      const b = [...document.querySelectorAll(`.find-pop [role="group"][aria-label="${g}"] button`)].find(e => e.textContent.trim() === l);
      const r = b?.getBoundingClientRect();
      return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, group, label);
    await t.driver.point(again.x, again.y);
    await until(async () => (await pressed()) !== was, `${group}: ${label} toggles (retried)`, 5000);
  }
}

// Unrated keeps photos without stars; No keywords drops a keyworded one;
// GPS With and Without split the folder; Landscape and Portrait cover it.
// Needs three or more photos (the find-NN copies).
export async function findMissing(t) {
  // an earlier case may leave the grid's keyword dialog open over the tiles
  if (await present(t, kwDialog)) {
    await click(t, `${kwDialog} button[aria-label="Close (F / Esc)"]`);
    await disappears(t, kwDialog);
  }
  if (!await present(t, grid)) await click(t, '.rail .library-toggle');
  await until(() => t.driver.observe(s => document.querySelectorAll(s).length >= 3, cells), 'three photos in the folder', 120000);
  const all = await count(t, cells);
  const [first, second] = await ids(t);

  // rate the first, keyword the second
  const rated = `${grid} .thumb[data-imgid="${first}"]`;
  const c = await reveal(t, rated);
  await t.driver.move(c.x, c.y);
  await click(t, `${rated} .thumb-stars button:nth-child(2)`);
  await until(() => t.driver.observe(s => document.querySelector(`${s} .thumb-stars button:nth-child(2)`)?.classList.contains('on'), rated), 'first photo rated');
  await click(t, `${grid} .thumb[data-imgid="${second}"]`);
  await t.driver.keys('k');
  await appears(t, `${kwDialog} .kw-add input`);
  await click(t, `${kwDialog} .kw-add input`);
  await t.driver.keys(...'GUI Find > Tagged', ENTER);
  await appears(t, chip(kwDialog, 'GUI Find > Tagged'));
  await click(t, `${kwDialog} button[aria-label="Close (F / Esc)"]`);
  await disappears(t, kwDialog);
  const starred = await t.driver.observe(s => [...document.querySelectorAll(s)]
    .filter(e => e.querySelector('.thumb-stars button.on')).map(e => e.dataset.imgid), cells);

  await openFind(t);
  await category(t, 'Rating & flags');
  await click(t, `${pop} .fe-unrated`);
  await until(async () => await rowOn(t, 'Rating & flags'), 'Unrated turns the row on');
  await until(async () => await count(t, cells) === all - starred.length, `Unrated keeps the ${all - starred.length} photos without stars`, 30000);
  assert(!(await ids(t)).some(id => starred.includes(id)), 'no rated photo is listed');
  assert.equal(await t.driver.observe(() => [...document.querySelectorAll('.find-pop .fr-row.on')]
    .find(r => r.querySelector('.fr-title')?.textContent.trim() === 'Rating & flags')?.querySelector('.fr-sum')?.textContent.trim()), 'Unrated');
  await t.evidence('find-unrated');
  await removeRow(t, 'Rating & flags', all);

  await category(t, 'Keywording');
  await click(t, `${pop} .fe-missing input`);
  await until(async () => !(await ids(t)).includes(second), 'No keywords drops the keyworded photo', 30000);
  // earlier cases may have keyworded other copies: only the count is known
  const untagged = await count(t, cells);
  assert(untagged > 0 && untagged < all, `No keywords keeps some photos and drops some (${untagged} of ${all})`);
  await t.evidence('find-no-keywords');
  await removeRow(t, 'Keywording', all);

  // GPS: With and Without split the folder between them
  await category(t, 'GPS coordinates');
  await segment(t, 'GPS coordinates', 'With GPS');
  await until(async () => await rowOn(t, 'GPS coordinates'), 'With GPS turns the row on');
  await pause(1500);
  const withGps = await count(t, cells);
  await segment(t, 'GPS coordinates', 'Without GPS');
  await pause(1500);
  const withoutGps = await count(t, cells);
  assert.equal(withGps + withoutGps, all, `With (${withGps}) and Without GPS (${withoutGps}) cover the folder`);
  await removeRow(t, 'GPS coordinates', all);

  // orientation: Landscape and Portrait split a folder of non-square photos
  await category(t, 'Image dimensions');
  await segment(t, 'Orientation', 'Landscape');
  await until(async () => await rowOn(t, 'Image dimensions'), 'Landscape turns the row on');
  await pause(1500);
  const landscape = await count(t, cells);
  await segment(t, 'Orientation', 'Landscape');
  await segment(t, 'Orientation', 'Portrait');
  await pause(1500);
  const portrait = await count(t, cells);
  assert(landscape + portrait <= all && landscape + portrait >= all - 1, `Landscape (${landscape}) and Portrait (${portrait}) cover the folder`);
  t.measure({ name: 'find-missing', all, starred: starred.length, withGps, withoutGps, landscape, portrait });
  await removeRow(t, 'Image dimensions', all);

  // ---- The Library Index judges a file whose header cannot be parsed ----
  // (f14e792e and the local part of fe8202b0; the Immich merge half of
  // fe8202b0 is out of scope). The runner makes a never-opened subfolder of
  // the fixture folder (libraryIndexSearchFixtures in local-search.mjs, called
  // from run.mjs before launch): a plain copy and two copies whose headers no
  // reader can parse, each with a valid sidecar. This section indexes that
  // folder through the Folders list UI and searches All folders, which reads
  // the Library Index (f14e792e); a corrupt header is judged by its sidecar
  // and matches no filter for something missing (fe8202b0).
  {
    const ext = extname(t.fixture.file);
    const names = indexSearchNames(ext);
    const dir = `${t.fixtureDir}/${INDEX_SUBFOLDER}`;
    const cell = name => `.filmstrip.grid .thumb[data-imgid][title=${JSON.stringify(name)}]`;
    const findScope = `${pop} select[aria-label="Search in"]`;
    // only VISIBLE cells count as listed: the selector matches any .filmstrip
    // thumb, and a hidden strip or a stale hidden grid must not read as results
    const titles = () => t.driver.observe(s => [...document.querySelectorAll(s)]
      .filter(e => e.offsetParent !== null).map(e => e.title), cells);
    // the photos rated and keyworded above, by name (the grid still browses)
    const ratedTitle = await t.driver.observe(s => document.querySelector(s)?.title ?? null, rated);
    const taggedTitle = await t.driver.observe(s => document.querySelector(s)?.title ?? null, `${grid} .thumb[data-imgid="${second}"]`);

    await indexFolderThroughUi(t, dir);

    // All folders reads the index: the never-opened photos are listed, the
    // corrupt-header ones judged by their sidecars
    await openFind(t);
    await choose(t, findScope, 'library');
    const baseline = await until(async () => {
      const now = await titles();
      return [names.good, names.rated, names.unknown].every(n => now.includes(n)) ? now : null;
    }, 'All folders lists the indexed never-opened photos', 60000);
    const baselineCount = baseline.length;
    // the sidecars judge without the photos being opened: rating and label show
    const marks = await t.driver.observe((ratedSel, unknownSel) => ({
      stars: document.querySelector(ratedSel)?.querySelectorAll('.thumb-stars button.on').length ?? -1,
      label: !!document.querySelector(unknownSel)?.querySelector('.labels .dot'),
    }), cell(names.rated), cell(names.unknown));
    assert.equal(marks.stars, 4, 'the sidecar rating shows on the never-opened corrupt-header photo');
    assert(marks.label, 'the sidecar label shows on the corrupt-header photo');
    await t.evidence('find-index-sidecar-marks');

    // a filter's search: the result set changes, then settles
    const changed = async (from, label) => {
      await until(async () => {
        const now = (await titles()).join('\n');
        return now !== from; // not the list itself: an empty one is falsy and would never count
      }, `${label} changes the results`, 60000);
      await waitFindSettled(t, label);
      return titles();
    };
    const restored = async label => until(async () => {
      const now = await titles();
      return now.length === baselineCount && [names.good, names.rated, names.unknown].every(n => now.includes(n)) ? now : null;
    }, `${label} restores the whole result set`, 60000);
    const removeFindRow = async name => {
      await click(t, `${pop} .fr-x[aria-label="Remove ${name}"]`);
      await until(async () => !await rowOn(t, name), `${name} off`);
      await restored(name);
    };
    const before = async () => (await titles()).join('\n');

    // Unrated: the sidecar's rating judges the corrupt-header photo rated, and
    // a photo whose metadata is unknown is not called unrated (fe8202b0)
    await category(t, 'Rating & flags');
    let from = await before();
    await click(t, `${pop} .fe-unrated`);
    await until(async () => await rowOn(t, 'Rating & flags'), 'Unrated turns the row on');
    let now = await changed(from, 'Unrated');
    assert(now.includes(names.good), 'the plain never-opened copy is listed as unrated');
    assert(!now.includes(names.rated), 'the sidecar rating keeps the corrupt-header photo out of Unrated');
    assert(!now.includes(names.unknown), 'a header that cannot be read is not judged unrated');
    if (ratedTitle) assert(!now.includes(ratedTitle), 'the photo rated above is out of Unrated');
    assert.equal(await t.driver.observe(() => [...document.querySelectorAll('.find-pop .fr-row.on')]
      .find(r => r.querySelector('.fr-title')?.textContent.trim() === 'Rating & flags')?.querySelector('.fr-sum')?.textContent.trim()), 'Unrated');
    await t.evidence('find-index-unrated');
    await removeFindRow('Rating & flags');

    // No keywords: the sidecar's keywords judge, and unknown is not keywordless
    await category(t, 'Keywording');
    from = await before();
    await click(t, `${pop} .fe-missing input`);
    await until(async () => await rowOn(t, 'Keywording'), 'No keywords turns the row on');
    now = await changed(from, 'No keywords');
    assert(now.includes(names.good), 'the plain never-opened copy is listed as keywordless');
    assert(!now.includes(names.rated), 'the sidecar keywords keep the corrupt-header photo out of No keywords');
    assert(!now.includes(names.unknown), 'a header that cannot be read is not judged keywordless');
    if (taggedTitle) assert(!now.includes(taggedTitle), 'the photo keyworded above is out of No keywords');
    await t.evidence('find-index-no-keywords');
    await removeFindRow('Keywording');

    // GPS: the index reads no GPS from a sidecar, so a header that cannot be
    // read leaves GPS unknown, not missing (fe8202b0)
    await category(t, 'GPS coordinates');
    from = await before();
    await segment(t, 'GPS coordinates', 'Without GPS');
    await until(async () => await rowOn(t, 'GPS coordinates'), 'Without GPS turns the row on');
    now = await changed(from, 'Without GPS');
    // the runner's own JPEG has a readable header with no GPS in it: known to have none, so listed here
    if (t.fixture.file.endsWith('stairs-to-mountain.jpg')) {
      await until(async () => (await titles()).includes(names.good), 'Without GPS lists the indexed copy that has none', 20000);
      now = await titles();
    }
    assert(!now.includes(names.rated), 'no GPS is not asserted of a photo whose header cannot be read');
    assert(!now.includes(names.unknown), 'no GPS is not asserted of a photo whose header cannot be read');
    const goodWithout = now.includes(names.good);
    await t.evidence('find-index-without-gps');
    from = await before();
    await segment(t, 'GPS coordinates', 'With GPS');
    now = await changed(from, 'With GPS');
    assert(!now.includes(names.rated), 'the corrupt-header photo has no known GPS either way');
    assert(!now.includes(names.unknown), 'the corrupt-header photo has no known GPS either way');
    const goodWith = now.includes(names.good);
    assert.notEqual(goodWith, goodWithout, 'With and Without GPS split the never-opened copy by its known GPS');
    await t.evidence('find-index-with-gps');
    await removeFindRow('GPS coordinates');

    // the sidecar judges positively too: its rating satisfies a stars filter
    await category(t, 'Rating & flags');
    from = await before();
    await click(t, `${pop} .fe-stars button[aria-label="3 stars and up"]`);
    await until(async () => await rowOn(t, 'Rating & flags'), 'the stars filter turns the row on');
    now = await changed(from, '3 stars and up');
    assert(now.includes(names.rated), 'the sidecar rating satisfies the stars filter although the header cannot be read');
    assert(!now.includes(names.good), 'the unrated copy is out of the stars filter');
    assert(!now.includes(names.unknown), 'an unknown rating does not satisfy the stars filter');
    assert.equal(await t.driver.observe(s => document.querySelector(s)?.querySelectorAll('.thumb-stars button.on').length ?? -1, cell(names.rated)),
      4, 'the cell shows the sidecar rating');
    await t.evidence('find-index-sidecar-rating');
    await removeFindRow('Rating & flags');

    // leave Find as the case found it: no filters, This folder, the grid browsing
    const clear = `${pop} .find-clear`;
    if (!await t.driver.observe(s => document.querySelector(s)?.disabled, clear)) {
      await click(t, clear);
      await until(() => t.driver.observe(s => document.querySelector(s)?.disabled, clear), 'Find is cleared');
    }
    await choose(t, findScope, 'folder');
    await until(async () => await count(t, cells) === all, 'the folder grid is back', 60000);
    t.measure({ name: 'find-index-sidecar', baseline: baselineCount, goodWithout, goodWith });
  }
}
