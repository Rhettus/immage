// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free: Keywording parsing and recent/excluded keyword storage in app/src/Keywording.tsx.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=async()=>null;export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { createElement } = await import('../app/node_modules/react/index.js');
const { renderToStaticMarkup } = await import('../app/node_modules/react-dom/server.js');
const { settings } = await import('../app/src/settings.ts');
const K = await import('../app/src/Keywording.tsx');

const RECENT_KEY = 'immage.recentKeywords';
const HIDDEN_KEY = 'immage.hiddenKeywordSuggestions';

function resetStorage() {
  for (const key of [RECENT_KEY, HIDDEN_KEY, K.EDITED_KEYWORDS_KEY]) {
    settings.remove(key);
  }
}

test('parseKeyword normalizes Lightroom and darktable hierarchy separators and trims segments', () => {
  assert.equal(K.parseKeyword('Places > Paris'), 'Places|Paris');
  assert.equal(K.parseKeyword('Places|France|Paris'), 'Places|France|Paris');
  assert.equal(K.parseKeyword('  Places >  France |  Paris  '), 'Places|France|Paris');
  assert.equal(K.parseKeyword(' > |  | > '), '');
  assert.equal(K.parseKeyword('  portrait  '), 'portrait');
});

test('loadEditedKeywords, loadRecentKeywords, and loadExcludedKeywords handle defaults and corrupt JSON', () => {
  resetStorage();
  assert.deepEqual(K.loadEditedKeywords(), []);
  assert.deepEqual(K.loadRecentKeywords(), []);
  assert.deepEqual(K.loadExcludedKeywords(), []);

  settings.set(K.EDITED_KEYWORDS_KEY, '["edited", "", 42, null, "deliverable"]');
  settings.set(RECENT_KEY, '["sunset", 123, "portrait"]');
  settings.set(HIDDEN_KEY, '["boring", true, "dup"]');
  assert.deepEqual(K.loadEditedKeywords(), ['edited', 'deliverable']);
  assert.deepEqual(K.loadRecentKeywords(), ['sunset', 'portrait']);
  assert.deepEqual(K.loadExcludedKeywords(), ['edited', 'deliverable', 'boring', 'dup']);

  for (const bad of ['{not json', '{}', '42', '"str"']) {
    settings.set(K.EDITED_KEYWORDS_KEY, bad);
    settings.set(RECENT_KEY, bad);
    settings.set(HIDDEN_KEY, bad);
    assert.deepEqual(K.loadEditedKeywords(), [], bad);
    assert.deepEqual(K.loadRecentKeywords(), [], bad);
    assert.deepEqual(K.loadExcludedKeywords(), [], bad);
  }
});

test('rememberKeywords prepends, deduplicates, caps at 9, and unhides remembered entries', () => {
  resetStorage();
  settings.set(RECENT_KEY, JSON.stringify(['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8']));
  settings.set(HIDDEN_KEY, JSON.stringify(['k9', 'stay-hidden']));

  K.rememberKeywords(['k9', 'k3', 'k10']);
  assert.deepEqual(K.loadRecentKeywords(), ['k9', 'k3', 'k10', 'k1', 'k2', 'k4', 'k5', 'k6', 'k7']);
  assert.equal(K.loadRecentKeywords().length, 9);
  assert.deepEqual(JSON.parse(settings.get(HIDDEN_KEY) ?? '[]'), ['stay-hidden']);
});

test('KeywordingPanel stays mounted while loading a photo so panels below do not jump', () => {
  resetStorage();
  const base = { known: [], onAdd: () => {}, onRemove: () => {}, open: true, onToggle: () => {} };

  const none = renderToStaticMarkup(createElement(K.KeywordingPanel, { ...base, keywords: null }));
  assert.equal(none, '');

  const loading = renderToStaticMarkup(createElement(K.KeywordingPanel, { ...base, keywords: null, loading: true }));
  assert.match(loading, /class="panel keywording"/);
  assert.match(loading, /aria-busy="true"/);
  assert.doesNotMatch(loading, /No keywords/);

  const loaded = renderToStaticMarkup(createElement(K.KeywordingPanel, { ...base, keywords: ['Places|Paris'], loading: false }));
  assert.match(loaded, /class="panel keywording"/);
  assert.match(loaded, /Paris/);
});
