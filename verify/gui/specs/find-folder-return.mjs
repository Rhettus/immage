// SPDX-License-Identifier: GPL-3.0-or-later
// Search in "All folders" in the grid, open a folder in Folders (Search in becomes
// "This folder"), open one of its photos in the editor and press G: the grid must
// keep the browsed folder, not switch back to All folders. Reopening Find still
// restores All folders (local-search checks that).
import assert from 'node:assert/strict';
import { copyFile, mkdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { click } from '../support/controls.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { choose } from '../support/scenario.mjs';
import { openFind } from './find.mjs';
import { dismissTour, settledPhoto } from './smoke.mjs';
import { waitSetting } from '../support/settings.mjs';

const searchIn = '.find-pop select[aria-label="Search in"]';
const row = path => `.folders [data-folder-path=${JSON.stringify(path)}]`;
const SUB = { a: 'scope-a', b: 'scope-b' };
const photos = prefix => [1, 2, 3].map(n => `${prefix}-${n}`);

// two subfolders of the fixture folder holding different photos
export async function findFolderReturnFixtures(dir, fixture) {
  const ext = extname(fixture);
  for (const [key, name] of Object.entries(SUB)) {
    await mkdir(join(dir, name), { recursive: true });
    for (const p of photos(name)) await copyFile(fixture, join(dir, name, p + ext));
  }
  return { ext, folders: Object.values(SUB) };
}

const gridState = () => {
  const grid = document.querySelector('.filmstrip.grid');
  return { grid: !!grid, scope: document.querySelector('.find-pop select[aria-label="Search in"]')?.value ?? null,
    titles: grid ? [...grid.querySelectorAll('.thumb:not(.ghost)')].map(c => c.title) : [] };
};

export async function findFolderReturn(t) {
  const a = join(t.fixtureDir, SUB.a);
  await openFind(t);
  await choose(t, searchIn, 'library');
  await until(() => t.driver.observe(s => document.querySelector(s)?.value === 'library', searchIn), 'All folders selected');
  // the all-folders grid only lists indexed photos, and the subfolders are not read yet: record it
  const all = await t.driver.observe(gridState);
  assert.equal(all.scope, 'library', 'Search in is All folders before browsing');
  t.measure({ name: 'all-folders', titles: all.titles });
  await t.evidence('find-folder-return-all');

  // choose subfolder a in Folders: Search in becomes This folder
  if (!await t.driver.observe(() => document.querySelector('.folders-panel > .panel-title')?.classList.contains('open')))
    await click(t, '.folders-panel > .panel-title');
  await until(() => t.driver.observe(s => !!document.querySelector(s), row(t.fixtureDir)), 'fixture folder row');
  if (!await t.driver.observe(s => !!document.querySelector(s), row(a))) await click(t, `${row(t.fixtureDir)} .twisty`);
  await until(() => t.driver.observe(s => !!document.querySelector(s), row(a)), 'subfolder row');
  await click(t, row(a));
  const inFolder = s => s.grid && s.scope === 'folder' && s.titles.length > 0
    && s.titles.every(x => x.startsWith(SUB.a));
  const browsed = await until(() => t.driver.observe(gridState).then(s => inFolder(s) ? s : null),
    'folder browsing: This folder, only the chosen folder\'s photos', 30000);
  t.measure({ name: 'browsed', titles: browsed.titles });
  await t.evidence('find-folder-return-folder');

  // open a photo of that folder in the editor
  const cell = `.filmstrip.grid .thumb[title^=${JSON.stringify(SUB.a)}]`;
  const at = await t.driver.observe(s => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, cell);
  await t.driver.point(at.x, at.y, 2);
  await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')), 'the editor after a double-click', 15000);
  await settledPhoto(t);

  // back to the grid: still the browsed folder
  await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid .thumb:not(.ghost)')), 'back to the grid', 30000);
  await pause(2000);
  const back = await t.driver.observe(gridState);
  t.measure({ name: 'grid-back', ...back });
  await t.evidence('find-folder-return-back');
  assert.equal(back.scope, 'folder', 'Search in stays This folder after returning to the grid');
  assert(back.titles.length > 0 && back.titles.every(x => x.startsWith(SUB.a)),
    `the grid shows only the chosen folder's photos (${back.titles})`);
  assert(!back.titles.some(x => x.startsWith(SUB.b)), 'no photo of the other folder');

  // Close from Edit with a broader Find preference still saved, as on macOS.
  await t.driver.keys('g');
  await settledPhoto(t);
  await waitSetting(t, 'immage.library', value => {
    const saved = JSON.parse(value ?? '{}');
    return saved.current === a && saved.grid === false && saved.searching === false;
  }, 'saved editor session in the browsed folder');
  await t.restart(undefined, { restoreLibrary: true });
  await dismissTour(t);
  await settledPhoto(t);
  await t.driver.keys('g');
  const restored = await until(() => t.driver.observe(gridState).then(s => inFolder(s) ? s : null),
    'leaving the restored editor returns to the browsed folder', 30000);
  t.measure({ name: 'grid-after-editor-restart', ...restored });
  await t.evidence('find-folder-return-restarted');
}
