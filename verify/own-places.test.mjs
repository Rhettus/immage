// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

// app/src/ownPlaces.ts: the user's own names for places on the Map view, by position, and what the settings keep of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const kept = globalThis.__ownPlaces = new Map();
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './settings') return { url: `data:text/javascript,${encodeURIComponent(`const m = globalThis.__ownPlaces;
      export const settings = { get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v); }, remove: (k) => { m.delete(k); } };`)}`, shortCircuit: true };
    if (specifier === 'react') return { url: 'data:text/javascript,export const useSyncExternalStore = (s, get) => get();', shortCircuit: true };
    if (specifier === './tripModel') return next('./tripModel.ts', context);
    return next(specifier, context);
  },
});
const { NAME_LENGTH, namePlace, ownPlaceIn, ownPlaceName, parseOwnPlaces, withPlaceName } = await import('../app/src/ownPlaces.ts');

const lake = [-122.65, 38.11], north = (km) => [lake[0], lake[1] + km / 111.195];

test('a name reaches the photos near it, and the nearest name wins', () => {
  const one = withPlaceName([], lake, '  Stafford Lake ');
  assert.equal(ownPlaceIn(one, north(0.9)).name, 'Stafford Lake');
  assert.equal(ownPlaceIn(one, north(1.1)), null);
  const two = withPlaceName(one, north(0.8), 'Dam');
  assert.equal(two.length, 2, 'a neighbor keeps its own name');
  assert.equal(ownPlaceIn(two, north(0.3)).name, 'Stafford Lake');
  assert.equal(ownPlaceIn(two, north(0.5)).name, 'Dam');
});

test('a rename replaces the name, and removing it leaves the neighbors', () => {
  const one = withPlaceName([], lake, 'Lake'), again = withPlaceName(one, north(0.1), 'Stafford Lake');
  assert.deepEqual(again, [{ ...one[0], name: 'Stafford Lake' }]);
  const two = withPlaceName(again, north(3), 'Novato Creek');
  assert.deepEqual(withPlaceName(two, lake, ' ').map((p) => p.name), ['Novato Creek']);
  assert.deepEqual(withPlaceName([], lake, ''), []);
  assert.equal(withPlaceName([], lake, 'x'.repeat(500))[0].name.length, NAME_LENGTH);
});

test('a name reaches over the 180th meridian', () => {
  assert.equal(ownPlaceIn(withPlaceName([], [179.999, -17], 'Date line'), [-179.999, -17]).name, 'Date line');
});

test('names are read back from the settings, and damaged ones are left out', () => {
  namePlace(lake, 'Stafford Lake');
  const [[key, text]] = kept;
  assert.equal(ownPlaceName(lake), 'Stafford Lake');
  assert.equal(ownPlaceIn(parseOwnPlaces(text), lake).name, 'Stafford Lake');
  namePlace(lake, '');
  assert.equal(kept.has(key), false, 'nothing is kept for no names');
  for (const bad of [null, '', '{', '{}', '[null,1,{"name":"a"},{"name":"a","at":[1],"km":1},{"name":" ","at":[1,2],"km":1},{"name":"a","at":[1,2],"km":0}]'])
    assert.deepEqual(parseOwnPlaces(bad), []);
});
