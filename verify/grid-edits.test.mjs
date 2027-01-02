// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// the Library grid covers the open photo: nothing there may edit it in place of
// the photos the user has selected
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('@tauri-apps/') || spec.startsWith('@immporter/')) return next(new URL('./shim.mjs', import.meta.url).href, ctx);
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec)) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    let source = readFileSync(path, 'utf8');
    if (url.endsWith('/i18n.ts')) {
      const english = readFileSync(new URL('./locales/en.json', url), 'utf8');
      source = source.replace('import.meta.glob<Dict>("./locales/*.json", { eager: true, import: "default" })',
        `{ "./locales/en.json": ${english} }`);
    }
    return { format: 'module', source: transformSync(path, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
});
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.addEventListener ??= () => {};
const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');

test('Rotate in the grid turns the selected photos, not the open one', async () => {
  const { gridTurnTargets, gridTurnTargetsFromBase } = await import('../app/src/gridTurn.ts');
  const photo = (imgid, extra = {}) => ({ imgid, ...extra });
  const open = photo(1), b = photo(2), c = photo(3), jpeg = photo(4), immich = photo(5, { away: true });
  const all = [open, b, c, jpeg, immich];
  const remote = (p) => !!p.away;
  const ids = (from, selection, partners = new Map()) =>
    gridTurnTargets(from, all, new Set(selection), partners, remote).map((p) => p.imgid);
  assert.deepEqual(ids(b, [2]), [2], 'B selected while A is open');
  assert.deepEqual(ids(b, [2, 3]), [2, 3]);
  assert.deepEqual(ids(b, [2, 4, 5], new Map([[2, [jpeg]]])), [2], 'no stacked JPEG, nothing off this computer');
  const partners = new Map([[2, [jpeg]]]);
  assert.deepEqual(gridTurnTargetsFromBase([b, jpeg, immich], partners, remote).map((p) => p.imgid), [2],
    'an already scoped base keeps the same stack and remote eligibility');
  assert.deepEqual(gridTurnTargetsFromBase([], partners, remote), []);
});

test('the rotate actions go to the selection in the grid', () => {
  for (const [id, how] of [['rotate-left', 'ccw'], ['rotate-right', 'cw']])
    assert.ok(app.includes(`"${id}": () => { rotate("${how}"); },`), id);
  assert.match(app, /const rotate = \(how: Turn\) => \{\s*if \(!gridRef\.current\) \{ void turn\(how\); return; \}/);
  assert.ok(app.includes('gridTurnTargetsFromBase(ordinarySelectedPhotos({ from, selection: selectionRef.current })'),
    'the grid rotate constructor scopes its base before eligibility filtering');
});

test('the right panel and the Heal keys leave the covered photo alone', () => {
  assert.match(app, /<ResetAll disabled=\{!current \|\| grid\}/);
  assert.match(app, /<HistogramView [^\n]* disabled=\{!current \|\| grid\}/);
  assert.match(app, /healModeRef\.current = healMode && !cropping && !grid;/);
});
