// SPDX-License-Identifier: GPL-3.0-or-later
// cullKeywords.ts and keywordScores.ts: Keyword keepers' rows, ticks, writes and undo, and the
// chunked score reading. Engine-free.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('.') && ctx.parentURL?.includes('/app/src/') && existsSync(new URL(`${spec}.ts`, ctx.parentURL)))
      return next(`${spec}.ts`, ctx);
    return next(spec, ctx);
  },
});
const { applyWrites, keywordRows, keywordWrites, rowWords, undoWrites, writeCounts, WRITES_AT_ONCE } =
  await import('../app/src/cullKeywords.ts');
const { readScores, SCORE_CHUNK } = await import('../app/src/keywordScores.ts');
const { translateScores } = await import('../app/src/keywordWords.ts');
const { nearbyIndex } = await import('../app/src/keywordRanking.ts');

const HOUR = 3600;
const d = (id, group, captured, status = 'keep') => ({ id, path: `/p/${id}.jpg`, version: 0, group, captured, status, fileModifiedMs: 1 });
const photo = (decision, more = {}) => ({ id: decision.id, path: decision.path, version: 0, datetime: '', keywords: [], analyzable: true, ...more });
const rowsOf = (decisions, more = {}) => keywordRows({ decisions }, (x) => photo(x, more[x.id]));
const ids = (row) => row.photos.map((p) => p.id);
const answer = (...words) => ({ analyzed: true, words: words.map((w) => (typeof w === 'string' ? { word: w, score: 0.5 } : w)) });
const context = (scores, more = {}) => ({
  scores: new Map(Object.entries(scores).map(([k, v]) => [Number(k), v])), index: nearbyIndex([]), known: [], recent: [],
  excluded: [], dismissed: () => false, ...more,
});
const row = (set, ...photos) => ({ key: `r${set}`, set, photos: photos.map(([id, keywords = []]) => photo(d(id, set, id), { keywords })) });
const ticked = (words) => Object.fromEntries(words.map((w) => [w.keyword, w.ticked]));

test('sets come in review order, keepers only, then the others by capture time', () => {
  const rows = rowsOf([
    d(1, 7, 5000), d(2, 7, 5001, 'reject'), d(3, 4, 100), d(4, 4, 101), d(5, 9, 200, 'reject'),
    d(6, null, 10 * HOUR), d(7, null, 11 * HOUR), d(8, null, 12 * HOUR + 1), d(9, null, null), d(10, null, 50, 'reject'), d(11, null, null),
  ]);
  assert.deepEqual(rows.map((r) => [r.set, ids(r)]), [
    [1, [3, 4]],                // the set that starts first is set 1
    [3, [1]],                   // set 2 has no keeper, so no row
    [null, [6, 7]],             // exactly an hour apart: one row
    [null, [8]],                // a longer pause
    [null, [11, 9]],            // no capture time: last, by name
  ]);
  assert.equal(new Set(rows.map((r) => r.key)).size, rows.length);
});

test('a photo the page does not hold is left out', () => {
  const rows = keywordRows({ decisions: [d(1, 1, 1), d(2, 1, 2)] }, (x) => (x.id === 2 ? undefined : photo(x)));
  assert.deepEqual(rows.map(ids), [[1]]);
});

test('a word starts ticked when it fits at least half of the analyzed keepers', () => {
  const words = rowWords(row(1, [1], [2], [3], [4], [5]), context({
    1: answer('boat', 'sea'), 2: answer('boat', 'sea'), 3: answer('boat'), 4: answer('dog'), 5: { analyzed: false, words: [] },
  }));
  // of four analyzed: boat 3, sea 2, dog 1
  assert.deepEqual(ticked(words), { boat: true, sea: true, dog: false });
  assert.deepEqual(words.find((w) => w.keyword === 'sea').ids, [1, 2]);
});

test('a keeper that already has a word counts for it, and a word all have is not shown', () => {
  const words = rowWords(row(1, [1, ['Sea', 'Sky']], [2, ['sea']], [3, ['Sea']]), context({
    1: answer('sea'), 2: answer('sea', 'sky'), 3: answer('sea'),
  }));
  assert.deepEqual(ticked(words), { sky: true });    // one has it, one fits: two of three
  assert.deepEqual(ticked(rowWords(row(1, [1], [2, ['dog']], [3, ['dog']]), context({ 1: answer('dog'), 2: answer(), 3: answer() }))),
    { dog: true });
});

test('a single photo ticks what its picture scored 0.15 or more, as your keyword too', () => {
  const scores = { 1: answer({ word: 'beach', score: 0.4 }, { word: 'sand', score: 0.15 }, { word: 'sky', score: 0.1 }) };
  const words = rowWords(row(1, [1]), context(scores, { known: ['Places|Beach'] }));
  assert.deepEqual(ticked(words), { 'Places|Beach': true, sand: true, sky: false });
  // a nearby keyword the picture did not score starts unticked
  const near = photo(d(1, null, 1), { datetime: '2026:05:01 12:00:00' });
  const index = nearbyIndex([2, 3].map((n) => ({ path: `/p/${n}.jpg`, datetime: '2026:05:01 12:01:00', keywords: ['Trip'] })));
  assert.deepEqual(ticked(rowWords({ key: 'x', set: null, photos: [near] }, context({}, { index }))), { Trip: false });
});

test('a set\'s words go to all of it, a time row\'s only to the photos they fit, typed ones to the row', () => {
  const rows = [
    { ...row(1, [1], [2, ['boat']], [3]), key: 'set' },
    { key: 'time', set: null, photos: row(1, [4], [5]).photos },
  ];
  const words = {
    set: [{ keyword: 'Boat', ids: [1], ticked: true }, { keyword: 'dog', ids: [1], ticked: false }],
    time: [{ keyword: 'cat', ids: [5], ticked: true }],
  };
  const writes = keywordWrites(rows, (r) => words[r.key], new Map([['time', ['Mine']], ['set', ['boat']]]), ['Holiday', 'holiday']);
  assert.deepEqual(writes, [
    { id: 1, add: ['Holiday', 'boat'] },
    { id: 2, add: ['Holiday'] },           // it has boat already
    { id: 3, add: ['Holiday', 'boat'] },
    { id: 4, add: ['Holiday', 'Mine'] },
    { id: 5, add: ['Holiday', 'Mine', 'cat'] },
  ]);
  assert.deepEqual(writeCounts(writes), { keywords: 4, photos: 5 });
  assert.deepEqual(keywordWrites(rows, () => [], new Map(), []), []);
});

const library = (start, fail = () => false) => {
  const photos = new Map(Object.entries(start).map(([id, k]) => [Number(id), [...k]]));
  const batches = [];
  return {
    photos, batches,
    read: async (id) => { if (fail(id, 'read')) throw new Error('read'); return photos.get(id); },
    write: async (changes) => {
      batches.push(changes.length);
      return Promise.allSettled(changes.map(async ({ id, add, remove }) => {
        if (fail(id, 'write')) throw new Error('write');
        photos.set(id, [...photos.get(id).filter((k) => !remove.includes(k)), ...add]);
      }));
    },
  };
};

test('Undo takes back exactly what was added, also after a failure', async () => {
  const writes = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, add: ['a', 'b'] }));
  const start = Object.fromEntries(writes.map((w) => [w.id, w.id === 1 ? ['A'] : w.id === 2 ? ['a', 'b'] : ['own']]));
  const lib = library(start, (id, what) => (id === 3 && what === 'write') || (id === 4 && what === 'read'));
  const done = [];
  const result = await applyWrites(writes, lib, () => false, (n) => done.push(n));
  assert.equal(result.failed, 2);
  assert.equal(result.stopped, false);
  assert.deepEqual(result.added[0], { id: 1, add: ['b'] });   // it had one since the dialog opened
  assert.ok(!result.added.some((w) => w.id === 2 || w.id === 3 || w.id === 4));
  assert.ok(lib.batches.every((n) => n <= WRITES_AT_ONCE));
  assert.deepEqual(done, [4, 8, 10]);
  assert.deepEqual(await undoWrites(result.added, lib), []);
  for (const [id, keywords] of Object.entries(start)) assert.deepEqual(lib.photos.get(Number(id)), keywords);
});

test('Undo hands back the photos that failed, to try again', async () => {
  const added = [1, 2, 3, 4, 5, 6].map((id) => ({ id, add: ['a'] }));
  const write = async (changes) => changes.map((c) => ({ status: c.id === 2 || c.id === 6 ? 'rejected' : 'fulfilled' }));
  assert.deepEqual(await undoWrites(added, { write }), [added[1], added[5]]);
});

test('Cancel stops before the next batch and reports what was written', async () => {
  const writes = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, add: ['a'] }));
  const lib = library(Object.fromEntries(writes.map((w) => [w.id, []])));
  let stop = false;
  const result = await applyWrites(writes, lib, () => stop, () => { stop = true; });
  assert.equal(result.stopped, true);
  assert.deepEqual(result.added.map((w) => w.id), [1, 2, 3, 4]);
});

const many = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, path: `/p/${i + 1}`, version: 0 }));
const reply = (list) => list.map(() => ({ analyzed: true, words: [] }));

test('scores are read in chunks, one at a time, the photos on screen first', async () => {
  const asked = [], done = [];
  let flying = 0;
  await readScores(many(2 * SCORE_CHUNK + 5), async (list) => {
    assert.equal(++flying, 1);
    asked.push(list.map((p) => Number(p.path.slice(3))));
    await null;
    flying--;
    return reply(list);
  }, (_, n) => done.push(n), () => false, () => new Set([44, 45]));
  assert.deepEqual(asked.map((a) => a.length), [20, 20, 5]);
  assert.deepEqual(asked[0].slice(0, 3), [44, 45, 1]);
  assert.deepEqual(done, [20, 40, 45]);
  assert.equal(new Set(asked.flat()).size, 45);
});

test('reading stops once stale, and a failed request leaves its photos unanalyzed', async () => {
  let calls = 0, stale = false;
  await readScores(many(100), async (list) => { calls++; stale = true; return reply(list); }, () => assert.fail('dropped'), () => stale);
  assert.equal(calls, 1);
  let last;
  await readScores(many(25), async (list) => { if (list.length === 5) throw new Error('no'); return reply(list); },
    (scores) => { last = scores; }, () => false);
  assert.equal(last.size, 25);
  assert.equal(last.get(25).analyzed, false);
});

test('every picture word has a name in every other interface language', async () => {
  const { default: table } = await import('../app/src/keywordWords.json', { with: { type: 'json' } });
  const lines = readFileSync(new URL('../app/scripts/keywords/words.tsv', import.meta.url), 'utf8').split('\n');
  const labels = new Set(lines.filter((l) => l && !l.startsWith('#')).map((l) => l.split('\t')[1]));
  const catalogs = readdirSync(new URL('../app/src/locales/', import.meta.url)).map((f) => f.replace('.json', '')).filter((l) => l !== 'en');
  assert.deepEqual(table.languages, catalogs.sort());
  assert.deepEqual(Object.keys(table.words).sort(), [...labels].sort());
  for (const [word, names] of Object.entries(table.words))
    assert.ok(names.length === catalogs.length && names.every((n) => n && n === n.trim() && !/[|>,]/.test(n)), word);
});

test('a translated word finds the keyword the user has, in either language', () => {
  const de = translateScores(answer({ word: 'bird', score: 0.6 }, { word: 'sea', score: 0.4 }), 'de');
  assert.deepEqual(de.words.map((w) => w.word), ['Vogel', 'Meer']);
  const offered = (known, keywords = []) => rowWords(row(1, [1, keywords]), context({ 1: de }, { known }));
  assert.deepEqual(offered([]).map((w) => w.keyword), ['Vogel', 'Meer']);
  assert.deepEqual(offered(['Tiere|Vogel']).map((w) => w.keyword), ['Tiere|Vogel', 'Meer']);
  assert.deepEqual(offered(['Bird']).map((w) => [w.keyword, w.ticked]), [['Bird', true], ['Meer', true]]);
  assert.deepEqual(offered([], ['bird']).map((w) => w.keyword), ['Meer'], 'already on the photo in English');
  assert.deepEqual(translateScores(answer('bird'), 'en').words, [{ word: 'bird', score: 0.5 }]);
});
