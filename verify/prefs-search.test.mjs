// SPDX-License-Identifier: GPL-3.0-or-later
// Preferences live search (app/src/prefsSearch.ts): partial,
// accent-insensitive, multi-word matching across tabs, cards, labels,
// summaries, and keywords.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./') && ctx.parentURL?.endsWith('.ts')) {
      const url = new URL(spec + '.ts', ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
});

const { filterPrefEntries, normalizePrefSearch } = await import('../app/src/prefsSearch.ts');

const TAB_ORDER = ['general', 'performance', 'photos', 'immich'];
const TAB_LABELS = {
  general: 'General',
  performance: 'Performance',
  photos: 'New Photos',
  immich: 'Immich',
};

const ENTRIES = [
  {
    tab: 'general',
    cardTitle: 'Workspace',
    label: 'Theme',
    summary: 'Choose the interface appearance',
    rowId: 'Theme',
    keywords: 'dark light color',
  },
  {
    tab: 'general',
    cardTitle: 'Workspace',
    label: 'Language',
    summary: 'Interface language',
    rowId: 'Language',
  },
  {
    tab: 'performance',
    cardTitle: 'GPU',
    label: 'Edit on the GPU',
    summary: 'Use OpenCL for photo rendering',
    rowId: 'Edit on the GPU',
    keywords: 'opencl graphics',
  },
  {
    tab: 'performance',
    cardTitle: 'Previews',
    label: 'Detail loupe',
    summary: 'Show a sharp detail loupe while dragging',
    rowId: 'Detail loupe',
    expandAdvanced: true,
  },
  {
    tab: 'photos',
    cardTitle: 'Exposure',
    label: 'Starting exposure',
    summary: 'Add an exposure offset to new RAW photos',
    rowId: 'Starting exposure',
    keywords: 'ev compensation',
  },
  {
    tab: 'immich',
    cardTitle: 'Server',
    label: 'Server URL',
    summary: 'Address of your Immich server',
    rowId: 'Server URL',
  },
];

test('empty or whitespace-only query returns no search groups', () => {
  assert.deepEqual(filterPrefEntries(ENTRIES, TAB_LABELS, TAB_ORDER, ''), []);
  assert.deepEqual(filterPrefEntries(ENTRIES, TAB_LABELS, TAB_ORDER, '   \t\n  '), []);
});

test('partial case-insensitive matching on label and summary', () => {
  const hits = filterPrefEntries(ENTRIES, TAB_LABELS, TAB_ORDER, 'LOUPE');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].tab, 'performance');
  assert.equal(hits[0].items.length, 1);
  assert.equal(hits[0].items[0].rowId, 'Detail loupe');
  assert.equal(hits[0].items[0].expandAdvanced, true);
});

test('accent and diacritic-insensitive matching', () => {
  assert.equal(normalizePrefSearch('Aperçu Préférences'), 'apercu preferences');
  const frenchEntries = [
    { tab: 'performance', cardTitle: 'Aperçus', label: 'Loupe de détail', summary: 'Afficher une loupe nette' },
  ];
  const frenchLabels = { performance: 'Performances' };
  const hits = filterPrefEntries(frenchEntries, frenchLabels, ['performance'], 'apercu detail');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].items[0].label, 'Loupe de détail');
});

test('multi-word token matching across tab, card, label, summary, and keywords', () => {
  const hits = filterPrefEntries(ENTRIES, TAB_LABELS, TAB_ORDER, 'performance opencl');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].items[0].rowId, 'Edit on the GPU');

  const kwHits = filterPrefEntries(ENTRIES, TAB_LABELS, TAB_ORDER, 'raw ev');
  assert.equal(kwHits.length, 1);
  assert.equal(kwHits[0].tab, 'photos');
  assert.equal(kwHits[0].items[0].rowId, 'Starting exposure');
});

test('results are grouped and ordered by tabOrder', () => {
  const hits = filterPrefEntries(ENTRIES, TAB_LABELS, TAB_ORDER, 'e');
  const tabs = hits.map((g) => g.tab);
  assert.deepEqual(tabs, ['general', 'performance', 'photos', 'immich']);
});

test('unmatched query returns empty array', () => {
  assert.deepEqual(filterPrefEntries(ENTRIES, TAB_LABELS, TAB_ORDER, 'zzzznonexistent'), []);
});
