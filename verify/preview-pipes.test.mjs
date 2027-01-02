// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// A mask's map is drawn on the full raw's preview pipe, whatever pipe the last preview used (engine/session.c,
// _small_serves): straight after the photo opens, and after a small tile of a large RAW, made from its reduced copy.
// The pad's turn before the first sharp frame is offered only to a photo with such a copy (Session.padTurn).
// PREVIEW_RAW=<a RAW of 6144 px or more> adds that case, and a smaller RAW the one without; the repository has neither.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Session, startEngine, stopEngine, request, root, commands } from './paste-fixture.mjs';

const view = () => ({ width: 480, height: 480 });
const gradient = { type: 'gradient', x: 0.5, y: 0.5, angle: 0, width: 0.3 };
const covered = async () => {
  const px = new Uint8Array(await commands.maskMap('Subject', null, 240, 240, null, null));
  let n = 0;
  for (const v of px) if (v > 127) n++;
  return n;
};

for (const source of [join(root, 'app/sample/stairs-to-mountain.jpg'), process.env.PREVIEW_RAW].filter(Boolean))
  test(`a new mask's map, before and after a preview: ${extname(source)}`, { timeout: 120_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'immage-pipes-'));
    startEngine(process.env.IMMAGE_TEST_ENGINE || join(root, 'build/bin/darktable-engine'), join(dir, 'runtime'));
    try {
      const path = join(dir, `a${extname(source)}`);
      copyFileSync(source, path);
      const errors = [];
      const opened = await request({ cmd: 'open', path });
      assert.equal(opened.reduced, opened.raw && opened.sensor !== 'mono' && Math.max(opened.sensor_width, opened.sensor_height) >= 6144);
      let offered = false;
      const s = await Session.open(path, opened.imgid, view, () => {}, (e) => errors.push(e), false, null, false,
                                   () => { offered = true; return false; });
      await s.settled();
      assert.equal(offered, opened.reduced, "the pad's turn");
      // no adjustment yet: the map turns on a module of its own for the time it is made
      s.addMask('Subject', [gradient]);
      await s.settled();
      const first = await covered();
      assert.ok(first > 0, 'straight after the photo opens');
      const tile = await s.preview(160, { look_x: 100, look_y: 0 });
      assert.equal(Math.max(tile.width, tile.height), 160);
      assert.equal(await covered(), first, 'after a preview');
      await s.close();
      assert.deepEqual(errors, []);
    } finally { await stopEngine(); rmSync(dir, { recursive: true, force: true }); }
  });
