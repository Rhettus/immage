// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// the page's Session and paste code under Node on a real engine, with four
// edited JPEGs: batch-paste.test.mjs and copy-advanced.test.mjs
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire, registerHooks } from 'node:module';
import { mkdtempSync, copyFileSync, existsSync, readFileSync, rmSync, mkdirSync, renameSync, cpSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const shim = new URL('./shim.mjs', import.meta.url).href;
registerHooks({
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    let source = readFileSync(path, 'utf8');
    if (path === join(root, 'app/src/i18n.ts')) {
      const english = readFileSync(join(root, 'app/src/locales/en.json'), 'utf8');
      source = source.replace('import.meta.glob<Dict>("./locales/*.json", { eager: true, import: "default" })',
        `{ "./locales/en.json": ${english} }`);
    }
    return { format: 'module', source: transformSync(path, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
  resolve(spec, ctx, next) {
    if (spec.startsWith('@tauri-apps/') || spec === '@immporter/api') return next(shim, ctx);
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec))
      for (const ext of ['.ts', '.tsx']) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    return next(spec, ctx);
  },
});
process.env.OMP_NUM_THREADS = '2';
globalThis.window = globalThis;
const store = new Map();
globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k,v) => store.set(k,String(v)), removeItem: k => store.delete(k) };
globalThis.addEventListener ??= () => {};
globalThis.requestAnimationFrame = f => setTimeout(() => f(performance.now()), 0);
globalThis.cancelAnimationFrame = clearTimeout;
const { Session } = await import('../app/src/session.ts');
const { applyClip, applyPresetMetadata, pasteTargets, runPaste, runReset, restorePaste } = await import('../app/src/batchPaste.ts');
const { makeClip } = await import('../app/src/CopySettings.tsx');
const { AGX_FIELDS, profileSelection, setUserProfiles, TM_AGX, TM_NONE, TM_SIGMOID } = await import('../app/src/manifest.ts');
const { commands } = await import('../app/src/commands.ts');
const { startEngine, stopEngine, request, requestTagged, sent } = await import('./shim.mjs');
export const batch = (action, token, imgids) => request({ cmd:'paste_batch', action, token, imgids });
export const view = () => ({ width:64,height:64 });
export async function open(i) {
  let failure;
  const s = await Session.open(i.path, i.imgid, view, () => {}, e => { failure=e; }, true);
  await s.settled(); assert.equal(failure, undefined);
  return s;
}
export async function fixture(fn, ai = false) {
  const dir = mkdtempSync(join(tmpdir(), 'immage-batch-'));
  const paths = ['source','one','two','untouched'].map(n => join(dir,n+'.jpg'));
  paths.forEach(p => copyFileSync(join(root,'app/sample/stairs-to-mountain.jpg'),p));
  const modelDir = ai ? join(dir,'models') : null;
  if(ai) cpSync(join(root,'build/ai-models/mask-object-sam21-small'),join(modelDir,'mask-object-sam21-small'),{recursive:true});
  startEngine(process.env.IMMAGE_TEST_ENGINE || join(root,'build/bin/darktable-engine'),join(dir,'runtime'),modelDir);
  try {
    const images=[];
    for (const path of paths) {
      const r = await request({cmd:'open',path});
      const i = {path,imgid:r.imgid};
      const s=await open(i); s.endBaseline(); s.setMany([['exposure',images.length*.2],['vibrance',images.length*5]]); await s.close(); images.push(i);
    }
    await fn({dir, images, paths});
  } finally { await stopEngine(); rmSync(dir,{recursive:true,force:true}); }
}

// a small synthetic RAW, imported
export async function rawPhoto(dir, name) {
  const path = join(dir, name);
  await promisify(execFile)('python3', [join(root, 'verify/gui/hotpixels-fixture.py'), '--output', path]);
  return { path, imgid: (await request({ cmd: 'open', path })).imgid };
}
export { Session, applyClip, applyPresetMetadata, pasteTargets, runPaste, runReset, restorePaste, makeClip, AGX_FIELDS, profileSelection, setUserProfiles, TM_AGX, TM_NONE, TM_SIGMOID, commands, startEngine, stopEngine, request, requestTagged, sent, root, store };
