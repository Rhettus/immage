// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// a new raw keeps the exposure compensation dialed in on the camera, unless
// Preferences' Undo camera exposure bias is on; edited photos keep what they
// have, and the setting goes with Exposure when copied, on a real engine
import test from 'node:test';
import assert from 'node:assert/strict';
import { batch, commands, fixture, makeClip, open, rawPhoto, restorePaste, runPaste } from './paste-fixture.mjs';
const { newPhotoDefaults, preparePastePhoto } = await import('../app/src/pasteDefaults.ts');
const { storeUndoCameraBias } = await import('../app/src/profileDefault.ts');
const { cameraBiasNoticeDone, cameraBiasNoticePending, shotBias, startCameraBiasNotice } = await import('../app/src/cameraBias.ts');
const { settings } = await import('../app/src/settings.ts');
const { isExposureStart, isModuleSetting } = await import('../app/src/manifest.ts');

const FLAG = 'compensate_exposure_bias';
const flag = async () => (await commands.getParams({ exposure: [FLAG] })).modules.exposure.params[FLAG];
const TONE = new Set(['basic:Tone', 'advanced']);
const clipOf = async (s) => makeClip(TONE, s.copyValues(), undefined, [], await s.copyAdvanced());
// a photo as the app starts it, with its first edit
const start = async (i, exposure = 0.5) => {
  let s = await open(i);
  assert.equal(s.values.exp_bias, 1, 'the engine starts a raw with the bias undone');
  await preparePastePhoto(s, newPhotoDefaults(undefined));
  s = await open(i);
  if (!s.wasEdited) throw new Error('the defaults were not saved');
  s.setMany([['exposure', exposure]]); await s.settled();
  return s;
};

test('a new raw keeps the camera exposure bias unless Preferences undoes it', { timeout: 120000 }, async () => fixture(async ({ dir, images }) => {
  let s = await start(await rawPhoto(dir, 'kept.dng'));
  assert.equal(s.values.exp_bias, 0);
  assert.equal(await flag(), 0);

  // Reset all, as App.tsx does it, keeps it, and so does the undo after it
  const before = { ...s.values };
  s.resetModules();
  s.setMany(Object.entries(s.neutral).filter(([id]) => !isModuleSetting(id) && !isExposureStart(id) && id !== 'orient'));
  await s.settled();
  assert.equal(s.values.exposure, 0);
  assert.equal(await flag(), 0, 'Reset all');
  s.setMany(Object.entries(before)); await s.settled();
  assert.equal(await flag(), 0, 'undone');
  // the Advanced card turns it back on for this photo
  s.setFields('exposure', 0, { [FLAG]: 1 }); await s.settled();
  assert.equal(s.values.exp_bias, 1);
  s.setMany([['exposure', 0.8]]); await s.settled();
  assert.equal(await flag(), 1, 'a slider leaves it on');
  await s.close();

  try {
    storeUndoCameraBias(true);
    s = await start(await rawPhoto(dir, 'undone.dng'));
    assert.equal(await flag(), 1);
    await s.close();
  } finally { storeUndoCameraBias(false); }

  // a JPEG has no bias to undo
  s = await open(images[0]);
  assert.equal(s.values.exp_bias, 0);
  await s.close();
}));

test('a photo edited before keeps its bias setting', { timeout: 120000 }, async () => fixture(async ({ dir }) => {
  const old = await rawPhoto(dir, 'old.dng');
  let s = await open(old);
  s.endBaseline(); s.setMany([['exposure', 0.3]]); await s.close();
  s = await open(old);
  assert.equal(s.wasEdited, true);
  await preparePastePhoto(s, newPhotoDefaults(undefined));
  s.setMany([['exposure', 0.4]]); await s.settled();
  assert.equal(await flag(), 1);
  await s.close();
}));

test('copying Exposure carries the bias setting between raws only', { timeout: 120000 }, async () => fixture(async ({ dir, images }) => {
  const kept = await rawPhoto(dir, 'kept.dng'), old = await rawPhoto(dir, 'old.dng');
  let s = await start(kept);
  const fromKept = await clipOf(s);
  await s.close();
  s = await open(old); s.endBaseline(); s.setMany([['exposure', 0.3]]); await s.settled();
  const fromOld = await clipOf(s);
  await s.close();
  s = await open(images[1]);
  const fromJpeg = await clipOf(s);
  await s.close();
  assert.equal('exp_bias' in fromJpeg.values, false);

  const paste = async (target, clip, want, was, label) => {
    const r = await runPaste([target], clip, () => {}, () => {});
    assert.equal(r.error, null, label);
    let p = await open(target);
    assert.equal(await flag(), want, label);
    await p.close(); await commands.closeImage();
    await restorePaste(r.token, 'undo');
    p = await open(target);
    assert.equal(await flag(), was, `${label}, undone`);
    await p.close(); await commands.closeImage();
    await batch('release', r.token, null);
  };
  await paste(old, fromKept, 0, 1, 'kept onto undone');
  await paste(kept, fromOld, 1, 0, 'undone onto kept');
  await paste(images[2], fromOld, 0, 0, 'a raw onto a JPEG');
  await paste(old, fromJpeg, 1, 1, 'a JPEG onto a raw');
  await paste(kept, fromJpeg, 0, 0, 'a JPEG onto a new raw');
}));

test('the notice is owed once, to a profile from an earlier version', () => {
  const KEY = 'immage.cameraBiasNotice', TOUR = 'immage.tour.done';
  settings.remove(KEY); settings.remove(TOUR);
  startCameraBiasNotice();
  assert.equal(cameraBiasNoticePending(), false, 'new to Immage');
  settings.set(TOUR, '1'); startCameraBiasNotice();
  assert.equal(cameraBiasNoticePending(), false, 'and still not after the quick start guide');
  settings.remove(KEY);
  startCameraBiasNotice();
  assert.equal(cameraBiasNoticePending(), true, 'used before');
  startCameraBiasNotice();
  assert.equal(cameraBiasNoticePending(), true, 'owed until it is answered');
  cameraBiasNoticeDone(); startCameraBiasNotice();
  assert.equal(cameraBiasNoticePending(), false, 'answered');
  assert.deepEqual([-1, 0.33, 0, undefined, NaN, -3.4e38].map(shotBias), [-1, 0.33, 0, 0, 0, 0]);
});
