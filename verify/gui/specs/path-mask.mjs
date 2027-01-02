// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Path masks in the live app: click-draw with Backspace and close-on-first-point,
// freehand drag, vertex/handle/outline/corner/delete/feather edits, undo,
// zoom, and dropping an unfinished path on photo switch.
import assert from 'node:assert/strict';
import { click, reveal, openTool, inspect, rangeSelector, undoRedo } from '../support/controls.mjs';
import { textButton, openMaskGroup } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const maskCount = () => document.querySelectorAll('.mask-list > li').length;
const pathState = () => ({
  pts: document.querySelectorAll('.mask-svg .mh.path-pt').length,
  corners: document.querySelectorAll('.mask-svg .mh.path-pt.corner').length,
  ctrls: document.querySelectorAll('.mask-svg .mh.path-ctrl').length,
  draftPts: document.querySelectorAll('.mask-svg .path-drawing .mh.path-pt').length,
  hasFeather: !!document.querySelector('.mask-svg .guide path.feather'),
  hasOutline: !!document.querySelector('.mask-svg .guide path.path-outline'),
});

export async function pathMask(t) {
  await openTool(t, 'masks');
  await settledPhoto(t);

  // 1. Click-draw a 4-point path via Create New Mask -> Path
  await click(t, '.create-mask');
  await textButton(t, '.shape-menu-list', 'Path');
  const b = (await reveal(t, 'svg.mask-svg')).bounds;
  const at = ([u, v]) => ({ x: b.x + b.width * u, y: b.y + b.height * v });
  const clickAt = p => t.driver.point(p.x, p.y);
  const dblClickAt = p => t.driver.point(p.x, p.y, 2);
  const hoverCenter = () => t.driver.move(b.x + b.width * 0.5, b.y + b.height * 0.5);

  // Place 4 points, Backspace removes 4th, click 4th again, click 1st to close
  await clickAt(at([0.30, 0.30]));
  await clickAt(at([0.70, 0.30]));
  await clickAt(at([0.70, 0.70]));
  await clickAt(at([0.30, 0.70]));
  await until(async () => (await t.driver.observe(pathState)).draftPts === 4, '4 draft points placed');
  await t.driver.keys('\uE003'); // Backspace
  await until(async () => (await t.driver.observe(pathState)).draftPts === 3, 'Backspace removed 4th point');
  await clickAt(at([0.30, 0.70]));
  await until(async () => (await t.driver.observe(pathState)).draftPts === 4, '4th point replaced');
  await clickAt(at([0.30, 0.30])); // Click first point to close
  await until(async () => (await t.driver.observe(maskCount)) === 1, 'Path mask created');

  // Hover viewer so handles appear
  await hoverCenter();
  const s1 = await until(async () => {
    const st = await t.driver.observe(pathState);
    return st.pts === 4 && st.hasOutline ? st : false;
  }, '4 path handles and outline shown');
  assert.equal(s1.ctrls, 0, 'curve handles hidden until a point is selected');

  // 2. Select first point -> curve handles appear; double-click -> corner
  await clickAt(at([0.30, 0.30]));
  await until(async () => (await t.driver.observe(pathState)).ctrls === 2, 'curve handles appear for selected point');
  await t.evidence('path-mask-selected-point');

  // Drag a vertex
  await t.driver.drag(at([0.70, 0.30]), at([0.75, 0.25]));
  // Double-click a vertex to toggle corner
  await dblClickAt(at([0.70, 0.70]));
  await until(async () => (await t.driver.observe(pathState)).corners === 1, 'point toggled to corner');

  // Delete selected point (4 -> 3), then Delete again stays at 3 and keeps mask
  await clickAt(at([0.30, 0.70]));
  await t.driver.keys('\uE017'); // Delete
  await until(async () => (await t.driver.observe(pathState)).pts === 3, 'point deleted to 3');
  await t.driver.keys('\uE017'); // Delete again
  assert.equal((await t.driver.observe(pathState)).pts, 3, 'cannot delete below 3 points');
  assert.equal(await t.driver.observe(maskCount), 1, 'Delete did not delete mask');

  // Undo restores the deleted point
  await undoRedo(t, 'undo');
  await hoverCenter();
  await until(async () => (await t.driver.observe(pathState)).pts === 4, 'undo restored 4th point');

  // Adjust Feather slider -> outward dashed guide shows
  const settingsOpen = () => document.querySelector('h3.fold:not([data-mask-group]) button')?.getAttribute('aria-expanded') === 'true';
  if (!(await t.driver.observe(settingsOpen))) await click(t, 'h3.fold:not([data-mask-group])');
  await click(t, rangeSelector('s_feather'));
  await t.driver.keys(...Array(20).fill('\uE014'));
  await hoverCenter();
  await until(async () => (await t.driver.observe(pathState)).hasFeather, 'outward feather guide visible');

  // Add an exposure lift so the mask is visible
  await openMaskGroup(t, 'Tone');
  await click(t, rangeSelector('l_exposure'));
  await t.driver.keys(...Array(20).fill('\uE014'));
  await settledPhoto(t);
  await t.evidence('path-mask-edited');

  // 3. Freehand draw via Add -> Path
  await click(t, '.mask-ops .mask-op:not(.sub)');
  await textButton(t, '.shape-menu-list', 'Path');
  try {
    await t.driver.hold(at([0.15, 0.15]), at([0.25, 0.15]));
  } finally {
    await t.driver.dropAt(at([0.20, 0.25]), at([0.25, 0.15]));
  }
  await until(async () => (await t.driver.observe(() => document.querySelectorAll('.shape-list li').length)) === 2, 'freehand path added as 2nd shape');

  // 4. Start an unfinished path, press Esc once (drops path, keeps tool), Esc twice (puts tool away)
  await click(t, '.create-mask');
  await textButton(t, '.shape-menu-list', 'Path');
  await clickAt(at([0.20, 0.20]));
  await clickAt(at([0.40, 0.20]));
  await until(async () => (await t.driver.observe(pathState)).draftPts === 2, '2 draft points placed');
  await t.driver.keys('\uE00C'); // Escape 1: drops unfinished path
  await until(async () => (await t.driver.observe(pathState)).draftPts === 0, 'first Esc dropped unfinished path');
  assert.equal(await t.driver.observe(maskCount), 1, 'unfinished path did not create a mask');
  assert.equal(await t.driver.observe(() => !!document.querySelector('svg.mask-svg.drawing')), true, 'first Esc kept Path tool active');
  await t.driver.keys('\uE00C'); // Escape 2: puts tool away
  await until(async () => !(await t.driver.observe(() => !!document.querySelector('svg.mask-svg.drawing'))), 'second Esc put Path tool away');
}
