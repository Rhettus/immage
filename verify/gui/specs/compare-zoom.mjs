// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// The editor's Compare (C) shares A's zoom, each photo at the same scale of its own pixels. For two unedited RAWs of one
// camera, B must be drawn as large as A at Fit, 1:1 and Fill: B's zoomed bitmap is the rendered RAW, not the camera's
// smaller embedded JPEG (issue #143; engine/library.c _source_preview).
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { Blocked } from '../support/scenario.mjs';
import { textButton } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';

export const COMPARE_ZOOM_RAWS = ['DSC07771.ARW', 'DSC07779.ARW'];
export const COMPARE_ZOOM_COPIES = ['cz-a', 'cz-b'];

const geometry = () => {
  const rect = e => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; };
  const v = document.querySelector('main.viewer');
  const cc = document.querySelector('.cand-pane canvas');
  return { zoom: v.classList.contains('zoom-in') ? 'in' : 'fit', a: rect(document.querySelector('canvas.hover-preview')),
    b: cc && cc.width ? rect(cc) : null, bBitmap: cc ? cc.width : 0, bLoading: !cc || cc.classList.contains('loading') || !cc.width,
    dpr: devicePixelRatio };
};

export async function compareZoom(t) {
  if (!(await t.fixtureFiles()).some(n => n.startsWith(COMPARE_ZOOM_COPIES[1]))) throw new Blocked('compare-zoom needs the runner\'s two RAW copies');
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
  const ratio = (g) => ({ w: g.b.width / g.a.width, h: g.b.height / g.a.height });
  const check = (name, g) => {
    const r = ratio(g);
    t.measure({ name, a: { w: g.a.width, h: g.a.height }, b: { w: g.b.width, h: g.b.height }, bBitmap: g.bBitmap, ratio: r, dpr: g.dpr });
    return r;
  };

  await t.driver.keys('c');
  const fit = await still('Compare shows both photos at Fit', g => g.zoom === 'fit');
  const rFit = check('compare-zoom-fit', fit);
  await t.evidence('compare-zoom-fit');

  const results = {};
  for (const [label, key] of [['1:1', 'one'], ['Fill', 'fill']]) {
    await textButton(t, '.nav-zooms', label);
    // B's full-resolution picture: the rendered RAW (about 6000 px wide), not the embedded JPEG
    const g = await still(`${label}: both photos zoomed and B's full picture loaded`, x => x.zoom === 'in' && x.bBitmap >= 5000);
    results[key] = { g, r: check(`compare-zoom-${key}`, g) };
    await t.evidence(`compare-zoom-${key}`);
  }
  for (const [name, r] of [['Fit', rFit], ['1:1', results.one.r], ['Fill', results.fill.r]]) {
    assert(Math.abs(r.w - 1) <= 0.01, `${name}: B drawn width is ${(r.w * 100).toFixed(2)}% of A's`);
    assert(Math.abs(r.h - 1) <= 0.01, `${name}: B drawn height is ${(r.h * 100).toFixed(2)}% of A's`);
  }
}
