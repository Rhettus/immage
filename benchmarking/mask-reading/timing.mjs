// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// One copy and one paste onto 20 photos, with a brushed-sky mask copied in
// place (as before matching, and still the default) and matched on each
// photo: the time the copy dialog waits for the reading, and runPaste's time.
// The source is the app's sample photo; the targets are copies of the first
// --count photos in --photos, so nothing is written beside them.
//   node benchmarking/mask-reading/timing.mjs --photos <dir> [--count 20] [--runs 2] [--json out.json]
// Engine and models as scenes.mjs.
import { mkdtempSync, copyFileSync, cpSync, mkdirSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { runPaste, restorePaste, makeClip, startEngine, stopEngine, request, root, batch, open } from '../../verify/paste-fixture.mjs';
const { readMaskMeanings } = await import('../../app/src/maskScene.ts');
const { matchedShapes } = await import('../../app/src/CopySettings.tsx');

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const photos = arg('photos'), count = +arg('count', 20), runs = +arg('runs', 2), jsonOut = arg('json', null);
if (!photos) { console.error('--photos <dir>'); process.exit(2); }
const engine = process.env.IMMAGE_TEST_ENGINE || join(root, 'build/bin/darktable-engine');
const source = process.env.IMMAGE_TEST_MODELS || join(root, 'build/ai-models');
const dir = mkdtempSync(join(tmpdir(), 'immage-mtime-'));
const models = join(dir, 'models');
mkdirSync(models);
for (const m of ['mask-subject-birefnet-lite', 'mask-scene-segformer-b2']) cpSync(join(source, m), join(models, m), { recursive: true });
const names = readdirSync(photos).filter((f) => /^\.jpe?g$/i.test(extname(f))).sort().slice(0, count);
const targets = names.map((f, i) => { const p = join(dir, `t${i}${extname(f)}`); copyFileSync(join(photos, f), p); return p; });
const skyBrush = { type: 'brush', points: [[0.02, 0.07], [0.3, 0.06], [0.6, 0.05], [0.98, 0.07]], size: 0.12, hardness: 0.5, density: 1 };
startEngine(engine, join(dir, 'runtime'), models);
const out = { photos: targets.length, runs: [] };
try {
  const photo = async (path) => ({ path, imgid: (await request({ cmd: 'open', path })).imgid });
  const ts = [];
  for (const p of targets) ts.push(await photo(p));
  for (let run = 0; run < runs; run++) {
    // a new copy of the source each run, so no model output is cached for it
    const src = join(dir, `source${run}.jpg`);
    copyFileSync(join(root, 'app/sample/stairs-to-mountain.jpg'), src);
    const s = await open(await photo(src));
    s.addMask('Sky', [skyBrush]);
    s.setLocal('Sky', 'l_exposure', -0.5);
    await s.settled();
    let t = performance.now();
    const inPlace = makeClip(new Set(['masks']), s.copyValues(), { name: null, path: null, amount: 0 }, s.masks);
    const copyInPlace = performance.now() - t;
    t = performance.now();
    const read = await readMaskMeanings(s, ['Sky'], () => true);
    const matched = makeClip(new Set(['masks']), s.copyValues(), { name: null, path: null, amount: 0 }, s.masks,
                             undefined, undefined, undefined, matchedShapes(read.results, new Set(['Sky']), new Set()));
    const copyMatched = performance.now() - t;
    const paste = async (clip) => {
      const t0 = performance.now();
      const r = await runPaste(ts, clip, () => {}, () => {});
      const ms = performance.now() - t0;
      if (r.error) throw Error(r.error);
      await restorePaste(r.token, 'undo');
      await batch('release', r.token);
      return { ms, skipped: r.maskSkips?.length ?? 0 };
    };
    await s.close();
    const pIn = await paste(inPlace), pMatched = await paste(matched);
    const row = { copyInPlaceMs: Math.round(copyInPlace), copyMatchedMs: Math.round(copyMatched),
                  pasteInPlaceMs: Math.round(pIn.ms), pasteMatchedMs: Math.round(pMatched.ms), skippedPhotos: pMatched.skipped,
                  reading: read.results.Sky?.read?.[0]?.desc ?? read.results.Sky };
    out.runs.push(row);
    console.log(JSON.stringify(row));
  }
} finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
if (jsonOut) writeFileSync(jsonOut, JSON.stringify(out, null, 2) + '\n');
