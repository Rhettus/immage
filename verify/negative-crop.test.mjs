// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { mkdtempSync, copyFileSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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
    // Vite expands eager locale imports in the app; expose the same catalogs in Node.
    if (url.endsWith('/i18n.ts')) {
      const dir = new URL('./locales/', url);
      const catalogs = Object.fromEntries(readdirSync(dir).filter(f => f.endsWith('.json'))
        .map(f => [`./locales/${f}`, JSON.parse(readFileSync(new URL(f, dir), 'utf8'))]));
      source = source.replace(/import\.meta\.glob<Dict>\([^;]+\)/, JSON.stringify(catalogs));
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
const { Session, colorProfiles } = await import('../app/src/session.ts');
const { startEngine, stopEngine } = await import('./shim.mjs');

// a photo's own starting crop (a raw's camera aspect crop) is uncropped; a
// tighter one is not. IMMAGE_TEST_NEG_RAW names a raw with a camera crop.
async function check(photo, expectCamera) {
  const dir = mkdtempSync(join(tmpdir(), 'immage-negcrop-'));
  const copy = join(dir, photo.split('/').pop());
  copyFileSync(photo, copy);
  startEngine(join(root, 'build/bin/darktable-engine'), join(dir, 'runtime'));
  const errors = [];
  try {
    const s = await Session.open(copy, null, () => ({width:64,height:64}), () => {}, e => errors.push(e), true);
    await s.settled();
    const c = s.startingCrop();
    if (expectCamera) assert(c.t > 0.01 && c.b < 0.99, `camera crop expected, got ${JSON.stringify(c)}`);
    else assert.deepEqual(c, {l:0,t:0,r:1,b:1});
    assert.equal(s.uncropped(), true, 'uncropped right after open');
    assert.equal(s.uncropped(c), true);
    s.setMany([['crop_l', c.l + 0.1], ['crop_t', c.t + 0.1], ['crop_r', c.r - 0.1], ['crop_b', c.b - 0.1]]);
    await s.settled();
    assert.equal(s.uncropped(), false, 'a tighter crop is cropped');
    assert.equal(s.uncropped({l:c.l+0.1,t:c.t+0.1,r:c.r-0.1,b:c.b-0.1}), false);
    assert.deepEqual(errors, []);
    await s.close();
  } finally {
    await stopEngine();
    rmSync(dir, {recursive:true, force:true});
  }
}

test('a JPEG starts uncropped at 0/0/1/1 and a tighter crop is cropped', {timeout:60000}, async () => {
  await check(join(root, 'app/sample/stairs-to-mountain.jpg'), false);
});

const negRaw = process.env.IMMAGE_TEST_NEG_RAW;
test('a raw with a camera aspect crop is uncropped until cropped tighter', {timeout:120000, skip: !negRaw && 'set IMMAGE_TEST_NEG_RAW'}, async () => {
  await check(negRaw, true);
});
