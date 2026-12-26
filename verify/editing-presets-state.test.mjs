// SPDX-License-Identifier: GPL-3.0-or-later
// Editing Presets favorites & custom ordering state (app/src/editingPresetsState.ts).
import test from 'node:test';
import assert from 'node:assert/strict';

const {
  FAVORITES_KEY,
  ORDER_KEY,
  favoriteEntries,
  loadFavorites,
  loadPresetOrders,
  moveFavorite,
  moveId,
  orderEntries,
  saveFavorites,
  savePresetOrders,
  toggleFavorite,
} = await import('../app/src/editingPresetsState.ts');

function memoryStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    get(key) { return map.has(key) ? map.get(key) : null; },
    set(key, value) { map.set(key, value); },
  };
}

const byName = (a, b) => a.name.localeCompare(b.name);

test('toggleFavorite adds to the end and removes when already present', () => {
  let favs = [];
  favs = toggleFavorite(favs, 'builtin:Vivid');
  favs = toggleFavorite(favs, 'user:1');
  assert.deepEqual(favs, ['builtin:Vivid', 'user:1']);
  favs = toggleFavorite(favs, 'builtin:Vivid');
  assert.deepEqual(favs, ['user:1']);
});

test('favoriteEntries returns matching entries in favorite order and ignores unknown IDs', () => {
  const entries = [
    { id: 'a', name: 'Alpha' },
    { id: 'b', name: 'Beta' },
    { id: 'c', name: 'Gamma' },
  ];
  const result = favoriteEntries(entries, ['c', 'missing', 'a']);
  assert.deepEqual(result.map((e) => e.id), ['c', 'a']);
});

test('orderEntries defaults to alphabetical and places new entries alphabetically after saved order', () => {
  const entries = [
    { id: 'c', name: 'Charlie' },
    { id: 'a', name: 'Alpha' },
    { id: 'd', name: 'Delta' },
    { id: 'b', name: 'Bravo' },
  ];
  assert.deepEqual(orderEntries(entries, undefined, byName).map((e) => e.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(orderEntries(entries, ['d', 'b'], byName).map((e) => e.id), ['d', 'b', 'a', 'c']);
});

test('moveId moves an item to the requested clamped slot', () => {
  assert.deepEqual(moveId(['a', 'b', 'c'], 'c', 0), ['c', 'a', 'b']);
  assert.deepEqual(moveId(['a', 'b', 'c'], 'a', 99), ['b', 'c', 'a']);
  assert.deepEqual(moveId(['a', 'b', 'c'], 'b', -5), ['b', 'a', 'c']);
  assert.deepEqual(moveId(['a', 'b', 'c'], 'missing', 1), ['a', 'b', 'c']);
});

test('moveFavorite reorders visible favorites while preserving unloaded favorite IDs', () => {
  const favorites = ['a', 'unloaded-module', 'b', 'c'];
  const visible = ['a', 'b', 'c'];
  const next = moveFavorite(favorites, visible, 'c', 0);
  assert.deepEqual(next, ['c', 'a', 'b', 'unloaded-module']);
});

test('load/save favorites and preset orders round-trip through settings store and ignore corrupt data', () => {
  const store = memoryStore();
  assert.deepEqual(loadFavorites(store), []);
  assert.deepEqual(loadPresetOrders(store), {});

  saveFavorites(store, ['b', 'a', 'b', '']);
  assert.deepEqual(loadFavorites(store), ['b', 'a']);
  assert.equal(store.get(FAVORITES_KEY), JSON.stringify(['b', 'a']));

  savePresetOrders(store, { user: ['u2', 'u1', 'u2'], immage: ['i1'] });
  assert.deepEqual(loadPresetOrders(store), { user: ['u2', 'u1'], immage: ['i1'] });
  assert.equal(store.get(ORDER_KEY), JSON.stringify({ user: ['u2', 'u1'], immage: ['i1'] }));

  const corrupt = memoryStore({
    [FAVORITES_KEY]: '{not-json',
    [ORDER_KEY]: '["wrong-shape"]',
  });
  assert.deepEqual(loadFavorites(corrupt), []);
  assert.deepEqual(loadPresetOrders(corrupt), {});
});
