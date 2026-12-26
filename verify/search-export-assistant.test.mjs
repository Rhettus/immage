// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for localSearch.ts (abort before/during/after request,
// pendingMetadata, result mapping), useExportFormats.ts (retry after failure,
// caching), assistantInfo.ts (event-before-initial-read ordering, refresh,
// unmount), and clipStatus.ts (allRemote computation and error fallback).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const exportFormatsUrl = new URL('../app/src/useExportFormats.ts', import.meta.url).href;
const assistantInfoUrl = new URL('../app/src/assistantInfo.ts', import.meta.url).href;

const reactStub = `
  const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useEffect = (f, d) => h().effect(f, d);
  export const useCallback = (f, d) => h().callback(f, d);
`;

const listeners = new Map();
globalThis.__invoke = async () => ({});
globalThis.__listen = async (event, cb) => {
  listeners.set(event, cb);
  return () => { if (listeners.get(event) === cb) listeners.delete(event); };
};

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && (ctx.parentURL === exportFormatsUrl || ctx.parentURL === assistantInfoUrl)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(reactStub), shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') {
      return { url: 'data:text/javascript,export const listen=(e,cb)=>globalThis.__listen(e,cb);', shortCircuit: true };
    }
    if (spec === '@immporter/api') {
      return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    }
    if (spec.startsWith('@tauri-apps/')) {
      return { url: 'data:text/javascript,export default {};', shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const LS = await import('../app/src/localSearch.ts');
const EF = await import(exportFormatsUrl);
const AI = await import(assistantInfoUrl);
const CS = await import('../app/src/clipStatus.ts');

const ES = await import('../app/src/exportSettings.ts');

const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

function mountHook(fn) {
  const slots = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  let value;
  const render = (...args) => {
    let at = 0;
    const effects = [];
    globalThis.__hooks = {
      state(init) {
        const i = at++;
        if (!(i in slots)) slots[i] = { v: typeof init === 'function' ? init() : init };
        return [slots[i].v, (n) => { slots[i].v = typeof n === 'function' ? n(slots[i].v) : n; }];
      },
      callback(f, d) {
        const i = at++;
        if (!slots[i] || !d || !same(slots[i].d, d)) slots[i] = { f, d };
        return slots[i].f;
      },
      effect(f, d) {
        const i = at++;
        if (!slots[i] || !d || !same(slots[i].d, d)) {
          effects.push(() => { slots[i]?.off?.(); slots[i] = { d, off: f() }; });
        }
      },
    };
    value = fn(...args);
    for (const run of effects) run();
    return value;
  };
  const unmount = () => { for (const s of slots) if (s?.off) { s.off(); s.off = null; } };
  return { render, unmount };
}

test('localSearch: abort before request, abort during request sends cancel, and maps hits cleanly', async () => {
  const baseQuery = { text: 'sunset', mode: 'smart', scope: 'library', source: 'local', dateFrom: '', dateTo: '' };
  const emptyFilter = { minRating: 0, onlyEdited: false, labels: [], rejected: 'hide' };

  // 1. Aborted before request (while waiting on pendingMetadata) never calls local_search.
  const calls = [];
  globalThis.__invoke = async (command, args) => { calls.push({ command, args }); return { items: [], next: null }; };
  const ac1 = new AbortController();
  ac1.abort();
  await assert.rejects(
    LS.localSearch(baseQuery, emptyFilter, '', true, null, ac1.signal, undefined, [Promise.resolve()]),
    /Search cancelled/,
  );
  assert.deepEqual(calls, []);

  // 2. Aborted mid-flight sends local_search_cancel with the matching request id and throws even if search resolves.
  let resolveSearch;
  globalThis.__invoke = (command, args) => {
    calls.push({ command, args });
    if (command === 'local_search') return new Promise((r) => { resolveSearch = r; });
    return Promise.resolve({});
  };
  const ac2 = new AbortController();
  const p = LS.localSearch(baseQuery, emptyFilter, '/photos', true, null, ac2.signal);
  await flush();
  assert.equal(calls.length, 1);
  const reqId = calls[0].args.requestId;
  ac2.abort();
  await flush();
  assert.deepEqual(calls[1], { command: 'local_search_cancel', args: { requestId: reqId } });
  resolveSearch({ items: [], next: null });
  await assert.rejects(p, /Search cancelled/);

  // 3. Normal search maps localIndex and indexOnly; helpers detect error markers.
  globalThis.__invoke = async (cmd) => {
    assert.equal(cmd, 'local_search');
    return {
      items: [
        { image: { imgid: 1, path: '/a.jpg' }, asset_id: 'a1', variant_id: 'v1', subject: 'edited', index_only: true },
        { image: { imgid: 2, path: '/b.jpg' } },
      ],
      next: 'cursor-2',
    };
  };
  const res = await LS.localSearch(baseQuery, emptyFilter, '', false, null, new AbortController().signal);
  assert.equal(res.next, 'cursor-2');
  assert.deepEqual(res.items[0].localIndex, { assetId: 'a1', variantId: 'v1', subject: 'edited' });
  assert.equal(res.items[0].indexOnly, true);
  assert.equal(res.items[1].localIndex, undefined);
  assert.equal(res.items[1].indexOnly, undefined);
  assert.equal(LS.indexChanged('index-changed: rescan'), true);
  assert.equal(LS.similarUnavailable('similar-unavailable'), true);
  assert.deepEqual(LS.similarSearch({ ...baseQuery, source: 'both', scope: 'folder', mode: 'metadata' }), {
    ...baseQuery, source: 'local', scope: 'library', mode: 'smart', text: '',
  });
});

test('useExportFormats: retries after a failed probe and caches once succeeded', async () => {
  let calls = 0;
  globalThis.__invoke = async (cmd) => {
    assert.equal(cmd, 'export_formats');
    calls++;
    if (calls === 1) throw new Error('engine starting');
    return { formats: { jpeg: [8], png: [8, 16] } };
  };

  // First call fails -> returns null and clears cache so retry runs.
  assert.equal(await EF.exportSupport(), null);
  assert.equal(calls, 1);

  // Second call succeeds -> cached for subsequent callers.
  const f1 = await EF.exportSupport();
  assert.deepEqual(f1, { jpeg: [8], png: [8, 16] });
  assert.equal(calls, 2);

  const f2 = await EF.exportSupport();
  assert.deepEqual(f2, f1);
  assert.equal(calls, 2, 'successful probe must be cached');

  const h = mountHook(() => EF.useExportFormats());
  h.render();
  await flush();
  assert.deepEqual(h.render(), f1);
  h.unmount();
});

test('useAssistantInfo: event arriving before initial read wins, refresh updates, unmount cleans up', async () => {
  let resolveInitial;
  let calls = 0;
  globalThis.__invoke = (cmd) => {
    assert.equal(cmd, 'assistant_window');
    calls++;
    if (calls === 1) return new Promise((r) => { resolveInitial = r; });
    if (calls === 2) return Promise.resolve({ enabled: false, connected: false, port: 0 });
    return Promise.reject(new Error('unavailable'));
  };

  const h = mountHook(() => AI.useAssistantInfo());
  assert.equal(h.render().info, null);

  // Live event arrives before the initial read resolves.
  listeners.get('assistant-state')({ payload: { enabled: true, connected: true, port: 9123 } });
  assert.equal(h.render().info.port, 9123);

  // Stale initial read resolves afterwards -> must not overwrite the newer event.
  resolveInitial({ enabled: true, connected: false, port: 1111 });
  await flush();
  assert.equal(h.render().info.port, 9123, 'stale initial read must not clobber live event');

  // refresh() updates state and returns the new info; failed refresh returns null.
  const refreshed = await h.render().refresh();
  assert.equal(refreshed.enabled, false);
  assert.equal(h.render().info.enabled, false);
  assert.equal(await h.render().refresh(), null);

  h.unmount();
  await flush();
  assert.equal(listeners.has('assistant-state'), false, 'unmount unsubscribes assistant-state');
});

test('clipStatus: computes allRemote accurately and returns known:false on error', async () => {
  globalThis.__invoke = async () => ({
    model_installed: false,
    model: { downloading: true },
    remote_clip: true,
    clip_providers: [{ provider: 'accelerator' }, { provider: 'immich' }],
  });
  assert.deepEqual(await CS.loadClipState(), {
    known: true,
    installed: false,
    downloading: true,
    remoteClip: true,
    allRemote: true,
  });

  // Mixed local + remote -> allRemote is false.
  globalThis.__invoke = async () => ({
    model_installed: true,
    model: { downloading: false },
    remote_clip: true,
    clip_providers: [{ provider: 'accelerator' }, { provider: 'local' }],
  });
  assert.equal((await CS.loadClipState()).allRemote, false);

  // Empty providers -> allRemote is false.
  globalThis.__invoke = async () => ({
    model_installed: false,
    model: { downloading: false },
    remote_clip: false,
    clip_providers: [],
  });
  assert.equal((await CS.loadClipState()).allRemote, false);

  // Error -> known: false.
  globalThis.__invoke = async () => { throw new Error('offline'); };
  assert.deepEqual(await CS.loadClipState(), {
    known: false,
    installed: false,
    downloading: false,
    remoteClip: false,
    allRemote: false,
  });
});

test('an answer for all the rest never gives two photos of one export the same file', () => {
  // the first photo of a name follows the answer
  for (const all of ['overwrite', 'skip', 'unique']) assert.equal(ES.restChoice(all, true, false), all);
  // a second one would replace the first one's new file
  assert.equal(ES.restChoice('overwrite', true, true), 'unique');
  assert.equal(ES.restChoice('overwrite', false, true), 'unique');
  // or be skipped for a file that was not there before
  assert.equal(ES.restChoice('skip', false, true), 'unique');
  assert.equal(ES.restChoice('skip', true, true), 'skip');
});
