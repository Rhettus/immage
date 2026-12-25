// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// a Linear Gradient's bend: dragging the handle on its middle line curves the
// guides and the photo and moves the Curvature slider; the slider moves the
// handle; undo brings the last bend back; double-clicking the handle makes the
// gradient straight again
import assert from 'node:assert/strict';
import { click, reveal, openTool, undoRedo, rangeSelector } from '../support/controls.mjs';
import { openMaskGroup, textButton } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const BEND = '.mask-svg .mh.bend', CURVE = 's_curvature', EXPOSURE = 'l_exposure';
const RIGHT = '\uE014';
// the handle in the photo box's fractions, the slider, and how the guides are drawn
const state = (sel, id) => {
  const s = document.querySelector('svg.mask-svg').getBoundingClientRect(), e = document.querySelector(sel);
  const r = e?.getBoundingClientRect(), input = document.querySelector(`[data-control-id="${id}"] input[type=range]`);
  return { u: r ? (r.x + r.width / 2 - s.x) / s.width : null, v: r ? (r.y + r.height / 2 - s.y) / s.height : null,
           curvature: input ? +input.value : null, hint: e?.querySelector('title')?.textContent ?? null,
           bent: document.querySelectorAll('.mask-svg .guide path').length,
           straight: document.querySelectorAll('.mask-svg .guide line').length };
};
const settingsOpen = () => document.querySelector('h3.fold:not([data-mask-group]) button')?.getAttribute('aria-expanded') === 'true';

export async function curvedGradient(t) {
  await openTool(t, 'masks');
  const baseline = await settledPhoto(t);
  await click(t, '.create-mask'); await textButton(t, '.shape-menu-list', 'Linear Gradient');
  const photo = await reveal(t, 'svg.mask-svg');
  const at = (u, v) => ({ x: photo.bounds.x + photo.bounds.width * u, y: photo.bounds.y + photo.bounds.height * v });
  await t.driver.drag(at(.5, .35), at(.5, .65));
  await until(() => t.driver.observe(() => document.querySelectorAll('.mask-list > li').length === 1), 'mask created');

  // the bend shows on the photo only through an adjustment
  await openMaskGroup(t, 'Tone');
  const exposure = await reveal(t, rangeSelector(EXPOSURE));
  await t.driver.point(exposure.bounds.x + exposure.bounds.width * .25, exposure.y);
  await until(() => t.driver.observe(sel => +document.querySelector(sel)?.value < -.5, rangeSelector(EXPOSURE)), 'Exposure lowered');
  await settledPhoto(t, p => p.hash !== baseline.hash);
  if (!(await t.driver.observe(settingsOpen))) await click(t, 'h3.fold:not([data-mask-group])');
  await reveal(t, rangeSelector(CURVE));

  const over = async () => { const p = at(.5, .2); await t.driver.move(p.x, p.y); };
  const read = async (ready, what) => {
    await over();
    return until(async () => { const s = await t.driver.observe(state, BEND, CURVE); return s.u !== null && ready(s) && s; }, what)
      .catch(async e => { throw Error(`${e.message}: ${JSON.stringify(await t.driver.observe(state, BEND, CURVE))}`); });
  };
  const flat = await read(s => s.curvature === 0 && s.straight === 3, 'a new gradient is straight');
  assert(Math.abs(flat.v - .5) < .02, `the handle is on the middle line (${flat.v})`);
  assert(flat.hint, 'the handle says what it does');
  const straight = await settledPhoto(t);
  await t.evidence('straight');

  await t.driver.drag(at(flat.u, flat.v), at(flat.u, flat.v - .15), 300);
  const bent = await read(s => s.curvature > 5 && s.bent === 3, 'the drag bends the gradient');
  assert(Math.abs(bent.v - (flat.v - .15)) < .02 && Math.abs(bent.u - flat.u) < .01, `the handle is where it was let go (${JSON.stringify(bent)})`);
  const curved = await settledPhoto(t, p => p.hash !== straight.hash);
  await t.evidence('bent');

  const slider = await reveal(t, rangeSelector(CURVE));
  await t.driver.point(slider.bounds.x + slider.bounds.width * (bent.curvature + 100) / 200, slider.y);
  await t.driver.keys(...Array(10).fill(RIGHT));
  const more = await read(s => s.curvature > bent.curvature + 5 && s.v < bent.v - .005, 'the slider moves the handle');
  await settledPhoto(t, p => p.hash !== curved.hash);
  await undoRedo(t, 'undo');
  const back = await read(s => s.curvature < more.curvature, 'undo takes the last bend back');
  await t.evidence('undone');

  const p = at(back.u, back.v);
  await t.driver.point(p.x, p.y, 2);
  const reset = await read(s => s.curvature === 0 && s.straight === 3 && s.bent === 0, 'double-click straightens');
  await settledPhoto(t, q => q.hash === straight.hash);
  t.measure({ name: 'curved-gradient', flat, bent, more, back, reset });
  await t.evidence('straightened');
}
