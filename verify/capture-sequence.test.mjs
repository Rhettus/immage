// SPDX-License-Identifier: GPL-3.0-or-later
// captureSequence.ts: tethering's self-timer, interval shots and bracketing.
import test from 'node:test';
import assert from 'node:assert/strict';

const { sanitize, isSequence, offsets, planSequence, runSequence, SINGLE } =
  await import('../app/src/captureSequence.ts');

const setting = (key, current, choices, writable = true) =>
  ({ key, current: { code: String(current), text: null }, choices: choices.map(c => ({ code: String(c), text: null })), writable });
// OM shutter codes: 1/10000 s, in 1/3 EV steps around 1/125
const SHUTTERS = [4, 5, 6, 8, 10, 12.5, 16, 20, 25, 31, 40, 50, 62, 80, 100, 125, 160, 200, 250, 320, 400]
  .map(d => Math.round(10_000 / d)).reverse();
const EVS = [-2000, -1700, -1300, -1000, -700, -300, 0, 300, 700, 1000, 1300, 1700, 2000].map(v => v & 0xffff);
const cam = (mode, shutter = 80, ev = 0) => ({
  settings: [setting('Mode', mode, []), setting('Shutter', shutter, SHUTTERS), setting('Ev', ev & 0xffff, EVS)],
  capabilities: {}, confirmed: true,
});

test('stored options are made valid', () => {
  assert.deepEqual(sanitize(null), SINGLE);
  assert.deepEqual(sanitize({ timer: 3, shots: 5000, interval: -2, bracket: 4, step: 2 }),
    { timer: 0, shots: 999, interval: 0, bracket: 0, step: 2 });
  assert.equal(isSequence(SINGLE), false);
  assert.equal(isSequence({ ...SINGLE, timer: 2 }), true);
});

test('bracket frames go 0, -, +', () => {
  assert.deepEqual(offsets(1), [0]);
  assert.deepEqual(offsets(3), [0, -1, 1]);
  assert.deepEqual(offsets(7), [0, -1, 1, -2, 2, -3, 3]);
});

test('without bracketing every shot is plain and nothing is restored', () => {
  const plan = planSequence({ ...SINGLE, shots: 3, interval: 10 }, null);
  assert.equal(plan.shots.length, 3);
  assert.ok(plan.shots.every(s => s.change === null));
  assert.equal(plan.restore, null);
  assert.equal(plan.interval, 10);
});

test('in M the shutter is stepped by value', () => {
  const plan = planSequence({ ...SINGLE, bracket: 3, step: 3 }, cam(1, 125)); // 1/80 s, 1 EV steps
  assert.deepEqual(plan.shots.map(s => s.change?.code ?? null), [null, String(Math.round(10_000 / 160)), String(Math.round(10_000 / 40))]);
  assert.deepEqual(plan.restore, { key: 'Shutter', code: '125' });
});

test('in A the compensation is stepped, and a second set starts from its last value', () => {
  const plan = planSequence({ ...SINGLE, shots: 2, bracket: 3, step: 2 }, cam(3, 125, 0));
  const ev = code => (Number(code) >= 0x8000 ? Number(code) - 0x10000 : Number(code));
  const codes = plan.shots.map(s => s.change ? ev(s.change.code) : null);
  assert.deepEqual(codes, [null, -700, 700, 0, -700, 700]);
  assert.equal(plan.shots[3].change.key, 'Ev');
  assert.deepEqual(plan.restore, { key: 'Ev', code: '0' });
});

test('a bracket past the camera range, or no readable mode, is refused', () => {
  assert.equal(planSequence({ ...SINGLE, bracket: 7, step: 3 }, cam(3, 125, 0)), 'range');
  assert.equal(planSequence({ ...SINGLE, bracket: 3, step: 9 }, cam(1, 2500)), 'range');
  assert.equal(planSequence({ ...SINGLE, bracket: 3 }, cam(9)), 'mode');
  assert.equal(planSequence({ ...SINGLE, bracket: 3 }, null), 'mode');
});

function fakeDeps({ failAt = -1, abortAt = -1, failRestore = false } = {}) {
  let now = 0;
  const log = [];
  const controller = new AbortController();
  let shots = 0;
  return {
    log, controller,
    deps: {
      now: () => now,
      wait: async ms => { log.push(`wait ${ms}`); now += ms; },
      setting: async change => {
        log.push(`set ${change.code}`);
        if (failRestore && change.code === '125') throw new Error('restore');
      },
      capture: async () => {
        const n = shots++;
        if (n === abortAt) controller.abort();
        if (n === failAt) throw new Error('camera');
        now += 1000;
        log.push(`shot ${n}`);
        return `f${n}.ORF`;
      },
      signal: controller.signal,
      progress: () => {},
    },
  };
}

test('interval counts from the start of each set, after the timer', async () => {
  const plan = planSequence({ ...SINGLE, timer: 2, shots: 3, interval: 5 }, null);
  const { deps, log } = fakeDeps();
  const out = await runSequence(plan, deps);
  assert.deepEqual(log, ['wait 2000', 'shot 0', 'wait 4000', 'shot 1', 'wait 4000', 'shot 2']);
  assert.deepEqual(out.taken, ['f0.ORF', 'f1.ORF', 'f2.ORF']);
  assert.equal(out.stopped, false);
});

test('a bracket is restored after the run, after an error and after Stop', async () => {
  const plan = planSequence({ ...SINGLE, shots: 2, bracket: 3, step: 3 }, cam(1, 125));
  let run = fakeDeps();
  await runSequence(plan, run.deps);
  assert.equal(run.log.at(-1), 'set 125');

  run = fakeDeps({ failAt: 1 });
  let out = await runSequence(plan, run.deps);
  assert.equal(out.error.message, 'camera');
  assert.equal(run.log.at(-1), 'set 125');

  run = fakeDeps({ abortAt: 1 });
  out = await runSequence(plan, run.deps);
  assert.equal(out.stopped, true);
  assert.equal(run.log.filter(l => l.startsWith('shot')).length, 2, 'the shot already firing is kept');
  assert.equal(run.log.at(-1), 'set 125');

  run = fakeDeps({ failRestore: true });
  out = await runSequence(plan, run.deps);
  assert.equal(out.restoreError.message, 'restore');
});

test('Stop during a wait answers at once', async () => {
  const plan = planSequence({ ...SINGLE, timer: 10 }, null);
  const controller = new AbortController();
  let shots = 0;
  const pending = runSequence(plan, {
    now: () => 0, wait: () => new Promise(() => {}), setting: async () => {},
    capture: async () => { shots++; return 'x'; }, signal: controller.signal, progress: () => {},
  });
  controller.abort();
  const out = await pending;
  assert.equal(out.stopped, true);
  assert.equal(shots, 0);
});
