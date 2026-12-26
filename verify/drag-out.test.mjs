// SPDX-License-Identifier: GPL-3.0-or-later
// photoDrag.ts, startDragOut: on Windows the photos' folders are asked before
// the system's drag takes the files; elsewhere the drag starts at once.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const reactPath = require.resolve('react');
const { transformSync } = await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);', shortCircuit: true };
    if (spec === 'react') return next(reactPath, ctx);
    if (spec.startsWith('./') || spec.startsWith('../')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    const out = transformSync(path, withNodeLocales(url, readFileSync(path, 'utf8')), { jsx: { runtime: 'automatic' } });
    if (out.errors?.length) throw Error(JSON.stringify(out.errors));
    return { format: 'module', source: out.code, shortCircuit: true };
  },
});

let calls = [], kind = async () => 'file';
globalThis.__invoke = async (c, a) => {
  if (c === 'path_kind') { calls.push(a.path); return kind(a.path); }
  if (c === 'drag_out') calls.push(['drag', a.paths.length]);
  return null;
};
const { startDragOut } = await import('../app/src/photoDrag.ts');
const nas = ['\\\\nas\\photos\\a.ORF', '\\\\nas\\photos\\b.ORF', 'D:\\c.ORF'];
const run = async (windows) => { calls = []; await startDragOut(nas, windows); return calls; };

test('Windows asks one photo of each folder, then drags', async () => {
  assert.deepEqual(await run(true), [nas[1], nas[2], ['drag', 3]]);
});

test('a folder that says no, or nothing, starts no drag', async () => {
  kind = async (p) => p.startsWith('D:') ? null : 'file';
  await assert.rejects(run(true), /not answering/);
  kind = () => new Promise(() => {});
  await assert.rejects(run(true), /not answering/);
  assert.ok(!calls.some(Array.isArray));
});

test('other systems do not ask', async () => {
  assert.deepEqual(await run(false), [['drag', 3]]);
});
