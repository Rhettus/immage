// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Copy Settings on the modules Basic controls: every setting of every one of
// them, taken from darktable's own schema, must reach the pasted photo
// whether or not a slider shows it (#161). a module or setting that is new
// here is covered without a change; one that must not be copied is named below
import test from 'node:test';
import assert from 'node:assert/strict';
import { batch, commands, fixture, makeClip, open, rawPhoto, request, restorePaste, runPaste } from './paste-fixture.mjs';
const { mapsFor, modules } = await import('../app/src/manifest.ts');
const { COPY_GROUPS } = await import('../app/src/CopySettings.tsx');
const { photoField, schemaPaths } = await import('../app/src/advancedEdits.ts');

// copied by a group of their own: Profile (AgX: batch-paste.test.mjs),
// Negative, Film Simulation, Crop, Orientation, and no group (input profile)
const ELSEWHERE = new Set(['agx', 'negadoctor', 'spektrafilm', 'crop', 'flip', 'colorin']);
const ALL = new Set(COPY_GROUPS.map((g) => g.id).filter((id) => !['crop', 'masks', 'negative', 'film'].includes(id)));
const OPS = [...new Set(modules.map((m) => m.op))].filter((op) => !op.includes('#') && !ELSEWHERE.has(op));
const near = (a, b) => Math.abs(a - b) <= 1e-6 + 5e-3 * Math.max(Math.abs(a), Math.abs(b));
const clipOf = async (s, groups = ALL) =>
  makeClip(groups, s.copyValues(), { name: null, path: null, amount: 100 }, [], await s.copyAdvanced(), s.customHsl, await s.copyAgx());

// settings a paste changes on purpose
const CHANGED = new Set([
  'lens method', // embedded correction, on a photo without that data, pastes as Lensfun (filterValuesForPhoto)
]);
// COPY_SHARD=1/3 runs a third of the settings, so that three processes can
// share the long test; every setting runs without it
const [part, parts] = (process.env.COPY_SHARD ?? '1/1').split('/').map(Number);

// one other value for each setting: an array's first element stands for it
function edits(fields, prefix = '') {
  return fields.flatMap((f) => {
    if (f.type === 'char' || f.element === 'char') return [];
    const path = prefix + f.path + (f.dims ?? []).map(() => '[0]').join('');
    if (f.members?.length) return edits(f.members, `${path}.`);
    const d = f.default ?? f.defaults?.[0] ?? 0, kind = f.element ?? f.type;
    if (/bool/.test(kind)) return [[path, d ? 0 : 1]];
    if (f.values?.length) return [[path, f.values.map((v) => v.value).find((v) => v !== d)]];
    const at = (end) => d + (Math.max(-100, Math.min(100, end)) - d) * 0.3;
    let v = f.max == null ? d + 0.1 : at(f.max);
    if (near(v, d) && f.min != null) v = at(f.min);
    return [[path, /int/.test(kind) ? Math.round(v) || 1 : v]];
  }).filter(([, v]) => v !== undefined);
}

test('every Advanced setting of the modules Basic controls is pasted', { timeout: 300000 }, async () => fixture(async ({ dir }) => {
  const source = await rawPhoto(dir, 'source.dng'), target = await rawPhoto(dir, 'target.dng');
  for (const i of [source, target]) { const s = await open(i); s.endBaseline(); s.setMany([['exposure', 0.5]]); await s.close(); }
  let s = await open(source);
  const work = [];
  for (const op of OPS) for (const [path, v] of edits((await commands.moduleSchema(op)).fields))
    if (!photoField(op, path) && !CHANGED.has(`${op} ${path}`)) work.push([op, path, v]);
  await s.close();
  assert.ok(work.length > 250, `only ${work.length} settings found`);
  const read = async (op, path) => { const m = (await commands.getParams({ [op]: [path] })).modules[op]; return [m.enabled, m.params[path]]; };
  const lost = [];
  for (const [op, path, v] of work.filter((_, i) => i % parts === part - 1)) {
    s = await open(source);
    s.setFields(op, 0, { [path]: v }); await s.settled();
    const want = await read(op, path);
    const clip = await clipOf(s);
    s.setModuleState({ op, priority: 0 }, { reset: true }); await s.settled();
    s.abandon();
    const r = await runPaste([target], clip, () => {}, () => {});
    assert.equal(r.error, null, `${op} ${path}`);
    s = await open(target);
    const got = await read(op, path);
    await s.close(); await commands.closeImage();
    if (want[0] !== got[0] || !near(want[1], got[1])) lost.push(`${op} ${path}: ${want} pasted as ${got}`);
    await restorePaste(r.token, 'undo'); await batch('release', r.token, null);
  }
  assert.deepEqual(lost, []);
}));

test('Basic edits alone copy no Advanced settings', { timeout: 120000 }, async () => fixture(async ({ dir, images }) => {
  for (const i of [await rawPhoto(dir, 'basic.dng'), images[0]]) {
    let s = await open(i);
    const controls = [...new Set(OPS.flatMap((op) => mapsFor(op)).flatMap((m) => m.controls))];
    assert.deepEqual(await s.copyAdvanced(), [], 'an unedited photo');
    s.endBaseline();
    s.setMany(['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'clarity', 'vibrance', 'saturation', 'dehaze']
      .filter((id) => controls.includes(id)).map((id, k) => [id, id === 'exposure' ? 0.37 : 7 + k]));
    await s.close();
    s = await open(i);
    assert.deepEqual((await s.copyAdvanced()).map((c) => [c.op, c.fields]), []);
    await s.close();
  }
}));

test('copied Advanced settings leave the target its unticked groups, framing and camera data', { timeout: 120000 }, async () => fixture(async ({ dir }) => {
  const source = await rawPhoto(dir, 'source.dng'), target = await rawPhoto(dir, 'target.dng');
  let s = await open(source);
  s.endBaseline(); s.setMany([['exposure', 1]]); await s.settled();
  s.setFields('exposure', 0, { compensate_hilite_pres: 0 });
  s.setFields('ashift', 0, { aspect: 1.3 });
  s.setFields('lens', 0, { focal: 77, cor_dist_ft: 1.4 });
  await s.settled();
  assert.equal((await clipOf(s, new Set(['advanced']))).advanced, undefined, 'Advanced modules alone takes no module Basic controls');
  const only = await clipOf(s, new Set(['lens']));
  assert.deepEqual(only.advanced.map((c) => c.op), ['lens'], 'Tone and Transform unticked');
  assert.equal((await clipOf(s)).advanced.some((c) => c.op === 'ashift'), true, 'Transform ticked');
  const lens = only.advanced.find((c) => c.op === 'lens');
  assert.equal(lens.fields.cor_dist_ft > 1.3, true);
  assert.equal('focal' in lens.fields, false, 'the focal length stays with its photo');
  await s.close();
  s = await open(target); s.endBaseline(); s.setMany([['exposure', -0.4]]); await s.settled();
  s.setFields('exposure', 0, { deflicker_percentile: 70 }); await s.close();
  const r = await runPaste([target], only, () => {}, () => {});
  assert.equal(r.error, null);
  s = await open(target);
  assert.ok(Math.abs(s.values.exposure + 0.4) < 1e-3, 'Tone unticked keeps the target exposure');
  const got = (await commands.getParams({ exposure: ['compensate_hilite_pres', 'deflicker_percentile'], lens: ['cor_dist_ft'] })).modules;
  assert.equal(got.exposure.params.compensate_hilite_pres, 1, 'Tone unticked keeps its hidden settings too');
  assert.ok(near(got.exposure.params.deflicker_percentile, 70));
  assert.ok(near(got.lens.params.cor_dist_ft, 1.4));
  await s.close();
  await commands.closeImage();
  await restorePaste(r.token, 'undo');
  s = await open(target);
  assert.ok(near((await commands.getParams({ lens: ['cor_dist_ft'] })).modules.lens.params.cor_dist_ft, 1), 'undone');
  await s.close();
  await batch('release', r.token, null);
}));

// #176: the group that shows a module's sliders carries its Advanced settings,
// with Advanced modules unticked, onto a photo that has its own as well
test('Profiled Denoise alone copies the whole module', { timeout: 240000 }, async () => fixture(async ({ dir }) => {
  const source = await rawPhoto(dir, 'source.dng'), target = await rawPhoto(dir, 'target.dng');
  const F = ['mode', 'strength', 'shadows', 'bias', 'scattering', 'radius', 'y[4][0]', 'y[4][3]', 'y[5][2]'];
  const read = async () => { const m = (await commands.getParams({ denoiseprofile: F })).modules.denoiseprofile; return [m.enabled, ...F.map((f) => m.params[f])]; };
  let s = await open(target);
  s.endBaseline(); s.setMany([['exposure', -0.4]]); await s.settled();
  s.setFields('denoiseprofile', 0, { mode: 1, strength: 0.6, bias: -2 }); await s.close();
  s = await open(target); const before = await read(); await s.close();
  for (const [basic, fields] of [
    [[], { strength: 1.7 }],
    [[['nr_luminance', 40], ['nr_color', 60]], { mode: 0, scattering: 0.4, radius: 3, strength: 1.7 }],
    [[['nr_luminance', 40]], { 'y[4][0]': 0.9, 'y[4][3]': 0.1, shadows: 1.6, bias: 3 }],
  ]) {
    s = await open(source); s.endBaseline();
    s.setMany([['exposure', 1], ...basic]); await s.settled();
    s.setFields('denoiseprofile', 0, fields); await s.settled();
    const want = await read(), clip = await clipOf(s, new Set(['detail:Profiled Denoise']));
    s.setModuleState({ op: 'denoiseprofile', priority: 0 }, { reset: true }); await s.close();
    const r = await runPaste([target], clip, () => {}, () => {});
    assert.equal(r.error, null);
    s = await open(target);
    const got = await read();
    assert.equal(got[0], want[0]);
    want.forEach((v, i) => i && assert.ok(near(v, got[i]), `${F[i - 1]}: ${v} pasted as ${got[i]}`));
    assert.ok(Math.abs(s.values.exposure + 0.4) < 1e-3, 'Tone unticked');
    await s.close(); await commands.closeImage();
    await restorePaste(r.token, 'undo'); await batch('release', r.token, null);
    s = await open(target);
    (await read()).forEach((v, i) => i ? assert.ok(near(v, before[i]), `undo ${F[i - 1]}`) : assert.equal(v, before[0]));
    await s.close();
  }
}));

// a module two groups share: hidden settings go with either, a slider's own
// setting only with its group
test('one group of a shared module leaves the other group\'s settings', { timeout: 240000 }, async () => fixture(async ({ dir }) => {
  const source = await rawPhoto(dir, 'source.dng'), target = await rawPhoto(dir, 'target.dng');
  let s = await open(target);
  s.endBaseline(); s.setMany([['vibrance', 5], ['cg_shadows_sat', 20]]); await s.close();
  s = await open(target);
  const F = ['shadows_C', 'global_C', 'white_fulcrum', 'vibrance'];
  const read = async () => { const m = (await commands.getParams({ colorbalancergb: F })).modules.colorbalancergb; return { enabled: m.enabled, ...m.params }; };
  const mine = await read(); await s.close();
  s = await open(source);
  s.endBaseline(); s.setMany([['vibrance', 30]]); await s.settled();
  // past what Color Grading's slider can say, so the copy holds it as a field
  s.setFields('colorbalancergb', 0, { white_fulcrum: 1.5, global_C: 0.9 }); await s.settled();
  const theirs = await read();
  const clip = await clipOf(s, new Set(['basic:Presence']));
  await s.close();
  const r = await runPaste([target], clip, () => {}, () => {});
  assert.equal(r.error, null);
  s = await open(target); const got = await read(); await s.close();
  assert.equal(got.enabled, true);
  assert.ok(near(got.white_fulcrum, theirs.white_fulcrum), 'hidden settings');
  assert.ok(near(got.vibrance, theirs.vibrance), 'Presence');
  assert.ok(near(got.shadows_C, mine.shadows_C) && near(got.global_C, mine.global_C), 'Color Grading stays');
  await commands.closeImage(); await batch('release', r.token, null);
}));

// Color noise is a slider for the opacity of an instance of its own
test('Color noise is pasted with what Advanced changed in it, over another, and undone', { timeout: 120000 }, async () => fixture(async ({ dir }) => {
  const source = await rawPhoto(dir, 'source.dng'), target = await rawPhoto(dir, 'target.dng');
  const own = (await import('../app/src/advancedEdits.ts')).simpleShows;
  const read = async () => (await commands.getParams({ 'denoiseprofile#color': ['y[4][2]', 'y[5][2]', 'strength', 'blend.opacity'],
                                                       denoiseprofile: ['strength'] })).modules;
  const state = (m) => [m['denoiseprofile#color'].enabled, ...Object.values(m['denoiseprofile#color'].params).map((v) => Number(v.toFixed(4)))];
  let s = await open(target); s.endBaseline(); s.setMany([['cn_amount', 20], ['nr_color', 30]]); await s.settled();
  const before = state(await read());
  assert.equal(before[0], true);
  assert.equal(before.includes(20), true, `the slider is the opacity: ${before}`);
  await s.close();
  s = await open(target);
  assert.deepEqual([s.values.cn_amount, s.values.nr_color], [20, 30], 'both read back, each its own');
  await s.close();

  s = await open(source); s.endBaseline(); s.setMany([['cn_amount', 50]]); await s.settled();
  assert.deepEqual((await s.copyAdvanced()).map((c) => c.op), [], 'the slider alone needs no Advanced settings');
  const mine = (await commands.instances()).find((i) => i.op === 'denoiseprofile' && i.name === 'color');
  assert.ok(mine && own(mine), 'Basic shows the instance');
  s.setFields('denoiseprofile', mine.priority, { strength: 1.4, 'y[5][2]': 0.3 }); await s.settled();
  const want = state(await read());
  const clip = await clipOf(s);
  await s.close(); await commands.closeImage();
  const r = await runPaste([target], clip, () => {}, () => {});
  assert.equal(r.error, null);
  s = await open(target);
  assert.deepEqual(state(await read()), want);
  await s.close(); await commands.closeImage();
  await restorePaste(r.token, 'undo');
  s = await open(target);
  assert.deepEqual(state(await read()), before);
  s.setMany([['cn_amount', 0]]); await s.settled();
  assert.equal((await read())['denoiseprofile#color'].enabled, false);
  await s.close(); await batch('release', r.token, null);
}));
