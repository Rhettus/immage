// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The app's half of command-line.py's parity check: the page's own paste
// code (runPaste, preparePastePhoto) under Node through verify/shim.mjs,
// as Editing Presets applies a preset in the app, exported as
// `immage process` exports. command-line.py compares the files with the
// command line's, pixel for pixel.
//
//   node verify/command-line-parity.mjs PHOTO OUTDIR
//
// writes OUTDIR/{preset,defaults,both}.png: B&W Contrast alone, the
// new-photo defaults alone, and both. Each from its own copy of PHOTO.
import { createRequire, registerHooks } from 'node:module';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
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
    if (/\.css$/.test(spec)) return { url: 'data:text/javascript,export default ""', shortCircuit: true };
    if (/^\.\.?\//.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec))
      for (const ext of ['.ts', '.tsx']) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    return next(spec, ctx);
  },
});

// what the page's modules expect of a browser, as verify/batch-paste.test.mjs gives it
process.env.OMP_NUM_THREADS = '2';
globalThis.window = globalThis;
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.addEventListener ??= () => {};
globalThis.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 0);
globalThis.cancelAnimationFrame = clearTimeout;

const [photo, out] = process.argv.slice(2);
const { runPaste } = await import('../app/src/batchPaste.ts');
const { BUILTIN_PRESETS, presetHasHsl, presetValues } = await import('../app/src/Presets.tsx');
const { newPhotoDefaults, preparePastePhoto } = await import('../app/src/pasteDefaults.ts');
const { startEngine, stopEngine, request, requestTagged } = await import('./shim.mjs');

const work = mkdtempSync(join(tmpdir(), 'immage-parity-'));
startEngine(join(root, 'build/bin/darktable-engine'), join(work, 'runtime'));
try {
  const bw = BUILTIN_PRESETS.find((p) => p.id === 'builtin:B&W Contrast');
  const start = newPhotoDefaults(BUILTIN_PRESETS.find((p) => p.id === 'builtin:Default'));
  for (const [name, preset, defaults] of [['preset', bw, false], ['defaults', null, true], ['both', bw, true]]) {
    const path = join(work, `${name}${extname(photo)}`);
    copyFileSync(photo, path);
    const imgid = (await requestTagged({ cmd: 'import', files: [path] })).images[0].imgid;
    const clip = preset ? { values: presetValues(preset), ...(presetHasHsl(preset) ? { customHsl: preset.customHsl ?? [] } : {}) } : { values: {} };
    let failure = null;
    await runPaste([{ imgid, path }], clip, () => {}, (u) => { failure ??= u.error; },
      defaults ? (s) => preparePastePhoto(s, start) : undefined,
      preset ? { modules: preset.modulePresets, rawOnly: preset.rawOnly } : {});
    if (failure) throw new Error(`${name}: ${failure}`);
    await request({ cmd: 'export', imgid, out: join(out, `${name}.png`), format: 'png', bpp: 8,
                    color_space: 'srgb', serials: false, long_edge: 600 });
  }
} finally {
  await stopEngine();
  rmSync(work, { recursive: true, force: true });
}
