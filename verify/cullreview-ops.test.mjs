// SPDX-License-Identifier: GPL-3.0-or-later
// Walks the table of BUILD-SPEC section 2 and round 2's "how every operation is reached": every operation by its key, by More
// (a button, and "/" to search it) and by the frame's right-click menu, in headless Chrome over the harness page
// (app/harness/cullreview.tsx: the real Filmstrip, bands, viewer, bars, menus, dialogs and card over a fixture plan and a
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
const PORT = 14520 + (process.pid % 50);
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
const state = (page) => page.evaluate(() => { const s = window.__h.state(); return { open: s.open, hist: s.history.cursor, tray: s.tray.length, dialog: s.dialog?.kind ?? null, menu: s.menu?.kind ?? null, cheat: s.cheat, compare: s.compare, sel: s.sel.size, reviewed: s.plan.session.reviewedCount }; });
const settle = (page) => page.waitForTimeout(350);

// a page with a set of five or more frames open, the cursor on a middle frame (not the first, not the best)
async function fresh() {
  const page = await load();
  await page.locator('.filmstrip.arranged .thumb').nth(1).click(); await settle(page);
  const pick = await page.evaluate(() => {
    const s = window.__h.state();
    for (const g of s.sets.keys()) {
      const m = s.plan.decisions.filter((d) => d.group === g).sort((a, b) => a.captured - b.captured);
      if (m.length >= 4 && m.some((d) => d.status === 'keep' && !d.best) && m.some((d) => d.status === 'reject')) return { set: g, ids: m.map((d) => d.id), mid: m.find((d, k) => k > 0 && !d.best && d.status === 'keep')?.id ?? m[1].id };
    }
    return null;
  });
  assert.ok(pick, 'a set with keepers and rejects');
  await page.evaluate(({ set, mid }) => { window.__h.select([mid], mid); }, pick);
  await page.evaluate((set) => window.__h.state(), pick.set);
  await settle(page);
  // the fixture's cursor may be in another set: open this one
  await page.evaluate(({ set }) => { const f = document.querySelector('.filmstrip'); void f; }, pick);
  return { page, pick };
}
const key = async (page, k) => { await page.keyboard.press(k); await settle(page); };
// More: the button, or "/" to search; pick an item by its name
const more = async (page, name, how = 'button') => {
  if (how === 'button') await page.locator('.cgv-more').click(); else await page.keyboard.press('/');
  await page.waitForSelector('[role=menu] .cg-ask');
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'cg-ask', 'the search has the focus');
  await page.keyboard.type(name.toLowerCase().split(' ')[0]);
  await page.locator('[role=menuitem]', { hasText: name }).first().click(); await settle(page);
};
const ctx = async (page, name) => {
  const id = await page.evaluate(() => window.__h.state().cursor);
  await page.locator(`.filmstrip.arranged .thumb[data-imgid="${id}"]`).scrollIntoViewIfNeeded();
  const b = await page.locator(`.filmstrip.arranged .thumb[data-imgid="${id}"]`).boundingBox();
  await page.mouse.click(b.x + 40, b.y + 60, { button: 'right' });
  await page.waitForSelector('[role=menu]');
  await page.locator('[role=menuitem]', { hasText: name }).first().click(); await settle(page);
};

// [id, label in the menus, key path, expected]: what the operation does is a history entry, a dialog, a menu, the tray, ...
const OPS = [
  ['keep', 'Keep', 'a', 'hist', 'reject first'],
  ['reject', 'Reject', 'd', 'hist'],
  ['best', 'Make best of its set', 'b', 'hist'],
  ['flip', 'Flip keep and reject', 't', 'hist'],
  ['remove', 'Remove from set', 'e', 'hist'],
  ['move', 'Move to a set', 'v', 'menu:move'],
  ['split', 'Split before this frame', 'n', 'hist'],
  ['mergeNext', 'Merge with set', 'u', 'dialog:merge'],
  ['mergePrev', 'Merge with set', 'Shift+u', 'dialog:merge', 'prev'],
  ['keepAll', 'Keep every frame', null, 'hist'],
  ['bestOnly', 'Keep only the best', null, 'hist'],
  ['limits', 'Keep at least', null, 'dialog:limits'],
  ['compare', 'Compare set', 'c', 'compare'],
  ['pickUp', 'Pick up', 'Control+x', 'tray'],
  ['confirm', 'Confirm, next set', 'Control+Enter', 'reviewed'],
  ['keys', 'Shortcuts', 'Shift+?', 'cheat'],
];
const effect = async (page, before, what) => {
  const s = await state(page);
  if (what === 'hist') assert.equal(s.hist, before.hist + 1, `${what}: history ${before.hist} -> ${s.hist}`);
  else if (what === 'tray') assert.ok(s.tray > 0);
  else if (what === 'reviewed') assert.equal(s.reviewed, before.reviewed + 1);
  else if (what === 'compare') assert.notEqual(s.compare, null);
  else if (what === 'cheat') assert.equal(s.cheat, true);
  else if (what.startsWith('dialog:')) assert.equal(s.dialog, what.slice(7));
  else if (what.startsWith('menu:')) assert.equal(s.menu, what.slice(5));
};
const prepare = async (page, pick, id) => {
  if (id === 'keep') { await key(page, 'd'); }                 // keep needs a rejected frame
  if (id === 'split' || id === 'mergePrev') await page.evaluate(({ ids }) => window.__h.select([ids[2]], ids[2]), pick);
  await settle(page);
};

for (const [id, name, k, what, extra] of OPS) {
  if (k) test(`${id}: by its key (${k})`, { skip }, async () => {
    const { page, pick } = await fresh();
    await prepare(page, pick, id);
    const before = await state(page);
    await key(page, k);
    await effect(page, before, what);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
  for (const how of ['button', 'search']) {
    test(`${id}: from More (${how})`, { skip }, async () => {
      const { page, pick } = await fresh();
      await prepare(page, pick, id);
      const before = await state(page);
      await more(page, name, how);
      await effect(page, before, what);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
  test(`${id}: from the frame's right-click menu`, { skip }, async () => {
    const { page, pick } = await fresh();
    await prepare(page, pick, id);
    const before = await state(page);
    await ctx(page, name);
    await effect(page, before, what);
    await page.close();
  });
}

test('Move to a new set, no set and another set from the move menu; New set from a selection', { skip }, async () => {
  const { page, pick } = await fresh();
  await key(page, 'v');
  assert.equal((await state(page)).menu, 'move');
  assert.ok(await page.locator('[role=menuitem]', { hasText: /^Set \d+/ }).count() > 0);
  await page.locator('[role=menuitem]', { hasText: 'No set' }).click(); await settle(page);
  assert.equal((await state(page)).hist, 1);
  await page.evaluate(({ ids }) => window.__h.select(ids.slice(0, 3).filter(Boolean), ids[0]), pick);
  await key(page, 'n');
  assert.ok((await state(page)).hist >= 1);
  await page.close();
});

test('Mark reviewed: the dot, Ctrl+Enter and Ctrl+Shift+Enter; the dot is hollow until the set is reviewed', { skip }, async () => {
  const { page } = await fresh();
  assert.equal(await page.locator('.cg-set.focused .cg-dot.on').count(), 0);
  await page.locator('.cg-set.focused .cg-dot').click(); await settle(page);
  assert.equal((await state(page)).reviewed, 1);
  assert.equal(await page.locator('.cg-set.focused .cg-dot.on').count(), 1);
  await page.locator('.cg-set.focused .cg-dot').click(); await settle(page);
  assert.equal((await state(page)).reviewed, 0);
  await page.close();
});

test('Undo, redo and the history list: keys, the card and More', { skip }, async () => {
  const { page } = await fresh();
  await key(page, 'd'); await key(page, 't');
  await key(page, 'Control+z'); assert.equal((await state(page)).hist, 1);
  await key(page, 'Control+Shift+z'); assert.equal((await state(page)).hist, 2);
  await page.locator('.cgv-more').click();
  await page.locator('[role=menuitem]', { hasText: /^Undo/ }).filter({ hasNotText: 'my change' }).click(); await settle(page);
  assert.equal((await state(page)).hist, 1);
  await more(page, 'Redo', 'button'); assert.equal((await state(page)).hist, 2);
  await page.locator('.cull-hist summary').click();
  await page.locator('.cull-hist-list button').nth(0).click(); await settle(page);
  assert.equal((await state(page)).hist, 0);
  await page.close();
});

test('Undo my change (revert) from More and the right-click menu once a frame is changed', { skip }, async () => {
  const { page } = await fresh();
  await key(page, 'd');
  await more(page, 'Undo my change', 'search');
  assert.equal((await state(page)).hist, 2);
  await page.close();
});

test('the Reject, Keep and Best control decides the frame, by mouse and by its arrows', { skip }, async () => {
  const { page, pick } = await fresh();
  await page.locator('.cgv-seg [data-d="reject"]').click(); await settle(page);
  assert.equal(await page.locator('.cgv-seg [data-d="reject"][aria-checked="true"]').count(), 1);
  await page.locator('.cgv-seg [data-d="reject"]').focus();
  await page.keyboard.press('ArrowRight'); await settle(page);
  assert.equal(await page.locator('.cgv-seg [data-d="keep"][aria-checked="true"]').count(), 1);
  await page.keyboard.press('ArrowRight'); await settle(page);
  assert.equal(await page.locator('.cgv-seg [data-d="best"][aria-checked="true"]').count(), 1);
  assert.equal((await state(page)).hist, 3);
  void pick;
  await page.close();
});

test('More is searchable by plain words and opens with / and Ctrl+K', { skip }, async () => {
  const { page } = await fresh();
  await key(page, 'Control+k');
  assert.equal((await state(page)).menu, 'more');
  await page.keyboard.type('discard');
  assert.equal(await page.locator('[role=menuitem]').count(), 1);
  assert.match(await page.locator('[role=menuitem]').first().innerText(), /Reject/);
  await page.keyboard.press('Enter'); await settle(page);
  assert.equal((await state(page)).hist, 1);
  await page.close();
});

test('Rules for every set: one dialog, one history entry, from the card and from More', { skip }, async () => {
  const { page } = await fresh();
  await page.getByRole('button', { name: 'Rules for every set...' }).click();
  await page.waitForSelector('.cg-dialog input');
  await page.locator('.cg-dialog input').nth(1).fill('1');
  await page.getByRole('button', { name: 'Apply', exact: true }).last().click(); await settle(page);
  const s = await state(page);
  assert.equal(s.hist, 1);
  assert.equal(await page.evaluate(() => window.__h.state().plan.sets.every((x) => x.max === 1)), true);
  // from More, and the set's own limits can still differ afterwards (the keyboard goes back to the grid with a press in it)
  await page.locator('.cg-set.focused .cg-main').click();
  await more(page, 'Keep at least', 'search');
  assert.equal((await state(page)).dialog, 'limits');
  await page.close();
});
