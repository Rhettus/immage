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
  // No look-alikes open alone and scrolled down: the headings before it stack above it, and one opens at a click
  await page.locator('[data-band="sec:singles"]').click({ modifiers: ['Alt'] }); await settle(page);
  await page.evaluate(() => { document.querySelector('.filmstrip').scrollTop = 1500; }); await settle(page);
  const s = await look(page);
  inView(s);
  for (let k = 1; k < s.heads.length; k++) assert.ok(s.heads[k].top >= s.heads[k - 1].bottom - 1, JSON.stringify(s.heads));
  await shot(page, 'end');
  await page.locator('[data-band="sec:todo"]').click(); await settle(page);
  assert.deepEqual(await sectionsOpen(page), ['sec:todo', 'sec:singles']);
  assert.ok((await look(page)).top < 12);
  await page.close();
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

test('Alt opens a section alone and shows its photos; a click leaves the others open', { skip }, async () => {
  const page = await load();
  await page.locator('.cg-card .cg-dot').first().click(); await settle(page);
  const open = () => page.evaluate(() => [...document.querySelectorAll('.cg-section-main[aria-expanded="true"]')].map((b) => b.dataset.band));
  await page.evaluate(() => { document.querySelector('.filmstrip').scrollTop = 1500; }); await settle(page);
  for (const id of ['done', 'singles', 'todo']) {
    await page.locator(`[data-band="sec:${id}"]`).click({ modifiers: ['Alt'] }); await settle(page);
    assert.deepEqual(await open(), [`sec:${id}`]);
    const s = await look(page);
    inView(s);
    assert.ok(s.heads.find((h) => h.id === id).top < 140, `${id} is at the top: ${JSON.stringify(s.heads)}`);
    await shot(page, `alone-${id}`);
  }
  // a click: To review stays open, and the opened section, docked at the bottom until then, comes to the top
  await page.locator('[data-band="sec:singles"]').click(); await settle(page);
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
  await page.locator('[data-band="sec:todo"]').click(); await settle(page);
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

// #168: with one section open, a photo still reaches a set in another. The drag starts deep in No look-alikes
const sectionsOpen = (page) => page.evaluate(() => [...document.querySelectorAll('.cg-section-main[aria-expanded="true"]')].map((b) => b.dataset.band));
async function dragFromSingles(page) {
  await page.locator('[data-band="sec:singles"]').click({ modifiers: ['Alt'] }); await settle(page);
  await page.evaluate(() => { document.querySelector('.filmstrip').scrollTop = 1500; }); await settle(page);
  const from = await page.evaluate(() => {
    const f = document.querySelector('.filmstrip').getBoundingClientRect();
    const cell = [...document.querySelectorAll('.filmstrip .thumb')].map((c) => c.getBoundingClientRect())
      .find((r) => r.top > f.top + 200 && r.bottom < f.bottom - 80);
    return { x: cell.x + cell.width / 2, y: cell.y + cell.height / 2 };
  });
  const start = (await look(page)).top;
  await page.mouse.move(from.x, from.y); await page.mouse.down();
  await page.mouse.move(from.x + 20, from.y - 20, { steps: 3 }); await settle(page);
  return start;
}
const overHead = async (page, id) => {
  const b = await page.locator(`[data-section="${id}"]`).boundingBox();
  await page.mouse.move(b.x + 300, b.y + b.height / 2, { steps: 5 });
};
const history = (page) => page.evaluate(() => window.__h.state().history.entries.length);

test('a photo held over a folded section opens it, drops on a set there, and the grid goes back to where the drag began', { skip }, async () => {
  const page = await load();
  const start = await dragFromSingles(page);
  // the three headings are stacked at the top, none over another
  const s = await look(page);
  for (let k = 1; k < 3; k++) assert.ok(s.heads[k].top >= s.heads[k - 1].bottom - 1, JSON.stringify(s.heads));
  // passing over the heading opens nothing; holding does, beside the section the photo came from
  await overHead(page, 'todo'); await page.waitForTimeout(150);
  assert.deepEqual(await sectionsOpen(page), ['sec:singles']);
  assert.ok(await page.locator('.cg-section.springing').count() === 1);
  await shot(page, 'spring-wait');
  await page.waitForTimeout(700);
  assert.deepEqual(await sectionsOpen(page), ['sec:todo', 'sec:singles']);
  assert.ok((await look(page)).top < 20, 'the sets are in view');
  const card = page.locator('.cg-card').nth(1), set = Number(await card.getAttribute('data-drop-set'));
  const size = () => page.evaluate((g) => [...window.__h.state().decisions.values()].filter((d) => d.group === g).length, set);
  const had = await size(), b = await card.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 }); await settle(page);
  assert.ok(await card.evaluate((e) => e.classList.contains('drop-over')), 'the set is marked');
  await shot(page, 'spring-open');
  await page.mouse.up(); await page.waitForTimeout(600);
  assert.equal(await size(), had + 1);
  assert.equal(await history(page), 1);
  assert.deepEqual(await sectionsOpen(page), ['sec:singles']);
  const end = (await look(page)).top;
  assert.ok(Math.abs(end - start) < 260, `back where the drag began: ${start}, ${end}`);
  await shot(page, 'spring-back');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('Escape and a release on nothing fold the opened section again and move no photo', { skip }, async () => {
  const page = await load();
  for (const how of ['escape', 'still', 'miss']) {
    if (how !== 'escape') { await page.locator('[data-band="sec:todo"]').click(); await settle(page); }
    const start = await dragFromSingles(page);
    await overHead(page, 'todo'); await page.waitForTimeout(700);
    assert.deepEqual(await sectionsOpen(page), ['sec:todo', 'sec:singles'], how);
    if (how === 'escape') await page.keyboard.press('Escape');
    if (how === 'miss') { const f = await page.locator('.filmstrip').boundingBox(); await page.mouse.move(f.x + f.width / 2, f.y + 22, { steps: 4 }); }
    await page.mouse.up(); await page.waitForTimeout(400);
    assert.deepEqual(await sectionsOpen(page), ['sec:singles'], how);
    assert.ok(Math.abs((await look(page)).top - start) < 2, `${how}: ${start}, ${(await look(page)).top}`);
    assert.equal(await history(page), 0, how);
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('from To review, a drag scrolls down above the docked headings, and opens Reviewed where nothing drops until the pointer moves', { skip }, async () => {
  const page = await load();
  await page.locator('.cg-card .cg-dot').first().click(); await settle(page);
  const f = await page.locator('.filmstrip').boundingBox(), c = await page.locator('.cg-card-image').first().boundingBox();
  await page.mouse.move(c.x + 60, c.y + 60); await page.mouse.down();
  await page.mouse.move(c.x + 90, c.y + 90, { steps: 3 });
  await page.mouse.move(f.x + 400, f.y + f.height - 110, { steps: 4 });
  await page.waitForTimeout(500);
  const down = (await look(page)).top;
  assert.ok(down > 60, `scrolled: ${down}`);
  // over the folded heading the grid holds still, then the section opens
  await overHead(page, 'done'); const held = (await look(page)).top;
  await page.waitForTimeout(250);
  assert.ok(Math.abs((await look(page)).top - held) < 2);
  await page.waitForTimeout(600);
  assert.deepEqual(await sectionsOpen(page), ['sec:todo', 'sec:done']);
  await page.mouse.up(); await page.waitForTimeout(400);
  assert.equal(await history(page), 1, 'only the review mark');
  assert.equal(await page.locator('[role="dialog"]').count(), 0);
  assert.deepEqual(await sectionsOpen(page), ['sec:todo']);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('select all after a filter hid the cursor\'s photo keeps the open set open and selects its photos, wherever the set is', { skip }, async () => {
  for (const nth of [0, 3]) {
    const page = await load();
    await page.locator('.cg-card-image').nth(nth).click(); await settle(page);
    const open = await page.evaluate(() => window.__h.state().open);
    await page.locator('.cull-bar [data-chip="rejected"]').click(); await settle(page);
    // every photo, with a cursor that is none of them: what the app has once the filter hid its photo
    await page.evaluate(() => window.__h.select(Array.from({ length: 2000 }, (_, i) => i), -1)); await settle(page);
    const s = await page.evaluate(() => { const x = window.__h.state();
      return { open: x.open, sel: x.sel.size, rejects: [...x.decisions.values()].filter((d) => d.group === x.open && d.status === 'reject').length }; });
    assert.equal(s.open, open, `set ${nth}: ${JSON.stringify(s)}`);
    assert.equal(s.sel, s.rejects, `set ${nth}: ${JSON.stringify(s)}`);
    assert.ok(s.sel >= 1);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});
