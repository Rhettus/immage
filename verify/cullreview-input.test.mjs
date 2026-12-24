// SPDX-License-Identifier: GPL-3.0-or-later
// Auto Cull's review by set with real keys and a real mouse, in headless Chrome over the harness page
// (app/harness/cullreview.tsx: the real Filmstrip, bands, bars, menus, dialogs and card over a fixture plan and a
// small stand-in for the backend). It checks what the page does with input: which keys it takes and which it leaves,
// where the cursor and the open set go, selection, pick up and drop, drag and drop, Compare's keys, the dialogs' focus.
// The rules themselves are the backend's (cargo test). Skips when Playwright, Chrome or app/node_modules is missing.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('../app/', import.meta.url));
const VITE = join(APP, 'node_modules/.bin/vite');
const PORT = 14460 + (process.pid % 50);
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
  await page.goto(`http://127.0.0.1:${PORT}/harness/cullreview.html?size=large&width=${w}&height=${h}${query ? `&${query}` : ''}`);
  await page.waitForSelector('.filmstrip.arranged .thumb', { timeout: 20000 });
  await page.waitForTimeout(300);
  page.errors = errors;
  return page;
}
const state = (page) => page.evaluate(() => {
  const s = window.__h.state();
  return { open: s.open, hist: s.history.cursor, entries: s.history.entries.length, toast: s.toast?.text ?? null, tray: s.tray, sel: [...s.sel], cursor: s.cursor,
    dialog: s.dialog?.kind ?? null, menu: s.menu?.kind ?? null, cheat: s.cheat, reviewed: s.plan.session.reviewedCount, sets: s.plan.sets.length, live: s.live };
});
const decision = (page, id) => page.evaluate((i) => { const d = window.__h.state().plan.decisions.find((x) => x.id === i); return { status: d.status, group: d.group, best: d.best, edited: d.edited }; }, id);
const settle = (page) => page.waitForTimeout(350);
const tile = (page, n) => page.locator('.filmstrip.arranged .thumb').nth(n);
const arm = async (page) => { const b = await page.locator('.filmstrip.arranged').boundingBox(); await page.mouse.click(b.x + 3, b.y + 3); };
const toSingles = async (page) => { await page.evaluate(() => { const f = document.querySelector('.filmstrip'); f.scrollTop = f.scrollHeight; }); await page.waitForSelector('.filmstrip.arranged .thumb[data-drop-set="single"]'); };
// a set's header that is in view, and not the open one
const visibleSet = (page) => page.evaluate(() => {
  const f = document.querySelector('.filmstrip').getBoundingClientRect();
  const h = [...document.querySelectorAll('.cg-set:not(.focused)')].find((e) => { const r = e.getBoundingClientRect(); return r.top > f.top + 20 && r.bottom < f.bottom - 20; });
  return h ? Number(h.dataset.dropSet) : null;
});
const openTiles = (page) => page.evaluate(() => {
  const open = window.__h.state().open;
  return [...document.querySelectorAll(`.filmstrip.arranged .thumb[data-drop-set="${open}"]`)].map((e) => Number(e.dataset.imgid));
});

test('a click opens the set; A, D, B and T decide the cursor frame; one history entry each', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  const s0 = await state(page);
  assert.ok(s0.open !== null && s0.sel.length === 1 && s0.cursor === s0.sel[0]);
  const id = s0.cursor;
  await page.keyboard.press('x'); await settle(page);
  assert.equal((await decision(page, id)).status, 'reject');
  assert.equal((await state(page)).hist, 1);
  assert.match((await state(page)).toast, /^Reject /);
  await page.keyboard.press('k'); await settle(page);
  assert.equal((await decision(page, id)).status, 'keep');
  await page.keyboard.press('x'); await settle(page);
  assert.equal((await decision(page, id)).status, 'reject');
  await page.keyboard.press('b'); await settle(page);
  const d = await decision(page, id);
  assert.deepEqual([d.status, d.best], ['keep', true]);
  assert.equal((await state(page)).entries, 4);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('Ctrl+Z and Ctrl+Shift+Z undo and redo review edits, and fall through when there is nothing to undo', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  // nothing to undo: the chord is the app's (not prevented here)
  const prevented = await page.evaluate(() => new Promise((ok) => {
    window.addEventListener('keydown', (e) => ok(e.defaultPrevented), { once: true });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
  }));
  assert.equal(prevented, false);
  await page.keyboard.press('x'); await settle(page);
  await page.keyboard.press('Control+z'); await settle(page);
  assert.deepEqual([(await state(page)).hist, (await state(page)).toast.startsWith('Undid')], [0, true]);
  await page.keyboard.press('Control+Shift+z'); await settle(page);
  assert.equal((await state(page)).hist, 1);
  await page.keyboard.press('Control+y'); await settle(page);   // nothing to redo: left alone
  assert.equal((await state(page)).hist, 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('Tab is never taken, plain Enter is left to the app, and typing in a field does not run a key', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  const kept = await page.evaluate(() => new Promise((ok) => {
    const seen = [];
    const on = (e) => { seen.push([e.key, e.defaultPrevented]); };
    window.addEventListener('keydown', on);
    setTimeout(() => { window.removeEventListener('keydown', on); ok(seen); }, 400);
  }));
  void kept;
  for (const key of ['Tab', 'Enter', 'a', 'd', 't', 'k', 'y']) {
    const prevented = await page.evaluate((k) => new Promise((ok) => {
      window.addEventListener('keydown', (e) => setTimeout(() => ok(e.defaultPrevented)), { once: true });
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
    }), key);
    assert.equal(prevented, false, `${key} was taken`);
  }
  // a field has the keyboard: the limits dialog's inputs take letters, the selection and history stay as they were
  await tile(page, 0).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Keep at least/ }).click();
  await page.waitForSelector('.cg-dialog input');
  await page.locator('.cg-dialog input').first().focus();
  const before = await state(page);
  await page.keyboard.type('adbtenuv ');
  await page.keyboard.press('Control+x');
  const after = await state(page);
  assert.deepEqual([after.hist, after.tray.length, after.sel.length, after.dialog], [before.hist, 0, before.sel.length, 'limits']);
  await page.keyboard.press('Escape');
  assert.equal((await state(page)).dialog, null);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('Space on a focused button presses it, it does not select a frame', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  await page.locator('.cg-set.focused .cg-dot').focus();
  await page.keyboard.press('Space'); await settle(page);
  const s = await state(page);
  assert.equal(s.reviewed, 1);
  assert.equal(s.sel.length, 1);
  await page.close();
});

test('Shift and the arrows extend the selection, Space toggles the cursor frame, Esc clears it', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  const first = (await state(page)).cursor;
  await page.keyboard.press('Shift+ArrowRight'); await settle(page);
  const two = await state(page);
  assert.equal(two.sel.length, 2);
  assert.ok(await page.locator('.cg-selbar').isVisible());
  await page.keyboard.press('Space'); await settle(page);
  assert.equal((await state(page)).sel.length, 1, 'the cursor frame left the selection');
  await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('Shift+ArrowRight'); await settle(page);
  assert.ok((await state(page)).sel.length >= 2);
  await page.keyboard.press('Escape'); await settle(page);
  const s = await state(page);
  assert.equal(s.sel.length, 1);
  assert.notEqual(s.cursor, null);
  void first;
  await page.close();
});

test('a selection never spans a set and the singles; Ctrl-click across places starts it over', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  const here = (await state(page)).open;
  // a single's tile
  await toSingles(page);
  const single = page.locator('.filmstrip.arranged .thumb[data-drop-set="single"]').first();
  await single.click({ modifiers: ['Control'] }); await settle(page);
  const s = await state(page);
  assert.ok(s.sel.length <= 2);
  const places = await page.evaluate((ids) => ids.map((i) => document.querySelector(`.thumb[data-imgid="${i}"]`)?.dataset.dropSet), s.sel);
  assert.equal(new Set(places).size, 1, JSON.stringify(places));
  void here;
  await page.close();
});

test('Ctrl+X picks up, Esc puts back and a header drops the photos in hand', { skip }, async () => {
  const page = await load();
  await toSingles(page);
  await page.locator('.filmstrip.arranged .thumb[data-drop-set="single"]').first().click(); await settle(page);
  const id = (await state(page)).cursor;
  await page.keyboard.press('Control+x'); await settle(page);
  assert.deepEqual((await state(page)).tray, [id]);
  assert.ok(await page.locator('.cg-tray').isVisible());
  assert.ok(await page.locator(`.thumb[data-imgid="${id}"].held`).count() > 0, 'the photo in hand is dim');
  await page.keyboard.press('Escape'); await settle(page);
  assert.equal((await state(page)).tray.length, 0);
  // pick up again and drop it with a set's "Drop 1 here"
  await page.keyboard.press('Control+x'); await settle(page);
  await page.evaluate(() => { document.querySelector('.filmstrip').scrollTop = 0; });
  await page.waitForSelector('.cg-set .cg-drop');
  await page.locator('.cg-set .cg-drop').first().click(); await settle(page);
  const s = await state(page);
  assert.equal(s.tray.length, 0);
  assert.notEqual((await decision(page, id)).group, null);
  assert.equal(s.entries, 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('Ctrl+V into the set the photos are already in says so and keeps the tray', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  const id = (await state(page)).cursor;
  await page.keyboard.press('Control+x'); await settle(page);
  await page.keyboard.press('Control+v'); await settle(page);
  const t = await state(page);
  assert.equal(t.toast, 'Those photos are already there. Pick another set.');
  assert.deepEqual(t.tray, [id]);
  assert.equal(t.entries, 0);
  await page.close();
});

test('drag a frame onto another set takes it there (the grid scrolls at its edge); Escape cancels a drag', { skip }, async () => {
  const page = await load('', 2560, 1400);
  await tile(page, 0).click(); await settle(page);
  const id = (await state(page)).cursor;
  const b = await tile(page, 0).boundingBox();
  const fb = await page.locator('.filmstrip.arranged').boundingBox();
  const grab = async () => {
    await page.mouse.move(b.x + 40, b.y + 60); await page.mouse.down();
    await page.mouse.move(b.x + 80, b.y + 100, { steps: 3 });
  };
  // to the bottom edge: the grid scrolls until a set's header is in view; then onto it
  const toSet = async () => {
    await page.mouse.move(fb.x + 600, fb.y + fb.height - 20, { steps: 6 });
    let to = null;
    for (let k = 0; k < 40 && to === null; k++) { await page.waitForTimeout(100); to = await visibleSet(page); }
    assert.notEqual(to, null, 'a set header came into view');
    const tb = await page.locator(`.cg-set[data-drop-set="${to}"]`).boundingBox();
    await page.mouse.move(tb.x + 200, tb.y + 20, { steps: 8 });
    return to;
  };
  // Escape in the middle of a drag drops nothing, and the target was marked while over it
  await grab();
  const first = await toSet();
  assert.ok(await page.locator(`.cg-set[data-drop-set="${first}"]`).evaluate((e) => e.classList.contains('drop-over')), 'the target set is marked');
  await page.keyboard.press('Escape');
  await page.mouse.up(); await settle(page);
  assert.equal((await state(page)).hist, 0);
  await page.evaluate(() => { document.querySelector('.filmstrip').scrollTop = 0; });
  await settle(page);
  const b2 = await tile(page, 0).boundingBox();
  b.x = b2.x; b.y = b2.y;
  await grab();
  const to = await toSet();
  await page.mouse.up(); await settle(page);
  assert.equal((await state(page)).hist, 1);
  assert.equal((await decision(page, id)).group, to);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('Ctrl+Enter confirms and goes to the next set to review; Ctrl+Shift+Enter takes a set back', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  const first = (await state(page)).open;
  await page.keyboard.press('Control+Enter'); await settle(page);
  const s = await state(page);
  assert.equal(s.reviewed, 1);
  assert.notEqual(s.open, first);
  assert.equal(s.toast, 'Reviewed. Next set');
  assert.match(s.live, /1 of 55 sets reviewed$/);
  // back to the set that was confirmed: Ctrl+Shift+Enter clears its flag
  // [ goes to the start of the set the cursor is in, and again to the one before
  for (let k = 0; k < 3 && (await state(page)).open !== first; k++) { await page.keyboard.press('['); await settle(page); }
  assert.equal((await state(page)).open, first);
  await page.keyboard.press('Control+Shift+Enter'); await settle(page);
  assert.equal((await state(page)).reviewed, 0);
  await page.close();
});

test('stepping through the sets with ] is quick in a 55-set cull (median under 60 ms, p90 under 150 ms in the development build)', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  // in the page, from the key to the open set changing (the page's own scripting: React's render and effects) and one frame
  // after it; the browser's round trips to this script are out of it. The page is the development build of React
  const times = await page.evaluate(async () => {
    const out = [];
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    for (let k = 0; k < 24; k++) {
      const before = window.__h.state().open;
      const t0 = performance.now();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', code: 'BracketRight', bubbles: true, cancelable: true }));
      for (let n = 0; n < 400 && window.__h.state().open === before; n++) await tick();
      await frame();
      if (k >= 4) out.push(performance.now() - t0);
    }
    return out;
  });
  times.sort((a, b) => a - b);
  assert.ok(times[Math.floor(times.length / 2)] < 60, `median of ${times.map(Math.round)}`);
  assert.ok(times[Math.floor(times.length * 0.9)] < 150, `p90 of ${times.map(Math.round)}`);
  await page.close();
});

test('the context key opens the frame menu at the cursor; it moves the frame with the keyboard alone', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  await page.keyboard.press('Shift+F10'); await settle(page);
  assert.equal((await state(page)).menu, 'frame');
  assert.ok(await page.getByRole('menuitem', { name: /Move to a set/ }).isVisible());
  await page.keyboard.press('Escape'); await settle(page);
  assert.equal((await state(page)).menu, null);
  await page.keyboard.press('v'); await settle(page);
  assert.equal((await state(page)).menu, 'move');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await settle(page);
  assert.equal((await state(page)).hist, 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the merge dialog preselects the sharper best, focuses its primary button and returns the focus', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  const join = page.locator('.cg-join button').first();
  await join.focus();
  await join.press('Enter'); await settle(page);
  assert.equal((await state(page)).dialog, 'merge');
  assert.equal(await page.evaluate(() => document.activeElement?.className.includes('primary')), true, 'the primary button has the focus');
  assert.match(await page.locator('.cg-pick-card.on .cg-pick-text').innerText(), /\(sharper\)/);
  await page.keyboard.press('Escape'); await settle(page);
  assert.equal((await state(page)).dialog, null);
  assert.equal(await page.evaluate(() => document.activeElement?.closest('.cg-join') !== null), true);
  await page.close();
});

test('the history list jumps, and the More menu\'s Undo and Redo step', { skip }, async () => {
  const page = await load();
  await tile(page, 1).click(); await settle(page);
  await page.keyboard.press('d'); await settle(page);
  await page.keyboard.press('a'); await settle(page);
  await page.locator('.cull-bar [data-bar="more"]').click();
  await page.getByRole('menuitem', { name: 'History' }).click();
  assert.equal(await page.locator('.cull-hist-list button').count(), 3);
  await page.locator('.cull-hist-list button').nth(0).click(); await settle(page);
  assert.equal((await state(page)).hist, 0);
  assert.equal(await page.locator('.cull-hist-list button[aria-current="step"]').count(), 1);
  await page.getByRole('menuitem', { name: 'Redo' }).click(); await settle(page);
  assert.equal((await state(page)).hist, 1);
  await page.locator('.cull-bar [data-bar="more"]').click();
  assert.equal(await page.getByRole('menuitem', { name: /^Undo: / }).count(), 1);
  await page.keyboard.press('Escape');
  await page.close();
});

test('Apply asks first when there are changes or sets to review, and applies after the dialog', { skip }, async () => {
  const page = await load();
  await page.locator('.cull-bar [data-bar-action="apply"]').click(); await settle(page);
  assert.ok(await page.locator('.cg-dialog').isVisible());
  assert.match(await page.locator('.cg-dialog').innerText(), /sets not checked/);
  await page.locator('.cg-dialog .btn.primary').click(); await settle(page);
  assert.equal(await page.locator('.cg-dialog').count(), 0);
  await page.close();
});

test('a rectangle dragged over the empty space selects the photos it touches, in one place', { skip }, async () => {
  const page = await load('', 2560, 2300);
  await tile(page, 1).click(); await settle(page);
  // the open set's header to the top, so its frames are in view under the photo
  await page.evaluate(() => { const f = document.querySelector('.filmstrip'); const h = document.querySelector('.cg-set.focused'); f.scrollTop += h.getBoundingClientRect().top - f.getBoundingClientRect().top - 10; });
  await settle(page);
  const boxes = await page.evaluate(() => {
    const open = window.__h.state().open;
    return [...document.querySelectorAll(`.filmstrip.arranged .thumb[data-drop-set="${open}"]`)].map((e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  });
  assert.ok(boxes.length >= 2);
  const right = Math.max(...boxes.map((b) => b.x + b.w)) + 60, top = Math.min(...boxes.map((b) => b.y)), bottom = Math.max(...boxes.map((b) => b.y + b.h));
  const left = Math.min(...boxes.map((b) => b.x));
  const low = Math.min(bottom, 2280);
  await page.mouse.move(right, top + 8); await page.mouse.down();
  await page.mouse.move(right - 80, top + 40, { steps: 4 });
  await page.mouse.move(left + 20, low - 20, { steps: 6 });
  assert.ok(await page.locator('.cg-marquee').count() === 1, 'the rectangle is drawn');
  await page.mouse.up(); await settle(page);
  const s = await state(page);
  assert.ok(s.sel.length >= 1, `selected ${s.sel.length}`);
  assert.ok(s.sel.length <= boxes.length);
  assert.equal(await page.locator('.cg-marquee').count(), 0);
  const places = await page.evaluate((ids) => ids.map((i) => document.querySelector(`.thumb[data-imgid="${i}"]`)?.dataset.dropSet), s.sel);
  assert.equal(new Set(places.filter(Boolean)).size, 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

// the real app's focus differs from a bare page: a press on a tile or a menu item can leave the focus on a control
// outside the grid (the card's chip, the toolbar, the opener of the Run dialog), as WebKit does for buttons and as a
// handler that cancels mousedown does. The keys must still reach the review then (the bug the live app showed)
test('keys work when a press leaves the focus on a control outside the grid', { skip }, async () => {
  const page = await load();
  await page.evaluate(() => document.addEventListener('mousedown', (e) => e.preventDefault(), true));
  await page.locator('.cull-chip').first().focus();
  assert.equal(await page.evaluate(() => document.activeElement?.className.includes('cull-chip')), true);
  await tile(page, 1).click(); await settle(page);
  const id = (await state(page)).cursor;
  await page.keyboard.press('d'); await settle(page);
  assert.equal((await decision(page, id)).status, 'reject', 'D after a click on a tile');
  // the frame's own menu, then a key
  await page.locator('.cull-chip').first().focus();
  await tile(page, 1).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Keep/ }).first().click(); await settle(page);
  assert.equal((await decision(page, id)).status, 'keep');
  await page.keyboard.press('d'); await settle(page);
  assert.equal((await decision(page, id)).status, 'reject', 'D after a click on a menu item');
  // and a key typed in a field outside still goes to the field
  await page.evaluate(() => { const i = document.createElement('input'); i.id = 'outside-field'; document.body.append(i); i.focus(); });
  const hist = (await state(page)).hist;
  await page.keyboard.press('a'); await settle(page);
  assert.equal((await state(page)).hist, hist);
  assert.deepEqual(page.errors, []);
  await page.close();
});

// the app's arrangement (set cards), a set of four open and the cursor on its first frame
const openBigSet = async () => {
  const page = await load('compact=1&open=3');
  await page.locator('.filmstrip.arranged .thumb[data-drop-set="3"]').first().click(); await settle(page);
  return page;
};
// the open set's frames, selected as the app's select all does: through the grid's selection, with no press in the grid
const selectOpenSet = async (page) => {
  const ids = await openTiles(page);
  assert.ok(ids.length > 1, 'the open set has several frames');
  await page.evaluate((i) => window.__h.select(i), ids);
  await settle(page);
  return ids;
};
const statuses = async (page, ids) => [...new Set(await Promise.all(ids.map(async (i) => (await decision(page, i)).status)))];
// counts the key presses the review prevented, and those that got past it to the app's handler
const watchKeys = (page) => page.evaluate(() => {
  const x = window.__x = { prevented: 0, reached: 0 }, prevent = Event.prototype.preventDefault, ours = (e) => !['Control', 'Shift'].includes(e.key);
  Event.prototype.preventDefault = function () { if (this.type === 'keydown' && ours(this)) x.prevented++; prevent.call(this); };
  window.addEventListener('keydown', (e) => { if (ours(e)) x.reached++; });
});
const seenKeys = (page) => page.evaluate(() => ({ ...window.__x }));
const pressOutside = (page) => page.locator('.library-right-panels').click();

test('after a chip click and select all, X rejects the selection in the cull, then keeps it again', { skip }, async () => {
  const page = await openBigSet();
  await page.locator('.cull-bar [data-chip="all"]').click();
  await page.keyboard.press('Control+a');
  const ids = await selectOpenSet(page);
  const n = (await state(page)).entries;
  await watchKeys(page);
  await page.keyboard.press('x'); await settle(page);
  assert.deepEqual(await statuses(page, ids), ['reject']);
  assert.deepEqual(await seenKeys(page), { prevented: 1, reached: 0 });
  assert.equal((await state(page)).entries, n + 1);
  await page.keyboard.press('x'); await settle(page);
  assert.deepEqual(await statuses(page, ids), ['keep']);
  assert.deepEqual(await seenKeys(page), { prevented: 2, reached: 0 });
  assert.equal((await state(page)).entries, n + 2);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a focused chip keeps the arrows', { skip }, async () => {
  const page = await openBigSet();
  await page.locator('.cull-bar [data-chip="all"]').click();
  await page.keyboard.press('ArrowRight'); await settle(page);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.chip), 'keep');
  assert.equal(await page.evaluate(() => window.__h.state().chip), 'keep');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('Escape on a focused chip clears a selection of several', { skip }, async () => {
  const page = await openBigSet();
  await page.locator('.cull-bar [data-chip="all"]').click();
  await selectOpenSet(page);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.chip), 'all');
  await watchKeys(page);
  await page.keyboard.press('Escape'); await settle(page);
  assert.ok((await state(page)).sel.length <= 1);
  assert.deepEqual(await seenKeys(page), { prevented: 1, reached: 0 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the selection bar keeps X and K the cull\'s after a press outside the grid; B and Ctrl+Z are the app\'s', { skip }, async () => {
  const page = await openBigSet();
  const ids = await selectOpenSet(page);
  await pressOutside(page);
  await watchKeys(page);
  await page.keyboard.press('x'); await settle(page);
  assert.deepEqual(await statuses(page, ids), ['reject']);
  assert.deepEqual(await seenKeys(page), { prevented: 1, reached: 0 });
  const n = (await state(page)).hist;
  await page.keyboard.press('b'); await page.keyboard.press('Control+z'); await settle(page);
  assert.deepEqual(await seenKeys(page), { prevented: 1, reached: 2 });
  assert.equal((await state(page)).hist, n);
  // a plain button outside the grid, as the toolbar has
  await page.evaluate(() => { const b = document.createElement('button'); b.id = 'plain'; b.textContent = 'Plain'; document.querySelector('.library-right-panels').append(b); });
  await page.locator('#plain').click();
  await page.keyboard.press('k'); await settle(page);
  assert.deepEqual(await statuses(page, ids), ['keep']);
  assert.deepEqual([...(await state(page)).sel].sort(), [...ids].sort());
  assert.deepEqual(await seenKeys(page), { prevented: 2, reached: 2 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('with one photo selected, X, B and Ctrl+Z after a press outside the grid are the app\'s', { skip }, async () => {
  const page = await openBigSet();
  await page.keyboard.press('x'); await settle(page);
  const was = await state(page), shown = await decision(page, was.cursor);
  await pressOutside(page);
  await watchKeys(page);
  for (const key of ['x', 'b', 'Control+z']) await page.keyboard.press(key);
  await settle(page);
  assert.deepEqual(await seenKeys(page), { prevented: 0, reached: 3 });
  assert.deepEqual([(await state(page)).hist, await decision(page, was.cursor)], [was.hist, shown]);
  // select all gives the keys back
  await page.keyboard.press('Control+a');
  await page.keyboard.press('x'); await settle(page);
  assert.equal((await decision(page, was.cursor)).status, 'keep');
  assert.equal((await state(page)).hist, was.hist + 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});
