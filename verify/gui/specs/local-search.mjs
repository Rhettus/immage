// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { click } from '../support/controls.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { Blocked, choose } from '../support/scenario.mjs';
import { category, openFind } from './find.mjs';
import { dismissTour } from './smoke.mjs';

// The Find popup (FindPanel.tsx): words to search for, the Search in choice and
// the filters, applied as they change. There is no Search button: Enter in the
// text field runs the search at once.
const pop = '.find-pop';
const searchBox = `${pop} .find-text`;
const searchIn = `${pop} select[aria-label="Search in"]`;
const mode = `${pop} .find-head .segmented button`;
const folderRow = path => `.folders [data-folder-path=${JSON.stringify(path)}]`;
const ENTER = '\uE007', ESC = '\uE00C', CONTROL = '\uE009';

export async function localSearch(t) {
  const filename = t.fixture.file;
  assert(filename, 'the runner copied a fixture photo');

  await openFind(t);
  const source = await until(() => t.driver.observe(s => {
    const select = document.querySelector(s);
    return select && { value: select.value, options: [...select.options].map(o => o.textContent.trim()) };
  }, searchIn), 'Search in select');
  assert.deepEqual(source.options, ['This folder', 'All folders'], 'no Immich choice is offered without Immich configured');
  // all indexed folders, as the earlier Local photos source did
  await choose(t, searchIn, 'library');
  await until(() => t.driver.observe(s => document.querySelector(s)?.value === 'library', searchIn), 'All folders selected');

  // without the CLIP model Find has no Smart/Filename switch: it searches file names only
  const switchable = await t.driver.observe(s => !!document.querySelector(s), mode);
  if (switchable) {
    await click(t, `${mode}:nth-child(2)`);
    await until(() => t.driver.observe(s => document.querySelector(`${s}:nth-child(2)`)?.classList.contains('active'), mode),
      'Filename mode selected');
  }
  await click(t, searchBox);
  await t.driver.keys(...filename);
  await until(() => t.driver.observe((s, value) => document.querySelector(s)?.value === value, searchBox, filename),
    'sample filename entered');
  await t.driver.keys(ENTER);

  const cell = `.filmstrip.grid .thumb[data-imgid][title=${JSON.stringify(filename)}]`;
  const found = await until(() => t.driver.observe(s => {
    const e = document.querySelector(s);
    if (!e) return null;
    const id = Number(e.dataset.imgid);
    const canvas = e.querySelector('.thumb-image canvas');
    return { id, canvas: canvas && { width: canvas.width, height: canvas.height },
      stars: e.querySelectorAll('.thumb-stars button').length, rating: e.querySelectorAll('.thumb-stars button.on').length };
  }, cell).then(x => x && x.id > 0 && x.canvas?.width > 0 && x.canvas?.height > 0 ? x : null),
  `indexed local result and cached thumbnail for ${filename}`, 60000);
  assert.equal(found.stars, 5, 'the local result exposes editable rating controls');
  await t.evidence('local-search-result');
  // Find is the grid's right-hand column: the result is in the grid, with the search and
  // its words kept. The column has no Show button; it stays while the grid is shown.
  assert(!await t.driver.observe(s => !!document.querySelector(s), `${pop} .find-show`), 'Find has no Show button');

  // Set a rating on the copied fixture, then filter the search through the
  // real toolbar. The local result should survive because its saved rating is
  // at the selected threshold.
  const hover = await t.driver.observe(s => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, cell);
  await t.driver.move(hover.x, hover.y);
  if (found.rating !== 3) await click(t, `${cell} .thumb-stars button:nth-child(3)`);
  await until(() => t.driver.observe(s => document.querySelector(`${s} .thumb-stars button:nth-child(3)`)?.classList.contains('on'), cell),
    'the copied result is rated three stars');
  await openFind(t);
  await category(t, 'Rating & flags');
  await click(t, `${pop} .fe-stars button[aria-label="3 stars and up"]`);
  await until(() => t.driver.observe(() => !!document.querySelector('.find-pop .find-active')?.textContent.trim()),
    'Find shows filters on');
  const filtered = await until(() => t.driver.observe((s, value, name, modeSel) => {
    const result = document.querySelector(s);
    const input = document.querySelector(value);
    return result && input?.value === name
      ? { rating: result.querySelectorAll('.thumb-stars button.on').length, mode: document.querySelector(`${modeSel}.active`)?.textContent.trim(),
          on: [...document.querySelectorAll('.find-pop .fr-row.on .fr-title')].map(e => e.textContent.trim()) }
      : null;
  }, cell, searchBox, filename, mode), 'filename search retains its rating filter and result');
  assert.equal(filtered.rating, 3);
  if (switchable) assert.equal(filtered.mode, 'Filename');
  else assert.equal(filtered.mode ?? null, null, 'no mode switch without the CLIP model');
  assert(filtered.on.includes('Rating & flags'), `the rating filter is on in Find (${filtered.on})`);
  await t.evidence('local-search-filter');

  // Opening the copied folder returns to browsing and keeps the rating filter.
  if (!await t.driver.observe(() => document.querySelector('.folders-panel > .panel-title')?.classList.contains('open')))
    await click(t, '.folders-panel > .panel-title');
  await until(() => t.driver.observe(s => !!document.querySelector(s), folderRow(t.fixtureDir)), 'the disposable fixture folder row');
  await click(t, folderRow(t.fixtureDir));
  await until(() => t.driver.observe((result, query, scope) => {
    const rating = [...document.querySelectorAll('.find-pop .fr-row.on .fr-title')]
      .some(row => row.textContent.trim() === 'Rating & flags');
    return !!document.querySelector(result) && document.querySelector(query)?.value === ''
      && document.querySelector(scope)?.value === 'folder' && rating;
  }, cell, searchBox, searchIn), 'folder navigation clears the filename query and preserves the rating filter');
  await t.evidence('local-search-folder');
  t.measure({ name: 'local-search', filename, result: found, filtered, returnedToFolder: true });

  // Leave the fixture folder ready for subsequent Find cases.
  const clear = '.find-pop .find-clear';
  await click(t, clear);
  await until(() => t.driver.observe(s => document.querySelector(s)?.disabled, clear), 'rating filter cleared');
  if (found.rating !== 3) {
    const thumb = await t.driver.observe(s => {
      const r = document.querySelector(s)?.getBoundingClientRect();
      return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, cell);
    assert(thumb, 'the copied result remains visible after clearing the filter');
    await t.driver.move(thumb.x, thumb.y);
    await click(t, `${cell} .thumb-stars button:nth-child(${found.rating || 3})`);
    await until(() => t.driver.observe((s, rating) => document.querySelectorAll(`${s} .thumb-stars button.on`).length === rating,
      cell, found.rating), 'original rating restored');
  }

  const expectAllFolders = description => until(() => t.driver.observe((scope, result) =>
    document.querySelector(scope)?.value === 'library' && !!document.querySelector(result)
      && !document.querySelector('.find-pop .find-spin'), searchIn, cell), description, 60000);
  const title = `${pop} .panel-title-label`;
  await click(t, title);
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'false', title),
    'Find collapses');
  await click(t, title);
  await expectAllFolders('Find restores All folders after folder browsing and reopening');
  await t.evidence('local-search-scope-reopened');

  await t.restart();
  await dismissTour(t);
  await openFind(t);
  await expectAllFolders('Find restores All folders after an isolated app restart');
  await t.evidence('local-search-scope-restarted');
  t.measure({ name: 'find-scope-persistence', scope: 'library', reopened: true, restarted: true });
}

// ---- The Library Index as a Find source (f14e792e; fe8202b0, local part) ----
// Find's All folders reads the Library Index as one more source, so a photo of
// an indexed folder is found although Immage never opened that folder
// (f14e792e). A file whose header cannot be parsed is still found by name and
// is judged by its sidecar, not by the bad header (fe8202b0; the Immich merge
// half of that commit is out of scope here). The never-opened folder and its
// photos are made by libraryIndexSearchFixtures below, which the runner must
// call before launch (central integration, see the report); the folder is
// added to the index through the Folders list UI, never by seeding the
// catalog. Shared with release-0490.mjs's find-missing; if specs/library-index.mjs
// grows its own helper for the same UI flow, consolidate there.

// the never-opened folder the runner makes inside the run's fixture folder
export const INDEX_SUBFOLDER = 'index-only';

// the photos of that folder: a plain copy, and two whose headers no reader can
// parse, each judged by the valid sidecar beside it
export function indexSearchNames(ext) {
  return { good: `idxfind-good${ext}`, rated: `idxfind-rated${ext}`, unknown: `idxfind-unknown${ext}` };
}

// rating 4 and two keywords, in the darktable sidecar spelling the index reads
const RATED_SIDECAR = `<?xml version="1.0" encoding="UTF-8"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmp:Rating="4">
   <dc:subject><rdf:Bag><rdf:li>GUI Index</rdf:li><rdf:li>Sidecar Judged</rdf:li></rdf:Bag></dc:subject>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
`;

// a valid sidecar the index reads, holding no rating, keywords or GPS: what it
// does not say is unknown, not missing
const LABEL_SIDECAR = `<?xml version="1.0" encoding="UTF-8"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Label="Red"/>
 </rdf:RDF>
</x:xmpmeta>
`;

// Called by the runner before launch (central integration needed in run.mjs:
// call this when 'local-search-index' or 'find-missing' is selected). Makes a
// subfolder of the run's own fixture folder that Immage never opens: a plain
// copy, and two copies cut to their first 64 bytes with the magic zeroed (as
// the open-failure fixtures cut them), so no reader can parse their headers —
// the index's extractor refuses them as unsupported whatever the fixture's
// segment layout — each with a valid XMP sidecar beside it.
export async function libraryIndexSearchFixtures(fixtures, copiedFixture) {
  const ext = extname(copiedFixture);
  if (!/\.jpe?g$/i.test(ext)) throw new Blocked('the Library Index Find cases need a JPEG fixture (the corrupt headers are cut from a copy)');
  const dir = join(fixtures, INDEX_SUBFOLDER);
  await mkdir(dir, { recursive: true });
  const names = indexSearchNames(ext);
  await copyFile(copiedFixture, join(dir, names.good));
  const head = (await readFile(copiedFixture)).subarray(0, 64);
  head[0] = 0; head[1] = 0; // no JPEG, TIFF or ISO magic: unparseable by construction
  await writeFile(join(dir, names.rated), head);
  await writeFile(join(dir, names.rated + '.xmp'), RATED_SIDECAR);
  await writeFile(join(dir, names.unknown), head);
  await writeFile(join(dir, names.unknown + '.xmp'), LABEL_SIDECAR);
  return { dir, ...names, ext };
}

const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);

// Adds a folder to the Library Index through the Folders list UI (the plus on
// its row opens the index popover and starts the index at once) and waits for
// the row's solid indexed icon. Never opens the folder itself.
export async function indexFolderThroughUi(t, dir) {
  const row = `.folders .folder-row[data-folder-path=${JSON.stringify(dir)}]`;
  if (!await t.driver.observe(() => document.querySelector('.folders-panel > .panel-title')?.classList.contains('open')))
    await click(t, '.folders-panel > .panel-title');
  if (!await present(t, row)) {
    // the subfolders of an open folder may still be loading; only then expand
    await pause(600);
    if (!await present(t, row)) {
      const parent = dir.replace(/\/[^/]+$/, '');
      const proot = `.folders .folder-row[data-folder-path=${JSON.stringify(parent)}]`;
      await until(() => present(t, proot), `the parent folder row of ${dir}`);
      await click(t, `${proot} .twisty`);
      await until(() => present(t, row), `the row of ${dir}`, 30000);
    }
  }
  // already indexed by an earlier case in this run: nothing to do
  if (await t.driver.observe(s => !!document.querySelector(`${s} .idx-icon.indexed`), row)) return;
  const add = `${row} .idx-icon.add`;
  await until(() => present(t, add), `the add-to-Library-Index icon of ${dir}`);
  await click(t, add);
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .idx-icon.indexed.online`), row),
    `${dir} is indexed`, 120000);
  if (await present(t, '.idx-popover')) {
    await t.driver.keys(ESC);
    await until(async () => !await present(t, '.idx-popover'), 'the index popover closes');
  }
}

// Waits for a Find search to finish: past the typing debounce, then a quiet
// result set (no spinner, two equal reads). Filter and scope changes search at
// once; typed words search after a 400 ms pause.
export async function waitFindSettled(t, label = 'the Find search settles') {
  await pause(700);
  let last = null;
  await until(async () => {
    const now = await t.driver.observe(() => ({
      spin: !!document.querySelector('.find-pop .find-spin'),
      titles: [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(e => e.title).sort().join('\n'),
    }));
    if (now.spin) { last = null; return false; }
    const stable = last !== null && last === now.titles;
    last = now.titles;
    return stable;
  }, label, 60000);
}

// All folders finds a Library-Indexed folder's never-opened photos: the same
// name search finds nothing before the folder is indexed through the UI and
// the photo after it. A photo whose header cannot be parsed is found by name
// too, with its sidecar's rating on the cell.
export async function localSearchIndex(t) {
  const ext = extname(t.fixture.file);
  const names = indexSearchNames(ext);
  const dir = `${t.fixtureDir}/${INDEX_SUBFOLDER}`;
  const cell = name => `.filmstrip.grid .thumb[data-imgid][title=${JSON.stringify(name)}]`;

  await dismissTour(t);
  await openFind(t);
  await choose(t, searchIn, 'library');
  await until(() => t.driver.observe(s => document.querySelector(s)?.value === 'library', searchIn), 'All folders selected');
  // file names only: without the CLIP model Find has no Smart/Filename switch
  const switchable = await t.driver.observe(s => !!document.querySelector(s), mode);
  if (switchable) {
    await click(t, `${mode}:nth-child(2)`);
    await until(() => t.driver.observe(s => document.querySelector(`${s}:nth-child(2)`)?.classList.contains('active'), mode),
      'Filename mode selected');
  }
  const search = async text => {
    await click(t, searchBox);
    await t.driver.chord(CONTROL, 'a');
    await t.driver.keys(...text);
    await until(() => t.driver.observe((s, v) => document.querySelector(s)?.value === v, searchBox, text), 'the search words are entered');
    await t.driver.keys(ENTER);
  };

  // the search works: the opened fixture is found with All folders
  await search(t.fixture.file);
  await until(() => present(t, cell(t.fixture.file)), 'the opened fixture is found with All folders', 60000);

  // a photo of a folder Immage never opened is not found yet
  await search(names.good);
  await waitFindSettled(t, 'the search for the never-opened photo finishes');
  assert(!await present(t, cell(t.fixture.file)), 'the new search replaced the previous results');
  assert(!await present(t, cell(names.good)), 'a never-opened photo is not found before its folder is indexed');
  await t.evidence('local-search-index-before');

  // index the never-opened folder through the Folders list UI
  await indexFolderThroughUi(t, dir);
  await t.evidence('local-search-index-indexed');

  // the same search now finds the photo, with the engine's id and rating controls
  await search(names.good);
  const found = await until(() => t.driver.observe(s => {
    const e = document.querySelector(s);
    if (!e) return null;
    return { id: Number(e.dataset.imgid), stars: e.querySelectorAll('.thumb-stars button').length,
      on: e.querySelectorAll('.thumb-stars button.on').length };
  }, cell(names.good)), 'the indexed never-opened photo is found', 60000);
  assert(found.id > 0, 'the found never-opened photo has an engine id');
  assert.equal(found.stars, 5, 'the found never-opened photo exposes rating controls');
  assert.equal(found.on, 0, 'the plain copy is unrated');
  await t.evidence('local-search-index-found');

  // a photo whose header cannot be parsed is still found by name, and its
  // sidecar's rating shows on the cell without the photo being opened
  await search(names.rated);
  const rated = await until(() => t.driver.observe(s => {
    const e = document.querySelector(s);
    return e && { on: e.querySelectorAll('.thumb-stars button.on').length };
  }, cell(names.rated)), 'the corrupt-header photo is found by name', 60000);
  assert.equal(rated.on, 4, 'the sidecar rating shows on the found corrupt-header photo');
  await t.evidence('local-search-index-sidecar');

  // leave Find with no words, All folders kept as local-search leaves it
  const clear = `${pop} .find-clear`;
  await click(t, clear);
  await until(() => t.driver.observe(s => document.querySelector(s)?.disabled, clear), 'the search is cleared');
  t.measure({ name: 'local-search-index', folder: INDEX_SUBFOLDER, found: names.good, sidecarRated: names.rated });
}
