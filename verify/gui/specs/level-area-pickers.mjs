// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';
import { Blocked, choose } from '../support/scenario.mjs';
import { click, reveal } from '../support/controls.mjs';
import { inAdvanced, openCard, turnOn, readout, type, undoRedo, exists, meanError, pick, choice, colorButton, pointAt, dragAt, box, count } from '../support/cards.mjs';

async function setLevel(t, card, field, value, shown = value) {
  // the numeric editor takes DISPLAY units (manifest.ts typedValue divides the
  // typed number by the control's typed.factor; the readout shows value*factor
  // + offset), so type what the readout should show, not the raw value
  await type(t, card, field, String(shown));
  await until(async () => (await readout(t, card, field))?.shown === shown, `${field} set to ${shown}`);
  await settledPhoto(t);
}

async function pickLevel(t, card, field, value, previous = value) {
  await setLevel(t, card, field, value, previous);
  await click(t, `${card} [data-control-id="adv:pick-${field}"]`);
  const viewer = await reveal(t, 'main.viewer.picking');
  await t.driver.drag({ x: viewer.x - 38, y: viewer.y - 22 }, { x: viewer.x + 38, y: viewer.y + 22 });
  const result = await until(async () => {
    const level = (await readout(t, card, field))?.shown;
    return Number.isFinite(level) && level !== previous && { level };
  }, `${field} changed from the photo area`);
  await settledPhoto(t);
  t.measure({ name: field, before: previous, picked: result.level });
  await t.evidence(`picked-${field}`);
}

async function autoLevels(t, card, id, field, previous) {
  await setLevel(t, card, field, previous);
  await click(t, `${card} [data-control-id="adv:${id}"]`);
  await until(async () => {
    const level = (await readout(t, card, field))?.shown;
    return Number.isFinite(level) && level !== previous;
  }, `${id} changes ${field}`);
  await settledPhoto(t);
  await t.evidence(id);
}

export async function colorEqualizerPickers(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'hsl', 'colorequal');
    await turnOn(t, card.sel);
    await pickLevel(t, card.sel, 'white_level', 2);
    await undoRedo(t, 'undo');
    await until(async () => (await readout(t, card.sel, 'white_level'))?.shown === 2,
      'Undo restores Color equalizer White level');
    await settledPhoto(t);
    await click(t, `${card.sel} [data-control-id="adv:pick-hue"]`);
    const viewer = await reveal(t, 'main.viewer.picking');
    await t.driver.drag({ x: viewer.x - 38, y: viewer.y - 22 }, { x: viewer.x + 38, y: viewer.y + 22 });
    await until(() => exists(t, `${card.sel} [data-picked-hue]`), "Color equalizer graph shows the picked hue");
    assert.equal((await readout(t, card.sel, 'white_level'))?.shown, 2);
    await t.evidence('picked-color-equalizer-hue');
  });
}

export async function colorEqualizerMasks(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'hsl', 'colorequal');
    await turnOn(t, card.sel);
    const toggle = (kind) => `${card.sel} [data-control-id="adv:color-mask-${kind}"] input`;
    const preview = `${card.sel} [data-module-mask="colorequal"]`;
    const visibleMask = (mode) => until(() => t.driver.observe(({ selector, mode }) => {
      const canvas = document.querySelector(selector);
      if (!canvas || canvas.hidden || Number(canvas.dataset.mode) !== mode) return false;
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      return data.some((value, i) => i % 4 !== 3 && value !== data[i % 4]);
    }, { selector: preview, mode }), `Color equalizer preview mode ${mode} has photo pixels`);

    const normal = await settledPhoto(t);
    await click(t, toggle('effect'));
    await visibleMask(1);
    await click(t, `${card.sel} [data-value="Saturation"]`);
    await visibleMask(2);
    await click(t, toggle('weight'));
    await visibleMask(6);
    assert.equal(await t.driver.observe(selector => document.querySelector(selector)?.checked, toggle('effect')), false);
    await click(t, `${card.sel} [data-value="Brightness"]`);
    await visibleMask(7);
    assert.ok(meanError(await settledPhoto(t), normal) < 0.1, "The photo keeps its edited view");
    await t.evidence('color-equalizer-weighting');
    await click(t, toggle('weight'));
    await until(async () => !await exists(t, preview), 'Color equalizer preview closes');
    await click(t, toggle('effect'));
    await visibleMask(3);
    await click(t, `${card.sel} [data-control-id="adv:use_filter"] input`);
    await until(async () => !await exists(t, preview) && !await exists(t, toggle('effect')),
      'Turning off the guided filter closes and hides the preview');
  });
}

export async function colorBalanceMasks(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'basic', 'colorbalancergb');
    await turnOn(t, card.sel);
    await click(t, `${card.sel} [data-value="Masks"]`);
    const normal = await settledPhoto(t);
    const preview = `${card.sel} [data-module-mask="colorbalancergb"]`;
    const select = (label) => pick(t, card.sel, 'adv:color-balance-mask', label);
    const pixels = (mode) => t.driver.observe(({ selector, mode }) => {
      const canvas = document.querySelector(selector);
      if (!canvas || canvas.hidden || Number(canvas.dataset.mode) !== mode) return null;
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      let signature = 0;
      for (let i = 0; i < data.length; i += 4) signature = (signature * 31 + data[i]) >>> 0;
      return String(signature);
    }, { selector: preview, mode });
    const signatures = [];
    for (const [label, mode] of [[/Shadows/i, 1], [/Midtones/i, 2], [/Highlights/i, 3]]) {
      await select(label);
      signatures.push(await until(() => pixels(mode), `${label} checkerboard pixels`));
    }
    assert.equal(new Set(signatures).size, 3, 'Each tonal range has distinct coverage');
    for (const [id, value] of [[1, '#ffffff'], [2, '#2e2e2e']]) {
      const swatch = await colorButton(t, card.sel, `color-balance-checker-${id}`);
      assert.equal(swatch?.value, value);
      assert.equal(swatch.disabled, false);
    }
    await type(t, card.sel, 'color-balance-checker-size', '19');
    await until(async () => {
      const signature = await pixels(3);
      return signature != null && signature !== signatures[2];
    }, 'Checker size changes the preview pixels');
    assert.equal((await readout(t, card.sel, 'color-balance-checker-size'))?.shown, 19);
    assert.ok(meanError(await settledPhoto(t), normal) < 0.1, 'The photo keeps its edited view');
    await t.evidence('color-balance-checkerboard');
    await select(/^Off$/i);
    await until(async () => !await exists(t, preview), 'Color balance preview closes');

    const grading = await openCard(t, 'colorgrading', 'colorbalancergb');
    await click(t, `${grading.sel} [data-value="Masks"]`);
    await pick(t, grading.sel, 'adv:color-balance-mask', /Shadows/i);
    await until(() => t.driver.observe(s =>
      !!document.querySelector(`${s} [data-module-mask="colorbalancergb"]:not([hidden])`), grading.sel),
    'Color Grading shows the Shadows preview');
  });
}

export async function colorBalancePickers(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'basic', 'colorbalancergb');
    await turnOn(t, card.sel);
    await click(t, `${card.sel} [data-value="Masks"]`);
    const graph = `${card.sel} [data-curve="colorbalancergb"]`;
    const shadowCurve = () => t.driver.observe(s =>
      document.querySelector(`${s} [data-range="0"]`)?.getAttribute('points'), graph);
    const before = await until(shadowCurve, 'Color balance luminance ranges');
    await setLevel(t, card.sel, 'shadows_weight', 1.5, 150);
    assert.notEqual(await shadowCurve(), before, 'Shadows fall-off changes the range graph');
    await pickLevel(t, card.sel, 'white_fulcrum', 2);
    await pickLevel(t, card.sel, 'grey_fulcrum', 0.49, 49);
    await click(t, `${card.sel} [data-value="4 ways"]`);
    const oldChroma = (await readout(t, card.sel, 'global_C'))?.shown;
    await pickLevel(t, card.sel, 'global_H', 320);
    assert.notEqual((await readout(t, card.sel, 'global_C'))?.shown, oldChroma);
    await undoRedo(t, 'undo');
    await until(async () => (await readout(t, card.sel, 'global_H'))?.shown === 320
      && (await readout(t, card.sel, 'global_C'))?.shown === oldChroma, 'Undo restores hue and chroma');
  });
}

export async function exposureAreaMapping(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'basic', 'exposure');
    await turnOn(t, card.sel);
    await pick(t, card.sel, 'adv:mode', /^manual$/i);
    await setLevel(t, card.sel, 'exposure', -2);
    await setLevel(t, card.sel, 'exposure-target', 70);
    const sample = async () => {
      await click(t, `${card.sel} [data-control-id="adv:pick-exposure"]`);
      const viewer = await reveal(t, 'main.viewer.picking');
      await t.driver.drag({ x: viewer.x - 38, y: viewer.y - 22 }, { x: viewer.x + 38, y: viewer.y + 22 });
    };
    await sample();
    await until(async () => {
      const value = (await readout(t, card.sel, 'exposure'))?.shown;
      return Number.isFinite(value) && value !== -2;
    }, 'Correction changes exposure');
    await settledPhoto(t);
    await t.evidence('exposure-correction');
    await undoRedo(t, 'undo');
    await until(async () => (await readout(t, card.sel, 'exposure'))?.shown === -2, 'Undo restores exposure');
    await settledPhoto(t);
    await pick(t, card.sel, 'adv:exposure-area-mode', /^measure$/i);
    await sample();
    await until(async () => {
      const value = (await readout(t, card.sel, 'exposure-target'))?.shown;
      return Number.isFinite(value) && value !== 70;
    }, 'Measure updates target lightness');
    assert.equal((await readout(t, card.sel, 'exposure'))?.shown, -2);
    await t.evidence('exposure-measure');
    if (t.fixture.raw) {
      await pick(t, card.sel, 'adv:mode', /^automatic$/i);
      await settledPhoto(t);
      await until(() => exists(t, `${card.sel} [data-control-id="adv:computed-ec"]`), 'Automatic shows computed exposure correction');
      await t.evidence('exposure-automatic');
      await pick(t, card.sel, 'adv:mode', /^manual$/i);
    }
  });
}

export async function levelAreaPickers(t) {
  if (!t.fixture.raw) throw new Blocked('level-area-pickers needs a RAW fixture');
  await inAdvanced(t, async () => {
    const agx = await openCard(t, 'basic', 'agx');
    await turnOn(t, agx.sel);
    await pickLevel(t, agx.sel, 'range_black_relative_ev', -19);
    await pickLevel(t, agx.sel, 'range_white_relative_ev', 9);
    await autoLevels(t, agx.sel, 'agx-auto', 'range_white_relative_ev', 9);

    const pivotOutput = (await readout(t, agx.sel, 'curve_pivot_y_linear_output'))?.shown;
    assert(Number.isFinite(pivotOutput), 'The pivot output readout is available');
    await pickLevel(t, agx.sel, 'curve_pivot_x', 0.1);
    assert.equal((await readout(t, agx.sel, 'curve_pivot_y_linear_output'))?.shown, pivotOutput,
      'Picking the input pivot leaves the target output alone');
    await setLevel(t, agx.sel, 'curve_pivot_x', 0.1);
    await pickLevel(t, agx.sel, 'curve_pivot_y_linear_output', 0.85, 85);
    assert.notEqual((await readout(t, agx.sel, 'curve_pivot_x'))?.shown, 0.1,
      'Picking the pivot output also moves the input pivot');
    await undoRedo(t, 'undo');
    await until(async () =>
      (await readout(t, agx.sel, 'curve_pivot_x'))?.shown === 0.1 &&
      (await readout(t, agx.sel, 'curve_pivot_y_linear_output'))?.shown === 85,
    'Undo restores both pivot values together');
    await settledPhoto(t);

    const profile = await openCard(t, 'technical', 'profile_gamma');
    await turnOn(t, profile.sel);
    assert(await readout(t, profile.sel, 'grey_point'), 'Unbreak Input Profile starts in logarithmic mode');
    await pickLevel(t, profile.sel, 'grey_point', 75);
    await pickLevel(t, profile.sel, 'shadows_range', -15);
    await pickLevel(t, profile.sel, 'dynamic_range', 14);
    await autoLevels(t, profile.sel, 'profilegamma-auto', 'grey_point', 75);
  });
}

export async function agxDiagnostics(t) {
  if (!t.fixture.raw) throw new Blocked('agx-diagnostics needs a RAW fixture');
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'basic', 'agx');
    await turnOn(t, card.sel);
    const curve = () => t.driver.observe(s => document.querySelector(`${s} [data-agx-curve]`)?.getAttribute('points'), card.sel);
    const before = await until(curve, 'AgX curve samples appear');
    await setLevel(t, card.sel, 'curve_contrast_around_pivot', 2.5);
    await until(async () => (await curve()) && (await curve()) !== before, 'contrast updates the AgX graph');
    await setLevel(t, card.sel, 'range_white_relative_ev', 9);
    await click(t, `${card.sel} [data-control-id="adv:agx-read-exposure"]`);
    await until(async () => {
      const value = (await readout(t, card.sel, 'range_white_relative_ev'))?.shown;
      return Number.isFinite(value) && value !== 9;
    }, 'Read exposure changes white');
    await settledPhoto(t);
    await t.evidence('agx-curve-exposure');
    await click(t, `${card.sel} [data-value="Primaries"]`);
    const menu = await choice(t, card.sel, 'adv:agx-reset-primaries');
    assert.equal(menu.options.length, 4);
    const reset = `${card.sel} [data-control-id="adv:agx-reset-primaries"] select`;
    const applyPreset = (value) => choose(t, reset, String(value), reset);
    await applyPreset(2);
    await until(async () => (await readout(t, card.sel, 'red_inset'))?.shown === 0, 'Unmodified removes red attenuation');
    await settledPhoto(t);
    await applyPreset(0);
    await until(async () => {
      const value = (await readout(t, card.sel, 'red_inset'))?.shown;
      return value >= 29 && value <= 30;
    }, 'Blender-like applies red attenuation');
    await settledPhoto(t);
    await applyPreset(1);
    await until(async () => (await readout(t, card.sel, 'red_inset'))?.shown === 10, 'Smooth restores ten percent attenuation');
    await settledPhoto(t);
    await click(t, `${card.sel} [data-control-id="adv:agx-set-from-above"]`);
    await until(async () => (await readout(t, card.sel, 'master_outset_ratio'))?.shown === 100, 'Set from above restores purity');
    await settledPhoto(t);
    await undoRedo(t, 'undo');
    await until(async () => (await readout(t, card.sel, 'master_outset_ratio'))?.shown === 0, 'Undo recovers Smooth settings');
    await settledPhoto(t);
    await t.evidence('agx-primaries');
  });
}

// Exercise the tone-mapper family and RGB Levels on a fresh RAW.
export async function filmicBaseLevels(t) {
  if (!t.fixture.raw) throw new Blocked('filmic-base-levels needs a RAW fixture');
  await inAdvanced(t, async () => {
    try {
      const agx = await openCard(t, 'basic', 'agx');
      await turnOn(t, agx.sel);
      const switchTo = async (from, op) => {
        await click(t, `${from} .module-switch-btn`);
        await click(t, `.context-menu [data-family-option="${op}"]`);
        return (await openCard(t, 'basic', op)).sel;
      };
      const base = await switchTo(agx.sel, 'basecurve');
      const curve = `${base} svg.point-curve`;
      const nodes = () => t.driver.observe(s => [...document.querySelectorAll(`${s} circle.pt`)].map(e => [Number(e.getAttribute('cx')), Number(e.getAttribute('cy'))]), curve);
      const original = await until(async () => { const n = await nodes(); return n.length >= 2 && n; }, 'Base curve nodes');
      const normal = await settledPhoto(t);
      // Place a node in the darker tones populated by this RAW.
      await t.evidence('base-curve-original');
      await pointAt(t, curve, .20, .35);
      await until(async () => (await nodes()).length === original.length + 1, 'Base curve gains a point');
      let curveEdit;
      try {
        curveEdit = await settledPhoto(t, p => meanError(p, normal) > .5);
      } catch (error) {
        const current = await settledPhoto(t);
        t.measure({ name: 'base-curve-photo-error', meanAbsoluteError: meanError(current, normal), original, edited: await nodes() });
        throw error;
      }
      t.measure({ name: 'base-curve-edit', original, edited: await nodes(), meanAbsoluteError: meanError(curveEdit, normal) });
      await t.evidence('base-curve-edited');
      await undoRedo(t, 'undo');
      await until(async () => JSON.stringify(await nodes()) === JSON.stringify(original), 'Undo restores Base curve');
      await settledPhoto(t, p => meanError(p, normal) < 1);

      const filmic = await switchTo(base, 'filmicrgb');
      const graph = `${filmic} [data-curve="filmicrgb"]`;
      const samples = () => t.driver.observe(s => document.querySelector(`${s} polyline[stroke-width="2"]`)?.getAttribute('points'), graph);
      const before = await until(samples, 'Filmic RGB graph samples');
      await setLevel(t, filmic, 'white_point_source', 8);
      await until(async () => (await samples()) && (await samples()) !== before, 'Changing white exposure refreshes the graph');
      await pickLevel(t, filmic, 'white_point_source', 8);
      await pickLevel(t, filmic, 'black_point_source', -13);
      await click(t, `${filmic} [data-value="Options"]`);
      await click(t, `${filmic} [data-control-id="adv:custom_grey"] input`);
      await click(t, `${filmic} [data-value="Scene"]`);
      await pickLevel(t, filmic, 'grey_point_source', 10);
      await autoLevels(t, filmic, 'filmic-auto', 'white_point_source', 8);
      const graphPhoto = await settledPhoto(t);
      const views = await choice(t, filmic, 'adv:filmic-graph-view');
      assert.equal(views.options.length, 4);
      for (const [i, option] of views.options.entries()) {
        await choose(t, `${filmic} [data-control-id="adv:filmic-graph-view"] select`, option.value);
        await until(() => exists(t, `${graph}[data-view="${i === 3 ? 'ranges' : i}"]`), `Filmic view ${option.label}`);
        if (i !== 3) {
          const points = await until(samples, 'Filmic curve samples in this view');
          assert(!/NaN|Infinity/.test(points), 'Filmic graph coordinates are finite');
          t.measure({ name: 'filmic-graph-view', view: option.label, samples: points.split(' ').length });
        }
        await t.evidence(`filmic-view-${i}`);
      }
      const assertRangeLabels = async () => {
        const rangeLabels = await t.driver.observe(s => {
          const svg = document.querySelector(s);
          if (!svg) return null;
          const box = e => {
            const { left, top, right, bottom } = e.getBoundingClientRect();
            return { left, top, right, bottom };
          };
          return { graph: box(svg), labels: [...svg.querySelectorAll('text')].map(e => ({ text: e.textContent, ...box(e) })) };
        }, `${graph}[data-view="ranges"]`);
        assert(rangeLabels, 'Filmic dynamic range graph is present');
        assert.equal(rangeLabels.labels.length, 8, 'Both range headings and all six values are shown');
        const { graph: bounds, labels: rendered } = rangeLabels;
        for (const [i, a] of rendered.entries()) {
          assert(a.left >= bounds.left - 1 && a.right <= bounds.right + 1
            && a.top >= bounds.top - 1 && a.bottom <= bounds.bottom + 1, `Filmic label stays within the graph: ${a.text}`);
          for (const b of rendered.slice(i + 1)) {
            const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0
              && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0;
            assert(!overlap, `Filmic labels do not overlap: ${a.text} / ${b.text}`);
          }
        }
        t.measure({ name: 'filmic-range-label-layout', labels: rendered });
      };
      await assertRangeLabels();
      const labels = `${filmic} [data-control-id="adv:filmic-graph-labels"] input`;
      await click(t, labels);
      await until(async () => !await exists(t, `${graph} text`), 'Filmic graph labels can be hidden');
      await click(t, labels);
      await until(() => exists(t, `${graph} text`), 'Filmic graph labels return');
      await assertRangeLabels();
      assert(meanError(await settledPhoto(t), graphPhoto) < .1, 'Graph views and labels leave the edited photo unchanged');
      await click(t, `${filmic} [data-value="Reconstruct"]`);
      await setLevel(t, filmic, 'reconstruct_threshold', -2);
      const edited = await settledPhoto(t);
      const toggle = `${filmic} [data-control-id="adv:filmic-mask-preview"] input`;
      const mask = `${filmic} canvas[data-module-mask="filmicrgb"]:not([hidden])`;
      await click(t, toggle);
      await until(() => t.driver.observe(s => {
        const c = document.querySelector(s);
        if (!c || c.width < 1 || c.height < 1) return false;
        const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
        return data.some((v, i) => i % 4 !== 3 && v !== data[i % 4]);
      }, mask), 'Filmic reconstruction mask contains nonuniform pixels');
      assert(meanError(await settledPhoto(t), edited) < .1, 'Preview does not change the photo');
      await t.evidence('filmic-reconstruction-mask');
      await click(t, toggle);
      await until(async () => !await exists(t, mask), 'Filmic mask closes');

      const levels = (await openCard(t, 'tonecurve', 'rgblevels')).sel;
      await turnOn(t, levels);
      const area = `${levels} svg.levels-area`;
      const handles = () => t.driver.observe(s => [...document.querySelectorAll(`${s} line.levels-line`)].map(l => Number(l.getAttribute('x1'))), area);
      const flat = await until(async () => { const h = await handles(); return h.length === 3 && h; }, 'RGB levels handles');
      const changed = previous => until(async () => {
        const next = await handles();
        return next.some((v, i) => Math.abs(v - previous[i]) > 1) && next;
      }, 'RGB levels handles updated');
      const selectArea = async id => {
        const previous = await handles();
        await click(t, `${levels} [data-control-id="adv:${id}"]`);
        const viewer = await reveal(t, 'main.viewer.picking');
        if (id === 'rgblevels-region') {
          await t.driver.drag({ x: viewer.x - 110, y: viewer.y - 80 }, { x: viewer.x + 110, y: viewer.y + 80 });
        } else {
          const offset = id.endsWith('0') ? [-90, 85] : id.endsWith('1') ? [0, 0] : [-60, -80];
          await t.driver.point(viewer.x + offset[0], viewer.y + offset[1]);
        }
        const next = await changed(previous);
        await settledPhoto(t);
        t.measure({ name: id, before: previous, after: next });
        await t.evidence(id);
      };
      await selectArea('rgblevels-pick-2');
      await undoRedo(t, 'undo');
      await until(async () => JSON.stringify(await handles()) === JSON.stringify(flat), 'Undo restores RGB levels');
      await selectArea('rgblevels-pick-0');
      await selectArea('rgblevels-pick-1');
      await selectArea('rgblevels-region');
      await dragAt(t, area, [.95, .5], [.7, .5]);
      const manual = await handles();
      await click(t, `${levels} [data-control-id="adv:rgblevels-auto"]`);
      const automatic = await changed(manual);
      t.measure({ name: 'rgblevels-auto', before: manual, after: automatic });
      await settledPhoto(t);
      await t.evidence('rgblevels-auto');
      await pick(t, levels, 'adv:autoscale', /independent/i);
      await click(t, `${levels} [data-levels-channel="G"]`);
      await selectArea('rgblevels-pick-2');
      await t.evidence('rgblevels-independent');
    } catch (error) {
      await t.evidence('advanced-failure').catch(() => {});
      throw error;
    }
  });
}

export async function colorHarmonizer(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'hsl', 'colorharmonizer');
    await turnOn(t, card.sel);
    await settledPhoto(t);

    const autoBtn = `${card.sel} [data-control-id="adv:colorharmonizer-auto"]`;
    const anchorInput = `${card.sel} [data-control-id="adv:anchor_hue"]`;
    const pickAnchorBtn = `${card.sel} [data-control-id="adv:pick-anchor_hue"]`;
    const swatchesSel = `${card.sel} [data-control-id="adv:colorharmonizer-swatches"]`;
    const swatchColors = () => t.driver.observe(s =>
      [...document.querySelectorAll(`${s} .ch-swatch`)].map(e => getComputedStyle(e).backgroundColor),
    swatchesSel);

    await until(() => exists(t, `${autoBtn}:not(:disabled)`), 'Color harmonizer Auto detect button');
    await until(() => exists(t, `${pickAnchorBtn}:not(:disabled)`), 'Anchor hue pipette button');
    await until(async () => Number.isFinite((await readout(t, card.sel, 'anchor_hue'))?.shown), 'Anchor hue slider');
    const initialSwatches = await until(async () => {
      const colors = await swatchColors();
      return colors.length >= 2 && colors.every(Boolean) && colors;
    }, 'Harmony swatches rendered');
    t.measure({ name: 'colorharmonizer-initial-swatches', count: initialSwatches.length, colors: initialSwatches });

    const setAnchor = async (deg) => {
      await type(t, card.sel, 'anchor_hue', String(deg));
      const actual = await until(async () => {
        const hue = (await readout(t, card.sel, 'anchor_hue'))?.shown;
        return Number.isFinite(hue) && Math.abs(hue - deg) < 0.6 ? hue : false;
      }, `anchor_hue set near ${deg}`);
      await settledPhoto(t);
      return actual;
    };

    const anchorBeforeAuto = await setAnchor(15);
    const ruleBeforeAuto = await t.driver.observe(s =>
      document.querySelector(`${s} [data-control-id="adv:rule"] select`)?.value, card.sel);
    await click(t, autoBtn);
    await until(async () => {
      const busy = await t.driver.observe(s =>
        document.querySelector(s)?.getAttribute('aria-busy') === 'true', autoBtn);
      if (busy) return false;
      const hue = (await readout(t, card.sel, 'anchor_hue'))?.shown;
      const rule = await t.driver.observe(s =>
        document.querySelector(`${s} [data-control-id="adv:rule"] select`)?.value, card.sel);
      return Number.isFinite(hue) && (hue !== anchorBeforeAuto || rule !== ruleBeforeAuto);
    }, 'Auto detect updates Color harmonizer');
    await settledPhoto(t);
    await t.evidence('colorharmonizer-auto');

    const anchorBeforePick = await setAnchor(15);
    const swatchesBeforePick = await swatchColors();
    await click(t, pickAnchorBtn);
    const viewer = await reveal(t, 'main.viewer.picking');
    await t.driver.point(viewer.x - 40, viewer.y - 30);
    const pickedHue = await until(async () => {
      const hue = (await readout(t, card.sel, 'anchor_hue'))?.shown;
      return Number.isFinite(hue) && Math.abs(hue - anchorBeforePick) > 0.6 ? hue : false;
    }, 'Anchor hue pipette pick updates Anchor hue');
    await until(async () => JSON.stringify(await swatchColors()) !== JSON.stringify(swatchesBeforePick),
      'Harmony swatches update after pipette pick');
    await settledPhoto(t);
    t.measure({ name: 'colorharmonizer-pick', pickedHue, swatches: await swatchColors() });
    await t.evidence('colorharmonizer-pick');

    await choose(t, `${card.sel} [data-control-id="adv:rule"] select`, '9');
    await until(async () =>
      !await exists(t, anchorInput) &&
      !await exists(t, swatchesSel) &&
      await exists(t, `${card.sel} [data-control-id="adv:num_custom_nodes"]`) &&
      await exists(t, `${card.sel} [data-control-id="adv:custom_hue[0]"]`) &&
      await exists(t, `${card.sel} [data-control-id="adv:custom_hue[1]"]`),
    'Custom rule shows custom_hue[0].. sliders and hides Anchor hue/swatches');
    const customNodes = (await readout(t, card.sel, 'num_custom_nodes'))?.shown;
    assert(Number.isFinite(customNodes) && customNodes >= 2 && customNodes <= 4,
      `Custom harmony node count: ${customNodes}`);
    for (let i = 0; i < customNodes; i++) {
      assert(Number.isFinite((await readout(t, card.sel, `custom_hue[${i}]`))?.shown),
        `custom_hue[${i}] readout`);
      assert(await exists(t, `${card.sel} [data-control-id="adv:pick-custom_hue[${i}]"]:not(:disabled)`),
        `pick-custom_hue[${i}] enabled`);
    }
    await settledPhoto(t);
    t.measure({ name: 'colorharmonizer-custom', customNodes });
    await t.evidence('colorharmonizer-custom');
  });
}

export async function graduatedDensity(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'effects', 'graduatednd');
    await turnOn(t, card.sel);
    await settledPhoto(t);

    await until(async () =>
      await exists(t, '.gnd-svg') && (await count(t, '.gnd-svg .gnd-handle')) === 2,
    'Graduated density overlay (.gnd-svg and .gnd-handle) appears');
    const overlay = await box(t, '.gnd-svg');
    assert(overlay.w > 20 && overlay.h > 20, `Graduated density overlay bounds: ${JSON.stringify(overlay)}`);
    await t.evidence('graduatednd-overlay');

    await setLevel(t, card.sel, 'hue', 0.5, 180);
    await setLevel(t, card.sel, 'saturation', 0.95, 95);
    await click(t, `${card.sel} [data-control-id="adv:pick-graduatednd-hue"]`);
    await reveal(t, 'main.viewer.picking');
    const target = await box(t, '.gnd-svg');
    await t.driver.point(target.x + target.w * 0.35, target.y + target.h * 0.25);
    const picked = await until(async () => {
      const hue = (await readout(t, card.sel, 'hue'))?.shown;
      const saturation = (await readout(t, card.sel, 'saturation'))?.shown;
      return Number.isFinite(hue) && Number.isFinite(saturation) && hue !== 180 && saturation !== 95
        && { hue, saturation };
    }, 'Graduated density picker updates hue and saturation');
    await settledPhoto(t);
    t.measure({ name: 'graduatednd-pick', ...picked });
    await t.evidence('graduatednd-picked');

    await undoRedo(t, 'undo');
    await until(async () =>
      (await readout(t, card.sel, 'hue'))?.shown === 180 &&
      (await readout(t, card.sel, 'saturation'))?.shown === 95,
    'Undo restores Graduated density hue and saturation');
    await settledPhoto(t);
  });
}

const HEX = /^#[0-9a-f]{6}$/;

export async function vignetteOverlay(t) {
  await inAdvanced(t, async () => {
    const plain = await settledPhoto(t);
    const card = await openCard(t, 'effects', 'vignette');
    await turnOn(t, card.sel);
    const vignetted = await settledPhoto(t, p => meanError(p, plain) > 0.5);
    t.measure({ name: 'vignette-on', meanAbsoluteError: meanError(vignetted, plain) });

    await until(async () =>
      await exists(t, '.vig-svg') &&
      await exists(t, '.vig-svg .vig-dot') &&
      await exists(t, '.vig-svg .vig-hit.mid') &&
      await exists(t, '.vig-svg .vig-ratio-handle.ew') &&
      await exists(t, '.vig-svg .vig-ratio-handle.ns'),
    'Vignette overlay (.vig-svg, center, mid, ratio handles) appears');
    const overlay = await box(t, '.vig-svg');
    assert(overlay.w > 20 && overlay.h > 20, `Vignette overlay bounds: ${JSON.stringify(overlay)}`);
    await t.evidence('vignette-overlay');

    const centerBefore = {
      x: (await readout(t, card.sel, 'center.x'))?.shown,
      y: (await readout(t, card.sel, 'center.y'))?.shown,
    };
    const dot = await box(t, '.vig-svg .vig-dot');
    await t.driver.drag(
      { x: dot.x + dot.w / 2, y: dot.y + dot.h / 2 },
      { x: overlay.x + overlay.w * 0.40, y: overlay.y + overlay.h * 0.60 },
    );
    const centerAfter = await until(async () => {
      const cx = (await readout(t, card.sel, 'center.x'))?.shown;
      const cy = (await readout(t, card.sel, 'center.y'))?.shown;
      return Number.isFinite(cx) && Number.isFinite(cy) &&
        Math.abs(cx - centerBefore.x) > 0.05 && Math.abs(cy - centerBefore.y) > 0.05 &&
        { x: cx, y: cy };
    }, 'Dragging Vignette center updates center.x and center.y');
    const recentered = await settledPhoto(t);
    t.measure({ name: 'vignette-center-drag', centerBefore, centerAfter, meanAbsoluteError: meanError(recentered, vignetted) });
    await t.evidence('vignette-center-dragged');

    await setLevel(t, card.sel, 'scale', 40);
    await setLevel(t, card.sel, 'falloff_scale', 20);
    const whBefore = (await readout(t, card.sel, 'whratio'))?.shown;
    const ew = await until(async () => {
      const b = await box(t, '.vig-svg .vig-ratio-handle.ew');
      return b.w > 0 && b.h > 0 && b;
    }, 'EW ratio handle visible inside frame');
    await t.driver.drag(
      { x: ew.x + ew.w / 2, y: ew.y + ew.h / 2 },
      { x: ew.x + ew.w / 2 - overlay.w * 0.10, y: ew.y + ew.h / 2 },
    );
    const whAfter = await until(async () => {
      const wh = (await readout(t, card.sel, 'whratio'))?.shown;
      return Number.isFinite(wh) && Math.abs(wh - whBefore) > 0.05 && wh;
    }, 'Dragging Vignette ratio handle updates whratio');
    await settledPhoto(t);
    t.measure({ name: 'vignette-ratio-drag', whBefore, whAfter });
    await t.evidence('vignette-ratio-dragged');

    const autoSel = `${card.sel} [data-control-id="adv:autoratio"] input`;
    const whInput = `${card.sel} [data-control-id="adv:whratio"] input[type=range]`;
    const isDisabled = () => t.driver.observe(s => !!document.querySelector(s)?.disabled, whInput);
    const isAuto = () => t.driver.observe(s => !!document.querySelector(s)?.checked, autoSel);
    assert.equal(await isAuto(), false, 'Automatic ratio starts off');
    assert.equal(await isDisabled(), false, 'Width/height ratio starts enabled');

    await click(t, autoSel);
    await until(async () =>
      await isAuto() === true &&
      await isDisabled() === true &&
      !await exists(t, '.vig-svg .vig-ratio-handle.ew'),
    'Enabling Automatic ratio disables Width/height ratio and hides ratio handles');
    await settledPhoto(t);
    await t.evidence('vignette-autoratio-on');

    await click(t, autoSel);
    await until(async () =>
      await isAuto() === false &&
      await isDisabled() === false &&
      await exists(t, '.vig-svg .vig-ratio-handle.ew'),
    'Disabling Automatic ratio re-enables Width/height ratio and restores ratio handles');
    await settledPhoto(t);
  });
}

export async function splitToning(t) {
  await inAdvanced(t, async () => {
    const plain = await settledPhoto(t);
    const card = await openCard(t, 'colorgrading', 'splittoning');
    await turnOn(t, card.sel);
    const toned = await settledPhoto(t, p => meanError(p, plain) > 0.2);
    t.measure({ name: 'splittoning-on', meanAbsoluteError: meanError(toned, plain) });

    const shadowPickBtn = `${card.sel} [data-control-id="adv:pick-splittoning-shadow"]`;
    const highlightPickBtn = `${card.sel} [data-control-id="adv:pick-splittoning-highlight"]`;
    await until(async () =>
      await exists(t, `${shadowPickBtn}:not(:disabled)`) &&
      await exists(t, `${highlightPickBtn}:not(:disabled)`),
    'Split-toning Shadows and Highlights photo picker buttons enabled');

    const shadowSwatch0 = await colorButton(t, card.sel, 'splittoning-shadow-color');
    const highlightSwatch0 = await colorButton(t, card.sel, 'splittoning-highlight-color');
    assert(shadowSwatch0 && HEX.test(shadowSwatch0.value) && !shadowSwatch0.disabled,
      `Shadows color swatch: ${JSON.stringify(shadowSwatch0)}`);
    assert(highlightSwatch0 && HEX.test(highlightSwatch0.value) && !highlightSwatch0.disabled,
      `Highlights color swatch: ${JSON.stringify(highlightSwatch0)}`);
    await t.evidence('splittoning-initial');

    await setLevel(t, card.sel, 'shadow_hue', 0.5, 180);
    await setLevel(t, card.sel, 'shadow_saturation', 0.95);
    const shadowSwatchBefore = await colorButton(t, card.sel, 'splittoning-shadow-color');
    await click(t, shadowPickBtn);
    const viewer1 = await reveal(t, 'main.viewer.picking');
    await t.driver.point(viewer1.x - 40, viewer1.y - 30);
    const shadowPicked = await until(async () => {
      const hue = (await readout(t, card.sel, 'shadow_hue'))?.shown;
      const sat = (await readout(t, card.sel, 'shadow_saturation'))?.shown;
      const swatch = await colorButton(t, card.sel, 'splittoning-shadow-color');
      return Number.isFinite(hue) && Number.isFinite(sat) &&
        hue !== 180 && sat !== 0.95 &&
        swatch && swatch.value !== shadowSwatchBefore.value &&
        { hue, sat, swatch: swatch.value };
    }, 'Split-toning Shadows picker updates hue, saturation and color swatch');
    await settledPhoto(t);
    t.measure({ name: 'splittoning-shadow-pick', ...shadowPicked });
    await t.evidence('splittoning-shadow-picked');

    await undoRedo(t, 'undo');
    await until(async () =>
      (await readout(t, card.sel, 'shadow_hue'))?.shown === 180 &&
      (await readout(t, card.sel, 'shadow_saturation'))?.shown === 0.95 &&
      (await colorButton(t, card.sel, 'splittoning-shadow-color'))?.value === shadowSwatchBefore.value,
    'Undo restores Split-toning Shadows hue, saturation and swatch');

    await setLevel(t, card.sel, 'highlight_hue', 0.5, 180);
    await setLevel(t, card.sel, 'highlight_saturation', 0.95);
    const highlightSwatchBefore = await colorButton(t, card.sel, 'splittoning-highlight-color');
    await click(t, highlightPickBtn);
    const viewer2 = await reveal(t, 'main.viewer.picking');
    await t.driver.point(viewer2.x + 40, viewer2.y + 20);
    const highlightPicked = await until(async () => {
      const hue = (await readout(t, card.sel, 'highlight_hue'))?.shown;
      const sat = (await readout(t, card.sel, 'highlight_saturation'))?.shown;
      const swatch = await colorButton(t, card.sel, 'splittoning-highlight-color');
      return Number.isFinite(hue) && Number.isFinite(sat) &&
        hue !== 180 && sat !== 0.95 &&
        swatch && swatch.value !== highlightSwatchBefore.value &&
        { hue, sat, swatch: swatch.value };
    }, 'Split-toning Highlights picker updates hue, saturation and color swatch');
    await settledPhoto(t);
    t.measure({ name: 'splittoning-highlight-pick', ...highlightPicked });
    await t.evidence('splittoning-highlight-picked');
  });
}

export async function colorizeCard(t) {
  await inAdvanced(t, async () => {
    const plain = await settledPhoto(t);
    const card = await openCard(t, 'colorgrading', 'colorize');
    await turnOn(t, card.sel);
    const colorized = await settledPhoto(t, p => meanError(p, plain) > 0.5);
    t.measure({ name: 'colorize-on', meanAbsoluteError: meanError(colorized, plain) });

    const pickBtn = `${card.sel} [data-control-id="adv:pick-colorize-hue"]`;
    await until(() => exists(t, `${pickBtn}:not(:disabled)`), 'Colorize photo picker button enabled');
    const swatch0 = await colorButton(t, card.sel, 'colorize-color');
    assert(swatch0 && HEX.test(swatch0.value) && !swatch0.disabled,
      `Colorize color swatch: ${JSON.stringify(swatch0)}`);
    await t.evidence('colorize-initial');

    await setLevel(t, card.sel, 'hue', 0.5, 180);
    await setLevel(t, card.sel, 'saturation', 0.95, 95);
    const swatchBefore = await colorButton(t, card.sel, 'colorize-color');
    await click(t, pickBtn);
    const viewer = await reveal(t, 'main.viewer.picking');
    await t.driver.point(viewer.x - 40, viewer.y - 30);
    const picked = await until(async () => {
      const hue = (await readout(t, card.sel, 'hue'))?.shown;
      const sat = (await readout(t, card.sel, 'saturation'))?.shown;
      const swatch = await colorButton(t, card.sel, 'colorize-color');
      return Number.isFinite(hue) && Number.isFinite(sat) &&
        hue !== 180 && sat !== 95 &&
        swatch && swatch.value !== swatchBefore.value &&
        { hue, sat, swatch: swatch.value };
    }, 'Colorize picker updates hue, saturation and color swatch');
    await settledPhoto(t);
    t.measure({ name: 'colorize-pick', ...picked });
    await t.evidence('colorize-picked');

    await undoRedo(t, 'undo');
    await until(async () =>
      (await readout(t, card.sel, 'hue'))?.shown === 180 &&
      (await readout(t, card.sel, 'saturation'))?.shown === 95 &&
      (await colorButton(t, card.sel, 'colorize-color'))?.value === swatchBefore.value,
    'Undo restores Colorize hue, saturation and color swatch');
    await settledPhoto(t);
  });
}

export async function bordersPickers(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'effects', 'borders');
    await turnOn(t, card.sel);
    await settledPhoto(t);

    const colorPickBtn = `${card.sel} [data-control-id="adv:pick-borders-color"]`;
    const framePickBtn = `${card.sel} [data-control-id="adv:pick-borders-frame_color"]`;
    await until(() => exists(t, `${colorPickBtn}:not(:disabled)`), 'Framing border color picker enabled');
    await until(() => exists(t, `${framePickBtn}:not(:disabled)`), 'Framing frame line color picker enabled');

    const borderBefore = await colorButton(t, card.sel, 'color');
    assert(borderBefore && HEX.test(borderBefore.value), `border swatch: ${JSON.stringify(borderBefore)}`);
    await click(t, colorPickBtn);
    const viewer1 = await reveal(t, 'main.viewer.picking');
    await t.driver.point(viewer1.x - 40, viewer1.y - 30);
    const borderPicked = await until(async () => {
      const swatch = await colorButton(t, card.sel, 'color');
      return swatch && swatch.value !== borderBefore.value && swatch.value;
    }, 'Framing border color picker updates color swatch');
    await settledPhoto(t);
    t.measure({ name: 'borders-color-pick', before: borderBefore.value, picked: borderPicked });
    await t.evidence('borders-color-picked');

    await undoRedo(t, 'undo');
    await until(async () => (await colorButton(t, card.sel, 'color'))?.value === borderBefore.value,
      'Undo restores Framing border color');
    await settledPhoto(t);

    // Frame line color picker disables alongside frame_color when border size is 0
    await setLevel(t, card.sel, 'size', 0);
    await until(() => exists(t, `${framePickBtn}:disabled`), 'Frame line color picker disabled when border size is 0');
    await undoRedo(t, 'undo');
    await until(() => exists(t, `${framePickBtn}:not(:disabled)`), 'Frame line color picker re-enabled after undo');
    await settledPhoto(t);

    const frameBefore = await colorButton(t, card.sel, 'frame_color');
    assert(frameBefore && HEX.test(frameBefore.value), `frame line swatch: ${JSON.stringify(frameBefore)}`);
    await click(t, framePickBtn);
    const viewer2 = await reveal(t, 'main.viewer.picking');
    await t.driver.point(viewer2.x + 30, viewer2.y + 20);
    const framePicked = await until(async () => {
      const swatch = await colorButton(t, card.sel, 'frame_color');
      return swatch && swatch.value !== frameBefore.value && swatch.value;
    }, 'Framing frame line color picker updates color swatch');
    await settledPhoto(t);
    t.measure({ name: 'borders-frame-color-pick', before: frameBefore.value, picked: framePicked });
    await t.evidence('borders-frame-color-picked');
  });
}

export async function tonecurvePicker(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'tonecurve', 'tonecurve');
    await turnOn(t, card.sel);
    await settledPhoto(t);

    const pickBtn = `${card.sel} [data-control-id="adv:pick-tonecurve"]`;
    await until(() => exists(t, `${pickBtn}:not(:disabled)`), 'Tone curve photo picker enabled');
    await click(t, pickBtn);
    const viewer = await reveal(t, 'main.viewer.picking');
    await t.driver.drag({ x: viewer.x - 45, y: viewer.y - 30 }, { x: viewer.x + 45, y: viewer.y + 30 });
    const lRange = await until(() => t.driver.observe((s) => {
      const g = document.querySelector(`${s} [data-curve="tonecurve"] [data-picked-range]`);
      if (!g) return null;
      const line = g.querySelector('line');
      const rect = g.querySelector('rect');
      return line && { x: Number(line.getAttribute('x1')), width: rect ? Number(rect.getAttribute('width')) : 0 };
    }, card.sel), 'Tone curve L graph shows sampled marker and range');
    t.measure({ name: 'tonecurve-picked-L', ...lRange });
    await t.evidence('tonecurve-picked-L');

    for (const ch of ['a', 'b']) {
      await click(t, `${card.sel} [data-curve-channel="${ch}"]`);
      const chRange = await until(() => t.driver.observe((s) => {
        const g = document.querySelector(`${s} [data-curve="tonecurve"] [data-picked-range]`);
        const line = g?.querySelector('line');
        return line && { x: Number(line.getAttribute('x1')) };
      }, card.sel), `Tone curve ${ch} tab shows sampled marker`);
      t.measure({ name: `tonecurve-picked-${ch}`, ...chRange });
    }
    await t.evidence('tonecurve-picked-b');
  });
}

export async function rgbcurvePickers(t) {
  await inAdvanced(t, async () => {
    const plain = await settledPhoto(t);
    const card = await openCard(t, 'tonecurve', 'rgbcurve');
    await turnOn(t, card.sel);
    await settledPhoto(t);

    const pickBtn = `${card.sel} [data-control-id="adv:pick-rgbcurve"]`;
    const setBtn = `${card.sel} [data-control-id="adv:pick-rgbcurve-set"]`;
    await until(() => exists(t, `${pickBtn}:not(:disabled)`), 'RGB curve color picker enabled');
    await until(() => exists(t, `${setBtn}:not(:disabled)`), 'RGB curve create curve picker enabled');

    // 1. Sample color marker on the graph
    await click(t, pickBtn);
    const viewer1 = await reveal(t, 'main.viewer.picking');
    await t.driver.drag({ x: viewer1.x - 45, y: viewer1.y - 30 }, { x: viewer1.x + 45, y: viewer1.y + 30 });
    const marker = await until(() => t.driver.observe((s) => {
      const g = document.querySelector(`${s} [data-curve="rgbcurve"] [data-picked-range]`);
      const line = g?.querySelector('line');
      return line && { x: Number(line.getAttribute('x1')) };
    }, card.sel), 'RGB curve graph shows sampled marker');
    t.measure({ name: 'rgbcurve-picked', ...marker });
    await t.evidence('rgbcurve-picked');

    // 2. Create curve from area (linked mode) and undo
    const nodesBefore = await count(t, `${card.sel} [data-curve="rgbcurve"] circle.pt`);
    await click(t, setBtn);
    const viewer2 = await reveal(t, 'main.viewer.picking');
    await t.driver.drag({ x: viewer2.x - 45, y: viewer2.y - 30 }, { x: viewer2.x + 45, y: viewer2.y + 30 });
    const nodesAfter = await until(async () => {
      const n = await count(t, `${card.sel} [data-curve="rgbcurve"] circle.pt`);
      return n > nodesBefore && n;
    }, 'RGB curve create curve adds sampled nodes');
    await settledPhoto(t);
    const linkedErr = await t.driver.observe(() => {
      const s = document.querySelector('.status')?.textContent ?? '';
      return /error|fail|could not|unable/i.test(s) ? s : '';
    });
    assert(!linkedErr, `RGB curve create curve status error: ${linkedErr}`);
    t.measure({ name: 'rgbcurve-set-values', nodesBefore, nodesAfter });
    await t.evidence('rgbcurve-created-curve');

    await undoRedo(t, 'undo');
    await until(async () => (await count(t, `${card.sel} [data-curve="rgbcurve"] circle.pt`)) === nodesBefore,
      'Undo restores RGB curve nodes');
    await settledPhoto(t, p => meanError(p, plain) < 0.5);

    // 3. Independent channel tab create curve
    await pick(t, card.sel, 'adv:curve_autoscale', /independent/i);
    await click(t, `${card.sel} [data-curve-channel="G"]`);
    await click(t, setBtn);
    const viewer3 = await reveal(t, 'main.viewer.picking');
    await t.driver.drag({ x: viewer3.x - 40, y: viewer3.y - 25 }, { x: viewer3.x + 40, y: viewer3.y + 25 });
    await until(async () => (await count(t, `${card.sel} [data-curve="rgbcurve"] circle.pt`)) > 2,
      'RGB curve independent G tab create curve adds sampled nodes');
    await settledPhoto(t);
    const indepErr = await t.driver.observe(() => {
      const s = document.querySelector('.status')?.textContent ?? '';
      return /error|fail|could not|unable/i.test(s) ? s : '';
    });
    assert(!indepErr, `RGB curve independent create curve status error: ${indepErr}`);
    await t.evidence('rgbcurve-independent-created');
  });
}

export async function watermarkPicker(t) {
  await inAdvanced(t, async () => {
    const plain = await settledPhoto(t);
    const card = await openCard(t, 'effects', 'watermark');
    await turnOn(t, card.sel);
    const marked = await settledPhoto(t, p => meanError(p, plain) > 0.3);
    t.measure({ name: 'watermark-on', meanAbsoluteError: meanError(marked, plain) });

    const pickBtn = `${card.sel} [data-control-id="adv:pick-watermark-color"]`;
    await until(() => exists(t, `${pickBtn}:not(:disabled)`), 'Watermark color picker button enabled');

    const colorBefore = await colorButton(t, card.sel, 'color');
    assert(colorBefore && HEX.test(colorBefore.value) && !colorBefore.disabled,
      `Watermark color swatch: ${JSON.stringify(colorBefore)}`);
    await t.evidence('watermark-initial');

    await click(t, pickBtn);
    const viewer = await reveal(t, 'main.viewer.picking');
    await t.driver.point(viewer.x - 40, viewer.y - 30);
    const colorPicked = await until(async () => {
      const swatch = await colorButton(t, card.sel, 'color');
      return swatch && HEX.test(swatch.value) && swatch.value !== colorBefore.value && swatch.value;
    }, 'Watermark color picker updates color swatch');
    await settledPhoto(t);
    t.measure({ name: 'watermark-color-pick', before: colorBefore.value, picked: colorPicked });
    await t.evidence('watermark-color-picked');

    await undoRedo(t, 'undo');
    await until(async () => (await colorButton(t, card.sel, 'color'))?.value === colorBefore.value,
      'Undo restores Watermark color swatch');
    await settledPhoto(t);
  });
}

export async function colorzonesControls(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'hsl', 'colorzones');
    await turnOn(t, card.sel);
    const plain = await settledPhoto(t);

    // 1. Photo sample picker shows sampled marker/range on the curve
    const pickBtn = `${card.sel} [data-control-id="adv:pick-colorzones"]`;
    await until(() => exists(t, `${pickBtn}:not(:disabled)`), 'Color zones photo picker enabled');
    await click(t, pickBtn);
    const viewer = await reveal(t, 'main.viewer.picking');
    await t.driver.drag({ x: viewer.x - 45, y: viewer.y - 30 }, { x: viewer.x + 45, y: viewer.y + 30 });
    const picked = await until(() => t.driver.observe((s) => {
      const g = document.querySelector(`${s} .color-zones svg.point-curve [data-picked-range]`);
      if (!g) return null;
      const line = g.querySelector('line');
      const rect = g.querySelector('rect');
      return line && { x: Number(line.getAttribute('x1')), width: rect ? Number(rect.getAttribute('width')) : 0 };
    }, card.sel), 'Color zones graph shows sampled marker and range');
    t.measure({ name: 'colorzones-picked', ...picked });
    await t.evidence('colorzones-picked');

    // 2. Toggle Edit by area and drag on the curve
    const curveSel = `${card.sel} .color-zones svg.point-curve`;
    const nodes = () => t.driver.observe(s =>
      [...document.querySelectorAll(`${s} circle.pt`)].map(c => [+c.getAttribute('cx'), +c.getAttribute('cy')]),
    curveSel);
    const nodesBefore = await until(async () => {
      const n = await nodes();
      return n.length >= 2 && n;
    }, 'Color zones curve nodes');

    const editAreaToggle = `${card.sel} [data-control-id="adv:colorzones-edit-by-area"] input`;
    await click(t, editAreaToggle);
    await until(() => t.driver.observe(s => !!document.querySelector(s)?.checked, editAreaToggle),
      'Edit by area toggle checked');

    await dragAt(t, curveSel, [0.35, 0.5], [0.55, 0.2]);
    const nodesAfter = await until(async () => {
      const next = await nodes();
      return next.length === nodesBefore.length &&
        next.some((p, i) => Math.abs(p[1] - nodesBefore[i][1]) > 5) && next;
    }, 'Edit by area drag pulls curve nodes without adding nodes');
    const areaEdited = await settledPhoto(t, p => meanError(p, plain) > 0.2);
    t.measure({ name: 'colorzones-edit-by-area', before: nodesBefore, after: nodesAfter, meanAbsoluteError: meanError(areaEdited, plain) });
    await t.evidence('colorzones-edit-by-area');

    // 3. Toggle Display selection mask and verify mask preview renders
    const maskToggle = `${card.sel} [data-control-id="adv:colorzones-mask-preview"] input`;
    const maskCanvas = `${card.sel} canvas[data-module-mask="colorzones"]:not([hidden])`;
    await click(t, maskToggle);
    await until(() => t.driver.observe((s) => {
      const c = document.querySelector(s);
      if (!c || c.width < 1 || c.height < 1) return false;
      const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
      return data.some((v, i) => i % 4 !== 3 && v !== data[i % 4]);
    }, maskCanvas), 'Color zones selection mask preview renders');
    assert(meanError(await settledPhoto(t), areaEdited) < 0.1, 'Selection mask preview keeps the edited photo view');
    await t.evidence('colorzones-mask-preview');

    await click(t, maskToggle);
    await until(async () => !await exists(t, maskCanvas), 'Color zones selection mask preview closes');
  });
}

export async function satcurvergbControls(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'hsl', 'satcurvergb');
    await turnOn(t, card.sel);
    const plain = await settledPhoto(t);

    // 0. Darktable saturation histogram renders behind the curve
    const hist = await until(() => t.driver.observe((s) => {
      const p = document.querySelector(`${s} .saturation-curve svg.point-curve path.hist`);
      if (!p) return null;
      const d = p.getAttribute('d') || '';
      const ys = [...d.matchAll(/L[\d.]+,([\d.]+)/g)].map((m) => Number(m[1]));
      if (ys.length < 10) return null;
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      return minY < maxY - 10 ? { points: ys.length, minY, maxY } : null;
    }, card.sel), 'Saturation curve histogram renders with non-flat bins');
    t.measure({ name: 'satcurvergb-histogram', ...hist });
    await t.evidence('satcurvergb-histogram');

    // 1. Enable guided filter and adjust Protection center & Protection width sliders
    const gfToggle = `${card.sel} [data-control-id="adv:use_guided_filter"] input`;
    const centerSel = `${card.sel} [data-control-id="adv:gf_protect_center"]`;
    const widthSel = `${card.sel} [data-control-id="adv:gf_protect_width"]`;
    assert.equal(await exists(t, centerSel), false, 'Protection center hidden when guided filter is off');
    assert.equal(await exists(t, widthSel), false, 'Protection width hidden when guided filter is off');

    await click(t, gfToggle);
    await until(async () =>
      await exists(t, `${centerSel} input[type=range]:not(:disabled)`) &&
      await exists(t, `${widthSel} input[type=range]:not(:disabled)`),
    'Protection center and Protection width appear enabled when guided filter is on');

    await setLevel(t, card.sel, 'gf_protect_center', 0.2, 20);
    await setLevel(t, card.sel, 'gf_protect_width', 0.1, 10);
    t.measure({
      name: 'satcurvergb-gf-protect',
      center: await readout(t, card.sel, 'gf_protect_center'),
      width: await readout(t, card.sel, 'gf_protect_width'),
    });
    await t.evidence('satcurvergb-gf-protect');

    // 2. Click photo picker, sample photo and verify range marker on the curve
    const pickBtn = `${card.sel} [data-control-id="adv:pick-satcurvergb"]`;
    await until(() => exists(t, `${pickBtn}:not(:disabled)`), 'Saturation curve photo picker enabled');
    await click(t, pickBtn);
    const viewer = await reveal(t, 'main.viewer.picking');
    await t.driver.drag({ x: viewer.x - 45, y: viewer.y - 30 }, { x: viewer.x + 45, y: viewer.y + 30 });
    const picked = await until(() => t.driver.observe((s) => {
      const g = document.querySelector(`${s} .saturation-curve svg.point-curve [data-picked-range]`);
      if (!g) return null;
      const line = g.querySelector('line');
      const rect = g.querySelector('rect');
      return line && { x: Number(line.getAttribute('x1')), width: rect ? Number(rect.getAttribute('width')) : 0 };
    }, card.sel), 'Saturation curve graph shows sampled marker and range');
    t.measure({ name: 'satcurvergb-picked', ...picked });
    await t.evidence('satcurvergb-picked');

    // 3. Toggle mask preview and verify mask preview image renders
    const maskToggle = `${card.sel} [data-control-id="adv:satcurvergb-mask-preview"] input`;
    const maskCanvas = `${card.sel} canvas[data-module-mask="satcurvergb"]:not([hidden])`;
    await click(t, maskToggle);
    await until(() => t.driver.observe((s) => {
      const c = document.querySelector(s);
      if (!c || c.width < 1 || c.height < 1) return false;
      const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
      return data.some((v, i) => i % 4 !== 3 && v !== data[i % 4]);
    }, maskCanvas), 'Saturation curve mask preview renders');
    assert(meanError(await settledPhoto(t), plain) < 0.1, 'Saturation mask preview keeps the edited photo view');
    await t.evidence('satcurvergb-mask-preview');

    await click(t, maskToggle);
    await until(async () => !await exists(t, maskCanvas), 'Saturation curve mask preview closes');
  });
}
