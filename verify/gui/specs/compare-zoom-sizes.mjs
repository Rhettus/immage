// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Editor Compare (C) of two photos of one picture at different pixel sizes (issue #143): A is 8160 px wide, B the same
// picture at 800 px. B grows proportionally with A by their Fit ratio so both scale smoothly together, is centred in its
// pane where it fits, and panning A to the edge keeps both photos contained inside their panes.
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
  const paneA = document.querySelector('.after-pane');
  const pane = document.querySelector('.cand-pane');
  const cc = pane?.querySelector('canvas');
  return { zoom: v.classList.contains('zoom-in') ? 'in' : 'fit', a: rect(document.querySelector('canvas.hover-preview')),
    paneA: rect(paneA), pane: rect(pane), viewer: rect(v), b: cc && cc.width ? rect(cc) : null, bBitmap: cc ? cc.width : 0,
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

  // B grows monotonically and proportionally with A's scale (by their Fit ratio)
  const fitSample = samples.find(s => s.name === 'fit');
  const byScale = [...samples].sort((p, q) => p.aScale - q.aScale);
  for (let i = 1; i < byScale.length; i++)
    assert(byScale[i].bWidth >= byScale[i - 1].bWidth - 1,
      `B shrank from ${byScale[i - 1].bWidth.toFixed(1)} (${byScale[i - 1].name}) to ${byScale[i].bWidth.toFixed(1)} px (${byScale[i].name})`);
  for (const s of samples) {
    if (s.fitsX) assert(Math.abs(s.centreDx) <= 1, `${s.name}: B is ${s.centreDx.toFixed(2)} px off the pane centre (x)`);
    if (s.fitsY) assert(Math.abs(s.centreDy) <= 1, `${s.name}: B is ${s.centreDy.toFixed(2)} px off the pane centre (y)`);
    const expectedB = fitSample.bWidth * (s.aScale / fitSample.aScale);
    assert(Math.abs(s.bWidth - expectedB) <= Math.max(4, expectedB * 0.025),
      `${s.name}: B width ${s.bWidth.toFixed(1)} px != proportional ${expectedB.toFixed(1)} px`);
  }
  const one = samples.find(s => s.name === 'one');
  assert(Math.abs(one.aScale - 1) <= 0.01, `1:1 is A at its own pixels (${one.aScale.toFixed(3)})`);
  assert(one.bWidth > fitSample.bWidth * 2, `B grew with A at 1:1 (${one.bWidth.toFixed(1)} vs Fit ${fitSample.bWidth.toFixed(1)} px)`);

  // Panning A past its corner at 1:1 must keep A (and B) flush with their pane edges, never leaving a gray void
  const br = { x: Math.round(fit.paneA.x + fit.paneA.width - 20), y: Math.round(fit.paneA.y + fit.paneA.height - 20) };
  const tl = { x: Math.round(fit.paneA.x + 20), y: Math.round(fit.paneA.y + 20) };
  for (let i = 0; i < 6; i++) await t.driver.drag(br, tl, 25);
  const pannedBR = await still('panned to bottom-right edge', x => x.zoom === 'in');
  await t.evidence('compare-zoom-sizes-pan-br');
  assert(pannedBR.a.x <= pannedBR.paneA.x + 1 && pannedBR.a.x + pannedBR.a.width >= pannedBR.paneA.x + pannedBR.paneA.width - 1,
    `A slipped out of its pane horizontally (a=[${pannedBR.a.x.toFixed(1)}..${(pannedBR.a.x + pannedBR.a.width).toFixed(1)}], pane=[${pannedBR.paneA.x.toFixed(1)}..${(pannedBR.paneA.x + pannedBR.paneA.width).toFixed(1)}])`);
  assert(pannedBR.a.y <= pannedBR.paneA.y + 1 && pannedBR.a.y + pannedBR.a.height >= pannedBR.paneA.y + pannedBR.paneA.height - 1,
    `A slipped out of its pane vertically (a=[${pannedBR.a.y.toFixed(1)}..${(pannedBR.a.y + pannedBR.a.height).toFixed(1)}], pane=[${pannedBR.paneA.y.toFixed(1)}..${(pannedBR.paneA.y + pannedBR.paneA.height).toFixed(1)}])`);
  for (let i = 0; i < 10; i++) await t.driver.drag(tl, br, 25);
  const pannedTL = await still('panned to top-left edge', x => x.zoom === 'in');
  assert(pannedTL.a.x <= pannedTL.paneA.x + 1 && pannedTL.a.x + pannedTL.a.width >= pannedTL.paneA.x + pannedTL.paneA.width - 1,
    `A slipped out of its pane horizontally at top-left`);
  assert(pannedTL.a.y <= pannedTL.paneA.y + 1 && pannedTL.a.y + pannedTL.a.height >= pannedTL.paneA.y + pannedTL.paneA.height - 1,
    `A slipped out of its pane vertically at top-left`);
}
