// SPDX-License-Identifier: GPL-3.0-or-later
// Back to the grid from the editor (Filmstrip.tsx): the grid scrolls to the
// photo open in the editor, not to where it was left. Open the top photo
// from the grid, step far down the folder with the arrow keys in the editor,
// then press G: the open photo's cell must be in view
import assert from 'node:assert/strict';
import { Blocked } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

export const gridReturnFixtures = Array.from({ length: 150 }, (_, i) => `return-${String(i + 1).padStart(3, '0')}`);

const STEPS = 30;

const state = () => {
  const root = document.querySelector('.filmstrip.grid');
  if (!root) return null;
  const r = root.getBoundingClientRect();
  const active = root.querySelector('.thumb.active');
  const a = active?.getBoundingClientRect();
  const cells = [...root.querySelectorAll('.thumb:not(.ghost)')].filter((c) => {
    const b = c.getBoundingClientRect();
    return b.bottom > r.top && b.top < r.bottom;
  });
  const first = cells[0]?.getBoundingClientRect();
  return { scrollTop: root.scrollTop, scrollHeight: root.scrollHeight, clientHeight: root.clientHeight,
           box: { x: r.x, y: r.y, width: r.width, height: r.height },
           active: active ? { title: active.title, top: a.top, bottom: a.bottom } : null,
           first: first ? { title: cells[0].title, x: first.x + first.width / 2, y: first.y + first.height / 2 } : null };
};
const openTitle = () => document.querySelector('.filmstrip:not(.grid) .thumb.active')?.title ?? null;

export async function gridReturn(t) {
  await settledPhoto(t);
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid .thumb:not(.ghost)[title^="return-"]')),
              'a copied photo listed in the grid', 30000);
  await pause(1500);
  let s = await t.driver.observe(state);
  if (s.scrollHeight < s.clientHeight * 3) throw new Blocked(`the grid is too short to test (${s.scrollHeight} vs view ${s.clientHeight})`);

  // to the top, then open the top left photo
  for (let i = 0; i < 20 && (await t.driver.observe(state)).scrollTop > 0; i++) {
    await t.driver.wheel(s.box.x + s.box.width / 2, s.box.y + s.box.height / 2, -5000);
    await pause(200);
  }
  await pause(600);
  s = await t.driver.observe(state);
  t.measure({ name: 'grid-top', ...s });
  assert.equal(s.scrollTop, 0, 'the grid scrolled to the top');
  assert(s.first, 'a photo at the top of the grid');
  await t.driver.point(s.first.x, s.first.y, 2);
  await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')), 'the editor after a double-click', 15000);
  await settledPhoto(t);

  // step far down the folder in the editor
  // each press waits for the strip to move on: presses while a photo opens
  // can be dropped
  for (let i = 0; i < STEPS; i++) {
    const was = await t.driver.observe(openTitle);
    await t.driver.keys('');
    await until(async () => (await t.driver.observe(openTitle)) !== was, `step ${i + 1} opens the next photo`, 10000);
  }
  await settledPhoto(t);
  const open = await t.driver.observe(openTitle);
  t.measure({ name: 'editor', open, steps: STEPS });
  await t.evidence('editor-after-steps');

  await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'back to the grid');
  await pause(1500);
  const back = await t.driver.observe(state);
  t.measure({ name: 'grid-back', ...back });
  await t.evidence('grid-back');
  assert(back.scrollTop > back.clientHeight, `the grid left the top it was opened from (scrollTop ${back.scrollTop})`);
  assert(back.active, 'the open photo\'s cell is drawn in the grid');
  if (open) assert.equal(back.active.title, open, 'the grid\'s active cell is the photo open in the editor');
  assert(back.active.top >= back.box.y - 1 && back.active.bottom <= back.box.y + back.box.height + 1,
         `the open photo is in view (cell ${back.active.top.toFixed(0)}-${back.active.bottom.toFixed(0)}, grid ${back.box.y.toFixed(0)}-${(back.box.y + back.box.height).toFixed(0)})`);

  await t.driver.keys('g');
  await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')), 'back to the editor');
}
