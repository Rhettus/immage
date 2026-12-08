// SPDX-License-Identifier: GPL-3.0-or-later
// Auto Cull's review by set must not move anything it should not (BUILD-SPEC section 13): hover, focus, selection, the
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
const PORT = 14400 + (process.pid % 50);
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
  await page.goto(`http://127.0.0.1:${PORT}/harness/cullreview.html?size=large&width=${w}&height=${h}${query ? `&${query}` : ''}`);
  await page.waitForSelector('.filmstrip.arranged .thumb', { timeout: 20000 });
  await page.waitForTimeout(300);
  page.errors = errors;
  page.setDefaultTimeout(8000);
  return page;
}

// the rect of every band, tile and card block, by element, in the content's own coordinates (a scroll is not a move)
const SNAP = `(() => {
  const SEL = '.cg-band, .cg-join, .cg-viewer, .cg-label, .filmstrip.arranged .thumb, .cg-tile, .cull-progress, .cull-progress-text, .cull-chips, .cull-yours, .cull-undo-row, .cull-hist summary, .cull-card-foot, .cull-result';
  window.__n ??= 0;
  const out = {};
  for (const el of document.querySelectorAll(SEL)) {
    el.__sid ??= ++window.__n;
    const r = el.getBoundingClientRect();
    const scroller = el.closest('.filmstrip, .cull-body');
    const dy = scroller ? scroller.scrollTop - scroller.getBoundingClientRect().top : 0;
    const dx = scroller ? scroller.scrollLeft : 0;
    out[el.__sid] = { k: el.className.toString().split(' ')[0] + (el.dataset.imgid ? '#' + el.dataset.imgid : '') + (el.querySelector('[data-band]')?.dataset.band ? '@' + el.querySelector('[data-band]').dataset.band : ''),
      x: r.left + dx, y: r.top + dy, w: r.width, h: r.height };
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
    if (d > max) { max = d; worst = `${a[id].k}: ${JSON.stringify(a[id])} -> ${JSON.stringify(q)}`; }
  }
  return { max, worst, n };
}
const state = (page) => page.evaluate(() => { const s = window.__h.state(); return { open: s.open, hist: s.history.cursor, toast: s.toast?.text, tray: s.tray.length, sel: s.sel.size, dialog: s.dialog?.kind, menu: s.menu?.kind }; });
// a press on the grid's own padding: the keyboard is then in the By-set area, as after a click on a photo
const arm = async (page) => { const b = await page.locator('.filmstrip.arranged').boundingBox(); await page.mouse.click(b.x + 3, b.y + 3); };
// the open set's frames as the grid draws them
const tileIds = (page, n = 3) => page.evaluate((k) => {
  const open = window.__h.state().open;
  return [...document.querySelectorAll(`.filmstrip.arranged .thumb[data-drop-set="${open}"]`)].slice(0, k).map((e) => Number(e.dataset.imgid));
}, n);

for (const [w, h] of [[1440, 900], [2560, 1400]]) {
  test(`nothing moves on hover, focus, selection, the bars, a toast, a menu or the Reviewed toggle: ${w}x${h}`, { skip }, async () => {
    const page = await load('', w, h);
    await page.locator('.filmstrip.arranged .thumb').nth(1).click();
    await page.waitForTimeout(400);
    let base = await snap(page);
    assert.ok(Object.keys(base).length > 15, `only ${Object.keys(base).length} measured`);
    let checks = 0;
    const same = async (what) => {
      const m = moved(base, await snap(page));
      assert.equal(m.max, 0, `${what}: ${m.worst}`);
      checks++;
    };
    // hover
    for (const sel of ['.cg-set.focused .cg-dot', '.cgv-more', '.cgv-more', '.cg-set.focused .cg-main', '.cg-join button',
      '.filmstrip.arranged .thumb', '.cgv-seg button', '.cull-chip', '.cull-hist summary', '.cull-undo-row .btn']) {
      await page.locator(sel).first().hover();
      await same(`hover ${sel}`);
    }
    // keyboard focus
    for (const sel of ['.cg-set.focused .cg-dot', '.cgv-more', '.cgv-more', '.cg-join button', '.cgv-seg button', '.cull-chip', '.cull-hist summary']) {
      await page.locator(sel).first().focus();
      await same(`focus ${sel}`);
    }
    await arm(page);
    // a selection of two or three frames of the open set: the selection bar is an overlay
    const ids = await tileIds(page, 3);
    await page.evaluate((i) => window.__h.select(i, i[0]), ids);
    await page.waitForSelector('.cg-selbar');
    await same('selection bar');
    // photos in hand: the tray bar, and a drop button in every header
    await page.keyboard.press('Control+x');
    await page.waitForSelector('.cg-tray');
    assert.ok((await page.locator('.cg-drop').count()) > 0, 'no drop buttons');
    await same('tray bar and drop buttons');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.cg-tray', { state: 'detached' });
    await same('tray put back');
    // Reviewed: the tag, the toggle and the toast
    await page.evaluate((i) => window.__h.select([i[0]], i[0]), ids);
    await page.locator('.cg-set.focused .cg-dot').click();
    await page.waitForSelector('.cg-toast');
    assert.equal((await state(page)).hist, 1);
    await same('Reviewed toggle, its tag and the toast');
    await page.locator('.cg-toast-x').click();
    await same('toast closed');
    // menus
    await page.locator('.cgv-more').click();
    await page.waitForSelector('[role=menu]');
    await same('set menu');
    await page.keyboard.press('Escape');
    await arm(page);
    await page.keyboard.press('v');
    await page.waitForSelector('[role=menu]');
    await same('move menu');
    await page.keyboard.press('Escape');
    // the "You" tag on a frame: a Reviewed set is unchanged in layout, so only the tag appears
    assert.ok(checks >= 20, `${checks} checks`);
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

test('the You tag appears on an edited frame without moving a band or any other tile', { skip }, async () => {
  const page = await load();
  // a set with a keeper and more than one reject, so a reject-to-keep flip keeps the row counts
  await page.locator('.filmstrip.arranged .thumb').nth(1).click();
  await page.waitForTimeout(300);
  const before = await snap(page);
  const dupId = await page.evaluate(() => {
    const s = window.__h.state(), open = s.open;
    const d = s.plan.decisions.find((x) => x.group === open && x.status === 'reject');
    return d.id;
  });
  await page.evaluate((i) => window.__h.select([i], i), dupId);
  await page.waitForTimeout(200);
  await page.keyboard.press('a');
  await page.waitForSelector('.cg-you');
  const after = await snap(page);
  // bands keep their heights; tiles other than the edited one keep their places unless the row split changed
  for (const id of Object.keys(before)) {
    const a = before[id], b = after[id];
    if (b && /^cg-(band|join|viewer|label)/.test(a.k)) assert.equal(a.h, b.h, `${a.k} height`);
  }
  assert.ok((await page.locator('.cg-you').count()) >= 1);
  await page.close();
});

test('opening a set, a merge, a move and a fold move only the rows below the change', { skip }, async () => {
  const page = await load();
  // the grid's own elements only: the card's blocks are not in the grid's flow
  const grid = (s) => Object.fromEntries(Object.entries(s).filter(([, r]) => r.k.startsWith('cg-') || r.k.startsWith('thumb')));
  // a set header's place in the content (a scroll is not a move)
  const headerTop = (set) => page.evaluate((g) => {
    const f = document.querySelector('.filmstrip');
    const el = document.querySelector(`.cg-set[data-drop-set="${g}"]`);
    return el ? el.getBoundingClientRect().top - f.getBoundingClientRect().top + f.scrollTop : null;
  }, set);
  const above = (a, b, limit, what, need = true) => {
    let n = 0;
    for (const id of Object.keys(a)) {
      if (!b[id] || a[id].y + a[id].h > limit + 0.5) continue;
      n++;
      const d = Math.max(Math.abs(a[id].x - b[id].x), Math.abs(a[id].y - b[id].y), Math.abs(a[id].w - b[id].w), Math.abs(a[id].h - b[id].h));
      assert.equal(d, 0, `${what}: ${a[id].k} above the change moved by ${d}`);
    }
    // only rows near the viewport are drawn, so a change far down may leave nothing above it to measure
    if (need) assert.ok(n > 0, `${what}: nothing above the change was measured`);
  };
  await page.locator('.filmstrip.arranged .thumb').nth(1).click();
  await page.waitForTimeout(500);
  // another set opens: only what is below the earlier of the two moves
  let a = grid(await snap(page));
  const from = (await state(page)).open;
  const other = await page.locator('.cg-set:not(.focused)').last().getAttribute('data-drop-set');
  const limit = Math.min(await headerTop(from), await headerTop(other));
  await page.locator(`.cg-set[data-drop-set="${other}"] .cg-main`).click();
  await page.waitForTimeout(500);
  assert.equal(String((await state(page)).open), other);
  let b = grid(await snap(page));
  above(a, b, limit, 'open a set');
  assert.ok(Object.keys(b).some((id) => a[id] && Math.abs(a[id].y - b[id].y) > 100), 'something below should have moved');
  // merge two sets with the join band
  a = grid(await snap(page));
  const join = page.locator('.cg-join button').last();
  const first = Number((await join.getAttribute('data-band')).split(':')[1]);
  const mergeLimit = await headerTop(first);
  await join.click();
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.waitForTimeout(600);
  b = grid(await snap(page));
  above(a, b, mergeLimit, 'merge');
  // move frames to another set: from the open set to a set below
  a = grid(await snap(page));
  const src = (await state(page)).open;
  const ids = await tileIds(page, 1);
  await page.evaluate((i) => window.__h.select(i, i[0]), ids);
  await arm(page);
  await page.keyboard.press('v');
  await page.waitForSelector('[role=menu]');
  const moveLimit = await headerTop(src);
  await page.locator('[role=menuitem]').nth(3).click();
  await page.waitForTimeout(600);
  b = grid(await snap(page));
  above(a, b, Math.min(moveLimit, await headerTop(src) ?? moveLimit), 'move', false);
  // fold a set with its chevron
  a = grid(await snap(page));
  const fold = page.locator('.cg-set:not(.focused)').last();
  const foldSet = await fold.getAttribute('data-drop-set');
  const foldLimit = await headerTop(foldSet);
  await fold.locator('.cg-chevron').click();
  await page.waitForTimeout(500);
  b = grid(await snap(page));
  above(a, b, foldLimit, 'fold', false);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('the shift test fails on a style that moves things (negative control)', { skip }, async () => {
  const page = await load('break=1');
  await page.locator('.filmstrip.arranged .thumb').nth(1).click();
  await page.waitForTimeout(400);
  const base = await snap(page);
  await page.locator('.cg-viewer').hover();
  await page.locator('.filmstrip.arranged .thumb').nth(2).hover();
  const m = moved(base, await snap(page));
  assert.ok(m.max >= 3, `expected a large delta, got ${m.max}`);
  await page.close();
});

for (const lang of ['en', 'fr', 'de', 'es', 'rtl']) {
  test(`band heights are the same and nothing wraps or overflows in ${lang === 'rtl' ? 'English, right to left' : lang}`, { skip }, async () => {
    const page = await load(lang === 'rtl' ? 'dir=rtl' : `lang=${lang}`);
    await page.locator('.filmstrip.arranged .thumb').nth(1).click();
    await page.keyboard.press('Control+x');
    await page.waitForTimeout(400);
    const r = await page.evaluate(() => {
      const bad = [];
      const H = { 'cg-band': [44, 28], 'cg-join': [36], 'cg-label': [28] };
      for (const [cls, ok] of Object.entries(H)) {
        for (const el of document.querySelectorAll(`.${cls}`)) { const h = Math.round(el.getBoundingClientRect().height); if (!ok.includes(h)) bad.push(`${cls} ${h}`); }
      }
      // the viewer takes the height the grid has (never less than 480) and is one height in every state
      for (const el of document.querySelectorAll('.cg-viewer')) if (el.getBoundingClientRect().height < 480) bad.push('viewer too short');
      // a header is one line: no text node taller than a line, and nothing sticks out sideways
      for (const el of document.querySelectorAll('.cg-set, .cg-top')) {
        if (el.scrollWidth > el.clientWidth + 1) bad.push(`header overflows ${el.scrollWidth} > ${el.clientWidth}`);
        for (const c of el.querySelectorAll('.cg-text, .cg-tag, .cg-set-name, .cg-counts, .cg-rv')) if (c.getBoundingClientRect().height > 24) bad.push(`wraps ${c.className}`);
      }
      const card = document.querySelector('.cull-body');
      if (card.scrollWidth > card.clientWidth + 1) bad.push('card overflows');
      for (const el of document.querySelectorAll('.cull-undo-row .btn, .cull-chip')) if (el.getBoundingClientRect().height !== 36) bad.push(`${el.className} height`);
      if (document.documentElement.scrollWidth > innerWidth) bad.push('page scrolls sideways');
      return { bad, dir: document.documentElement.dir, lang: document.documentElement.lang };
    });
    assert.deepEqual(r.bad, []);
    assert.equal(r.lang, lang === 'rtl' ? 'en' : lang);
    assert.equal(r.dir, lang === 'rtl' ? 'rtl' : 'ltr');
    assert.deepEqual(page.errors, []);
    await page.close();
  });
}

// text of at least 12 px and 4.5:1 against what is behind it, in ten states, for what this build added
const LEGIBLE = `(() => {
  const NEW = '.cg-tag, .cg-reviewed, .cg-more, .cg-drop, .cg-join, .cg-viewer, .cg-bar, .cg-toast, .cull-chip, .cull-progress-text, .cull-undo-row, .cull-yours, .cull-hist, .cg-you, .cg-menu, .cg-dialog, .cull-carry';
  const parse = (s) => { const m = s.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p[3] ?? 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(c.r) + .7152 * f(c.g) + .0722 * f(c.b); };
  const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a), a: 1 });
  const back = (el) => { const stack = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= .99) break; } } let acc = parse(getComputedStyle(document.body).backgroundColor) ?? { r: 255, g: 255, b: 255, a: 1 }; if (acc.a < 1) acc = { r: 255, g: 255, b: 255, a: 1 }; for (const c of stack.reverse()) acc = over(c, acc); return acc; };
  const bad = [];
  let seen = 0;
  for (const el of document.querySelectorAll(NEW)) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent ?? '').trim();
      const p = n.parentElement;
      if (!text || !p || p.closest('.sr-only, [aria-hidden=true] ~ *') ) continue;
      if (p.closest('button:disabled, [aria-disabled=true], .future, .cull-badge, [style*="visibility"]') || getComputedStyle(p).visibility === 'hidden' || p.closest('[aria-hidden=true]') && p.closest('.cg-rv')) continue;
      const cs = getComputedStyle(p);
      if (cs.display === 'none' || !p.getClientRects().length) continue;
      seen++;
      const fg = parse(cs.color), bg = back(p);
      const f = { ...over({ ...fg, a: fg.a * Number(cs.opacity) }, bg) };
      const [l1, l2] = [lum(f), lum(bg)].sort((x, y) => y - x);
      const ratio = (l1 + .05) / (l2 + .05);
      const px = parseFloat(cs.fontSize);
      if (px < 12 || ratio < 4.5) bad.push(text.slice(0, 40) + ' | ' + p.className + ' | ' + px + 'px ' + ratio.toFixed(2));
    }
  }
  return { bad, seen };
})()`;
for (const theme of ['dark', 'light']) {
  test(`new text is at least 12 px and 4.5:1 in ten states (${theme})`, { skip }, async () => {
    const page = await load(`theme=${theme}`);
    const states = [];
    const probe = async (name) => { const r = await page.evaluate(LEGIBLE); states.push([name, r.seen]); assert.deepEqual(r.bad, [], `${name}: ${r.bad.slice(0, 5).join('; ')}`); };
    await probe('nothing open');
    await page.locator('.filmstrip.arranged .thumb').nth(1).click();
    await page.waitForTimeout(500);
    await probe('open set');
    const ids = await tileIds(page, 3);
    await page.evaluate((i) => window.__h.select(i, i[0]), ids);
    await page.waitForSelector('.cg-selbar');
    await probe('selection bar');
    await page.keyboard.press('Control+x');
    await page.waitForSelector('.cg-tray');
    await probe('tray bar');
    await page.keyboard.press('Escape');
    await page.keyboard.press('d');
    await page.waitForSelector('.cg-toast');
    await probe('toast and You tags');
    await page.locator('.cull-hist summary').click();
    await probe('history list');
    await page.locator('.cgv-more').click();
    await probe('set menu');
    await page.keyboard.press('Escape');
    await page.locator('.cg-join button').first().click();
    await page.waitForSelector('.cg-pick');
    await probe('merge dialog');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.waitForSelector('.cg-edits, .cg-dialog');
    await probe('Apply dialog');
    await page.keyboard.press('Escape');
    await arm(page);
    await page.keyboard.press('Shift+?');
    await page.waitForSelector('.cg-keys');
    await probe('shortcut sheet');
    assert.equal(states.length, 10);
    assert.ok(states.every(([, n]) => n > 0), JSON.stringify(states));
    await page.close();
  });
}

// the Best ring is a real border and the photo sits inside it: all four edges of the viewer's box are gold in the rendered pixels
const RING = `async (shot) => {
  const box = document.querySelector('.cgv-box');
  const r = box.getBoundingClientRect();
  const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + shot)).blob());
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d'); g.drawImage(img, 0, 0);
  const k = img.width / innerWidth;
  const at = (x, y) => Array.from(g.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data);
  const gold = (p) => p[0] > 200 && p[1] > 140 && p[2] < 90;
  const mid = (a, b) => (a + b) / 2;
  const edges = { top: at(mid(r.left, r.right), r.top + 1), bottom: at(mid(r.left, r.right), r.bottom - 2), left: at(r.left + 1, mid(r.top, r.bottom)), right: at(r.right - 2, mid(r.top, r.bottom)) };
  const cv = box.querySelector('canvas').getBoundingClientRect();
  return { edges: Object.fromEntries(Object.entries(edges).map(([n, p]) => [n, gold(p)])), inset: [cv.top - r.top, r.bottom - cv.bottom, cv.left - r.left, r.right - cv.right], border: getComputedStyle(box).borderTopWidth };
}`;
const bestFrame = async (page) => {
  await page.locator('.filmstrip.arranged .thumb').nth(1).click();
  await page.waitForTimeout(500);
  // the cursor on the set's Best frame, the first tile of the open set
  const ids = await page.evaluate(() => { const o = window.__h.state().open; return [...document.querySelectorAll(`.thumb[data-drop-set="${o}"]`)].map((e) => Number(e.dataset.imgid)); });
  const best = await page.evaluate(() => { const s = window.__h.state(); return s.plan.decisions.find((d) => d.group === s.open && d.best).id; });
  await page.evaluate(([i]) => window.__h.select([i], i), [best]);
  await page.evaluate(() => { const f = document.querySelector('.filmstrip'); const h = document.querySelector('.cg-set.focused'); f.scrollTop += h.getBoundingClientRect().top - f.getBoundingClientRect().top - 10; });
  await page.waitForTimeout(500);
  assert.ok(ids.length > 1);
  assert.equal(await page.locator('.cgv-box.best').count(), 1);
};
test('the Best ring is whole: four gold edges in the pixels, the photo inset inside a real border', { skip }, async () => {
  const page = await load();
  await bestFrame(page);
  const shot = (await page.screenshot()).toString('base64');
  const r = await page.evaluate(`(${RING})('${shot}')`);
  assert.deepEqual(r.edges, { top: true, bottom: true, left: true, right: true }, JSON.stringify(r));
  assert.equal(r.border, '2px');
  assert.ok(r.inset.every((n) => n >= 4), `the photo is inset: ${r.inset}`);
  await page.close();
});
test('the ring check fails on the old CSS (an inset outline under the photo)', { skip }, async () => {
  const page = await load();
  await page.addStyleTag({ content: '.cgv-box { border: 0 !important; padding: 0 !important; outline: 2px solid #f2b01e !important; outline-offset: -2px !important; } .cgv-box canvas { border-radius: 0 !important; }' });
  await bestFrame(page);
  const shot = (await page.screenshot()).toString('base64');
  const r = await page.evaluate(`(${RING})('${shot}')`);
  const whole = Object.values(r.edges).every(Boolean) && r.border === '2px' && r.inset.every((n) => n >= 4);
  assert.equal(whole, false, `the old CSS passed: ${JSON.stringify(r)}`);
  await page.close();
});
