// SPDX-License-Identifier: GPL-3.0-or-later
// The fill while Auto Cull measures: the timeline is drawn at once, ticks change nothing but a photo's look, the settle keeps the place. (Auto Cull's review by set must not move anything it should not (BUILD-SPEC section 13): hover, focus, selection, the
// tray and selection bars, a toast, a menu, the Reviewed toggle and the "You" tag never change a band's height or move
// a tile; a user action that changes the structure (open a set, merge, move, fold) moves only the rows below it; the
// band heights are the same in English, French and Arabic; and every new piece of text is at least 12 px and 4.5:1.
// app/harness/cullreview.tsx renders the real Filmstrip, bands, viewer, bars, menus, dialogs and card over a fixture
// plan; this drives it with Playwright (real hover, focus, keys and mouse) in headless Chrome. It skips when Playwright,
// Chrome or app/node_modules is missing.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('../app/', import.meta.url));
const VITE = join(APP, 'node_modules/.bin/vite');
const PORT = 14600 + (process.pid % 50);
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

async function load(query = '', w = 1440, h = 900) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.goto(`http://127.0.0.1:${PORT}/harness/cullreview.html?size=large&run=1&width=${w}&height=${h}${query ? `&${query}` : ''}`);
  await page.waitForSelector('.filmstrip.arranged .thumb', { timeout: 20000 });
  await page.waitForTimeout(300);
  page.errors = errors;
  return page;
}
const SNAP = `(() => {
  window.__n ??= 0;
  const out = {};
  for (const el of document.querySelectorAll('.cg-band, .filmstrip.arranged .thumb')) {
    el.__sid ??= ++window.__n;
    const r = el.getBoundingClientRect(), f = el.closest('.filmstrip');
    out[el.__sid] = { k: el.className.toString().split(' ')[0] + (el.dataset.imgid ? '#' + el.dataset.imgid : ''), x: r.left, y: r.top + f.scrollTop - f.getBoundingClientRect().top, w: r.width, h: r.height };
  }
  return out;
})()`;
const snap = (page) => page.evaluate(SNAP);
function moved(a, b) {
  let max = 0, worst = '', n = 0;
  for (const id of Object.keys(a)) {
    const q = b[id];
    if (!q) continue;
    n++;
    const d = Math.max(Math.abs(a[id].x - q.x), Math.abs(a[id].y - q.y), Math.abs(a[id].w - q.w), Math.abs(a[id].h - q.h));
    if (d > max) { max = d; worst = JSON.stringify([a[id], q]); }
  }
  return { max, worst, n };
}
const tick = (page, n) => page.evaluate((k) => window.__run.tick(k), n);

test('the timeline is drawn at once: provisional scenes, placeholders, no decisions, no keys', { skip }, async () => {
  const page = await load();
  assert.ok(await page.locator('.cg-scene').count() > 0, 'scenes');
  assert.match(await page.locator('.cg-scene').first().innerText(), /Still measuring/);
  assert.equal(await page.locator('.cg-scene .cg-dot.prov').count(), await page.locator('.cg-scene').count());
  const tiles = await page.locator('.filmstrip.arranged .thumb').count();
  assert.equal(await page.locator('.thumb.cg-waiting').count(), tiles, 'every photo waits');
  // the library already has every thumbnail: a photo that waits for its measurement still shows it (no empty boxes)
  assert.ok((await page.locator('.thumb.cg-waiting .thumb-image canvas').count()) > 0, 'a waiting photo draws its thumbnail');
  assert.equal(await page.locator('.cull-badge').count(), 0, 'no verdicts');
  assert.equal(await page.locator('.cg-dot:not(.prov)').count(), 0, 'nothing to review yet');
  // no decision keys while measuring
  await page.locator('.filmstrip.arranged .thumb').first().click();
  await page.keyboard.press('d');
  assert.equal(await page.evaluate(() => window.__h.state().plan), null);
  assert.equal(await page.evaluate(() => window.__h.state().toast), null);
  // the progress line: count, Pause, Live, Stop
  const card = await page.locator('.cull-pill').innerText();
  assert.match(card, /Pause/); assert.match(card, /Live/); assert.match(card, /Stop/);
  await page.getByRole('button', { name: 'Live' }).click();
  assert.equal(await page.getByRole('button', { name: 'Live' }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(page.errors, []);
  await page.close();
});

for (const [w, h] of [[1440, 900], [2560, 1400]]) {
  test(`a progress tick moves nothing: photos tick in, bands and tiles keep their places (${w}x${h})`, { skip }, async () => {
    const page = await load('', w, h);
    let base = await snap(page);
    assert.ok(Object.keys(base).length > 15);
    let total = 0;
    for (const n of [1, 5, 20, 60]) {
      const waiting = await page.locator('.thumb.cg-waiting').count();
      await tick(page, n);
      await page.waitForTimeout(150);
      const m = moved(base, await snap(page));
      assert.equal(m.max, 0, `after ${n} ticks: ${m.worst}`);
      total += n;
      assert.ok((await page.locator('.thumb.cg-waiting').count()) <= waiting, 'photos left the waiting state');
    }
    assert.ok(total > 0);
    assert.match(await page.locator('.cull-pill-main').innerText(), /\d+ of/);
    await page.close();
  });
}

test('the settle keeps the place: the photo at the top of the view stays where it was, the scenes become sets', { skip }, async () => {
  const page = await load();
  await tick(page, 400);
  await page.waitForTimeout(200);
  // scroll into the middle until the leftmost photo of the top row in view is one the real plan keeps (the anchor is that row's first photo)
  let keep = null;
  for (let k = 0; k < 40 && !keep; k++) {
    await page.evaluate((n) => { const f = document.querySelector('.filmstrip'); f.scrollTop = f.scrollHeight * 0.4 + n * 37; }, k);
    await page.waitForTimeout(120);
    keep = await page.evaluate(() => {
      const decisions = window.__h.backend.plan().decisions;
      const f = document.querySelector('.filmstrip').getBoundingClientRect();
      const tiles = [...document.querySelectorAll('.filmstrip.arranged .thumb')].map((el) => ({ el, r: el.getBoundingClientRect() })).filter((x) => x.r.bottom > f.top + 5).sort((a, b) => a.r.top - b.r.top || a.r.left - b.r.left);
      const first = tiles[0];
      const d = first && decisions.find((x) => x.id === Number(first.el.dataset.imgid));
      return d && d.status === 'keep' && !d.best === false || (d && d.status === 'keep') ? { id: d.id, top: first.r.top } : null;
    });
  }
  assert.ok(keep, 'a kept photo at the top of the view');
  await page.evaluate(() => window.__run.settle());
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.cg-scene').count(), 0, 'no provisional scene is left');
  assert.ok(await page.locator('.cg-dot:not(.prov)').count() > 0, 'real sets with their review dots');
  const after = await page.evaluate((id) => document.querySelector(`.thumb[data-imgid="${id}"]`)?.getBoundingClientRect().top ?? null, keep.id);
  assert.notEqual(after, null, 'the photo is still on screen');
  assert.ok(Math.abs(after - keep.top) <= 2, `the photo moved ${after - keep.top} px`);
  assert.equal(await page.locator('.cull-pill').count(), 0, 'the progress line is gone');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the tick check fails on a style that moves placeholders (negative control)', { skip }, async () => {
  const page = await load('break=1');
  const base = await snap(page);
  await tick(page, 30);
  await page.waitForTimeout(150);
  assert.ok(moved(base, await snap(page)).max >= 2);
  await page.close();
});

test('two photos with one file name in different folders tick independently, by the event\'s path', { skip }, async () => {
  const page = await load('dup=1');
  const waiting = (id) => page.evaluate((i) => document.querySelector(`.thumb[data-imgid="${i}"]`).classList.contains('cg-waiting'), id);
  assert.equal(await waiting(1), true); assert.equal(await waiting(2), true);
  await page.evaluate(() => window.__run.one(2));
  await page.waitForTimeout(100);
  assert.equal(await waiting(2), false, 'the photo named by its path ticked');
  assert.equal(await waiting(1), true, 'the same-named photo in the other folder did not');
  await page.evaluate(() => window.__run.one(1));
  await page.waitForTimeout(100);
  assert.equal(await waiting(1), false);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the same-name check fails on name-only matching (negative control)', { skip }, async () => {
  const page = await load('dup=1');
  await page.evaluate(() => window.__run.one(2, true));
  await page.waitForTimeout(100);
  const both = await page.evaluate(() => [1, 2].map((i) => document.querySelector(`.thumb[data-imgid="${i}"]`).classList.contains('cg-waiting')));
  assert.deepEqual(both, [false, false], 'by name alone both photos tick, which the path match above must not');
  await page.close();
});

const pauseLabel = (page) => page.locator('.cull-pill button[aria-pressed]').first().innerText();

test('the progress line shows the real pause: a pause made elsewhere appears, and a resume too', { skip }, async () => {
  const page = await load();
  assert.equal(await pauseLabel(page), 'Pause');
  await page.evaluate(() => window.__pause(true));      // General > Background work paused the queue
  await page.waitForFunction(() => document.querySelector('.cull-pill button[aria-pressed]').innerText === 'Resume', null, { timeout: 4000 });
  assert.equal(await page.locator('.cull-pill button[aria-pressed]').first().getAttribute('aria-pressed'), 'true');
  await page.locator('.cull-pill button[aria-pressed]').first().click();   // the line resumes it
  assert.equal(await pauseLabel(page), 'Pause');
  await page.evaluate(() => window.__pause(false));
  await page.waitForTimeout(1500);
  assert.equal(await pauseLabel(page), 'Pause', 'stays in step with the queue');
  await page.close();
});

test('the pause check fails on a card that only shows what it last set (negative control)', { skip }, async () => {
  const page = await load('nopoll=1');
  await page.evaluate(() => window.__pause(true));
  await page.waitForTimeout(2500);
  assert.equal(await pauseLabel(page), 'Pause', 'without reading the queue the card is stale, which the test above must catch');
  await page.close();
});

// a run that ends before the delay never shows the provisional timeline; one still measuring after it does
async function watched(delay, settleAt) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    window.__seen = { scene: 0, card: 0 };
    new MutationObserver(() => {
      if (document.querySelector('.cg-scene')) window.__seen.scene++;
      if (document.querySelector('.cull-pill')) window.__seen.card++;
    }).observe(document, { subtree: true, childList: true });
  });
  await page.goto(`http://127.0.0.1:${PORT}/harness/cullreview.html?size=large&run=1&delay=${delay}`);
  await page.waitForSelector('.cr-root');
  await page.waitForTimeout(settleAt);
  await page.evaluate(() => window.__run.settle());
  await page.waitForSelector('.cg-dot:not(.prov)', { timeout: 5000 });
  await page.waitForTimeout(700);
  const seen = await page.evaluate(() => window.__seen);
  await page.close();
  return seen;
}

test('a run that ends within the delay never flashes the provisional timeline', { skip }, async () => {
  const seen = await watched(1500, 150);
  assert.deepEqual(seen, { scene: 0, card: 0 });
});

test('a run still measuring after the delay shows the timeline and the card', { skip }, async () => {
  const seen = await watched(300, 900);
  assert.ok(seen.scene > 0 && seen.card > 0, JSON.stringify(seen));
});

test('the delay check fails when the timeline is drawn at once (negative control)', { skip }, async () => {
  const seen = await watched(0, 150);
  assert.ok(seen.scene > 0, 'with no delay the timeline appears, which the first test above must catch');
});

test('a run started mid-scroll on a 2560x1528 window, 100 photos ticking every frame, never errors', { skip }, async () => {
  // the plain grid is up and scrolled, the run starts, the timeline appears after the delay and the photos tick in a frame
  // each, with the photo list a new array each frame (as the app's is while it reads): no error, no blank page
  const page = await browser.newPage({ viewport: { width: 2560, height: 1528 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`http://127.0.0.1:${PORT}/harness/cullreview.html?size=large&run=1&count=100&pre=1&delay=200&width=2560&height=1528`);
  await page.waitForSelector('.filmstrip .thumb');
  await page.evaluate(() => { const f = document.querySelector('.filmstrip'); f.scrollTop = f.scrollHeight * 0.4; });
  await page.evaluate(() => { const step = () => { window.__run.tick(1); window.__churn(); requestAnimationFrame(step); }; requestAnimationFrame(step); });
  await page.waitForTimeout(2500);
  assert.deepEqual(errors, []);
  assert.ok(await page.locator('.cg-scene').count() > 0, 'the timeline is up');
  await page.close();
});
