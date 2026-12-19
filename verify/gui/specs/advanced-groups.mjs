// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { click, openTool, reveal, undoRedo } from '../support/controls.mjs';
import { count, pick } from '../support/cards.mjs';
import { panel } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';
import { setMode } from './editing-mode.mjs';
import { addCard, foldOpen, openFold } from './advanced-exposure.mjs';
import { waitSetting } from '../support/settings.mjs';

const KEY = 'immage.editMode';
const meanError = (a, b) => { let e = 0; for (let i = 0; i < a.rgba.length; i++) e += Math.abs(a.rgba[i] - b.rgba[i]); return e / a.rgba.length; };

// a card as the page shows it: its switch, tabs, and the controls drawn
const card = (t, sel) => t.driver.observe(s => {
  const c = document.querySelector(s);
  if (!c) return null;
  return {
    on: c.querySelector('input.switch').checked,
    title: c.querySelector('.module-card-title')?.textContent.trim(),
    open: !!c.querySelector(':scope > .collapse.open'),
    tabs: [...c.querySelectorAll('.module-card-tabs [role=tab]')].map(b => ({ name: b.textContent.trim(), on: b.getAttribute('aria-selected') === 'true' })),
    controls: [...c.querySelectorAll('[data-control-id^="adv:"]')].map(e => ({
      id: e.getAttribute('data-control-id').slice(4), value: e.querySelector('input[type=range]') ? +e.querySelector('input[type=range]').value : null,
      shown: e.querySelector('.value')?.textContent.trim() ?? null })),
  };
}, sel);

// adds a module from the group's Add module (or finds its card), checks the
// card, and that adding it changed the photo when `changes`; undo of the add
// returns the photo
async function addAndCheck(t, group, op, title, expect, changes) {
  const sel = `[data-panel-id="${group}"] [data-module^="${op}#"]`;
  await panel(t, group);
  const before = await settledPhoto(t);
  const added = await addCard(t, group, op, sel);
  // a module the photo already has keeps its card folded until it is edited
  await openFold(t, sel, added);
  const c = await until(async () => { const x = await card(t, sel); return x?.open && x.controls.length && x; }, `${title} card open with its controls`);
  assert.match(c.title, new RegExp(`^${title}\\b`), `the card is titled ${title}`);
  for (const id of expect.controls) assert(c.controls.some(x => x.id === id), `${title} shows ${id}: ${JSON.stringify(c.controls)}`);
  if (expect.tabs) assert.deepEqual(c.tabs.map(x => x.name), expect.tabs, `${title} tabs`);
  t.measure({ name: `${op}-card`, group, added, card: c });
  await t.evidence(`${op}-card`);
  let after = before;
  if (added) {
    assert(c.on, `${title} is on after Add module`);
    if (changes) {
      after = await settledPhoto(t, p => meanError(p, before) > .5);
      t.measure({ name: `${op}-added`, meanAbsoluteError: meanError(after, before) });
    }
  }
  return { sel, before, after, added, card: c };
}

// types a value into a card's slider through its numeric editor
async function type(t, sel, id, text) {
  const slider = `${sel} [data-control-id="adv:${id}"]`;
  const v = await reveal(t, `${slider} .value`);
  await t.driver.point(v.x, v.y, 2);
  await until(() => t.driver.observe(s => !!document.querySelector(`${s} .value-edit`), slider), `${id} numeric editor`);
  await t.driver.keys(...text, '\uE007'); // Enter
}

export async function advancedGroups(t) {
  await settledPhoto(t);
  await openTool(t, 'adjust');
  const originalValue = await waitSetting(t, KEY, () => true, 'settings file readable');
  const original = originalValue === 'advanced' ? 'Advanced' : 'Simple';
  try {
    if (original === 'Simple') await setMode(t, 'Advanced');
    await openTool(t, 'adjust');

    // 1. Tone Curve: the tone equalizer card with darktable's three pages;
    // raising the -4 EV band brightens the photo, undo returns it
    const te = await addAndCheck(t, 'tonecurve', 'toneequal', 'Tone equalizer',
      { controls: ['noise', 'shadows', 'speculars'], tabs: ['Simple', 'Advanced', 'Masking'] }, false);
    const base = await settledPhoto(t);
    await type(t, te.sel, 'shadows', '1');
    const raised = await until(async () => { const c = await card(t, te.sel); const s = c.controls.find(x => x.id === 'shadows'); return Math.abs(s.value - 1) < .02 && c; }, '-4 EV band typed as +1');
    assert(raised.on, 'the tone equalizer is on after an edit');
    const bright = await settledPhoto(t, p => meanError(p, base) > .5);
    t.measure({ name: 'toneequal-band', meanAbsoluteError: meanError(bright, base), luma: [base.luma, bright.luma] });
    assert(bright.luma > base.luma, `raising -4 EV: luma ${bright.luma} not above ${base.luma}`);
    await t.evidence('toneequal-band');
    // the Masking page swaps the controls for its own
    await click(t, `${te.sel} .module-card-tabs [role=tab]:nth-child(3)`);
    const masking = await until(async () => { const c = await card(t, te.sel); return c.tabs[2]?.on && c.controls.some(x => x.id === 'method') && c; }, 'Masking tab shown');
    assert(!masking.controls.some(x => x.id === 'shadows'), 'the Simple page bands hide on the Masking tab');
    t.measure({ name: 'toneequal-masking', controls: masking.controls.map(x => x.id) });
    await t.evidence('toneequal-masking');
    await undoRedo(t, 'undo');
    const undone = await settledPhoto(t, p => meanError(p, base) < 1);
    const undoError = meanError(undone, base);
    t.measure({ name: 'toneequal-undo', meanAbsoluteError: undoError });
    assert(undoError < 1, `undo: photo mean pixel error ${undoError} exceeds 1/255`);

    // 2. Tone Curve: shadows and highlights, all eight controls, no tabs;
    // adding it with darktable's defaults (shadows +50) changes the photo
    await addAndCheck(t, 'tonecurve', 'shadhi', 'Shadows and highlights',
      { controls: ['shadows', 'highlights', 'whitepoint', 'shadhi_algo', 'radius', 'compress', 'shadows_ccorrect', 'highlights_ccorrect'], tabs: [] }, true);

    // 3. Color: velvia (strength 25 by default) changes the photo when added;
    // undo returns it
    const v = await addAndCheck(t, 'hsl', 'velvia', 'Velvia', { controls: ['strength', 'bias'], tabs: [] }, true);
    if (v.added) {
      await undoRedo(t, 'undo');
      const back = await settledPhoto(t, p => meanError(p, v.before) < 1);
      const backError = meanError(back, v.before);
      t.measure({ name: 'velvia-undo', meanAbsoluteError: backError });
      assert(backError < 1, `undo of Add velvia: photo mean pixel error ${backError} exceeds 1/255`);
    }

    // 4. Color: rgb primaries, a hue slider shown in degrees
    const pr = await addAndCheck(t, 'hsl', 'primaries', 'RGB primaries', { controls: ['red_hue', 'red_purity'], tabs: [] }, false);
    const hue = pr.card.controls.find(x => x.id === 'red_hue');
    t.measure({ name: 'primaries-hue', shown: hue.shown });
    assert.match(hue.shown, /°$/, `red hue shows degrees: ${hue.shown}`);

    // 5. B&W: listed though the photo is in color. Add module's color
    // calibration turns on Simple's Black & White, so the card is that
    // instance, Gray page first, and the photo loses its color; undo returns it
    const bwSel = '[data-panel-id="bw"] [data-module^="channelmixerrgb#"]';
    await panel(t, 'bw');
    const title = await t.driver.observe(() => document.querySelector('[data-panel-id="bw"] .panel-title .panel-title-label')?.textContent.trim());
    assert.equal(title, 'B&W', 'the B&W group shows, titled B&W');
    const color = await settledPhoto(t);
    const cal = await addAndCheck(t, 'bw', 'channelmixerrgb', 'Color calibration',
      { controls: ['grey[0]', 'grey[1]', 'grey[2]', 'normalize_grey'] }, false);
    assert.equal(cal.card.tabs[0]?.name, 'Gray', `Gray page first: ${JSON.stringify(cal.card.tabs)}`);
    assert(cal.card.on, 'the B&W calibration is on after Add module');
    const gray = await settledPhoto(t, p => meanError(p, color) > .5);
    t.measure({ name: 'bw-calibration', meanAbsoluteError: meanError(gray, color) });
    await t.evidence('bw-calibration');
    // only the B&W group shows that instance; Basic keeps the photo's first
    const basicCal = await t.driver.observe(() => document.querySelectorAll('[data-panel-id="basic"] [data-module^="channelmixerrgb#"]').length);
    assert(basicCal <= 1, `Basic shows ${basicCal} color calibration cards`);
    await undoRedo(t, 'undo');
    const colorBack = await settledPhoto(t, p => meanError(p, color) < 1);
    t.measure({ name: 'bw-undo', meanAbsoluteError: meanError(colorBack, color) });
    assert(meanError(colorBack, color) < 1, `undo of B&W: photo mean pixel error ${meanError(colorBack, color)} exceeds 1/255`);

    // 6. B&W: monochrome's one slider
    await addAndCheck(t, 'bw', 'monochrome', 'Monochrome', { controls: ['highlights'], tabs: [] }, true);

    // 7. Color Grading: color balance rgb is Basic's instance, 4 ways first;
    // color balance shows a factor and red, green and blue per range
    const cb = await addAndCheck(t, 'colorgrading', 'colorbalancergb', 'Color balance rgb',
      { controls: ['shadows_Y', 'highlights_H', 'midtones_C'], tabs: ['4 ways', 'Master', 'Masks'] }, false);
    assert(cb.card.tabs[0].on, `4 ways selected: ${JSON.stringify(cb.card.tabs)}`);
    const basicCb = await t.driver.observe(() => document.querySelectorAll('[data-panel-id="basic"] [data-module^="colorbalancergb#"]').length);
    t.measure({ name: 'colorbalancergb-basic-cards', count: basicCb });
    await addAndCheck(t, 'colorgrading', 'colorbalance', 'Color balance',
      { controls: ['mode', 'saturation', 'lift[0]', 'lift[1]', 'gain[3]'], tabs: [] }, false);
    // 8. Color Grading: colorize (saturation 50% by default) changes the photo
    await addAndCheck(t, 'colorgrading', 'colorize', 'Colorize',
      { controls: ['hue', 'saturation', 'lightness', 'source_lightness_mix'], tabs: [] }, true);

    // 9. Detail: Add diffuse or sharpen makes Simple's Sharpening instance,
    // which only the Detail card shows; Basic's card keeps the first
    const ds = await addAndCheck(t, 'detail', 'diffuse', 'Diffuse or sharpen',
      { controls: ['iterations', 'radius', 'regularization'], tabs: [] }, false);
    assert(ds.card.on, 'the Sharpening instance is on after Add module');
    const iter = ds.card.controls.find(x => x.id === 'iterations');
    t.measure({ name: 'diffuse-sharpen', iterations: iter.value });
    assert.equal(iter.value, 3, `Add module makes darktable's "sharpness | normal" 3 iterations: ${iter.value}`);
    const detailDs = await t.driver.observe(() => document.querySelectorAll('[data-panel-id="detail"] [data-module^="diffuse#"]').length);
    assert.equal(detailDs, 1, `Detail shows ${detailDs} diffuse or sharpen cards`);
    // 10. Detail: denoise (profiled) sliders, the wavelet mode's, and its
    // wavelet curve's luma and chroma tabs
    await addAndCheck(t, 'detail', 'denoiseprofile', 'Denoise',
      { controls: ['mode', 'strength', 'wavelet_color_mode'], tabs: ['luma', 'chroma'] }, false);
    // 11. Detail: lowpass (radius 10 by default) blurs the photo when added
    await addAndCheck(t, 'detail', 'lowpass', 'Lowpass',
      { controls: ['radius', 'lowpass_algo', 'saturation'], tabs: [] }, true);
    // 12. Lens Corrections: darktable renders the lens module's defaults
    // until an edit sets has_been_set, which the card sends with each edit:
    // typing a manual vignette strength changes the photo
    const lc = await addAndCheck(t, 'lens', 'lens', 'Lens correction',
      { controls: ['method', 'modify_flags', 'v_strength', 'v_radius', 'v_steepness'], tabs: [] }, false);
    const unvignetted = await settledPhoto(t);
    // the editor takes display units (ModuleCard fieldControl: a "%" slider over
    // a small range shows value*100), so raw strength 0.8 is typed as "80"
    await type(t, lc.sel, 'v_strength', '80');
    await until(async () => { const c = await card(t, lc.sel); const s = c.controls.find(x => x.id === 'v_strength'); return Math.abs(s.value - .8) < .01 && c; }, 'vignette strength typed as 0.8');
    const vignetted = await settledPhoto(t, p => meanError(p, unvignetted) > .5);
    t.measure({ name: 'lens-vignette', meanAbsoluteError: meanError(vignetted, unvignetted) });
    await t.evidence('lens-vignette');
    // 13. Transform: a typed rotation turns the photo, and the card refits
    // the crop with it, as Simple's Rotate does: no black corners
    const rp = await addAndCheck(t, 'transform', 'ashift', 'Rotate and perspective',
      { controls: ['rotation', 'lensshift_v', 'lensshift_h', 'shear', 'aspect'], tabs: [] }, false);
    const level = await settledPhoto(t);
    // the editor takes display units and ashift's Rotation shows raw * -1
    // (advancedLayout.ts: darktable's positive rotation is counter-clockwise,
    // the readout flips the sign), so a raw rotation of +5 is typed as "-5"
    await type(t, rp.sel, 'rotation', '-5');
    await until(async () => { const c = await card(t, rp.sel); const s = c.controls.find(x => x.id === 'rotation'); return Math.abs(s.value - 5) < .01 && c; }, 'rotation typed as 5');
    const rotated = await settledPhoto(t, p => meanError(p, level) > .5);
    const corner = (p, x, y) => Math.max(...p.rgba.slice((y * 64 + x) * 4, (y * 64 + x) * 4 + 3));
    const corners = [[0, 0], [63, 0], [0, 63], [63, 63]].map(([x, y]) => corner(rotated, x, y));
    t.measure({ name: 'ashift-rotation', meanAbsoluteError: meanError(rotated, level), corners });
    await t.evidence('ashift-rotation');
    assert(corners.every(c => c > 8), `black corners after a rotation: ${corners}`);
    // the Shear slider (cc3a362b): a typed shear turns the frame and the
    // card refits the crop with it, as the rotation does; undo returns the
    // rotated frame
    await type(t, rp.sel, 'shear', '0.1');
    await until(async () => { const c = await card(t, rp.sel); const s = c.controls.find(x => x.id === 'shear'); return Math.abs(s.value - .1) < .001 && c; }, 'shear typed as 0.1');
    const sheared = await settledPhoto(t, p => meanError(p, rotated) > .5);
    const shearedCorners = [[0, 0], [63, 0], [0, 63], [63, 63]].map(([x, y]) => corner(sheared, x, y));
    t.measure({ name: 'ashift-shear', meanAbsoluteError: meanError(sheared, rotated), corners: shearedCorners });
    await t.evidence('ashift-shear');
    assert(shearedCorners.every(c => c > 8), `black corners after a shear: ${shearedCorners}`);
    await undoRedo(t, 'undo');
    await settledPhoto(t, p => meanError(p, rotated) < 1);
    // 14. Transform: the orientation card's buttons turn the photo as the
    // toolbar does; a quarter turn swaps the frame's sides, undo turns back
    const fsel = '[data-panel-id="transform"] [data-module^="flip#"]';
    const fc = await until(() => card(t, fsel), 'orientation card');
    if (!await foldOpen(t, fsel)) await click(t, `${fsel} .module-card-head`);
    await until(() => t.driver.observe(s => !!document.querySelector(s), `${fsel} .module-card-turns button`), 'turn buttons shown');
    const wide = p => p.width > p.height;
    const unturned = await settledPhoto(t);
    await click(t, `${fsel} button[title="Rotate 90 degrees CW"]`);
    const turned = await settledPhoto(t, p => wide(p) !== wide(unturned));
    t.measure({ name: 'orientation-turn', before: [unturned.width, unturned.height], after: [turned.width, turned.height] });
    await t.evidence('orientation-turn');
    await undoRedo(t, 'undo');
    await settledPhoto(t, p => wide(p) === wide(unturned));
    // 15. Effects: bloom's default threshold (90) leaves a photo without
    // bright areas unchanged, so a typed threshold of 40 must change it;
    // blurs shows the lens blur's sliders for its default type
    const bm = await addAndCheck(t, 'effects', 'bloom', 'Bloom',
      { controls: ['size', 'threshold', 'strength'], tabs: [] }, false);
    const unbloomed = await settledPhoto(t);
    await type(t, bm.sel, 'threshold', '40');
    await until(async () => { const c = await card(t, bm.sel); const s = c.controls.find(x => x.id === 'threshold'); return Math.abs(s.value - 40) < .01 && c; }, 'bloom threshold typed as 40');
    const bloomed = await settledPhoto(t, p => meanError(p, unbloomed) > .5);
    t.measure({ name: 'bloom-threshold', meanAbsoluteError: meanError(bloomed, unbloomed) });
    const bl = await addAndCheck(t, 'effects', 'blurs', 'Blurs',
      { controls: ['radius', 'type', 'blades', 'concavity', 'linearity', 'rotation'], tabs: [] }, false);
    assert(!bl.card.controls.some(x => x.id === 'angle'), 'a lens blur card shows the motion blur direction');
    // 16. Technical: the photo's input color profile card lists the
    // profiles it can use, the current one chosen; color reconstruction's
    // hue waits for the hue precedence
    const isel = await panel(t, 'technical') + ' [data-module^="colorin#"]';
    const ic = await until(() => card(t, isel), 'input color profile card');
    if (!await foldOpen(t, isel)) await click(t, `${isel} .module-card-head`);
    const menus = await until(() => t.driver.observe(s => {
      const pick = id => {
        const e = document.querySelector(`${s} [data-control-id="adv:${id}"]`);
        const sel = e?.querySelector('select');
        return sel ? { value: sel.value, options: [...sel.options].map(o => o.textContent.trim()) }
          : e && { options: [...e.querySelectorAll('button')].map(b => b.textContent.trim()) };
      };
      const r = { input: pick('input_profile'), working: pick('working_profile'), clipping: pick('normalize') };
      // the profile lists arrive from the engine after the card mounts
      return r.input && r.working && r.clipping && r.input.options.length > 1 && r.working.options.length > 1 && r;
    }, isel), 'input color profile menus');
    t.measure({ name: 'colorin-profiles', ...menus });
    await t.evidence('colorin-card');
    assert(menus.input.options.length > 1 && menus.working.options.length > 1, `profile menus: ${JSON.stringify(menus)}`);
    assert(!menus.input.options.includes('Current profile'), `the photo's input profile is not among its profiles: ${JSON.stringify(menus.input)}`);
    const cr = await addAndCheck(t, 'technical', 'colorreconstruct', 'Color reconstruction',
      { controls: ['threshold', 'spatial', 'range', 'precedence'], tabs: [] }, false);
    assert(!cr.card.controls.some(x => x.id === 'hue'), 'color reconstruction shows hue without the hue precedence');
    await t.evidence('groups-done');
  } finally {
    try {
      const now = await t.driver.observe(() => !!document.querySelector('.advanced-search'));
      if (now !== (original === 'Advanced')) await setMode(t, original);
    } catch { /* the failure above is the one to report */ }
  }
}

export async function toneequalDiagnostics(t) {
  await settledPhoto(t);
  await openTool(t, 'adjust');
  const mode = await waitSetting(t, KEY, () => true, 'settings file readable');
  try {
    if (mode !== 'advanced') await setMode(t, 'Advanced');
    await openTool(t, 'adjust');
    const te = await addAndCheck(t, 'tonecurve', 'toneequal', 'Tone equalizer',
      { controls: ['shadows'], tabs: ['Simple', 'Advanced', 'Masking'] }, false);
    const tabs = `${te.sel} .module-card-tabs [role=tab]`;
    const readHistogram = () => t.driver.observe(s => document.querySelector(s)?.getAttribute('d'),
      `${te.sel} .tone-mask-histogram`);
    await click(t, `${tabs}:nth-child(2)`);
    const histogram = await until(readHistogram, 'Tone equalizer histogram appears behind the curve');
    await t.evidence('toneequal-histogram');
    await click(t, `${te.sel} [data-control-id="adv:auto-exposure_boost"]`);
    await until(async () => {
      const path = await readHistogram();
      return path && path !== histogram;
    }, 'Histogram refreshes after changing mask exposure');

    const normal = await settledPhoto(t);
    await click(t, `${tabs}:nth-child(3)`);
    const toggle = `${te.sel} [data-control-id="adv:tone-mask-preview"] input`;
    await click(t, toggle);
    await until(() => t.driver.observe(s => {
      const canvas = document.querySelector(s);
      if (!canvas || canvas.hidden || !canvas.width || !canvas.height) return false;
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let low = 255, high = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        low = Math.min(low, pixels[i]);
        high = Math.max(high, pixels[i]);
      }
      return high - low > 10;
    }, `${te.sel} .tone-mask-preview`), 'Exposure mask appears as a non-flat preview');
    assert.ok(meanError(await settledPhoto(t), normal) < 0.1, 'The photo preview stays in its ordinary view');
    await t.evidence('toneequal-mask');
    await click(t, toggle);
    await until(() => t.driver.observe(s => !document.querySelector(s), `${te.sel} .tone-mask-preview`),
      'Exposure mask preview closes');
  } finally {
    if (mode !== 'advanced') await setMode(t, 'Simple');
  }
}

export async function advancedModuleControls(t) {
  await settledPhoto(t);
  await openTool(t, 'adjust');
  const mode = await waitSetting(t, KEY, () => true, 'settings file readable');
  try {
    if (mode !== 'advanced') await setMode(t, 'Advanced');
    await openTool(t, 'adjust');
    const te = await addAndCheck(t, 'tonecurve', 'toneequal', 'Tone equalizer',
      { controls: ['shadows'], tabs: ['Simple', 'Advanced', 'Masking'] }, false);
    const beforeCurve = await settledPhoto(t);
    await click(t, `${te.sel} .module-card-tabs [role=tab]:nth-child(2)`);
    const toneGraph = `${te.sel} [data-curve="toneequal"]`;
    const toneNode = `${toneGraph} [role="slider"][aria-label="-4 EV"]`;
    const band = await reveal(t, toneNode);
    await t.driver.drag(band, { x: band.x, y: band.y - 18 });
    await settledPhoto(t, p => meanError(p, beforeCurve) > .5);
    await t.evidence('toneequal-advanced-curve');
    // the Advanced page's curve smoothing slider (331906b3): typing a
    // position re-fits the curve and changes the frame; undo and the
    // slider's double-click reset return both (ToneEqualizerCurve.tsx)
    const smoothingSel = `${te.sel} [data-control-id="adv:smoothing"]`;
    const smoothValue = () => t.driver.observe(s => {
      const range = document.querySelector(s)?.querySelector('input[type=range]');
      return range ? +range.value : null;
    }, smoothingSel);
    const curvePath = () => t.driver.observe(s => document.querySelector(`${s} path.line`)?.getAttribute('d'), toneGraph);
    await until(async () => (await smoothValue()) !== null, 'the curve smoothing slider');
    const smooth0 = await smoothValue();
    assert(smooth0 !== null && Math.abs(smooth0) < 0.02, `smoothing starts at its neutral position: ${smooth0}`);
    const path0 = await curvePath();
    assert(path0, 'the Advanced curve is drawn');
    const beforeSmoothing = await settledPhoto(t);
    const near = async (want, tol = 0.02) => { const v = await smoothValue(); return v !== null && Math.abs(v - want) < tol; };
    await type(t, te.sel, 'smoothing', '1');
    await until(() => near(1), 'curve smoothing typed as 1');
    const path1 = await curvePath();
    assert(path1 && path1 !== path0, 'the curve re-fits at the new smoothing');
    const smoothed = await settledPhoto(t, p => p.hash !== beforeSmoothing.hash);
    t.measure({ name: 'toneequal-smoothing', meanAbsoluteError: meanError(smoothed, beforeSmoothing) });
    await t.evidence('toneequal-smoothing');
    await undoRedo(t, 'undo');
    await until(() => near(0), 'undo returns the smoothing position');
    assert.equal(await curvePath(), path0, 'undo restores the curve');
    await settledPhoto(t, p => meanError(p, beforeSmoothing) < 1);
    await type(t, te.sel, 'smoothing', '1');
    await until(() => near(1), 'curve smoothing typed as 1 again');
    const smoothLabel = await reveal(t, `${smoothingSel} label`);
    await t.driver.point(smoothLabel.x, smoothLabel.y, 2);
    await until(() => near(0), 'double-click resets the smoothing position');
    assert.equal(await curvePath(), path0, 'the reset restores the curve');
    await settledPhoto(t, p => meanError(p, beforeSmoothing) < 1);
    await t.evidence('toneequal-smoothing-reset');
    const exposureBefore = (await card(t, te.sel)).controls.find(x => x.id === 'exposure_boost').value;
    await click(t, `${te.sel} [data-control-id="adv:auto-exposure_boost"]`);
    await until(async () => {
      const controls = (await card(t, te.sel)).controls;
      return controls.find(x => x.id === 'exposure_boost')?.value !== exposureBefore;
    }, 'Tone equalizer Auto exposure applies compensation');
    await t.evidence('toneequal-auto-exposure');

    // Mask contrast compensation and its Auto button (331906b3): the
    // compensation shows only for the guided filter and EIGF (toneequal.c's
    // show_guiding_controls), hidden for "no"; Auto applies the engine's
    // compensation. The default Preserve details is EIGF, so it shows now.
    const contrastSel = `${te.sel} [data-control-id="adv:contrast_boost"]`;
    const autoContrastSel = `${te.sel} [data-control-id="adv:auto-contrast_boost"]`;
    const contrastValue = async () => (await card(t, te.sel)).controls.find(x => x.id === 'contrast_boost')?.value;
    const masking = `${te.sel} .module-card-tabs [role=tab]:nth-child(3)`;
    const advanced = `${te.sel} .module-card-tabs [role=tab]:nth-child(2)`;
    await until(() => t.driver.observe(s => !!document.querySelector(s), contrastSel), 'Mask contrast compensation shown for EIGF');
    await click(t, masking);
    await pick(t, te.sel, 'adv:details', /^No$/);
    await click(t, advanced);
    await until(() => t.driver.observe(s => !document.querySelector(s), contrastSel), 'Mask contrast compensation hidden for no filter');
    await click(t, masking);
    await pick(t, te.sel, 'adv:details', /^Guided filter$/);
    await click(t, advanced);
    await until(() => t.driver.observe(s => !!document.querySelector(s), contrastSel), 'Mask contrast compensation shown for the guided filter');
    await until(() => t.driver.observe(s => !!document.querySelector(s), autoContrastSel), 'Auto mask contrast shown');
    // type a deliberately off value, then Auto must move it; undo twice
    // returns the typed value and the default
    const beforeContrast = await settledPhoto(t);
    await type(t, te.sel, 'contrast_boost', '2');
    await until(async () => Math.abs((await contrastValue()) - 2) < 0.001, 'contrast compensation typed as 2');
    const beforeAuto = await settledPhoto(t);
    await click(t, autoContrastSel);
    await until(async () => {
      const v = await contrastValue();
      return v !== undefined && v !== null && Math.abs(v - 2) > 1e-9;
    }, 'Tone equalizer Auto contrast applies compensation');
    const autoValue = await contrastValue();
    const afterAuto = await settledPhoto(t, p => p.hash !== beforeAuto.hash);
    t.measure({ name: 'toneequal-auto-contrast', typed: 2, auto: autoValue, meanAbsoluteError: meanError(afterAuto, beforeAuto) });
    await t.evidence('toneequal-auto-contrast');
    await undoRedo(t, 'undo');
    await until(async () => Math.abs((await contrastValue()) - 2) < 0.001, 'undo returns the typed contrast compensation');
    await settledPhoto(t, p => meanError(p, beforeAuto) < 1);
    await undoRedo(t, 'undo');
    await until(async () => Math.abs(await contrastValue()) < 0.001, 'undo returns the default contrast compensation');
    await settledPhoto(t, p => meanError(p, beforeContrast) < 1);

    // the B&W group's own Color equalizer card (331906b3): Add module there
    // turns on the color equalizer's first instance — the same instance the
    // Color group's card shows — and the B&W card leads with the Brightness
    // page (advancedLayout.ts reorders its fields)
    const bwBefore = await settledPhoto(t);
    const bwEq = await addAndCheck(t, 'bw', 'colorequal', 'Color equalizer',
      { controls: ['hue_shift', 'bright_orange'], tabs: ['Brightness', 'Hue', 'Saturation'] }, false);
    assert(bwEq.added, 'the B&W group adds the color equalizer');
    assert(bwEq.card.on, 'the B&W color equalizer is on after Add module');
    assert(bwEq.card.tabs[0]?.on, `the Brightness page comes first: ${JSON.stringify(bwEq.card.tabs)}`);
    const bwGraph = `${bwEq.sel} [data-curve="colorequal"]`;
    await until(() => t.driver.observe(s => document.querySelector(`${s} svg`)?.getAttribute('aria-label'), bwGraph)
      .then(label => label === 'Brightness'), 'the B&W card shows the Brightness graph first');
    const bwAdded = await settledPhoto(t, p => p.hash !== bwBefore.hash);
    t.measure({ name: 'colorequal-bw-added', meanAbsoluteError: meanError(bwAdded, bwBefore) });
    await t.evidence('colorequal-bw-card');
    // the Color group shows the same instance
    await panel(t, 'hsl');
    await until(async () => await count(t, '[data-panel-id="hsl"] [data-module^="colorequal#"]') >= 1,
      'the Color group shows the same color equalizer instance');
    // a Brightness node drag changes the frame; undo and a double-click on
    // the node return it to its neutral value (ColorEqualizerCurve.tsx).
    // The panel switch unmounted the B&W card; the same instance is now
    // mounted in the Color (hsl) panel, so aim at the node there and select
    // its Brightness page first (tab order is layout-dependent per group).
    const hslEq = '[data-panel-id="hsl"] [data-module^="colorequal#"]';
    const brightTabIdx = await t.driver.observe(s => {
      const btns = [...document.querySelectorAll(`${s} .module-card-tabs [role=tab]`)];
      return btns.findIndex(b => /brightness/i.test(b.textContent.trim()));
    }, hslEq);
    assert(brightTabIdx >= 0, 'the Color group color equalizer has a Brightness tab');
    await click(t, `${hslEq} .module-card-tabs [role=tab]:nth-child(${brightTabIdx + 1})`);
    const bwNode = `${hslEq} [data-curve="colorequal"] [data-node^="bright_orange"]`;
    const bwValue = () => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-valuenow'), bwNode);
    const bwOriginal = await bwValue();
    assert.notEqual(bwOriginal, null, 'the Brightness page has an orange node');
    const bwPoint = await reveal(t, bwNode);
    await t.driver.drag(bwPoint, { x: bwPoint.x, y: bwPoint.y + 12 });
    await until(async () => (await bwValue()) !== bwOriginal, 'the B&W Brightness node moves');
    const bwDragged = await settledPhoto(t, p => p.hash !== bwAdded.hash);
    t.measure({ name: 'colorequal-bw-node', meanAbsoluteError: meanError(bwDragged, bwAdded) });
    await t.evidence('colorequal-bw-brightness');
    await undoRedo(t, 'undo');
    await until(async () => (await bwValue()) === bwOriginal, 'undo returns the B&W Brightness node');
    await settledPhoto(t, p => meanError(p, bwAdded) < 1);
    const bwPoint2 = await reveal(t, bwNode);
    await t.driver.drag(bwPoint2, { x: bwPoint2.x, y: bwPoint2.y + 12 });
    await until(async () => (await bwValue()) !== bwOriginal, 'the B&W Brightness node moves again');
    const bwReset = await reveal(t, bwNode);
    await t.driver.point(bwReset.x, bwReset.y, 2);
    await until(async () => (await bwValue()) === bwOriginal, 'double-click resets the B&W Brightness node');
    await t.evidence('colorequal-bw-reset');

    const eq = await addAndCheck(t, 'hsl', 'colorequal', 'Color equalizer',
      { controls: [], tabs: null }, false);
    for (const [index, channel] of ['Hue', 'Saturation', 'Brightness'].entries()) {
      await click(t, `${eq.sel} .module-card-tabs [role=tab]:nth-child(${index + 1})`);
      const graph = `${eq.sel} [data-curve="colorequal"]`;
      await until(() => t.driver.observe(s => document.querySelector(`${s} svg`)?.getAttribute('aria-label'), graph)
        .then(label => label === channel), `Color equalizer ${channel} graph`);
      const node = `${graph} [data-node^="${['hue', 'sat', 'bright'][index]}_orange"]`;
      const value = () => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-valuenow'), node);
      const original = await value();
      assert.notEqual(original, null, `${channel} has an orange node`);
      const point = await reveal(t, node);
      await t.driver.drag(point, { x: point.x, y: point.y + 12 });
      await until(async () => (await value()) !== original, `Color equalizer ${channel} node changes`);
      await t.evidence(`colorequal-${channel.toLowerCase()}`);
    }

    const mono = await addAndCheck(t, 'bw', 'monochrome', 'Monochrome',
      { controls: ['highlights', 'monochrome-picker'], tabs: [] }, false);
    const filter = `${mono.sel} .point-curve`;
    const filterLabel = () => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-label'), filter);
    const sizeOf = async () => {
      const m = (await filterLabel())?.match(/Size ([0-9.]+)/);
      return m ? +m[1] : null;
    };
    const radiusOf = () => t.driver.observe(s => {
      const circle = document.querySelector(`${s} svg circle`);
      return circle ? +circle.getAttribute('r') : null;
    }, filter);

    // the filter's size (331906b3 left a, b and size out before): Page Up
    // and Page Down step it by 0.1, the wheel over the graph resizes it,
    // and double-click resets a, b and size to darktable's defaults
    // (MonochromeFilter.tsx); the circle's radius follows the size. These
    // run first, while the filter is still at the defaults the card mounted
    // with: the drag and the photo-area pick below legitimately change a, b
    // and size (the engine's masks_monochrome_pick recomputes size from the
    // picked area's Lab spread), so the default-size assertion belongs here.
    const beforeFilter = await filterLabel();
    const size0 = await sizeOf();
    assert.equal(size0, 2, `the filter starts at darktable's default size 2: ${size0}`);
    const radius0 = await radiusOf();
    assert(radius0 !== null && Math.abs(radius0 - 256 * 0.22 * size0) < 0.01, `the filter circle follows its size: r ${radius0}`);
    // a click focuses the graph for its keyboard (and places the filter)
    await click(t, filter);
    assert(await t.driver.observe(s => document.activeElement === document.querySelector(s), filter),
      'the filter graph takes keyboard focus');
    await t.driver.keys('\uE00E'); // Page Up
    await until(async () => {
      const v = await sizeOf();
      return v !== null && Math.abs(v - (size0 + 0.1)) < 1e-6;
    }, 'Page Up grows the filter size by 0.1');
    const radius1 = await radiusOf();
    assert(radius1 !== null && Math.abs(radius1 - 256 * 0.22 * (size0 + 0.1)) < 0.01, `the circle grows with the size: r ${radius1}`);
    await t.evidence('monochrome-filter-size');
    await undoRedo(t, 'undo');
    await until(async () => {
      const v = await sizeOf();
      return v !== null && Math.abs(v - size0) < 1e-6;
    }, 'undo returns the filter size');
    // the wheel over the graph resizes it too; one action may deliver
    // several wheel events, so the size must grow, not by an exact step
    const spot = await reveal(t, filter);
    await t.driver.wheel(spot.x, spot.y, -240);
    await until(async () => {
      const v = await sizeOf();
      return v !== null && v > size0;
    }, 'the wheel grows the filter size');
    await t.evidence('monochrome-filter-wheel');
    // double-click resets a, b and size to the defaults the card mounted with
    const resetSpot = await reveal(t, filter);
    await t.driver.point(resetSpot.x, resetSpot.y, 2);
    await until(async () => (await filterLabel()) === beforeFilter, 'double-click resets the filter to its defaults');
    await t.evidence('monochrome-filter-reset');

    // dragging the graph moves the filter (a, b)
    const beforeDrag = await filterLabel();
    const center = await reveal(t, filter);
    await t.driver.drag(center, { x: center.x + 30, y: center.y - 20 });
    await until(async () => { const label = await filterLabel(); return label && label !== beforeDrag; }, 'Monochrome filter updates');
    await t.evidence('monochrome-filter');
    // the photo-area pick sets a, b and recomputes size from the area's spread
    const beforePick = await filterLabel();
    await click(t, `${mono.sel} [data-control-id="adv:monochrome-picker"]`);
    const viewer = await reveal(t, 'main.viewer.picking');
    await t.driver.drag({ x: viewer.x - 25, y: viewer.y - 25 }, { x: viewer.x + 25, y: viewer.y + 25 });
    await until(async () => { const label = await filterLabel(); return label && label !== beforePick; }, 'Monochrome photo-area pick updates filter');
    await t.evidence('monochrome-area-pick');

  } finally {
    if (mode !== 'advanced') await setMode(t, 'Simple');
  }
}
