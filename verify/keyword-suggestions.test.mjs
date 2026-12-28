// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Keywording's Suggested chips (KeywordSuggestions.tsx) and the language they are offered in (keywordLanguage.ts): what is
// shown, what a click adds, what × remembers, and what is said when there is nothing. Engine-free, on a small stand-in for React.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
globalThis.window = globalThis;
let answer = () => [], asked = [];
globalThis.__invoke = async (cmd, args) => { if (cmd !== 'keyword_scores') return null; asked.push(args.photos); return answer(args.photos); };
const component = new URL('../app/src/KeywordSuggestions.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v), useMemo = (f, d) => h().memo(f, d), useEffect = (f, d) => h().effect(f, d), useRef = (v) => h().ref(v);
  export const useSyncExternalStore = (_s, get) => get();`;
registerHooks({ resolve(spec, ctx, next) {
  if (spec === 'react' && ctx.parentURL === component) return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
  if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(...a)=>globalThis.__invoke(...a);export class Channel{}', shortCircuit: true };
  if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{}', shortCircuit: true };
  return next(spec, ctx);
} });
await import('./load-app-ts.mjs');
const { settings } = await import('../app/src/settings.ts');
const { KeywordSuggestions, dismissedKeywords } = await import(component);
const { keywordLanguage, keywordScores, loadKeywordLanguage, storeKeywordLanguage, SAME } = await import('../app/src/keywordLanguage.ts');

const photo = (id, more = {}) => ({ id, path: `/p/${id}.jpg`, version: 0, datetime: '', keywords: [], analyzable: true, ...more });
const words = (...w) => ({ analyzed: true, words: w.map((word) => ({ word, score: 0.5 })) });
const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
function mount(photos, all = []) {
  const slots = [], added = [];
  const u = { photos, all, added };
  const same = (a, b) => a && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  u.render = () => {
    let at = 0; const effects = [];
    globalThis.__hooks = {
      state(v) { const i = at++; slots[i] ??= { v }; return [slots[i].v, (n) => { slots[i].v = typeof n === 'function' ? n(slots[i].v) : n; }]; },
      ref(v) { const i = at++; slots[i] ??= { current: v }; return slots[i]; },
      memo(f, d) { const i = at++; if (!slots[i] || !same(slots[i].d, d)) slots[i] = { v: f(), d }; return slots[i].v; },
      effect(f, d) { const i = at++; if (!slots[i] || !same(slots[i].d, d)) effects.push(() => { slots[i]?.off?.(); slots[i] = { d, off: f() }; }); },
    };
    const tree = nodes(KeywordSuggestions({ source: { photos: u.photos, all: u.all }, known: [], recent: [], excluded: [], onAccept: (...a) => added.push(a) }));
    effects.forEach((f) => f());
    const flat = (c) => [c].flat(9).filter((x) => typeof x === 'string').join('');
    u.chips = tree.filter((n) => n.props?.className === 'kw-suggested-add').map((n) => ({ text: flat(n.props.children), click: n.props.onClick }));
    u.counts = tree.filter((n) => n.props?.className === 'kw-suggested-count').map((n) => n.props.children);
    u.drops = tree.filter((n) => n.type === 'button' && n.props.className !== 'kw-suggested-add').map((n) => n.props.onClick);
    u.status = tree.find((n) => n.props?.role === 'status')?.props.children ?? '';
    return u;
  };
  // the timers a selection waits for, and the requests they start
  u.settle = async (ms = 1000) => { u.render(); mock.timers.tick(ms); for (let i = 0; i < 30; i++) await Promise.resolve(); return u.render(); };
  return u;
}
const reset = () => { asked = []; settings.remove('immage.dismissedKeywordSuggestions'); settings.remove('immage.keywordLanguage'); };
mock.timers.enable({ apis: ['setTimeout'] });

test('one photo: its words are offered, and only a click adds one', async () => {
  reset(); answer = () => [words('beach', 'sea')];
  const u = await mount([photo(1)]).settle();
  assert.deepEqual(u.chips.map((c) => c.text), ['beach', 'sea']);
  assert.deepEqual(u.added, []);
  u.chips[1].click();
  assert.deepEqual(u.added, [['sea', [1]]]);
});
test('a selection says how many photos a word fits, and adds it to those alone', async () => {
  reset(); answer = (list) => list.map((p) => words(...(p.path === '/p/1.jpg' ? ['beach', 'sea'] : ['sea'])));
  const u = await mount([photo(1), photo(2)]).settle();
  assert.deepEqual(u.chips.map((c) => c.text), ['sea', 'beach']);
  assert.deepEqual(u.counts, ['1/2']);
  u.chips[1].click();
  assert.deepEqual(u.added, [['beach', [1]]]);
});
test('× takes a word away for that photo and is remembered', async () => {
  reset(); answer = () => [words('beach', 'sea')];
  const u = await mount([photo(1)]).settle();
  u.drops[0]();
  assert.deepEqual(u.render().chips.map((c) => c.text), ['sea']);
  assert.equal(dismissedKeywords().size, 1);
  assert.deepEqual((await mount([photo(1)]).settle()).chips.map((c) => c.text), ['sea']);
  assert.deepEqual((await mount([photo(2)]).settle()).chips.map((c) => c.text), ['beach', 'sea'], 'another photo still offers it');
});
test('nothing silent: not analyzed, nothing fits, too many', async () => {
  reset(); answer = (l) => l.map(() => ({ analyzed: false, words: [] }));
  assert.match((await mount([photo(1)]).settle()).status, /analy/i);
  assert.match((await mount([photo(1), photo(2)]).settle()).status, /analy/i);
  answer = (l) => l.map(() => words());
  const none = (await mount([photo(1), photo(2)]).settle()).status;
  assert.ok(none && !/not analy/i.test(none), none);
  asked = [];
  const many = await mount(Array.from({ length: 2001 }, (_, i) => photo(i))).settle();
  assert.match(many.status, /2,000/);
  assert.equal(asked.length, 0, 'too many are not read at all');
});
test('a photo being analyzed is asked about again; a video or a remote photo never', async () => {
  reset(); let ready = false;
  answer = () => [ready ? words('sea') : { analyzed: false, words: [] }];
  const u = await mount([photo(1)]).settle();
  assert.equal(u.chips.length, 0);
  ready = true;
  await u.settle(10_000);
  assert.deepEqual(u.chips.map((c) => c.text), ['sea']);
  asked = [];
  const video = await mount([photo(3, { analyzable: false })]).settle(20_000);
  assert.equal(asked.length, 0);
  assert.equal(video.status, '');
});
test('moving on before the pause ends asks only about the last photo', async () => {
  reset(); answer = (l) => l.map(() => words('sea'));
  const u = mount([photo(1)]);
  u.render(); mock.timers.tick(100);
  u.photos = [photo(2)];
  await u.settle();
  assert.deepEqual(asked.flat().map((p) => p.path), ['/p/2.jpg']);
});
test('the language is the interface\'s, a chosen one, and never one that does not exist', async () => {
  reset();
  assert.equal(loadKeywordLanguage(), SAME);
  assert.equal(keywordLanguage(), 'en');
  storeKeywordLanguage('xx');
  assert.equal(loadKeywordLanguage(), SAME);
  answer = () => [words('beach')];
  assert.deepEqual((await keywordScores([photo(1)]))[0].words.map((w) => w.word), ['beach']);
  storeKeywordLanguage('de');
  assert.equal(keywordLanguage(), 'de');
  const [german] = (await keywordScores([photo(1)]))[0].words;
  assert.notEqual(german.word, 'beach');
  assert.deepEqual(german.also, ['beach'], 'an English keyword the user has is still found');
  reset();
});
test('unrelated library updates reuse the nearby index while keyword changes rebuild it', async () => {
  reset();
  const dt = '2026:07:10 12:00:00';
  const kws = ['harbor'];
  const lib = [
    { path: '/p/1.jpg', exif: { datetime: dt }, keywords: [] },
    { path: '/p/2.jpg', exif: { datetime: dt }, keywords: kws },
    { path: '/p/3.jpg', exif: { datetime: dt }, keywords: kws },
  ];
  answer = () => [words()];
  const u = await mount([photo(1, { datetime: dt })], lib).settle();
  assert.deepEqual(u.chips.map((c) => c.text), ['harbor']);
  // New array + cloned photo with unrelated field change keeps the nearby suggestion
  u.all = lib.map((item, i) => (i === 0 ? { ...item, rating: 5 } : item));
  assert.deepEqual(u.render().chips.map((c) => c.text), ['harbor']);
  // Updating neighbors' keywords rebuilds the nearby index
  const kws2 = ['harbor', 'boats'];
  u.all = lib.map((item, i) => (i > 0 ? { ...item, keywords: kws2 } : item));
  assert.deepEqual(u.render().chips.map((c) => c.text), ['boats', 'harbor']);
});
