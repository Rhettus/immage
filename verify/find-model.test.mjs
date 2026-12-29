// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free: the Find popup model (findModel.ts), pure state rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(pathToFileURL(require.resolve('rolldown/experimental')));
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=async()=>({});', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    // library.ts only uses immich.ts for thumbnails, which these tests never fetch
    if (spec === './immich' && ctx.parentURL?.endsWith('/library.ts')) return { url: 'data:text/javascript,export const fetchImmichThumb=async()=>null;', shortCircuit: true };
    if (ctx.parentURL?.endsWith('/immich.ts')) {
      const m = { './commands': 'export const commands={};', './settings': 'export const settings={get:()=>null,set:()=>{}};',
        './tunerWorkload': 'export const timeTunerWork=(_,f)=>f();', '@immporter/api': 'export const api={};' }[spec];
      if (m) return { url: 'data:text/javascript,' + encodeURIComponent(m), shortCircuit: true };
    }
    if (spec.startsWith('./') || spec.startsWith('../')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    const source = withNodeLocales(url, readFileSync(path, 'utf8'));
    return { format: 'module', source: transformSync(path, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
});
const M = await import('../app/src/findModel.ts');
const { NO_SEARCH } = await import('../app/src/immich.ts');
const { NO_FILTER } = await import('../app/src/filter.ts');
const { searchIn, withSearchIn, reach, needsSearch, visibleCategories, serverPickers, effectiveFilter, setStars, setTaken,
  setKinds, setRawOnly, folderSearch, withFilter, settingOf, clearCategory, clearAll, chips, findCount, sameFind, normalizeFind,
  localFilterFromSearch, NO_FIND, CATEGORIES } = M;

const st = (search = {}, filter = {}) => ({ search: { ...NO_SEARCH, ...search }, filter: { ...NO_FILTER, ...filter } });
const keys = (cs) => cs.map(c => c.key);

test('searchIn and withSearchIn round-trip', () => {
  for (const v of ['folder', 'library', 'immich', 'both']) assert.equal(searchIn(withSearchIn(NO_SEARCH, v)), v);
  assert.equal(withSearchIn({ ...NO_SEARCH, scope: 'folder' }, 'both').scope, 'library');
  assert.equal(withSearchIn(NO_SEARCH, 'both').source, 'both');
});

test('folderSearch returns to the open folder with no words, keeping filters and mode', () => {
  assert.equal(NO_SEARCH.scope, 'folder');
  const q = folderSearch({ ...NO_SEARCH, source: 'both', scope: 'library', mode: 'filename', text: 'cat', minRating: 3, favorites: true, takenFrom: '2024-01-01' });
  assert.equal(q.source, 'local'); assert.equal(q.scope, 'folder'); assert.equal(q.text, '');
  assert.equal(q.minRating, 3); assert.equal(q.favorites, true); assert.equal(q.takenFrom, '2024-01-01'); assert.equal(q.mode, 'filename');
  assert.equal(needsSearch({ search: q, filter: NO_FILTER }, true), false);
});

test('opening an Immich album searches all server libraries with no other filters', () => {
  const album = M.immichAlbumFind('album-id');
  assert.deepEqual(album, st({ source: 'immich', library: 'all', albumIds: ['album-id'] }));
  assert.deepEqual(reach(album.search, true), { local: false, immich: true, skipped: false });
  assert.equal(needsSearch(album, true), true);
  assert.equal(sameFind(album, M.immichAlbumFind('other-album')), false);
  assert.equal(sameFind(album, { ...album, search: { ...album.search, text: 'sunset' } }), false);
});

test('reach', () => {
  for (const source of ['immich', 'both']) {
    assert.deepEqual(reach({ ...NO_SEARCH, source }, false), { local: true, immich: false, skipped: true });
  }
  assert.deepEqual(reach({ ...NO_SEARCH, source: 'local' }, false), { local: true, immich: false, skipped: false });
  assert.deepEqual(reach({ ...NO_SEARCH, source: 'immich' }, true), { local: false, immich: true, skipped: false });
  assert.deepEqual(reach({ ...NO_SEARCH, source: 'both' }, true), { local: true, immich: true, skipped: false });
  assert.deepEqual(reach({ ...NO_SEARCH, source: 'local' }, true), { local: true, immich: false, skipped: false });
});

test('needsSearch', () => {
  const folder = { scope: 'folder' };
  assert.equal(needsSearch(st(folder), true), false);
  assert.equal(needsSearch(st({ ...folder, text: 'cat' }), true), true);
  assert.equal(needsSearch(st({ ...folder, text: '   ' }), true), false);
  assert.equal(needsSearch(st({ scope: 'library' }), true), true);
  assert.equal(needsSearch(st({ ...folder, source: 'immich' }), true), true);
  assert.equal(needsSearch(st({ ...folder, source: 'immich' }), false), false);
});

test('visibleCategories', () => {
  const hidden = ['place', 'albums', 'favorites'];
  const local = keys(visibleCategories({ ...NO_SEARCH, source: 'local' }, true));
  for (const k of hidden) assert.ok(!local.includes(k));
  assert.equal(local.length, 13);
  assert.equal(local[local.indexOf('rating') + 1], 'edits');
  assert.ok(!keys(visibleCategories({ ...NO_SEARCH, source: 'immich' }, true)).includes('edits'));
  const im = keys(visibleCategories({ ...NO_SEARCH, source: 'immich' }, true));
  assert.ok(!im.includes('bodies') && !im.includes('exposure') && !im.includes('focal'));
  for (const k of ['gps', 'geometry', 'metadata']) {
    assert.ok(local.includes(k));
    assert.ok(!im.includes(k));
  }
  for (const k of hidden) assert.ok(im.includes(k));
  const both = visibleCategories({ ...NO_SEARCH, source: 'both' }, true, true);
  assert.equal(both.length, 17);
  assert.deepEqual(both, CATEGORIES);
  // one People row, after Keywords: this computer's people while People is on, Immich's once Immich is searched
  const withFaces = keys(visibleCategories({ ...NO_SEARCH, source: 'local' }, true, true));
  assert.equal(withFaces[withFaces.indexOf('keywords') + 1], 'people');
  assert.ok(keys(visibleCategories({ ...NO_SEARCH, source: 'immich' }, true, true)).includes('people'));
  assert.ok(keys(visibleCategories({ ...NO_SEARCH, source: 'both' }, true)).includes('people'), "Immich's people, People off");
  assert.ok(!keys(visibleCategories({ ...NO_SEARCH, source: 'local' }, true)).includes('people'), 'neither source has people');
});

test('local metadata filters keep saved values while Immich uses only capture days', () => {
  const base = st({ source: 'both' }, { gps: 'none', orientations: ['portrait'], textField: 'title', textQuery: 'Sun' });
  const state = setTaken(base, '2024-03-05T14:01', '2024-03-05T14:07');
  assert.equal(state.search.takenFrom, '2024-03-05');
  assert.equal(state.filter.takenFrom, '2024-03-05T14:01');
  const localOnly = ['gps', 'geometry', 'metadata', 'taken'];
  assert.deepEqual(chips(state, true).filter((c) => c.excludes === 'immich').map((c) => c.key).sort(), localOnly.sort());
  const immich = { ...state, search: withSearchIn(state.search, 'immich') };
  assert.deepEqual(effectiveFilter(immich, true), { ...NO_FILTER, takenFrom: '2024-03-05', takenTo: '2024-03-05' });
  assert.deepEqual(settingOf('taken', immich, true), { from: '2024-03-05', to: '2024-03-05' });
  assert.deepEqual(normalizeFind(JSON.parse(JSON.stringify(state))), state);
  assert.deepEqual(clearAll(state).filter, NO_FILTER);
});

const busy = () => st({ source: 'immich' }, { cameras: ['A'], keywords: ['k'], rejected: 'hide', minRating: 3, takenFrom: '2020-01-01',
  takenTo: '2021-01-01', kinds: ['RAW'], bodies: ['b'], lenses: ['l'], labels: 2 });

test('serverPickers and effectiveFilter', () => {
  assert.equal(serverPickers({ ...NO_SEARCH, source: 'immich' }, true), true);
  assert.equal(serverPickers({ ...NO_SEARCH, source: 'both' }, true), false);
  assert.equal(serverPickers({ ...NO_SEARCH, source: 'immich' }, false), false);
  const s = busy();
  assert.deepEqual(effectiveFilter(s, true), { ...NO_FILTER, minRating: 3, takenFrom: '2020-01-01', takenTo: '2021-01-01', kinds: ['RAW'] });
  for (const source of ['both', 'local']) {
    const t = { ...s, search: { ...s.search, source } };
    assert.equal(effectiveFilter(t, true), t.filter);
  }
});

test('setStars, setTaken, setKinds, setRawOnly, withFilter write both halves', () => {
  let s = setStars(NO_FIND, 4);
  assert.equal(s.search.minRating, 4); assert.equal(s.filter.minRating, 4);
  s = setTaken(s, '2020-01-01', '2020-02-01');
  assert.deepEqual([s.search.takenFrom, s.search.takenTo, s.filter.takenFrom, s.filter.takenTo],
    ['2020-01-01', '2020-02-01', '2020-01-01', '2020-02-01']);
  s = setKinds(s, ['RAW']);
  assert.equal(s.search.rawOnly, true); assert.deepEqual(s.filter.kinds, ['RAW']);
  s = setKinds(s, ['RAW', 'JPEG']);
  assert.equal(s.search.rawOnly, false); assert.deepEqual(s.filter.kinds, ['RAW', 'JPEG']);
  s = setRawOnly(s, true);
  assert.equal(s.search.rawOnly, true); assert.deepEqual(s.filter.kinds, ['RAW']);
  s = setRawOnly(s, false);
  assert.equal(s.search.rawOnly, false); assert.deepEqual(s.filter.kinds, []);
  const w = withFilter(NO_FIND, { ...NO_FILTER, minRating: 2, takenFrom: 'a', takenTo: 'b', kinds: ['RAW'] });
  assert.deepEqual([w.search.minRating, w.search.takenFrom, w.search.takenTo, w.search.rawOnly], [2, 'a', 'b', true]);
});

test('local filter restores shared criteria from the saved search form', () => {
  const search = { ...NO_SEARCH, minRating: 3, takenFrom: '2020-01-01', takenTo: '2021-01-01', rawOnly: true };
  const filter = localFilterFromSearch(search);
  assert.deepEqual(filter, { ...NO_FILTER, minRating: 3, takenFrom: '2020-01-01', takenTo: '2021-01-01', kinds: ['RAW'] });
  assert.deepEqual(effectiveFilter({ search: { ...search, source: 'local' }, filter }, true), filter);
  assert.deepEqual(localFilterFromSearch(NO_SEARCH), NO_FILTER);
});

test('Show in Library clears the saved half of the filter, so a restart does not bring it back', () => {
  const search = { ...NO_SEARCH, minRating: 3, takenFrom: '2020-01-01', takenTo: '2021-01-01', rawOnly: true };
  const cleared = withFilter({ search, filter: localFilterFromSearch(search) }, NO_FILTER);
  assert.deepEqual(localFilterFromSearch(cleared.search), NO_FILTER);
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  const jump = app.match(/const showInLibrary = \([\s\S]*?\n  \};/);
  assert.ok(jump, 'showInLibrary found in App.tsx');
  assert.match(jump[0], /withFilter\([^\n]*, NO_FILTER\)/);
  assert.match(jump[0], /storeSearch\(cleared\.search\)/);
});

test('settingOf', () => {
  for (const c of CATEGORIES) for (const server of [false, true]) assert.equal(settingOf(c.key, NO_FIND, server), null, c.key);
  const s = st({ make: 'Nikon', model: 'Z6', lens: 'L', tagIds: ['t1'], rawOnly: true },
    { cameras: ['C'], lenses: ['LL'], keywords: ['kw'], kinds: ['JPEG'] });
  assert.deepEqual(settingOf('cameras', s, true), { make: 'Nikon', model: 'Z6' });
  assert.deepEqual(settingOf('lenses', s, true), { lens: 'L' });
  assert.deepEqual(settingOf('keywords', s, true), { values: ['t1'] });
  assert.deepEqual(settingOf('kinds', s, true), { flags: ['raw'] });
  assert.deepEqual(settingOf('cameras', s, false), { values: ['C'] });
  assert.deepEqual(settingOf('lenses', s, false), { values: ['LL'] });
  assert.deepEqual(settingOf('keywords', s, false), { values: ['kw'] });
  assert.deepEqual(settingOf('kinds', s, false), { values: ['JPEG'] });
  assert.equal(settingOf('rating', st({ minRating: 3 }), true).stars, 3);
  assert.equal(settingOf('rating', st({}, { minRating: 2 }), false).stars, 2);
  // Edit status is its own category; the rating setting no longer carries it
  assert.deepEqual(settingOf('edits', st({}, { edited: 'edited' }), false), { edited: 'edited' });
  assert.equal(settingOf('rating', st({}, { edited: 'unedited' }), false), null);
  assert.equal(settingOf('rating', st({}, { minRating: 2, edited: 'edited' }), false).edited, undefined);
});

test('clearCategory clears both halves', () => {
  const s = st({ minRating: 3, rawOnly: true, tagIds: ['t'], make: 'a', model: 'b', lens: 'c', takenFrom: 'x', takenTo: 'y' },
    { minRating: 3, kinds: ['RAW'], keywords: ['k'], cameras: ['c'], takenFrom: 'x', takenTo: 'y', rejected: 'hide' });
  let r = clearCategory(s, 'rating');
  assert.equal(r.search.minRating, 0); assert.equal(r.filter.minRating, 0); assert.equal(r.filter.rejected, 'all');
  r = clearCategory(st({}, { edited: 'unedited', minRating: 2 }), 'edits');
  assert.equal(r.filter.edited, 'all'); assert.equal(r.filter.minRating, 2);
  r = clearCategory(st({}, { edited: 'unedited', minRating: 2 }), 'rating');
  assert.equal(r.filter.edited, 'unedited'); assert.equal(r.filter.minRating, 0);
  r = clearCategory(s, 'kinds');
  assert.equal(r.search.rawOnly, false); assert.deepEqual(r.filter.kinds, []);
  r = clearCategory(s, 'keywords');
  assert.deepEqual([r.search.tagIds, r.filter.keywords], [[], []]);
  r = clearCategory(s, 'cameras');
  assert.deepEqual([r.search.make, r.search.model, r.search.lens, r.filter.cameras], ['', '', '', []]);
  r = clearCategory(s, 'taken');
  assert.deepEqual([r.search.takenFrom, r.search.takenTo, r.filter.takenFrom, r.filter.takenTo], ['', '', '', '']);
});

test('clearAll clears the words, keeping where and how', () => {
  const base = { text: 'cat', mode: 'filename', source: 'both', scope: 'library', subject: 'edited', library: 'all' };
  const dirty = st({ ...base, minRating: 2, favorites: true, personIds: ['p'], albumIds: ['a'], country: 'NL', city: 'X', rawOnly: true },
    { cameras: ['c'], bodies: ['b'], lenses: ['l'], iso: ['100'], kinds: ['RAW'], rejected: 'only', labels: 1, unlabeled: true, edited: 'only' });
  assert.ok(sameFind(clearAll(dirty), st({ ...base, text: '' })));
  assert.deepEqual([clearAll(dirty).search.text, clearAll(dirty).search.mode], ['', 'filename']);
});

test('active filters count categories, not values', () => {
  assert.equal(findCount(st({ minRating: 3 }, { minRating: 3, rejected: 'hide' }), false), 1);
  assert.equal(findCount(st({ minRating: 3 }, { minRating: 3, rejected: 'hide', edited: 'edited' }), false), 2);
});

test('chips excludes', () => {
  const immichBob = { source: 'immich', id: 'p' }, localAnn = { source: 'local', id: 'u1' };
  const people = (p) => ({ include: [], exclude: [], together: false, none: false, unnamed: false, ...p });
  const s = st({ source: 'both', personIds: ['p'], tagIds: ['t'], minRating: 2, takenFrom: '2020-01-01' },
    { keywords: ['k'], minRating: 2, takenFrom: '2020-01-01', people: people({ include: [immichBob] }) });
  const by = (cs) => Object.fromEntries(cs.map(c => [c.key, c.excludes]));
  // people only Immich knows leave this computer's photos out; ours only, Immich's; both, neither
  const pe = (p) => by(chips(st({ source: 'both' }, { people: people(p) }), true, true)).people;
  assert.equal(pe({ include: [localAnn] }), 'immich');
  assert.equal(pe({ include: [localAnn, immichBob] }), null);
  assert.equal(pe({ include: [localAnn, immichBob], together: true }), 'immich');
  assert.equal(pe({ include: [immichBob], unnamed: true }), 'immich', 'Immich is not asked about unnamed faces');
  let e = by(chips(s, true));
  assert.equal(e.people, 'local'); assert.equal(e.keywords, 'immich'); assert.equal(e.rating, null); assert.equal(e.taken, null);
  const ed = chips(st({ source: 'both' }, { edited: 'edited' }), true);
  assert.deepEqual(ed.map(c => c.key), ['edits']); assert.equal(ed[0].excludes, 'immich');
  assert.deepEqual(chips(st({ source: 'local' }, { edited: 'unedited' }), true).map(c => c.setting), [{ edited: 'unedited' }]);
  assert.deepEqual(chips(st({ source: 'immich' }, { edited: 'edited' }), true), []);
  const rej = st({ source: 'both' }, { rejected: 'hide' });
  assert.equal(by(chips(rej, true)).rating, 'immich');
  const loc = { ...s, search: { ...s.search, source: 'local' } };
  for (const c of chips(loc, true)) assert.equal(c.excludes, null);
  assert.equal(findCount(s, true), chips(s, true).length);
  assert.equal(findCount(NO_FIND, true), 0);
});

test('sameFind', () => {
  const a = st({ text: ' cat ', personIds: ['a', 'b'] }, { cameras: ['x', 'y'] });
  const b = st({ text: 'cat', personIds: ['b', 'a'] }, { cameras: ['y', 'x'] });
  assert.ok(sameFind(a, b));
  assert.ok(!sameFind(a, { ...b, filter: { ...b.filter, minRating: 3 } }));
  assert.ok(!sameFind(a, { ...b, search: { ...b.search, minRating: 3 } }));
});

test('normalizeFind', () => {
  assert.deepEqual(normalizeFind(null), { search: NO_SEARCH, filter: NO_FILTER });
  assert.deepEqual(normalizeFind({}), { search: NO_SEARCH, filter: NO_FILTER });
  const n = normalizeFind({ search: { text: 'x' } });
  assert.deepEqual(n, { search: { ...NO_SEARCH, text: 'x' }, filter: NO_FILTER });
});

test('smartAvailable needs the CLIP model, morfPhoto CLIP, or Immich', () => {
  assert.equal(M.smartAvailable(false, false), false);
  assert.equal(M.smartAvailable(true, false), true);
  assert.equal(M.smartAvailable(false, true), true);
  assert.equal(M.smartAvailable(true, true), true);
  assert.equal(M.smartAvailable(false, false, true), true);
});

test('effectiveSearch searches file names only while Smart is unavailable, without rewriting the stored mode', () => {
  const smart = { ...NO_SEARCH, mode: 'smart', text: 'cat' };
  const stored = JSON.stringify(smart);
  assert.equal(M.effectiveSearch(smart, false).mode, 'filename');
  assert.equal(M.effectiveSearch(smart, false).text, 'cat');
  assert.equal(JSON.stringify(smart), stored, 'the input is not changed');
  assert.equal(M.effectiveSearch(smart, true), smart, 'Smart runs as chosen once it is available');
  const name = { ...smart, mode: 'filename' };
  assert.equal(M.effectiveSearch(name, false), name);
  assert.equal(M.effectiveSearch(name, true), name);
  // a saved filter that asks for Smart degrades the same way, and the mode does not change whether a search runs
  const saved = normalizeFind(JSON.parse(JSON.stringify({ search: smart, filter: NO_FILTER })));
  assert.equal(M.effectiveSearch(saved.search, false).mode, 'filename');
  assert.equal(needsSearch({ ...saved, search: M.effectiveSearch(saved.search, false) }, false), needsSearch(saved, false));
  assert.deepEqual(chips({ ...saved, search: M.effectiveSearch(saved.search, false) }, false), chips(saved, false));
});

test('clipTipVisible: only once known, missing, not dismissed, and not all remote', () => {
  assert.equal(M.clipTipVisible(false, false, false), false, 'not before the first status answer');
  assert.equal(M.clipTipVisible(true, false, false), true);
  assert.equal(M.clipTipVisible(true, true, false), false, 'gone once the model is installed');
  assert.equal(M.clipTipVisible(true, false, true), false, 'never again after dismissing');
  assert.equal(M.clipTipVisible(true, false, false, true), false, 'hidden when remote CLIP covers every folder');
});

test('File type ticks: All RAW, one raw extension, legacy kinds', async () => {
  const { passes, facets } = await import('../app/src/filter.ts');
  const { pickKinds } = M;
  const img = (filename) => ({ filename, rejected: false, edited: false, rating: 0, labels: 0, exif: {}, keywords: [] });
  const names = ['a.ORF', 'b.orf', 'c.DNG', 'd.jpg', 'e.JPEG', 'f.tiff', 'g.cr3'];
  const pass = (kinds) => names.filter((n) => passes(img(n), { ...NO_FILTER, kinds }));
  assert.deepEqual(pass(['ORF']), ['a.ORF', 'b.orf']);
  assert.deepEqual(pass(['RAW']), ['a.ORF', 'b.orf', 'c.DNG', 'g.cr3']);
  assert.deepEqual(pass(['DNG', 'JPG']), ['c.DNG', 'd.jpg', 'e.JPEG']);
  // saved filters from before the extension list still mean what they did
  assert.deepEqual(pass(['JPEG']), ['d.jpg', 'e.JPEG']);
  assert.deepEqual(pass(['TIFF']), ['f.tiff']);
  assert.deepEqual(pass([]), names);
  // the list: the RAW group, its extensions, then the others by name
  assert.deepEqual(facets(names.map(img)).kinds, [['RAW', 4], ['CR3', 1], ['DNG', 1], ['ORF', 2], ['JPG', 2], ['TIFF', 1]]);
  assert.deepEqual(facets([img('a.jpg')]).kinds, [['JPG', 1]]);
  // All RAW and the raw extensions exclude each other; others combine
  assert.deepEqual(pickKinds(['ORF'], ['ORF', 'RAW']), ['RAW']);
  assert.deepEqual(pickKinds(['RAW'], ['RAW', 'ORF']), ['ORF']);
  assert.deepEqual(pickKinds(['RAW'], ['RAW', 'JPG']), ['RAW', 'JPG']);
  assert.deepEqual(pickKinds(['RAW'], []), []);
  // RAW alone still narrows the server to Raw only; an extension does not
  assert.equal(setKinds(st(), ['RAW']).search.rawOnly, true);
  assert.equal(setKinds(st(), ['ORF']).search.rawOnly, false);
});

test('missing information filters use known local metadata and round-trip as Find choices', async () => {
  const { passes, passesSearch, needsRead } = await import('../app/src/filter.ts');
  const filter = { ...NO_FILTER, unrated: true, noKeywords: true, noMetadataText: true };
  const image = {
    filename: 'photo.jpg', rating: 0, rejected: false, edited: false, labels: 0, exif: {},
    keywords: ['Pick'], version_name: 'Copy', metadata: {
      title: '\u00a0', description: '', creator: '', publisher: '', rights: '', notes: '\t',
    },
  };
  for (const matches of [passes, passesSearch]) {
    assert.equal(matches(image, filter), true);
    for (const change of [
      { rating: 1 }, { rejected: true }, { keywords: ['Pick', 'Trip'] }, { keywords: undefined },
      { metadata: undefined }, { metadata: { title: '' } }, { metadata: { ...image.metadata, notes: 'Trip' } },
    ]) assert.equal(matches({ ...image, ...change }, filter), false);
  }
  assert.equal(needsRead(filter), true);
  const saved = normalizeFind(JSON.parse(JSON.stringify({ ...NO_FIND, filter })));
  assert.deepEqual(chips(saved, false).map((chip) => chip.key), ['rating', 'keywords', 'metadata']);
  assert.equal(setStars(saved, 3).filter.unrated, false);
  assert.equal(clearCategory({ ...saved, filter: { ...filter, keywords: ['Pick'] } }, 'keywords').filter.keywords[0], 'Pick');
  assert.deepEqual(clearAll(saved).filter, NO_FILTER);
  const both = { ...saved, search: withSearchIn(saved.search, 'both') };
  assert.ok(chips(both, true).every((chip) => chip.excludes === 'immich'));
  const immich = { ...saved, search: withSearchIn(saved.search, 'immich') };
  assert.deepEqual(effectiveFilter(immich, true), NO_FILTER);
  assert.equal(normalizeFind({ filter: {} }).filter.noMetadataText, false);
});

test('a People filter on the photos of each source: local by its paths, Immich by its own search', async () => {
  const F = await import('../app/src/facesFilter.ts');
  const { passesSearch } = await import('../app/src/filter.ts');
  const bobHere = { source: 'local', id: 'u1' }, bobThere = { source: 'immich', id: 'p1' }, annThere = { source: 'immich', id: 'p2' };
  const who = (p) => ({ ...F.NO_PEOPLE, ...p });
  // what faces_filter_paths answers: /here.jpg has the local Bob, and another source's person is in no local photo
  F.setFaceSource(() => ({ filterPaths: async (f) => {
    const ours = f.include.filter((r) => r.source === 'local');
    const all = !f.together || ours.length === f.include.length;
    return { allow: f.include.length ? (ours.length && all ? ['/here.jpg'] : []) : null, deny: f.exclude.some((r) => r.source === 'local') ? ['/here.jpg'] : [] };
  } }));
  const img = (path, more) => ({ imgid: 1, path, filename: 'a.jpg', rating: 0, rejected: false, labels: 0, edited: false, width: 1, height: 1, exif: { datetime: '' }, ...more });
  const list = [img('/here.jpg'), img('/other.jpg'), img('immich:/srv/there.jpg', { imgid: -1, remote: { assetId: 'a', originalPath: '/srv/there.jpg', localPath: null } })];
  const shown = async (people, source = 'both') => {
    const f = effectiveFilter(st({ source }, { people }), true);
    F.wantFaceSets(f.people);
    await new Promise((r) => setTimeout(r));
    return list.filter((i) => passesSearch(i, f)).map((i) => i.path);
  };
  const here = '/here.jpg', there = 'immich:/srv/there.jpg';
  assert.deepEqual(await shown(who({ include: [bobHere] })), [here], 'a local person');
  assert.deepEqual(await shown(who({ include: [bobThere] })), [there], 'an Immich person');
  assert.deepEqual(await shown(who({ include: [bobHere, bobThere] })), [here, there], 'one of each: both sources');
  assert.deepEqual(await shown(who({ include: [bobHere, bobThere], together: true })), [], 'no source can vouch for both');
  assert.deepEqual(await shown(who({ exclude: [bobHere] })), ['/other.jpg'], 'Immich cannot leave him out');
  // Immich alone: what it cannot answer shows nothing, not everything
  assert.deepEqual((await shown(who({ include: [bobThere] }), 'immich')).filter((p) => p === there), [there]);
  for (const p of [{ include: [bobHere] }, { exclude: [bobThere] }, { unnamed: true }]) {
    const f = effectiveFilter(st({ source: 'immich' }, { people: who(p) }), true);
    assert.equal(F.immichAnswers(f.people), false);
    assert.equal(passesSearch(list[2], f), false);
    assert.equal(chips(st({ source: 'immich' }, { people: who(p) }), true, true)[0].excludes, 'immich', 'and the row says so');
  }
  // any of several Immich people, or all of them
  const sent = (people) => { const { personIds, personAny } = M.setPeople(NO_FIND, people).search; return { personIds, personAny }; };
  assert.deepEqual(sent(who({ include: [bobThere, annThere] })), { personIds: ['p1', 'p2'], personAny: true });
  assert.deepEqual(sent(who({ include: [bobThere, annThere], together: true })), { personIds: ['p1', 'p2'], personAny: false });
  assert.deepEqual(sent(who({ include: [bobThere] })), { personIds: ['p1'], personAny: false });
});

test("a People filter's photos and Find's lists follow a change to the faces", async () => {
  const F = await import('../app/src/facesFilter.ts');
  const { facetWithin, passes } = await import('../app/src/filter.ts');
  const people = { ...F.NO_PEOPLE, include: [{ source: 'local', id: 'follows' }] };
  const f = { ...NO_FILTER, people };
  const asked = [];
  F.setFaceSource(() => ({ filterPaths: () => new Promise((answer) => asked.push((allow) => answer({ allow, deny: [] }))) }));
  const img = (path, lens) => ({ imgid: 1, path, filename: 'a.jpg', rating: 0, rejected: false, labels: 0, edited: false, width: 1, height: 1, exif: { datetime: '', lens } });
  const list = [img('/a.jpg', 'Lens A'), img('/b.jpg', 'Lens B')];
  const lenses = () => facetWithin(list, f, {}, 'lenses');
  const settle = () => new Promise((r) => setTimeout(r));

  F.wantFaceSets(people);
  assert.deepEqual(lenses(), [], 'no paths yet');
  // someone is named while the paths are on their way: these are from before that
  F.dropFaceSets();
  asked[0](['/a.jpg']);
  await settle();
  assert.deepEqual(lenses(), [['Lens A', 1]], 'the lists are counted again when the paths arrive');
  F.wantFaceSets(people);
  assert.equal(asked.length, 2, 'and the paths are asked for again');
  asked[1](['/a.jpg', '/b.jpg']);
  await settle();
  assert.ok(list.every((i) => passes(i, f)));
  assert.deepEqual(lenses(), [['Lens A', 1], ['Lens B', 1]]);
  F.wantFaceSets(people);
  assert.equal(asked.length, 2, 'up to date: not asked for again');
});

test("Immich's people in the last search and in older saved filters come back as the People filter", () => {
  const refs = (...ids) => ids.map((id) => ({ source: 'immich', id }));
  for (const together of [true, false]) {
    const set = M.setPeople(NO_FIND, { ...NO_FILTER.people, include: refs('p', 'q'), together });
    const back = { search: set.search, filter: localFilterFromSearch(set.search) };
    assert.deepEqual(back.filter.people, set.filter.people, 'after a restart');
    assert.deepEqual(chips(withSearchInBoth(back), true, false).map((c) => c.key), ['people'], 'its row is on, so it can be cleared');
    // nor is it hidden where no source can answer it (this computer only, People off): it leaves out every photo there
    assert.deepEqual(chips(back, false, false).map((c) => c.key), ['people']);
    assert.deepEqual(chips({ ...back, search: withSearchIn(back.search, 'folder') }, true, false).map((c) => c.key), ['people']);
    const cleared = withFilter(back, NO_FILTER);
    assert.ok(sameFind(cleared, NO_FIND));
    assert.deepEqual(cleared.search.personIds, []);
  }
  // before People had the row, several people were all wanted
  const old = normalizeFind({ search: { source: 'immich', personIds: ['p', 'q'] } });
  assert.deepEqual(old.filter.people.include, refs('p', 'q'));
  assert.equal(old.filter.people.together, true);
  assert.equal(old.search.personAny, false);
});
function withSearchInBoth(s) { return { ...s, search: withSearchIn(s.search, 'both') }; }
