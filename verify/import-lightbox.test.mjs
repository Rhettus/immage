// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The import screen in a real browser (app/harness/importview.html): the
// lightbox's zoom and position, what a mark does under a filter, and that the
// screen's bars fit. Needs Playwright and app/node_modules; skipped without.
//
//   node --test verify/import-lightbox.test.mjs
//
// IMMAGE_CHROMIUM names a browser to use in place of Playwright's own.
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('../app', import.meta.url));
const VITE = `${APP}/node_modules/.bin/vite`;
const PORT = 1439;
function playwright() {
  let global = null;
  try { global = `${execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()}/`; } catch { /* no npm */ }
  for (const base of [import.meta.url, global, process.env.IMMAGE_PLAYWRIGHT]) {
    for (const name of ['playwright', 'playwright-core']) {
      if (!base) continue;
      try { return createRequire(base)(name).chromium; } catch { /* next */ }
    }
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
    try { if ((await fetch(`http://127.0.0.1:${PORT}/harness/importview.html`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch(process.env.IMMAGE_CHROMIUM ? { executablePath: process.env.IMMAGE_CHROMIUM } : {});
});
after(async () => { await browser?.close(); server?.kill(); });

const picture = (n, w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="hsl(${n * 47},40%,50%)"/></svg>`;
/** `size(id)` is the full preview's size; a placeholder is always 480 long. */
async function load({ query = '', w = 1500, h = 950, size = () => [4000, 3000] } = {}) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.route('**/harness-img/**', (r) => {
    const url = new URL(r.request().url()).pathname, id = Number(url.match(/(\d+)$/)?.[1] ?? 0);
    const [fw, fh] = size(id), k = url.includes('/thumb/') ? 480 / Math.max(fw, fh) : 1;
    return r.fulfill({ contentType: 'image/svg+xml', body: picture(id, Math.round(fw * k), Math.round(fh * k)) });
  });
  page.setDefaultTimeout(8000);
  await page.goto(`http://127.0.0.1:${PORT}/harness/importview.html?${query}`);
  await page.waitForSelector('[data-tile] img', { timeout: 20000 });
  await page.waitForTimeout(300);
  return page;
}
const settle = (page) => page.waitForTimeout(350);
const name = (page) => page.locator('[role=dialog]').getAttribute('aria-label');
const view = (page) => page.evaluate(() => {
  const c = document.querySelector('[role=dialog] canvas'), r = c.getBoundingClientRect(), b = c.parentElement.parentElement.getBoundingClientRect();
  return { long: Math.max(r.width, r.height), x: (b.left + b.width / 2 - r.left) / r.width, y: (b.top + b.height / 2 - r.top) / r.height };
});
const same = (a, b, what) => {
  assert.ok(Math.abs(a.long - b.long) < 1, `${what}: size ${a.long} -> ${b.long}`);
  assert.ok(Math.abs(a.x - b.x) < 0.005 && Math.abs(a.y - b.y) < 0.005, `${what}: position ${a.x},${a.y} -> ${b.x},${b.y}`);
};
/** Open the first photo, zoom in off center and drag. */
async function zoomed(page) {
  await page.locator('[data-tile]').first().dblclick();
  await settle(page);
  const fit = await view(page), box = await page.locator('[role=dialog] canvas').locator('../..').boundingBox();
  await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.4);
  await settle(page);
  await page.mouse.move(box.x + 500, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 380, box.y + 380, { steps: 4 });
  await page.mouse.up();
  await settle(page);
  const now = await view(page);
  assert.ok(now.long > fit.long * 2, 'zoomed in');
  return now;
}

test('zoom and position hold while the card is still being read, and when a photo is rated', { skip }, async () => {
  const page = await load();
  const start = await zoomed(page);
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => window.__h.emit('items-updated', { gen: 1, items: window.__h.items.slice(0, 12).map((x) => ({ ...x })) }));
    await page.waitForTimeout(60);
  }
  same(start, await view(page), 'scan updates');
  await page.keyboard.press('Digit4');
  await settle(page);
  same(start, await view(page), 'rating');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('zoom and position carry over to the next photo, whatever its size; Fit stays Fit', { skip }, async () => {
  // portrait, a preview half the size, one twice the size
  const page = await load({ size: (id) => [[4000, 3000], [3000, 4000], [2000, 1500], [8000, 6000]][(id / 3) % 4 | 0] });
  const start = await zoomed(page), seen = new Set();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('ArrowRight');
    await settle(page);
    seen.add(await name(page));
    same(start, await view(page), `next ${i + 1}`);
  }
  assert.equal(seen.size, 5);
  await page.keyboard.press('ArrowLeft');
  await settle(page);
  same(start, await view(page), 'back');
  await page.keyboard.press('KeyZ');
  await settle(page);
  await page.keyboard.press('ArrowRight');
  await settle(page);
  const fit = await view(page);
  assert.ok(fit.long < 1500 && Math.abs(fit.x - 0.5) < 0.01, 'fitted and centered');
  await page.close();
});

test('a mark that takes the photo out of the filter goes on to the next one', { skip }, async () => {
  const page = await load();
  await page.locator('.im-segmented button').nth(2).click(); // Picked / Rated
  await settle(page);
  const names = await page.locator('[data-tile] .im-tile-name').allTextContents();
  assert.equal(names.length, 3);
  await page.locator('[data-tile]').first().dblclick();
  await settle(page);
  const left = [await name(page)];
  await page.keyboard.press('KeyX');
  await settle(page);
  left.push(await name(page));
  assert.notEqual(left[0], left[1]);
  await page.keyboard.press('KeyX');
  await settle(page);
  assert.equal(await page.locator('[role=dialog]').count(), 1, 'still open on the last one');
  await page.keyboard.press('KeyX');
  await settle(page);
  assert.equal(await page.locator('[role=dialog]').count(), 0, 'closed when none is left');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the bars fit: no filter or button is cut off or wrapped, down to a small window and in other languages', { skip }, async () => {
  for (const [query, w] of [['', 1500], ['', 1100], ['lang=de', 1100], ['lang=fr', 1100], ['lang=es', 1100], ['lang=it', 1100], ['lang=pt', 1100], ['lang=ja', 1100], ['theme=soft-grey', 1100]]) {
    const page = await load({ query, w, h: 760 });
    const bad = await page.evaluate(() => {
      const panel = document.querySelector('main.im-panel').getBoundingClientRect();
      return [...document.querySelectorAll('.im-topbar button, .im-topbar select, .im-toolbar button, .im-toolbar input, .im-toolbar span')].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.left < panel.left || r.right > panel.right || r.height > 42 || e.scrollWidth > e.clientWidth + 1;
      }).map((e) => e.textContent || e.title);
    });
    assert.deepEqual(bad, [], `${query} ${w}`);
    // the summary after an import, with every button it can have
    await page.evaluate(() => window.__h.emit('import-done', {
      imported: 1280, alreadyPresent: 2, skipped: 0, failed: 1, failedItems: [3], bytes: 6.4e9, seconds: 141, cancelled: false,
      backupCopied: 28, backupFailed: 0, backupFailedItems: [],
    }));
    await page.waitForSelector('.im-stat');
    const cut = await page.evaluate(() => {
      const box = document.querySelector('.im-modal').getBoundingClientRect();
      return [...document.querySelectorAll('.im-modal button, .im-modal p, .im-stat')].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.left < box.left || r.right > box.right || r.bottom > box.bottom || e.scrollWidth > e.clientWidth + 1;
      }).map((e) => e.textContent || e.title);
    });
    assert.deepEqual(cut, [], `summary, ${query} ${w}`);
    await page.close();
  }
});
