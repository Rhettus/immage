// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// a photo opened and left without an edit still opens as new, on a real engine (#167)
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { Session, fixture, rawPhoto, request, root, view, TM_AGX, TM_SIGMOID } from './paste-fixture.mjs';

const open = async (i, background = false, editOnly = null) => {
  let failure;
  const s = await Session.open(i.path, i.imgid, view, () => {}, (e) => { failure = e; }, background, editOnly);
  await s.settled();
  assert.equal(failure, undefined);
  return s;
};
// as App.tsx starts a new raw
const defaults = async (s) => {
  s.setMany([['tm_mode', TM_AGX], ['lens_profile', 1], ['lens_ca', 1]]);
  await s.settled();
};

test('new-photo defaults apply until the first edit or a saved baseline', async () => {
  await fixture(async ({ dir }) => {
    // rawPhoto() has opened it once already, which writes the automatic history
    const raw = await rawPhoto(dir, 'new.dng');
    const jpeg = { path: join(dir, 'new.jpg') };
    copyFileSync(join(root, 'app/sample/stairs-to-mountain.jpg'), jpeg.path);
    jpeg.imgid = (await request({ cmd: 'open', path: jpeg.path })).imgid;

    for (let n = 0; n < 3; n++) {
      const s = await open(raw);
      assert.equal(s.wasEdited, false, `RAW is new on open ${n + 2}`);
      assert.equal(s.values.tm_mode, TM_SIGMOID, 'and none of the last visit is stored');
      await defaults(s);
      await s.close();
      const j = await open(jpeg);
      assert.equal(j.wasEdited, false, `JPEG is new on open ${n + 2}`);
      await j.close();
    }
    // a batch's edit-only open must not take it for an edited photo
    const batch = await open(raw, true, 'any');
    assert.equal(batch.wasEdited, false);
    assert.equal(batch.pipeless, false);
    await batch.close();

    // a saved baseline (Edit In's return, a paste undone) is kept as it is
    let s = await open(raw);
    await defaults(s); s.commitBaseline(); await s.close();
    s = await open(raw);
    assert.equal(s.wasEdited, true);
    assert.equal(s.values.lens_profile, 1);
    await s.close();
    let j = await open(jpeg);
    j.set('vibrance', 20); await j.settled(); j.commitBaseline(); await j.close();
    j = await open(jpeg);
    assert.equal(j.wasEdited, true);
    assert.equal(j.values.vibrance, 20);
    await j.close();

    // and so is an edit, a small one and one that only turns a default off
    for (const [name, change] of [['exposure', ['exposure', 0.5]], ['no-tone', ['tm_mode', 2]]]) {
      const p = await rawPhoto(dir, `${name}.dng`);
      s = await open(p);
      s.endBaseline(); s.set(...change); await s.close();
      s = await open(p);
      assert.equal(s.wasEdited, true, name);
      assert.equal(s.values[change[0]], change[1]);
      await s.close();
    }
  });
});
