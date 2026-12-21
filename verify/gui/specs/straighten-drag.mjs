// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Straighten by dragging on the photo: a Shift + left drag and a right drag both draw the straighten line, show the
// correction while drawing, and set Rotate on release (App.tsx onStraightenDown / finishStraighten). A line falling to the
// right turns the photo counterclockwise (a negative Rotate). A right press that barely moves changes nothing.
// The web view's own menu stays blocked (a listener added after the app's reads whether each contextmenu ended prevented).
// WebKitWebDriver drops later presses after a right-button action (see slider-right-click), and it never delivers a right
// button's release to the page as a pointerup (the pointer log shows the press and moves only; measured as right-drag-pointer-events).
// So the right drag is checked while it is held (the line and its displayed correction), one actions request that pauses before the
// release (rightDragHold), and Escape clears the line afterwards. The release that applies Rotate is covered by the Shift + left drag,
// which runs finishStraighten the same way; Rotate applying after a right release stays a manual check. Order: Shift + left first,
// right drag last, and the no-move right press is its own case (straighten-right-click) in a launch of its own.
import assert from 'node:assert/strict';
import { click, inspect, reveal } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const SHIFT = '';
const ANGLE = '.crop-angle [data-control-id="tf_rotate"] input[type=range]';

const overlayBox = () => {
  const o = document.querySelector('.crop-overlay');
  if (!o) return null;
  const r = o.getBoundingClientRect();
  return { x: r.x, y: r.y, width: r.width, height: r.height };
};
const enterCrop = async t => {
  await click(t, 'button[data-tour="crop"]');
  return until(() => t.driver.observe(overlayBox), 'crop overlay');
};
const rotate = async t => Number((await t.driver.observe(inspect, ANGLE)).value);
const watchMenus = t => t.driver.observe(() => {
  if (!window.__immageMenus) {
    window.__immageMenus = [];
    window.addEventListener('contextmenu', e => window.__immageMenus.push({ prevented: e.defaultPrevented }));
  }
  window.__immageMenus.length = 0;
  return true;
});
// read-only record of the pointer events that reach the page, to tell a lost release from an app that ignores it
const watchPointer = t => t.driver.observe(() => {
  if (!window.__immagePtr) {
    window.__immagePtr = [];
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mouseup', 'lostpointercapture'])
      window.addEventListener(type, e => window.__immagePtr.push({ type, button: e.button, buttons: e.buttons }), true);
  }
  window.__immagePtr.length = 0;
  return true;
});
const pointerLog = t => t.driver.observe(() => window.__immagePtr.slice());
const menus = t => t.driver.observe(() => window.__immageMenus.slice());
const live = t => until(() => t.driver.observe(() => {
  const line = document.querySelector('.straighten-line line');
  const text = document.querySelector('.straighten-angle')?.textContent?.trim() ?? '';
  const m = /([+-]?\d+(?:\.\d+)?)\s*°/.exec(text.replace('−', '-'));
  return line && m ? { text, value: Number(m[1]) } : false;
}), 'the straighten line and its angle while the button is held');
// the correction the app makes for a line from a to b: toward the nearest axis, in degrees
const correction = (a, b) => {
  const deg = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  return -(((deg + 225) % 90) - 45);
};
const near = (v, want, tol, what) => assert(Math.abs(v - want) <= tol, `${what}: ${v} vs ${want} (tolerance ${tol})`);

export async function straightenDrag(t) {
  await settledPhoto(t);
  const overlay = await enterCrop(t);
  await watchMenus(t);
  const r0 = await rotate(t);
  t.measure({ name: 'rotate-start', rotate: r0 });
  let from = { x: overlay.x + overlay.width * .3, y: overlay.y + overlay.height * .45 };

  // Shift + left drag, falling to the right by about 7 degrees: see correction() for the sign
  let to = { x: from.x + 220, y: from.y + 27 };
  await t.driver.keyDown(SHIFT);
  let shown;
  try {
    await t.driver.hold(from, to);
    shown = await live(t);
    await t.evidence('shift-drag-line');
  } finally { await t.driver.release(); await t.driver.keyUp(SHIFT); }
  const want1 = correction(from, to);
  near(shown.value, want1, 0.2, 'Shift drag shows the correction while drawing');
  await until(async () => Math.abs((await rotate(t)) - (r0 + want1)) < 0.2, 'Shift + left drag sets Rotate');
  const r1 = await rotate(t);
  await until(() => t.driver.observe(() => !document.querySelector('.straighten-line')), 'the line is gone after release');
  t.measure({ name: 'shift-drag', before: r0, after: r1, drawn: shown.value, expected: want1 });
  await t.evidence('shift-drag-applied');

  // right drag, rising to the right by about 9 degrees
  from = { x: overlay.x + overlay.width * .3, y: overlay.y + overlay.height * .6 };
  to = { x: from.x + 220, y: from.y - 35 };
  await watchPointer(t);
  const gesture = t.driver.rightDragHold(from, to);
  try {
    shown = await live(t);
    await t.evidence('right-drag-line');
  } finally { await gesture; }
  const want2 = correction(from, to);
  near(shown.value, want2, 0.2, 'right drag shows the correction while drawing');
  const pe = await pointerLog(t);
  t.measure({ name: 'right-drag-pointer-events', events: pe.filter(e => e.type !== 'pointermove'), moves: pe.filter(e => e.type === 'pointermove').length });
  assert(pe.some(e => e.type === 'pointerdown' && e.button === 2), 'the page received the right press');
  await t.driver.keys('\uE00C');
  await until(() => t.driver.observe(() => !document.querySelector('.straighten-line')), 'Escape clears the line');
  assert.equal(await rotate(t), r1, 'a cancelled right drag leaves Rotate as it was');
  t.measure({ name: 'right-drag', rotate: r1, drawn: shown.value, expected: want2 });
  await t.evidence('right-drag-cancelled');
  assert(Math.sign(want1) !== Math.sign(want2), 'the two lines turn the photo in opposite directions');
  // the web view's own menu never opens, during the drag or after it
  await new Promise(r => setTimeout(r, 400));
  const m = await menus(t);
  t.measure({ name: 'right-drag-menus', events: m });
  assert(m.every(e => e.prevented), `the web view's menu is blocked ${JSON.stringify(m)}`);
}

// a right press with no movement shows no correction and leaves Rotate as it was; the menu stays blocked
export async function straightenRightClick(t) {
  await settledPhoto(t);
  const overlay = await enterCrop(t);
  await watchMenus(t);
  const r0 = await rotate(t);
  const at = { x: overlay.x + overlay.width * .4, y: overlay.y + overlay.height * .5 };
  await t.driver.rightClick(at.x, at.y);
  const off = await until(async () => { const m = await menus(t); return m.length > 0 && m; }, 'the right-click reached the page as a contextmenu event');
  assert(off.every(e => e.prevented), `the web view's menu is blocked ${JSON.stringify(off)}`);
  // the release never reaches the page (see the header), so the zero-length line is still there: it shows no correction
  const shown = await t.driver.observe(() => document.querySelector('.straighten-angle')?.textContent?.trim() ?? null);
  t.measure({ name: 'right-click-line', shown });
  assert(shown === null || !/[1-9]/.test(shown), `a press without moving shows no correction (${shown})`);
  await t.driver.keys('\uE00C');
  await until(() => t.driver.observe(() => !document.querySelector('.straighten-line')), 'Escape clears the line');
  assert.equal(await rotate(t), r0, 'a right press without moving leaves Rotate as it was');
  t.measure({ name: 'right-click', before: r0, after: await rotate(t) });
  await t.evidence('right-click');
}
