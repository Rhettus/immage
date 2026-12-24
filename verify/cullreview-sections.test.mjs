// SPDX-License-Identifier: GPL-3.0-or-later
// Auto Cull's By set sections (To review, Reviewed, No look-alikes) in the real grid: a finished run starts at the first set
// to review, the three headers stay in view while the grid scrolls, a reviewed set moves to its section, and what the
// keyboard reaches is never left under a docked header. Drives app/harness/cullreview.html?compact=1 with Playwright in
// headless Chrome; skips when Playwright, Chrome or app/node_modules is missing. IMMAGE_SHOTS=dir keeps screenshots.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('../app/', import.meta.url));
const VITE = join(APP, 'node_modules/.bin/vite');
const PORT = 14660 + (process.pid % 50);
// Playwright is not a dependency of the app: use a copy beside it, else the global one
function playwright() {
  let global = null;
  try { global = `${execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()}/`; } catch { /* no npm */ }
  for (const base of [import.meta.url, global]) {
    if (!base) continue;
    try { return createRequire(base)('playwright').chromium; } catch { /* next */ }
  }
  return null;
}
const chromium = playwright();
const skip = !chromium ? 'playwright is not installed' : !existsSync(VITE) ? 'app/node_modules is missing' : false;
let server, browser;

before(async () => {
  if (skip) return;
  server = spawn(VITE, ['--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: APP, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/harness/cullreview.html`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.kill(); });

async function load(query = '') {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.goto(`http://127.0.0.1:${PORT}/harness/cullreview.html?size=large&width=1440&height=900&compact=1${query}`);
  await page.waitForSelector('.filmstrip.arranged', { timeout: 20000 });
  await settle(page);
  return page;
}
const settle = (page) => page.waitForTimeout(250);
const shot = (page, name) => process.env.IMMAGE_SHOTS ? page.screenshot({ path: join(process.env.IMMAGE_SHOTS, `${name}.png`) }) : null;
// each section header's place against the grid's own box, and the first card in the grid
const look = (page) => page.evaluate(() => {
  const f = document.querySelector('.filmstrip'), box = f.getBoundingClientRect();
  return { top: f.scrollTop, height: box.height, max: f.scrollHeight - f.clientHeight, first: document.querySelector('.cg-card')?.dataset.dropSet,
    heads: [...document.querySelectorAll('.cg-section')].map((h) => { const r = h.getBoundingClientRect();
      return { id: h.dataset.section, text: h.innerText.replace(/\s+/g, ' ').trim(), top: Math.round(r.top - box.top), bottom: Math.round(r.bottom - box.top) }; }) };
});
const inView = (s) => { for (const h of s.heads) assert.ok(h.top >= -1 && h.bottom <= s.height + 1, `${h.id} is in view: ${JSON.stringify(h)} of ${s.height}`); };

test('a finished run starts at the first set to review, wherever the grid had followed the run', { skip }, async () => {
  const page = await load('&run=1');
  await page.evaluate(() => { const f = document.querySelector('.filmstrip'); f.scrollTop = f.scrollHeight * 0.6; });
  await settle(page);
  assert.ok((await look(page)).top > 300, 'the grid was scrolled down during the run');
  await page.evaluate(() => window.__run.settle());
  await page.waitForSelector('.cg-section'); await settle(page);
  const s = await look(page);
  assert.equal(s.top, 0);
  assert.deepEqual(s.heads.map((h) => h.id), ['todo', 'done', 'singles']);
  assert.equal(s.first, await page.evaluate(() => String([...window.__h.state().numbers].find(([, n]) => n === 1)[0])));
  inView(s);
  assert.deepEqual(page.errors, []);
  await shot(page, 'start'); await page.close();
});

test('the three headers stay in view at every scroll position, and do not cover each other', { skip }, async () => {
  const page = await load();
  for (const at of [0, 0.3, 0.7, 1]) {
    await page.evaluate((k) => { const f = document.querySelector('.filmstrip'); f.scrollTop = (f.scrollHeight - f.clientHeight) * k; }, at);
    await settle(page);
    const s = await look(page);
    inView(s);
    for (let k = 1; k < s.heads.length; k++) assert.ok(s.heads[k].top >= s.heads[k - 1].bottom - 1, JSON.stringify(s.heads));
  }
  await shot(page, 'end'); await page.close();
});

test('a set marked reviewed moves to Reviewed, and Confirm opens the next one clear of the docked headers', { skip }, async () => {
  const page = await load();
  const before = await look(page), n = Number(/\d+/.exec(before.heads[0].text)[0]);
  assert.match(before.heads[1].text, /Sets you mark reviewed move here/);
  await page.locator('.cg-card .cg-dot').first().click(); await settle(page);
  let s = await look(page);
  assert.notEqual(s.first, before.first);
  assert.equal(Number(/\d+/.exec(s.heads[0].text)[0]), n - 1);
  assert.match(s.heads[1].text, /Reviewed 1 set/);
  await page.locator('.cg-card-image').first().click(); await settle(page);
  for (let k = 0; k < 8; k++) { await page.locator('.cg-drawer-head .cg-reviewed').click(); await settle(page); }
  s = await look(page);
  assert.match(s.heads[1].text, /Reviewed 9 sets/);
  const drawer = await page.evaluate(() => { const f = document.querySelector('.filmstrip').getBoundingClientRect(), r = document.querySelector('.cg-drawer-head').getBoundingClientRect(); return { top: r.top - f.top, bottom: r.bottom - f.top }; });
  assert.ok(drawer.top >= 40 && drawer.bottom <= s.height - 84, JSON.stringify(drawer));
  await shot(page, 'partway');
  // Reviewed opens and folds; its sets are there and To review's are still above
  await page.locator('[data-band="sec:done"]').click(); await settle(page);
  await page.evaluate(() => { const f = document.querySelector('.filmstrip'); f.scrollTop = f.scrollHeight; }); await settle(page);
  assert.ok(await page.locator('.cg-dot.on').count() > 0);
  await shot(page, 'reviewed-open');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the arrow keys never leave a card under a docked header', { skip }, async () => {
  const page = await load();
  await page.locator('.cg-card-image').first().focus();
  for (const key of [...Array(9).fill('ArrowDown'), ...Array(9).fill('ArrowUp')]) {
    await page.keyboard.press(key); await page.waitForTimeout(120);
    const r = await page.evaluate(() => { const f = document.querySelector('.filmstrip').getBoundingClientRect(), a = document.activeElement.closest('.cg-card'); if (!a) return null; const b = a.getBoundingClientRect(); return { top: b.top - f.top, bottom: b.bottom - f.top, h: f.height }; });
    if (r) assert.ok(r.top >= 40 && r.bottom <= r.h - 84, `${key} ${JSON.stringify(r)}`);
  }
  await page.close();
});

test('sections follow Focus mode: opening one folds the others and shows its photos; Alt keeps them open', { skip }, async () => {
  const page = await load();
  await page.locator('.cg-card .cg-dot').first().click(); await settle(page);
  const open = () => page.evaluate(() => [...document.querySelectorAll('.cg-section-main[aria-expanded="true"]')].map((b) => b.dataset.band));
  await page.evaluate(() => { document.querySelector('.filmstrip').scrollTop = 1500; }); await settle(page);
  for (const id of ['done', 'singles', 'todo']) {
    await page.locator(`[data-band="sec:${id}"]`).click(); await settle(page);
    assert.deepEqual(await open(), [`sec:${id}`]);
    const s = await look(page);
    inView(s);
    assert.ok(s.heads.find((h) => h.id === id).top < 140, `${id} is at the top: ${JSON.stringify(s.heads)}`);
    await shot(page, `focus-${id}`);
  }
  // Alt: To review stays open, and the opened section, docked at the bottom until then, comes to the top
  await page.locator('[data-band="sec:singles"]').click({ modifiers: ['Alt'] }); await settle(page);
  assert.deepEqual(await open(), ['sec:todo', 'sec:singles']);
  const s = await look(page), head = s.heads.find((h) => h.id === 'singles');
  inView(s);
  assert.ok(head.top < 140 || s.top >= s.max - 1, JSON.stringify({ head, top: s.top, max: s.max }));
  // folding a section from deep inside it goes back to its header
  await page.locator('[data-band="sec:todo"]').click(); await settle(page);
  await page.locator('[data-band="sec:todo"]').click(); await settle(page);
  await page.evaluate(() => { document.querySelector('.filmstrip').scrollTop = 1500; }); await settle(page);
  await page.locator('[data-band="sec:todo"]').click(); await settle(page);
  assert.ok((await look(page)).top <= 12);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('with every section folded the headers stay, and open again', { skip }, async () => {
  const page = await load();
  await page.locator('.cg-card .cg-dot').first().click(); await settle(page);
  await page.locator('[data-band="sec:todo"]').click(); await settle(page);
  let s = await look(page);
  assert.deepEqual(s.heads.map((h) => h.id), ['todo', 'done', 'singles']);
  assert.equal(await page.locator('.cg-card').count(), 0);
  assert.equal(await page.locator('.grid-empty').count(), 0);
  inView(s);
  await shot(page, 'all-folded');
  await page.locator('[data-band="sec:todo"]').click(); await settle(page);
  assert.ok(await page.locator('.cg-card').count() > 0);
  s = await look(page);
  inView(s);
  // the grid still follows the scroll after the photos came back
  await page.evaluate(() => { const f = document.querySelector('.filmstrip'); f.scrollTop = f.scrollHeight / 2; }); await settle(page);
  assert.ok(await page.evaluate(() => { const f = document.querySelector('.filmstrip').getBoundingClientRect();
    return [...document.querySelectorAll('.cg-card')].some((c) => { const r = c.getBoundingClientRect(); return r.bottom > f.top + 60 && r.top < f.bottom - 100; }); }));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('folding away the open set\'s section closes it: Ctrl+Enter confirms nothing', { skip }, async () => {
  const page = await load();
  // an empty Reviewed section has nothing to open
  await page.locator('.cg-card .cg-dot').first().click(); await settle(page);
  await page.locator('.cg-card-image').first().click(); await settle(page);
  const at = () => page.evaluate(() => [window.__h.state().open, window.__h.state().plan.session.reviewedCount]);
  const [open, reviewed] = await at();
  assert.notEqual(open, null);
  await page.locator('[data-band="sec:done"]').click(); await settle(page);
  await page.keyboard.press('Control+Enter'); await settle(page);
  assert.deepEqual(await at(), [null, reviewed]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the selection bar and the toast cover neither the photos above the bar nor the docked headers', { skip }, async () => {
  const page = await load('&open=3');
  await page.locator('.cg-card .cg-dot').first().click(); await settle(page);
  await page.evaluate(() => { const ids = [...document.querySelectorAll('.filmstrip .thumb[data-imgid]')].slice(0, 3).map((e) => Number(e.dataset.imgid)); window.__h.select(ids); });
  await settle(page);
  const box = (sel) => page.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
  const bar = await box('.cg-selbar'), toast = await box('.cg-toast'), grid = await box('.filmstrip.arranged');
  assert.ok(bar.top >= grid.bottom, `the bar is under the grid: ${JSON.stringify({ bar, grid })}`);
  for (const id of ['done', 'singles']) {
    const h = await box(`.cg-section[data-section="${id}"]`);
    assert.ok(h.bottom <= bar.top && (toast.bottom <= h.top || toast.top >= h.bottom), `${id}: ${JSON.stringify({ h, toast, bar })}`);
  }
  await shot(page, 'bar-and-toast');
  assert.deepEqual(page.errors, []);
  await page.close();
});
