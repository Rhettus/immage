// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, inspect, reveal, undoRedo } from '../support/controls.mjs';
import { Blocked, textButton, choose } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import * as read from '../support/observations.mjs';
import { settledPhoto } from './smoke.mjs';
function geometry() {
  const bounds = e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
  const rect = document.querySelector('.crop-rect'), overlay = document.querySelector('.crop-overlay');
  if (!rect || !overlay) return null;
  return { rect: bounds(rect), overlay: bounds(overlay), grid: bounds(rect.querySelector('[data-guide]')),
    aspect: document.querySelector('.crop-aspect select')?.value,
    handles: Object.fromEntries([...rect.querySelectorAll('.crop-handle')].map(e => [e.className.split(' ').at(-1), bounds(e)])) };
}
const area = g => g.rect.width * g.rect.height;
const ratio = g => g.rect.width / g.rect.height;
async function enter(t) {
  await click(t, 'button[data-tour="crop"]');
  return until(() => t.driver.observe(geometry), 'crop overlay');
}
export async function cropGuides(t) {
  await enter(t);
  const g = await t.driver.observe(geometry);
  assert(g.rect.width > 50 && g.rect.height > 50);
  for (const k of ['x', 'y', 'width', 'height']) assert(Math.abs(g.rect[k] - g.grid[k]) <= 3, `initial guides align on ${k}`);
  assert.equal(Object.keys(g.handles).length, 8);
  t.measure({ name: '323cfa9-initial-guides', ...g });
  await t.evidence('initial-guides');
  await textButton(t, '.crop-buttons', 'Cancel');
}
export async function cropLocked(t) {
  await enter(t); await choose(t, '.crop-aspect select', '1:1');
  for (const corner of ['nw', 'ne', 'sw', 'se']) for (const axis of ['x', 'y']) {
    await textButton(t, '.crop-buttons', 'Reset');
    await choose(t, '.crop-aspect select', 'free'); await choose(t, '.crop-aspect select', '1:1');
    const before = await t.driver.observe(geometry), handle = await reveal(t, `.crop-handle.${corner}`);
    const end = { x: handle.x, y: handle.y };
    end[axis] += (axis === 'x' ? corner.includes('w') : corner.includes('n')) ? 25 : -25;
    await t.driver.drag(handle, end);
    const after = await until(async () => { const g = await t.driver.observe(geometry); return area(g) < area(before) - 20 && g; }, 'single-axis corner shrinks locked crop');
    assert(Math.abs(ratio(after) - 1) < .025, 'locked square aspect retained');
    t.measure({ name: `${corner}-${axis}`, before, after }); await t.evidence(`${corner}-${axis}`);
  }
  await textButton(t, '.crop-buttons', 'Cancel');
}
export async function cropPortrait(t) {
  const baseline = await settledPhoto(t);
  assert(baseline.height > baseline.width, 'portrait fixture must render portrait before crop (use --fixture portrait)');
  await enter(t); await choose(t, '.crop-aspect select', '3:2');
  const orientation = await t.driver.observe(() => document.querySelector('.crop-aspect button')?.textContent);
  if (!orientation.includes('Portrait')) await click(t, '.crop-aspect button');
  for (const edge of ['n', 's', 'e', 'w']) {
    const before = await t.driver.observe(geometry), h = await reveal(t, `.crop-handle.${edge}`);
    const to = { x: h.x, y: h.y }; to[['n','s'].includes(edge) ? 'y' : 'x'] += ['n','w'].includes(edge) ? 15 : -15;
    await t.driver.drag(h, to);
    const after = await until(async () => { const g = await t.driver.observe(geometry); return area(g) < area(before) && g; }, 'portrait edge shrinks');
    assert(Math.abs(ratio(after) - 2 / 3) < .025, 'portrait aspect stays portrait');
    await t.evidence(`portrait-${edge}`); t.measure({ name: edge, before, after });
  }
  await textButton(t, '.crop-buttons', 'Done');
  await settledPhoto(t, p => p.height > p.width);
}
export async function cropOptions(t) {
  const baseline = await settledPhoto(t); await enter(t);
  const options = await t.driver.observe(() => [...document.querySelector('.crop-aspect select').options].map(o => o.value));
  for (const value of options.filter(v => v !== 'enter-custom')) {
    await choose(t, '.crop-aspect select', value);
    const g = await t.driver.observe(geometry); assert(area(g) > 10); await t.evidence(`aspect-${value.replaceAll(':','-')}`);
  }
  await choose(t, '.crop-aspect select', 'enter-custom', '.crop-custom');
  // 7 x 3 matches no preset: a ratio that does (7 x 5) picks the preset instead
  for (const [label, number] of [['width','7'], ['height','3']]) {
    await click(t, `.crop-custom input[aria-label="${label}"]`);
    await t.driver.chord('\uE009', 'a'); await t.driver.keys(number);
  }
  await textButton(t, '.crop-custom', 'Set');
  assert((await t.driver.observe(geometry)).aspect.startsWith('custom:'));
  await t.evidence('custom-aspect');
  await textButton(t, '.crop-buttons', 'Cancel');
  await settledPhoto(t, p => p.hash === baseline.hash);
  await enter(t);
  for (const title of ['rotate left (', 'rotate right (', 'flip horizontal', 'flip vertical']) {
    await click(t, `.crop-turn button[title^=${JSON.stringify(title)}]`); await t.evidence(title.replace(/[^a-z]/g,'-'));
  }
  await textButton(t, '.crop-buttons', 'Cancel');
}
// the crop tool's Auto: Upright's Level fit, kept in Rotate alone. it
// needs a fixture with straight lines; one without them blocks the case
export async function cropAutoStraighten(t) {
  const baseline = await settledPhoto(t); await enter(t);
  const rotate = '.crop-angle [data-control-id="tf_rotate"] input[type=range]';
  const before = +(await t.driver.observe(inspect, rotate)).value;
  await textButton(t, '.crop-angle', 'Auto');
  const outcome = await until(() => t.driver.observe((s, b) => {
    const note = document.querySelector('.crop-angle + .note-plain')?.textContent;
    const v = +document.querySelector(s)?.value;
    return note ? { note } : v !== b ? { value: v } : false;
  }, rotate, before), 'Auto sets Rotate or reports why not', 30000);
  if (outcome.note) throw new Blocked(`fixture has no level fit: ${outcome.note}`);
  assert(Math.abs(outcome.value) <= 45, 'Rotate stays in its range');
  t.measure({ name: 'auto-straighten', before, after: outcome.value }); await t.evidence('auto-straighten');
  // Cancel keeps Rotate, which is not the crop's to undo; Done would add
  // a Crop step (an uncropped photo gains the Original aspect), and the
  // one undo below would take that instead of Auto's
  await textButton(t, '.crop-buttons', 'Cancel');
  const levelled = await settledPhoto(t, p => p.hash !== baseline.hash); await t.evidence('auto-straighten-applied');
  await undoRedo(t, 'undo');
  await settledPhoto(t, p => p.hash === baseline.hash); await t.evidence('auto-straighten-undone');
  // with Upright on, the angle is Upright's: Auto is unavailable
  // Upright's buttons are icons, named by aria-label
  await enter(t);
  await click(t, '.upright-tools button[aria-label="Auto"]');
  await settledPhoto(t, p => p.hash !== baseline.hash && p.hash !== levelled.hash);
  assert((await t.driver.observe(inspect, '.crop-angle button', 'Auto')).disabled, 'Auto disabled while Upright is on');
  await t.evidence('auto-straighten-upright');
  await textButton(t, '.crop-buttons', 'Cancel');
  await undoRedo(t, 'undo');
  await settledPhoto(t, p => p.hash === baseline.hash);
}

// Issue #127: Transform lives with Crop, a guided straighten shows its
// correction while the line is being drawn, and Reset clears both framing
// and transform edits.
export async function cropStraightenReset(t) {
  const baseline = await settledPhoto(t);
  assert.equal(await t.driver.observe(() => !!document.querySelector('[data-panel-id="transform"]')), false);
  await enter(t);
  const angle = '.crop-angle [data-control-id="tf_rotate"] input[type=range]';
  const placement = await t.driver.observe(() => ({
    transform: !!document.querySelector('.crop-transform'),
    manual: ['tf_vertical', 'tf_horizontal', 'tf_shear', 'tf_aspect'].every(
      id => !!document.querySelector(`.crop-transform [data-control-id="${id}"]`)),
    upright: document.querySelectorAll('.crop-transform .upright button').length,
    straighten: !!document.querySelector('.crop-angle button'),
    lens: !!document.querySelector('.crop-transform [data-control-id^="lens_"]'),
  }));
  assert(placement.transform && placement.manual && placement.upright === 6, 'Transform controls are in Crop');
  assert(placement.straighten, 'Crop retains the guided straighten control');
  assert(!placement.lens, 'Lens Correction remains outside the Crop Transform group');

  const before = await t.driver.observe(geometry);
  const h = await reveal(t, '.crop-handle.nw');
  await t.driver.drag(h, { x: h.x + 45, y: h.y + 35 });
  const cropped = await until(async () => {
    const g = await t.driver.observe(geometry);
    return g && area(g) < area(before) - 20 && g;
  }, 'Crop framing changes before Reset');
  await choose(t, '.crop-aspect select', '1:1');
  await textButton(t, '.crop-buttons', 'Done');
  await settledPhoto(t, p => p.hash !== baseline.hash);

  const { overlay } = await enter(t);
  await click(t, '.crop-angle button');
  await until(() => t.driver.observe(() => !document.querySelector('.crop-overlay')), 'crop guide hides while straightening');
  const start = { x: overlay.x + overlay.width * .3, y: overlay.y + overlay.height * .45 };
  const end = { x: start.x + 130, y: start.y + 28 };
  let live;
  try {
    await t.driver.hold(start, end);
    live = await until(() => t.driver.observe(() => {
      const text = document.querySelector('.straighten-angle')?.textContent?.trim() ?? '';
      const match = /([+-]\d+(?:\.\d+)?)\s*°/.exec(text);
      return match ? { text, value: Number(match[1]) } : false;
    }), 'live signed straighten angle');
    const expected = -Math.atan2(end.y - start.y, end.x - start.x) * 180 / Math.PI;
    assert(Math.abs(live.value - expected) < 1, `live angle reflects the drawn line: ${live.text}`);
    t.measure({ name: 'guided-straighten-live-angle', live, start, end });
    await t.evidence('guided-straighten-live-angle');
  } finally {
    await t.driver.release();
  }

  const applied = await until(async () => {
    const v = Number((await t.driver.observe(inspect, angle)).value);
    return Number.isFinite(v) && Math.abs(v) > 1 && v;
  }, 'drawn line applies an angle');
  assert(Math.abs(applied - live.value) < .05, 'release applies the displayed correction');
  await settledPhoto(t, p => p.hash !== baseline.hash);
  await until(() => t.driver.observe(() => !!document.querySelector('.crop-overlay')), 'crop guide returns after straightening');
  const rotSlider = await reveal(t, angle);
  const rotAt = v => ({ x: rotSlider.bounds.x + 8 + (rotSlider.bounds.width - 16) * (v - rotSlider.min) / (rotSlider.max - rotSlider.min), y: rotSlider.y });
  try {
    await t.driver.hold(rotAt(applied), rotAt(applied + 5));
    await until(() => t.driver.observe(() => !document.querySelector('.crop-overlay') && !!document.querySelector('.tf-guides')),
      'crop guide hides while dragging Rotate slider');
    await t.evidence('rotate-slider-no-crop-guide');
  } finally {
    await t.driver.release();
  }
  await until(() => t.driver.observe(() => !!document.querySelector('.crop-overlay')), 'crop guide returns after Rotate slider release');
  const vertical = '.crop-transform [data-control-id="tf_vertical"] input[type=range]';
  const slider = await reveal(t, vertical);
  await t.driver.drag(slider, { x: slider.x + slider.bounds.width / 5, y: slider.y });
  await until(async () => Math.abs(Number((await t.driver.observe(inspect, vertical)).value)) > 1, 'manual perspective changes');
  const adjusted = await settledPhoto(t);
  await click(t, '.crop-turn button[title^="rotate right ("]');
  await settledPhoto(t, p => p.hash !== adjusted.hash);
  await click(t, '.upright-tools button[aria-label="Guided"]');
  const guides = await until(() => t.driver.observe(inspect, '.tf-guides.drawing'), 'Guided works from Crop');
  await t.driver.drag({ x: guides.x, y: guides.y - 50 }, { x: guides.x + 10, y: guides.y + 50 });
  await until(() => t.driver.observe(() => !!document.querySelector('.tf-guide .end')), 'Guided saves a guide from Crop');

  await textButton(t, '.crop-buttons', 'Reset');
  const reset = await until(async () => {
    const g = await t.driver.observe(geometry);
    const v = Number((await t.driver.observe(inspect, angle)).value);
    return g && Math.abs(v) < .05 && Math.abs(g.rect.width - g.overlay.width) <= 3
      && Math.abs(g.rect.height - g.overlay.height) <= 3 && g;
  }, 'Reset clears Crop framing and straighten angle');
  assert.equal(reset.aspect, 'original', 'Reset restores the Original aspect');
  assert.equal(Number((await t.driver.observe(inspect, vertical)).value), 0, 'Reset clears manual perspective');
  assert((await t.driver.observe(inspect, '.upright-tools button[aria-label="Off"]')).active, 'Reset leaves Guided and switches Upright Off');
  await settledPhoto(t, p => p.hash === baseline.hash);
  t.measure({ name: 'crop-transform-reset', cropped, reset, angleBeforeReset: applied });
  await t.evidence('crop-transform-reset');
  await textButton(t, '.crop-buttons', 'Done');
  await settledPhoto(t, p => p.hash === baseline.hash);
}

// the Shear slider in Crop's Transform: dragging it changes the photo, Undo
// takes the change back, and Reset sets it to 0
export async function cropShear(t) {
  const baseline = await settledPhoto(t);
  await enter(t);
  const shear = '.crop-transform [data-control-id="tf_shear"] input[type=range]';
  const slider = await reveal(t, shear);
  assert.equal(Number((await t.driver.observe(inspect, shear)).value), 0, 'Shear starts at 0');
  await t.driver.drag(slider, { x: slider.x + slider.bounds.width / 5, y: slider.y });
  const value = await until(async () => { const v = Number((await t.driver.observe(inspect, shear)).value); return v > 1 && v; }, 'Shear moves right');
  const sheared = await settledPhoto(t, p => p.hash !== baseline.hash);
  await t.evidence('shear-set');
  await textButton(t, '.crop-buttons', 'Reset');
  await until(async () => Math.abs(Number((await t.driver.observe(inspect, shear)).value)) < .5, 'Reset sets Shear to 0');
  await settledPhoto(t, p => p.hash === baseline.hash);
  t.measure({ name: 'crop-shear', value, shearedHash: sheared.hash, baselineHash: baseline.hash });
  await textButton(t, '.crop-buttons', 'Done');
}

// undo and redo by keyboard inside the crop tool: a quarter turn undone
// turns the photo and the guide back, and Rotate undone and redone moves
// the slider and photo. after Done, one undo takes the rotation: a whole
// photo left at Original adds no Crop step of its own to undo first
export async function cropUndo(t) {
  const baseline = await settledPhoto(t);
  const modifier = await t.driver.observe(() => /Mac/.test(navigator.userAgent) ? '' : '');
  const close = (a, b) => ['width', 'height'].every(k => Math.abs(a.rect[k] - b.rect[k]) <= 3);
  await enter(t);
  const entered = await settledPhoto(t), guide = await t.driver.observe(geometry);
  await click(t, '.crop-turn button[title^="rotate right ("]');
  await settledPhoto(t, p => p.hash !== entered.hash);
  const turned = await until(async () => { const g = await t.driver.observe(geometry); return !close(g, guide) && g; }, 'guide turns');
  await t.evidence('turned');
  await t.driver.chord(modifier, 'z');
  await settledPhoto(t, p => p.hash === entered.hash);
  const back = await until(async () => { const g = await t.driver.observe(geometry); return close(g, guide) && g; }, 'undo turns the guide back');
  t.measure({ name: 'turn', guide, turned, back }); await t.evidence('turn-undone');
  const rotate = '.crop-angle [data-control-id="tf_rotate"] input[type=range]';
  const s = await reveal(t, rotate);
  const at = v => ({ x: s.bounds.x + 8 + (s.bounds.width - 16) * (v - s.min) / (s.max - s.min), y: s.y });
  await t.driver.drag(at(0), at(10));
  const angle = await until(async () => { const v = +(await t.driver.observe(inspect, rotate)).value; return Math.abs(v) > 3 && v; }, 'Rotate set');
  const rotated = await settledPhoto(t, p => p.hash !== entered.hash);
  for (const [action, value, photo] of [['undo', 0, entered], ['redo', angle, rotated]]) {
    if (action === 'undo') await t.driver.chord(modifier, 'z');
    else await undoRedo(t, 'redo');
    await settledPhoto(t, p => p.hash === photo.hash);
    await until(async () => Math.abs(+(await t.driver.observe(inspect, rotate)).value - value) < .05, `${action} sets Rotate`);
    await t.evidence(`rotate-${action}`);
  }
  await textButton(t, '.crop-buttons', 'Done');
  await settledPhoto(t, p => p.hash !== baseline.hash);
  await t.driver.chord(modifier, 'z');
  await settledPhoto(t, p => p.hash === baseline.hash); await t.evidence('done-undone');
}

// the Before / After view re-fetched its before side after every render when
// its frame differed in size from the edit's (a crop), so the busy spinner
// never went out
export async function beforeAfterIdle(t) {
  await enter(t);
  const g = await t.driver.observe(geometry), h = g.handles.nw;
  await t.driver.drag({ x: h.x + h.width / 2, y: h.y + h.height / 2 }, { x: h.x + h.width / 2 + 60, y: h.y + h.height / 2 + 40 });
  await textButton(t, '.crop-buttons', 'Done');
  await settledPhoto(t);
  // Y cycles from Off to Side by side to Vertical split.
  await t.driver.keys('y'); await t.driver.keys('y');
  await until(() => t.driver.observe(() => !!document.querySelector('.before-clip')), 'before/after view');
  await new Promise(r => setTimeout(r, 2500));
  let on = 0; const samples = 20;
  for (let i = 0; i < samples; i++) { if (await t.driver.observe(() => !!document.querySelector('.working.on'))) on++; await new Promise(r => setTimeout(r, 200)); }
  t.measure({ name: 'before-after-idle', samples, spinnerOn: on });
  await t.evidence('before-after-idle');
  assert(on <= 2, `the busy spinner is on in ${on} of ${samples} idle samples`);
  // The next two modes are Horizontal split and Off. The toolbar also
  // offers a hold-for-before mode that the keyboard cycle skips.
  await t.driver.keys('y'); await t.driver.keys('y');
  await until(() => t.driver.observe(() => !document.querySelector('button.tool.view.on[title^="before / after"]')),
    'before/after view closed');
}

export async function cropZoomDims(t) {
  const baseline = await settledPhoto(t);
  await enter(t);
  const readDims = () => [...document.querySelectorAll('.crop-dims .crop-dim')].map(row => {
    const spans = row.querySelectorAll('span');
    return { label: spans[0]?.textContent?.trim() ?? '', value: spans[1]?.textContent?.trim() ?? '' };
  });
  const dims0 = await until(async () => {
    const d = await t.driver.observe(readDims);
    return d.length === 2 && d[0].value && d[1].value && d;
  }, 'crop pixel dimensions appear');
  assert.equal(dims0[0].value, dims0[1].value, 'initial uncropped dimensions match original');
  const fitGeom = await t.driver.observe(geometry);
  await t.evidence('crop-fit-dims');

  // Zoom in to 1:1 via the Navigator button while cropping
  await textButton(t, '.nav-zooms', '1:1');
  const zoomedGeom = await until(async () => {
    const g = await t.driver.observe(geometry);
    return g && g.overlay.width > fitGeom.overlay.width * 1.15 && g;
  }, 'crop overlay scales up on zoom');
  assert(zoomedGeom.rect.width > fitGeom.rect.width * 1.15, 'crop rect scales with zoomed image');
  await t.evidence('crop-zoomed');

  // Return to Fit and drag a corner handle to verify live cropped pixel dimensions
  await textButton(t, '.nav-zooms', 'Fit');
  await until(async () => {
    const g = await t.driver.observe(geometry);
    return g && Math.abs(g.overlay.width - fitGeom.overlay.width) <= 3;
  }, 'crop overlay returns to fit');
  const handle = await reveal(t, '.crop-handle.nw');
  await t.driver.drag(handle, { x: handle.x + 80, y: handle.y + 60 });
  const dims1 = await until(async () => {
    const d = await t.driver.observe(readDims);
    return d.length === 2 && d[0].value !== dims0[0].value && d;
  }, 'cropped pixel dimensions update on drag');
  assert.equal(dims1[1].value, dims0[1].value, 'original dimensions stay unchanged');
  t.measure({ name: 'crop-zoom-dims', dims0, dims1, fitOverlay: fitGeom.overlay, zoomedOverlay: zoomedGeom.overlay });
  await t.evidence('crop-dragged-dims');

  await textButton(t, '.crop-buttons', 'Cancel');
  await settledPhoto(t, p => p.hash === baseline.hash);
}

// Issue #131: Guided Upright with 4 lines (2 vertical + 2 horizontal) fits
// shear as well as rotation and lens shifts so a skewed quadrilateral becomes
// a right rectangle.
export async function cropGuidedUpright(t) {
  const baseline = await settledPhoto(t);
  await enter(t);
  await click(t, '.upright-tools button[aria-label="Guided"]');
  const readGuides = () => {
    const svg = document.querySelector('.tf-guides.drawing');
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    const vb = svg.viewBox.baseVal;
    const W = vb.width || 1, H = vb.height || 1;
    const lines = [...svg.querySelectorAll('.tf-guide')].map((g) => {
      const l = g.querySelector('line:not(.under):not(.hit)');
      const x1 = Number(l.getAttribute('x1')), y1 = Number(l.getAttribute('y1'));
      const x2 = Number(l.getAttribute('x2')), y2 = Number(l.getAttribute('y2'));
      const sx1 = r.left + (x1 / W) * r.width, sy1 = r.top + (y1 / H) * r.height;
      const sx2 = r.left + (x2 / W) * r.width, sy2 = r.top + (y2 / H) * r.height;
      return { x1, y1, x2, y2, sx1, sy1, sx2, sy2, angle: Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI };
    });
    const note = document.querySelector('.upright-tools > .note-plain')?.textContent?.trim() || '';
    return { box: { x: r.left, y: r.top, width: r.width, height: r.height }, lines, note };
  };
  const g0 = await until(() => t.driver.observe(readGuides), 'Guided overlay');
  const pt = (box, u, v) => ({ x: box.x + box.width * u, y: box.y + box.height * v });

  // Draw two vertical guides first (doorway edges on issue #131 RW2).
  await t.driver.drag(pt(g0.box, 0.245, 0.475), pt(g0.box, 0.235, 0.855));
  await until(async () => (await t.driver.observe(readGuides))?.lines.length === 1, 'first vertical guide saved');
  await t.driver.drag(pt(g0.box, 0.458, 0.440), pt(g0.box, 0.453, 0.905));
  const after2 = await until(async () => {
    const g = await t.driver.observe(readGuides);
    return g?.lines.length === 2 ? g : false;
  }, 'second vertical guide saved');
  const mid = await settledPhoto(t, p => p.hash !== baseline.hash);

  // Read the transformed endpoints of the two vertical guides so the two
  // horizontal guides connect their exact top and bottom edges (inset to avoid
  // grabbing the existing endpoint handles).
  const g2 = await t.driver.observe(readGuides);
  const [left, right] = g2.lines[0].sx1 < g2.lines[1].sx1 ? [g2.lines[0], g2.lines[1]] : [g2.lines[1], g2.lines[0]];
  const topLeft = left.sy1 < left.sy2 ? { x: left.sx1, y: left.sy1 } : { x: left.sx2, y: left.sy2 };
  const botLeft = left.sy1 < left.sy2 ? { x: left.sx2, y: left.sy2 } : { x: left.sx1, y: left.sy1 };
  const topRight = right.sy1 < right.sy2 ? { x: right.sx1, y: right.sy1 } : { x: right.sx2, y: right.sy2 };
  const botRight = right.sy1 < right.sy2 ? { x: right.sx2, y: right.sy2 } : { x: right.sx1, y: right.sy1 };

  await t.driver.drag({ x: topLeft.x + 14, y: topLeft.y }, { x: topRight.x - 14, y: topRight.y });
  await until(async () => (await t.driver.observe(readGuides))?.lines.length === 3, 'top horizontal guide saved');
  await t.driver.drag({ x: botLeft.x + 14, y: botLeft.y }, { x: botRight.x - 14, y: botRight.y });
  await until(async () => (await t.driver.observe(readGuides))?.lines.length === 4, 'bottom horizontal guide saved');
  const settled4 = await settledPhoto(t, p => p.hash !== mid.hash && p.hash !== baseline.hash);

  // Wait for mapped guides to update after the final render settles.
  const g4 = await until(async () => {
    const g = await t.driver.observe(readGuides);
    if (!g || g.lines.length !== 4) return false;
    const devs = g.lines.map((l) => {
      const a = Math.abs(l.angle);
      const dH = Math.min(a, Math.abs(180 - a));
      const dV = Math.abs(90 - a);
      return { axis: dV < dH ? 'v' : 'h', dev: Math.min(dH, dV), angle: l.angle };
    });
    return devs.every((d) => d.dev < 1.0) ? { ...g, devs } : false;
  }, 'all four guides squared to within 1 degree', 20000);

  assert.equal(g4.devs.filter((d) => d.axis === 'v').length, 2, 'two vertical guides');
  assert.equal(g4.devs.filter((d) => d.axis === 'h').length, 2, 'two horizontal guides');
  assert.equal(g4.note, '', `no Upright error note: ${g4.note}`);
  t.measure({ name: 'guided-4-lines', after2Count: after2.lines.length, devs: g4.devs, hash: settled4.hash });
  await t.evidence('guided-4-lines');

  const readOriginalDims = () => {
    const text = document.querySelectorAll('.crop-dim span:last-child')[1]?.textContent ?? '';
    const nums = [...text.matchAll(/[\d,.\s]+/g)].map((m) => Number(m[0].replace(/[^\d]/g, ''))).filter((n) => n > 0);
    return nums.length >= 2 ? { w: nums[0], h: nums[1], text } : null;
  };
  const constrainSel = '.crop-transform [data-control-id="tf_constrain"] input[type=checkbox]';
  assert.equal((await t.driver.observe(inspect, constrainSel)).checked, true, 'Constrain crop starts On');
  const constrainedDims = await until(() => t.driver.observe(readOriginalDims), 'constrained dimensions');
  await click(t, constrainSel);
  await until(async () => (await t.driver.observe(inspect, constrainSel)).checked === false, 'Constrain crop turns Off');
  const unconstrained = await settledPhoto(t, p => p.hash !== settled4.hash);
  const unconstrainedDims = await until(async () => {
    const d = await t.driver.observe(readOriginalDims);
    return d && (d.w > constrainedDims.w || d.h > constrainedDims.h) && d;
  }, 'unconstrained dimensions grow to show full transformed image');
  t.measure({ name: 'guided-4-lines-unconstrained', constrainedDims, unconstrainedDims, hash: unconstrained.hash });
  await t.evidence('guided-4-lines-unconstrained');

  await textButton(t, '.crop-buttons', 'Done');
  await settledPhoto(t, p => p.hash !== baseline.hash);
  await t.evidence('guided-4-lines-done');

  await enter(t);
  await textButton(t, '.crop-buttons', 'Reset');
  await until(async () => (await t.driver.observe(inspect, '.upright-tools button[aria-label="Off"]')).active, 'Reset switches Upright Off');
  assert.equal((await t.driver.observe(inspect, constrainSel)).checked, true, 'Reset restores Constrain crop On');
  await settledPhoto(t, p => p.hash === baseline.hash);
  await textButton(t, '.crop-buttons', 'Done');
}

export async function cropFromGridInfo(t) {
  const GRID = '.filmstrip.grid';
  const present = (sel) => t.driver.observe(s => !!document.querySelector(s), sel);
  const infoState = () => t.driver.observe(() => {
    const info = document.querySelector('.info-overlay');
    const crop = document.querySelector('.crop-overlay');
    if (!info) return { shown: false, cropZ: crop ? Number(getComputedStyle(crop).zIndex) : null };
    const r = info.getBoundingClientRect();
    const cs = getComputedStyle(info);
    return {
      shown: r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && Number(cs.opacity) > 0,
      name: info.querySelector('.info-name')?.textContent?.trim() ?? '',
      text: info.textContent?.trim() ?? '',
      zIndex: Number(cs.zIndex),
      pointerEvents: cs.pointerEvents,
      cropZ: crop ? Number(getComputedStyle(crop).zIndex) : null,
    };
  });

  await settledPhoto(t);
  // startup hides the Info Overlay (mode 2) for privacy; turn it on (mode 0) before entering Library
  if (!(await infoState()).shown) {
    await t.driver.keys('i');
    await until(async () => (await infoState()).shown, 'Info overlay enabled before Library');
  }
  // Enter Library (Grid) view via the Library rail button
  if (!await present(GRID)) {
    await click(t, 'button[data-tour="library"]');
    await until(() => present(GRID), 'Library grid opens');
  }
  const cropBtnInGrid = await t.driver.observe(inspect, 'button[data-tour="crop"]');
  assert.equal(cropBtnInGrid.disabled, false, 'Crop & Geometry rail button must be enabled in Library view');

  // 1. Click Crop directly from Library view on the currently open photo
  await click(t, 'button[data-tour="crop"]');
  await until(async () => !await present(GRID) && await present('.crop-overlay'), 'Crop opens directly from Library view');
  const g1 = await until(() => t.driver.observe(geometry), 'crop geometry ready');
  assert(g1.rect.width > 50 && g1.rect.height > 50, 'crop rect rendered');

  // Verify Info Overlay is visible and stacked above .crop-overlay without blocking pointer events
  const info1 = await until(async () => {
    const s = await infoState();
    return s.shown ? s : null;
  }, 'Info overlay visible during Crop');
  assert(info1.name.length > 0, 'Info overlay displays filename');
  assert(info1.zIndex > (info1.cropZ ?? 0), `Info overlay z-index (${info1.zIndex}) must be above crop-overlay (${info1.cropZ})`);
  assert.equal(info1.pointerEvents, 'none', 'Info overlay keeps pointer-events: none');

  // Cycle Info Overlay with I while in Crop (mode 0 -> mode 1 -> hidden -> mode 0)
  // Run before t.evidence(), which intentionally hides Info Overlay for path privacy.
  await t.driver.keys('i');
  const infoMode1 = await until(async () => {
    const s = await infoState();
    return s.shown && s.text !== info1.text ? s : null;
  }, 'I cycles Info overlay to mode 1 during Crop');
  await t.driver.keys('i');
  await until(async () => !(await infoState()).shown, 'I hides Info overlay during Crop');
  await t.driver.keys('i');
  await until(async () => (await infoState()).shown, 'I restores Info overlay during Crop');
  await t.evidence('crop-from-grid-info-open');
  // t.evidence() hid Info Overlay for path privacy; re-enable it before testing the second Grid photo
  if (!(await infoState()).shown) {
    await t.driver.keys('i');
    await until(async () => (await infoState()).shown, 'Info overlay re-enabled after evidence');
  }

  // 2. Return to Library view, select the second copy (crop-grid-2.*), and click Crop directly
  await click(t, 'button[data-tour="library"]');
  await until(async () => await present(GRID) && !await present('.crop-overlay'), 'Library button returns to Grid and closes Crop');
  const secondThumb = await until(() => t.driver.observe((gridSel) => {
    const el = [...document.querySelectorAll(`${gridSel} .thumb[data-imgid]`)].find(e => /^crop-grid-2\./i.test(e.title));
    return el ? { imgid: el.dataset.imgid, title: el.title } : null;
  }, GRID), 'second copy thumbnail in Grid');
  await click(t, `${GRID} .thumb[data-imgid="${secondThumb.imgid}"]`);
  await click(t, 'button[data-tour="crop"]');
  await until(async () => !await present(GRID) && await present('.crop-overlay'), 'Crop opens on newly selected Grid photo');
  const info2 = await until(async () => {
    const s = await infoState();
    return s.shown && s.name === secondThumb.title ? s : null;
  }, `Info overlay shows newly opened photo (${secondThumb.title}) in Crop`);
  await t.evidence('crop-from-grid-second-photo');

  // 3. Photo menu path (a9f1286a residual): from Library, Photo menu → Crop & Geometry
  await textButton(t, '.crop-buttons', 'Cancel');
  await until(async () => !await present('.crop-overlay'), 'Cancel exits Crop after the second photo');
  await click(t, 'button[data-tour="library"]');
  await until(() => present(GRID), 'Library grid for the Photo menu path');
  if (!await present('[data-menu="Photo"]')) throw new Blocked('no in-window menu strip on this platform');
  await click(t, '[data-menu="Photo"]');
  await until(() => t.driver.observe(() => document.querySelector('[data-menu="Photo"]')?.getAttribute('aria-expanded') === 'true'), 'the Photo menu open');
  const cropItem = await t.driver.observe(inspect, '[data-menu-item="crop"]');
  assert(cropItem && !cropItem.disabled, 'Crop & Geometry is enabled in the Photo menu from Library');
  await click(t, '[data-menu-item="crop"]');
  await until(async () => !await present(GRID) && await present('.crop-overlay'), 'Crop opens from Library via the Photo menu');
  await t.evidence('crop-from-grid-photo-menu');
  await textButton(t, '.crop-buttons', 'Cancel');
  await until(async () => !await present('.crop-overlay'), 'Cancel exits Crop after the Photo menu path');

  // 4. R key path (a9f1286a residual): from Library, press R
  await click(t, 'button[data-tour="library"]');
  await until(() => present(GRID), 'Library grid for the R key path');
  await t.driver.keys('r');
  await until(async () => !await present(GRID) && await present('.crop-overlay'), 'Crop opens from Library via the R key');
  await t.evidence('crop-from-grid-r-key');
  await textButton(t, '.crop-buttons', 'Cancel');
  await until(async () => !await present('.crop-overlay'), 'Cancel exits Crop after the R key path');

  // Clean up: hide Info Overlay again (mode 2); Crop is already closed by the steps above
  while ((await infoState()).shown) {
    await t.driver.keys('i');
    await new Promise(r => setTimeout(r, 150));
  }
  t.measure({ name: 'crop-from-grid-info', info1, infoMode1, info2 });
}

// Issue #144 (86dbed46): an unapplied crop is discarded when switching to
// Library view, by the G key or the Library toolbar button. Before the fix
// both were ignored while cropping; now they leave Crop without applying and
// show the grid. The photo pixels are unchanged: the draft crop never reached
// the photo. Needs central registration in registry.mjs and suites.mjs.
export async function cropDiscardOnGrid(t) {
  const GRID = '.filmstrip.grid';
  const present = (sel) => t.driver.observe(s => !!document.querySelector(s), sel);
  // a case before may have left the Library grid open
  if (await present(GRID)) { await t.driver.keys('g'); await until(async () => !await present(GRID), 'back in the editor first'); }
  const baseline = await settledPhoto(t);

  // make a draft crop: drag the NW handle inward so the framing changes
  const draftCrop = async (what) => {
    await enter(t);
    const g0 = await t.driver.observe(geometry);
    const h = await reveal(t, '.crop-handle.nw');
    await t.driver.drag(h, { x: h.x + 60, y: h.y + 40 });
    await until(async () => {
      const g = await t.driver.observe(geometry);
      return g && area(g) < area(g0) - 20 && g;
    }, `crop framing changes before the ${what} discard`);
    await t.evidence(`crop-discard-${what}-draft`);
  };
  // leave the grid with G and require the photo pixels to match the baseline:
  // the discarded draft never reached the photo
  const reopenUnchanged = async (what) => {
    await t.driver.keys('g');
    await until(async () => !await present(GRID), `G leaves the grid after the ${what} discard`);
    await settledPhoto(t, p => p.hash === baseline.hash);
    await t.evidence(`crop-discard-${what}-restored`);
  };

  // --- G key path: G while cropping discards the crop and shows the grid ---
  await draftCrop('g');
  await t.driver.keys('g');
  await until(async () => await present(GRID) && !await present('.crop-overlay'), 'G discards the crop and shows the grid');
  await t.evidence('crop-discard-g-grid');
  await reopenUnchanged('g');

  // --- Library toolbar button path: the button discards the crop and shows the grid ---
  await settledPhoto(t);
  await draftCrop('toolbar');
  await click(t, 'button[data-tour="library"]');
  await until(async () => await present(GRID) && !await present('.crop-overlay'), 'Library button discards the crop and shows the grid');
  await t.evidence('crop-discard-toolbar-grid');
  await reopenUnchanged('toolbar');

  t.measure({ name: 'crop-discard-on-grid', baselineHash: baseline.hash });
}

// the guide drawn in the crop frame, and what the Grid menu says
function guide() {
  const menu = document.querySelector('[data-crop-grid]'), rect = document.querySelector('.crop-rect');
  const e = rect?.querySelector('[data-guide]');
  if (!menu || !e) return null;
  const a = e.getBoundingClientRect(), b = rect.getBoundingClientRect();
  const path = e.querySelector('path:not(.under)'), box = path?.getBBox();
  return { value: menu.value, kind: e.dataset.guide, flip: e.dataset.flip ?? null, d: path?.getAttribute('d') ?? null,
    stroke: path ? getComputedStyle(path).stroke : null, width: path ? getComputedStyle(path).strokeWidth : null,
    background: path ? null : getComputedStyle(e).backgroundImage, drawn: box ? [box.width, box.height] : null,
    covers: Math.abs(a.width - b.width) <= 3 && Math.abs(a.height - b.height) <= 3 };
}
export async function cropGuideOverlays(t) {
  const menu = '[data-crop-grid]';
  const shown = (kind, more = () => true) => until(async () => {
    const g = await t.driver.observe(guide);
    return g && g.kind === kind && g.value === kind && more(g) && g;
  }, `the ${kind} guide`);
  const kinds = ['thirds', 'fine', 'golden', 'spiral', 'diagonals', 'triangles'];
  await enter(t);
  const paths = new Set();
  for (const kind of kinds) {
    await choose(t, menu, kind);
    const g = await shown(kind);
    assert(g.covers, `${kind} covers the crop frame`);
    if (kind === 'thirds' || kind === 'fine') assert.match(g.background, /linear-gradient/);
    else {
      assert(g.d && g.stroke !== 'none' && g.width === '1px', `${kind} is stroked: ${JSON.stringify(g)}`);
      assert(g.drawn[0] > 0 && g.drawn[1] > 0, `${kind} has lines`);
      paths.add(g.d);
    }
    await t.evidence(`guide-${kind}`);
  }
  assert.equal(paths.size, 4, 'each drawn guide has its own lines');
  // O goes on from the last one to the first, also with the menu focused
  await choose(t, menu, 'thirds');
  for (const kind of [...kinds.slice(1), 'thirds']) { await t.driver.keys('o'); await shown(kind); }
  for (const [kind, turns] of [['spiral', 4], ['triangles', 2]]) {
    await choose(t, menu, kind);
    const first = await shown(kind);
    const seen = new Set([first.d]);
    let last = first;
    for (let i = 1; i <= turns; i++) {
      await t.driver.chord('\uE008', 'O');
      last = await shown(kind, g => g.d !== last.d);
      seen.add(last.d);
      await t.evidence(`${kind}-turn-${i}`);
    }
    assert.equal(seen.size, turns, `${kind} has ${turns} orientations`);
    assert.equal(last.d, first.d, `${kind} comes round again`);
  }
  await t.driver.chord('\uE008', 'O');
  const turned = await shown('triangles', g => g.flip === '1');
  await textButton(t, '.crop-buttons', 'Cancel');
  await until(() => t.driver.observe(() => !document.querySelector('.crop-overlay')), 'crop tool left');
  await enter(t);
  const again = await shown('triangles', g => g.flip === '1');
  assert.equal(again.d, turned.d, 'the guide and its turn are remembered');
  await t.driver.chord('\uE008', 'O');
  await choose(t, menu, 'thirds');
  await textButton(t, '.crop-buttons', 'Cancel');
}

export async function cropDragRotate(t) {
  const angle = '.crop-angle [data-control-id="tf_rotate"] input[type=range]';
  const rotate = async () => Number((await t.driver.observe(inspect, angle)).value);
  const rotateIs = (want, label, within = 1.5) => until(async () => {
    const v = await rotate();
    return Math.abs(v - want) <= within && { value: v };
  }, `${label}: Rotate near ${want}`);
  const overlayShown = () => until(() => t.driver.observe(geometry), 'crop overlay');
  const baseline = await settledPhoto(t);
  await enter(t);
  // shrink the frame so there is a dimmed area inside the photo to drag in
  for (const [corner, sign] of [['nw', 1], ['se', -1]]) {
    const before = await t.driver.observe(geometry), h = await reveal(t, `.crop-handle.${corner}`);
    await t.driver.drag(h, { x: h.x + sign * before.overlay.width * .18, y: h.y + sign * before.overlay.height * .18 });
    await until(async () => area(await t.driver.observe(geometry)) < area(before) - 20, `${corner} shrinks the frame`);
  }
  const framed = await overlayShown();
  const c = { x: framed.rect.x + framed.rect.width / 2, y: framed.rect.y + framed.rect.height / 2 };
  // in the dimmed area right of the frame, clear of its edge handle
  const radius = (framed.rect.width + framed.overlay.x + framed.overlay.width - framed.rect.x - framed.rect.width) / 2;
  const from = { x: c.x + radius, y: c.y };
  assert(from.x > framed.rect.x + framed.rect.width + 24, 'room outside the frame');
  const at = deg => ({ x: c.x + radius * Math.cos(deg * Math.PI / 180), y: c.y + radius * Math.sin(deg * Math.PI / 180) });
  assert.equal(await rotate(), 0, 'the fixture starts unrotated');
  const framedPhoto = await settledPhoto(t);

  await t.driver.point(from.x, from.y);
  assert.equal(await rotate(), 0, 'a click changes nothing');
  assert.match(await t.driver.observe(() => getComputedStyle(document.querySelector('.crop-overlay')).cursor), /svg/);

  // screen y runs down, so a growing angle is a clockwise drag
  for (const [turn, label] of [[20, 'clockwise'], [-20, 'counterclockwise']]) {
    try {
      await t.driver.hold(from, at(turn));
      const shown = await until(() => t.driver.observe(() => document.querySelector('.straighten-angle')?.textContent?.trim()), 'angle beside the pointer');
      assert.match(shown, turn > 0 ? /^\+\d/ : /^[-\u2212]\d/, `${label} shows a signed angle`);
      // the photo itself turns under the held pointer, before the release
      // (either via live compositor rotation on the sharp canvas or a rendered frame)
      await until(async () => {
        const tf = await t.driver.observe(() => document.querySelector('canvas.layer.sharp')?.style.transform ?? '');
        const m = /rotate\(([-+]?\d+(?:\.\d+)?)deg\)/.exec(tf);
        if (m && (turn > 0 ? Number(m[1]) > 5 : Number(m[1]) < -5)) return true;
        return (await t.driver.observe(read.photo))?.hash !== framedPhoto.hash;
      }, `the photo turns during the ${label} drag`);
      await pause(1000);
      await t.evidence(`turning-${label}`);
    } finally {
      await t.driver.release();
    }
    await rotateIs(turn, label);
    await overlayShown();
    const turned = await settledPhoto(t, p => p.hash !== framedPhoto.hash);
    await until(async () => !/rotate\(/.test(await t.driver.observe(() => document.querySelector('canvas.layer.sharp')?.style.transform ?? '')),
      `compositor rotation clears after ${label} settles`);
    t.measure({ name: `drag-${label}`, value: await rotate(), hash: turned.hash, before: framedPhoto.hash });
    await t.evidence(`turned-${label}`);
    await undoRedo(t, 'undo');
    await rotateIs(0, `one Undo after ${label}`, 0);
    await settledPhoto(t, p => p.hash === framedPhoto.hash);
  }

  // Shift pressed during the drag: a fifth of the pointer's turn from there
  try {
    await t.driver.hold(from, at(20));
    await rotateIs(20, 'before Shift');
    await t.driver.keyDown('\uE008');
    await t.driver.dropAt(at(40), at(20));
  } finally {
    await t.driver.keyUp('\uE008');
    await t.driver.release();
  }
  await rotateIs(24, 'fine steps with Shift');
  await overlayShown();
  await undoRedo(t, 'undo');
  await rotateIs(0, 'one Undo after the fine drag', 0);

  try {
    await t.driver.hold(from, at(25));
    await rotateIs(25, 'before Escape');
    await t.driver.keys('\uE00C');
    await rotateIs(0, 'Escape restores', 0);
  } finally {
    await t.driver.release();
  }
  await overlayShown();
  await settledPhoto(t, p => p.hash === framedPhoto.hash);

  // Shift held at the press draws the straighten line, not a turn
  const line = { x: from.x, y: c.y - 60 }, end = { x: from.x + 10, y: c.y + 60 };
  await t.driver.modifiedDrag('\uE008', line, end);
  // a line 4.76 degrees off upright
  const off = Math.atan2(end.x - line.x, end.y - line.y) * 180 / Math.PI;
  const straightened = await until(async () => { const v = await rotate(); return Math.abs(v) > 1 && { v }; }, 'Shift-drag straightens');
  assert(Math.abs(Math.abs(straightened.v) - off) < 1, `straighten line angle: ${straightened.v} for ${off}`);
  await overlayShown();
  await undoRedo(t, 'undo');
  await rotateIs(0, 'Undo after the line', 0);

  const before = await overlayShown();
  await t.driver.drag(c, { x: c.x + 30, y: c.y + 20 });
  const moved = await until(async () => {
    const g = await t.driver.observe(geometry);
    return g && g.rect.x - before.rect.x > 15 && g.rect.y - before.rect.y > 10 && g;
  }, 'a drag inside moves the frame');
  assert(Math.abs(moved.rect.width - before.rect.width) < 3, 'the frame keeps its size');
  assert.equal(await rotate(), 0, 'and does not turn the photo');
  await textButton(t, '.crop-buttons', 'Cancel');
  await settledPhoto(t, p => p.hash === baseline.hash);
}
