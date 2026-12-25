// SPDX-License-Identifier: GPL-3.0-or-later
// The ranking of Keywording's suggestions. Engine-free.
import test from 'node:test';
import assert from 'node:assert/strict';
import { addDismissals, dismissalKey, mergeSuggestions, nearbyIndex, suggestFor } from '../app/src/keywordSuggestions.ts';

const photo = (name, datetime, keywords = [], folder = '/p') => ({ path: `${folder}/${name}`, datetime, keywords });
const me = photo('me.jpg', '2026:05:01 12:00:00');
const words = (...list) => list.map((word, i) => ({ word, score: 0.9 - i * 0.05 }));
const rank = (target, more = {}) => suggestFor(target, {
  words: [], index: nearbyIndex(more.all ?? []), known: [], recent: [], excluded: [], dismissed: () => false, ...more,
}).map((s) => s.keyword);

test('words that match a known keyword come first, as the user wrote it', () => {
  const got = rank(me, { words: words('sea', 'beach'), known: ['Places|Beach'] });
  assert.deepEqual(got, ['Places|Beach', 'sea']);
});

test('at most five known matches, and twelve in all', () => {
  const list = Array.from({ length: 20 }, (_, i) => `w${i}`);
  const known = list.slice(0, 7).map((w) => `My|${w}`);
  const got = rank(me, { words: words(...list), known });
  assert.equal(got.length, 12);
  assert.deepEqual(got.slice(0, 6), ['My|w0', 'My|w1', 'My|w2', 'My|w3', 'My|w4', 'w7']);
});

test('nearby: same folder, two hours, a quarter of the photos and two at least; no CLIP needed', () => {
  const all = [
    me,
    photo('a.jpg', '2026:05:01 11:00:00', ['Trip', 'Once']),
    photo('b.jpg', '2026:05:01 14:00:00', ['Trip']),
    photo('c.jpg', '2026:05:01 14:00:01', ['Late']),
    photo('d.jpg', '2026:05:01 14:00:02', ['Late']),
    photo('e.jpg', '2026:05:01 12:00:00', ['Elsewhere'], '/q'),
    photo('f.jpg', '2026:05:01 12:00:00', ['Elsewhere'], '/q'),
    photo('g.jpg', '', ['Undated']),
    photo('h.jpg', '', ['Undated']),
  ];
  assert.deepEqual(rank(me, { all }), ['Trip']);
  // two of nine is under a quarter
  const many = [...all, ...Array.from({ length: 7 }, (_, i) => photo(`x${i}.jpg`, '2026:05:01 12:00:00'))];
  assert.deepEqual(rank(me, { all: many }), []);
  assert.deepEqual(rank(photo('me.jpg', ''), { all }), []);
});

test('nothing attached, dismissed, excluded, Pick or internal is offered', () => {
  const target = photo('me.jpg', me.datetime, ['Animals|Dog']);
  const all = ['a.jpg', 'b.jpg'].map((n) => photo(n, me.datetime, ['Pick', 'darktable|changed', 'Edited', 'animals|dog']));
  const got = rank(target, {
    all, words: words('dog', 'cat', 'sea'), known: ['Pets|dog'], excluded: ['edited'], dismissed: (k) => k === 'cat',
  });
  assert.deepEqual(got, ['sea']);
});

test('a recent keyword needs a score, and one word is offered once', () => {
  const all = ['a.jpg', 'b.jpg'].map((n) => photo(n, me.datetime, ['Places|Sea']));
  const got = rank(me, {
    all, words: words('sea', 'sky'), known: ['Places|Sea', 'My|sky'], recent: ['My|sky', 'Unscored'],
  });
  assert.deepEqual(got, ['Places|Sea', 'My|sky']);
});

test('a selection merges to one list, each keyword with the photos it fits', () => {
  const s = (keyword, source = 3, score = 0.5) => ({ keyword, source, score });
  const got = mergeSuggestions([
    { id: 1, list: [s('beach'), s('sea')] },
    { id: 2, list: [s('Sea'), s('Trip', 1)] },
  ]);
  assert.deepEqual(got, [{ keyword: 'Trip', ids: [2] }, { keyword: 'sea', ids: [1, 2] }, { keyword: 'beach', ids: [1] }]);
});

test('dismissals belong to a photo version and keyword, the newest thousand kept', () => {
  assert.notEqual(dismissalKey('/a', 0, 'x'), dismissalKey('/a', 1, 'x'));
  assert.equal(dismissalKey('/a', 0, 'X'), dismissalKey('/a', 0, 'x'));
  const full = Array.from({ length: 1000 }, (_, i) => `k${i}`);
  const got = addDismissals(full, ['new', 'k5']);
  assert.equal(got.length, 1000);
  assert.deepEqual(got.slice(-2), ['new', 'k5']);
  assert.equal(got[0], 'k1');
});
