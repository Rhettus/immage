// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for layoutPrefs.ts (corrupt JSON fallback, findWidth drop,
// grid position validation), memoryBudget.ts (defaults, refresh, error keeps
// previous), and lutFolder.ts (trim/remove, serialized send order, listeners).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.__invoke = async () => ({});

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') {
      return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    }
    if (spec.startsWith('@tauri-apps/')) {
      return { url: 'data:text/javascript,export default {};', shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { settings } = await import('../app/src/settings.ts');
const LP = await import('../app/src/layoutPrefs.ts');
const RP = await import('../app/src/railPrefs.ts');
const MB = await import('../app/src/memoryBudget.ts');
const LF = await import('../app/src/lutFolder.ts');

function clearSettings() {
  for (const k of settings.keys()) settings.remove(k);
}

test('layoutPrefs: handles corrupt JSON, migrates old findWidth/find fallback, and validates grid position', () => {
  clearSettings();

  // Corrupt library JSON falls back to defaults.
  settings.set('immage.library', '{not-json');
  assert.deepEqual(LP.loadLibrary(), { folders: [], current: null, image: null, expanded: [], hidden: [] });

  // saveLibrary merges partial changes.
  LP.saveLibrary({ folders: ['/a'], current: '/a' });
  LP.saveLibrary({ image: '/a/1.raw' });
  const lib = LP.loadLibrary();
  assert.deepEqual(lib.folders, ['/a']);
  assert.equal(lib.current, '/a');
  assert.equal(lib.image, '/a/1.raw');

  // Corrupt layout JSON falls back to DEFAULT_LAYOUT.
  settings.set('immage.layout', '<<<');
  assert.deepEqual(LP.loadLayout(), LP.DEFAULT_LAYOUT);

  // Old findWidth is dropped; missing `find` inherits `right`.
  settings.set('immage.layout', JSON.stringify({ right: false, findWidth: 280, leftWidth: 240 }));
  const layout = LP.loadLayout();
  assert.equal(layout.right, false);
  assert.equal(layout.find, false);
  assert.equal(layout.leftWidth, 240);
  assert.equal('findWidth' in layout, false);

  // Explicit `find` overrides `right`.
  LP.saveLayout({ ...LP.DEFAULT_LAYOUT, right: false, find: true });
  assert.equal(LP.loadLayout().find, true);

  // Grid position validation rejects negative top, non-finite values, missing fields, corrupt JSON.
  settings.set('immage.library.position', 'bad');
  assert.equal(LP.loadGridPosition(), null);
  settings.set('immage.library.position', JSON.stringify({ key: 'k', top: -1, photo: '/a.jpg', offset: 0 }));
  assert.equal(LP.loadGridPosition(), null);
  settings.set('immage.library.position', JSON.stringify({ key: 'k', top: 10, photo: 123, offset: 0 }));
  assert.equal(LP.loadGridPosition(), null);

  LP.saveGridPosition({ key: 'folder:/a', top: 120, photo: '/a/1.jpg', offset: 8 });
  assert.deepEqual(LP.loadGridPosition(), { key: 'folder:/a', top: 120, photo: '/a/1.jpg', offset: 8 });
});

test('memoryBudget: defaults before refresh, updates on success, keeps last budget on error', async () => {
  assert.equal(MB.currentMemoryBudget(), null);
  assert.equal(MB.loadFrameCacheMb(), 256);
  assert.equal(MB.loadThumbMemoryMb(), 512);

  globalThis.__invoke = async (cmd) => {
    if (cmd === 'settings_set') return null;
    assert.equal(cmd, 'memory_budget');
    return { frameCacheMb: 512, thumbMemoryMb: 2048 };
  };
  const b1 = await MB.refreshMemoryBudget();
  assert.deepEqual(b1, { frameCacheMb: 512, thumbMemoryMb: 2048 });
  assert.equal(MB.loadFrameCacheMb(), 512);
  assert.equal(MB.loadThumbMemoryMb(), 2048);

  globalThis.__invoke = async (cmd) => {
    if (cmd === 'settings_set') return null;
    throw new Error('ipc down');
  };
  const b2 = await MB.refreshMemoryBudget();
  assert.deepEqual(b2, { frameCacheMb: 512, thumbMemoryMb: 2048 }, 'failure preserves last budget');
  assert.equal(MB.loadFrameCacheMb(), 512);
});

test('lutFolder: trims and removes empty setting, serializes IPC calls in order, and notifies listeners', async () => {
  clearSettings();
  assert.equal(LF.loadLutFolder(), '');

  let resolveFirst;
  const sentFolders = [];
  const notified = [];
  const off = LF.onLutFolder((changed) => notified.push(changed));

  globalThis.__invoke = (cmd, args) => {
    if (cmd === 'settings_set') return Promise.resolve(null);
    assert.equal(cmd, 'lut_folder');
    sentFolders.push(args.folder);
    if (sentFolders.length === 1) {
      return new Promise((r) => { resolveFirst = () => r(true); });
    }
    return Promise.resolve(false);
  };

  LF.storeLutFolder('  /luts/v1  ');
  assert.equal(LF.loadLutFolder(), '/luts/v1');
  LF.storeLutFolder('   ');
  assert.equal(LF.loadLutFolder(), '');
  assert.equal(settings.get('immage.lutFolder'), null, 'blank folder removes the key');

  // Wait a microtask: second IPC call must not start until first resolves.
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(sentFolders, ['/luts/v1'], 'second folder waits for first to finish');

  resolveFirst();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(sentFolders, ['/luts/v1', '']);
  assert.deepEqual(notified, [true, false]);

  off();
  LF.storeLutFolder('/luts/v2');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert.equal(notified.length, 2, 'unsubscribed listener is not called');
});

test('railPrefs: validates hideable ids, persists in rail order, and removes key when empty', () => {
  clearSettings();
  assert.deepEqual([...RP.loadHiddenRailItems()], []);

  // Corrupt JSON and unknown or essential ids are ignored.
  settings.set(RP.HIDDEN_RAIL_KEY, '{bad');
  assert.deepEqual([...RP.loadHiddenRailItems()], []);
  settings.set(RP.HIDDEN_RAIL_KEY, JSON.stringify(['print', 'import', 'guide', 'map', 'unknown']));
  assert.deepEqual(RP.hiddenRailItemsInOrder(RP.loadHiddenRailItems()), ['map', 'print']);

  // Hide and save writes in canonical rail order.
  let hidden = RP.hideRailItemInSet(new Set(), 'print');
  hidden = RP.hideRailItemInSet(hidden, 'people');
  hidden = RP.hideRailItemInSet(hidden, 'zones');
  RP.saveHiddenRailItems(hidden);
  assert.deepEqual(JSON.parse(settings.get(RP.HIDDEN_RAIL_KEY)), ['people', 'zones', 'print']);
  assert.deepEqual(RP.hiddenRailItemsInOrder(RP.loadHiddenRailItems()), ['people', 'zones', 'print']);

  // Showing items updates the set and removes the setting once empty.
  hidden = RP.showRailItemInSet(hidden, 'zones');
  RP.saveHiddenRailItems(hidden);
  assert.deepEqual(JSON.parse(settings.get(RP.HIDDEN_RAIL_KEY)), ['people', 'print']);
  hidden = RP.showRailItemInSet(RP.showRailItemInSet(hidden, 'people'), 'print');
  RP.saveHiddenRailItems(hidden);
  assert.equal(settings.get(RP.HIDDEN_RAIL_KEY), null);
});
