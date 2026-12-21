// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { until, pause } from '../support/webdriver.mjs';

const ROOT = '.modal-backdrop[aria-label="Culling preview"]';
const ARROW_LEFT = '', ARROW_RIGHT = '', ESCAPE = '';
const hasPreview = () => !!document.querySelector('.modal-backdrop[aria-label="Culling preview"]');
const shown = () => document.querySelector('.modal-backdrop[aria-label="Culling preview"] .culling-lightbox')?.firstElementChild?.textContent ?? null;
const pressed = label => document.querySelector(`.modal-backdrop[aria-label="Culling preview"] [aria-label="${label}"]`)?.getAttribute('aria-pressed') ?? null;

// Auto advance (library.culling.autoAdvance): after a rating, label, pick or reject key the preview moves on in the
// last arrow direction. Reads the state through the preview's own rating, reject and label controls.
export async function cullingAutoAdvance(t) {
  await until(() => t.driver.observe(() => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= 4),
    'four photos in the folder', 120000);
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');
  const cells = await t.driver.observe(() => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(e => {
    const r = e.getBoundingClientRect(); return { title: e.title, x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }));
  assert(cells.length >= 4, `at least four grid photos (${cells.length})`);
  const names = cells.map(c => c.title);
  const is = (name, i) => !!name && name.startsWith(names[i]);
  const nameAt = () => t.driver.observe(shown);
  const waitShown = (i, label) => until(async () => is(await nameAt(), i), label);
  const stays = async (i, label) => { await pause(1200); assert(is(await nameAt(), i), `${label}: the photo shown stays ${names[i]} (${await nameAt()})`); };
  const toggle = () => t.driver.observe(() => document.querySelector('.modal-backdrop[aria-label="Culling preview"] button[aria-label="Auto advance"]')?.getAttribute('aria-pressed') ?? null);
  const clickIn = async (selector) => {
    const p = await t.driver.observe(sel => { const b = document.querySelector(sel); const r = b?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, selector);
    assert(p, `${selector} is on screen`);
    await t.driver.point(p.x, p.y);
  };
  const openOn = async (i) => {
    await t.driver.point(cells[i].x, cells[i].y); // click selects the photo
    await t.driver.keys('f');
    await until(() => t.driver.observe(hasPreview), 'culling preview opens');
    await waitShown(i, `the preview opens on ${names[i]}`);
  };

  // 1. open on the first photo; the toggle is present and off
  await openOn(0);
  assert.equal(await toggle(), 'false', 'Auto advance starts off');
  await t.evidence('auto-advance-off');

  // 2. off: a rating key does not move
  await t.driver.keys('3');
  await until(() => t.driver.observe(pressed, '3 stars').then(v => v === 'true'), '3 rates the first photo');
  await stays(0, 'off');

  // 3. on: the rating moves to the next photo, and the first keeps its rating
  await clickIn(`${ROOT} button[aria-label="Auto advance"]`);
  await until(async () => (await toggle()) === 'true', 'the toggle turns on');
  await t.driver.keys('2');
  await waitShown(1, 'rating 2 advances to the second photo');
  await t.evidence('auto-advance-moved');

  // 4. backward: ArrowRight then ArrowLeft leaves the direction backward; a label key rates the second photo and moves back
  await t.driver.keys(ARROW_RIGHT);
  await waitShown(2, 'ArrowRight shows the third photo');
  await t.driver.keys(ARROW_LEFT);
  await waitShown(1, 'ArrowLeft shows the second photo');
  await t.driver.keys('6');
  await waitShown(0, 'the red label key moves backward to the first photo');
  assert.equal(await t.driver.observe(pressed, '2 stars'), 'true', 'the first photo kept its rating 2 from step 3');
  assert.equal(await t.driver.observe(pressed, '3 stars'), 'false', 'the first photo no longer shows 3 stars');

  // 5. X rejects the photo it was pressed on, forward again
  await t.driver.keys(ARROW_RIGHT);
  await waitShown(1, 'ArrowRight shows the second photo');
  assert.equal(await t.driver.observe(pressed, 'Red label'), 'true', 'the second photo has the red label');
  await t.driver.keys('x');
  await waitShown(2, 'X moves on to the third photo');
  await t.driver.keys(ARROW_LEFT);
  await waitShown(1, 'ArrowLeft returns to the second photo');
  assert.equal(await t.driver.observe(pressed, 'Reject photo'), 'true', 'the second photo is rejected');
  await t.driver.keys(ARROW_RIGHT);
  await waitShown(2, 'ArrowRight shows the third photo');

  // 6. clicking a star does not move
  await clickIn(`${ROOT} button[aria-label="1 stars"]`);
  await until(() => t.driver.observe(pressed, '1 stars').then(v => v === 'true'), 'the star click rates the third photo');
  await stays(2, 'a star click');

  // 7. the last photo: a rating key does not move
  const last = cells.length - 1;
  for (let i = 3; i <= last; i++) { await t.driver.keys(ARROW_RIGHT); await waitShown(i, `ArrowRight shows photo ${i + 1}`); }
  await t.driver.keys('4');
  await until(() => t.driver.observe(pressed, '4 stars').then(v => v === 'true'), '4 rates the last photo');
  await stays(last, 'last photo');
  await t.evidence('auto-advance-last');

  // 8. the choice is remembered when the preview is closed and opened again; turn it off at the end
  await t.driver.keys(ESCAPE);
  await until(() => t.driver.observe(() => !document.querySelector('.modal-backdrop[aria-label="Culling preview"]')), 'preview closes with Escape');
  await openOn(0);
  assert.equal(await toggle(), 'true', 'Auto advance is still on after reopening');
  await clickIn(`${ROOT} button[aria-label="Auto advance"]`);
  await until(async () => (await toggle()) === 'false', 'the toggle turns off');
  await t.driver.keys('5');
  await stays(0, 'off again');
  await t.driver.keys(ESCAPE);
  await until(() => t.driver.observe(() => !document.querySelector('.modal-backdrop[aria-label="Culling preview"]')), 'preview closes at the end');
}
