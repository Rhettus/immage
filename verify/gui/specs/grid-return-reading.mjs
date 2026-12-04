// SPDX-License-Identifier: GPL-3.0-or-later
// Back to the grid while a large folder is read again (Filmstrip.tsx
// activeIndex, currentKey): its cells are the photos the last read found,
// known by path until this read reaches them. Opening one far down gives it
// an imgid its cell does not have yet; G must still bring the grid back to
// that cell, not to the top of the folder
import assert from 'node:assert/strict';
import { copyFile, link } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Blocked } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto, dismissTour } from './smoke.mjs';

export const readingCount = 10000;
// added between the launches, named to be read first: the second read
// imports them before it reaches the photos the first read found, as a slow
// share would
export const addedCount = 20000;
export const addedName = (i) => `aa-new-${String(i + 1).padStart(5, '0')}`;
export const readingName = (i) => `zz-read-${String(i + 1).padStart(5, '0')}`;

const grid = () => {
  const root = document.querySelector('.filmstrip.grid');
  if (!root) return null;
  const r = root.getBoundingClientRect();
  const known = [...root.querySelectorAll(':scope > .thumb[data-known]')].filter((c) => {
    const b = c.getBoundingClientRect();
    return b.top >= r.top && b.bottom <= r.bottom;
  }).map((c) => { const b = c.getBoundingClientRect(); return { title: c.title, x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
  return { scrollTop: root.scrollTop, scrollHeight: root.scrollHeight, clientHeight: root.clientHeight,
           box: { x: r.x, y: r.y, width: r.width, height: r.height }, known,
           reading: document.querySelectorAll('.filmstrip .thumb.ghost').length };
};
const seen = () => {
  const root = document.querySelector('.filmstrip.grid');
  const r = root.getBoundingClientRect();
  const inView = [...root.querySelectorAll(':scope > .thumb')].filter((c) => { const b = c.getBoundingClientRect(); return b.bottom > r.top && b.top < r.bottom; });
  const active = root.querySelector(':scope > .thumb.active');
  return { first: inView[0]?.title, last: inView.at(-1)?.title, drawn: root.querySelectorAll(':scope > .thumb').length,
           active: active ? { title: active.title, top: active.getBoundingClientRect().top } : null,
           progress: document.querySelector('.activity span')?.textContent ?? null };
};
const cellOf = (title) => {
  const root = document.querySelector('.filmstrip.grid');
  const cell = root && [...root.querySelectorAll(':scope > .thumb')].find((c) => c.title === title);
  if (!cell) return null;
  const b = cell.getBoundingClientRect(), r = root.getBoundingClientRect();
  return { top: b.top, bottom: b.bottom, gridTop: r.top, gridBottom: r.bottom, known: cell.hasAttribute('data-known'),
           active: cell.classList.contains('active') };
};

export async function gridReturnReading(t) {
  await settledPhoto(t);
  // the first read, so the next launch has the folder's last read to show
  const first = Date.now();
  // unread files are ghost cells, drawn only in view: at the grid's end, the
  // last files read, they are gone once the read is done
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');
  let clear = 0;
  await until(async () => {
    const g = await t.driver.observe(grid);
    await t.driver.wheel(g.box.x + g.box.width / 2, g.box.y + g.box.height / 2, 1e6);
    await pause(1000);
    const now = await t.driver.observe(grid);
    const atEnd = now.scrollTop + now.clientHeight >= now.scrollHeight - 4;
    clear = atEnd && now.reading === 0 && now.scrollHeight > now.clientHeight * 50 ? clear + 1 : 0;
    return clear >= 3;
  }, 'the first folder read', 20 * 60 * 1000);
  t.measure({ name: 'first-read', seconds: (Date.now() - first) / 1000 });
  await pause(3000);

  const photo = await t.driver.observe(() => document.querySelector('.filmstrip .thumb[title^="zz-read-"]')?.title ?? null);
  if (!photo) throw new Blocked('no zz-read photo in the grid to find the folder by');
  await t.restart(async () => {
    const folder = t.fixtureDir;
    if (!folder) throw new Blocked('the runner gives no fixture folder to add photos to');
    // a fresh copy (a later file time, the fixture has no EXIF date) that
    // the rest link to: taken after the photos already known, they sort
    // after them rather than pushing them down as each batch is read
    const first = join(folder, addedName(0) + extname(photo));
    await pause(1100);
    await copyFile(join(folder, readingName(0) + extname(photo)), first);
    for (let i = 1; i < addedCount; i++) await link(first, join(folder, addedName(i) + extname(photo)));
  });
  // not startup(): while this read imports the new photos, the launch photo
  // does not render, and that is not what this case checks
  await until(async () => { try { return await t.driver.guard(); } catch { return false; } }, 'Immage main window', 60000);
  await dismissTour(t);
  const relaunched = Date.now();
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');
  // far down the folder, among the photos this read has not reached
  let s;
  await until(async () => (s = await t.driver.observe(grid)) && s.scrollHeight > s.clientHeight * 50, 'the grid lists the folder', 60000);
  for (let i = 0; i < 10; i++) {
    await t.driver.wheel(s.box.x + s.box.width / 2, s.box.y + s.box.height / 2, 20000);
    await pause(150);
  }
  await pause(800);
  s = await t.driver.observe(grid);
  t.measure({ name: 'grid-scrolled', secondsAfterLaunch: (Date.now() - relaunched) / 1000, scrollTop: s.scrollTop,
              knownInView: s.known.length, reading: s.reading });
  if (!s.known.length) throw new Blocked(`no last-read (known) photo in view: the read had already reached them (scrollTop ${s.scrollTop})`);
  const target = s.known[Math.floor(s.known.length / 2)];
  await t.evidence('grid-before-open');
  await t.driver.point(target.x, target.y, 2);
  await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')), 'the editor after a double-click', 15000);
  await pause(4000);
  const stillReading = await t.driver.observe(() => !!document.querySelector('.activity .bar'));
  await t.evidence('editor');

  // read straight away: the fixtures share one capture time, so as the read
  // goes on, photos read before it (sorted first on a tie) push the opened
  // one down. real folders keep a known cell's place (library.ts withKnown)
  await t.driver.keys('g');
  let back, cell;
  const samples = [];
  const since = Date.now();
  await until(async () => {
    back = await t.driver.observe(grid);
    if (!back) return false;
    cell = await t.driver.observe(cellOf, target.title);
    samples.push({ ms: Date.now() - since, scrollTop: back.scrollTop, cell, ...(await t.driver.observe(seen)) });
    return !!cell || Date.now() - since > 3000;
  }, 'back to the grid');
  t.measure({ name: 'grid-back-samples', samples });
  t.measure({ name: 'grid-back', target: target.title, stillReadingBefore: stillReading, scrollTop: back.scrollTop, reading: back.reading, cell });
  await t.evidence('grid-back');
  if (!stillReading) t.measure({ name: 'read-finished', note: 'the read finished before G; the known-cell path may not have been exercised' });
  assert(back.scrollTop > back.clientHeight * 10, `the grid is not back at the top of the folder (scrollTop ${back.scrollTop})`);
  assert(cell, `the opened photo's cell (${target.title}) is drawn`);
  assert(cell.top >= cell.gridTop - 1 && cell.bottom <= cell.gridBottom + 1,
         `the opened photo is in view (cell ${cell.top.toFixed(0)}-${cell.bottom.toFixed(0)}, grid ${cell.gridTop.toFixed(0)}-${cell.gridBottom.toFixed(0)})`);
}
