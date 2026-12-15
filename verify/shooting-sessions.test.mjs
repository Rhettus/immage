// SPDX-License-Identifier: GPL-3.0-or-later
// Shooting sessions (0.50.0): saved shoots (folder, naming pattern, review
// time, sequence, film scanning, roll calibration, crop) are validated when
// loaded and kept by the hook that Tethering uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import './load-app-ts.mjs';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(...a)=>globalThis.__invoke(...a)', shortCircuit: true };
    if (/^@tauri-apps\/plugin-/.test(spec)) return { url: 'data:text/javascript,export const open=async()=>null;export const save=async()=>null;export const message=async()=>{};export const ask=async()=>true;export const confirm=async()=>true', shortCircuit: true };
    if (/^\.\/(commands|bindings)$/.test(spec)) return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
});

const appRequire = createRequire(new URL('../app/package.json', import.meta.url));
const React = appRequire('react');
const { renderToString } = appRequire('react-dom/server');

const KEY = 'immage.shootingSessions';
globalThis.__invoke = async (cmd) => (cmd === 'settings_all' ? {} : undefined);
const { settings, ready } = await import('../app/src/settings.ts');
await ready;
const mod = await import('../app/src/ShootingSessions.tsx');

// the hook rendered once over a settings store holding `stored`
async function mount(stored = {}) {
  for (const k of settings.keys()) settings.remove(k);
  for (const [k, v] of Object.entries(stored)) settings.set(k, v);
  let api;
  function Probe() { api = mod.useShootingSessions(); return null; }
  renderToString(React.createElement(Probe));
  const writes = { get [KEY]() { return settings.get(KEY); } };
  return { api, writes, settings, mod };
}

const session = (over = {}) => ({ id: 'a', name: 'Roll 1', destination: '/shoot/a', pattern: 'roll-{seq}', reviewSeconds: 5, sequence: 7, ...over });
const calibration = () => ({ film: 1, dmin: [0.5, 0.5, 0.5], input: 0, working: 0, reference: 'x.orf' });

test('review duration falls back to 3 s unless it is one of the choices', async () => {
  const { mod, settings } = await mount();
  assert.deepEqual(mod.reviewDurations, [3, 5, 10]);
  assert.equal(mod.defaultReviewDuration(), 3);
  mod.saveDefaultReviewDuration(10);
  assert.equal(mod.defaultReviewDuration(), 10);
  settings.set('immage.captureReviewSeconds', '7');
  assert.equal(mod.defaultReviewDuration(), 3);
});

test('loading drops invalid sessions and an active id that is gone', async () => {
  const saved = [
    session(),
    session({ id: 'noseq', pattern: 'roll' }),          // pattern without {seq}
    session({ id: 'dots', pattern: '../{seq}' }),       // path characters
    session({ id: 'secs', reviewSeconds: 4 }),          // not an offered duration
    session({ id: 'zero', sequence: 0 }),
    session({ id: 'frac', sequence: 1.5 }),
    session({ id: 'long', pattern: 'a'.repeat(121) + '{seq}' }),
    session({ id: 'lead', pattern: ' roll-{seq}' }),
    { id: 'junk' },
    null,
  ];
  const { api } = await mount({ [KEY]: JSON.stringify({ active: 'noseq', saved }) });
  assert.deepEqual(api.saved.map(s => s.id), ['a']);
  assert.equal(api.active, undefined, 'an active id that was dropped is not kept');
  assert.equal(api.saved[0].filmScanning, false);
});

test('loading keeps a valid active session and discards a bad calibration', async () => {
  const saved = [session({ calibration: calibration(), filmScanning: true }), session({ id: 'b', calibration: { film: 99 } })];
  const { api } = await mount({ [KEY]: JSON.stringify({ active: 'b', saved }) });
  assert.equal(api.active.id, 'b');
  assert.equal(api.saved[0].calibration.reference, 'x.orf');
  assert.equal(api.saved[1].calibration, undefined);
  assert.equal(api.filmScanning, false);
});

test('loading keeps reference boxes and crop, and drops only bad boxes', async () => {
  const border = [0.02, 0.02, 0.12, 0.08];
  const area = [0.15, 0.1, 0.85, 0.9];
  const crop = { l: 0.1, t: 0.08, r: 0.9, b: 0.92 };
  const saved = [
    session({ calibration: { ...calibration(), border, area, crop } }),
    session({ id: 'b', calibration: { ...calibration(), border: [0.9, 0.1, 0.2, 0.8], area, crop: { l: -1, t: 0, r: 1, b: 1 } } }),
  ];
  const { api } = await mount({ [KEY]: JSON.stringify({ active: 'a', saved }) });
  assert.deepEqual(api.saved[0].calibration.border, border);
  assert.deepEqual(api.saved[0].calibration.area, area);
  assert.deepEqual(api.saved[0].calibration.crop, crop);
  assert.equal(api.saved[1].calibration.reference, 'x.orf');
  assert.equal(api.saved[1].calibration.border, undefined);
  assert.deepEqual(api.saved[1].calibration.area, area);
  assert.equal(api.saved[1].calibration.crop, undefined);
});

test('unreadable settings give an empty list', async () => {
  for (const bad of ['{not json', 'null', '{"saved":3}']) {
    const { api } = await mount({ [KEY]: bad });
    assert.deepEqual(api.saved, []);
    assert.equal(api.active, undefined);
  }
});

test('save adds, replaces and activates; advance never moves the sequence back', async () => {
  const { api, writes } = await mount();
  api.save(session());
  api.save(session({ id: 'b', name: 'Roll 2', sequence: 1 }));
  api.save(session({ name: 'Roll 1 renamed' }));
  let stored = JSON.parse(writes[KEY]);
  assert.equal(stored.active, 'a');
  assert.deepEqual(stored.saved.map(s => [s.id, s.name]), [['a', 'Roll 1 renamed'], ['b', 'Roll 2']]);
  api.advance(session(), 12);
  stored = JSON.parse(writes[KEY]);
  assert.equal(stored.saved[0].sequence, 12);
  api.advance(session(), 3);
  assert.equal(JSON.parse(writes[KEY]).saved[0].sequence, 12);
  assert.equal(JSON.parse(writes[KEY]).saved[1].sequence, 1, 'other sessions keep their count');
});

test('activate stores the choice and clears it with null', async () => {
  const { api, writes } = await mount();
  api.save(session()); api.save(session({ id: 'b' }));
  api.activate(session());
  assert.equal(JSON.parse(writes[KEY]).active, 'a');
  api.activate(null);
  assert.equal(JSON.parse(writes[KEY]).active, null);
});

test('calibration and crop attach only to the active session, and only when valid', async () => {
  const { api, writes } = await mount();
  api.save(session()); api.save(session({ id: 'b' }));            // b is active
  api.calibrate('a', calibration());
  assert.equal(JSON.parse(writes[KEY]).saved[0].calibration, undefined, 'not the active session');
  api.calibrate('b', { ...calibration(), film: 99 });
  assert.equal(JSON.parse(writes[KEY]).saved[1].calibration, undefined, 'invalid calibration');
  api.calibrate('b', calibration());
  assert.equal(JSON.parse(writes[KEY]).saved[1].calibration.reference, 'x.orf');
  const crop = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };
  api.setCrop(session(), crop);
  assert.equal(JSON.parse(writes[KEY]).saved[0].crop, undefined);
  api.setCrop(session({ id: 'b' }), crop);
  assert.deepEqual(JSON.parse(writes[KEY]).saved[1].crop, crop);
});

test('clearCalibration only clears the active session', async () => {
  const saved = [
    session({ id: 'a', calibration: { ...calibration(), reference: 'a.orf' } }),
    session({ id: 'b', calibration: { ...calibration(), reference: 'b.orf' } }),
  ];
  const { api, writes } = await mount({ [KEY]: JSON.stringify({ active: 'b', saved }) });
  api.clearCalibration('a');
  assert.equal(JSON.parse(writes[KEY] ?? JSON.stringify({ saved })).saved[0].calibration.reference, 'a.orf');
  assert.equal(JSON.parse(writes[KEY] ?? JSON.stringify({ saved })).saved[1].calibration.reference, 'b.orf');
  api.clearCalibration('b');
  const stored = JSON.parse(writes[KEY]);
  assert.equal(stored.saved[0].calibration.reference, 'a.orf');
  assert.equal(stored.saved[1].calibration, undefined);
});

test('film scanning is per session when one is active, a default otherwise', async () => {
  const { api, writes, settings } = await mount();
  api.setFilmScanning(true);
  assert.equal(settings.get('immage.captureFilmScanning'), '1');
  assert.equal(writes[KEY], null);
  api.save(session());
  api.setFilmScanning(true);
  assert.equal(JSON.parse(writes[KEY]).saved[0].filmScanning, true);
  api.setFilmScanning(false);
  assert.equal(JSON.parse(writes[KEY]).saved[0].filmScanning, false);
  assert.equal(settings.get('immage.captureFilmScanning'), '1', 'the default is untouched');
});
