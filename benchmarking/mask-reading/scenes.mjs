// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// The scenes evaluate.mjs reads simulated masks against: each photo's AI
// areas and scene luminance on maskScene.ts's 256-pixel grid, as the copy
// reads them, from the engine with the Subject and landscape models. Photos
// are copied to a scratch folder first; nothing is written beside them.
//   node benchmarking/mask-reading/scenes.mjs --photos <dir> --out <dir> [--limit 60] [--seed 1]
// Needs a built engine and models, as verify/mask-match-engine.test.mjs:
// IMMAGE_TEST_ENGINE, IMMAGE_TEST_MODELS and DT_ORT_LIBRARY when not in this
// checkout's build. Each photo is one <n>.json and <n>.bin in --out.
import { mkdtempSync, copyFileSync, cpSync, mkdirSync, rmSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { startEngine, stopEngine, request, root, open, commands } from '../../verify/paste-fixture.mjs';
const { shapeCoverage } = await import('../../app/src/masks.ts');
const { AREA_KINDS } = await import('../../app/src/maskReading.ts');
const { outlineReply } = await import('../../app/src/aiSelect.ts');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const photos = arg('photos'), out = arg('out'), limit = +arg('limit', 60), seed = +arg('seed', 1);
if (!photos || !out) { console.error('--photos <dir> --out <dir>'); process.exit(2); }
const engine = process.env.IMMAGE_TEST_ENGINE || join(root, 'build/bin/darktable-engine');
const source = process.env.IMMAGE_TEST_MODELS || join(root, 'build/ai-models');
mkdirSync(out, { recursive: true });

// a seeded shuffle, so a run picks the same photos again
let state = seed >>> 0;
const rand = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const all = readdirSync(photos).filter((f) => /^\.jpe?g$/i.test(extname(f))).sort();
for (let i = all.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [all[i], all[j]] = [all[j], all[i]]; }
const chosen = all.slice(0, limit);

const dir = mkdtempSync(join(tmpdir(), 'immage-scenes-'));
const models = join(dir, 'models');
mkdirSync(models);
for (const m of ['mask-subject-birefnet-lite', 'mask-scene-segformer-b2']) cpSync(join(source, m), join(models, m), { recursive: true });
startEngine(engine, join(dir, 'runtime'), models);
// the luminance as maskScene.ts reads it
const FROM = -16, TO = 8, STEP = 2;
async function luminance(w, h) {
  const ev = new Float32Array(w * h).fill(FROM - STEP);
  for (let e = FROM; e <= TO; e += STEP) {
    const buf = await commands.rangeMap([{ type: 'luminance', lo: e, hi: null, feather: STEP }], w, h, null, null, null, null);
    const d = new Uint8Array(buf, 8), y0 = 2 ** (e - STEP), y1 = 2 ** e;
    for (let i = 0; i < w * h; i++) { if (d[i] >= 255) ev[i] = e; else if (d[i] > 0) ev[i] = Math.log2(y0 + (d[i] / 255) * (y1 - y0)); }
  }
  return ev;
}
try {
  for (const [n, name] of chosen.entries()) {
    if (existsSync(join(out, `${n}.json`))) continue;
    const path = join(dir, `p${n}${extname(name)}`);
    copyFileSync(join(photos, name), path);
    const started = performance.now();
    const imgid = (await request({ cmd: 'open', path })).imgid;
    const s = await open({ path, imgid });
    const f = await s.preview(256, {});
    const w = f.width, h = f.height, areas = {}, times = {};
    for (const kind of Object.keys(AREA_KINDS)) {
      const t = performance.now();
      try {
        const { paths } = outlineReply(await commands.aiMask(kind, null, null, null, null));
        if (paths.length) areas[kind] = shapeCoverage({ type: 'object', paths }, w, h, w, h);
      } catch { /* left out, as the copy does */ }
      times[kind] = Math.round(performance.now() - t);
    }
    const t = performance.now();
    const ev = await luminance(w, h);
    times.luminance = Math.round(performance.now() - t);
    await s.close();
    rmSync(path, { force: true });
    const kinds = Object.keys(areas);
    writeFileSync(join(out, `${n}.bin`), Buffer.concat([...kinds.map((k) => Buffer.from(areas[k].buffer)), Buffer.from(ev.buffer)]));
    writeFileSync(join(out, `${n}.json`), JSON.stringify({ w, h, kinds, times }));
    console.log(`${n + 1}/${chosen.length} ${w}x${h} [${kinds.join(' ')}] ${Math.round(performance.now() - started)} ms`);
  }
} finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
