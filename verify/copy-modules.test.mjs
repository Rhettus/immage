// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Copy Settings' rows for the photo's Advanced modules (#176): which modules
// are listed, what a click ticks, and what the clip then holds. Engine-free
import test from 'node:test';
import assert from 'node:assert/strict';
import './load-app-ts.mjs';
const { copyModules } = await import('../app/src/advancedEdits.ts');
const { copiesModule, copiesModules, makeClip, masksToRead, readCopyGroups, toggleCopyModule, writeCopyGroups } = await import('../app/src/CopySettings.tsx');

const inst = (op, more = {}) => ({ op, priority: 0, name: '', hand_edited: false, label: '', enabled: true, default_enabled: false,
  changed: true, copyable: true, masked: false, switchable: true, in_history: true, iop_order: 1, owner: null, ...more });
const whole = (op, priority = 0) => ({ op, priority, name: '', state: { enabled: true, params: '', blend: null } });

test('the list holds one row for each kind of module, and says what stays', () => {
  const rows = copyModules([
    inst('denoiseprofile'), inst('lowpass'), inst('lowpass', { owner: 'mask' }), inst('highpass', { changed: false }),
    inst('exposure'), inst('exposure', { priority: 1, label: '1' }), inst('exposure', { priority: 2, label: 'lift', name: 'lift', hand_edited: true }),
    inst('exposure', { priority: 3, label: '3', masked: true }), inst('rawprepare', { copyable: false }), inst('temperature', { copyable: false }),
  ]);
  assert.deepEqual(rows.map((r) => [r.op, r.labels, r.blocked]), [
    ['lowpass', [], undefined], ['exposure', ['1', 'lift'], undefined], ['exposure', ['3'], 'masked'], ['rawprepare', [], 'camera']]);
});

test('a click takes one module out, is remembered, and leaves the group', () => {
  const on = toggleCopyModule(new Set(['advanced']), 'lowpass', ['lowpass', 'highpass']);
  assert.equal(copiesModule(on, 'lowpass'), false);
  const saved = readCopyGroups(writeCopyGroups(on));
  assert.equal(copiesModule(saved, 'lowpass'), false);
  assert.equal(copiesModule(saved, 'bloom'), true, 'a kind not seen before is copied');
  const copies = [whole('lowpass'), whole('highpass')];
  assert.deepEqual(makeClip(saved, {}, undefined, [], copies).advanced.map((c) => c.op), ['highpass']);
  assert.equal(copiesModule(toggleCopyModule(saved, 'lowpass', ['lowpass', 'highpass']), 'lowpass'), true);
});

test('with the group off, a click on a module copies that one alone', () => {
  const on = toggleCopyModule(new Set(), 'lowpass', ['lowpass', 'highpass']);
  assert.deepEqual([copiesModule(on, 'lowpass'), copiesModule(on, 'highpass')], [true, false]);
});

test('module settings are read only for groups that carry them', () => {
  assert.equal(copiesModules(new Set(['masks', 'crop', 'look', 'skip:lowpass'])), false);
  assert.equal(copiesModules(new Set(['detail:Profiled Denoise'])), true);
});

test('the channel mixer goes with White Balance or with Advanced modules', () => {
  const copy = { ...whole('channelmixerrgb'), fields: { 'red[0]': 1.2 } };
  for (const g of ['advanced', 'basic:White Balance'])
    assert.deepEqual(makeClip(new Set([g]), {}, undefined, [], [copy]).advanced?.[0].fields, copy.fields, g);
  assert.equal(makeClip(new Set(['basic:Tone']), {}, undefined, [], [copy]).advanced, undefined);
});

test('a shared module switched off is copied so only with every one of its groups', () => {
  const off = { ...whole('colorbalancergb'), state: { enabled: false, params: '', blend: null }, fields: { white_fulcrum: 1, shadows_C: 0.4 } };
  const clip = (...groups) => makeClip(new Set(groups), {}, undefined, [], [off]).advanced;
  assert.equal(clip('basic:Presence'), undefined);
  assert.deepEqual(clip('basic:Presence', 'basic:Tone', 'colorgrading')[0].fields, off.fields);
  off.state.enabled = true;
  assert.deepEqual(clip('basic:Presence')[0].fields, { white_fulcrum: 1 }, "Color Grading's own setting stays");
});

test('the copy reads only the masks set to match, once each, and never again after a failed read', () => {
  const all = ['Brush 1', 'Brush 2', 'Brush 3'];
  assert.deepEqual(masksToRead(all, new Set(['Brush 2']), {}, new Set(), false), ['Brush 2'], 'not the unchecked ones');
  assert.deepEqual(masksToRead(all, new Set(['Brush 2', 'Brush 3']), { 'Brush 2': {} }, new Set(), false), ['Brush 3'], 'not one already read');
  assert.deepEqual(masksToRead(all, new Set(['Brush 3']), {}, new Set(), true), [], 'not while a read runs');
  assert.deepEqual(masksToRead(all, new Set(['Brush 1']), {}, new Set(['Brush 1']), false), [], 'a failed read is not retried');
});
