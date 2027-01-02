// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Profile > Match Camera on a real engine: a synthetic raw and a JPEG beside
// it. the sliders stay put, the photo keeps the match through a reopen, undo
// and other profiles, and a paste fits each photo to its own JPEG
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { AGX_FIELDS, commands, fixture, makeClip, open, profileSelection, rawPhoto, request, restorePaste, runPaste, TM_AGX, root } from './paste-fixture.mjs';
const { CAMERA_IDS, PROFILE_MATCH, AGX_PROFILES } = await import('../app/src/manifest.ts');
const { sendAtOnce } = await import('./shim.mjs');
const { newPhotoDefaults, preparePastePhoto } = await import('../app/src/pasteDefaults.ts');

const SLIDERS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'saturation'];
const PROFILE = new Set(['basic:Profile']);
// the raw's own scene as a camera would write it; `look` is ImageMagick's
const jpegBeside = (raw, look, model = 'Known hot sensor sites') => {
  const path = raw.replace(/\.dng$/, '.JPG');
  execFileSync('magick', [join(root, 'app/sample/stairs-to-mountain.jpg'), '-strip', '-resize', '1024x576!', ...look, '-quality', '95', path]);
  execFileSync('exiv2', ['-M', `set Exif.Image.Model ${model}`, path]);
  return path;
};
const WARM = ['-modulate', '100,135', '-sigmoidal-contrast', '3,50%'], FLAT = ['-modulate', '105,60'], GRAY = ['-colorspace', 'Gray', '-colorspace', 'sRGB', '-type', 'TrueColor'];
const agx = async () => (await commands.getParams({ agx: AGX_FIELDS })).modules.agx.params;
const near = (a, b, what, by = 2e-3) => { for (const f of AGX_FIELDS) assert.ok(Math.abs(a[f] - b[f]) <= by, `${what}: ${f} ${a[f]} is not ${b[f]}`); };
const reopen = async (s, i) => { await s.close(); return open(i); };
const match = async (s) => { s.setMany(Object.entries(await s.matchCamera())); await s.settled(); };
const shot = async (dir, name, look) => { const i = await rawPhoto(dir, `${name}.dng`); if (look) jpegBeside(i.path, look); return i; };
const start = async (i) => { const s = await open(i); s.setMany([['tm_mode', TM_AGX]]); await s.settled(); return s; };

test('Match Camera fits AgX to the JPEG beside a raw and leaves the sliders alone', { timeout: 300000 }, async () => fixture(async ({ dir, images }) => {
  const warm = await shot(dir, 'warm', WARM);
  let s = await start(warm);
  const before = { ...s.values }, plain = await agx();
  const exposure = Object.fromEntries(['exposure', 'black'].map((f) => [f, 0]));
  const reply = await request({ cmd: 'match_camera', imgid: warm.imgid, fields: AGX_FIELDS, exposure });
  assert.equal(reply.source, 'jpeg');
  assert.equal(reply.gray, false);
  assert.ok(reply.after < reply.before / 2, `closer to the JPEG: ${reply.before} to ${reply.after}`);

  await match(s);
  const fitted = await agx(), values = { ...s.values };
  assert.equal(values.profile, PROFILE_MATCH);
  for (const id of SLIDERS) assert.equal(values[id], before[id], id);
  assert.ok(AGX_FIELDS.some((f) => Math.abs(fitted[f] - plain[f]) > 0.01));
  assert.ok(!(await commands.instances()).some((i) => i.op === 'agx' && i.name === 'match' && !i.owner), 'its record is no module of the user’s');

  s = await reopen(s, warm);
  assert.equal(s.values.profile, PROFILE_MATCH, 'recognized after a reopen');
  for (const id of [...SLIDERS, 'agx_black', 'agx_white']) assert.ok(Math.abs(s.values[id] - values[id]) < 0.006, `${id} after a reopen`);
  near(await agx(), fitted, 'reopened');

  // a slider moves from the match and back
  s.setMany([['contrast', 30], ['saturation', 20]]); await s.settled();
  assert.ok(Math.abs((await agx()).look_saturation - fitted.look_saturation) > 0.01);
  s = await reopen(s, warm);
  assert.deepEqual([s.values.profile, s.values.contrast, s.values.saturation], [PROFILE_MATCH, 30, 20]);
  s.setMany([['contrast', 0], ['saturation', 0]]); await s.settled();
  near(await agx(), fitted, 'sliders back at 0');

  // another profile, then back: the photo still holds its match
  s.setMany([['exposure', 0.4], ...Object.entries(profileSelection(AGX_PROFILES[1].value))]); await s.settled();
  assert.equal(s.values.exposure, 0.4);
  s = await reopen(s, warm);
  assert.equal(s.values.profile, AGX_PROFILES[1].value);
  await match(s);
  near(await agx(), fitted, 'picked again');
  // undo, as App.tsx does it: the values from before
  s.setMany(Object.entries(before)); await s.settled();
  near(await agx(), plain, 'undone');
  assert.ok(CAMERA_IDS.every((id) => s.values[id] === 0));
  s = await reopen(s, warm);
  assert.notEqual(s.values.profile, PROFILE_MATCH);
  await s.close();
  assert.deepEqual(readdirSync(dir).filter((f) => /^warm.*xmp$/i.test(f)), ['warm.dng.xmp'], 'the fit leaves no sidecar of its own');

  // an edit that stops the base stops the fit too, which is then asked for again; one left is not
  {
    s = await start(warm);
    const { matchCamera } = commands;
    let asked = 0;
    try {
      commands.matchCamera = (...args) => ++asked === 1 ? Promise.reject(new Error('canceled')) : matchCamera(...args);
      assert.equal((await s.matchCamera()).profile, PROFILE_MATCH);
      assert.equal(asked, 2);
      commands.matchCamera = () => { asked++; return new Promise((_, no) => setTimeout(() => no(new Error('canceled')), 50)); };
      const left = assert.rejects(s.matchCamera(), /canceled/);
      while (asked < 3) await new Promise((r) => setTimeout(r, 1));
      await s.close();
      await left;
      assert.equal(asked, 3);
    } finally { commands.matchCamera = matchCamera; }
  }

  // left while it waits for a render, or held by a switch: it is never sent. an edit goes before it
  for (const leave of [(p) => p.close(), async (p) => p.stopMatch()]) {
    s = await start(warm);
    const { matchCamera, cancelBase } = commands;
    let asked = 0, stopped = 0, stop;
    try {
      commands.matchCamera = () => { asked++; return new Promise((_, no) => { stop = () => no(new Error('canceled')); }); };
      s.setMany([['contrast', 5]]);
      const left = assert.rejects(s.matchCamera(), /canceled/);
      await leave(s);
      await left;
      assert.equal(asked, 0, 'no fit for a photo being left');
      if (s.left) continue;
      commands.cancelBase = async () => { stopped++; stop?.(); return cancelBase(); };
      await s.settled();
      const again = s.matchCamera();
      while (!asked) await new Promise((r) => setTimeout(r, 1));
      commands.matchCamera = (...args) => { asked++; return matchCamera(...args); };
      s.setMany([['contrast', 9]]);
      assert.equal((await again).profile, PROFILE_MATCH);
      assert.ok(stopped >= 1, 'the edit stopped the fit');
      assert.equal(asked, 2, 'asked once more after it');
      assert.equal(s.values.contrast, 9);
      await s.close();
    } finally { Object.assign(commands, { matchCamera, cancelBase }); }
  }

  // the exposure Preferences starts the photo with is part of what is matched
  {
    s = await start(warm);
    const { matchCamera } = commands, sent = [];
    try {
      commands.matchCamera = (imgid, path, exposure, ...rest) => { sent.push([path, exposure.exposure]); return matchCamera(imgid, path, exposure, ...rest); };
      await s.matchCamera();
      s.setMany([['exp_comp', 0.5]]);
      await s.matchCamera();
    } finally { commands.matchCamera = matchCamera; }
    assert.equal(sent[0][0], warm.path);
    assert.ok(Math.abs(sent[1][1] - sent[0][1] - 0.5) < 1e-6, JSON.stringify(sent));
    s.setMany([['exp_comp', 0]]); await s.settled(); await s.close();
  }

  // leaving the photo stops the fit, by the number its request had (Session.closeNow)
  s = await start(warm);
  const left = request({ cmd: 'match_camera', imgid: warm.imgid, fields: AGX_FIELDS, exposure, id: 7 });
  await new Promise((r) => setTimeout(r, 40));
  sendAtOnce({ cmd: 'cancel_base', id: 7 });
  await assert.rejects(left, /canceled/);
  await assert.rejects(request({ cmd: 'match_camera', imgid: warm.imgid, fields: AGX_FIELDS, exposure, id: 6 }), /canceled/, 'stopped before it began');
  assert.ok((await request({ cmd: 'match_camera', imgid: warm.imgid, fields: AGX_FIELDS, exposure, id: 8 })).after, 'the next one runs');
  await s.close();

  // a JPEG of another camera, or none, is refused, and a JPEG photo has none to match
  for (const [name, model] of [['other', 'Another camera'], ['none', null]]) {
    const i = await shot(dir, name);
    if (model) jpegBeside(i.path, WARM, model);
    s = await start(i);
    await assert.rejects(s.matchCamera(), /no camera JPEG/, name);
    await s.close();
  }
  s = await open(images[0]);
  await assert.rejects(s.matchCamera(), /no camera JPEG/);
  await s.close();
}));

test('a gray JPEG makes the photo black and white', { timeout: 300000 }, async () => fixture(async ({ dir }) => {
  const i = await shot(dir, 'gray', GRAY);
  let s = await start(i);
  await match(s);
  assert.equal(s.values.bw_mode, 1);
  assert.equal(s.values.saturation, 0);
  assert.ok((await agx()).look_saturation > 0.1, 'color comes back with Treatment');
  s = await reopen(s, i);
  assert.deepEqual([s.values.profile, s.values.bw_mode], [PROFILE_MATCH, 1]);
  await s.close();
}));

test('a paste keeps the Treatment that was copied, and the photo’s own without one', { timeout: 300000 }, async () => fixture(async ({ dir }) => {
  const [one, two, three] = [await shot(dir, 'g1', GRAY), await shot(dir, 'g2', GRAY), await shot(dir, 'g3', GRAY)];
  let s = await start(one);
  await match(s);
  s.setMany([['bw_mode', 0]]); await s.settled();
  const clip = async (groups) => makeClip(new Set(groups), s.copyValues(), undefined, [], undefined, undefined, await s.copyAgx());
  const both = await clip(['basic:Profile', 'basic:Treatment']), profile = await clip(['basic:Profile']);
  assert.equal(both.values.bw_mode, 0);
  await s.close();
  for (const [target, c, bw] of [[two, both, 0], [three, profile, 1]]) {
    assert.equal((await runPaste([target], c, () => {}, () => {})).error, null);
    s = await open(target);
    assert.deepEqual([s.values.profile, s.values.bw_mode], [PROFILE_MATCH, bw]);
    await s.close();
  }
}));

// edits on top of the match that its profile does not say: they go along, on each photo's own fit
test('a paste carries what was changed on top of the match', { timeout: 300000 }, async () => fixture(async ({ dir }) => {
  const source = await shot(dir, 's', WARM), plain = await shot(dir, 'p', FLAT);
  let s = await start(source);
  await match(s);
  const fitted = await agx();
  await s.close();
  s = await start(plain);
  await match(s);
  const own = await agx();
  await s.close();
  const paste = async (name, edit) => {
    const target = await shot(dir, name, FLAT);
    s = await open(source);
    await edit(); await s.settled();
    const clip = makeClip(new Set(['basic:Profile', 'basic:Tone']), s.copyValues(), undefined, [], undefined, undefined, await s.copyAgx());
    assert.equal(clip.values.profile, PROFILE_MATCH, name);
    await s.close();
    assert.equal((await runPaste([target], clip, () => {}, () => {})).error, null);
    s = await open(target);
    const params = await agx(), values = { ...s.values };
    await s.close();
    return { params, values, clip };
  };
  // Black and White Relative Exposure, as the AgX card sets them
  const range = { range_black_relative_ev: fitted.range_black_relative_ev - 1, range_white_relative_ev: fitted.range_white_relative_ev + 0.5 };
  let got = await paste('range', async () => s.setFields('agx', 0, range));
  assert.deepEqual(got.clip.agxRange.map((ev) => Math.round(ev * 100) / 100), [-1, 0.5]);
  assert.ok(Math.abs(got.params.range_black_relative_ev - own.range_black_relative_ev + 1) < 0.02, JSON.stringify(got.params));
  assert.ok(Math.abs(got.params.range_white_relative_ev - own.range_white_relative_ev - 0.5) < 0.02);
  assert.equal(got.values.profile, PROFILE_MATCH);
  // back, then one setting no slider has, beside a slider's own
  s = await open(source);
  s.setFields('agx', 0, { range_black_relative_ev: fitted.range_black_relative_ev, range_white_relative_ev: fitted.range_white_relative_ev, curve_pivot_x: fitted.curve_pivot_x });
  await s.settled(); await s.close();
  const toe = fitted.curve_toe_power + 0.7;
  got = await paste('toe', async () => { s.setMany([['contrast', 30]]); await s.settled(); s.setFields('agx', 0, { curve_toe_power: toe }); });
  assert.deepEqual(Object.keys(got.clip.agx), ['curve_toe_power']);
  assert.equal(got.clip.values.contrast, 30, 'the slider is the user’s, not the fit’s distance from AgX Default');
  assert.ok(Math.abs(got.params.curve_toe_power - toe) < 1e-3);
  const same = AGX_FIELDS.filter((f) => !['curve_toe_power', 'curve_contrast_around_pivot'].includes(f));
  for (const f of same) assert.ok(Math.abs(got.params[f] - own[f]) < 0.01, `${f}: its own fit`);
  assert.ok(got.params.curve_contrast_around_pivot > own.curve_contrast_around_pivot + 0.05);
  // a change too small for a slider's step, of a setting that has none
  const red = fitted.red_rotation + 0.0035;
  got = await paste('small', async () => s.setFields('agx', 0, { curve_toe_power: fitted.curve_toe_power, red_rotation: red }));
  assert.deepEqual(Object.keys(got.clip.agx), ['red_rotation']);
  assert.ok(Math.abs(got.params.red_rotation - red) < 1e-4);
}));

test('a paste fits each photo to its own JPEG', { timeout: 300000 }, async () => fixture(async ({ dir }) => {
  const [warm, flat, none] = [await shot(dir, 'a', WARM), await shot(dir, 'b', FLAT), await shot(dir, 'c')];
  let s = await start(warm);
  await match(s);
  const source = await agx();
  const clip = makeClip(PROFILE, s.copyValues(), undefined, [], await s.copyAdvanced());
  assert.equal(clip.values.profile, PROFILE_MATCH);
  assert.ok(!CAMERA_IDS.some((id) => id in clip.values), 'the fit stays with its photo');
  await s.close();
  // both targets hold AgX settings Basic has no control for
  const held = {};
  for (const i of [flat, none]) {
    s = await start(i);
    s.setFields('agx', 0, { curve_pivot_x: 0.2, look_lift: 0.05 }); await s.settled();
    held[i.path] = (await commands.getParams({ agx: AGX_FIELDS })).modules.agx.params;
    await s.close();
  }
  const done = await runPaste([flat, none], clip, () => {}, () => {}, (p, path) => preparePastePhoto(p, newPhotoDefaults(undefined), path));
  s = await open(flat);
  assert.equal(s.values.profile, PROFILE_MATCH);
  const own = await agx();
  assert.ok(AGX_FIELDS.some((f) => Math.abs(own[f] - source[f]) > 0.02), 'its own fit, not the source’s');
  await s.close();
  s = await open(none);
  assert.notEqual(s.values.profile, PROFILE_MATCH);
  near(await agx(), held[none.path], 'without a JPEG the photo keeps its profile');
  await s.close();
  assert.equal(done.error, null);
  assert.equal(done.unmatched, 1, 'the paste says how many had none');
  await restorePaste(done.token, 'undo');
  s = await open(flat);
  near((await commands.getParams({ agx: AGX_FIELDS })).modules.agx.params, held[flat.path], 'undone');
  await s.close();
}));

test('a new photo passed by is not fitted, and one seen before is not fitted again', { timeout: 300000 }, async () => fixture(async ({ dir }) => {
  const i = await shot(dir, 'seen', WARM), other = await shot(dir, 'differs');
  // a picture of something else
  execFileSync('magick', ['-size', '1024x576', 'plasma:red-blue', '-seed', '4', '-quality', '95', join(dir, 'differs.JPG')]);
  execFileSync('exiv2', ['-M', 'set Exif.Image.Model Known hot sensor sites', join(dir, 'differs.JPG')]);
  const { matchCamera } = commands;
  let asked = 0;
  try {
    commands.matchCamera = (...args) => { asked++; return matchCamera(...args); };
    let s = await start(i);
    const passed = assert.rejects(s.matchCamera(() => true), /canceled/);
    await new Promise((r) => setTimeout(r, 150));
    await s.close();
    await passed;
    assert.equal(asked, 0);
    s = await start(i);
    let wanted = true;
    const dropped = assert.rejects(s.matchCamera(() => wanted), /canceled/);
    wanted = false;
    await dropped;
    assert.equal(asked, 0, 'another look was picked before it began');
    const look = await s.matchCamera(() => true);
    await s.close();
    s = await start(i);
    assert.deepEqual(await s.matchCamera(() => true), look);
    assert.equal(asked, 1);
    await s.matchCamera();
    assert.equal(asked, 2, 'a match the user picks is made anew');
    await s.close();
    for (let visit = 0; visit < 2; visit++) {
      s = await start(other);
      await assert.rejects(s.matchCamera(() => true), /does not match/);
      await s.close();
    }
    assert.equal(asked, 3);
    // another JPEG in its place
    utimesSync(join(dir, 'differs.JPG'), new Date(), new Date(Date.now() + 5000));
    s = await start(other);
    await assert.rejects(s.matchCamera(() => true), /does not match/);
    await s.close();
    assert.equal(asked, 4, 'a changed JPEG is matched anew');
  } finally { commands.matchCamera = matchCamera; }
}));

test('new raws can start with it', { timeout: 300000 }, async () => fixture(async ({ dir }) => {
  const defaults = { ...newPhotoDefaults(undefined), profile: PROFILE_MATCH };
  // Auto keeps the match's range, and leaves the photo about as bright as Auto does without it
  const lit = {};
  for (const [name, profile] of [['auto-match', PROFILE_MATCH], ['auto-plain', 0]]) {
    const i = await shot(dir, name, WARM);
    let s = await open(i);
    await preparePastePhoto(s, { ...defaults, profile, auto: true }, i.path);
    s = await open(i);
    assert.equal(s.values.profile, profile);
    if (profile) {
      const black = s.values.cam_range_black_relative_ev, white = s.values.cam_range_white_relative_ev;
      assert.ok(Math.abs(s.values.agx_black - black) < 0.02 && Math.abs(s.values.agx_white - white) < 0.02, 'Auto keeps the range');
    }
    const { pixels } = await s.preview(256, {});
    lit[name] = pixels.reduce((sum, v, k) => sum + (k % 4 === 3 ? 0 : v), 0) / (pixels.length * 0.75);
    await s.close();
  }
  assert.ok(Math.abs(lit['auto-match'] - lit['auto-plain']) < 40, JSON.stringify(lit));
  for (const [i, profile] of [[await shot(dir, 'new', WARM), PROFILE_MATCH], [await shot(dir, 'bare'), 0]]) {
    let s = await open(i);
    await preparePastePhoto(s, defaults, i.path);
    s = await open(i);
    assert.equal(s.values.profile, profile);
    await s.close();
  }
}));
