// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Path masks and darktable-added path/circle forms on the real engine:
// write/read across crop/turn/flip, corner and smooth points, uniform and
// uneven borders, darktable circle read-as-ellipse, subtract, invert,
// sidecar reopen, undo, copy/paste, and overlay parity including a
// self-crossing outline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, open, request, makeClip, applyClip } from './paste-fixture.mjs';
const { maskAt } = await import('../app/src/masks.ts');

const near = (a, b, eps, label) => assert.ok(Math.abs(a - b) <= eps, `${label}: ${a} against ${b}`);
const mask = async (name) => (await request({ cmd: 'masks' })).masks.find((m) => m.name === name);

// A smooth 4-point diamond-like closed path with explicit cubic handles
const CURVED_PATH = {
  type: 'path',
  points: [
    [0.50, 0.25, 0.42, 0.25, 0.58, 0.25],
    [0.75, 0.50, 0.75, 0.42, 0.75, 0.58],
    [0.50, 0.75, 0.58, 0.75, 0.42, 0.75],
    [0.25, 0.50, 0.25, 0.58, 0.25, 0.42],
  ],
  smooth: [true, false, true, false],
  feather: 0.015,
};

// A self-crossing figure-8 / bowtie path (even-odd interior check)
const BOWTIE_PATH = {
  type: 'path',
  points: [
    [0.20, 0.20, 0.20, 0.20, 0.20, 0.20],
    [0.80, 0.80, 0.80, 0.80, 0.80, 0.80],
    [0.80, 0.20, 0.80, 0.20, 0.80, 0.20],
    [0.20, 0.80, 0.20, 0.80, 0.20, 0.80],
  ],
  feather: 0.005,
};

test('path masks: engine round-trip, views, borders, circle bug fix, overlay, Session', { timeout: 600000 }, async (t) => {
  await fixture(async ({ dir, images }) => {
    const [source, target] = images;

    const views = [
      ['whole', {}],
      ['crop', { crop: { cx: 0.15, cy: 0.1, cw: 0.75, ch: 0.85 } }],
      ['turned', { flip: { orientation: 6 } }],
      ['flipped and cropped', { flip: { orientation: 1 }, crop: { cx: 0.1, cy: 0.2, cw: 0.85, ch: 0.75 } }],
    ];

    for (const [k, [label, ops]] of views.entries()) await t.test(`write/read and overlay (${label})`, async () => {
      await request({ cmd: 'open', path: images[k].path });
      for (const [op, params] of Object.entries(ops)) await request({ cmd: 'set', op, enabled: true, params });
      const { full_width: W, full_height: H } = await request({ cmd: 'render', width: 64, height: 64, rgba: join(dir, 'frame') });

      // 1. Curved path with mixed smooth/corner states and uniform feather
      await request({ cmd: 'mask', name: 'Curved', shapes: [CURVED_PATH] });
      await request({ cmd: 'set', op: 'exposure', instance: 'Curved', params: { exposure: 0.5 }, mask: 'Curved' });
      const back = (await mask('Curved')).shapes[0];
      assert.equal(back.type, 'path', `${label}: type`);
      assert.equal(back.points.length, 4, `${label}: point count`);
      for (let i = 0; i < 4; i++)
        for (let c = 0; c < 6; c++)
          near(back.points[i][c], CURVED_PATH.points[i][c], 2e-3, `${label}: pt[${i}][${c}]`);
      assert.deepEqual(back.smooth, CURVED_PATH.smooth, `${label}: smooth flags`);
      near(back.feather, CURVED_PATH.feather, 1e-4, `${label}: feather`);
      assert.equal('borders' in back, false, `${label}: uniform feather omits borders`);

      // Compare overlay against engine mask_map
      const out = join(dir, `map-${k}`);
      const { width: w, height: h } = await request({ cmd: 'mask_map', name: 'Curved', width: 96, height: 96, out });
      const got = readFileSync(out);
      let sumDiff = 0;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const engineV = got[j * w + i] / 255;
        const pageV = maskAt({ shapes: [CURVED_PATH], invert: false }, (i + 0.5) / w, (j + 0.5) / h, W, H, null);
        sumDiff += Math.abs(engineV - pageV);
      }
      const meanDiff = sumDiff / (w * h);
      t.diagnostic(`${label} Curved mean diff: ${meanDiff.toFixed(4)}`);
      assert.ok(meanDiff < 0.03, `${label}: Curved overlay mean diff ${meanDiff}`);

      // 2. Uneven per-point borders and all-corner (no smooth)
      const uneven = {
        type: 'path',
        points: BOWTIE_PATH.points,
        feather: 0.04,
        borders: [[0.01, 0.015], [0.02, 0.025], [0.03, 0.035], [0.04, 0.005]],
      };
      await request({ cmd: 'mask', name: 'Uneven', shapes: [uneven] });
      const uBack = (await mask('Uneven')).shapes[0];
      assert.equal(uBack.type, 'path');
      assert.equal('smooth' in uBack, false, `${label}: all-USER omits smooth`);
      near(uBack.feather, 0.04, 1e-4, `${label}: uneven feather is max`);
      assert.equal(uBack.borders.length, 4);
      for (let i = 0; i < 4; i++) {
        near(uBack.borders[i][0], uneven.borders[i][0], 1e-4, `${label}: border[${i}][0]`);
        near(uBack.borders[i][1], uneven.borders[i][1], 1e-4, `${label}: border[${i}][1]`);
      }
    });

    await t.test('self-crossing path, subtract, and invert overlay parity', async () => {
      await request({ cmd: 'open', path: source.path });
      const { full_width: W, full_height: H } = await request({ cmd: 'render', width: 64, height: 64, rgba: join(dir, 'frame-sc') });

      // Self-crossing bowtie
      await request({ cmd: 'mask', name: 'Bowtie', shapes: [BOWTIE_PATH] });
      await request({ cmd: 'set', op: 'exposure', instance: 'Bowtie', params: { exposure: 0.5 }, mask: 'Bowtie' });
      const out = join(dir, 'map-bowtie');
      const { width: w, height: h } = await request({ cmd: 'mask_map', name: 'Bowtie', width: 96, height: 96, out });
      const got = readFileSync(out);
      let sumDiff = 0;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++)
        sumDiff += Math.abs(got[j * w + i] / 255 - maskAt({ shapes: [BOWTIE_PATH], invert: false }, (i + 0.5) / w, (j + 0.5) / h, W, H, null));
      const meanDiff = sumDiff / (w * h);
      t.diagnostic(`Bowtie mean diff: ${meanDiff.toFixed(4)}`);
      assert.ok(meanDiff < 0.03, `Bowtie overlay mean diff ${meanDiff}`);
      // Check interior of left lobe (0.28, 0.5) is filled and top center (0.5, 0.25) is empty
      const lobe = got[Math.floor(0.5 * h) * w + Math.floor(0.28 * w)] / 255;
      const topGap = got[Math.floor(0.25 * h) * w + Math.floor(0.5 * w)] / 255;
      assert.ok(lobe > 0.9, `bowtie lobe should be filled, got ${lobe}`);
      assert.ok(topGap < 0.1, `bowtie top gap should be empty, got ${topGap}`);

      // Subtract path from an ellipse + invert
      const shapes = [
        { type: 'ellipse', x: 0.5, y: 0.5, rx: 0.4, ry: 0.4, angle: 0, feather: 0.2 },
        { ...CURVED_PATH, mode: 'subtract' },
      ];
      await request({ cmd: 'mask', name: 'SubInv', shapes });
      await request({ cmd: 'set', op: 'exposure', instance: 'SubInv', params: { exposure: 0.5 }, mask: 'SubInv', invert: true });
      const siBack = await mask('SubInv');
      assert.equal(siBack.invert, true);
      assert.equal(siBack.shapes[1].type, 'path');
      assert.equal(siBack.shapes[1].mode, 'subtract');
      const out2 = join(dir, 'map-subinv');
      const r2 = await request({ cmd: 'mask_map', name: 'SubInv', width: 96, height: 96, out: out2 });
      const got2 = readFileSync(out2);
      let diff2 = 0;
      for (let j = 0; j < r2.height; j++) for (let i = 0; i < r2.width; i++)
        diff2 += Math.abs(got2[j * r2.width + i] / 255 - maskAt({ shapes, invert: true }, (i + 0.5) / r2.width, (j + 0.5) / r2.height, W, H, null));
      const mean2 = diff2 / (r2.width * r2.height);
      t.diagnostic(`SubInv mean diff: ${mean2.toFixed(4)}`);
      assert.ok(mean2 < 0.04, `SubInv overlay mean diff ${mean2}`);
    });

    await t.test('darktable-added circle and path in Immage mask XMP (bug fix)', async () => {
      await request({ cmd: 'open', path: source.path });
      await request({ cmd: 'mask', name: 'FromDT', shapes: [{ type: 'ellipse', x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, angle: 0, feather: 0.5 }] });
      await request({ cmd: 'set', op: 'exposure', instance: 'FromDT', params: { exposure: 0.5 }, mask: 'FromDT' });
      await request({ cmd: 'save' });
      const xmpPath = `${source.path}.xmp`;
      const orig = readFileSync(xmpPath, 'utf8');

      // 1. Replace ellipse (mask_type="32") with darktable circle (mask_type="1")
      const cbuf = Buffer.alloc(16);
      cbuf.writeFloatLE(0.45, 0); cbuf.writeFloatLE(0.55, 4); cbuf.writeFloatLE(0.15, 8); cbuf.writeFloatLE(0.05, 12);
      writeFileSync(xmpPath, orig.replace(/darktable:mask_type="32"([\s\S]*?)darktable:mask_points="[0-9a-f]+"/, `darktable:mask_type="1"$1darktable:mask_points="${cbuf.toString('hex')}"`));
      await request({ cmd: 'open', path: source.path });
      const cm = await mask('FromDT');
      assert.equal(cm.shapes[0].type, 'ellipse', 'circle reads as ellipse');
      near(cm.shapes[0].x, 0.45, 2e-3, 'circle x');
      near(cm.shapes[0].y, 0.55, 2e-3, 'circle y');
      near(cm.shapes[0].rx, cm.shapes[0].ry, 2e-3, 'circle equal radii');
      near(cm.shapes[0].feather, 0.05 / 0.20, 2e-3, 'circle feather');
      // Next edit succeeds (previously failed with "unknown shape ''")
      await request({ cmd: 'mask', name: 'FromDT', shapes: [{ ...cm.shapes[0], x: 0.6 }] });
      near((await mask('FromDT')).shapes[0].x, 0.6, 2e-3, 'edited circle');

      // 2. Replace ellipse with darktable path (mask_type="2") with uneven borders
      const pbuf = Buffer.alloc(3 * 36);
      const pts = [[0.2, 0.2], [0.8, 0.2], [0.5, 0.8]];
      pts.forEach(([x, y], i) => {
        const o = i * 36;
        pbuf.writeFloatLE(x, o); pbuf.writeFloatLE(y, o + 4);
        pbuf.writeFloatLE(x, o + 8); pbuf.writeFloatLE(y, o + 12);
        pbuf.writeFloatLE(x, o + 16); pbuf.writeFloatLE(y, o + 20);
        pbuf.writeFloatLE(0.01 * (i + 1), o + 24); pbuf.writeFloatLE(0.01 * (i + 1), o + 28);
        pbuf.writeInt32LE(i === 1 ? 1 : 2, o + 32);
      });
      writeFileSync(
        xmpPath,
        orig
          .replace(/darktable:mask_type="32"([\s\S]*?)darktable:mask_points="[0-9a-f]+"/, `darktable:mask_type="2"$1darktable:mask_points="${pbuf.toString('hex')}"`)
          .replace(/darktable:mask_nb="1"/, 'darktable:mask_nb="3"'),
      );
      await request({ cmd: 'open', path: source.path });
      const pm = await mask('FromDT');
      assert.equal(pm.shapes[0].type, 'path', 'dt path reads as path');
      assert.deepEqual(pm.shapes[0].smooth, [false, true, false]);
      near(pm.shapes[0].feather, 0.03, 1e-4);
      assert.equal(pm.shapes[0].borders.length, 3);
      await request({ cmd: 'mask', name: 'FromDT', shapes: pm.shapes });
      assert.equal((await mask('FromDT')).shapes[0].type, 'path', 'edited dt path');
    });

    await t.test('Session: sidecar reopen, edit, undo, and paste', async () => {
      let s = await open(source);
      s.endBaseline();
      s.addMask('Outline', [CURVED_PATH]);
      s.setLocal('Outline', 'l_exposure', -0.8);
      await s.settled();
      await s.close();

      // Reopen from sidecar
      s = await open(source);
      const read = s.masks.find((m) => m.name === 'Outline').shapes;
      assert.equal(read[0].type, 'path', 'reopened path');
      assert.deepEqual(read[0].smooth, CURVED_PATH.smooth, 'reopened smooth');
      near(read[0].feather, CURVED_PATH.feather, 1e-4, 'reopened feather');

      // Edit (shift points), then undo
      const shifted = [{ ...read[0], points: read[0].points.map((p) => [p[0] + 0.05, p[1], p[2] + 0.05, p[3], p[4] + 0.05, p[5]]) }];
      s.setShapes('Outline', shifted);
      await s.settled();
      near((await mask('Outline')).shapes[0].points[0][0], 0.55, 2e-3, 'shifted path');

      const clip = makeClip(new Set(['masks']), s.values, undefined, s.masks);
      s.setShapes('Outline', read);
      await s.settled();
      near((await mask('Outline')).shapes[0].points[0][0], 0.50, 2e-3, 'undone path');
      await s.close();

      // Paste onto target
      s = await open(target);
      applyClip(s, clip);
      await s.settled();
      const pasted = s.masks.find((m) => m.name === 'Outline').shapes[0];
      assert.equal(pasted.type, 'path', 'pasted path');
      assert.deepEqual(pasted.smooth, CURVED_PATH.smooth, 'pasted smooth');
      near(pasted.feather, CURVED_PATH.feather, 1e-4, 'pasted feather');
      near(pasted.points[0][0], 0.55, 2e-3, 'pasted coordinates');
      await s.close();
    });
  });
});
