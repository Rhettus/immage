// SPDX-License-Identifier: GPL-3.0-or-later
// Unit tests for catalogTreeStore.ts: askTree coalescing, dropTrees mid-flight,
// generation reuse, and error recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const React = require('react');
const origSync = React.useSyncExternalStore;
React.useSyncExternalStore = (sub, get, srv) => origSync(sub, get, srv ?? get);

globalThis.window ??= globalThis;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec === '@tauri-apps/api/core') {
      return {
        url: 'data:text/javascript,export async function invoke(cmd, args){ return globalThis.__invoke(cmd, args); }',
        shortCircuit: true,
      };
    }
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');

const { renderToStaticMarkup } = require('react-dom/server');
const { askTree, dropTrees, useCatalogTreeState } = await import('../app/src/catalogTreeStore.ts');

function snapshot() {
  let seen = null;
  function Probe() {
    seen = useCatalogTreeState();
    return null;
  }
  renderToStaticMarkup(React.createElement(Probe));
  return seen;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('askTree populates tree, reuses generation on follow-up, and coalesces concurrent re-asks', async () => {
  dropTrees(new Set([1, 2]));
  const calls = [];
  const d1 = deferred();
  const d2 = deferred();
  let n = 0;
  globalThis.__invoke = (cmd, args) => {
    assert.equal(cmd, 'catalog_tree_children');
    calls.push(args);
    return ++n === 1 ? d1.promise : d2.promise;
  };

  // Start first ask, then issue two more while in flight -> coalesces into one follow-up.
  const p1 = askTree(1);
  const p2 = askTree(1);
  const p3 = askTree(1);
  await Promise.all([p2, p3]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].generation, null);

  d1.resolve({ generation: 10, unchanged: false, nodes: [{ parent_rel: '', rel_path: '2026', name: '2026', photos: 5, has_children: false }] });
  await p1;
  // Follow-up askTree(1) starts automatically in finally with generation=10.
  assert.equal(calls.length, 2);
  assert.equal(calls[1].generation, 10);

  d2.resolve({ generation: 10, unchanged: true, nodes: [] });
  await new Promise((r) => setImmediate(r));
  const st = snapshot();
  assert.equal(st.error, null);
  assert.equal(st.trees.get(1)?.generation, 10);
});

test('dropTrees mid-flight discards late reply and cancels queued re-ask for removed source', async () => {
  dropTrees(new Set([10]));
  const d1 = deferred();
  const calls = [];
  globalThis.__invoke = (cmd, args) => {
    calls.push(args);
    return d1.promise;
  };

  const p1 = askTree(10);
  await askTree(10); // queues `again` for source 10
  dropTrees(new Set([])); // source 10 removed while request is in flight

  d1.resolve({ generation: 99, unchanged: false, nodes: [] });
  await p1;
  await new Promise((r) => setImmediate(r));

  assert.equal(calls.length, 1, 'removed source must not trigger queued re-ask');
  assert.equal(snapshot().trees.has(10), false, 'late reply for removed source must be ignored');
});

test('askTree records error on failure and clears flying so later retries succeed', async () => {
  dropTrees(new Set([20]));
  globalThis.__invoke = async () => { throw new Error('db locked'); };
  await askTree(20);
  assert.equal(snapshot().error, 'db locked');

  globalThis.__invoke = async () => ({ generation: 3, unchanged: false, nodes: [] });
  await askTree(20);
  assert.equal(snapshot().error, null);
  assert.equal(snapshot().trees.get(20)?.generation, 3);
});
