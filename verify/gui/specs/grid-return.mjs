// SPDX-License-Identifier: GPL-3.0-or-later
// Preserve the Library viewport and the saved pair stacking toggle across editing and restart.
import assert from 'node:assert/strict';
import { Blocked } from '../support/scenario.mjs';
import { click } from '../support/controls.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { waitSetting } from '../support/settings.mjs';
import { dismissTour, exposure, settledPhoto } from './smoke.mjs';

export const gridReturnFixtures = Array.from({ length: 150 }, (_, i) => `return-${String(i + 1).padStart(3, '0')}`);
export const gridReturnPair = 'grid-pair';

const grid = '.filmstrip.grid';
const stackButton = '.tool[aria-label="stack RAW, JPEG and DNG versions"]';
const layoutButton = '.right > .panel-head [data-library-layout]';
const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const stacking = t => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-pressed'), stackButton);
const openTitle = () => document.querySelector('.filmstrip:not(.grid) .thumb.active')?.title ?? null;

const state = () => {
  const root = document.querySelector('.filmstrip.grid');
  if (!root) return null;
  const r = root.getBoundingClientRect();
  const cells = [...root.querySelectorAll(':scope > .thumb[data-imgid]')].map(cell => {
    const b = cell.getBoundingClientRect();
    return { title: cell.title, offset: b.top - r.top, bottom: b.bottom, x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }).filter(cell => cell.bottom > r.top && cell.offset < r.height);
  return { top: root.scrollTop, max: root.scrollHeight - root.clientHeight,
    x: r.x + r.width / 2, y: r.y + r.height / 2, first: cells[0],
    visible: cells.map(cell => cell.title),
    target: cells.find(c => c.title.startsWith('return-') && c.offset >= 10 && c.bottom <= r.bottom - 10) };
};

async function enterGrid(t) {
  if (!await present(t, grid)) await t.driver.keys('g');
  await until(() => present(t, grid), 'Library grid');
}

export async function gridReturn(t) {
  await settledPhoto(t);
  await enterGrid(t);
  await until(() => present(t, `${grid} .thumb[data-imgid][title^="return-"]`), 'copied photos listed', 30000);
  await pause(1200);
  const initialStacking = await stacking(t);
  assert.match(initialStacking, /^(true|false)$/);
  for (const layout of ['grid', 'justified']) {
    if (layout === 'justified') {
      await click(t, layoutButton);
      await until(() => present(t, `${grid}.justified`), 'Justified layout');
    }
    const choice = await stacking(t) === 'true' ? 'false' : 'true';
    await click(t, stackButton);
    assert.equal(await stacking(t), choice, 'the icon toggled the stacking choice');

    const start = await t.driver.observe(state);
    if (start.max < 750) throw new Blocked(`the ${layout} layout has only ${start.max}px of scroll range`);
    const wheel = delta => t.driver.wheel(start.x, start.y, delta);
    const pair = () => t.driver.observe(stem => {
      const raw = document.querySelector(`.filmstrip.grid .thumb[data-imgid][title^="${stem}."]:not([title$=".JPG"])`);
      return raw ? { grouped: raw.classList.contains('stack-collapsed') } : null;
    }, gridReturnPair);
    await wheel(-10000);
    await pause(350);
    let badge = await pair();
    if (!badge) {
      await wheel(10000);
      await pause(350);
      badge = await pair();
      await wheel(-10000);
      await pause(350);
    }
    assert(badge, 'the RAW member of the fixture pair is rendered');
    assert.equal(badge.grouped, choice === 'true', 'the pair matches the toolbar choice');
    await t.driver.wheel(start.x, start.y, 651);
    await pause(1000);
    // the scroll and late thumbnails can still move the tiles: a double-click
    // whose two clicks land on different spots is no double-click
    let was = null;
    const before = await until(async () => {
      await pause(300);
      const now = await t.driver.observe(state);
      const still = was && now?.target && now.top === was.top && now.target.title === was.target?.title
        && Math.abs(now.target.y - was.target.y) < 1;
      was = now;
      return still && now;
    }, `the ${layout} grid settles before the double-click`);
    t.measure({ name: `${layout}-before`, choice, ...before });
    assert(before.top > 100 && before.target, 'a fully visible photo partway down the grid');

    await t.driver.point(before.target.x, before.target.y, 2);
    await until(async () => !await present(t, grid), 'the editor after double-click');
    await settledPhoto(t);
    if (layout === 'grid') {
      await exposure(t);
      for (let i = 0; i < 30; i++) {
        const was = await t.driver.observe(openTitle);
        await t.driver.keys('');
        await until(async () => (await t.driver.observe(openTitle)) !== was, `editor step ${i + 1}`, 10000);
      }
      await settledPhoto(t);
    }

    await enterGrid(t);
    await pause(1200);
    const after = await t.driver.observe(state);
    t.measure({ name: `${layout}-after`, choice: await stacking(t), ...after });
    await t.evidence(`${layout}-restored`);
    assert.equal(await stacking(t), choice, 'the stacking toggle survives returning from editing');
    assert(Math.abs(after.top - before.top) <= 1, `${layout} scroll position: ${before.top} → ${after.top}`);
    assert.equal(after.first?.title, before.first.title, 'the same first photo is visible');
  }

  const beforeEditorRestart = await t.driver.observe(state);
  assert(beforeEditorRestart.first && beforeEditorRestart.target, 'a saved grid row and a photo to reopen');
  await t.driver.point(beforeEditorRestart.target.x, beforeEditorRestart.target.y, 2);
  await settledPhoto(t);
  await waitSetting(t, 'immage.library', value => {
    const saved = JSON.parse(value ?? '{}');
    return saved.grid === false && saved.image?.endsWith(beforeEditorRestart.target.title);
  }, 'saved editor session');
  await t.restart(undefined, { restoreLibrary: true });
  await dismissTour(t);
  await settledPhoto(t);
  assert.equal(await t.driver.observe(openTitle), beforeEditorRestart.target.title);
  await enterGrid(t);
  const afterEditorRestart = await until(async () => {
    const next = await t.driver.observe(state);
    return next?.first?.title === beforeEditorRestart.first.title
      && Math.abs(next.first.offset - beforeEditorRestart.first.offset) <= 1 && next;
  }, 'the same photo and row offset after returning from the reopened editor');
  t.measure({ name: 'grid-after-editor-restart', before: beforeEditorRestart, after: afterEditorRestart });
  await t.evidence('grid-after-editor-restart');

  await click(t, stackButton);
  const beforeRestartStacking = await stacking(t);
  assert.notEqual(beforeRestartStacking, initialStacking, 'the stacking toggle changed before restart');
  await waitSetting(t, 'immage.stackPairs', value => value === (beforeRestartStacking === 'true' ? '1' : '0'), 'saved stacking choice');
  await pause(800);
  const beforeRestart = await t.driver.observe(state);
  t.measure({ name: 'grid-location-before-restart', ...beforeRestart });
  await waitSetting(t, 'immage.library.position', value => {
    const saved = JSON.parse(value ?? 'null');
    return saved?.top === beforeRestart.top && saved.photo.endsWith(beforeRestart.first.title);
  }, 'saved grid location');
  await t.restart(undefined, { restoreLibrary: true });
  await dismissTour(t);
  await until(() => present(t, `${grid}.justified`), 'Library opens in Justified');
  const afterRestart = await until(async () => {
    const next = await t.driver.observe(state);
    return next?.visible.includes(beforeRestart.first.title) && next.top > 100 && next;
  }, 'saved photo restored to the viewport after restart');
  t.measure({ name: 'grid-location-after-restart', before: beforeRestart, after: afterRestart });
  await t.evidence('grid-location-after-restart');
  const restoredPreference = await stacking(t);
  t.measure({ name: 'stacking-after-restart', initialStacking, beforeRestartStacking, restoredPreference });
  assert.equal(restoredPreference, beforeRestartStacking, 'a fresh app session remembers the toolbar stacking choice');

  // When unstacked, arrow keys in edit mode must step into the paired JPEG too.
  if (await stacking(t) === 'true') {
    await click(t, stackButton);
    assert.equal(await stacking(t), 'false', 'unstacked for edit arrow-key check');
  }
  const jpgName = `${gridReturnPair}.JPG`;
  const findNeighbor = () => t.driver.observe(targetName => {
    const root = document.querySelector('.filmstrip.grid');
    if (!root) return null;
    const r = root.getBoundingClientRect();
    const all = [...root.querySelectorAll(':scope > .thumb[data-imgid]')];
    const at = all.findIndex(el => el.title === targetName);
    if (at < 0) return null;
    for (const dir of at > 0 ? [1, -1] : [-1]) {
      const neighbor = all[at - dir];
      if (!neighbor) continue;
      const b = neighbor.getBoundingClientRect();
      if (b.top >= r.top && b.bottom <= r.bottom) {
        return { dir, neighborTitle: neighbor.title, x: b.x + b.width / 2, y: b.y + b.height / 2 };
      }
    }
    return null;
  }, jpgName);
  const gridCenter = await t.driver.observe(state);
  let neighbor = await findNeighbor();
  for (const delta of [-10000, 10000, -10000]) {
    if (neighbor) break;
    await t.driver.wheel(gridCenter.x, gridCenter.y, delta);
    await pause(400);
    neighbor = await findNeighbor();
  }
  assert(neighbor, `rendered neighbor next to ${jpgName} when unstacked`);
  await t.driver.point(neighbor.x, neighbor.y, 2);
  await until(async () => !await present(t, grid), 'editor opens on neighbor of unstacked JPEG');
  await settledPhoto(t);
  await t.driver.keys(neighbor.dir === 1 ? '\uE014' : '\uE012');
  await until(async () => (await t.driver.observe(openTitle)) === jpgName, `arrow key steps to ${jpgName} when unstacked`, 15000);
  t.measure({ name: 'unstacked-arrow-to-jpeg', from: neighbor.neighborTitle, dir: neighbor.dir, to: jpgName });
  await t.evidence('unstacked-arrow-to-jpeg');
}
