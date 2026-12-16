// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Editor Compare (C) of two photos of one picture at different pixel sizes (issue #143): A is 8160 px wide, B the same
// picture at 800 px. B must never shrink while A zooms in from Fit (it keeps its own Fit until the shared scale
// reaches it), is centred in its pane where it fits, and is never drawn above its own pixels up to 1:1.
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { Blocked, textButton } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';

export const COMPARE_SIZES_SOURCE = 'P9302165.JPG';
export const COMPARE_SIZES_COPIES = ['cz2-a.jpg', 'cz2-b.jpg'];
export const COMPARE_SIZES_A_WIDTH = 8160;
export const COMPARE_SIZES_B_LONG_EDGE = 800;

const geometry = () => {
  const rect = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
  const v = document.querySelector('main.viewer');
  const pane = document.querySelector('.cand-pane');
  const cc = pane?.querySelector('canvas');
  return { zoom: v.classList.contains('zoom-in') ? 'in' : 'fit', a: rect(document.querySelector('canvas.hover-preview')),
    pane: rect(pane), viewer: rect(v), b: cc && cc.width ? rect(cc) : null, bBitmap: cc ? cc.width : 0,
    bLoading: !cc || cc.classList.contains('loading') || !cc.width, dpr: devicePixelRatio };
};

export async function compareZoomSizes(t) {
  if (!(await t.fixtureFiles()).some(n => n.startsWith('cz2-b'))) throw new Blocked('compare-zoom-sizes needs the runner\'s two JPEG copies');
  await settledPhoto(t);
  const read = () => t.driver.observe(geometry);
  const still = async (label, ok = () => true, ms = 90000) => {
    let last = null, n = 0;
    return until(async () => {
      const g = await read();
      if (!g.a || !g.b || g.bLoading || !ok(g)) { n = 0; last = null; return false; }
      const key = JSON.stringify([g.a, g.b, g.bBitmap]);
      n = key === last ? n + 1 : 0; last = key;
      return n >= 4 && g;
    }, label, ms);
  };
  const samples = [];
  const take = (name, g) => {
    // A's scale in device pixels per photo pixel, B's drawn size in its own pixels
    const s = { name, aScale: g.a.width * g.dpr / COMPARE_SIZES_A_WIDTH, bWidth: g.b.width, bHeight: g.b.height,
      bDevice: g.b.width * g.dpr, bBitmap: g.bBitmap, dpr: g.dpr,
      centreDx: g.b.x + g.b.width / 2 - (g.pane.x + g.pane.width / 2), centreDy: g.b.y + g.b.height / 2 - (g.pane.y + g.pane.height / 2),
      fitsX: g.b.width <= g.pane.width + 0.5, fitsY: g.b.height <= g.pane.height + 0.5 };
    samples.push(s); t.measure(s);
    return s;
  };

  await t.driver.keys('c');
  const fit = await still('Compare shows both photos at Fit', g => g.zoom === 'fit');
  take('fit', fit);
  await t.evidence('compare-zoom-sizes-fit');

  // gradual zoom from A's pane centre: small steps just past Fit (the old drop), then larger ones through 1:1
  const centre = { x: fit.viewer.x + (fit.pane.x - fit.viewer.x) / 2, y: fit.viewer.y + fit.viewer.height / 2 };
  let prevA = fit.a.width;
  // plain wheel events zoom about 4% each at the cap (no modifier: WebKitWebDriver releases a held ctrl before the scroll)
  for (let i = 0, notches = [1, 1, 1, 1, 3]; i < 40; i++) {
    const n = notches[i] ?? 5;
    for (let k = 0; k < n; k++) await t.driver.wheel(centre.x, centre.y, -50);
    let g;
    try { g = await still(`wheel step ${i + 1}`, x => x.zoom === 'in' && x.a.width > prevA * 1.005, 20000); }
    catch (e) { if (i === 0) throw e; continue; }
    prevA = g.a.width;
    take(`wheel-${i + 1}`, g);
    if (i === 2) await t.evidence('compare-zoom-sizes-wheel');
    if (g.a.width * g.dpr > COMPARE_SIZES_A_WIDTH * 1.3) break;
  }

  // the Navigator's own steps
  for (const [label, key] of [['Fit', 'fit2'], ['Fill', 'fill'], ['1:1', 'one']]) {
    await textButton(t, '.nav-zooms', label);
    const g = await still(`${label}: both photos settled`, x => label === 'Fit' ? x.zoom === 'fit' : x.zoom === 'in');
    take(key, g);
    await t.evidence(`compare-zoom-sizes-${key}`);
  }

  // B never shrinks as A's scale rises
  const byScale = [...samples].sort((p, q) => p.aScale - q.aScale);
  for (let i = 1; i < byScale.length; i++)
    assert(byScale[i].bWidth >= byScale[i - 1].bWidth - 1,
      `B shrank from ${byScale[i - 1].bWidth.toFixed(1)} (${byScale[i - 1].name}) to ${byScale[i].bWidth.toFixed(1)} px (${byScale[i].name})`);
  for (const s of samples) {
    if (s.fitsX) assert(Math.abs(s.centreDx) <= 1, `${s.name}: B is ${s.centreDx.toFixed(2)} px off the pane centre (x)`);
    if (s.fitsY) assert(Math.abs(s.centreDy) <= 1, `${s.name}: B is ${s.centreDy.toFixed(2)} px off the pane centre (y)`);
    // no upscale of B past its own pixels while A is at or under 1:1
    if (s.aScale <= 1.005) assert(s.bDevice <= COMPARE_SIZES_B_LONG_EDGE * 1.01 + 1, `${s.name}: B drawn at ${s.bDevice.toFixed(1)} device px, its own width is ${COMPARE_SIZES_B_LONG_EDGE}`);
  }
  const one = samples.find(s => s.name === 'one');
  assert(Math.abs(one.aScale - 1) <= 0.01, `1:1 is A at its own pixels (${one.aScale.toFixed(3)})`);
  assert(Math.abs(one.bDevice - COMPARE_SIZES_B_LONG_EDGE) <= 8, `B at 1:1 is its own size (${one.bDevice.toFixed(1)} device px)`);
}
