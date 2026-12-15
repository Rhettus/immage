// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free unit tests for Custom Picked Colors in HSL (Issue #103):
// CustomHslSection helpers, CopySettings, batchPaste, and Presets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=async()=>null;', shortCircuit: true };
    if (spec.startsWith('@tauri-apps/')) return { url: 'data:text/javascript,export const listen=async()=>()=>{};export const getCurrentWindow=()=>({});', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec.startsWith('./') || spec.startsWith('../')) {
      for (const ext of ['.ts', '.tsx']) {
        const url = new URL(spec + ext, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    if (!spec.startsWith('.') && !spec.startsWith('node:') && !spec.startsWith('data:') && !spec.startsWith('file:') && ctx.parentURL?.includes('/app/src/')) {
      return next(pathToFileURL(require.resolve(spec)).href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    const source = withNodeLocales(url, readFileSync(path, 'utf8'));
    return { format: 'module', source: transformSync(path, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
});

globalThis.window ??= globalThis;
globalThis.addEventListener ??= () => {};
const store = new Map();
globalThis.localStorage ??= { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };

const { customHslSwatch, customHslUndoStep, isCustomHslModified } = await import('../app/src/CustomHslSection.tsx');
const { hueRgb, channelTint } = await import('../app/src/ParametricEditor.tsx');
const { makeClip } = await import('../app/src/CopySettings.tsx');
const { applyClip, editOnlyMode, replaceMasks } = await import('../app/src/batchPaste.ts');
const { presetHasHsl, readSharedPresets, sharedPresets } = await import('../app/src/Presets.tsx');

const makeColor = (overrides = {}) => ({
  id: 1,
  ucsHue: 0.25,
  fulcrum: 0.1845,
  hue: 0,
  saturation: 0,
  lightness: 0,
  uniformity: 0,
  hidden: false,
  range: { type: 'color', hue: 0.25, width: 0.04, feather: 0.04, chroma: 0.01 },
  ...overrides,
});

test('isCustomHslModified reflects hue, saturation, lightness, and positive uniformity', () => {
  assert.equal(isCustomHslModified(makeColor()), false);
  assert.equal(isCustomHslModified(makeColor({ hidden: true })), false);
  assert.equal(isCustomHslModified(makeColor({ hue: 12 })), true);
  assert.equal(isCustomHslModified(makeColor({ hue: -5 })), true);
  assert.equal(isCustomHslModified(makeColor({ saturation: -15 })), true);
  assert.equal(isCustomHslModified(makeColor({ lightness: 20 })), true);
  assert.equal(isCustomHslModified(makeColor({ uniformity: 40 })), true);
});

test('customHslSwatch derives rgb from color range, parametric hz channel, or neutral fallback', () => {
  const [cr, cg, cb] = hueRgb(0.4);
  assert.equal(
    customHslSwatch(makeColor({ range: { type: 'color', hue: 0.4, width: 0.04, feather: 0.04, chroma: 0.01 } })),
    `rgb(${cr}, ${cg}, ${cb})`,
  );

  const hz = { p: [0.1, 0.2, 0.3, 0.4], inv: false, boost: 0 };
  const [pr, pg, pb] = channelTint('hz', hz);
  assert.equal(
    customHslSwatch(makeColor({ range: { type: 'parametric', channels: { hz } } })),
    `rgb(${pr}, ${pg}, ${pb})`,
  );

  assert.equal(customHslSwatch(makeColor({ range: null })), 'rgb(140, 140, 140)');
  assert.equal(customHslSwatch(makeColor({ range: { type: 'parametric', channels: {} } })), 'rgb(140, 140, 140)');
});

test('customHslUndoStep classifies discrete actions and coalescible slider drags', () => {
  const base = makeColor({ id: 1 });
  assert.equal(customHslUndoStep([base], [structuredClone(base)]), null);

  const added = customHslUndoStep([], [base]);
  assert.equal(added?.id, 'custom_hsl:global:add:1');

  const drag1 = customHslUndoStep([base], [makeColor({ hue: 10 })]);
  const drag2 = customHslUndoStep([makeColor({ hue: 10 })], [makeColor({ hue: 25 })]);
  assert.equal(drag1?.id, 'custom_hsl:global:1:hue');
  assert.equal(drag2?.id, drag1?.id, 'same slider drag shares undo key for coalescing');

  const reset = customHslUndoStep([makeColor({ hue: 10, saturation: 20 })], [base]);
  assert.match(reset?.id ?? '', /^custom_hsl:global:1:reset:/);

  const hidden = customHslUndoStep([base], [makeColor({ hidden: true })], 'Sky');
  assert.equal(hidden?.id, 'custom_hsl:mask:Sky:1:hidden:true');
  assert.match(hidden?.label ?? '', /^Sky: /);

  const removed = customHslUndoStep([base], [], 'Sky');
  assert.equal(removed?.id, 'custom_hsl:mask:Sky:remove:1');
});

test('makeClip includes/excludes global customHsl by hsl group and preserves Mask.customHsl', () => {
  const red = makeColor({ id: 1, saturation: 25 });
  const maskColor = makeColor({ id: 2, lightness: -15 });
  const mask = {
    name: 'Subject',
    shapes: [{ type: 'circle', x: 0.5, y: 0.5, rx: 0.1, ry: 0.1, feather: 0.05 }],
    invert: false,
    values: {},
    customHsl: [maskColor],
  };

  const withHsl = makeClip(new Set(['hsl']), { hsl_sat_red: 10 }, undefined, [mask], undefined, [red]);
  assert.deepEqual(withHsl.customHsl, [red]);
  assert.equal(withHsl.masks, undefined);
  red.saturation = 99;
  assert.equal(withHsl.customHsl[0].saturation, 25, 'makeClip deep-clones global customHsl');

  const withoutHsl = makeClip(new Set(['basic:Tone']), { exposure: 0.5 }, undefined, [mask], undefined, [red]);
  assert.equal(withoutHsl.customHsl, undefined);

  const withMasks = makeClip(new Set(['masks']), {}, undefined, [mask], undefined, [red]);
  assert.equal(withMasks.customHsl, undefined);
  assert.deepEqual(withMasks.masks?.[0].customHsl, [maskColor]);
  maskColor.lightness = 0;
  assert.equal(withMasks.masks?.[0].customHsl?.[0].lightness, -15, 'makeClip deep-clones Mask.customHsl');
});

test('editOnlyMode disables pipeless open only when clip has customHsl entries', () => {
  assert.equal(editOnlyMode({ values: { hsl_sat_red: 10 } }), 'any');
  assert.equal(editOnlyMode({ values: { hsl_sat_red: 10 }, customHsl: [] }), 'any');
  assert.equal(editOnlyMode({ values: { hsl_sat_red: 10 }, customHsl: [makeColor()] }), null);
});

test('replaceMasks and applyClip apply customHsl after mask setup and clear when empty', () => {
  const calls = [];
  const fakeSession = {
    toneMappable: true,
    values: { neg_on: 0 },
    look: null,
    lookAmount: 100,
    masks: [{ name: 'Sky', shapes: [], invert: false, values: {}, customHsl: [makeColor({ id: 9 })] }],
    customHsl: [makeColor({ id: 5 })],
    endBaseline() {},
    disableOtherToneMappers() {},
    setMany() {},
    deleteMask(name) { calls.push(['deleteMask', name]); this.masks = this.masks.filter(m => m.name !== name); },
    addMask(name, shapes) { calls.push(['addMask', name]); this.masks.push({ name, shapes, invert: false, values: {} }); },
    setShapes() {},
    setInvert() {},
    setOpacity() {},
    setHidden() {},
    setRefine() {},
    setLocal() {},
    setMaskModuleFlags(name) { calls.push(['setMaskModuleFlags', name]); },
    setMaskStates(name) { calls.push(['setMaskStates', name]); },
    setCustomHsl(colors, mask) { calls.push(['setCustomHsl', mask ?? null, colors]); },
  };

  const maskColor = makeColor({ id: 3, hue: 15 });
  replaceMasks(fakeSession, [
    { name: 'Sky', shapes: [], invert: false, values: {}, customHsl: [] },
    { name: 'Fg', shapes: [], invert: false, values: {}, moduleStates: {}, customHsl: [maskColor] },
  ]);
  assert.deepEqual(calls, [
    ['setMaskModuleFlags', 'Sky'],
    ['setCustomHsl', 'Sky', []],
    ['addMask', 'Fg'],
    ['setMaskModuleFlags', 'Fg'],
    ['setMaskStates', 'Fg'],
    ['setCustomHsl', 'Fg', [maskColor]],
  ]);

  calls.length = 0;
  applyClip(fakeSession, { values: {}, customHsl: [] });
  assert.deepEqual(calls, [['setCustomHsl', null, []]]);

  calls.length = 0;
  fakeSession.customHsl = [];
  applyClip(fakeSession, { values: {}, customHsl: [] });
  assert.deepEqual(calls, [], 'no-op when both source and target customHsl are empty');
});

test('Presets stay backward compatible with v3 presets missing customHsl and round-trip customHsl', () => {
  const legacyV3 = {
    immage: 'presets',
    version: 3,
    presets: [
      { name: 'Legacy HSL', group: 'Color', values: { hsl_sat_red: 20 } },
      { name: 'Legacy Tone', group: 'Tone', values: { contrast: 15 } },
    ],
  };
  const importedLegacy = readSharedPresets(legacyV3, []);
  assert.equal(importedLegacy.length, 2);
  assert.equal(importedLegacy[0].customHsl, undefined);
  assert.equal(presetHasHsl(importedLegacy[0]), true);
  assert.equal(presetHasHsl(importedLegacy[1]), false);

  const customOnly = {
    id: 'p-custom',
    name: 'Custom Only',
    group: 'Color',
    values: {},
    customHsl: [makeColor({ id: 1, saturation: 30 })],
  };
  assert.equal(presetHasHsl(customOnly), true);
  const exported = JSON.parse(JSON.stringify(sharedPresets([customOnly])));
  const [roundTripped] = readSharedPresets(exported, []);
  assert.deepEqual(roundTripped.customHsl, customOnly.customHsl);
});
