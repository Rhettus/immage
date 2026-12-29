// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for updates.ts (state machine, skipVersion, autoCheck,
// installUpdate, engineGone, install timeout) and UpdateBanner.tsx.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const reactPath = require.resolve('react');
const reactDomServerPath = require.resolve('react-dom/server');
const { transformSync } = await import(require.resolve('rolldown/experimental'));

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=async(c,a)=>globalThis.__invoke(c,a);', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-updater') return { url: 'data:text/javascript,export const check=(o)=>globalThis.__check(o);', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-process') return { url: 'data:text/javascript,export const relaunch=()=>globalThis.__relaunch();', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-opener') return { url: 'data:text/javascript,export const openUrl=(u)=>globalThis.__openUrl(u);', shortCircuit: true };
    if (spec === 'react') return next(reactPath, ctx);
    if (spec === 'react-dom/server') return next(reactDomServerPath, ctx);
    if (spec.startsWith('./') || spec.startsWith('../')) {
      for (const ext of ['.ts', '.tsx']) {
        const url = new URL(spec + ext, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const p = fileURLToPath(url);
    const raw = withNodeLocales(url, readFileSync(p, 'utf8'))
      .replace(/\bimport\.meta\.env\.DEV\b/g, 'Boolean(globalThis.__DEV)');
    const out = transformSync(p, raw, { jsx: { runtime: 'automatic' } });
    if (out.errors?.length) throw Error(JSON.stringify(out.errors));
    return { format: 'module', source: out.code, shortCircuit: true };
  },
});

globalThis.__DEV = false;
globalThis.__invoke = async () => ({});
globalThis.__check = async () => null;
globalThis.__relaunch = async () => {};
globalThis.__openUrl = async () => {};
globalThis.window = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};
if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }, configurable: true });

const reactCjs = require('react');
const origSyncStore = reactCjs.useSyncExternalStore;
reactCjs.useSyncExternalStore = (sub, get, srv) => origSyncStore(sub, get, srv ?? get);
const React = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { settings } = await import('../app/src/settings.ts');
const U = await import('../app/src/updates.ts');
const { UpdateBanner } = await import('../app/src/UpdateBanner.tsx');

function readState() {
  let snap;
  function Probe() { snap = { state: U.useUpdate(), shown: U.useBannerShown() }; return null; }
  renderToStaticMarkup(React.createElement(Probe));
  return snap;
}
function renderBanner() {
  return renderToStaticMarkup(React.createElement(UpdateBanner, { prepare: async () => {} }));
}
function clearSettings() {
  for (const k of settings.keys()) settings.remove(k);
}
function fakeUpdate(version, extra = {}) {
  const closed = { count: 0 };
  return {
    version,
    body: extra.body ?? `Notes for ${version}`,
    closed,
    async close() { closed.count++; },
    async download(cb) {
      if (extra.download) return extra.download(cb);
      cb({ event: 'Started', data: { contentLength: 10_000_000 } });
      cb({ event: 'Progress', data: { chunkLength: 5_000_000 } });
      cb({ event: 'Progress', data: { chunkLength: 5_000_000 } });
    },
    async install() {
      if (extra.install) return extra.install();
    },
  };
}

test('checkForUpdate: current, available, error handling, later(), and skipVersion()', async () => {
  clearSettings();
  // No update -> current
  globalThis.__check = async () => null;
  await U.checkForUpdate(true);
  assert.equal(readState().state.kind, 'current');
  assert.equal(readState().shown, false);
  assert.ok(U.lastChecked() > 0);
  assert.equal(renderBanner(), '');

  // Error: asked=false returns to idle silently; asked=true shows failed
  globalThis.__check = async () => { throw 'offline'; };
  await U.checkForUpdate(false);
  assert.equal(readState().state.kind, 'idle');
  await U.checkForUpdate(true);
  assert.deepEqual(readState().state, { kind: 'failed', message: 'offline', update: null, engineGone: false });
  assert.equal(readState().shown, false, 'failed check with no update does not show the banner');

  // Update available -> shown, then later() hides it
  const u1 = fakeUpdate('0.55.0');
  globalThis.__check = async () => u1;
  await U.checkForUpdate(false);
  assert.equal(readState().state.kind, 'available');
  assert.equal(readState().shown, true);
  assert.match(renderBanner(), /0\.55\.0/);
  U.later();
  assert.equal(readState().shown, false);
  assert.equal(renderBanner(), '');

  // skipVersion() skips 0.55.0 on background checks, but asked=true still shows it
  U.skipVersion();
  const u1Again = fakeUpdate('0.55.0');
  globalThis.__check = async () => u1Again;
  await U.checkForUpdate(false);
  assert.equal(readState().state.kind, 'current');
  assert.equal(u1.closed.count, 1, 'previous update handle closed');
  assert.equal(u1Again.closed.count, 1, 'skipped update handle closed');

  const u1Manual = fakeUpdate('0.55.0');
  globalThis.__check = async () => u1Manual;
  await U.checkForUpdate(true);
  assert.equal(readState().state.kind, 'available', 'manual check shows even a skipped version');
  assert.equal(readState().shown, true);
});

test('autoCheck: respects preference, 24h cooldown, and DEV flag', async () => {
  clearSettings();
  let calls = 0;
  globalThis.__check = async () => { calls++; return null; };

  // Disabled via preference
  U.storeAutoCheck(false);
  assert.equal(U.loadAutoCheck(), false);
  U.autoCheck();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 0);

  // Enabled, but DEV build
  U.storeAutoCheck(true);
  globalThis.__DEV = true;
  U.autoCheck();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 0);
  globalThis.__DEV = false;

  // Enabled, checked recently -> skipped
  settings.set('immage.updates.lastCheck', String(Date.now() - 1000));
  U.autoCheck();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls, 0);

  // Checked > 24h ago -> runs
  settings.set('immage.updates.lastCheck', String(Date.now() - 25 * 3600 * 1000));
  U.autoCheck();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 1);
});

test('installUpdate: download failure allows retry, prepare timeout keeps engineGone=false, install timeout/failure sets engineGone=true', async () => {
  clearSettings();
  const origWin = globalThis.window;
  const timers = new Map();
  let tid = 1;
  globalThis.window = {
    setTimeout: (fn) => { const id = tid++; timers.set(id, fn); return id; },
    clearTimeout: (id) => { timers.delete(id); },
  };
  try {
    // 1) Download fails -> engineGone=false, banner offers Try Again
    let attempt = 0;
    let prepareCalls = 0;
    const u = fakeUpdate('0.56.0', {
      async download(cb) {
        attempt++;
        if (attempt === 1) throw 'network drop';
        cb({ event: 'Started', data: { contentLength: 2_000_000 } });
        cb({ event: 'Progress', data: { chunkLength: 2_000_000 } });
      },
      install: () => new Promise(() => {}), // hangs so we can test install timeout below
    });
    globalThis.__check = async () => u;
    await U.checkForUpdate(true);
    await U.installUpdate(async () => { prepareCalls++; });
    assert.deepEqual(readState().state, { kind: 'failed', message: 'network drop', update: u, engineGone: false });
    assert.equal(prepareCalls, 0, 'prepare must not run when download fails');
    assert.match(renderBanner(), /Try Again/);

    // 2) Retry proceeds past download; hanging prepare() times out with engineGone=false
    // and what is still queued is told so, and shots are allowed again
    let givenUp, resumed = 0;
    const p1 = U.installUpdate((g) => { givenUp = g; prepareCalls++; return new Promise(() => {}); }, { resume: () => { resumed++; } });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(readState().state.kind, 'installing');
    assert.equal(timers.size, 1);
    for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
    await p1;
    assert.equal(readState().state.kind, 'failed');
    assert.equal(readState().state.message, 'the install did not finish');
    assert.equal(readState().state.engineGone, false);
    assert.equal(prepareCalls, 1);
    assert.equal(givenUp(), true);
    assert.equal(resumed, 1);

    // 3) Retry succeeds in prepare(), then hanging update.install() times out with engineGone=true
    const p2 = U.installUpdate(async () => { prepareCalls++; });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(timers.size, 1);
    for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
    await p2;
    assert.equal(readState().state.kind, 'failed');
    assert.equal(readState().state.message, 'the install did not finish');
    assert.equal(readState().state.engineGone, true);
    const html = renderBanner();
    assert.match(html, /Relaunch/);
    assert.doesNotMatch(html, /Try Again/);

    // 4) Retrying installUpdate when engineGone=true must be a no-op
    await U.installUpdate(async () => { prepareCalls++; });
    assert.equal(prepareCalls, 2, 'cannot retry install after engine is gone');

    // 5) relaunch() flushes settings and invokes processRelaunch
    let relaunched = 0;
    globalThis.__relaunch = async () => { relaunched++; };
    await U.relaunch();
    assert.equal(relaunched, 1);
  } finally {
    globalThis.window = origWin;
  }
});

test('installUpdate: work still running is asked about before the download and before the engine stops', async () => {
  const u = fakeUpdate('0.57.0', { download: async () => { steps.push('download'); }, install: async () => { steps.push('install'); } });
  let steps = [], answers = [];
  const run = () => U.installUpdate(async () => { steps.push('prepare'); }, {
    mayStop: async () => { steps.push('ask'); return answers.shift(); },
    resume: () => { steps.push('resume'); },
  });
  globalThis.__check = async () => u;
  await U.checkForUpdate(true);
  // no: nothing is downloaded, and the update is still offered
  answers = [false];
  await run();
  assert.deepEqual([steps, readState().state.kind], [['ask'], 'available']);
  // work started during the download, and no to that
  steps = []; answers = [true, false];
  await run();
  assert.deepEqual([steps, readState().state.kind], [['ask', 'download', 'ask', 'resume'], 'available']);
  // a second click while the question is open does not start another install
  steps = []; answers = [false];
  await Promise.all([run(), run()]);
  assert.deepEqual(steps, ['ask']);
  // yes
  steps = []; answers = [true, true];
  await run();
  assert.deepEqual(steps, ['ask', 'download', 'ask', 'prepare', 'install']);
});
