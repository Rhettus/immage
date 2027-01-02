// SPDX-License-Identifier: GPL-3.0-or-later
// The book editor holds still: turning a page, selecting a page, previewing or choosing a layout, switching
// binding, a toast appearing, Proof and hovering the spreads move none of its parts (the top bar, the spreads
// column, the stage's box, the line naming the spread, the layout dock, the photos and the inspector). Arrow keys
// turn pages. Runs the harness
// (app/harness/books.html, on fixtures written by books_cmds.rs book_fixtures) in headless Chromium with Playwright.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('../app/', import.meta.url));
const VITE = join(APP, 'node_modules/.bin/vite');
const PORT = 14450 + (process.pid % 50);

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
    try { if ((await fetch(`http://127.0.0.1:${PORT}/harness/books.html`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.kill(); });

async function load(query = '', w = 1440, h = 900) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${PORT}/harness/books.html?state=editor${query ? `&${query}` : ''}`);
  await page.waitForSelector('.bk-stage .bk-page', { timeout: 20000 });
  await page.waitForTimeout(300);
  page.errors = errors;
  page.setDefaultTimeout(8000);
  return page;
}

const PARTS = ['.bk-top', '.bk-left', '.bk-list', '.bk-stage', '.bk-where-row', '.bk-dock-row', '.bk-photos', '.bk-photos-row', '.bk-side', '.bk-tabs'];
const snap = (page) => page.evaluate((sel) => Object.fromEntries(sel.map((s) => {
  const r = document.querySelector(s)?.getBoundingClientRect();
  return [s, r ? [r.x, r.y, r.width, r.height].map((v) => Math.round(v)) : null];
})), PARTS);
const where = (page) => page.textContent('.bk-where');
const NEXT = '.bk-rnav.next', BACK = '.bk-rnav.prev';

async function still(page, what, act) {
  const before = await snap(page);
  await act();
  await page.waitForTimeout(350);
  assert.deepEqual(await snap(page), before, `${what} moved part of the editor`);
}

test('nothing moves as the editor is used', { skip }, async () => {
  const page = await load();
  assert.equal(await where(page), 'Spread 1 of 6 · pages 2–3');
  await still(page, 'Next', () => page.click(NEXT));
  assert.equal(await where(page), 'Spread 2 of 6 · pages 4–5');
  await still(page, 'the Right arrow key', async () => { await page.mouse.click(5, 5); await page.keyboard.press('ArrowRight'); });
  assert.equal(await where(page), 'Spread 3 of 6 · pages 6–7');
  await still(page, 'the Left arrow key', () => page.keyboard.press('ArrowLeft'));
  assert.equal(await where(page), 'Spread 2 of 6 · pages 4–5');
  await still(page, 'selecting a page', () => page.click('.bk-stage .bk-face.bk-right .bk-page'));
  await still(page, 'previewing a layout', () => page.hover('.bk-dock .bk-lg:last-child .bk-lt:nth-child(3)'));
  await still(page, 'choosing a layout', () => page.click('.bk-dock .bk-lg:last-child .bk-lt:nth-child(2)'));
  await still(page, 'the Book tab', () => page.click('.bk-tabs [role=tab]:nth-child(2)'));
  await still(page, 'switching binding', () => page.click('.bk-side .bk-binding:nth-child(2)'));
  await still(page, 'the Print tab', () => page.click('.bk-tabs [role=tab]:nth-child(3)'));
  await still(page, 'hovering the spreads', () => page.hover('.bk-list [data-view="4"]'));
  await still(page, 'the cover', () => page.click('.bk-list [data-view="0"]'));
  assert.equal(await where(page), 'Cover');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the check notices a move (negative control)', { skip }, async () => {
  const page = await load();
  await assert.rejects(still(page, 'a taller dock', () => page.evaluate(() => { document.querySelector('.bk-dock-row').style.height = '120px'; })), /moved/);
  await page.close();
});

test('a narrow window keeps every part on screen', { skip }, async () => {
  const page = await load('', 1100, 700);
  const parts = await snap(page);
  for (const s of ['.bk-stage', '.bk-photos', '.bk-dock-row', '.bk-left', '.bk-side']) {
    const [x, y, w, h] = parts[s];
    assert.ok(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= 1100 && y + h <= 700, `${s} ${parts[s]}`);
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  assert.equal(overflow, false, 'no sideways scroll');
  await page.close();
});

test('Proof shows the printer pages and holds still', { skip }, async () => {
  const page = await load();
  // the dock's row and the photos stay where they are: the row holds Read and As printed, the photos turn to their page
  await still(page, 'switching to Proof', () => page.click('.bk-top .bk-seg [role=radio]:nth-child(2)'));
  await page.waitForSelector('.bk-stage .bk-proof-img');
  assert.equal(await page.locator('.bk-stage .bk-photo').count(), 0, 'Read shows the drawn pages, not the boxes');
  await still(page, 'turning a page in Proof', () => page.click(NEXT));
  assert.equal(await where(page), 'Spread 2 of 6 · pages 4–5');
  await still(page, 'As printed', () => page.click('.bk-proofbar [role=radio]:nth-child(2)'));
  await page.waitForSelector('.bk-printed .bk-sheet-paper .bk-proof-img');
  assert.equal(await page.locator('.bk-printed .bk-sheet').count(), 2, 'a spread is two sheets');
  // the bleed is shaded outside the trim line
  const [paper, trim] = await Promise.all(['.bk-sheet-paper', '.bk-trim'].map((s) => page.locator(s).first().boundingBox()));
  assert.ok(trim.x > paper.x && trim.width < paper.width, 'the trim line is inside the sheet');
  await still(page, 'Next in As printed', () => page.click(NEXT));
  assert.equal(await where(page), 'Spread 3 of 6 · pages 6–7', 'As printed turns without a stage');
  await still(page, 'Back in As printed', () => page.click(BACK));
  assert.equal(await where(page), 'Spread 2 of 6 · pages 4–5');
  await still(page, 'the loupe', () => page.hover('.bk-sheet-paper', { position: { x: 60, y: 80 } }));
  assert.equal(await page.locator('.bk-loupe').count(), 1);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.bk-loupe')).backgroundImage.startsWith('url('), null, { timeout: 15000 });
  await still(page, 'leaving the sheet', () => page.mouse.move(5, 5));
  assert.equal(await page.locator('.bk-loupe').count(), 0);
  await still(page, 'a photo clicked in Proof turns to its page', () => page.click('.bk-photos-row [data-photo="0"]'));
  await still(page, 'back to Edit', () => page.click('.bk-top .bk-seg [role=radio]:nth-child(1)'));
  await page.waitForSelector('.bk-stage .bk-photo');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a page turns by dragging its corner, and falls back when let go early', { skip }, async () => {
  // with motion: the leaf follows the pointer
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`http://127.0.0.1:${PORT}/harness/books.html?state=editor`);
  await page.waitForSelector('.bk-stage .bk-page', { timeout: 20000 });
  page.setDefaultTimeout(8000);
  await page.mouse.click(5, 5);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(1200);
  const start = await where(page);
  const before = await snap(page);
  const edge = await page.locator('.bk-turn.next').boundingBox();
  assert.ok(edge, 'the right page has a corner to turn by');
  const x = edge.x + edge.width - 8, y = edge.y + edge.height - 20;
  const drag = async (dx) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 15; i++) { await page.mouse.move(x - (dx * i) / 15, y); await page.waitForTimeout(16); }
  };
  // a short pull lifts the leaf and lets it fall back
  await drag(120);
  // a paper page turns on the WebGL canvas (bookLeafGl.ts) once its pictures are ready, else as bent page elements
  const leafNow = () => page.evaluate(() => {
    const gl = document.querySelector('.bk-leaf-gl');
    if (gl && getComputedStyle(gl).visibility === 'visible') return 'gl';
    return document.querySelector('.bk-leaf .bk-lstrip')?.style.transform ?? '';
  });
  const lifted = await leafNow();
  assert.ok(lifted === 'gl' || /rotateY\(-\d/.test(lifted), `the leaf follows the pointer (${lifted})`);
  await page.mouse.up();
  await page.waitForTimeout(900);
  assert.equal(await where(page), start, 'a short pull does not turn the page');
  assert.equal(await page.locator('.bk-leaf').count(), 0);
  assert.equal(await leafNow(), '', 'the WebGL leaf is hidden once it lies flat again');
  // past upright it turns
  await drag(edge.x + edge.width - (await page.locator('.bk-stage').boundingBox()).x - 40);
  await page.mouse.up();
  await page.waitForTimeout(1200);
  assert.notEqual(await where(page), start, 'a long drag turns the page');
  const after = await snap(page);
  for (const p of PARTS.filter((s) => s !== '.bk-stage')) assert.deepEqual(after[p], before[p], `${p} moved while a page turned`);
  await page.close();
});
