// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for statsStore.ts (state persistence, useStatsData etag /
// notModified / dirty debounce / error-after-success / stale reply / indexing
// coverage poll / reload) and catalogStatsStore.ts (enabled gate, error after
// success, slow-reply seq guard, event throttle, jobs_running poll).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const statsStoreUrl = new URL('../app/src/statsStore.ts', import.meta.url).href;
const catalogStatsStoreUrl = new URL('../app/src/catalogStatsStore.ts', import.meta.url).href;

const reactStub = `
  const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useEffect = (f, d) => h().effect(f, d);
  export const useCallback = (f, d) => h().callback(f, d);
  export const useSyncExternalStore = (sub, get) => h().sync(sub, get);
`;

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && (ctx.parentURL === statsStoreUrl || ctx.parentURL === catalogStatsStoreUrl)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(reactStub), shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=async()=>null;', shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { settings } = await import('../app/src/settings.ts');
const M = await import('../app/src/statsModel.ts');
const S = await import(statsStoreUrl);
const C = await import(catalogStatsStoreUrl);
const { NO_STATS } = await import('../app/src/statsCatalog.ts');

// Deterministic fake clock for setTimeout / clearTimeout / setInterval / clearInterval / Date.now.
function makeClock() {
  let now = 10_000;
  let nextId = 1;
  const tasks = new Map();
  const orig = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    dateNow: Date.now,
  };
  globalThis.setTimeout = (fn, ms = 0) => {
    const id = nextId++;
    tasks.set(id, { fn, at: now + Math.max(0, ms), interval: null });
    return id;
  };
  globalThis.clearTimeout = (id) => { tasks.delete(id); };
  globalThis.setInterval = (fn, ms = 0) => {
    const id = nextId++;
    const step = Math.max(1, ms);
    tasks.set(id, { fn, at: now + step, interval: step });
    return id;
  };
  globalThis.clearInterval = (id) => { tasks.delete(id); };
  Date.now = () => now;
  return {
    advance(ms) {
      const target = now + ms;
      while (true) {
        let pick = null;
        for (const [id, t] of tasks) {
          if (t.at <= target && (!pick || t.at < pick.t.at)) pick = { id, t };
        }
        if (!pick) break;
        now = pick.t.at;
        if (pick.t.interval != null) pick.t.at = now + pick.t.interval;
        else tasks.delete(pick.id);
        pick.t.fn();
      }
      now = target;
    },
    pending() { return tasks.size; },
    restore() {
      globalThis.setTimeout = orig.setTimeout;
      globalThis.clearTimeout = orig.clearTimeout;
      globalThis.setInterval = orig.setInterval;
      globalThis.clearInterval = orig.clearInterval;
      Date.now = orig.dateNow;
    },
  };
}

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
        if (!(i in slots)) slots[i] = { kind: 'state', v: typeof init === 'function' ? init() : init };
        return [slots[i].v, (n) => { slots[i].v = typeof n === 'function' ? n(slots[i].v) : n; }];
      },
      ref(init) {
        const i = at++;
        if (!(i in slots)) slots[i] = { kind: 'ref', current: init };
        return slots[i];
      },
      callback(f, d) {
        const i = at++;
        if (!slots[i] || !d || !same(slots[i].d, d)) slots[i] = { kind: 'cb', f, d };
        return slots[i].f;
      },
      effect(f, d) {
        const i = at++;
        if (!slots[i] || !d || !same(slots[i].d, d)) {
          effects.push(() => { slots[i]?.off?.(); slots[i] = { kind: 'effect', d, off: f() }; });
        }
      },
      sync(sub, get) {
        const i = at++;
        if (!slots[i]) {
          const off = sub(() => {});
          slots[i] = { kind: 'sync', off };
        }
        return get();
      },
    };
    value = fn(...args);
    for (const run of effects) run();
    return value;
  };
  const unmount = () => {
    for (const s of slots) if (s?.off) { s.off(); s.off = null; }
  };
  return { render, unmount, current: () => value };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeStatsResponse(etag, coverageState = 'ready', extra = {}) {
  return {
    etag,
    coverage: { state: coverageState, indexed: 100, total: 100 },
    ...extra,
  };
}

function makeCatalogStats(jobsRunning = 0, photos = 42) {
  return {
    ...NO_STATS,
    jobs_running: jobsRunning,
    totals: { ...NO_STATS.totals, photos, sources: 1, online: 1 },
  };
}

test('statsStore: persists minRating, clamps bounds, and showStatsFolder preserves dates', () => {
  for (const k of settings.keys()) settings.remove(k);
  S.resetStatsState();
  assert.equal(S.loadMinRating(), M.DEFAULT_MIN_RATING);

  S.storeMinRating(99);
  assert.equal(S.loadMinRating(), 5);
  S.storeMinRating(0);
  assert.equal(S.loadMinRating(), 1);

  S.resetStatsState();
  assert.equal(S.getStatsState().filter.minRating, 1);

  S.setStatsState((s) => M.setMinRating(s, 3));
  assert.equal(settings.get('immage.stats.minRating'), '3');

  // No-op update does not fail and keeps reference.
  const before = S.getStatsState();
  S.setStatsState(before);
  assert.equal(S.getStatsState(), before);

  // showStatsFolder keeps existing date range while switching folder.
  S.setStatsState((s) => M.setScope(s, M.scopeOf(null, ['2024-01-01', '2024-12-31'])));
  S.showStatsFolder('/photos/trip');
  assert.deepEqual(S.getStatsState().scope, {
    kind: 'folder',
    folder: '/photos/trip',
    includeSubfolders: true,
    dates: ['2024-01-01', '2024-12-31'],
  });
  S.showStatsFolder(null);
  assert.deepEqual(S.getStatsState().scope, {
    kind: 'dateRange',
    from: '2024-01-01',
    to: '2024-12-31',
  });
});

test('useStatsData: etag reuse, notModified, dirty debounce, reload, error-after-success, and stale reply', async () => {
  const clock = makeClock();
  try {
    const queries = [];
    const dirtyListeners = new Set();
    let nextReply = () => Promise.resolve(makeStatsResponse('etag-1'));
    const api = {
      query(req) {
        queries.push(structuredClone(req));
        return nextReply(req);
      },
      onDirty(cb) {
        dirtyListeners.add(cb);
        return () => dirtyListeners.delete(cb);
      },
      coverage: async () => ({ state: 'ready', indexed: 100, total: 100 }),
      catalog: async () => NO_STATS,
      onCatalogEvent: () => () => {},
    };

    const st0 = M.initialState(4);
    const h = mountHook((s) => S.useStatsData(api, s, ['overview']));

    // Initial mount: loading -> ready with response.
    const d0 = h.render(st0);
    assert.equal(d0.phase, 'loading');
    assert.equal(queries.length, 1);
    assert.equal(queries[0].etag, undefined);
    await flush();
    const d1 = h.render(st0);
    assert.equal(d1.phase, 'ready');
    assert.equal(d1.response.etag, 'etag-1');

    // Multiple rapid dirty events debounce to one query after 1000 ms, sending the previous etag.
    nextReply = () => Promise.resolve({ notModified: true });
    for (const cb of dirtyListeners) cb();
    clock.advance(500);
    for (const cb of dirtyListeners) cb();
    clock.advance(999);
    h.render(st0);
    assert.equal(queries.length, 1, 'must wait a full quiet second after the last dirty event');

    clock.advance(1);
    h.render(st0);
    const d2 = h.render(st0);
    assert.equal(queries.length, 2);
    assert.equal(queries[1].etag, 'etag-1', 'unchanged request sends previous etag');
    assert.equal(d2.phase, 'refreshing');
    await flush();
    const d3 = h.render(st0);
    assert.equal(d3.phase, 'ready');
    assert.equal(d3.response.etag, 'etag-1', 'notModified preserves previous response');

    // reload() clears etag and forces a fresh response.
    nextReply = () => Promise.resolve(makeStatsResponse('etag-2'));
    d3.reload();
    h.render(st0);
    assert.equal(queries.length, 3);
    assert.equal(queries[2].etag, undefined, 'reload must omit etag');
    await flush();
    const d4 = h.render(st0);
    assert.equal(d4.phase, 'ready');
    assert.equal(d4.response.etag, 'etag-2');

    // Error after success keeps the previous response visible.
    nextReply = () => Promise.reject(new Error('db busy'));
    const st1 = M.setMinRating(st0, 5);
    h.render(st1);
    assert.equal(queries.length, 4);
    assert.equal(queries[3].etag, undefined, 'changed request omits old etag');
    await flush();
    const d5 = h.render(st1);
    assert.equal(d5.phase, 'error');
    assert.equal(d5.error, 'db busy');
    assert.equal(d5.response.etag, 'etag-2', 'previous response stays visible on error');

    // Stale reply from superseded request is ignored.
    const slow = deferred();
    const fast = deferred();
    let call = 0;
    nextReply = () => (++call === 1 ? slow.promise : fast.promise);
    const st2 = M.setMinRating(st0, 2);
    const st3 = M.setMinRating(st0, 3);
    h.render(st2);
    h.render(st3);
    fast.resolve(makeStatsResponse('etag-fast'));
    await flush();
    assert.equal(h.render(st3).response.etag, 'etag-fast');
    slow.resolve(makeStatsResponse('etag-stale'));
    await flush();
    assert.equal(h.render(st3).response.etag, 'etag-fast', 'stale reply must not overwrite newer response');

    h.unmount();
    assert.equal(dirtyListeners.size, 0, 'unmount unsubscribes onDirty');
  } finally {
    clock.restore();
  }
});

test('useStatsData: polls coverage every 2s while indexing and re-queries when indexing finishes', async () => {
  const clock = makeClock();
  try {
    let queryCount = 0;
    let covCalls = 0;
    const covReplies = [
      { state: 'indexing', indexed: 50, total: 100 },
      { state: 'ready', indexed: 100, total: 100 },
    ];
    const api = {
      async query() {
        queryCount++;
        return makeStatsResponse(`e-${queryCount}`, queryCount === 1 ? 'indexing' : 'ready');
      },
      onDirty: () => () => {},
      async coverage() {
        covCalls++;
        return covReplies.shift() ?? { state: 'ready', indexed: 100, total: 100 };
      },
      catalog: async () => NO_STATS,
      onCatalogEvent: () => () => {},
    };

    const st = M.initialState(4);
    const h = mountHook(() => S.useStatsData(api, st, ['overview']));
    h.render();
    await flush();
    const d1 = h.render();
    assert.equal(d1.coverage.state, 'indexing');
    assert.equal(queryCount, 1);

    // After 2s: first poll updates coverage, still indexing -> no re-query yet.
    clock.advance(2000);
    await flush();
    const d2 = h.render();
    assert.equal(covCalls, 1);
    assert.equal(d2.coverage.indexed, 50);
    assert.equal(queryCount, 1);

    // After another 2s: coverage becomes ready -> triggers re-query and stops polling.
    clock.advance(2000);
    await flush();
    const d3 = h.render();
    assert.equal(covCalls, 2);
    assert.equal(d3.coverage.state, 'ready');
    await flush();
    h.render();
    assert.equal(queryCount, 2);

    // No further polling once ready.
    clock.advance(6000);
    await flush();
    assert.equal(covCalls, 2);

    h.unmount();
  } finally {
    clock.restore();
  }
});

test('useCatalogStats: respects enabled gate, keeps stats on error, drops slow replies, throttles events, and polls while jobs run', async () => {
  const clock = makeClock();
  try {
    let catalogCalls = 0;
    const eventListeners = new Set();
    let nextCatalog = () => Promise.resolve(makeCatalogStats(0, 10));
    const api = {
      query: async () => makeStatsResponse('e'),
      onDirty: () => () => {},
      coverage: async () => ({ state: 'ready', indexed: 0, total: 0 }),
      catalog() {
        catalogCalls++;
        return nextCatalog();
      },
      onCatalogEvent(cb) {
        eventListeners.add(cb);
        return () => eventListeners.delete(cb);
      },
    };

    const h = mountHook((enabled) => C.useCatalogStats(api, enabled));

    // Disabled: no fetch, no listener.
    h.render(false);
    assert.equal(catalogCalls, 0);
    assert.equal(eventListeners.size, 0);

    // Enabled: fetches immediately and subscribes.
    h.render(true);
    assert.equal(catalogCalls, 1);
    assert.equal(eventListeners.size, 1);
    await flush();
    const r1 = h.render(true);
    assert.equal(r1.loading, false);
    assert.equal(r1.error, null);
    assert.equal(r1.stats.totals.photos, 10);

    // Multiple events inside REFETCH_MS fold into one trailing fetch.
    nextCatalog = () => Promise.resolve(makeCatalogStats(1, 20));
    for (const cb of eventListeners) { cb(); cb(); cb(); }
    assert.equal(catalogCalls, 1, 'throttled inside window');
    clock.advance(C.REFETCH_MS - 1);
    assert.equal(catalogCalls, 1);
    clock.advance(1);
    assert.equal(catalogCalls, 2);
    await flush();
    const r2 = h.render(true);
    assert.equal(r2.stats.totals.photos, 20);
    assert.equal(r2.stats.jobs_running, 1);

    // While jobs_running > 0, polls every REFETCH_MS.
    nextCatalog = () => Promise.resolve(makeCatalogStats(0, 25));
    clock.advance(C.REFETCH_MS);
    assert.equal(catalogCalls, 3);
    await flush();
    const r3 = h.render(true);
    assert.equal(r3.stats.totals.photos, 25);
    assert.equal(r3.stats.jobs_running, 0);

    // Once jobs_running === 0, stops polling.
    clock.advance(C.REFETCH_MS * 3);
    assert.equal(catalogCalls, 3);

    // Error after success keeps previous stats intact; reload() recovers.
    nextCatalog = () => Promise.reject(new Error('catalog locked'));
    r3.reload();
    assert.equal(catalogCalls, 4);
    await flush();
    const r4 = h.render(true);
    assert.equal(r4.error, 'catalog locked');
    assert.equal(r4.loading, false);
    assert.equal(r4.stats.totals.photos, 25, 'old stats stay visible on error');

    // Slow reply superseded by a newer reload is discarded.
    const slow = deferred();
    const fast = deferred();
    let seqCall = 0;
    nextCatalog = () => (++seqCall === 1 ? slow.promise : fast.promise);
    r4.reload();
    r4.reload();
    fast.resolve(makeCatalogStats(0, 99));
    await flush();
    assert.equal(h.render(true).stats.totals.photos, 99);
    slow.resolve(makeCatalogStats(0, 1));
    await flush();
    assert.equal(h.render(true).stats.totals.photos, 99, 'slow reply must be ignored');

    // Disabling unsubscribes and invalidates in-flight requests.
    const inflight = deferred();
    nextCatalog = () => inflight.promise;
    h.render(true).reload();
    h.render(false);
    assert.equal(eventListeners.size, 0);
    inflight.resolve(makeCatalogStats(0, 777));
    await flush();
    assert.equal(h.render(false).stats.totals.photos, 99, 'reply arriving after disable is ignored');

    h.unmount();
  } finally {
    clock.restore();
  }
});
