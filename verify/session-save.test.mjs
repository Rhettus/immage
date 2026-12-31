// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// An edit is either in the sidecar or still marked unsaved: a save that fails
// is tried again on close, a save under way is waited for, and an engine error
// ends the wait. The page's Session under Node on a real engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, Session, commands, request, root, view } from './paste-fixture.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// a promise's outcome, or "hangs" when it does not settle
const outcome = (p, ms = 8000) => Promise.race([p.then(() => 'done', (e) => String(e)), wait(ms).then(() => 'hangs')]);
const exposure = (path) => /operation="exposure"[^>]*?params="([^"]+)"/s.exec(readFileSync(path + '.xmp', 'utf8'))?.[1];
const cropOn = (path) => /operation="crop"\s+[^>]*?enabled="(\d)"|enabled="(\d)"[^>]*?operation="crop"/s.exec(readFileSync(path + '.xmp', 'utf8'));

// `commands[name]` replaced until `restore()`
function stub(name, fn) {
  const real = commands[name];
  commands[name] = (...a) => fn(real, ...a);
  return () => { commands[name] = real; };
}
async function live(image) {
  const errors = [], saveErrors = [];
  const s = await Session.open(image.path, image.imgid, view, () => {}, (e) => errors.push(String(e)), false);
  s.onSaveError = (e) => saveErrors.push(e);
  s.endBaseline();
  await s.settled();
  return { s, errors, saveErrors };
}

test('saving', { timeout: 300000 }, async (t) => {
  await fixture(async ({ dir, images }) => {
    const [, a, b] = images;

    await t.test('a failed autosave is tried again on close', async () => {
      const { s, saveErrors } = await live(a);
      const before = exposure(a.path);
      let failed = 0;
      const restore = stub('save', (real) => failed++ ? real() : Promise.reject('error: disk full'));
      try {
        s.setMany([['exposure', -2.25]]);
        await s.settled(); await wait(900);
        assert.deepEqual(saveErrors, ['error: disk full']);
        assert.equal(exposure(a.path), before);
        assert.ok(s.frames.size > 0 && s.framesBytes > 0);
        await s.close();
      } finally { restore(); }
      assert.notEqual(exposure(a.path), before);
      // the page may keep the closed session, but not its frames
      assert.deepEqual([s.frames.size, s.current.size, s.framesBytes, s.copy, s.putAside], [0, 0, 0, null, null]);
    });

    await t.test('a close that cannot save fails, and the photo can still be saved', async () => {
      const { s } = await live(a);
      const before = exposure(a.path);
      s.setMany([['exposure', 1.75]]);
      const restore = stub('save', () => Promise.reject('error: disk full'));
      try { assert.match(await outcome(s.close()), /disk full/); assert.match(await outcome(s.close()), /disk full/); }
      finally { restore(); }
      assert.equal(s.closing, false);
      await s.close();
      assert.notEqual(exposure(a.path), before);
    });

    await t.test('close waits for a save under way', async () => {
      const { s } = await live(a);
      let ended = false;
      const restore = stub('save', async (real) => { await wait(700); const r = await real(); ended = true; return r; });
      try {
        s.setMany([['exposure', 0.35]]);
        await s.settled(); await wait(750); // the autosave has begun
        await s.close();
        assert.equal(ended, true);
      } finally { restore(); }
    });

    await t.test('an edit made while a save runs is saved too', async () => {
      const { s } = await live(a);
      s.setMany([['exposure', 0.6]]);
      let calls = 0;
      const restore = stub('save', async (real) => {
        const r = await real();
        if (!calls++) { s.setMany([['exposure', -1.1]]); await wait(300); }
        return r;
      });
      // a close refuses edits; flush leaves the photo in use
      try { await s.flush(); } finally { restore(); }
      assert.equal(calls, 2);
      await s.close();
      const again = await live(a);
      assert.ok(Math.abs(again.s.values.exposure + 1.1) < 0.01, String(again.s.values.exposure));
      await again.s.close();
    });

    await t.test('an engine error with edits queued ends the wait', async () => {
      const { s } = await live(b);
      const restore = stub('spots', () => Promise.reject('error: no such spot'));
      try {
        s.setSpots([{ type: 'circle', x: .5, y: .5, r: .1, sx: .3, sy: .3, feather: .5, opacity: 100, mode: 'heal' }]);
        assert.notEqual(await outcome(s.settled()), 'hangs');
      } finally { restore(); }
      const undo = stub('instances', () => Promise.reject('error: engine trouble'));
      try {
        s.instanceAction({ action: 'new', op: 'exposure', priority: 0 });
        assert.notEqual(await outcome(s.settled()), 'hangs');
      } finally { undo(); }
      s.abandon();
      await request({ cmd: 'close' });
    });

    await t.test('a crop switched off to look at the photo is saved on', async () => {
      const { s } = await live(b);
      s.setMany([['crop_l', .1], ['crop_r', .9]]);
      await s.settled();
      s.bypass('crop', true);
      await s.settled();
      await s.close();
      const m = cropOn(b.path);
      assert.equal(m?.[1] ?? m?.[2], '1');
    });

    await t.test('a new photo in a folder that cannot be written still takes edits', async () => {
      const path = join(dir, 'new.jpg');
      copyFileSync(join(root, 'app/sample/stairs-to-mountain.jpg'), path);
      const { imgid } = await request({ cmd: 'open', path });
      const errors = [], saveErrors = [];
      const s = await Session.open(path, imgid, view, () => {}, (e) => errors.push(String(e)), false);
      s.onSaveError = (e) => saveErrors.push(e);
      await s.settled();
      const { chmodSync } = await import('node:fs');
      s.setMany([['exposure', .2]]); // a New Photos default
      await s.settled();
      chmodSync(dir, 0o555);
      try {
        s.endBaseline();
        s.setMany([['exposure', 1]]);
        assert.equal(await outcome(s.settled()), 'done');
        assert.deepEqual(errors, []);
        assert.ok(Math.abs((await commands.getParams({ exposure: ['exposure'] })).modules.exposure.params.exposure - 1) < .01);
        assert.equal(await outcome(s.close()) === 'done', false);
      } finally { chmodSync(dir, 0o755); }
      await s.close();
      assert.ok(existsSync(path + '.xmp'));
    });

    await t.test('flush saves and leaves the photo open', async () => {
      const { s } = await live(a);
      const before = exposure(a.path);
      s.setMany([['exposure', 2.2]]);
      await s.flush();
      assert.notEqual(exposure(a.path), before);
      assert.equal(s.closing, false);
      s.setMany([['exposure', 0]]);
      await s.close();
    });
  });
});
