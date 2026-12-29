// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Delete Rejected keeps a file with a virtual copy that is not rejected, on a
// real engine. trash_files itself is tested in library_cmds.rs; here: the
// page's choice, and the engine reply both rely on
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
registerHooks({
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    return { format: 'module', source: transformSync(path, readFileSync(path, 'utf8')).code, shortCircuit: true };
  },
});
const { splitKept } = await import('../app/src/trashPlan.ts');
const { startEngine, stopEngine, request, invoke } = await import('./shim.mjs');
const engine = process.env.IMMAGE_TEST_ENGINE || join(root, 'build/bin/darktable-engine');

test('a rejected original with a kept virtual copy is kept', () => {
  const v = (imgid, version, rejected) =>
    ({ imgid, version, rejected, copy: version > 0, path: '/p/a.raw', filename: 'a.raw' });
  const original = v(1, 0, true), kept = v(2, 1, false), rejected = v(3, 2, true);
  const all = [original, kept, rejected];
  assert.deepEqual(splitKept([original, rejected], all),
    { go: [rejected], kept: [{ filename: 'a.raw', versions: [1] }] });
  assert.deepEqual(splitKept([original], [original, rejected]), { go: [original], kept: [] });
});

test('the file and the kept copy survive; rejecting the copy too deletes them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'immage-rejected-'));
  const path = join(dir, 'a.jpg');
  copyFileSync(join(root, 'app/sample/stairs-to-mountain.jpg'), path);
  startEngine(engine, join(dir, 'runtime'), null);
  try {
    const list = async () => (await request({ cmd: 'import', files: [path] })).images;
    const [original] = await list();
    const { image: copy } = await request({ cmd: 'copy', imgid: original.imgid });
    await request({ cmd: 'meta_set', imgid: original.imgid, rejected: true });
    assert.deepEqual((await list()).map((i) => [i.imgid, i.rejected]),
      [[original.imgid, true], [copy.imgid, false]], 'import lists every version and its rejection');

    let reply = await invoke('trash_files', { imgids: [original.imgid] });
    assert.deepEqual(reply, { gone: [], kept: [{ filename: 'a.jpg', versions: [1] }] });
    for (const file of [path, `${path}.xmp`, join(dir, 'a_01.jpg.xmp')]) assert.ok(existsSync(file), file);
    assert.equal((await list()).length, 2);

    await request({ cmd: 'meta_set', imgid: copy.imgid, rejected: true });
    reply = await invoke('trash_files', { imgids: [original.imgid] });
    assert.deepEqual(reply, { gone: [path], kept: [] });
    for (const file of [path, `${path}.xmp`, join(dir, 'a_01.jpg.xmp')]) assert.ok(!existsSync(file), file);
  } finally {
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});
