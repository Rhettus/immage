// SPDX-License-Identifier: GPL-3.0-or-later
// cullLearn.ts: which sentence Preferences shows for the learning from the user's reviews
import test from 'node:test';
import assert from 'node:assert/strict';
import { learnLine, LEARN_MIN_SETS } from '../app/src/cullLearnModel.ts';

const standing = (o) => ({ sets: 0, changed: 0, active: false, heldOut: 0, plannerRight: 0, modelRight: 0, ...o });

test('the line says off, nothing, how many more, not in use, or in use', () => {
  assert.equal(learnLine(standing({ sets: 90 }), false).key, 'prefs.cullLearn.off');
  assert.equal(learnLine(null, true).key, 'prefs.cullLearn.none');
  assert.equal(learnLine(standing({}), true).key, 'prefs.cullLearn.none');
  const few = learnLine(standing({ sets: 10 }), true);
  assert.deepEqual([few.key, few.args], ['prefs.cullLearn.collecting', { n: 10, need: LEARN_MIN_SETS - 10 }]);
  const idle = learnLine(standing({ sets: 60, heldOut: 60, plannerRight: 30, modelRight: 31 }), true);
  assert.deepEqual([idle.key, idle.args], ['prefs.cullLearn.idle', { n: 60, held: 60, model: 31, planner: 30 }]);
  assert.equal(learnLine(standing({ sets: 60, active: true, heldOut: 60, plannerRight: 30, modelRight: 45 }), true).key, 'prefs.cullLearn.active');
});
