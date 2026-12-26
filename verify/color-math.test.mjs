// SPDX-License-Identifier: GPL-3.0-or-later
// Unit tests for pure color/geometry/mask helper modules:
// colorgrading.ts, colorharmonizer.ts, bwauto.ts, maskSliders.ts, liquify.ts, probe.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export async function invoke(){return {};}', shortCircuit: true };
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');

const { displayHue, cbHueTrack } = await import('../app/src/colorgrading.ts');
const {
  ucsHueToSrgb, ucsHueToCss, ucsToRyb, rybToUcs, getHarmonyNodes, rybHueTrack, nodeSatTrack,
} = await import('../app/src/colorharmonizer.ts');
const { autoMix } = await import('../app/src/bwauto.ts');
const { LOCAL_GROUPS, MONO_GROUPS, maskSliderIds, maskHasAdjustments } = await import('../app/src/maskSliders.ts');
const {
  getLiquifyUi, subscribeLiquifyUi, setLiquifyTool, setLiquifySelection,
  setLiquifyDrawingPath, finishLiquifyPath, resetLiquifyUi, clampLiquifyUi,
  countLiquifyNodes, nodeRadiusPx, nodeStrengthPx, scalePointOffset,
  rotatePointOffset, makeLiquifyNode,
} = await import('../app/src/liquify.ts');
const { pixelAt, lightness, invert, polyline, hsl, bandWeights } = await import('../app/src/probe.ts');
const { neutralLocal } = await import('../app/src/masks.ts');

test('colorgrading: displayHue unwraps across 0/360 and wraps negative angles', () => {
  assert.ok(Math.abs(displayHue(0) - 356.4) < 1e-6);
  assert.ok(Math.abs(displayHue(360) - 356.4) < 1e-6);
  // Halfway between 0 (356.4) and 30 (17.1) goes through 0 -> ~6.75, not ~186.75.
  const mid = displayHue(15);
  assert.ok(mid < 20 || mid > 350, `expected unwrapped hue near 6.75, got ${mid}`);
  assert.ok(Math.abs(mid - 6.75) < 0.01);
  // Negative angle wraps cleanly.
  assert.ok(Math.abs(displayHue(-30) - displayHue(330)) < 1e-6);
  assert.ok(cbHueTrack().startsWith('linear-gradient(90deg, '));
});

test('colorharmonizer: UCS/RYB round trip, sRGB bounds, and harmony node rules', () => {
  for (const h of [0, 0.17, 0.5, 0.83, -0.25, 1.4]) {
    const [r, g, b] = ucsHueToSrgb(h);
    assert.ok(r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1);
    assert.match(ucsHueToCss(h), /^rgb\(\d+, \d+, \d+\)$/);
    const rt = rybToUcs(ucsToRyb(h));
    const norm = ((h % 1) + 1) % 1;
    const dist = Math.min(Math.abs(rt - norm), 1 - Math.abs(rt - norm));
    assert.ok(dist < 0.02, `round-trip drift too large for ${h}: ${dist}`);
  }
  assert.equal(getHarmonyNodes(0, 0.2, [], 0).length, 1); // monochromatic
  assert.equal(getHarmonyNodes(3, 0.2, [], 0).length, 2); // complementary
  assert.equal(getHarmonyNodes(6, 0.2, [], 0).length, 3); // triad
  assert.equal(getHarmonyNodes(8, 0.2, [], 0).length, 4); // square
  // Custom rule (9) clamps node count to [2, 4] and normalizes hues.
  const custom = getHarmonyNodes(9, 0, [-0.25, 1.5, 0.75], 1);
  assert.equal(custom.length, 2);
  assert.ok(Math.abs(custom[0] - 0.75) < 1e-6);
  assert.ok(Math.abs(custom[1] - 0.5) < 1e-6);
  assert.equal(rybHueTrack(), rybHueTrack()); // cached gradient
  assert.ok(nodeSatTrack(0.3).startsWith('linear-gradient(to right, '));
});

test('probe: pixelAt, lightness, polyline, invert, hsl, and bandWeights', () => {
  // 2x2 RGBA image: [red, green; blue, white]
  const px = new Uint8ClampedArray([
    255, 0, 0, 255,   0, 255, 0, 255,
    0, 0, 255, 255,   255, 255, 255, 255,
  ]);
  assert.equal(pixelAt(px, 2, 2, -0.1, 0.5), null);
  assert.equal(pixelAt(px, 2, 2, 0.5, 1.1), null);
  assert.equal(pixelAt(px, 0, 2, 0.5, 0.5), null);
  const avg = pixelAt(px, 2, 2, 0, 0);
  assert.deepEqual(avg, [127.5, 127.5, 127.5]);

  assert.equal(lightness([0, 0, 0]), 0);
  assert.ok(Math.abs(lightness([255, 255, 255]) - 1) < 1e-4);
  assert.ok(lightness([0, 255, 0]) > lightness([0, 0, 255]));

  const line = polyline([[0, 0], [0.5, 0.25], [1, 1]]);
  assert.equal(line(-1), 0);
  assert.equal(line(2), 1);
  assert.ok(Math.abs(line(0.25) - 0.125) < 1e-6);
  assert.ok(Math.abs(invert(line, 0.25) - 0.5) < 1e-5);

  const [hr, sr, lr] = hsl(1, 0, 0);
  assert.deepEqual([hr, sr, lr], [0, 1, 0.5]);
  assert.deepEqual(hsl(0.5, 0.5, 0.5), [0, 0, 0.5]);

  assert.equal(bandWeights([128, 128, 128]), null);
  const wRed = bandWeights([255, 0, 0]);
  assert.ok(wRed && Math.abs(wRed.reduce((a, b) => a + b, 0) - 1) < 1e-6);
  assert.ok(wRed[0] > 0.9);
});

test('bwauto: separates bright and dark colored bands and zeroes neutral images', () => {
  // Neutral gray image -> all zero.
  const gray = new Uint8ClampedArray(4 * 16).fill(128);
  const neutral = autoMix(gray, 4, 4);
  assert.ok(Object.values(neutral).every((v) => v === 0));

  // Half bright yellow (255, 255, 80 -> high L), half dark blue (0, 0, 100 -> low L).
  const px = new Uint8ClampedArray(4 * 20);
  for (let i = 0; i < 10; i++) {
    px.set([255, 255, 80, 255], i * 4);
  }
  for (let i = 10; i < 20; i++) {
    px.set([0, 0, 100, 255], i * 4);
  }
  const mix = autoMix(px, 20, 1);
  assert.ok(mix.bw_yellow > 0, `expected bright yellow > 0, got ${mix.bw_yellow}`);
  assert.ok(mix.bw_blue < 0, `expected dark blue < 0, got ${mix.bw_blue}`);
  assert.equal(mix.bw_magenta, 0, 'absent band stays 0');
});

test('maskSliders: mono hides color sliders and maskHasAdjustments ignores module choices', () => {
  const neutral = neutralLocal();
  const colorIds = maskSliderIds(false, {}, neutral);
  const monoIds = maskSliderIds(true, {}, neutral);
  assert.ok(LOCAL_GROUPS.length > MONO_GROUPS.length);
  assert.ok(colorIds.includes('l_temp') && colorIds.includes('l_saturation'));
  assert.ok(!monoIds.includes('l_temp') && !monoIds.includes('l_saturation') && !monoIds.includes('l_hsl_sat_red'));
  assert.ok(monoIds.includes('l_exposure') && monoIds.includes('l_cg_shadows_hue'));

  // mod_contrast === 2 or mod_saturation === 2 hides l_contrast / l_saturation.
  const hidden = maskSliderIds(false, {}, { ...neutral, mod_contrast: 2, mod_saturation: 2 });
  assert.ok(!hidden.includes('l_contrast') && !hidden.includes('l_saturation'));

  const baseMask = { name: 'm1', values: { ...neutral }, extra: [], customHsl: [] };
  assert.equal(maskHasAdjustments(baseMask), false);
  // Changing only a module choice does not count as an adjustment.
  assert.equal(maskHasAdjustments({ ...baseMask, values: { ...neutral, mod_contrast: 1 } }), false);
  assert.equal(maskHasAdjustments({ ...baseMask, values: { ...neutral, l_exposure: 0.5 } }), true);
  assert.equal(maskHasAdjustments({ ...baseMask, customHsl: [{ id: 1 }] }), true);
});

test('liquify: node geometry helpers and UI state subscription/clamping', () => {
  resetLiquifyUi();
  let calls = 0;
  const unsub = subscribeLiquifyUi(() => { calls++; });
  setLiquifyTool('curve');
  setLiquifyTool('curve'); // no-op
  assert.equal(calls, 1);
  setLiquifyDrawingPath(0);
  setLiquifySelection({ pathIndex: 0, nodeIndex: 1 });
  assert.deepEqual(getLiquifyUi(), { tool: 'curve', selection: { pathIndex: 0, nodeIndex: 1 }, drawingPathIndex: 0 });

  const n0 = makeLiquifyNode(0.2, 0.3, 200, 100, { type: 'move' });
  const n1 = makeLiquifyNode(0.5, 0.6, 200, 100, { type: 'curve', prevPoint: n0.point });
  assert.equal(countLiquifyNodes([[n0, n1]]), 2);
  assert.ok(Math.abs(nodeRadiusPx(n0, 200, 100) - 9) < 1e-6);
  assert.ok(Math.abs(nodeStrengthPx(n0, 200, 100) - 3) < 1e-6);
  // Curve control points lie at 1/3 and 2/3 along the segment.
  assert.ok(Math.abs(n1.ctrl1[0] - 0.3) < 1e-6 && Math.abs(n1.ctrl2[0] - 0.4) < 1e-6);

  const scaled = scalePointOffset([0.5, 0.5], [0.6, 0.5], 40, 200, 100);
  assert.ok(Math.abs(scaled[0] - 0.7) < 1e-6 && Math.abs(scaled[1] - 0.5) < 1e-6);
  const rotated = rotatePointOffset([0.5, 0.5], [0.6, 0.5], Math.PI / 2, 100, 100);
  assert.ok(Math.abs(rotated[0] - 0.5) < 1e-6 && Math.abs(rotated[1] - 0.6) < 1e-6);

  // Clamping clears out-of-bounds selection and empty drawing path.
  clampLiquifyUi([[n0]]);
  assert.equal(getLiquifyUi().selection, null);
  assert.equal(getLiquifyUi().drawingPathIndex, 0);
  finishLiquifyPath();
  assert.equal(getLiquifyUi().drawingPathIndex, null);
  clampLiquifyUi([]);
  resetLiquifyUi();
  unsub();
});
