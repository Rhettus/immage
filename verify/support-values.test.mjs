// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// What the support bundle takes from the preferences: none of the texts the user
// wrote, and every folder a preference names given to the scrubber.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  get length() { return store.size; },
  key: (i) => [...store.keys()][i] ?? null,
};
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export async function invoke(){return null;}', shortCircuit: true };
    return next(spec, ctx);
  },
});
await import('./load-app-ts.mjs');
const { settings } = await import('../app/src/settings.ts');
const { supportValues } = await import('../app/src/SupportBundleDialog.tsx');

test('names, keywords and copyright texts are left out of the bundle', async () => {
  settings.set('immage.editedMeta', JSON.stringify({ creator: 'Jane Doe Photography', copyright: '© 2026 Jane Doe' }));
  settings.set('immage.shootingSessions', JSON.stringify([{ name: 'Smith Wedding' }]));
  settings.set('immage.recentKeywords', JSON.stringify(['Alice Smith', 'Bob Jones']));
  settings.set('immage.editedKeywords', JSON.stringify(['Private Client']));
  settings.set('immage.savedFilters', JSON.stringify([{ name: 'Smith Family', keywords: ['Alice Smith'] }]));

  const out = await supportValues({ folders: [], photos: [] });
  const json = JSON.stringify(out.prefs);
  assert.ok(!json.includes('Jane Doe'), `prefs should not leak creator/copyright: ${json}`);
  assert.ok(!json.includes('Smith Wedding'), `prefs should not leak shooting session names: ${json}`);
  assert.ok(!json.includes('Alice Smith'), `prefs should not leak keywords: ${json}`);
});

test('texts inside other preferences are left out, their settings stay, and their folders are known', async () => {
  settings.set('immage.export', JSON.stringify({ dir: '/data/Smith Wedding', format: 'jpeg', quality: 92, keywords: ['Alice Smith'],
    customName: 'Smith', texts: [{ id: 'a', text: '© Jane Doe', size: 12 }] }));
  settings.set('immage.moveFolder', 'D:\\Clients\\Smith');
  settings.set('immage.plugins', JSON.stringify([{ name: 'Smith tool', path: '/usr/bin/gimp' }]));
  const out = await supportValues({ folders: ['/open'], photos: [] });
  const e = out.prefs.export;
  assert.deepEqual([e.format, e.quality, e.texts[0].size], ['jpeg', 92, 12]);
  assert.ok(!/Alice|Jane|"Smith"|Smith tool/.test(JSON.stringify(out.prefs)), JSON.stringify(out.prefs));
  assert.ok(out.folders.includes('/open') && out.folders.includes('/data/Smith Wedding') && out.folders.includes('D:\\Clients\\Smith'));
  assert.ok(!out.folders.includes('/usr/bin/gimp'), 'a program is no private folder');
});
