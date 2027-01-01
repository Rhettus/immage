// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// The window host of the assistant's tools (app/src/assistantLive.ts), under
// Node with a fake Session and a fake App bridge; the undo stack's assistant
// steps (app/src/undoStack.ts, pushAside / finishAside); and a source scan of
// App.tsx: every Session mutator call in a handler comes after record or a
// userEdits bump, or is on the reviewed list. Engine-free.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const data = (source) => 'data:text/javascript,' + encodeURIComponent(source);

// the host's imports, each a stand-in reaching into globalThis.live
const STUBS = {
  '@tauri-apps/api/event': 'export const listen = (name, f) => globalThis.live.listen(name, f);',
  './commands': 'export const commands = new Proxy({}, { get: (_, k) => (...a) => globalThis.live.command(k, a) });',
  './i18n': 'export const t = (k, o) => (o && o.step !== undefined ? `${k}:${o.step}` : k);',
  './HistoryPanel': 'export const stepName = (ids) => ids.join("+");',
  './fieldText': 'export const fieldText = (s) => `[${s}]`;',
  './advancedLayout': 'export const LAYOUTS = [{ op: "exposure", title: "Exposure" }];',
  './autoTone': 'export const AUTO_TONE_IDS = ["contrast", "highlights", "shadows", "whites", "blacks"];',
  './mcp/film': 'export const applyFilmSimulation = 0, listFilmSimulations = 0, filmStepDetail = () => "";',
  './mcp/modules': 'export const forgetSchemas = () => { globalThis.live.forgot++; };',
  './mcp/masks': ['listMasks', 'addMask', 'editMask', 'deleteMask'].map((n) => `export const ${n} = (...a) => globalThis.live.tools.${n}(...a);`).join('\n')
    + '\nexport const maskStepName = (_s, _tool, a) => String(a.mask ?? a.name ?? "");'
    + '\nexport const overlayMask = (s, name) => { if (!s.masks?.includes(name)) throw Error("no mask " + name); return { name, invert: false }; };',
  './mcp/presets': 'export const all = async () => [{ id: "p1", name: "Warm" }]; export const findPreset = (l, q) => { const p = l.find((x) => x.id === q || x.name === q); if (!p) throw Error("none"); return p; };',
  './mcp/tools': ['describe', 'listControls', 'getAdjustments', 'setAdjustments', 'auto', 'listModulesTool', 'moduleSchemaTool',
    'getModuleTool', 'setModuleTool', 'listPresets', 'applyPreset', 'look']
    .map((n) => `export const ${n} = (...a) => globalThis.live.tools.${n}(...a);`).join('\n'),
};

// the real mcp/tools.ts, for what it does to a new photo's baseline
const TOOL_STUBS = {
  '../settings': 'export const ready = Promise.resolve();',
  '../Presets': 'export const presetHasHsl = () => false; export const presetValues = () => ({});',
  './presets': 'export const all = async () => []; export const findPreset = () => null;',
  '../batchPaste': 'export const applyClip = () => {};',
  '../manifest': 'export const TM_AGX = 1; export const PROFILE_MATCH = 20; export const cameraRange = () => null; export const TONE_MAPPER_ALL_OPS = new Set(); export const agxRuns = () => true; '
    + 'export const isAgxProfile = () => false; export const profileSelection = (profile) => ({ profile });',
  '../autoTone': 'export const AUTO_TONE_IDS = ["contrast"]; export const autoExposure = (exposure) => ({ exposure }); export const autoTone = () => globalThis.live.measured;',
  '../zones': 'export const DEFAULT_TRANSITION = 0; export const parseZones = () => ({});',
  '../commands': STUBS['./commands'],
  './controls': 'export const check = (s, v) => ({ rejected: [], snapped: {}, entries: Object.entries(v) }); export const describe = () => ({}); export const listed = (s) => new Map(Object.keys(s.values).map((k) => [k, {}])); export const index = () => []; export const panelControls = () => [];',
  './modules': 'export const getModule = 0, listModules = 0, moduleSchema = 0, setModule = 0;',
};

registerHooks({
  resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith('/mcp/tools.ts') && TOOL_STUBS[spec]) return { url: data(TOOL_STUBS[spec]), shortCircuit: true };
    if (ctx.parentURL?.endsWith('/assistantLive.ts') && STUBS[spec]) return { url: data(STUBS[spec]), shortCircuit: true };
    if (spec.startsWith('.') && !/\.[jt]sx?$/.test(spec)) {
      for (const ext of ['.ts', '.tsx']) {
        const u = new URL(spec + ext, ctx.parentURL);
        if (existsSync(fileURLToPath(u))) return next(u.href, ctx);
      }
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !url.endsWith('.ts')) return next(url, ctx);
    return { format: 'module', source: transformSync(fileURLToPath(url), readFileSync(fileURLToPath(url), 'utf8')).code, shortCircuit: true };
  },
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };

globalThis.live = { forgot: 0, tools: {}, listen: async () => () => {}, command: async () => {} };
const { makeHost, startAssistantLive, refusal, recheckAssistantWait, watchAssistantWait, STEP_MS, WAIT_PREVIOUS_MS, TOOLS } = await import('../app/src/assistantLive.ts');
const { pushAside, finishAside, UNDO_LIMIT } = await import('../app/src/undoStack.ts');

// ------------------------------------------------------------------ fakes

function fakeSession(values = { exposure: 0, contrast: 0.2, highlights: -0.1, shadows: 0.3, whites: 0.1, blacks: -0.05 }) {
  return {
    imgid: 7, values: { ...values }, closed: false, closing: false, sendError: null, editsSent: true, baseline: 0,
    setMany(entries) { for (const [id, v] of entries) this.values[id] = v; },
    async withCameraMatch(values) { return values; },
    endBaseline() { this.baseline++; },
  };
}

// App's side, as App.tsx does it: a snapshot is the values and a label; the
// stack is the real undoStack.ts one
function fakeApp(s = fakeSession()) {
  const app = {
    s, grid: false, epochNow: 1, edits: 0, reasons: new Set(), syncs: [], released: [], outcomes: [],
    u: { past: [], future: [], key: 'k', at: 0 },
    snapshot: (label = '') => ({ values: { ...app.s.values }, label }),
    // the user's own step, as record makes one
    record(label) { app.edits++; app.u.past.push(app.snapshot(label)); app.released.push(...app.u.future); app.u.future = []; },
    // the user's Undo (App.tsx stepHistory: restore)
    undo() {
      app.edits++;
      const target = app.u.past.pop();
      app.u.future.push(app.snapshot(target.label));
      Object.assign(app.s.values, target.values);
    },
    bridge: {
      session: () => (app.grid ? null : app.s),
      epoch: () => app.epochNow,
      userEdits: () => app.edits,
      busy: (ignore) => ['noPhoto', 'switching', 'restarting', 'userAuto', 'userDrag', 'paste', 'ai', 'crop', 'dialog']
        .find((r) => !ignore?.has(r) && (r === 'noPhoto' ? !app.s || app.grid || app.s.closed
          : r === 'switching' ? app.s.closing : app.reasons.has(r))) ?? null,
      pushStep: (label) => {
        const { step, dropped } = pushAside(app.u, app.snapshot(label));
        app.released.push(...dropped);
        return Object.assign(step, { s: app.s });
      },
      finishStep: (step, label, touched) => {
        const lost = app.s !== step.s;
        const changed = touched || lost || JSON.stringify(step.snap.values) !== JSON.stringify(app.s.values);
        const { released, outcome } = finishAside(app.u, step, changed, label);
        app.released.push(...released);
        const became = !lost && outcome !== 'kept' ? outcome : step.s.closing ? 'photo' : step.s.closed ? 'engine' : lost ? 'photo' : outcome;
        app.outcomes.push(became);
        return became;
      },
      sync: (sess, ids) => { app.syncs.push(ids); },
    },
  };
  return app;
}

function host(app, opts = {}) {
  const replies = [];
  const h = makeHost(() => app.bridge, { reply: (id, r) => replies.push({ id, ...r }) }, opts);
  const call = async (id, tool, args) => { await h.call(id, tool, args); return replies.find((r) => r.id === id); };
  return { h, replies, call };
}

const textOf = (r) => r.content.map((c) => c.text).join('\n');
const json = (r) => JSON.parse(textOf(r));

// tools as mcp/tools.ts writes them: step, mutate, step
const setAdjustments = async (ctx, req) => {
  await ctx.step();
  const before = { ...ctx.s.values };
  // as tools.ts: the first real change ends the baseline
  ctx.mutate(() => { if (Object.entries(req.values).some(([id, v]) => before[id] !== v)) ctx.s.endBaseline(); ctx.s.setMany(Object.entries(req.values)); });
  await ctx.step();
  if (Object.keys(req.values).some((id) => before[id] !== ctx.s.values[id])) ctx.touched();
  return { values_after: req.values, path_seen: 'path' in req };
};
const readTool = async (ctx) => { await ctx.step(); return { exposure: ctx.s.values.exposure }; };

function tools(extra = {}) {
  globalThis.live.tools = { setAdjustments, getAdjustments: readTool, listControls: readTool, describe: async (ctx) => ({ open: true, imgid: ctx.s.imgid }),
    listPresets: async () => ({ presets: [] }), look: async (ctx, req) => ({ look: req.name, path: req.path, amount: req.amount ?? null }), ...extra };
}

// ------------------------------------------------------------------ undo stack

test('pushAside sets the redo list aside, and finishAside closes the step in its order', () => {
  const mk = (label) => ({ label });
  // changed: the step stays, the set-aside future is released
  let u = { past: [mk('a')], future: [mk('r1')], key: 'x', at: 0 };
  let { step } = pushAside(u, mk('Assistant'));
  assert.deepEqual([u.future, u.key, u.past.length], [[], '', 2]);
  assert.deepEqual(finishAside(u, step, true, null), { released: [{ label: 'r1' }], outcome: 'kept' });
  assert.equal(u.past.at(-1).label, 'Assistant');

  // changed and stopped: relabelled in place
  u = { past: [], future: [], key: '', at: 0 };
  ({ step } = pushAside(u, mk('Assistant: x')));
  finishAside(u, step, true, 'Assistant: x (stopped)');
  assert.equal(u.past[0].label, 'Assistant: x (stopped)');

  // undone by the user (no longer in past): only the set-aside future goes, even when it changed
  u = { past: [], future: [mk('r1')], key: '', at: 0 };
  ({ step } = pushAside(u, mk('S')));
  u.past.pop(); u.future.push(mk('S'));
  assert.deepEqual(finishAside(u, step, true, 'stopped'), { released: [{ label: 'r1' }], outcome: 'undone' });
  assert.deepEqual(u.future.map((x) => x.label), ['S']);

  // nothing changed, on top: popped by identity, the future comes back
  u = { past: [mk('a')], future: [mk('r1'), mk('r2')], key: 'x', at: 0 };
  ({ step } = pushAside(u, mk('S')));
  assert.deepEqual(finishAside(u, step, false, null), { released: [], outcome: 'removed' });
  assert.deepEqual([u.past.map((x) => x.label), u.future.map((x) => x.label), u.key], [['a'], ['r1', 'r2'], '']);

  // nothing changed, a user step after it: removed by identity, the future released
  u = { past: [mk('a')], future: [mk('r1')], key: '', at: 0 };
  ({ step } = pushAside(u, mk('S')));
  u.past.push(mk('user'));
  assert.deepEqual(finishAside(u, step, false, null), { released: [{ label: 'r1' }], outcome: 'removed' });
  assert.deepEqual(u.past.map((x) => x.label), ['a', 'user']);
});

test('the 200-step limit: the oldest step is dropped, and a dropped assistant step is left alone', () => {
  const u = { past: Array.from({ length: UNDO_LIMIT }, (_, i) => ({ label: `s${i}` })), future: [{ label: 'r' }], key: '', at: 0 };
  const { step, dropped } = pushAside(u, { label: 'A' });
  assert.deepEqual(dropped.map((x) => x.label), ['s0']);
  assert.equal(u.past.length, UNDO_LIMIT);
  // the user's steps push the assistant's off the bottom
  for (let i = 0; i < UNDO_LIMIT; i++) { u.past.push({ label: `u${i}` }); u.past.splice(0, u.past.length - UNDO_LIMIT); }
  assert.deepEqual(finishAside(u, step, false, null), { released: [{ label: 'r' }], outcome: 'undone' });
  assert.ok(!u.past.includes(step.snap));
});

// ------------------------------------------------------------------ one call

test('a read-only call leaves the undo stack alone; an edit is one step with its real label', async () => {
  tools();
  const app = fakeApp(); app.u.future = [{ label: 'redo', values: {} }];
  const { call } = host(app);
  const r = await call(1, 'get_adjustments', {});
  assert.equal(r.isError, false);
  assert.deepEqual([app.u.past.length, app.u.future.length, app.s.baseline], [0, 1, 0]);

  const e = await call(2, 'set_adjustments', { values: { exposure: 1 } });
  assert.equal(e.isError, false, textOf(e));
  assert.equal(app.u.past.length, 1);
  assert.equal(app.u.past[0].label, 'fields.history.assistant:exposure');
  assert.equal(app.u.past[0].values.exposure, 0);
  assert.equal(app.u.future.length, 0);
  assert.deepEqual(app.released.map((x) => x.label), ['redo'], 'the redo list is released once the call changed the photo');
  assert.equal(app.s.baseline >= 1, true, 'the first change ends the baseline');
  // after every change, and in full at the end
  assert.deepEqual(app.syncs, [['exposure'], null]);

  // the user's Undo: the redo entry carries the step's label
  app.undo();
  assert.equal(app.u.future[0].label, 'fields.history.assistant:exposure');
  assert.equal(app.s.values.exposure, 0);
});

test('a call that changes nothing leaves no step and keeps the redo list', async () => {
  tools();
  const app = fakeApp(); const redo = { label: 'redo', values: {} };
  app.u.future = [redo];
  const { call } = host(app);
  const r = await call(1, 'set_adjustments', { values: { exposure: 0 } });
  assert.equal(r.isError, false);
  assert.deepEqual(app.u.past, []);
  assert.deepEqual(app.u.future, [redo]);
  assert.deepEqual(app.released, []);
});

test('a user edit during a call stops it at its next change; what it applied is one "(stopped)" step', async () => {
  const g = gate();
  tools({ setAdjustments: async (ctx) => {
    ctx.mutate(() => ctx.s.setMany([['exposure', 0.5]]));
    await g.p;
    ctx.mutate(() => ctx.s.setMany([['contrast', 0.9]]));
    return {};
  } });
  const app = fakeApp();
  const { call } = host(app);
  const done = call(1, 'set_adjustments', { values: { exposure: 0.5 } });
  await sleep(5);
  app.record('Contrast'); app.s.values.contrast = 0.4;
  g.open();
  const r = await done;
  assert.equal(r.isError, true);
  assert.match(textOf(r), /^Stopped: the user changed the photo in Immage\./);
  assert.match(textOf(r), /stays as one step in the window's History\. values_after: \{"exposure":0\.5\}/);
  assert.match(textOf(r), /\nCall get_adjustments to see the photo now\.$/);
  assert.deepEqual(app.outcomes, ['kept']);
  assert.deepEqual(app.u.past.map((x) => x.label), ['fields.history.assistantStopped:exposure', 'Contrast']);
  assert.equal(app.s.values.contrast, 0.4, 'the user wins');
  assert.equal(app.syncs.at(-1), null, 'the panels follow in full after a stop');
});

test('each source of the user-edit counter stops a call: record (also under holdRecord), restore, a History jump, an engine restore', async () => {
  // App.tsx bumps the same counter at each; here each is one bump
  for (const source of ['record', 'holdRecord', 'restore', 'history jump', 'engine restore']) {
    const g = gate();
    tools({ setAdjustments: async (ctx) => { ctx.mutate(() => ctx.s.setMany([['exposure', 1]])); await g.p; ctx.mutate(() => ctx.s.setMany([['exposure', 2]])); return {}; } });
    const app = fakeApp();
    const { call } = host(app);
    const done = call(1, 'set_adjustments', { values: {} });
    await sleep(2);
    app.edits++;
    g.open();
    const r = await done;
    assert.match(textOf(r), /the user changed the photo/, source);
    assert.equal(app.s.values.exposure, 1, source);
  }
});

test('the step undone by the user mid-call: the call stops, and its step is left where the user put it', async () => {
  const g = gate();
  tools({ setAdjustments: async (ctx) => { ctx.mutate(() => ctx.s.setMany([['exposure', 1]])); await g.p; ctx.mutate(() => ctx.s.setMany([['exposure', 2]])); return {}; } });
  const app = fakeApp(); const old = { label: 'old redo', values: {} };
  app.u.future = [old];
  const { call } = host(app);
  const done = call(1, 'set_adjustments', { values: {} });
  await sleep(2);
  app.undo();
  g.open();
  const r = await done;
  assert.equal(r.isError, true);
  assert.deepEqual(app.u.past, []);
  assert.deepEqual(app.u.future.map((x) => x.label), ['fields.history.assistant:'], 'the redo entry keeps the plain label');
  assert.match(textOf(r), /The user undid this call's step in Immage/);
  assert.doesNotMatch(textOf(r), /stays as one step/);
  assert.match(textOf(r), /Call get_adjustments to see the photo now\.$/);
  assert.deepEqual(app.released, [old], 'only the set-aside future is released');
  assert.equal(app.s.values.exposure, 0);
});

test('busy: an edit is refused for every reason, a read-only tool only for some', async () => {
  tools();
  for (const reason of ['restarting', 'userAuto', 'userDrag', 'paste', 'ai', 'crop', 'dialog']) {
    const app = fakeApp(); app.reasons.add(reason);
    const { call } = host(app);
    const e = await call(1, 'set_adjustments', { values: { exposure: 1 } });
    assert.equal(e.isError, true, reason);
    assert.equal(textOf(e), refusal(reason));
    assert.equal(app.s.values.exposure, 0);
    assert.deepEqual(app.u.past, []);
    const r = await call(2, 'get_adjustments', {});
    assert.equal(r.isError, !['dialog', 'crop', 'userDrag'].includes(reason), reason);
  }
  assert.match(refusal('userAuto'), /finish or undo the Auto in Immage/);
  const app = fakeApp(); app.grid = true;
  const { call } = host(app);
  assert.equal(textOf(await call(1, 'set_adjustments', { values: { exposure: 1 } })), refusal('noPhoto'));
  assert.deepEqual(json(await call(2, 'photo_info', {})), { open: false });
});

test('busy arriving mid-call, another photo, an engine restart and a closed session each stop it', async () => {
  const cases = {
    userAuto: (app) => app.reasons.add('userAuto'),
    dialog: (app) => app.reasons.add('dialog'),
    photo: (app) => { app.s = fakeSession(); },
    engine: (app) => { app.epochNow = 2; },
    restart: (app) => { app.epochNow = null; },
    closed: (app) => { app.s.closed = true; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const g = gate();
    tools({ setAdjustments: async (ctx) => { ctx.mutate(() => ctx.s.setMany([['exposure', 1]])); await g.p; ctx.mutate(() => ctx.s.setMany([['exposure', 2]])); return {}; } });
    const app = fakeApp(); const first = app.s;
    const { call } = host(app);
    const done = call(1, 'set_adjustments', { values: {} });
    await sleep(2);
    change(app);
    g.open();
    const r = await done;
    assert.equal(r.isError, true, name);
    assert.match(textOf(r), /^Stopped: /, name);
    assert.equal(first.values.exposure, 1, name);
  }
});

test('the waiting notice ends with the user\'s Auto, or with the assistant', async () => {
  tools();
  const app = fakeApp(), seen = [];
  const { call } = host(app);
  const off = watchAssistantWait((w) => seen.push(w));
  app.reasons = new Set(['userAuto']);
  await call(1, 'set_adjustments', { values: { exposure: 1 } });
  recheckAssistantWait(true);
  assert.deepEqual(seen, [false, true], 'the Auto is unfinished');
  // another reason alone does not keep it
  app.reasons = new Set(['dialog']);
  recheckAssistantWait(true);
  assert.deepEqual(seen, [false, true, false]);
  app.reasons = new Set(['userAuto']);
  await call(2, 'set_adjustments', { values: { exposure: 1 } });
  recheckAssistantWait(false);
  assert.deepEqual(seen, [false, true, false, true, false], 'the assistant left');
  off();
});

test('the module schemas are read again when the session changes', async () => {
  tools();
  const app = fakeApp();
  const { call } = host(app);
  const was = globalThis.live.forgot;
  await call(1, 'get_adjustments', {});
  await call(2, 'get_adjustments', {});
  assert.equal(globalThis.live.forgot, was + 1);
  app.s = fakeSession();
  await call(3, 'get_adjustments', {});
  assert.equal(globalThis.live.forgot, was + 2);
});

test('cancel stops a running call at its next wait, and a waiting one before it starts', async () => {
  const g = gate();
  tools({ setAdjustments: async (ctx) => { ctx.mutate(() => ctx.s.setMany([['exposure', 1]])); await g.p; await ctx.step(); ctx.mutate(() => ctx.s.setMany([['exposure', 2]])); return {}; } });
  const app = fakeApp();
  const { h, call } = host(app);
  const first = call(1, 'set_adjustments', { values: {} });
  const second = call(2, 'get_adjustments', {});
  await sleep(2);
  h.cancel(1); h.cancel(2);
  g.open();
  const [r1, r2] = await Promise.all([first, second]);
  assert.match(textOf(r1), /^Stopped: cancelled/);
  assert.equal(textOf(r2), 'cancelled');
  assert.equal(app.u.past[0].label, 'fields.history.assistantStopped:');
});

test('one call at a time: a second waits for the first, and is refused when it does not finish in time', async () => {
  const g = gate(), order = [];
  tools({ getAdjustments: async () => { order.push('a'); await g.p; order.push('a end'); return {}; },
          listControls: async () => { order.push('b'); return {}; } });
  const app = fakeApp();
  const { h, call } = host(app, { waitMs: 60 });
  const a = call(1, 'get_adjustments', {});
  const b = call(2, 'list_controls', {});
  await sleep(10);
  assert.deepEqual(order, ['a']);
  assert.equal(h.busy, true);
  g.open();
  await Promise.all([a, b]);
  assert.deepEqual(order, ['a', 'a end', 'b']);

  const g2 = gate();
  tools({ getAdjustments: async () => { await g2.p; return {}; } });
  const c = call(3, 'get_adjustments', {});
  const d = await call(4, 'get_adjustments', {});
  assert.equal(textOf(d), 'the previous call is still finishing; try again');
  g2.open();
  assert.equal((await c).isError, false);
  assert.ok(WAIT_PREVIOUS_MS === 5000 && STEP_MS === 30000);
});

test('a step that never reaches the engine times out, and the panels are synced in finally', async () => {
  tools({ setAdjustments: async (ctx) => { ctx.mutate(() => ctx.s.setMany([['exposure', 1]])); ctx.s.editsSent = false; await ctx.step(); return {}; } });
  const app = fakeApp();
  const { call } = host(app, { stepMs: 50 });
  const r = await call(1, 'set_adjustments', { values: {} });
  assert.match(textOf(r), /^Stopped: Immage did not finish applying the change in time/);
  assert.deepEqual(app.syncs, [['exposure'], null]);

  // an ordinary failure after a change: still synced, still one step
  tools({ setAdjustments: async (ctx) => { ctx.mutate(() => ctx.s.setMany([['exposure', 3]])); throw new Error('boom'); } });
  const app2 = fakeApp();
  const r2 = await host(app2).call(1, 'set_adjustments', { values: {} });
  assert.equal(textOf(r2), "boom\nWhat it had applied stays as one step in the window's History. values_after: {\"exposure\":3}\nCall get_adjustments to see the photo now.");
  assert.deepEqual([app2.syncs, app2.u.past.map((x) => x.label)], [[['exposure'], null], ['fields.history.assistant:']]);

  // a failure before any change is the tool's own words
  tools({ setAdjustments: async () => { throw new Error('nothing was changed; rejected: x'); } });
  assert.equal(textOf(await host(fakeApp()).call(1, 'set_adjustments', { values: {} })), 'nothing was changed; rejected: x');
});

test('auto tone that fails after zeroing says which sliders it set to 0', async () => {
  tools({ auto: async (ctx) => {
    ctx.mutate(() => ctx.s.setMany([['contrast', 0], ['shadows', 0]]));
    throw new Error('the photo has nothing to measure');
  } });
  const t = textOf(await host(fakeApp()).call(1, 'auto', { tool: 'tone' }));
  assert.match(t, /^the photo has nothing to measure\nWhat it had applied stays as one step/);
  assert.match(t, /contrast, shadows are at 0: .*"contrast":0\.2,"shadows":0\.3/);
});

test('a request that fails because the engine died is a stop, though the page hears of it later', async () => {
  tools({ auto: async (ctx) => {
    ctx.mutate(() => ctx.s.setMany([['contrast', 0]]));
    throw new Error('the engine exited');
  } });
  const app = fakeApp();
  const done = host(app).call(1, 'auto', { tool: 'tone' });
  await sleep(40);
  app.s.closed = true; app.epochNow = null;
  assert.match(textOf(await done), /^Stopped: Immage's engine restarted\.\n.*may be lost/);
  assert.deepEqual(app.outcomes, ['engine']);
});

test('an edit that failed on its way to the engine is not reported as applied', async () => {
  tools({ setAdjustments: async (ctx) => {
    ctx.mutate(() => ctx.s.setMany([['exposure', 1]]));
    ctx.s.sendError = { error: 'refused' };
    return { applied: ['exposure'] };
  } });
  const r = await host(fakeApp()).call(1, 'set_adjustments', { values: {} });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /^Immage reported an error while applying the change: refused\n/);
  const app = fakeApp();
  const done = host(app).call(1, 'set_adjustments', { values: {} });
  await sleep(40);
  app.s.closed = true; app.epochNow = null;
  assert.match(textOf(await done), /^Stopped: Immage's engine restarted/);
});

test('a call the user undid as it finished says so with its result', async () => {
  tools({ setAdjustments: async (ctx) => { ctx.mutate(() => ctx.s.setMany([['exposure', 1]])); app.undo(); return { applied: ['exposure'] }; } });
  const app = fakeApp();
  const r = await host(app).call(1, 'set_adjustments', { values: {} });
  assert.equal(r.isError, false);
  assert.deepEqual(json(r).applied, ['exposure']);
  assert.match(json(r).note, /The user undid this call's step/);
});

test('auto tone stopped after zeroing says which sliders it set to 0', async () => {
  const g = gate();
  const IDS = ['contrast', 'highlights', 'shadows', 'whites', 'blacks'];
  // runAutoTone's order: zero, measure, exposure, measure, the rest
  tools({ auto: async (ctx) => {
    ctx.mutate(() => ctx.s.endBaseline());
    ctx.mutate(() => ctx.s.setMany(IDS.map((id) => [id, 0])));
    await g.p;
    ctx.mutate(() => ctx.s.setMany([['exposure', 0.7]]));
    return {};
  } });
  const app = fakeApp();
  const { call } = host(app);
  const done = call(1, 'auto', { tool: 'tone' });
  await sleep(2);
  app.edits++;
  g.open();
  const t = textOf(await done);
  assert.match(t, /contrast, highlights, shadows, whites, blacks are at 0: the call set them to 0 before the measurement and may not have set them again/);
  assert.match(t, /"contrast":0.2/);
  assert.equal(app.u.past[0].label, 'fields.history.assistantStopped:fields.history.assistantAutoTone');
});

test('settle answers the photo and engine epoch, and refuses only without a photo or engine', async () => {
  tools();
  const app = fakeApp(); app.reasons.add('dialog');
  const { call } = host(app);
  const r = await call(1, 'settle', {});
  assert.deepEqual(r, { id: 1, imgid: 7, epoch: 1 });
  app.reasons = new Set(['restarting']);
  assert.equal(textOf(await call(2, 'settle', {})), refusal('restarting'));
  app.reasons = new Set(); app.grid = true;
  assert.equal((await call(3, 'settle', {})).isError, true);
});

test('the mask tools are one step each, named after the mask; a stopped one says masks may have changed', async () => {
  const g = gate();
  const change = async (ctx) => { await ctx.step(); ctx.mutate(() => {}); ctx.touched(); return {}; };
  tools({ listMasks: async () => ({ masks: [] }), addMask: change, deleteMask: change,
    editMask: async (ctx) => { ctx.mutate(() => {}); ctx.touched(); await g.p; await ctx.step(); ctx.mutate(() => {}); return {}; } });
  const app = fakeApp();
  const { call } = host(app);
  assert.equal((await call(1, 'list_masks', {})).isError, false);
  assert.equal(app.u.past.length, 0, 'listing is read-only');
  await call(2, 'add_mask', { name: 'Sky' });
  await call(3, 'delete_mask', { mask: 'Sky' });
  assert.deepEqual(app.u.past.map((x) => x.label), ['fields.history.assistant:fields.history.assistantMaskNew',
    'fields.history.assistant:fields.history.assistantMaskDelete']);
  const done = call(4, 'edit_mask', { mask: 'Sky' });
  await sleep(5);
  app.record('Contrast');
  g.open();
  const text = textOf(await done);
  assert.match(text, /^Stopped: the user changed the photo in Immage\./);
  assert.match(text, /Mask changes may have been applied/);
  assert.match(text, /\nCall list_masks to see the masks now\.$/);
  app.reasons.add('dialog');
  assert.equal((await call(5, 'list_masks', {})).isError, false, 'a dialog does not stop reading');
  assert.equal((await call(6, 'add_mask', {})).isError, true);
});

test('the user can edit while a model runs: the call stops and the mask is not added', async () => {
  const g = gate();
  let added = false;
  tools({ addMask: async (ctx) => { await ctx.step(); await g.p; ctx.mutate(() => { added = true; }); ctx.touched(); return {}; } });
  const app = fakeApp();
  const { call } = host(app);
  const done = call(1, 'add_mask', { name: 'Sky' });
  await sleep(5);
  app.record('Contrast');
  g.open();
  const r = await done;
  assert.equal(r.isError, true);
  assert.match(textOf(r), /^Stopped: the user changed the photo in Immage\.\nNothing was changed\./);
  assert.equal(added, false);
  assert.deepEqual(app.u.past.map((x) => x.label), ['Contrast']);
});

test('settle for a mask overlay names the mask, or says there is none', async () => {
  tools();
  const app = fakeApp(); app.s.masks = ['Sky'];
  const { call } = host(app);
  assert.deepEqual(await call(1, 'settle', { mask: 'Sky' }), { id: 1, imgid: 7, epoch: 1, mask: { name: 'Sky', invert: false } });
  const r = await call(2, 'settle', { mask: 'Nope' });
  assert.deepEqual([r.isError, textOf(r)], [true, 'no mask Nope']);
});

test('save_edits never refuses; the tools the client refuses are refused here too', async () => {
  tools();
  const app = fakeApp(); app.grid = true;
  const { call } = host(app);
  assert.deepEqual(json(await call(1, 'save_edits', {})), { saved: 'automatic' });
  app.grid = false;
  assert.deepEqual(json(await call(2, 'save_edits', {})), { saved: 'automatic' });
  for (const [i, tool] of ['open_photo', 'close_photo', 'reset_edits', 'export'].entries()) {
    const r = await call(10 + i, tool, { path: '/x.orf' });
    assert.equal(r.isError, true, tool);
    assert.match(textOf(r), /user|window/i, tool);
  }
  assert.equal(textOf(await call(20, 'render_everything', {})), 'unknown tool render_everything');
  assert.deepEqual(app.u.past, []);
});

test('arguments are checked: an object, apply_look\'s name, path and amount; a client path goes', async () => {
  tools();
  const app = fakeApp();
  const { call } = host(app);
  assert.equal(textOf(await call(1, 'set_adjustments', [1, 2])), 'the arguments must be an object');
  assert.equal(textOf(await call(2, 'apply_look', { name: 'Film' })), "the look's file was not found");
  assert.equal(textOf(await call(3, 'apply_look', { path: '/l.dtstyle' })), 'apply_look needs a name');
  assert.equal(textOf(await call(4, 'apply_look', { name: 'Film', path: '/l.dtstyle', amount: 150 })), 'amount is a number from 0 to 100');
  assert.deepEqual(json(await call(5, 'apply_look', { name: 'Film', path: '/l.dtstyle', amount: null })), { look: 'Film', path: '/l.dtstyle', amount: null });
  const r = await call(6, 'set_adjustments', { values: { exposure: 1 }, path: '/etc/passwd' });
  assert.equal(json(r).path_seen, false);
  assert.equal(textOf(await call(7, 'get_adjustments', null)).length > 0, true);
});

test('the listeners are in place before assistant_ready(true); calls and cancels reach the host; leaving says ready(false)', async () => {
  const handlers = {}, commandsSent = [];
  let resolveListen;
  const listening = new Promise((r) => { resolveListen = r; });
  globalThis.live.listen = async (name, f) => { handlers[name] = f; await listening; return () => { delete handlers[name]; }; };
  globalThis.live.command = async (name, args) => { commandsSent.push([name, ...args]); };
  const g = gate();
  tools({ getAdjustments: async (ctx) => { await g.p; await ctx.step(); return {}; } });
  const app = fakeApp();
  const stop = startAssistantLive(() => app.bridge);
  await sleep(5);
  assert.deepEqual(commandsSent, [], 'ready waits for both listeners');
  resolveListen();
  await sleep(5);
  assert.deepEqual(commandsSent, [['assistantReady', true]]);
  handlers['assistant-call']({ payload: { id: 4, tool: 'get_adjustments', args: {} } });
  handlers['assistant-call']({ payload: { tool: 'no id' } });
  await sleep(2);
  handlers['assistant-cancel']({ payload: { id: 4 } });
  g.open();
  await sleep(10);
  assert.deepEqual(commandsSent[1][0], 'assistantReply');
  assert.equal(commandsSent[1][1], 4);
  assert.equal(textOf(commandsSent[1][2]), 'cancelled');
  stop();
  await sleep(2);
  assert.deepEqual(commandsSent.at(-1), ['assistantReady', false]);
  assert.deepEqual(Object.keys(handlers), []);
});

test('a page that goes away (reload) stops the call it was running', async () => {
  globalThis.live.listen = async (name, f) => () => {};
  globalThis.live.command = async () => {};
  const g = gate();
  tools({ setAdjustments: async (ctx) => { ctx.mutate(() => ctx.s.setMany([['exposure', 1]])); await g.p; ctx.mutate(() => ctx.s.setMany([['exposure', 2]])); return {}; } });
  const app = fakeApp();
  const { h, call } = host(app);
  const done = call(1, 'set_adjustments', { values: {} });
  await sleep(2);
  h.dispose();
  g.open();
  assert.match(textOf(await done), /^Stopped: cancelled/);
  assert.equal(app.s.values.exposure, 1);
});

test('a stopped reply says what became of the step: kept, undone, removed, or gone with the photo or the engine', async () => {
  const run = async (change, firstChange = true) => {
    const g = gate();
    tools({ setAdjustments: async (ctx) => {
      if (firstChange) ctx.mutate(() => ctx.s.setMany([['exposure', 1]]));
      await g.p;
      await ctx.step();
      ctx.mutate(() => ctx.s.setMany([['exposure', 2]]));
      return {};
    } });
    const app = fakeApp();
    const { h, call } = host(app);
    const done = call(1, 'set_adjustments', { values: {} });
    await sleep(2);
    change(app, h);
    g.open();
    return { app, text: textOf(await done) };
  };
  // another photo: the step went with it
  let r = await run((app) => { app.s = fakeSession(); });
  assert.match(r.text, /^Stopped: the photo open in Immage changed or was closed\.\nThe photo it was editing was closed or opened again/);
  assert.deepEqual(r.app.outcomes, ['photo']);
  // the user opens another photo: the old session stays, closing and without
  // an epoch, until the next one is open. not an engine restart
  r = await run((app) => { app.s.closing = true; app.epochNow = null; });
  assert.match(r.text, /^Stopped: the photo open in Immage changed or was closed\.\nThe photo it was editing was closed or opened again/);
  assert.doesNotMatch(r.text, /engine/);
  assert.deepEqual(r.app.outcomes, ['photo']);
  // the engine died: the photo opens again from its last save, whether the
  // stop is noticed before or after that
  for (const reopened of [false, true]) {
    r = await run((app) => { app.s.closed = true; app.epochNow = null; if (reopened) { app.s = fakeSession(); app.epochNow = 2; } });
    assert.match(r.text, /^Stopped: Immage's engine restarted\.\nImmage goes back to the photo's last saved edit and starts a new History, so what this call had applied may be lost\.\n/);
    assert.doesNotMatch(r.text, /stays/);
    assert.deepEqual(r.app.outcomes, ['engine']);
  }
  // stopped before any change: no step, nothing changed
  r = await run((_app, h) => h.cancel(1), false);
  assert.equal(r.text, 'Stopped: cancelled.\nNothing was changed.\nCall get_adjustments to see the photo now.');
  assert.deepEqual(r.app.outcomes, []);
  // a change that the user put back by hand before the stop: the step is removed
  r = await run((app) => { app.s.values.exposure = 0; app.edits++; });
  assert.match(r.text, /\nNothing was changed\.\n/);
  assert.deepEqual(r.app.outcomes, ['removed']);
  for (const t of [r.text]) assert.match(t, /Call get_adjustments to see the photo now\.$/);
});

test('a call waiting its turn is answered at once when cancelled', async () => {
  const g = gate();
  tools({ getAdjustments: async () => { await g.p; return {}; } });
  const app = fakeApp();
  const { h, replies, call } = host(app, { waitMs: 10000 });
  const first = call(1, 'get_adjustments', {});
  const second = call(2, 'list_controls', {});
  await sleep(5);
  h.cancel(2);
  await sleep(5);
  assert.deepEqual(replies.map((r) => [r.id, textOf(r)]), [[2, 'cancelled']], 'answered while the first still runs');
  g.open();
  await Promise.all([first, second]);
  assert.equal(replies.length, 2);
});

test('a call that changes nothing leaves a new photo\'s baseline in place', async () => {
  tools();
  const app = fakeApp();
  const { call } = host(app);
  assert.equal((await call(1, 'set_adjustments', { values: { exposure: 0 } })).isError, false);
  assert.equal(app.s.baseline, 0, 'the photo stays unedited');
  assert.deepEqual(app.u.past, []);
  await call(2, 'set_adjustments', { values: { exposure: 0.3 } });
  assert.equal(app.s.baseline, 1, 'a real change ends it');
});

test('the tools end a new photo\'s baseline only with a change, and before it', async () => {
  const real = await import('../app/src/mcp/tools.ts');
  const was = globalThis.live.command;
  const run = async (f, { toneequal = true, look = null, boost = 0 } = {}) => {
    const log = [];
    const s = {
      imgid: 7, values: { exposure: 0, contrast: 0, agx_black: -8, agx_white: 4 }, look, lookAmount: 100,
      endBaseline() { log.push('end'); },
      setMany(entries) { if (entries.some(([id, v]) => this.values[id] !== v)) log.push('change'); Object.assign(this.values, Object.fromEntries(entries)); },
      setFields(_op, _priority, f) { if (f.exposure_boost !== boost) log.push('change'); },
      setLook(_path, name) { if (this.look !== name) log.push('change'); this.look = name; this.lookAmount = 100; },
      setLookAmount(v) { if (this.lookAmount !== v) log.push('change'); this.lookAmount = v; },
      preview: async () => ({ pixels: null, width: 1, height: 1 }),
    };
    globalThis.live.command = async (k) => (k === 'instances' ? [{ op: 'toneequal', owner: null, priority: 0, name: '', enabled: toneequal }]
      : k === 'agxAuto' ? { black_ev: -8, white_ev: 4 } : k === 'toneequalAuto' ? 0.5 : k === 'getParams' ? { modules: { 'toneequal@0': { params: { exposure_boost: boost } } } } : {});
    await f({ s, step: async () => {}, mutate: (g) => g(), touched: () => {} }).catch((e) => log.push(e.message));
    return log;
  };
  try {
    assert.deepEqual(await run((c) => real.setAdjustments(c, { values: { exposure: 0 } })), []);
    assert.deepEqual(await run((c) => real.setAdjustments(c, { values: { exposure: 1 } })), ['end', 'change']);
    assert.deepEqual(await run((c) => real.auto(c, { tool: 'agx_levels' })), [], 'the levels it has');
    const off = await run((c) => real.auto(c, { tool: 'toneequal_exposure' }), { toneequal: false });
    assert.equal(off.length, 1); assert.match(off[0], /^tone equalizer is off/);
    assert.deepEqual(await run((c) => real.auto(c, { tool: 'toneequal_exposure' })), ['end', 'change']);
    assert.deepEqual(await run((c) => real.auto(c, { tool: 'toneequal_exposure' }), { boost: 0.5 }), [], 'the boost it has');
    globalThis.live.measured = null;
    assert.deepEqual(await run((c) => real.auto(c, { tool: 'tone' })), ['the photo has nothing to measure']);
    globalThis.live.measured = { contrast: 0.3 };
    assert.deepEqual(await run((c) => real.auto(c, { tool: 'tone' })), ['end', 'change']);
    assert.deepEqual(await run((c) => real.look(c, { path: '/w', name: 'Warm' }), { look: 'Warm' }), []);
    assert.deepEqual((await run((c) => real.look(c, { path: '/w', name: 'Warm', amount: 40 }), { look: 'Warm' })), ['end', 'change']);
    assert.deepEqual((await run((c) => real.look(c, { path: '/w', name: 'Warm' })))[0], 'end');
  } finally { globalThis.live.command = was; }
});

test('a call that comes while the window changes photos is told so', async () => {
  tools();
  const app = fakeApp(); app.s.closing = true; app.epochNow = null;
  const { call } = host(app);
  for (const [i, tool] of ['photo_info', 'get_adjustments', 'set_adjustments', 'settle'].entries())
    assert.equal(textOf(await call(i + 1, tool, { values: { exposure: 1 } })), refusal('switching'), tool);
  assert.deepEqual(app.u.past, []);
});

test('photo_info runs whenever there is a photo and an engine', async () => {
  tools();
  for (const reason of ['userAuto', 'userDrag', 'paste', 'ai', 'crop', 'dialog']) {
    const app = fakeApp(); app.reasons.add(reason);
    assert.deepEqual(json(await host(app).call(1, 'photo_info', {})), { open: true, imgid: 7 }, reason);
  }
  const app = fakeApp(); app.reasons.add('restarting');
  assert.equal(textOf(await host(app).call(1, 'photo_info', {})), refusal('restarting'));
});

// ------------------------------------------------------------------ App.tsx

// the source with comments, strings, template text and regular expressions
// blanked, same length, so offsets, braces and parentheses are the code's own.
// Templates nest (`${ `...` }`) and JSX has `/>`, which the simpler blanker in
// verify/mcp-host-allowlist.test.mjs does not need to read
function blank(src) {
  const out = [...src];
  let i = 0;
  const wipe = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '; };
  const REGEX_AFTER = '(,=:[!&|?{;+-*%~^';
  function code(inTemplate) {
    let depth = 0, prev = '';
    while (i < src.length) {
      const c = src[i], n = src[i + 1];
      if (c === '/' && n === '/') { const e = src.indexOf('\n', i), stop = e < 0 ? src.length : e; wipe(i, stop); i = stop; continue; }
      if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2), stop = e < 0 ? src.length : e + 2; wipe(i, stop); i = stop; continue; }
      if (c === '"' || c === "'") {
        const s = ++i;
        while (i < src.length && src[i] !== c && src[i] !== '\n') i += src[i] === '\\' ? 2 : 1;
        wipe(s, i); i++; prev = c; continue;
      }
      if (c === '`') { template(); prev = '`'; continue; }
      if (c === '/' && (prev === '' || REGEX_AFTER.includes(prev) || /\b(return|typeof|case|void|yield|await|in|of)$/.test(src.slice(Math.max(0, i - 8), i).trimEnd()))) {
        let k = i + 1, cls = false;
        while (k < src.length && src[k] !== '\n' && (cls || src[k] !== '/')) { if (src[k] === '\\') k++; else if (src[k] === '[') cls = true; else if (src[k] === ']') cls = false; k++; }
        if (src[k] === '/') { wipe(i + 1, k); i = k + 1; while (/[a-z]/.test(src[i] ?? '')) i++; prev = '/'; continue; }
      }
      if (c === '{') depth++;
      else if (c === '}') { if (inTemplate && depth === 0) return; depth--; }
      if (!/\s/.test(c)) prev = c;
      i++;
    }
  }
  function template() {
    let s = ++i;
    while (i < src.length) {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '`') { wipe(s, i); i++; return; }
      if (src[i] === '$' && src[i + 1] === '{') { wipe(s, i); i += 2; code(true); i++; s = i; continue; }
      i++;
    }
    wipe(s, i);
  }
  code(false);
  return out.join('');
}

const app = readFileSync(root + 'app/src/App.tsx', 'utf8');

// the body of `const name = (...) => {` up to the first `needle`
function bodyUntil(name, needle) {
  const start = app.indexOf(`const ${name} = `);
  assert.ok(start >= 0, `App.tsx has no ${name}`);
  const at = app.indexOf(needle, start);
  assert.ok(at > start, `${name} has no ${needle}`);
  return app.slice(start, at);
}

test('App.tsx bumps the user-edit counter where the user changes the photo', () => {
  assert.match(bodyUntil('record', 'holdRecord.current) return'), /userEdits\.current\+\+/, 'record, before its holdRecord return');
  assert.match(bodyUntil('restore', 's.setMany('), /userEdits\.current\+\+/, 'restore (undo, redo, History jump)');
  assert.match(bodyUntil('stepHistory', 'pauseForPaste()'), /userEdits\.current\+\+/, 'stepHistory, which undoes a pasted step without restore');
  assert.match(bodyUntil('restoreEngine', 'lost.current;'), /userEdits\.current\+\+/, 'the start of an engine restore');
  assert.match(app.slice(app.indexOf('if (e.state === "down")'), app.indexOf('if (e.state === "failed")')), /userEdits\.current\+\+/, 'the engine going down');
  assert.match(bodyUntil('compressHistory', 's.compressHistory()'), /userEdits\.current\+\+/, 'compress history');
  const drag = app.slice(app.indexOf('onDragPoints={'), app.indexOf('onWheelAdjust={', app.indexOf('onDragPoints={')));
  assert.match(drag, /\.then\([^]*record\([^\n]*gesture\);\s*s\.setFields\(/, 'Graduated density: recorded inside the then, before setFields');
});

test('App.tsx busy() names every reason the design lists', () => {
  const at = app.indexOf('busy: (ignore) =>');
  const body = app.slice(at, app.indexOf('pushStep:', at));
  for (const flag of ['s.closed', 's?.closing', 'lost.current', 'holdRecord.current', 'tonePending.current', 'autoPending.current', 'wbTarget.current',
    'dragging.current', 'pastingRef.current', 'aiBusyRef.current', 'croppingRef.current', 'MODAL_OPEN'])
    assert.ok(body.includes(flag), `busy() checks ${flag}`);
  assert.ok(body.includes('s.closed && !lost.current'), 'a photo whose engine died is coming back, not closed');
  const order = ['"noPhoto"', '"switching"', '"restarting"', '"userAuto"', '"userDrag"', '"paste"', '"ai"', '"crop"', '"dialog"'].map((r) => body.indexOf(r));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in the design\'s order');
  assert.match(app, /const MODAL_OPEN = "\.modal-backdrop, /);
  assert.equal(app.match(/document\.querySelector\(MODAL_OPEN\)/g)?.length, 2, 'the menus and busy() share the selector');
  // the step is the bridge's own push, not record, and leaves the baseline to the tool
  const push = app.slice(app.indexOf('pushStep: (label) =>'), app.indexOf('finishStep:', app.indexOf('pushStep: (label) =>')));
  assert.ok(/pushAside\(undo\.current/.test(push) && !/\brecord\(/.test(push) && !/endBaseline\(/.test(push));
});

// Session's mutating methods (session.ts): every change to the photo's edit,
// its masks, spots, layers, modules, look and view. Only App.tsx is scanned:
// other components reach the Session through App's handlers, and a mutator
// called elsewhere is not checked here
const MUTATORS = ['set', 'setMany', 'setFields', 'setShapes', 'setLiquify', 'setSpots', 'setLayers', 'setCustomHsl',
  'setAdvancedEnabled', 'setLook', 'setLookAmount', 'setFill', 'setHidden', 'setInvert', 'setLocal', 'setLocalMany',
  'setMaskModuleFlags', 'setMaskStates', 'setModuleOrder', 'setModuleState', 'setOpacity', 'setRefine', 'addLayer',
  'addMask', 'addMaskModule', 'addModule', 'addNamedModule', 'removeLayer', 'removeMaskModule', 'renameMask',
  'deleteMask', 'duplicateMask', 'resetAdvanced', 'resetMaskAdjustments', 'resetModules', 'restoreAdvanced',
  'restoreInstances', 'restoreLiquify', 'rgbcurveSetValues', 'switchModule', 'pasteAdvanced', 'importModulePreset',
  'instanceAction', 'applyPreset', 'disableOtherToneMappers', 'compressHistory', 'bypass', 'inheritUndo'];
// (turned and turnedTo only compute the entries changeMany then records)
const MUTATOR = new RegExp(`(?:\\bs|session\\.current|\\bsess)\\s*\\??!?\\s*\\.\\s*(${MUTATORS.join('|')})\\s*\\(`, 'g');
const REVIEWED = {
  // a new photo's defaults as it opens (openFile): a call on the previous photo stops on the session change
  'openFileNow:setMany': 'new-photo defaults', 'openFileNow:setCustomHsl': 'new-photo defaults',
  'matchNewPhoto:setMany': 'new-photo defaults, while nothing is edited',
  // a roll calibration's background sessions, during a paste (busy: paste)
  'convert:setMany': 'background session',
  // follows a recorded drag (onDragParams records)
  'onCommitParams:setFields': 'after a recorded drag',
  // zoneEdit records before it calls back
  'onTransition:setShapes': 'zoneEdit records', 'onLocal:setLocal': 'zoneEdit records',
  'onOpacity:setOpacity': 'zoneEdit records', 'onEdge:setRefine': 'zoneEdit records',
  // createShape records the AI selection's step just before
  'selectAi:setInvert': 'createShape records', 'selectAi:setRefine': 'createShape records',
  // a helper: its callers (negative conversion, film simulation, preset apply) record first
  'offUnmapped:setModuleState': 'callers record first',
  // a paste's reopened photo takes the undo stack over (paste: busy)
  'openFileNow:inheritUndo': 'paste reopen',
  // a module switched off for the moment (crop shown whole, Auto's overview): the view, not the edit
  '*:bypass': 'view only',
};
// how a handler's block is introduced: `const name = (...) =>`, a JSX prop
// `onName={`, a method `name: (...) =>`, `s.onName = (...) =>`, `function name`
const NAMES = [/(?:^|\s)(?:const|let)\s+(\w+)\s*=[^=][^]*$/, /\b(on\w+)\s*=$/, /(?:^|[\s,])(\w+)\s*:\s*(?:async\s*)?\([^]*=>$/,
  /\bs\.(on\w+)\s*=\s*[^]*=>$/, /\bfunction\s+(\w+)/];

// the innermost brace block around `at` that a handler introduces; blocks of
// `if`, `try`, `.then(() => {` and the like are looked through
function handlerOf(code, at) {
  const stack = [];
  for (let k = 0; k < at; k++) { if (code[k] === '{') stack.push(k); else if (code[k] === '}') stack.pop(); }
  for (let n = stack.length - 1; n >= 0; n--) {
    const open = stack[n];
    // back to the statement's start; braces inside a parameter list (a type) are skipped
    let h = open - 1, paren = 0;
    for (; h >= 0; h--) {
      const c = code[h];
      if (c === ')') paren++;
      else if (c === '(') paren--;
      else if (paren <= 0 && ';{}'.includes(c)) break;
    }
    const header = code.slice(h + 1, open).trim();
    for (const r of NAMES) { const m = header.match(r); if (m) return { name: m[1], from: open }; }
  }
  return { name: '?', from: at };
}

export function unrecorded(src) {
  const code = blank(src), out = [];
  for (const m of code.matchAll(MUTATOR)) {
    const line = code.slice(0, m.index).split('\n').length;
    const { name, from } = handlerOf(code, m.index);
    // the component itself is no handler: a record far above does not count
    if (name !== 'App' && /\brecord\s*\(|userEdits\.current\+\+/.test(code.slice(from, m.index))) continue;
    const key = `${name}:${m[1]}`;
    if (!REVIEWED[key] && !REVIEWED[`*:${m[1]}`]) out.push(`${line}: ${key}`);
  }
  return out;
}

test('the App.tsx scan reads its handlers', () => {
  assert.deepEqual(unrecorded('const a = () => {\n  record(["x"]);\n  s.setMany(e);\n};'), []);
  assert.deepEqual(unrecorded('const a = () => {\n  s.setMany(e);\n};'), ['2: a:setMany']);
  assert.deepEqual(unrecorded('const a = () => { record(["x"]); };\nconst b = () => {\n  s.setFields(1);\n};'), ['3: b:setFields']);
  assert.deepEqual(unrecorded('onDragPoints={(p) => {\n  void x.then((r) => {\n    userEdits.current++;\n    s.setFields(a);\n  });\n}}'), []);
  assert.deepEqual(unrecorded('onDragPoints={(p) => {\n  void x.then((r) => {\n    s.setFields(a);\n  });\n}}'), ['3: onDragPoints:setFields']);
});

test('every Session mutator App.tsx calls in a handler comes after record or a userEdits bump, or is reviewed', () => {
  assert.deepEqual(unrecorded(app), []);
  // a reviewed entry that no longer matches anything goes
  const code = blank(app);
  for (const key of Object.keys(REVIEWED)) {
    const [, mutator] = key.split(':');
    assert.ok(new RegExp(`\\.${mutator}\\(`).test(code), `reviewed ${key} is stale`);
  }
});

test('apply_preset, set_module, auto, and apply_film_simulation resolve History step labels', async () => {
  const s = fakeSession();
  // apply_preset looks up the preset by id or name and falls back to raw name when missing
  assert.equal(await TOOLS.apply_preset.label(s, { name: 'p1' }), 'Warm');
  assert.equal(await TOOLS.apply_preset.label(s, { name: 'Warm' }), 'Warm');
  assert.equal(await TOOLS.apply_preset.label(s, { name: 'Missing' }), 'Missing');

  // set_module uses translated layout title for known op and raw op otherwise
  assert.equal(TOOLS.set_module.label(s, { op: 'exposure' }), '[Exposure]');
  assert.equal(TOOLS.set_module.label(s, { op: 'custom_op' }), 'custom_op');

  // auto maps known tools to i18n keys and falls back to tool string
  assert.equal(TOOLS.auto.label(s, { tool: 'tone' }), 'fields.history.assistantAutoTone');
  assert.equal(TOOLS.auto.label(s, { tool: 'unknown' }), 'unknown');

  // apply_film_simulation uses off label when enabled === false
  assert.equal(TOOLS.apply_film_simulation.label(s, { enabled: false }), 'fields.history.assistantFilmOff');
  assert.equal(TOOLS.apply_film_simulation.label(s, { enabled: true }), 'app.panel.filmSimulation');
});

test('apply_preset runs through makeHost with resolved label and apply_look validates arguments', async () => {
  tools({ applyPreset: async (ctx) => { ctx.mutate(() => ctx.s.setMany([['exposure', 0.4]])); return { ok: true }; } });
  const app = fakeApp();
  const { call } = host(app);

  const okReply = await call(1, 'apply_preset', { name: 'p1' });
  assert.equal(okReply.isError, false);
  assert.deepEqual(app.u.past.map((x) => x.label), ['fields.history.assistant:Warm']);

  // apply_look rejects missing name, missing path, and out-of-range amount before mutating
  assert.match(textOf(await call(2, 'apply_look', { path: '/x.cube' })), /needs a name/);
  assert.match(textOf(await call(3, 'apply_look', { name: 'L' })), /file was not found/);
  assert.match(textOf(await call(4, 'apply_look', { name: 'L', path: '/x.cube', amount: 150 })), /0 to 100/);
  assert.match(textOf(await call(5, 'apply_look', { name: 'L', path: '/x.cube', amount: -1 })), /0 to 100/);
});
