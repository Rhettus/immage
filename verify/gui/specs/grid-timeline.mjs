// SPDX-License-Identifier: GPL-3.0-or-later
// The timeline at the Library grid's edge: its header button, the date under the pointer, a jump, the
// arrow keys, the photos turned newest first, both layouts and the choice after a restart.
import assert from 'node:assert/strict';
import { click } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';
import { waitSetting } from '../support/settings.mjs';
import { dismissTour } from './smoke.mjs';

// enough copies for the grid to scroll. they have no capture time, so the
// file's stands in: four photos in each of three years, then 48 over four days,
// where the years alone would leave most of the timeline blank
export const timelineDate = i => i < 12
  ? new Date(2023 + Math.floor(i / 4), (i % 4) * 3 + 1, 5, 10)
  : new Date(2026, 11, 10 + Math.floor((i - 12) / 12), 8 + (i - 12) % 12, 15);
export const timelineFixtures = Array.from({ length: 60 }, (_, i) => `timeline-${String(i + 1).padStart(2, '0')}`);
const button = '.right > .panel-head .library-timeline';
const strip = '.grid-timeline';
const grid = '.filmstrip.grid';
const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const state = t => t.driver.observe(() => {
  const root = document.querySelector('.filmstrip.grid'), line = document.querySelector('.grid-timeline');
  const b = document.querySelector('.right > .panel-head .library-timeline');
  const box = e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
  return { top: root.scrollTop, max: root.scrollHeight - root.clientHeight, grid: box(root), line: line && box(line),
    now: line?.getAttribute('aria-valuetext'), dots: document.querySelectorAll('.grid-timeline-dot').length,
    pressed: b.getAttribute('aria-pressed'), disabled: b.disabled, title: b.title };
});

export async function gridTimeline(t) {
  await dismissTour(t);
  if (!await present(t, grid)) await click(t, '.rail .library-toggle');
  await until(() => t.driver.observe(s => document.querySelectorAll(s).length > 0 &&
    document.querySelector('.filmstrip.grid').scrollHeight > document.querySelector('.filmstrip.grid').clientHeight, `${grid} .thumb[data-imgid]`), 'a grid that scrolls', 60000);
  assert(await t.driver.observe(s => document.querySelector(s)?.nextElementSibling?.matches('.library-stats'), button), 'the button stands beside Statistics');
  assert(!await present(t, strip), 'no timeline until it is turned on');

  const first = () => t.driver.observe(() => document.querySelector('.filmstrip.grid .thumb[data-imgid]')?.title);
  const oldest = await first();
  await click(t, button);
  await until(() => present(t, `${strip} .grid-timeline-now`), 'the timeline');
  await until(async () => /^timeline-60/.test(await first()), 'the grid turns round, its last photo first');
  await waitSetting(t, 'immage.library.timeline', v => v === '1', 'timeline choice saved');
  const on = await state(t);
  assert.equal(on.pressed, 'true');
  assert(on.line.left >= on.grid.right - 1, 'the timeline is beside the photos, not over them');
  assert(on.dots > 0 && on.now, 'the timeline names the dates of the photos');
  const marks = await t.driver.observe(() => {
    const strip = document.querySelector('.grid-timeline').getBoundingClientRect();
    return { height: strip.height, labels: [...document.querySelectorAll('.grid-timeline-label')]
      .map(e => { const r = e.getBoundingClientRect(); return { text: e.textContent, y: (r.top + r.bottom) / 2 - strip.top }; })
      .sort((a, b) => a.y - b.y) };
  });
  const ys = [0, ...marks.labels.map(l => l.y), marks.height];
  assert(Math.max(...ys.slice(1).map((y, k) => y - ys[k])) < marks.height / 5, `no long stretch is blank: ${JSON.stringify(marks)}`);
  assert(marks.labels.some(l => l.text === '2024') && marks.labels.some(l => /Dec 1\d/.test(l.text)), `years and days: ${JSON.stringify(marks)}`);
  await t.evidence('grid-timeline');

  // a press in the middle of the strip scrolls to the middle of the photos
  await click(t, strip);
  await until(async () => { const s = await state(t); return Math.abs(s.top / s.max - 0.5) < 0.05; }, 'a click jumps to its place');
  assert(await present(t, `${strip} .grid-timeline-tag`), 'the date shows under the pointer');
  await t.evidence('grid-timeline-jump');

  // its keys scroll the grid and leave the grid's selection alone
  const active = () => t.driver.observe(() => document.querySelector('.filmstrip.grid .thumb.active')?.dataset.imgid ?? null);
  const before = await active();
  await t.driver.keys('\uE010');
  await until(async () => { const s = await state(t); return s.max - s.top < 2; }, 'End goes to the last photo');
  await t.driver.keys('\uE011');
  await until(async () => (await state(t)).top === 0, 'Home goes to the first photo');
  assert.equal(await active(), before, 'the open photo stays');

  await click(t, '.right > .panel-head [data-library-layout]');
  await until(() => present(t, `${grid}.justified.timed`), 'the timeline beside Justified rows');
  assert(await present(t, `${strip} .grid-timeline-dot`));
  await t.evidence('grid-timeline-justified');
  await click(t, '.right > .panel-head [data-library-layout]');
  await until(async () => !await present(t, `${grid}.justified`), 'Grid layout again');

  await t.restart();
  await dismissTour(t);
  if (!await present(t, grid)) await click(t, '.rail .library-toggle');
  await until(() => present(t, `${strip} .grid-timeline-now`), 'the timeline after a restart', 60000);
  await click(t, button);
  await until(async () => !await present(t, strip), 'the timeline is hidden');
  await until(async () => await first() === oldest, 'the oldest photo is first again');
  await waitSetting(t, 'immage.library.timeline', v => v === '0', 'hidden choice saved');
}
