// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The Film Simulation panel's Darkroom "changed" mark (filmAdvancedIds in
// app/src/FilmPanel.tsx): the lens Diffusion Filter controls live in the
// Grain & Glow step, so they must not count toward Darkroom's mark, while the
// size and warmth still do. the panel's React render is not run here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const data = (src) => `data:text/javascript,${encodeURIComponent(src)}`;
// the panel's children are React views; only the module's pure helper is under test
const STUBS = {
  './Presets': 'export const Tile = () => null; export const presetLabel = (n) => ({ label: n, group: null });',
  './Collapse': 'export const Chevron = () => null; export const Collapse = ({ children }) => children;',
  './GuidedSteps': 'export const GuidedSteps = () => null; export const openStep = () => null; export const useStepOpen = () => [null, () => {}];',
};
registerHooks({
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    return { format: 'module', shortCircuit: true,
      source: transformSync(path, withNodeLocales(url, readFileSync(path, 'utf8')), { jsx: { runtime: 'automatic' } }).code };
  },
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/app/src/FilmPanel.tsx') && STUBS[spec]) return { url: data(STUBS[spec]), shortCircuit: true };
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec))
      for (const ext of ['.ts', '.tsx']) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    return next(spec, ctx);
  },
});
const { filmAdvancedIds } = await import('../app/src/FilmPanel.tsx');

const MOVED = ['sf_diffusion_on', 'sf_diffusion_filter_family', 'sf_diffusion_strength'];
const KEPT = ['sf_diffusion_scale', 'sf_diffusion_warmth'];

for (const scan of [0, 1]) {
  test(`Darkroom's changed mark ignores the moved filter controls (scan ${scan})`, () => {
    const ids = filmAdvancedIds({ sf_scan_film: scan });
    for (const id of MOVED) assert.equal(ids.includes(id), false, `${id} is in Grain & Glow, not Darkroom`);
    for (const id of KEPT) assert.equal(ids.includes(id), true, `${id} stays in Lens Diffusion`);
  });
}

test('the Lens Diffusion fold holds size and warmth, in darktable order', () => {
  const ids = filmAdvancedIds({ sf_scan_film: 0 });
  const at = KEPT.map((id) => ids.indexOf(id));
  assert.ok(at.every((i) => i >= 0), 'both kept ids listed');
  assert.ok(at[0] < at[1], 'size comes before warmth');
});
