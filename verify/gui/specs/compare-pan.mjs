// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// The editor's Compare (C): both photos share one zoom and, by default, one pan. Shift + middle-drag (or Shift +
// Space + drag) pans only the pane under the pointer; the offset it leaves is kept by later locked pans and reset by another candidate. Shift +
// middle-drag never draws a straighten line (compareAlign.ts, CandPane.tsx, App.tsx onSpacePanDown).
import assert from 'node:assert/strict';
import { until, pause } from '../support/webdriver.mjs';
import { Blocked } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';

export const COMPARE_COPIES = ['compare-b', 'compare-c'];
const SHIFT = '';
const SPACE = '';

// A's hover canvas is laid exactly over the whole photo (placeLayers), unlike the layers, which are re-framed by renders; B's canvas is its own whole photo
const geometry = () => {
  const rect = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
  const v = document.querySelector('main.viewer');
  const cand = document.querySelector('.cand-pane');
  const cc = cand?.querySelector('canvas');
  return { zoom: v.classList.contains('zoom-in') ? 'in' : 'fit', a: rect(document.querySelector('canvas.hover-preview')),
    pane: rect(cand), b: cc && cc.width ? rect(cc) : null, bLoading: !cc || cc.classList.contains('loading') || !cc.width,
    viewer: rect(v), line: !!document.querySelector('.straighten-line'),
    label: document.querySelector('.split-label.cand')?.textContent?.trim() ?? '', dpr: devicePixelRatio };
};

const moved = (from, to) => ({ ax: to.a.x - from.a.x, ay: to.a.y - from.a.y, bx: to.b.x - from.b.x, by: to.b.y - from.b.y });
const near = (v, want, tol, what) => assert(Math.abs(v - want) <= tol, `${what}: ${v.toFixed(1)} vs ${want} (tolerance ${tol})`);

export async function comparePan(t) {
  if (!(await t.fixtureFiles()).some(n => n.startsWith(COMPARE_COPIES[0]))) throw new Blocked('compare-pan needs the runner\'s copies of the photo');
  await settledPhoto(t);
  const read = () => t.driver.observe(geometry);
  // a view that has stopped moving (the zoom eases, B loads and places itself)
  const still = async (label, ok = () => true) => {
    let last = null, n = 0;
    return until(async () => {
      const g = await read();
      if (!g.a || !g.b || g.bLoading || !ok(g)) { n = 0; last = null; return false; }
      const key = JSON.stringify([g.a, g.b]);
      n = key === last ? n + 1 : 0; last = key;
      return n >= 3 && g;
    }, label, 60000);
  };

  // enter Compare with C: the open photo left, the next photo right
  await t.driver.keys('c');
  const fit = await still('Compare shows both photos', g => g.zoom === 'fit');
  t.measure({ name: 'compare-fit', a: fit.a, b: fit.b, pane: fit.pane });
  await t.evidence('compare-fit');

  // zoom: one click on A zooms both; B grows with A
  const centerOf = r => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const aPane = { x: fit.viewer.x, y: fit.viewer.y, width: fit.pane.x - fit.viewer.x, height: fit.viewer.height };
  await t.driver.point(centerOf(aPane).x, centerOf(aPane).y);
  const zoomed = await still('both photos zoomed in', g => g.zoom === 'in' && g.a.width > fit.a.width * 1.3);
  t.measure({ name: 'zoom-from-A', aGrew: zoomed.a.width / fit.a.width, bGrew: zoomed.b.width / fit.b.width });
  await t.evidence('zoomed-from-A');
  assert(zoomed.b.width > fit.b.width * 1.3, `B grew when A zoomed (${fit.b.width.toFixed(0)} to ${zoomed.b.width.toFixed(0)})`);
  near(zoomed.b.width / zoomed.a.width, 1, 0.03, 'B and A show the same photo at the same scale');
  // the two copies are the same photo, so lined up they sit at the same place in their panes
  const rel = g => ({ ax: g.a.x - g.viewer.x, bx: g.b.x - g.pane.x, ay: g.a.y - g.viewer.y, by: g.b.y - g.pane.y });
  const lined = g => { const r = rel(g); return { x: r.bx - r.ax, y: r.by - r.ay }; };
  near(lined(zoomed).x, 0, 3, 'lined up before any pan (x)'); near(lined(zoomed).y, 0, 3, 'lined up before any pan (y)');

  // locked pan: a plain left-drag on A moves both photos by the same amount
  const aMid = centerOf(aPane), bMid = centerOf(zoomed.pane);
  await t.driver.drag(aMid, { x: aMid.x - 90, y: aMid.y - 50 });
  const p1 = await still('locked pan settled');
  const m1 = moved(zoomed, p1);
  t.measure({ name: 'locked-pan-A', ...m1 });
  near(m1.ax, -90, 8, 'A moved by the drag (x)'); near(m1.ay, -50, 8, 'A moved by the drag (y)');
  near(m1.bx, m1.ax, 3, 'B moved with A (x)'); near(m1.by, m1.ay, 3, 'B moved with A (y)');
  await t.evidence('locked-pan');
  // and a drag that starts on B moves both too
  await t.driver.drag(bMid, { x: bMid.x + 40, y: bMid.y + 20 });
  const p2 = await still('locked pan from B settled');
  const m2 = moved(p1, p2);
  t.measure({ name: 'locked-pan-B', ...m2 });
  near(m2.bx, 40, 8, 'B moved by the drag (x)'); near(m2.ax, m2.bx, 3, 'A moved with B (x)'); near(m2.ay, m2.by, 3, 'A moved with B (y)');

  // Shift + Space + drag on B: only B moves. (Shift + middle-drag is the same pan; it is driven last, below:
  // WebKitWebDriver delivers the middle button's press but not its release, so the page keeps it held)
  await t.driver.keyDown(SHIFT);
  await t.driver.keyDown(SPACE);
  try { await t.driver.drag(bMid, { x: bMid.x + 70, y: bMid.y + 30 }); }
  finally { await t.driver.keyUp(SPACE); await t.driver.keyUp(SHIFT); }
  const s1 = await still('single-pane pan settled');
  const m3 = moved(p2, s1);
  t.measure({ name: 'solo-pan-B', ...m3, line: s1.line });
  await t.evidence('solo-pan');
  near(m3.bx, 70, 8, 'B moved by the Shift + Space drag (x)'); near(m3.by, 30, 8, 'B moved by the Shift + Space drag (y)');
  near(m3.ax, 0, 2, 'A stayed (x)'); near(m3.ay, 0, 2, 'A stayed (y)');
  assert(!s1.line, 'Shift + Space drag drew no straighten line');
  const gap = lined(s1);
  assert(Math.abs(gap.x) > 40, `the photos are now offset (${gap.x.toFixed(1)} px)`);

  // a locked pan afterwards keeps the offset
  await t.driver.drag(aMid, { x: aMid.x + 30, y: aMid.y + 20 });
  const l2 = await still('locked pan after the offset settled');
  const m4 = moved(s1, l2);
  t.measure({ name: 'locked-pan-after-offset', ...m4, gap: lined(l2) });
  near(m4.ax, 30, 8, 'A moved by the locked drag'); near(m4.bx, m4.ax, 3, 'B moved with A (x)'); near(m4.by, m4.ay, 3, 'B moved with A (y)');
  near(lined(l2).x, gap.x, 3, 'the offset stayed (x)'); near(lined(l2).y, gap.y, 3, 'the offset stayed (y)');

  // another candidate lines the photos up again
  const before = (await read()).label;
  await t.driver.keys('');
  let changed = await until(async () => { const g = await read(); return g.label !== before && g.label ? g : false; }, 'next candidate', 5000)
    .catch(() => null);
  if (!changed) {
    await t.driver.keys('');
    changed = await until(async () => { const g = await read(); return g.label !== before && g.label ? g : false; }, 'previous candidate', 10000);
  }
  const reset = await still('new candidate placed');
  t.measure({ name: 'candidate-changed', from: before, to: reset.label, lined: lined(reset) });
  await t.evidence('candidate-changed');
  near(lined(reset).x, 0, 3, 'the offset is gone with the candidate (x)'); near(lined(reset).y, 0, 3, 'the offset is gone with the candidate (y)');

  // zoom out and in from B: a click on B zooms both
  const back = reset.pane;
  await t.driver.point(centerOf(back).x, centerOf(back).y);
  const out = await still('back at Fit', g => g.zoom === 'fit');
  t.measure({ name: 'back-to-fit', a: out.a.width, b: out.b.width });
  assert(out.a.width < reset.a.width * 0.8 && out.b.width < reset.b.width * 0.8, 'both photos shrank back to Fit');
  await t.driver.point(centerOf(out.pane).x, centerOf(out.pane).y);
  const again = await still('zoomed in from B', g => g.zoom === 'in' && g.b.width > out.b.width * 1.3);
  t.measure({ name: 'zoom-from-B', aGrew: again.a.width / out.a.width, bGrew: again.b.width / out.b.width });
  assert(again.a.width > out.a.width * 1.3, 'A grew when B was clicked');
  // last, as its release never arrives: Shift + middle-drag on B moves only B and draws no straighten line
  const h0 = await still('before the middle-button pan');
  await t.driver.keyDown(SHIFT);
  try {
    await t.driver.middleHold(centerOf(again.pane), { x: centerOf(again.pane).x - 50, y: centerOf(again.pane).y - 20 });
    await pause(400);
    const held = await read();
    const mh = moved(h0, held);
    t.measure({ name: 'solo-pan-middle', ...mh, line: held.line });
    await t.evidence('middle-hold');
    assert(!held.line, 'no straighten line while Shift + middle is held');
    near(mh.bx, -50, 8, 'B moved by the Shift + middle-drag (x)'); near(mh.ax, 0, 2, 'A stayed during the Shift + middle-drag (x)');
  } finally { await t.driver.keyUp(SHIFT); }
  await pause(100);
}
