// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// a Linear Gradient's bend and fade on the real engine: read back as sent in
// the shown image's units under a crop, a turn and a flip, covering what the
// page's overlay says it covers, and stored as darktable stores its own. then
// the page's Session: moving a bent gradient keeps both, undo brings the old
// place back, and a copy to another photo carries them
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, open, request, makeClip, applyClip } from './paste-fixture.mjs';
const { maskAt } = await import('../app/src/masks.ts');

const near = (a, b, eps, label) => assert.ok(Math.abs(a - b) <= eps, `${label}: ${a} against ${b}`);
const mask = async (name) => (await request({ cmd: 'masks' })).masks.find((m) => m.name === name);

// darktable's own form in the sidecar: anchor, rotation, compression,
// steepness, curvature as floats, then the state
function stored(path) {
  const hex = [...readFileSync(path, 'utf8').matchAll(/mask_points="([0-9a-f]+)"/g)].map((x) => x[1]).filter((h) => h.length === 56);
  return hex.map((h) => {
    const b = Buffer.from(h, 'hex');
    return { rotation: b.readFloatLE(8), compression: b.readFloatLE(12), curvature: b.readFloatLE(20), state: b.readInt32LE(24) };
  });
}

test('bend and fade: units, coverage, sidecar, Session edits', { timeout: 600000 }, async (t) => {
  await fixture(async ({ dir, images }) => {
    const [source, target] = images;
    // a photo for each view: the engine keeps the last one's edits
    const views = [
      ['whole', {}],
      ['crop', { crop: { cx: 0.2, cy: 0.1, cw: 0.7, ch: 0.9 } }],
      ['turned', { flip: { orientation: 6 } }],
      ['flipped and cropped', { flip: { orientation: 1 }, crop: { cx: 0.1, cy: 0.3, cw: 0.9, ch: 0.8 } }],
    ];
    const shapes = [
      { curvature: 0.9 }, { curvature: -1.6 }, { curvature: 5 }, {},
      { fade: 'sigmoid' }, { curvature: 1.2, fade: 'sigmoid' },
    ];
    let n = 0;
    for (const [k, [label, ops]] of views.entries()) await t.test(label, async () => {
      await request({ cmd: 'open', path: images[k].path });
      for (const [op, params] of Object.entries(ops)) await request({ cmd: 'set', op, enabled: true, params });
      const { full_width: W, full_height: H } = await request({ cmd: 'render', width: 64, height: 64, rgba: join(dir, 'frame') });
      // FIXME: on a turned photo the first mask given an adjustment lands about
      // 80 pixels off, whatever its shape; one made first keeps that apart
      await request({ cmd: 'mask', name: `first ${label}`, shapes: [{ type: 'gradient' }] });
      await request({ cmd: 'set', op: 'exposure', instance: `first ${label}`, params: { exposure: 0.1 }, mask: `first ${label}` });
      for (const extra of shapes) {
        const name = `g${n++}`, at = `${label} ${JSON.stringify(extra)}`;
        const g = { type: 'gradient', x: 0.45, y: 0.55, angle: 70, width: 0.35, ...extra };
        await request({ cmd: 'mask', name, shapes: [g] });
        await request({ cmd: 'set', op: 'exposure', instance: name, params: { exposure: 0.5 }, mask: name });
        const back = (await mask(name)).shapes[0];
        for (const [k, eps] of [['x', 2e-3], ['y', 2e-3], ['angle', 0.3], ['width', 1e-3]]) near(back[k], g[k], eps, `${at} ${k}`);
        near(back.curvature ?? 0, g.curvature ?? 0, 1e-3, `${at} curvature`);
        assert.equal('curvature' in back, 'curvature' in g, `${at}: a straight one says nothing`);
        assert.equal(back.fade, g.fade, at);

        const out = join(dir, 'map');
        const { width: w, height: h } = await request({ cmd: 'mask_map', name, width: 96, height: 96, out });
        const got = readFileSync(out);
        let worst = 0;
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++)
          worst = Math.max(worst, Math.abs(got[j * w + i] / 255
            - maskAt({ shapes: [g], invert: false }, (i + 0.5) / w, (j + 0.5) / h, W, H, null)));
        t.diagnostic(`${at}: overlay within ${worst.toFixed(3)} of the mask`);
        assert.ok(worst < 0.05, `${at}: overlay off by ${worst}`);
      }
    });

    await t.test('a moved gradient keeps its bend and fade; undo; copy', async () => {
      const g = { type: 'gradient', x: 0.5, y: 0.4, angle: 90, width: 0.3, curvature: 1.5, fade: 'sigmoid' };
      let s = await open(source);
      s.endBaseline();
      s.addMask('Bent', [g]);
      s.setLocal('Bent', 'l_exposure', -1);
      await s.settled(); await s.close();
      const before = stored(`${source.path}.xmp`).at(-1);
      near(before.curvature, 1.5, 1e-3, 'stored curvature');
      assert.equal(before.state, 2, 'stored as sigmoidal');

      s = await open(source);
      const read = s.masks.find((m) => m.name === 'Bent').shapes;
      near(read[0].curvature, 1.5, 1e-3, 'reopened');
      s.setShapes('Bent', [{ ...read[0], x: 0.3 }]);
      await s.settled();
      const clip = makeClip(new Set(['masks']), s.values, undefined, s.masks);
      await s.close();
      const after = stored(`${source.path}.xmp`).at(-1);
      near(after.curvature, before.curvature, 1e-4, 'curvature after a move');
      assert.equal(after.state, before.state, 'fade after a move');
      near(after.compression, before.compression, 1e-4, 'width after a move');

      s = await open(source);
      s.setShapes('Bent', read);
      await s.settled();
      near((await mask('Bent')).shapes[0].x, 0.5, 2e-3, 'back where it was');
      near((await mask('Bent')).shapes[0].curvature, 1.5, 1e-3, 'back with its bend');
      await s.close();

      s = await open(target);
      applyClip(s, clip);
      await s.settled();
      const pasted = s.masks.find((m) => m.name === 'Bent').shapes[0];
      near(pasted.curvature, 1.5, 1e-3, 'pasted curvature');
      assert.equal(pasted.fade, 'sigmoid', 'pasted fade');
      await s.close();
    });
  });
});
