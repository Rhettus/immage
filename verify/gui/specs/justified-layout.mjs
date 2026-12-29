// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { Blocked } from '../support/scenario.mjs';
import { click } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';
import { waitSetting } from '../support/settings.mjs';
import { dismissTour } from './smoke.mjs';

export const justifiedFixtures = Array.from({ length: 12 }, (_, i) => `justified-${String(i + 1).padStart(2, '0')}`);
const grid = '.filmstrip.grid';
const copiedTiles = `${grid} .thumb[data-imgid][title^="justified-"]`;
const layoutButton = '.right > .panel-head [data-library-layout]';
const mode = t => t.driver.observe(s => document.querySelector(s)?.dataset.libraryLayout, layoutButton);
const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);

async function enterGrid(t) {
  if (!await present(t, grid)) await click(t, '.rail .library-toggle');
  await until(() => present(t, grid), 'Library grid');
}

const geometry = () => {
  const root = document.querySelector('.filmstrip.grid.justified');
  if (!root) return null;
  const tiles = [...root.querySelectorAll('.thumb[data-imgid]')];
  const rows = new Map();
  for (const tile of tiles) {
    const r = tile.getBoundingClientRect();
    const key = Math.round(r.top);
    const row = rows.get(key) ?? [];
    row.push({ id: tile.dataset.imgid, left: r.left, right: r.right, width: r.width });
    rows.set(key, row);
  }
  const style = getComputedStyle(root);
  const bounds = root.getBoundingClientRect();
  return { count: tiles.length, selected: tiles.filter(e => e.matches('.active, .selected') && e.title.startsWith('justified-')).length,
    width: root.clientWidth, left: bounds.left + root.clientLeft + parseFloat(style.paddingLeft),
    right: bounds.left + root.clientLeft + root.clientWidth - parseFloat(style.paddingRight),
    rows: [...rows.values()].map(row => row.sort((a, b) => a.left - b.left)) };
};

export async function justifiedLayout(t) {
  await dismissTour(t);
  await enterGrid(t);
  await until(() => present(t, `${grid} .thumb[title^="justified-"]`), 'copied photos in the Library grid', 30000);
  await until(() => t.driver.observe((s, count) => document.querySelectorAll(s).length === count, copiedTiles, justifiedFixtures.length),
    'all copied photos loaded', 30000);

  assert.equal(await mode(t), 'grid');
  const placement = await t.driver.observe(s => {
    const button = document.querySelector(s);
    const timeline = button?.nextElementSibling;
    const stats = timeline?.nextElementSibling;
    const pin = button?.parentElement?.querySelector('.pin');
    return {
      statsBetweenLayoutAndPin: timeline?.matches('button.library-timeline') && stats?.matches('button.library-stats') && (!pin || stats.nextElementSibling === pin),
      statsButtons: document.querySelectorAll('.library-stats').length,
      statsOnRail: !!document.querySelector('.rail .stats-toggle'),
      tooltip: button?.title,
    };
  }, layoutButton);
  assert(placement.statsBetweenLayoutAndPin, 'the timeline and Statistics follow the layout toggle and precede the pin');
  assert.equal(placement.statsButtons, 1, 'the Library header owns the Statistics button');
  assert(!placement.statsOnRail, 'Statistics has no rail button');
  assert(placement.tooltip, 'layout toggle has a tooltip');
  await t.driver.chord('\uE009', 'a');
  const beforeCount = await t.driver.observe(s => [...document.querySelectorAll(s)].filter(e => e.matches('.active, .selected')).length, copiedTiles);
  assert.equal(beforeCount, justifiedFixtures.length, 'all photos selected before switching');

  await click(t, layoutButton);
  await until(() => present(t, '.filmstrip.grid.justified'), 'Justified rows');
  await until(() => t.driver.observe((s, count) => document.querySelectorAll(s).length === count,
    copiedTiles, justifiedFixtures.length), 'all copied photos visible after layout switch');
  assert.equal(await mode(t), 'justified');

  const measured = await t.driver.observe(geometry);
  t.measure({ name: 'justified-rows', ...measured });
  assert.equal(measured.count, justifiedFixtures.length + 1, 'all copied photos are rendered in the justified viewport');
  assert.equal(measured.selected, justifiedFixtures.length, 'selection is preserved when changing layout');
  const completeRows = measured.rows.slice(0, -1).filter(row => row.length > 1);
  if (!completeRows.length) throw new Blocked('fixture or viewport did not fit multiple photos in a completed row');
  for (const [index, row] of completeRows.entries()) {
    assert(Math.abs(row[0].left - measured.left) < 3, `row ${index + 1} starts at the row margin`);
    assert(Math.abs(row.at(-1).right - measured.right) < 4, `row ${index + 1} fills the available width`);
  }
  await t.evidence('justified-layout');

  const activePhoto = () => document.querySelector('.filmstrip.grid.justified .thumb.active')?.dataset.imgid;
  await t.driver.keys(''); // Home
  const first = measured.rows[0][0];
  await until(async () => await t.driver.observe(activePhoto) === first.id, 'Home selects the first photo');
  const center = tile => tile.left + tile.width / 2;
  const next = measured.rows[1].reduce((best, tile) =>
    Math.abs(center(tile) - center(first)) < Math.abs(center(best) - center(first)) ? tile : best);
  await t.driver.keys(''); // Arrow Down
  await until(async () => await t.driver.observe(activePhoto) === next.id, 'Down selects the closest photo in the next row');

  await click(t, layoutButton);
  await until(async () => await mode(t) === 'grid' && !await present(t, '.filmstrip.grid.justified'), 'toggle back to Grid');
  await waitSetting(t, 'immage.library.layout', value => value === 'grid', 'Grid preference saved');
  await click(t, layoutButton);
  await until(() => present(t, '.filmstrip.grid.justified'), 'toggle to Justified again');
  await waitSetting(t, 'immage.library.layout', value => value === 'justified', 'Justified preference saved');
  await t.restart();
  await dismissTour(t);
  await enterGrid(t);
  await until(() => present(t, '.filmstrip.grid.justified'), 'Justified layout restored after restart');
  assert.equal(await mode(t), 'justified');
  await t.evidence('justified-layout-restored');
}
