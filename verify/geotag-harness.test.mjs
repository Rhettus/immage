// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The production Geotag panel in a real browser (app/harness/map.html?mode=geotag):
// pointer drafts, strip selection/drags, and the real Apply/Stop/Undo coordinators
// over mocked location commands. Needs Playwright and app/node_modules; skipped without.
//
//   node --test verify/geotag-harness.test.mjs
//
// IMMAGE_CHROMIUM names a browser to use in place of Playwright's own.
// IMMAGE_GEOTAG_HARNESS_PORT overrides the separate Vite port (1442 by default).
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('../app', import.meta.url));
const VITE = `${APP}/node_modules/.bin/vite`;
const PORT = Number(process.env.IMMAGE_GEOTAG_HARNESS_PORT ?? 1442);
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

async function open(query = 'mode=geotag&trip=city') {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.setDefaultTimeout(20000);
  await page.goto(`http://127.0.0.1:${PORT}/harness/map.html?${query}`);
  await page.waitForSelector('.geotag-panel');
  await page.waitForSelector('.map-stage[data-drawn]');
  return page;
}
const selected = (page) => page.evaluate(() => [...window.geotag.selection()]);
const calls = (page, cmd) => page.evaluate((name) =>
  window.geotag.calls.filter((call) => call.cmd === name).map((call) => call.args), cmd);
const PROPOSED = { latitude: 38.7121, longitude: -9.1301 };

async function stageWithForm(page) {
  await page.locator('[data-geotag-set-location]').click();
  await page.locator('.modal input.field').fill(`${PROPOSED.latitude}, ${PROPOSED.longitude}`);
  await page.locator('.modal button[type=submit]').click();
  await page.waitForFunction(() => window.geotag.state().draft?.targets.length === 3);
  await page.waitForFunction(() => window.geotag.state().draft?.groups?.[0]?.label === 'Alfama');
}

test('a form draft keeps its selection and place label through real Apply and Undo', { skip }, async () => {
  const page = await open();
  try {
    assert.deepEqual(await selected(page), [1, 2, 3]);
    const original = await page.evaluate(() => window.geotag.photos().slice(0, 3).map((photo) => ({
      path: photo.path, version: photo.version ?? 0, latitude: photo.location.latitude, longitude: photo.location.longitude,
    })));
    await stageWithForm(page);
    const apply = page.locator('.geotag-apply .btn.primary');
    assert.equal(await apply.isDisabled(), true, 'located photos skip until replacement is explicit');
    await page.locator('.geotag-replace input').check();
    assert.equal(await apply.isDisabled(), false);
    await apply.click();
    await page.waitForFunction(() => {
      const state = window.geotag.state();
      return state.draft === null && state.run?.status === 'finished' && state.undo?.targets.length === 3 && window.geotag.jobsSettled();
    });
    await page.waitForFunction((proposed) => window.geotag.photos().slice(0, 3).every((photo) =>
      photo.location?.latitude === proposed.latitude && photo.location?.longitude === proposed.longitude), PROPOSED);

    const writes = await calls(page, 'location_set');
    assert.equal(writes.length, 3);
    writes.forEach((write, index) => {
      assert.equal(write.path, original[index].path);
      assert.equal(write.version, original[index].version);
      assert.equal(write.epoch, 7);
      assert.equal(write.restoring, false);
      assert.equal(write.after.latitude, PROPOSED.latitude);
      assert.equal(write.after.longitude, PROPOSED.longitude);
      assert.equal(write.expected.latitude, original[index].latitude);
      assert.equal(write.expected.longitude, original[index].longitude);
    });
    const names = await calls(page, 'place_names');
    assert.ok(names.some((call) => call.points.some(([lat, lng]) =>
      Math.abs(lat - PROPOSED.latitude) < 1e-9 && Math.abs(lng - PROPOSED.longitude) < 1e-9)));
    assert.equal(await page.evaluate(() => window.geotag.state().run.counts.applied), 3);

    // The finished result has one non-primary action left: metadata Undo.
    await page.locator('.geotag-apply-buttons button:not(.primary)').click();
    await page.waitForFunction(() => window.geotag.state().undo === null &&
      window.geotag.calls.filter((call) => call.cmd === 'location_set').length === 6 && window.geotag.jobsSettled());
    await page.waitForFunction((before) => window.geotag.photos().slice(0, 3).every((photo, index) =>
      photo.location?.latitude === before[index].latitude && photo.location?.longitude === before[index].longitude), original);
    const allWrites = await calls(page, 'location_set');
    assert.ok(allWrites.slice(3).every((write) => write.restoring === true));
    allWrites.slice(3).forEach((write, index) => {
      assert.equal(write.path, original[index].path);
      assert.equal(write.after.latitude, original[index].latitude);
      assert.equal(write.after.longitude, original[index].longitude);
    });
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test('an empty-map pointer stages an approximate draft and its pin opens review', { skip }, async () => {
  const page = await open('mode=geotag&trip=pacific');
  try {
    const canvas = page.locator('.map-small .maplibregl-canvas');
    const box = await canvas.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.click(x, y);
    await page.waitForFunction(() => window.geotag.state().draft?.targets.length === 3);
    const staged = await page.evaluate(() => window.geotag.state().draft);
    assert.equal(staged.groups[0].approximate, true, 'the low-zoom globe drop asks for refinement');
    assert.equal(await page.locator('[data-geotag-map-choice=draft]').count(), 1);

    // React publishes the draft before MapLibre renders its pin on a later
    // frame. Let that frame arrive so the second click hits the pin, not empty map.
    await page.waitForTimeout(500);
    // The draft dispatcher reviews the existing group instead of retargeting it.
    await page.mouse.click(x, y);
    await page.waitForSelector('.geotag-review-dialog');
    assert.equal(await page.locator('.geotag-review-table tbody tr').count(), 3);
    assert.equal(await page.evaluate(() => window.geotag.state().draft.targets.length), 3);
    await page.locator('.geotag-review-dialog .modal-foot .primary').click();
    await page.waitForSelector('.geotag-review-dialog', { state: 'detached' });
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test('the large-map strip selects ranges, drags exact targets, and filters without retargeting a draft', { skip }, async () => {
  const page = await open('mode=geotag&trip=city&large=1');
  try {
    await page.waitForSelector('.geotag-target-strip [data-geotag-target]');
    const cells = page.locator('.geotag-target-strip [data-geotag-target]');
    assert.ok(await cells.count() >= 3);
    await cells.nth(0).click();
    await cells.nth(2).click({ modifiers: ['Shift'] });
    await page.waitForFunction(() => [...window.geotag.selection()].join(',') === '1,2,3');
    const paths = await page.evaluate(() => window.geotag.photos().slice(0, 3).map((photo) => photo.path));

    const source = await cells.nth(1).boundingBox();
    const canvas = await page.locator('.map-large .maplibregl-canvas').boundingBox();
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height * 0.35, { steps: 12 });
    await page.waitForSelector('.map-stage[data-drop-ready]');
    await page.mouse.up();
    await page.waitForFunction(() => window.geotag.state().draft?.targets.length === 3);
    assert.deepEqual(await page.evaluate(() => window.geotag.state().draft.targets.map((target) => target.path).sort()), [...paths].sort());
    assert.deepEqual(await selected(page), [1, 2, 3], 'the drag release is not a strip pick');
    assert.equal((await calls(page, 'location_set')).length, 0, 'a drag stages only');

    await page.locator('.geotag-target-strip-actions button').nth(1).click();
    await page.waitForFunction(() => window.geotag.needsOnly() && window.geotag.targetPhotos().length === 1);
    const needing = await page.evaluate(() => window.geotag.targetPhotos().map((photo) => photo.imgid));
    assert.deepEqual(needing, await page.evaluate(() => window.geotag.photos().filter((photo) => !photo.location).map((photo) => photo.imgid)));
    await page.locator('.geotag-target-strip-actions button').nth(0).click();
    await page.waitForFunction((ids) => [...window.geotag.selection()].join(',') === ids.join(','), needing);
    assert.deepEqual(await page.evaluate(() => window.geotag.state().draft.targets.map((target) => target.path).sort()),
      [...paths].sort(), 'selection and filter changes do not retarget an existing draft');
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test('Stop settles the held write and leaves the remaining targets not attempted', { skip }, async () => {
  const page = await open();
  try {
    await stageWithForm(page);
    await page.locator('.geotag-replace input').check();
    await page.evaluate(() => { window.geotag.mock.holdNext = true; });
    await page.locator('.geotag-apply .btn.primary').click();
    await page.waitForFunction(() => window.geotag.state().run?.status === 'applying' &&
      window.geotag.calls.filter((call) => call.cmd === 'location_set').length === 1 &&
      typeof window.geotag.mock.release === 'function');
    await page.locator('.geotag-apply-buttons button').click();
    await page.waitForFunction(() => window.geotag.jobs().some((job) => job.cancel === 'geotag' && job.stopping));
    assert.equal((await calls(page, 'location_set')).length, 1, 'Stop cannot start a concurrent write');
    await page.evaluate(() => window.geotag.mock.release());
    await page.waitForFunction(() => window.geotag.state().run?.status === 'stopped' && window.geotag.jobsSettled());

    const state = await page.evaluate(() => window.geotag.state());
    assert.equal(state.draft.targets.length, 2);
    assert.ok(state.draft.targets.every((target) => target.outcome.status === 'not-attempted' && target.outcome.reason === 'stopped'));
    assert.equal(state.undo.targets.length, 1, 'the completed in-flight write remains undoable');
    assert.equal(state.run.counts.applied, 1);
    assert.equal(state.run.counts.notAttempted, 2);
    assert.equal((await calls(page, 'location_set')).length, 1);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test('an unknown write stops Apply and Reread classifies it through location_get', { skip }, async () => {
  const page = await open();
  try {
    const first = await page.evaluate(() => {
      const photo = window.geotag.photos()[0];
      return { path: photo.path, version: photo.version ?? 0 };
    });
    await stageWithForm(page);
    await page.locator('.geotag-replace input').check();
    await page.evaluate(() => { window.geotag.mock.next = 'unknown'; });
    await page.locator('.geotag-apply .btn.primary').click();
    await page.waitForFunction(() => window.geotag.state().run?.status === 'finished' && window.geotag.jobsSettled());
    let state = await page.evaluate(() => window.geotag.state());
    assert.equal(state.draft.targets[0].outcome.status, 'unknown');
    assert.ok(state.draft.targets.slice(1).every((target) => target.outcome.reason === 'unknown-stop'));
    assert.equal(state.run.counts.unknown, 1);
    assert.equal(state.run.counts.notAttempted, 2);

    const reread = page.locator('.geotag-target .btn');
    assert.equal(await reread.count(), 1);
    await reread.click();
    await page.waitForFunction(() => window.geotag.state().draft.targets[0].outcome.status === 'failed' &&
      window.geotag.calls.some((call) => call.cmd === 'location_get'));
    const reads = await calls(page, 'location_get');
    assert.equal(reads.length, 1);
    assert.deepEqual(reads[0], { path: first.path, version: first.version, epoch: 7 });
    state = await page.evaluate(() => window.geotag.state());
    assert.deepEqual(state.draft.targets[0].outcome, { status: 'failed', reason: 'not-written', reviewed: false });
    assert.equal(state.run.counts.failed, 1);
    assert.equal(state.run.counts.unknown, 0);
    assert.equal(state.run.counts.notAttempted, 2);
    assert.equal((await calls(page, 'location_set')).length, 1);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});
