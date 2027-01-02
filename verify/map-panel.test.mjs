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

async function open(query = '', width = 1000) {
  const page = await browser.newPage({ viewport: { width, height: 860 } });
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

test('a place is renamed in the list, and gets its automatic name back', { skip }, async () => {
  const page = await open(), names = () => page.locator('.map-places b').allTextContents();
  await page.waitForSelector('.map-play');
  await page.waitForFunction(() => document.querySelector('.map-places b')?.textContent === 'Lisbon');
  const row = page.locator('.map-places li').nth(1), next = page.locator('.map-places li').nth(2), top = (await next.boundingBox()).y;
  const field = page.locator('.map-place-name');
  await row.locator('button').dblclick();
  assert.equal(await field.inputValue(), 'Marrakech');
  assert.equal(await picked(page), 112, 'a double click picks once');
  assert.ok(Math.abs((await next.boundingBox()).y - top) < 0.6, 'the list moved');
  await field.fill('Nowhere');
  await field.press('Escape');
  assert.equal((await names())[1], 'Marrakech');
  await row.locator('button').click({ button: 'right' });
  await page.locator('.context-menu button').first().click();
  assert.ok(await field.evaluate((el) => el === document.activeElement), 'the menu gives the field the focus');
  await field.fill('  Red City ');
  await field.press('Enter');
  assert.deepEqual(await names(), ['Lisbon', 'Red City', 'Cairo', 'Reykjavík']);
  await page.locator('.map-search input').fill('red');
  assert.match(await page.locator('.map-search-result').first().textContent(), /Red City/);
  await page.locator('.map-search input').fill('');
  await row.locator('button').click({ button: 'right' });
  await page.locator('.context-menu button').nth(1).click();
  assert.equal((await names())[1], 'Marrakech');
  await row.locator('button').press('F2');
  await field.fill('Old Town');
  await page.locator('.map-hover-choice span').first().click();
  assert.equal((await names())[1], 'Old Town', 'the focus leaving saves');
  await row.locator('button').press('F2');
  await field.fill('');
  await field.press('Enter');
  assert.equal((await names())[1], 'Marrakech');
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
      return { under: names([[x - 5, y - 5], [x + 5, y + 5]]), below: names([[x - 5, y + 14], [x + 5, y + 56]]), any: names() };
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

// Reykjavík stands alone: the others are near enough to share a dot on a map of all four
// where a place is on the page, once the map stands still
const settled = (page) => page.waitForSelector('.map-stage[data-drawn]').then(() => page.waitForTimeout(1900));
const dotAt = (page, n) => page.evaluate((i) => window.mapDot(i), n);

for (const hover of ['ring', 'card']) test(`the pointer on a dot shows its best photos in a ${hover}, and leaving closes them`, { skip }, async () => {
  const page = await open(`tiles=names&large=1&hover=${hover}`, 1400);
  await settled(page);
  const dot = await dotAt(page, 3), box = hover === 'ring' ? '.map-ring' : '.map-hover-card';
  await page.mouse.move(dot.x, dot.y, { steps: 3 });
  await page.waitForSelector(box);
  const first = page.locator(`${box} .map-photo`).first();
  assert.equal(await first.locator('.map-photo-stars').textContent(), '★★★★★', 'the rated photo comes first');
  assert.equal(await page.locator(`${box} .map-photo`).count(), hover === 'ring' ? 8 : 6);
  // the way to a photo does not close them
  const to = await page.locator(`${box} .map-photo`).nth(2).boundingBox();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 25 });
  await page.waitForTimeout(500);
  assert.equal(await page.locator(box).count(), 1);
  await page.locator(`${box} .map-photo`).nth(2).click();
  assert.ok(await page.evaluate(() => window.opened > 0), 'a click opens the photo');
  await page.waitForSelector(box, { state: 'detached' });
  await page.mouse.move(dot.x + 3, dot.y, { steps: 3 });
  await page.waitForSelector(box);
  await page.mouse.move(1390, 790, { steps: 4 });
  await page.waitForSelector(box, { state: 'detached' });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the picked place\'s photos are over the large map, and the grid is one click away', { skip }, async () => {
  const page = await open('tiles=names&large=1');
  await settled(page);
  const dot = await dotAt(page, 3);
  await page.mouse.click(dot.x, dot.y);
  await page.waitForSelector('.map-strip .geotag-strip-photo');
  assert.equal(await picked(page), 205);
  assert.match(await page.locator('.map-strip .geotag-target-strip-head').textContent(), /Reykjavík.*205/);
  assert.ok(await page.locator('.map-strip .geotag-strip-photo').count() < 30, 'only the tiles in view');
  await page.click('[data-map-grid]');
  await page.waitForSelector('.map-small .maplibregl-canvas');
  assert.equal(await picked(page), 205, 'the grid keeps the pick');
  assert.equal(await page.locator('.map-strip').count(), 0);
  await page.close();
});

test('an area drawn on the map picks the photos in it, moves, and a plain drag still turns the map', { skip }, async () => {
  const page = await open('tiles=names&large=1&trip=city');
  await settled(page);
  const dot = await dotAt(page, 0), drag = async (x0, y0, x1, y1) => {
    await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 }); await page.mouse.move(x1, y1, { steps: 4 }); await page.mouse.up();
  };
  const area = () => page.evaluate(() => window.trip.state().area);
  await page.click('[data-map-area]');
  await page.waitForSelector('.map-drag-hint');
  await drag(dot.x, dot.y, dot.x + 60, dot.y);
  assert.equal(await picked(page), 9);
  assert.equal(await page.locator('.map-drag-hint').count(), 0, 'one drag draws one area');
  const drawn = await area();
  // inside the circle but not on it: the map moves, the area stays on its place
  await drag(dot.x + 28, dot.y + 28, dot.x + 68, dot.y + 48);
  await page.waitForTimeout(1200);
  assert.deepEqual(await area(), drawn);
  const now = await dotAt(page, 0);
  assert.ok(Math.hypot(now.x - dot.x, now.y - dot.y) > 25, 'the map moved');
  // its edge makes it larger, its center moves it
  await drag(now.x + 60, now.y, now.x + 90, now.y);
  const larger = await area();
  assert.ok(larger.km > drawn.km * 1.3, `${drawn.km} to ${larger.km}`);
  const other = await dotAt(page, 1);
  await drag(now.x, now.y, other.x, other.y);
  const moved = await area();
  assert.ok(Math.abs(moved.km - larger.km) < 0.01 && Math.abs(moved.center[0] - larger.center[0]) > 0.01);
  assert.ok(await page.evaluate(() => window.images.filter((i) => window.trip.state().pick.has(i.imgid)).some((i) => i.location.longitude < -9.2)), 'the other place is in it');
  await page.keyboard.press('Escape');
  assert.deepEqual([await area(), await picked(page)], [null, null]);
  // Shift draws one without the button
  await page.keyboard.down('Shift');
  await drag(now.x, now.y, now.x + 50, now.y);
  await page.keyboard.up('Shift');
  assert.equal(await picked(page), 9);
  await page.click('[data-map-clear]');
  assert.deepEqual([await area(), await picked(page)], [null, null]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a date range leaves only its photos on the map, and an area stays with those it still holds', { skip }, async () => {
  const page = await open('tiles=names&large=1&trip=city');
  await settled(page);
  const days = await page.evaluate(() => {
    const of = (i) => i.exif.datetime.slice(0, 10).replaceAll(':', '-');
    const placed = window.images.filter((i) => i.location && i.exif.datetime).map(of).sort();
    return { first: placed[0], last: placed.at(-1) };
  });
  const onMap = () => page.evaluate(() => [...document.querySelectorAll('.map-count')].reduce((n, e) => n + Number(e.textContent), 0));
  const everything = await onMap(), expected = (from, to) => page.evaluate(([a, b]) => window.images.filter((i) => {
    const d = (i.exif.datetime ?? '').slice(0, 10).replaceAll(':', '-'); return i.location && d && d >= a && d <= b; }).length, [from, to]);
  await page.click('#map-row-taken');
  // an area over the first dot, then dates it is outside of: the area stays, with nothing in it
  const dot = await dotAt(page, 0);
  await page.click('[data-map-area]');
  await page.waitForSelector('.map-drag-hint');
  await page.mouse.move(dot.x, dot.y); await page.mouse.down(); await page.mouse.move(dot.x + 60, dot.y, { steps: 5 }); await page.mouse.up();
  const drawn = await page.evaluate(() => window.trip.state().area);
  assert.equal(await picked(page), 9);
  await page.fill('.map-dates input[type=date] >> nth=0', '2030-01-01');
  await page.waitForFunction(() => window.trip.state().pick?.size === 0);
  assert.deepEqual(await page.evaluate(() => window.trip.state().area), drawn);
  const labelDrawn = (n) => page.waitForFunction((want) => window.mapScene.map.getSource('area').serialize().data.features.some((f) => f.properties.label?.startsWith(want)), `${n} photo`);
  await labelDrawn(0);
  // and takes its photos back with them
  await page.click('.map-dates .fr-x');
  await page.waitForFunction(() => window.trip.state().pick?.size === 9);
  await labelDrawn(9);
  await page.click('[data-map-clear]');
  await page.fill('.map-dates input[type=date] >> nth=0', days.first);
  await page.fill('.map-dates input[type=date] >> nth=1', days.first);
  const n = await expected(days.first, days.first);
  assert.ok(n > 0 && n <= everything);
  await page.waitForFunction((want) => [...document.querySelectorAll('.map-count')].reduce((k, e) => k + Number(e.textContent), 0) === want, n);
  await page.click('.map-dates .fr-x');
  await page.waitForFunction((want) => [...document.querySelectorAll('.map-count')].reduce((k, e) => k + Number(e.textContent), 0) === want, everything);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the search finds the photos\' own places as you type, and any place on Enter', { skip }, async () => {
  const page = await open('tiles=names&large=1');
  await settled(page);
  await page.fill('.map-search input', 'mar');
  await page.click('.map-search-result');
  assert.equal(await picked(page), 112);
  await page.fill('.map-search input', 'vienna');
  await page.press('.map-search input', 'Enter');
  await page.click('.map-search-result[data-found]');
  await page.waitForTimeout(2000);
  const middle = await page.evaluate(() => window.mapCenter());
  assert.ok(Math.hypot(middle[0] - 16.37, middle[1] - 48.21) < 0.1, middle.join());
  await page.evaluate(() => { window.placeSearch = 'key'; });
  await page.fill('.map-search input', 'rome');
  await page.press('.map-search input', 'Enter');
  await page.click('.map-search-results .btn');
  assert.equal(await page.evaluate(() => window.searchSetUp), true);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the map keeps the size and the photo style it was given', { skip }, async () => {
  const page = await open('large=1');
  await page.waitForSelector('.map-large .maplibregl-canvas');
  await page.click('.map-tools button:nth-child(3)');
  await page.click('.map-hover-choice button:nth-child(2)');
  assert.deepEqual(await page.evaluate(() => window.mapKept()), ['0', 'card']);
  await page.close();
});
