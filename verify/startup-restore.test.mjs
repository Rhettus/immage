// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const en = JSON.parse(readFileSync(new URL('../app/src/locales/en.json', import.meta.url), 'utf8'));
const t = (key, vars) => (en[key] ?? key).replace(/\{(\w+)\}/g, (match, name) =>
  Object.hasOwn(vars ?? {}, name) ? String(vars[name]) : match);
const source = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
const start = source.indexOf('  const restoreLast = async');
const end = source.indexOf('  // the grid or the editor', start);
const { code } = transformSync('restore.ts', source.slice(start, end));
const create = new Function('env', `with (env) { ${code}; return restoreLast; }`);
const photo = { path: '/photos/a.raw', imgid: 7, version: 0 };
function fixture({ entries = [photo], fails = false, missingFolder = false, known = null, meanwhile = null } = {}) {
  const views = [], opened = [], folders = [], statuses = [], ids = [];
  let ready;
  const env = {
    autoGrid: { current: false }, currentRef: { current: null }, shownGen: { current: 0 },
    onKnown: { current: null }, openingDrawn: { current: null }, signalReady() {},
    commands: { photoId: async () => photo.imgid },
    setGrid: value => views.push(value), setStatus: value => statuses.push(value), t,
    isOpen: (entry, current) => entry.imgid === current?.imgid,
    async showFolder(dir, _again, seen) {
      folders.push(dir);
      env.shownGen.current++;
      if (missingFolder && dir === '/photos') return null;
      await null;
      meanwhile?.(env);
      // the cached listing comes first, as in showFolder
      if (known) {
        env.onKnown.current?.(known);
        await new Promise(setImmediate);
      }
      seen(entries);
      return entries;
    },
    async openFile(path, imgid, _reload, firstFrame) {
      opened.push(path);
      ids.push(imgid);
      env.currentRef.current = { path, imgid };
      ready = firstFrame;
      return !fails;
    },
  };
  const lib = { current: '/photos', folders: ['/photos'], image: photo.path, grid: false };
  return { env, views, opened, ids, folders, statuses, lib, run: create(env), frame: () => ready?.() };
}
test('startup keeps browsing until the restored photo has a frame', async () => {
  const f = fixture();
  await f.run(f.lib);
  assert.deepEqual(f.opened, [photo.path]);
  assert.deepEqual(f.views, [true]);
  f.frame();
  assert.deepEqual(f.views, [true, false]);
});
test('an open failure with current already set leaves the grid visible', async () => {
  const f = fixture({ fails: true });
  await f.run(f.lib);
  assert.ok(f.env.currentRef.current);
  assert.deepEqual(f.views, [true]);
});
test('a missing photo leaves the grid visible', async () => {
  const f = fixture({ entries: [] });
  await f.run(f.lib);
  assert.deepEqual(f.views, [true]);
  assert.deepEqual(f.opened, []);
});
test('a saved grid session does not reopen the photo', async () => {
  const f = fixture();
  await f.run({ ...f.lib, grid: true });
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.views, [true]);
});
test('a delayed startup frame cannot replace a newer folder or photo', async () => {
  for (const change of [f => f.env.shownGen.current++, f => { f.env.currentRef.current = { imgid: 99 }; }]) {
    const f = fixture();
    await f.run(f.lib);
    change(f);
    f.frame();
    assert.deepEqual(f.views, [true]);
  }
});
test('an unavailable folder falls back to a recent folder in grid mode', async () => {
  const f = fixture({ missingFolder: true });
  await f.run({ ...f.lib, recent: ['/recent'] });
  assert.deepEqual(f.folders, ['/photos', '/recent']);
  assert.deepEqual(f.views, [true]);
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.statuses, ['could not read /photos; showing /recent']);
});
test('the cached listing opens the photo once, and its opening picture leaves the grid', async () => {
  const f = fixture({ known: [photo] });
  await f.run(f.lib);
  assert.deepEqual(f.opened, [photo.path]);
  assert.deepEqual(f.ids, [photo.imgid]);
  assert.deepEqual(f.views, [true]);
  f.env.openingDrawn.current();
  assert.deepEqual(f.views, [true, false]);
});
test('a photo from the cached listing that fails to open goes back to the grid', async () => {
  const f = fixture({ known: [photo], fails: true });
  await f.run(f.lib);
  assert.deepEqual(f.opened, [photo.path]);
  assert.deepEqual(f.views, [true, true]);
  assert.equal(f.env.openingDrawn.current, null);
});
test('the cached listing opens nothing for a saved grid, a virtual copy or a missing photo', async () => {
  const other = { ...photo, path: '/photos/b.raw' };
  for (const [known, lib] of [[[photo], { grid: true }], [[photo], { version: 1 }], [[other], {}]]) {
    const f = fixture({ known, entries: [] });
    await f.run({ ...f.lib, ...lib });
    assert.deepEqual(f.opened, []);
    assert.deepEqual(f.views, [true]);
  }
});
test('the listing of a folder picked during startup does not open the last photo', async () => {
  // showFolder drops the list of a folder left meanwhile
  const f = fixture({ known: [photo], entries: [], meanwhile: env => env.shownGen.current++ });
  await f.run(f.lib);
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.views, [true]);
  assert.equal(f.env.onKnown.current, null);
});
