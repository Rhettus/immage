// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free: Start over and ctrl+click compress (truncate) on the undo stack.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { editGroup, pushBatchStep, startsEditStep, truncateRedo, UNDO_LIMIT } from '../app/src/undoStack.ts';

const stack = (past, future) => ({ past, future, key: 'exposure', at: 5 });

test('truncate drops redo steps, keeps undo steps and resets the run key', () => {
  const u = stack([{ n: 1 }, { n: 2 }], [{ n: 3, batch: { token: 9, recovery: false } }, { n: 4 }]);
  const dropped = truncateRedo(u);
  assert.deepEqual(dropped.map(s => s.n), [3, 4]);
  assert.deepEqual(u.past.map(s => s.n), [1, 2]);
  assert.deepEqual(u.future, []);
  assert.equal(u.key, '');
});

test('truncate with nothing to redo drops nothing', () => {
  const u = stack([{ n: 1 }], []);
  assert.deepEqual(truncateRedo(u), []);
  assert.equal(u.past.length, 1);
});

test('start over is one undo step carrying its batch and clears redo', () => {
  const u = stack([{ n: 1 }], [{ n: 2, batch: { token: 4, recovery: false } }]);
  const before = { n: 3 };
  const dropped = pushBatchStep(u, before, { token: 7, recovery: false });
  assert.deepEqual(dropped.map(s => s.n), [2]);
  assert.deepEqual(u.future, []);
  assert.equal(u.key, '');
  assert.equal(u.past.at(-1), before);
  assert.deepEqual(before.batch, { token: 7, recovery: false });
});

test('start over past is capped, dropping the oldest step for release', () => {
  const u = stack(Array.from({ length: UNDO_LIMIT }, (_, n) => ({ n })), []);
  const dropped = pushBatchStep(u, { n: 'new' }, { token: 1, recovery: false });
  assert.equal(u.past.length, UNDO_LIMIT);
  assert.deepEqual(dropped, [{ n: 0 }]);
  assert.equal(u.past.at(-1).n, 'new');
});

test('wheel edits share a step across a pause, and each new drag starts a step', () => {
  const u = stack([], []);
  const ids = ['cg_global_hue', 'cg_global_sat'];
  const first = editGroup(ids, 1);
  assert.equal(startsEditStep(u, first, 100, 1), true);
  u.key = first;
  u.at = 100;
  assert.equal(startsEditStep(u, editGroup([...ids].reverse(), 1), 1500, 1), false);
  assert.equal(startsEditStep(u, editGroup(ids, 2), 101, 2), true);
  assert.equal(startsEditStep(u, editGroup(ids), 101), true);
  assert.equal(startsEditStep(u, editGroup(['cg_shadows_hue', 'cg_shadows_sat'], 1), 101, 1), true);
});

test('WB refinement rounds share a pick, and each repeated pick starts a step', () => {
  const u = stack([], []);
  const ids = ['temp', 'tint'];
  const first = editGroup(ids, 100);
  assert.equal(startsEditStep(u, first, 100, 100), true);
  u.key = first;
  u.at = 100;
  assert.equal(startsEditStep(u, editGroup([...ids].reverse(), 100), 5000, 100), false);
  const second = editGroup(ids, 101);
  assert.equal(startsEditStep(u, second, 101, 101), true);
  u.key = second;
  u.at = 101;
  assert.equal(startsEditStep(u, editGroup(ids, 101), 102, 101), false);
});

test('ordinary edits still use the one-second grouping window', () => {
  const u = stack([], []);
  assert.equal(startsEditStep(u, editGroup(['exposure']), 1005), false);
  assert.equal(startsEditStep(u, editGroup(['exposure']), 1006), true);
});

// a curve writes all its points at once: recorded one by one, each has a key of
// its own, and a drag of five moves fills the whole undo history
test('a mask curve goes in as one change, not one per point', () => {
  const panel = readFileSync(new URL('../app/src/MasksPanel.tsx', import.meta.url), 'utf8');
  for (const curve of ['ContrastEqualizer', 'SaturationCurve']) {
    const use = panel.slice(panel.indexOf(`<${curve} `));
    assert.match(use.slice(0, use.indexOf('/>')), /onChange=\{\(entries\) => localMany\(entries,/, curve);
  }
  const u = { past: [], future: [], key: '', at: 0 };
  const ids = Array.from({ length: 41 }, (_, k) => `mask:Sky:sc_${k}`);
  for (let move = 0; move < 50; move++) {
    const key = editGroup(ids);
    if (startsEditStep(u, key, move * 16)) u.past.push({});
    u.key = key; u.at = move * 16;
  }
  assert.equal(u.past.length, 1);
});
