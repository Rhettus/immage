// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Copy Settings' masks matched on each photo, on the real engine with the
// Subject and landscape models (maskScene.ts, maskReading.ts, batchPaste.ts):
// a brushed sky read on the source photo, pasted onto a photo with sky and
// one without, then undone. Needs a built engine and the two models, from
// build/ai-models or IMMAGE_TEST_MODELS; skipped without them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, copyFileSync, cpSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPaste, restorePaste, makeClip, startEngine, stopEngine, request, root, batch, open } from './paste-fixture.mjs';
const { readMaskMeanings, matchable } = await import('../app/src/maskScene.ts');
const { matchedShapes } = await import('../app/src/CopySettings.tsx');
const { isMeaning } = await import('../app/src/maskReading.ts');

const MODELS = ['mask-subject-birefnet-lite', 'mask-scene-segformer-b2'];
const source = process.env.IMMAGE_TEST_MODELS || join(root, 'build/ai-models');
const engine = process.env.IMMAGE_TEST_ENGINE || join(root, 'build/bin/darktable-engine');
const missing = !existsSync(engine) ? 'no engine built' : MODELS.find((m) => !existsSync(join(source, m, 'config.json')));
const sample = join(root, 'app/sample/stairs-to-mountain.jpg');
// a brush along the top of the sample, over its sky
const skyBrush = { type: 'brush', points: [[0.02, 0.07], [0.3, 0.06], [0.6, 0.05], [0.98, 0.07]], size: 0.12, hardness: 0.5, density: 1 };

test('a brushed sky is read as Sky, found again on a photo with sky, left out of one without, and undone', { timeout: 300000, skip: missing && `${missing}` }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'immage-match-'));
  const models = join(dir, 'models');
  mkdirSync(models);
  for (const m of MODELS) cpSync(join(source, m), join(models, m), { recursive: true });
  const src = join(dir, 'source.jpg'), sky = join(dir, 'sky.jpg'), ground = join(dir, 'ground.jpg');
  copyFileSync(sample, src); copyFileSync(sample, sky);
  // the heather and steps below the mountains: no sky
  await promisify(execFile)('python3', ['-c', `from PIL import Image\nim=Image.open(${JSON.stringify(sample)}); w,h=im.size\nim.crop((0,int(h*0.45),w,h)).save(${JSON.stringify(ground)}, quality=92)`]);
  startEngine(engine, join(dir, 'runtime'), models);
  try {
    const photo = async (path) => ({ path, imgid: (await request({ cmd: 'open', path })).imgid });
    const [a, b, c] = [await photo(src), await photo(sky), await photo(ground)];

    // the copy: the dialog lists the mask, then reads it once asked to match it
    const s = await open(a);
    s.addMask('Brush 1', [skyBrush]);
    s.setLocal('Brush 1', 'l_exposure', -0.5);
    await s.settled();
    assert.deepEqual(matchable(s), ['Brush 1']);
    const started = performance.now();
    const read = await readMaskMeanings(s, ['Brush 1'], () => true);
    const readMs = performance.now() - started;
    assert.ok(read.models.subject && read.models.scene);
    const r = read.results['Brush 1'];
    assert.ok(isMeaning(r), JSON.stringify(r));
    assert.deepEqual(r.read.map((x) => x.desc), [{ kind: 'area', area: 'sky' }]);
    const clip = makeClip(new Set(['masks']), s.copyValues(), { name: null, path: null, amount: 0 }, s.masks,
                          undefined, undefined, undefined, matchedShapes(read.results, new Set(['Brush 1']), new Set()));
    await s.close();
    assert.deepEqual(clip.masks.map((m) => m.shapes.map((x) => [x.type, x.ai?.kind])), [[['object', 'sky']]]);
    // a stopped reading gives nothing, and leaves no model work behind it
    const again = await open(a);
    assert.equal(await readMaskMeanings(again, ['Brush 1'], () => false), null);
    await again.close();

    // the paste: the sky photo gets its own sky, the ground photo goes without
    const pasteStarted = performance.now();
    const result = await runPaste([b, c], clip, () => {}, () => {});
    const pasteMs = performance.now() - pasteStarted;
    assert.equal(result.error, null);
    assert.deepEqual(result.maskSkips, [{ path: ground, masks: ['Brush 1'] }]);
    const withSky = await open(b);
    const m = withSky.masks.find((x) => x.name === 'Brush 1');
    assert.ok(m, 'the sky photo has the mask');
    assert.equal(m.shapes[0].type, 'object');
    assert.equal(m.shapes[0].ai.kind, 'sky');
    assert.ok(m.shapes[0].paths.length > 0, 'traced on this photo');
    assert.equal(m.values.l_exposure, -0.5);
    await withSky.close();
    const without = await open(c);
    assert.equal(without.masks.find((x) => x.name === 'Brush 1'), undefined);
    await without.close();

    // undo takes both back
    assert.ok((await restorePaste(result.token, 'undo')).every((u) => !u.error));
    for (const p of [b, c]) {
      const t = await open(p);
      assert.equal(t.masks.length, 0);
      await t.close();
    }
    await batch('release', result.token);
    console.log(`# timings: read ${readMs.toFixed(0)} ms, paste onto 2 photos ${pasteMs.toFixed(0)} ms`);
  } finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
});
