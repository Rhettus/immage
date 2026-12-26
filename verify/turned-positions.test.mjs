// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// on a turned or mirrored photo, a position keeps its place whatever size the
// last render had. darktable's flip mirrors about the last pixel at the scale it
// last ran at, so a small render moved masks, spots and liquify points by up to
// one of its pixels (session_distort in engine/session.c)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, request } from './paste-fixture.mjs';

const ELLIPSE = { type: 'ellipse', x: 0.3, y: 0.6, rx: 0.12, ry: 0.12, angle: 0, feather: 0.5 };
const at = (p, x, y, label) => assert.ok(Math.abs(p.x - x) < 2e-4 && Math.abs(p.y - y) < 2e-4, `${label}: ${p.x}, ${p.y} against ${x}, ${y}`);

test('masks, spots and liquify points stay put on a turned photo', { timeout: 300000 }, async () => {
  await fixture(async ({ dir, images }) => {
    await request({ cmd: 'open', path: images[0].path });
    const render = (size) => request({ cmd: 'render', width: size, height: size, rgba: join(dir, 'frame') });
    const shape = async (name) => (await request({ cmd: 'masks' })).masks.find((m) => m.name === name).shapes[0];
    for (const orientation of [1, 2, 3, 4, 5, 6, 7]) {
      const o = `orientation ${orientation}`, name = `m${orientation}`;
      await request({ cmd: 'set', op: 'flip', enabled: true, params: { orientation } });
      await render(64);
      await request({ cmd: 'mask', name, shapes: [ELLIPSE] });
      at(await shape(name), 0.3, 0.6, `${o}, as drawn`);
      // a new instance builds the pipe's nodes again
      await request({ cmd: 'set', op: 'exposure', instance: name, params: { exposure: 0.5 }, mask: name });
      at(await shape(name), 0.3, 0.6, `${o}, with its first adjustment`);
      for (const size of [64, 700]) {
        await render(size);
        at(await shape(name), 0.3, 0.6, `${o}, after a ${size} px render`);
      }
      const { width: w, height: h } = await request({ cmd: 'mask_map', name, width: 96, height: 96, out: join(dir, 'map') });
      const got = readFileSync(join(dir, 'map'));
      let sum = 0, u = 0, v = 0;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const c = got[j * w + i];
        sum += c; u += c * (i + 0.5) / w; v += c * (j + 0.5) / h;
      }
      // the old error was 0.015 to 0.03 here; a point of the map is 0.01
      assert.ok(Math.abs(u / sum - 0.3) < 0.006 && Math.abs(v / sum - 0.6) < 0.006, `${o}: the mask's center is at ${u / sum}, ${v / sum}`);

      const warp = { type: 'move', node_type: 0, point: [0.35, 0.65], strength: [0.4, 0.65], radius: [0.42, 0.65],
                     ctrl1: [0.35, 0.65], ctrl2: [0.35, 0.65], control1: 0.5, control2: 0.75, warp_type: 0 };
      await render(64);
      await request({ cmd: 'spots', spots: [{ mode: 'heal', type: 'circle', x: 0.4, y: 0.3, r: 0.03, sx: 0.6, sy: 0.7, feather: 0.5, opacity: 1 }] });
      await request({ cmd: 'liquify_set', priority: 0, enabled: true, paths: [[warp]] });
      for (const size of [700, 64]) {
        await render(size);
        const { spots } = await request({ cmd: 'spots' });
        at(spots.at(-1), 0.4, 0.3, `${o}, a spot after a ${size} px render`);
        at({ x: spots.at(-1).sx, y: spots.at(-1).sy }, 0.6, 0.7, `${o}, its source`);
        const [x, y] = (await request({ cmd: 'liquify_get', priority: 0 })).paths[0][0].point;
        at({ x, y }, 0.35, 0.65, `${o}, a liquify point after a ${size} px render`);
      }
      await request({ cmd: 'liquify_set', priority: 0, enabled: false, paths: [] });
    }
  });
});
