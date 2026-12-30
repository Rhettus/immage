// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Map panel in a real browser (app/harness/map.html), with no map server:
// picking a place and showing all again, playing, the large map, and a video's
// frames. Needs Playwright and app/node_modules; skipped without.
//
//   node --test verify/map-panel.test.mjs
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
const PORT = Number(process.env.IMMAGE_HARNESS_PORT ?? 1441);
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
  server = spawn(VITE, ['--port', String(PORT), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'], { cwd: APP, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/harness/map.html`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    ...(process.env.IMMAGE_CHROMIUM ? { executablePath: process.env.IMMAGE_CHROMIUM } : {}) });
});
after(async () => { await browser?.close(); server?.kill(); });

async function open(query = '') {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.setDefaultTimeout(20000);
  await page.goto(`http://127.0.0.1:${PORT}/harness/map.html?${query}`);
  return page;
}
const picked = (page) => page.evaluate(() => window.trip.state().pick?.size ?? null);

test('a place picked in the list is the pick, and all come back', { skip }, async () => {
  const page = await open();
  const place = page.locator('.map-places li button');
  await page.waitForSelector('.map-play');
  assert.deepEqual(await page.locator('.map-places b').allTextContents(), ['Lisbon', 'Marrakech', 'Cairo', 'Reykjavík']);
  const top = (await place.nth(1).boundingBox()).y;
  await place.nth(1).click();
  assert.equal(await picked(page), 112);
  assert.equal(await place.nth(1).getAttribute('aria-pressed'), 'true');
  assert.equal((await place.nth(1).boundingBox()).y, top, 'the list moved under the pointer');
  await page.click('.map-all');
  assert.equal(await picked(page), null);
  await place.nth(0).click();
  await place.nth(0).click();
  assert.equal(await picked(page), null, 'a second click undoes the pick');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a picked place follows its photos, and is let go with the last of them', { skip }, async () => {
  const page = await open('trip=pacific');
  await page.waitForSelector('.map-play');
  await page.locator('.map-places li button').nth(0).click();
  assert.equal(await picked(page), 5);
  await page.evaluate(() => window.drop(0, 2));
  await page.waitForFunction(() => window.trip.state().pick?.size === 3);
  await page.evaluate(() => window.drop(0, 3));
  await page.waitForFunction(() => window.trip.state().pick === null);
  await page.close();
});

test('Stop is heard while a drive does not answer', { skip }, async () => {
  const page = await open('trip=pacific&hang=1');
  await page.click('.map-export');
  await page.click('[data-trip-video] .primary');
  await page.waitForFunction(() => window.frames?.length === 1, null, { timeout: 45000 });
  await page.evaluate(() => window.stopVideo());
  await page.waitForFunction(() => window.canceled && !document.querySelector('.map-export').disabled, null, { timeout: 5000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the trip plays, and the map goes to the middle and back', { skip }, async () => {
  const page = await open('trip=pacific');
  await page.waitForSelector('.map-play');
  await page.click('.map-play button');
  await page.waitForFunction(() => Number(document.querySelector('.map-play input').value) > 0.3);
  // a photo is rated: the list is a new one, the trip goes on
  await page.evaluate(() => window.rate(1));
  await page.waitForTimeout(400);
  assert.ok(await page.evaluate(() => Number(document.querySelector('.map-play input').value)) > 0.3);
  await page.click('.map-tools button:nth-child(3)');
  assert.equal(await page.locator('.map-large .maplibregl-canvas').count(), 1);
  assert.equal(await page.locator('.maplibregl-canvas').count(), 1, 'one map, moved');
  await page.click('.map-tools button:nth-child(3)');
  assert.equal(await page.locator('.map-small .maplibregl-canvas').count(), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('photos with no location or no time are told, not lost', { skip }, async () => {
  const none = await open('trip=none');
  await none.waitForSelector('.map-panel .note-plain');
  assert.equal(await none.locator('.map-places, .map-play, .map-export').count(), 0);
  await none.close();
  const undated = await open('trip=undated');
  await undated.waitForSelector('.map-tools');
  assert.equal(await undated.locator('.map-play').count(), 0);
  await undated.close();
});

test('a video starts, sends whole frames in order, and Stop ends it', { skip }, async () => {
  const page = await open('trip=pacific');
  await page.click('.map-export');
  await page.click('[data-trip-video] [data-value=square]');
  await page.click('[data-trip-video] .primary');
  await page.waitForFunction(() => window.frames?.length >= 3, null, { timeout: 45000 });
  const size = await page.evaluate(async () => {
    const i = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${window.frames[2]}`)).blob());
    return [i.width, i.height];
  });
  assert.deepEqual(size, [1080, 1080]);
  // the stop's orange disc is in the middle of the first frame: the map had its data though it was set before the style loaded
  const orange = await page.evaluate(async () => {
    const i = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${window.frames[0]}`)).blob());
    const x = new OffscreenCanvas(i.width, i.height).getContext('2d');
    x.drawImage(i, 0, 0);
    const { data } = x.getImageData(490, 490, 100, 100);
    let n = 0;
    for (let p = 0; p < data.length; p += 4) if (data[p] > 200 && data[p + 1] > 120 && data[p + 1] < 200 && data[p + 2] < 100) n++;
    return n;
  });
  assert.ok(orange > 300, `the stop is drawn (${orange})`);
  assert.equal(await page.locator('.map-export').isDisabled(), true, 'one at a time');
  await page.evaluate(() => window.stopVideo());
  await page.waitForFunction(() => window.canceled);
  assert.equal(await page.evaluate(() => window.finished), false);
  await page.waitForFunction(() => !document.querySelector('.map-export').disabled);
  assert.equal(await page.locator('.maplibregl-canvas').count(), 1, 'the video\'s own map is gone');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a pin does not cover the name of its place', { skip }, async () => {
  const page = await open('tiles=names');
  const seen = await page.evaluate(async () => {
    const { TripScene } = await import('/src/tripScene.ts');
    const holder = document.body.appendChild(document.createElement('div'));
    holder.style.cssText = 'position:fixed;inset:0;width:900px;height:600px';
    const at = [window.images[0].location.longitude, window.images[0].location.latitude];
    let scene;
    const drawn = async (count, zoom) => {
      scene.setPhotos(Array.from({ length: count }, (_, id) => ({ id, at })));
      scene.map.jumpTo({ center: at, zoom });
      await scene.map.once('idle');
      const { x, y } = scene.map.project(at), names = (box) => scene.map.queryRenderedFeatures(box, { layers: ['name-city'] }).length;
      return { under: names([[x - 5, y - 5], [x + 5, y + 5]]), below: names([[x - 5, y + 14], [x + 5, y + 40]]), any: names() };
    };
    const out = [];
    for (const zoom of [5.1, 7]) {
      // a map of its own: a name stays where it was while it can
      scene = new TripScene(holder, { look: 'dark', projection: 'mercator' });
      await scene.loaded();
      for (const count of [0, 1, 5, 60, 150, 1200]) out.push({ zoom, count, ...await drawn(count, zoom) });
      scene.destroy();
    }
    return out;
  });
  // with no pin the name is on its place
  for (const s of seen) assert.deepEqual([s.under > 0, s.below > 0], s.count ? [false, true] : [true, false], JSON.stringify(s));
  assert.deepEqual(page.errors, []);
  await page.close();
});
