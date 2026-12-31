// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { letterOf } from '../app/src/cullKeys.ts';
import { cullingKey, pickCullingTarget, fallbackPhoto, autoAdvanceStep, autoAdvanceTarget, fitLightbox, fitNoUpscale, keywordTargets, cullingReadAhead, parsePairFormat, preferredStackMember, PreviewQueue } from '../app/src/culling.ts';
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./')) {
      const url = new URL(spec + '.ts', ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
});
const { stepAllFrames } = await import('../app/src/cullLightbox.ts');

test('keyword selection wins over hover, including filtered-out selections', () => {
  const images = [{imgid: 1}, {imgid: 2}, {imgid: 3}];
  assert.deepEqual(keywordTargets(images, new Set([1, 2]), 3), images.slice(0, 2));
  assert.deepEqual(keywordTargets(images, new Set(), 3), [images[2]]);
  assert.deepEqual(keywordTargets(images, new Set()), []);
  assert.deepEqual(keywordTargets([{imgid: 1, remote: {}}], new Set([1]), 1), []);
});

test('rapid navigation replaces queued neighbors but lets active work finish', async () => {
  const q = new PreviewQueue();
  let finish;
  const calls = [];
  const first = q.enqueue(() => new Promise(resolve => { calls.push('active'); finish = resolve; }));
  const old = q.enqueue(async () => calls.push('obsolete'));
  const rejection = assert.rejects(old, /superseded/);
  q.replace();
  const next = q.enqueue(async () => calls.push('foreground'));
  assert.deepEqual(calls, ['active']);
  finish();
  await Promise.all([first, next, rejection]);
  assert.deepEqual(calls, ['active', 'foreground']);
});

test('failed work does not block subsequent previews', async () => {
  const q = new PreviewQueue();
  const failed = q.enqueue(async () => { throw Error('decode failed'); });
  const next = q.enqueue(async () => 42);
  await assert.rejects(failed, /decode failed/);
  assert.equal(await next, 42);
});

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const component = readFileSync(new URL('../app/src/GridCulling.tsx', import.meta.url), 'utf8');
const start = component.indexOf('    const key = (e: KeyboardEvent)');
const end = component.indexOf('    window.addEventListener("keydown"', start);
const body = transformSync('handler.ts', component.slice(start, end)).code;
const createHandler = new Function('env', `with(env) { ${body}; return key; }`);
// the component's own `mates`, `mark` and `togglePick`, on the fixture's photo and stacks
const marksStart = component.indexOf('  const mates = head && current');
const marksEnd = component.indexOf('\n', component.indexOf('  const togglePick = ', marksStart));
const marksBody = transformSync('marks.ts', component.slice(marksStart, marksEnd)).code;
const marksFile = readFileSync(new URL('../app/src/photoMarks.ts', import.meta.url), 'utf8');
const editsStart = marksFile.indexOf('export function stackEdits');
const stackEdits = new Function(`${transformSync('edits.ts', marksFile.slice(editsStart, marksFile.indexOf('\n}\n', editsStart) + 3))
  .code.replace('export function', 'return function').replace(/export\s*\{[^}]*\};?/, '')}`)();
const createMarks = new Function('env', `with(env) { ${marksBody}; return { mark, togglePick }; }`);
function marksOf(env, calls) {
  const base = { covers: new Map(), isRemote: () => false, isPicked: (i) => !!i.picked, stackEdits, ...env };
  base.onMeta = (i, v) => calls.push(['meta', i.imgid, v]);
  base.onTogglePick = (list) => calls.push(['pick', ...list.map((i) => i.imgid)]);
  const now = () => { const current = env.current; return createMarks({ ...base, current, head: env.head ?? current }); };
  env.mark = (fields) => now().mark(fields);
  env.togglePick = () => now().togglePick();
}
function fixture(overrides = {}) {
  const calls = [];
  const images = [{ imgid: 1, labels: 0 }, { imgid: 2, labels: 0 }, { imgid: 3, labels: 0 }];
  const env = { reviewing: false, compareOn: false, cv: null, subject: null, video: false, remotePhoto: false, writing: false, targets: [], photo: null, current: null, images, allImages: images, keywordScope: null,
    selection: new Set([1,2]), anchor: 2, keywordTargets, cullingKey, pickCullingTarget, autoAdvanceStep, autoAdvanceTarget, stepAllFrames, autoAdvance: false, letterOf, reviewKey: () => null, reviewDecision: () => undefined, reviewedNext: () => calls.push(['reviewedNext']), direction: {current:1},
    zoomRef: {current:null}, zoomAnchor: {current:null},
    document: { querySelector: selector => selector.includes(':hover') ? {getAttribute: () => '3'} : null },
    setTargets: v => calls.push(['targets', v]), keywordGeneration: { current: 0 }, space: {current:false}, setSpaceHeld() {},
    setPhoto: v => calls.push(['photo', v]), keywords: v => calls.push(['keywords', v.map(i => i.imgid)]),
    setZoom: v => calls.push(['zoom', v]),
    ...overrides };
  marksOf(env, calls);
  const press = (key, target = {}, modifiers = {}) => createHandler(env)({key, ...modifiers, target: {closest: () => false, ...target},
    preventDefault() {}, stopImmediatePropagation() {}});
  return { env, calls, press };
}
test('actual K handler prefers selection; F starts under the pointer', () => {
  const {press, calls} = fixture();
  press('k'); press('f');
  assert.deepEqual(calls, [['keywords', [1,2]], ['photo', 3]]);
});
test('actual K handler uses the ordinary keyword scope but keeps an explicit lightbox photo', () => {
  const scoped = fixture({ keywordScope: () => [{ imgid: 1, labels: 0 }], selection: new Set([1, 2]) });
  scoped.press('k');
  assert.deepEqual(scoped.calls, [['keywords', [1]]], 'the filter-hidden selected photo never reaches the dialog');

  const lightbox = fixture({ current: { imgid: 2, labels: 0 }, keywordScope: () => [{ imgid: 1, labels: 0 }], selection: new Set([1, 2]) });
  lightbox.press('k');
  assert.deepEqual(lightbox.calls, [['keywords', [2]]], 'the displayed lightbox photo is an explicit target');
});

test('lightbox arrows and metadata operate on displayed photo only', () => {
  const f = fixture({ photo: 2, current: {imgid: 2, labels: 0} });
  f.env.current = f.env.images[1];
  f.press('ArrowRight'); f.press('5'); f.press('k');
  assert.deepEqual(f.calls, [['photo',3], ['meta',2,{rating:5,rejected:false}], ['keywords',[2]]]);
});
test('a stack file receives ratings while arrows navigate from its grid tile', () => {
  const jpeg = { imgid: 9, labels: 0 };
  const { press, calls } = fixture({ photo: 2, current: jpeg });
  press('ArrowRight', { tagName: 'SELECT' });
  press('3');
  press('ArrowRight');
  assert.deepEqual(calls, [['meta', 9, { rating: 3, rejected: false }], ['photo', 3]]);
});

test('a mark in the lightbox goes to every file of a collapsed stack, whichever is shown', () => {
  const raw = { imgid: 2, labels: 4 }, jpeg = { imgid: 9, labels: 0 };
  const collapsed = { photo: 2, head: raw, current: jpeg, covers: new Map([[2, [jpeg]]]) };
  const f = fixture(collapsed);
  f.press('5'); f.press('x'); f.press('6'); f.press('p', {}, { code: 'KeyP' });
  assert.deepEqual(f.calls, [
    ['meta', 9, { rating: 5, rejected: false }], ['meta', 2, { rating: 5, rejected: false }],
    ['meta', 9, { rejected: true }], ['meta', 2, { rejected: true }],
    ['meta', 9, { labels: 1 }], ['meta', 2, { labels: 5 }],
    ['pick', 9, 2],
  ]);
  // an expanded stack, or stacking off: only the file on show
  const alone = fixture({ ...collapsed, covers: new Map() });
  alone.press('5');
  assert.deepEqual(alone.calls, [['meta', 9, { rating: 5, rejected: false }]]);
});

test('physical P toggles Pick on the displayed photo and ignores held keys', () => {
  const f = fixture({ photo: 2, current: {imgid: 2} });
  f.press('z', {}, {code: 'KeyP'});
  f.press('p', {}, {code: 'KeyP', repeat: true});
  f.press('P', {}, {code: 'KeyP', shiftKey: true});
  f.press('p', {closest: () => true}, {code: 'KeyP'});
  assert.deepEqual(f.calls, [['pick', 2]]);
});
test('typing in a keyword input never runs F or K', () => {
  const f = fixture();
  f.press('f', {closest: () => true}); f.press('k', {closest: () => true});
  assert.deepEqual(f.calls, []);
});
test('Escape closes keyword dialog before closing the lightbox', () => {
  const f = fixture({photo: 2, targets: [{imgid:2}]});
  f.press('Escape', {closest: () => true});
  assert.deepEqual(f.calls, [['targets', []]]);
});
test('Z toggles Fit and 100% on the displayed photo', () => {
  const f = fixture({photo:2, current:{imgid:2}});
  f.press('z');
  assert.deepEqual(f.calls, [['zoom',1]]);
});

test('first paint borrows the exact virtual-copy thumbnail without closing it', () => {
  const begin = component.indexOf('    const small = kept ? undefined : thumbnail(current.imgid);');
  const end = component.indexOf('    const cameraPreviewFor = (entry:', begin);
  const body = new Function('thumbnail', 'current', 'detailed', 'canvas', 'setPaintSize', 'viewport', 'fitNoUpscale', 'devicePixelRatio', 'kept', 'shown', 'id', component.slice(begin, end));
  const shown = {current: null};
  const paint = (...a) => body(...a.concat(Array(8 - a.length).fill(undefined)), false, shown, 'photo');
  const calls = [];
  const bitmaps = new Map([[1, {width: 240, height: 160}], [2, {width: 160, height: 240}]]);
  const canvas = {current: {width: 0, height: 0, style: {}, getContext: () => ({drawImage: b => calls.push(b)})}};
  paint(id => bitmaps.get(id), {imgid: 2}, false, canvas, () => {}, {current:{clientWidth:800,clientHeight:600}}, fitNoUpscale, 1);
  assert.deepEqual(calls, [bitmaps.get(2)]);
  assert.equal(canvas.current.height, 240);
  // the thumbnail is shown at its own size, not stretched to the frame
  assert.equal(canvas.current.style.height, "240px");
  assert.equal(canvas.current.style.width, "160px");
  // on a 2x screen, at half its pixel size in CSS pixels
  paint(id => bitmaps.get(id), {imgid: 2}, false, canvas, () => {}, {current:{clientWidth:800,clientHeight:600}}, fitNoUpscale, 2);
  assert.equal(canvas.current.style.height, "120px");
  paint(id => bitmaps.get(id), {imgid: 1}, true, canvas, () => {}, {current:null});
  assert.equal(calls.length, 2, 'detail loading keeps the existing frame');
  assert.deepEqual(shown.current, {id:'photo', long:240}, 'the canvas knows which photo it holds');
  // back to Fit over the photo already drawn: no small thumbnail in between
  body(id => bitmaps.get(id), {imgid: 2}, false, canvas, () => {}, {current:{clientWidth:800,clientHeight:600}}, fitNoUpscale, 1, true, shown, 'photo');
  assert.equal(calls.length, 2, 'a kept photo is not replaced by its thumbnail');
});

test('lightbox keeps a fixed 90% viewport frame across photos and zoom modes', () => {
  const frame = fitLightbox(1600, 900);
  assert.deepEqual(frame, {width:1440, height:810});
  for (const [w,h] of [[6000,4000],[4000,6000],[400,300],[300,600]]) {
    assert.deepEqual(fitLightbox(1600, 900), frame, `${w}x${h} photo keeps the same frame`);
  }
  assert.deepEqual(fitLightbox(400, 300), {width:360, height:268}, 'a 16 px margin at least');
});

test('Fit never upscales: a preview smaller than the frame keeps its own pixels', () => {
  // a large preview shrinks to fit
  assert.equal(fitNoUpscale(1000, 500, 4000, 2000, 2), .25);
  // a small one stays at one bitmap pixel per screen pixel (CSS scale 1/dpr), centered
  assert.equal(fitNoUpscale(2000, 1000, 800, 400, 2), .5);
  assert.equal(fitNoUpscale(2000, 1000, 800, 400, 1), 1);
  // exactly the frame's size is not scaled
  assert.equal(fitNoUpscale(1000, 500, 2000, 1000, 2), .5);
});

const sessionSource = readFileSync(new URL('../app/src/session.ts', import.meta.url), 'utf8');
const saveMethod = /^  async saveForPreview\(\) \{\n([\s\S]*?)^  \}/m.exec(sessionSource);
assert.ok(saveMethod, 'finds the Session.saveForPreview method');
const saveForPreview = new Function('traced', 'commands', 'window',
  `return async function saveForPreview() {\n${saveMethod[1]}};`)((_, fn) => fn(), {save: async () => ({edited:true})}, {clearTimeout(){}});
test('an unchanged editor never delays preview waiting for its background rendering', async () => {
  const owner = {unsaved:false, saving:null, dirty:new Set(), liquifyDirty:new Map(), modulePending:[],
    settledAndSaved() { throw Error('must not wait for unrelated rendering'); }};
  await saveForPreview.call(owner);
});
test('pending edits are flushed and saved before their processed preview', async () => {
  const calls = [];
  const owner = {unsaved:true, saving:null, dirty:new Set(), liquifyDirty:new Map(), modulePending:[],
    flushEdits() { calls.push('flush'); },
    async settledAndSaved() { calls.push('settle'); },
    async saveNow() { calls.push('save'); this.unsaved = false; }};
  await saveForPreview.call(owner);
  assert.deepEqual(calls, ['flush','settle','save']);
  assert.equal(owner.unsaved, false);
});

test('culling read-ahead: nearest first in the direction of travel, then the next set, then behind', () => {
  const images = Array.from({length:7}, (_, i) => ({imgid:i+1}));
  const ids = (at, dir, o, after = []) => {
    const r = cullingReadAhead(images, at, dir, after, o);
    return { memory: r.memory.map(i => i.imgid), disk: r.disk.map(i => i.imgid) };
  };
  assert.deepEqual(ids(4, 1, {memory:2, behind:0, disk:2}), { memory:[5,6], disk:[7] });
  assert.deepEqual(ids(4, -1, {memory:1, behind:1, disk:5}), { memory:[3,5], disk:[2,1] });
  assert.deepEqual(ids(4, 1, {memory:0, behind:0, disk:0}), { memory:[], disk:[] });
  // the walk is one set: the next set's photos follow its end, none twice, none from a server
  const next = [{imgid:20}, {imgid:6}, {imgid:21, remote:{}}, {imgid:22}];
  assert.deepEqual(ids(5, 1, {memory:3, behind:1, disk:9}, next), { memory:[6,7,20,4], disk:[22] });
  assert.deepEqual(ids(99, 1, {memory:3, behind:1, disk:9}, next), { memory:[], disk:[] });
  assert.deepEqual(cullingReadAhead([{imgid:1},{imgid:2,remote:{}}], 1, 1, [], {memory:3, behind:3, disk:3}), { memory:[], disk:[] });
});

test('lightbox rating, color and rejection keys match the regular photo shortcuts', () => {
  const f = fixture({photo:2});
  f.env.current = {...f.env.images[1], rejected:true};
  for (const key of ['0','1','2','3','4','5','6','7','8','9','x']) f.press(key);
  assert.deepEqual(f.calls.slice(0,6), Array.from({length:6}, (_, rating) => ['meta',2,{rating,rejected:false}]));
  assert.deepEqual(f.calls.slice(6,10), [1,2,4,8].map(labels => ['meta',2,{labels}]));
  assert.deepEqual(f.calls[10], ['meta',2,{rejected:false}]);
});

test('video playback owns Space and disables photo zoom while leaving marking and navigation active', () => {
  const f = fixture({ photo: 2, video: true });
  f.env.current = f.env.images[1];
  const player = {
    paused: true,
    async play() { this.paused = false; },
    pause() { this.paused = true; },
  };
  f.env.viewport = { current: { querySelector: () => player } };
  f.press(' ', {}, { code: 'Space' });
  assert.equal(player.paused, false);
  f.press(' ', {}, { code: 'Space', repeat: true });
  assert.equal(player.paused, false);
  f.press(' ', {}, { code: 'Space' });
  assert.equal(player.paused, true);
  f.press('z'); f.press('4'); f.press('ArrowRight');
  assert.deepEqual(f.calls, [['meta', 2, { rating: 4, rejected: false }], ['photo', 3]]);
});

test('an unresolved Immich photo can be browsed without writing photo metadata', () => {
  const f = fixture({ photo: 2, remotePhoto: true });
  f.env.current = f.env.images[1];
  f.press('z'); f.press('4'); f.press('k'); f.press('x'); f.press('p', {}, { code: 'KeyP' });
  f.press('ArrowRight');
  assert.deepEqual(f.calls, [['photo', 3]]);
});

test('Space in the lightbox arms panning and leaves photo/metadata unchanged', () => {
  const f = fixture({photo:2});
  f.press(' ');
  assert.equal(f.env.space.current, true);
  assert.deepEqual(f.calls, []);
});

const viewportStart = component.indexOf('<div ref={viewport}');
const clickStart = component.indexOf('onClick={', viewportStart) + 'onClick={'.length;
const clickEnd = component.indexOf('\n          onDoubleClick=', clickStart);
const clickSource = component.slice(clickStart, clickEnd).trim().slice(0,-1);
const createClick = new Function('env', `with(env) { return (${clickSource}); }`);
test('single click toggles Fit and 100%, second click of double-click does not toggle again', () => {
  let zoom=null, count=0;
  const zoomRef={current:null};
  const env = {remotePhoto:false,panClick:{current:false},space:{current:false},zoomAnchor:{current:null},
    zoomRef,
    canvas:{current:{getBoundingClientRect:()=>({left:0,top:0,width:400,height:300})}},
    setZoom(value) { zoom=zoomRef.current=value; count++; }};
  const click=createClick(env);
  const e={detail:1, clientX:100,clientY:150,currentTarget:{getBoundingClientRect:()=>({left:0,top:0})}};
  click(e);
  assert.equal(zoom,1);
  assert.deepEqual(env.zoomAnchor.current,{ix:.25,iy:.5,sx:100,sy:150});
  click({...e,detail:2});
  assert.equal(count,1);
});
test('Space-click and a pan-release click never toggle zoom', () => {
  const env={remotePhoto:false,panClick:{current:true},space:{current:false},setZoom(){throw Error('unexpected zoom');}};
  const click=createClick(env);
  click({detail:1});
  assert.equal(env.panClick.current,false);
  env.space.current=true;
  click({detail:1});
});

const loaderStart = component.indexOf('    const cameraPreviewFor = (entry:');
const loaderEnd = component.indexOf('    const show = async', loaderStart);
const loaderSource = transformSync('loader.ts', component.slice(loaderStart, loaderEnd)).code;
const makeLoader = env => new Function('env', `with(env) { ${loaderSource}; return load; }`)({
  activeEditorId: undefined, pendingPreviews: {current: new Map()}, cameraFit: false, keep: {current: new Set()},
  revisionOf: undefined, refreshPending: undefined,
  fileKind: filename => filename?.endsWith('.ORF') ? 'RAW' : 'JPEG', ...env,
});
test('camera preview mode keeps edited RAW Fit previews separate and leaves detail edited', async () => {
  const requests = [];
  const env = {
    previews:{current:new Map()}, epoch:0, previewEpoch:{current:0},
    fetchCachedThumb:async (_entry, _size, _source, camera) => {
      requests.push(['disk', camera]); return null;
    },
    fetchThumb:async (_id, _size, _entry, _proof, _foreground, _source, camera) => {
      requests.push(['engine', camera]); return {close() {}};
    },
  };
  const entry = {imgid:1, filename:'photo.ORF', edited:true};
  const normal = makeLoader(env);
  const camera = makeLoader({...env, cameraFit:true});
  const edited = await normal(entry, 800);
  assert.notEqual(await camera(entry, 800), edited);
  assert.equal(await normal(entry, 800), edited);
  await camera(entry, 0);
  await camera({imgid:2, filename:'photo.JPG', edited:true}, 800);
  assert.deepEqual(requests, [false, true, false, false].flatMap(mode => [['disk', mode], ['engine', mode]]));
});
test('Fit requests source pixels for unedited RAW and JPEG files', async () => {
  const calls = [];
  const load = makeLoader({
    previews:{current:new Map()}, epoch:0, previewEpoch:{current:0},
    fetchCachedThumb:async (_entry, _size, embedded) => { calls.push(['disk', embedded]); return null; },
    fetchThumb:async (_id, _size, _entry, _proof, _foreground, embedded) => {
      calls.push(['engine', embedded]); return {close() {}};
    },
  });
  await load({imgid:1, filename:'photo.ORF', edited:false}, 800);
  await load({imgid:2, filename:'photo.ORF', edited:true}, 800);
  await load({imgid:3, filename:'photo.JPG', edited:false}, 800);
  await load({imgid:1, filename:'photo.ORF', edited:false}, 0);
  await load({imgid:4, filename:'photo.JPG', edited:true}, 800);
  assert.deepEqual(calls, [true, false, true, false, false].flatMap(source => [['disk', source], ['engine', source]]));
});
test('a paste replaces the held preview and skips the disk until its thumbnail refresh', async () => {
  const calls = [], revisions = new Map(), pending = new Set();
  const load = makeLoader({
    previews:{current:new Map()}, epoch:0, previewEpoch:{current:0},
    revisionOf: id => revisions.get(id) ?? 0, refreshPending: id => pending.has(id),
    fetchCachedThumb:async () => { calls.push('disk'); return {close() {}}; },
    fetchThumb:async () => { calls.push('engine'); return {close() {}}; },
  });
  const entry = {imgid:1, path:'raw', version:0, filename:'photo.ORF', edited:true};
  const before = await load(entry, 800);
  revisions.set(1, 1); pending.add(1);
  const pasted = await load(entry, 800);
  assert.notEqual(pasted, before, 'the pasted photo is not shown its old preview');
  assert.equal(await load(entry, 800), pasted);
  pending.delete(1); revisions.set(1, 2);
  await load(entry, 800);
  assert.deepEqual(calls, ['disk', 'engine', 'disk'], 'after the refresh the disk (render-ahead) is used');
});
test('preview memory cache reuses pixels, bounds ownership and separates virtual copies', async () => {
  let reads = 0, closes = 0;
  const env = {previews:{current:new Map()}, epoch:0, previewEpoch:{current:0},
    fetchCachedThumb:async () => { reads++; return {close(){closes++;}}; },
    fetchThumb:async () => { throw Error('unexpected render'); }};
  const load = makeLoader(env);
  const first = await load({imgid:1,path:'raw',version:0}, 800);
  assert.equal(await load({imgid:1,path:'raw',version:0}, 800), first);
  assert.equal(reads, 1);
  for (let imgid=2;imgid<=10;imgid++) await load({imgid,path:'raw',version:0},800);
  assert.equal(env.previews.current.size,8);
  assert.equal(closes,2);
  // the photo shown and those read ahead for it are never the ones evicted
  const held = [...env.previews.current.keys()][0];
  const keepEnv = {...env, keep:{current:new Set([held])}};
  await makeLoader(keepEnv)({imgid:11,path:'raw',version:0},800);
  assert.ok(env.previews.current.has(held));
  assert.equal(env.previews.current.size,8);
  await load({imgid:10,path:'raw',version:1},800);
  assert.equal(reads,12,'changed version needs fresh pixels');
  const before=env.previews.current.size;
  const detail=await load({imgid:10,path:'raw',version:1},0);
  assert.equal(env.previews.current.size,before,'native detail is not retained');
  detail.close();
});
test('foreground joins a matching native read-ahead request and can retry a failed render', async () => {
  let rejects;
  const renders = [];
  const pendingPreviews = {current: new Map()};
  const env = {previews:{current:new Map()}, pendingPreviews, epoch:0, previewEpoch:{current:0},
    fetchCachedThumb:async () => null,
    fetchThumb:(_id, _size, _entry, _proof, foreground) => {
      renders.push(foreground);
      if (!foreground) return new Promise((_resolve, reject) => { rejects = reject; });
      return Promise.resolve({close(){}});
    }};
  const entry = {imgid:1,path:'raw',version:0};
  const background = makeLoader(env)(entry, 800);
  const foreground = makeLoader(env)(entry, 800, true);
  const results = Promise.allSettled([background, foreground]);
  await Promise.resolve();
  assert.deepEqual(renders, [false]);
  rejects(Error('render failed'));
  assert.deepEqual((await results).map(result => result.reason.message), ['render failed', 'render failed']);
  assert.equal(pendingPreviews.current.size, 0);
  assert.ok(await makeLoader(env)(entry, 800, true));
  assert.deepEqual(renders, [false, true]);
});

test('closing lightbox disposes late preview results instead of retaining them', async () => {
  let finish, closed=false;
  const env={previews:{current:new Map()},epoch:0,previewEpoch:{current:0},
    fetchCachedThumb:() => new Promise(resolve => { finish=resolve; })};
  const pending=makeLoader(env)({imgid:1},800);
  env.previewEpoch.current++;
  finish({close(){closed=true;}});
  assert.equal(await pending,null);
  assert.equal(closed,true);
  assert.equal(env.previews.current.size,0);
});

test('cached foreground draws immediately even while native speculative work is busy', async () => {
  const start=component.indexOf('    const ahead = () =>');
  const end=component.indexOf('    void show().catch', start);
  const source=transformSync('show.ts',component.slice(start,end)).code;
  const pixels={}; const calls=[];
  const current={imgid:2};
  const next={imgid:3,edited:true};
  const env={remotePhoto:false,isVideo:()=>false,photo:2,current,images:[current,next],direction:{current:1},size:800,key:()=> 'second',
    previews:{current:new Map([['second',pixels]])},stale:false,detailed:false,
    q:{enqueue(){throw Error('cached foreground must bypass native queue');}},
    draw:b=>calls.push(b),setDetail(){},setBusy(){},
    kept:false,keep:{current:new Set()},warmAhead(){},aheadOf:()=>({memory:[next],disk:[]}),
    setTimeout:(_run,delay)=>{calls.push(delay); return 123;},timer:undefined};
  await new Function('env',`with(env) { ${source}; return show(); }`)(env);
  assert.deepEqual(calls,[pixels,0]);
});

const state = (o = {}) => ({ photo: null, keywordsOpen: false, writing: false, blocked: false,
  modalOpen: false, hasTarget: true, hasCurrent: true, ...o });
const act = (k, o) => cullingKey(k, state(o));

test('Escape closes the keyword dialog first, then the lightbox, and waits while writing', () => {
  assert.deepEqual(act('escape', { photo: 4, keywordsOpen: true }), { kind: 'consume', action: { type: 'closeKeywords' } });
  assert.deepEqual(act('escape', { photo: 4, keywordsOpen: true, writing: true }), { kind: 'consume', action: { type: 'none' } });
  assert.deepEqual(act('escape', { photo: 4 }), { kind: 'consume', action: { type: 'closeLightbox' } });
  // the keyword dialog's Escape wins even over modifier or editable-field blocking
  assert.equal(act('escape', { keywordsOpen: true, blocked: true }).action.type, 'closeKeywords');
  assert.equal(act('escape').kind, 'ignore');
  assert.equal(act('escape', { photo: 4, blocked: true }).kind, 'ignore');
});

test('z toggles zoom, arrows step, space holds, only in the lightbox', () => {
  assert.equal(act('z', { photo: 1 }).action.type, 'toggleZoom');
  assert.equal(act('z', { photo: 1, hasCurrent: false }).action.type, 'none');
  assert.equal(act('z').kind, 'ignore');
  assert.deepEqual(act('arrowleft', { photo: 1 }).action, { type: 'step', by: -1 });
  assert.deepEqual(act('arrowright', { photo: 1 }).action, { type: 'step', by: 1 });
  assert.equal(act('arrowright').kind, 'ignore');
  assert.equal(act(' ', { photo: 1 }).action.type, 'holdSpace');
  assert.equal(act(' ', { photo: 1, keywordsOpen: true }).kind, 'swallow');
  assert.equal(act(' ').kind, 'ignore');
});

test('ratings, color labels and reject act on the current photo', () => {
  assert.deepEqual(act('0', { photo: 1 }).action, { type: 'rate', value: 0 });
  assert.deepEqual(act('5', { photo: 1 }).action, { type: 'rate', value: 5 });
  assert.deepEqual(act('6', { photo: 1 }).action, { type: 'label', bit: 0 });
  assert.deepEqual(act('9', { photo: 1 }).action, { type: 'label', bit: 3 });
  assert.equal(act('x', { photo: 1 }).action.type, 'toggleReject');
  assert.equal(act('3', { photo: 1, hasCurrent: false }).action.type, 'none');
  // a lightbox swallows other keys; the grid ignores ratings
  assert.equal(act('q', { photo: 1 }).kind, 'swallow');
  assert.equal(act('3').kind, 'ignore');
  assert.equal(act('3', { photo: 1, keywordsOpen: true }).kind, 'ignore');
});

test('f and k open from the grid only with a target; open modals block the grid', () => {
  assert.equal(act('f').action.type, 'toggleLightbox');
  assert.equal(act('k').action.type, 'keywords');
  assert.equal(act('f', { hasTarget: false }).kind, 'ignore');
  assert.equal(act('f', { modalOpen: true }).kind, 'ignore');
  assert.equal(act('f', { photo: 1, modalOpen: true }).action.type, 'toggleLightbox');
  assert.equal(act('f', { blocked: true }).kind, 'ignore');
});

test('the lightbox falls back to the photo now at the same position, else the last, else closes', () => {
  const list = [{ imgid: 10 }, { imgid: 11 }, { imgid: 12 }];
  assert.equal(fallbackPhoto(list, 1), 11);
  assert.equal(fallbackPhoto(list, 7), 12);
  assert.equal(fallbackPhoto([], 0), null);
});

test('auto advance picks the next photo in the last arrow direction, including across Compare strip', () => {
  const images = [{imgid: 1}, {imgid: 2}, {imgid: 3}];
  const strip = [{imgid: 10}, {imgid: 11}];
  const s = { on: true, repeat: false, remote: false, compare: false, images, strip, photo: 2, direction: 1 };
  assert.equal(autoAdvanceTarget(s), 3);
  assert.equal(autoAdvanceTarget({ ...s, direction: -1 }), 1);
  // the end of the list: stay on the photo
  assert.equal(autoAdvanceTarget({ ...s, photo: 3 }), null);
  assert.equal(autoAdvanceTarget({ ...s, photo: 1, direction: -1 }), null);
  // off, a held key, a remote photo (nothing changed)
  assert.equal(autoAdvanceTarget({ ...s, on: false }), null);
  assert.equal(autoAdvanceTarget({ ...s, repeat: true }), null);
  assert.equal(autoAdvanceTarget({ ...s, remote: true }), null);
  assert.equal(autoAdvanceTarget({ ...s, photo: null }), null);
  assert.equal(autoAdvanceTarget({ ...s, photo: 9 }), null);
  // Compare walks strip and signals reviewNext when going forward past the last frame
  assert.deepEqual(autoAdvanceStep({ ...s, compare: true, photo: 10 }), { photo: 11, reviewNext: false });
  assert.deepEqual(autoAdvanceStep({ ...s, compare: true, photo: 11 }), { photo: null, reviewNext: true });
  assert.deepEqual(autoAdvanceStep({ ...s, compare: true, photo: 10, direction: -1 }), { photo: null, reviewNext: false });
  assert.deepEqual(autoAdvanceStep({ ...s, photo: 3 }), { photo: null, reviewNext: false });
  assert.deepEqual(autoAdvanceStep({ ...s, compare: true, on: false, photo: 11 }), { photo: null, reviewNext: false });
});

test('auto advance uses the list from before the change, so a photo filtered out by it does not double step', () => {
  const before = [{imgid: 1}, {imgid: 2}, {imgid: 3}];
  const s = { on: true, repeat: false, remote: false, compare: false, images: before, photo: 2, direction: 1 };
  // photo 2 leaves the filtered list after the change; the target is still 3, which stays in it
  const after = before.filter((i) => i.imgid !== 2);
  const to = autoAdvanceTarget(s);
  assert.equal(to, 3);
  // with the shown photo already 3, the fallback has nothing to do (the old index 1 is photo 3)
  assert.equal(after.some((i) => i.imgid === to), true);
  assert.equal(fallbackPhoto(after, after.indexOf(after.find((i) => i.imgid === to))), to);
});

test('actual handler: auto advance follows a rating, pick and label key, not a repeat or a click', () => {
  const images = [{ imgid: 1, labels: 0 }, { imgid: 2, labels: 0 }, { imgid: 3, labels: 0 }];
  const { press, calls } = fixture({ autoAdvance: true, images, photo: 2, current: images[1] });
  press('3'); press('p', {}, { code: 'KeyP' }); press('7');
  assert.deepEqual(calls, [['meta', 2, { rating: 3, rejected: false }], ['photo', 3], ['pick', 2], ['photo', 3],
    ['meta', 2, { labels: 2 }], ['photo', 3]]);
  calls.length = 0;
  press('3', {}, { repeat: true });
  assert.deepEqual(calls.filter(c => c[0] === 'photo'), []);
  const off = fixture({ autoAdvance: false, images, photo: 2, current: images[1] });
  off.press('3');
  assert.deepEqual(off.calls.filter(c => c[0] === 'photo'), []);
});

test('actual handler: auto advance after X writes the flag on the shown photo, or decides the review proposal', () => {
  const images = [{ imgid: 1, labels: 0 }, { imgid: 2, labels: 0, rejected: false }, { imgid: 3, labels: 0 }];
  const plain = fixture({ autoAdvance: true, images, photo: 2, current: images[1] });
  plain.press('x');
  assert.deepEqual(plain.calls, [['meta', 2, { rejected: true }], ['photo', 3]]);
  const d = { status: 'keep' };
  const review = fixture({ autoAdvance: true, images, photo: 2, current: images[1], reviewing: true,
    reviewDecision: () => d, decideCull: (x, s) => review.calls.push(['decide', x === d, s]) });
  review.press('x');
  assert.deepEqual(review.calls, [['decide', true, 'reject'], ['photo', 3]]);
});

test('actual handler: Compare arrows walk all frames in cv.strip and Auto advance moves to next set at end', () => {
  const strip = [{ imgid: 10, labels: 0 }, { imgid: 11, labels: 0 }];
  const d = { status: 'keep' };
  const f = fixture({
    reviewing: true, compareOn: true, autoAdvance: true,
    cv: { strip, rejects: [strip[1]] },
    photo: 10, subject: strip[0], current: strip[0],
    reviewDecision: () => d,
    decideCull: (x, s) => f.calls.push(['decide', x === d, s]),
  });
  f.press('ArrowRight');
  assert.deepEqual(f.calls, [['photo', 11]]);
  f.calls.length = 0;
  f.env.photo = 11; f.env.subject = strip[1]; f.env.current = strip[1];
  f.press('x');
  assert.deepEqual(f.calls, [['decide', true, 'reject'], ['reviewedNext']]);
});

test('culling pair format: defaults to raw, parses persisted choice, and prioritizes jpeg/heif or raw with override', () => {
  assert.equal(parsePairFormat(null), 'raw');
  assert.equal(parsePairFormat(undefined), 'raw');
  assert.equal(parsePairFormat('raw'), 'raw');
  assert.equal(parsePairFormat('other'), 'raw');
  assert.equal(parsePairFormat('jpeg'), 'jpeg');

  const kindOf = (name) => {
    if (/\.(jpe?g|jpe)$/i.test(name)) return 'JPEG';
    if (/\.(heic|heif|hif)$/i.test(name)) return 'HEIF';
    if (/\.(orf|dng|arw|cr2|nef|ori)$/i.test(name)) return 'RAW';
    return 'OTHER';
  };
  const raw = { imgid: 1, filename: 'P100.ORF' };
  const jpg = { imgid: 2, filename: 'P100.JPG' };
  const heif = { imgid: 3, filename: 'P100.HEIC' };
  const denoise = { imgid: 4, filename: 'P100_raw-denoise.dng' };
  const ori = { imgid: 5, filename: 'P100.ORI' };

  assert.equal(preferredStackMember([raw, jpg], 'raw', undefined, kindOf), raw);
  assert.equal(preferredStackMember([raw, jpg], 'jpeg', undefined, kindOf), jpg);
  assert.equal(preferredStackMember([raw, heif], 'jpeg', undefined, kindOf), heif);
  assert.equal(preferredStackMember([raw, heif, jpg], 'jpeg', undefined, kindOf), jpg);
  assert.equal(preferredStackMember([raw, denoise, jpg], 'raw', undefined, kindOf), raw);
  assert.equal(preferredStackMember([raw, denoise, jpg], 'jpeg', undefined, kindOf), jpg);
  assert.equal(preferredStackMember([raw, ori], 'jpeg', undefined, kindOf), raw);
  assert.equal(preferredStackMember([raw], 'jpeg', undefined, kindOf), raw);
  assert.equal(preferredStackMember([jpg], 'raw', undefined, kindOf), jpg);
  // per-photo override wins over global preference until cleared
  assert.equal(preferredStackMember([raw, jpg], 'jpeg', raw.imgid, kindOf), raw);
  assert.equal(preferredStackMember([raw, jpg], 'raw', jpg.imgid, kindOf), jpg);
  // unknown override falls back to global preference
  assert.equal(preferredStackMember([raw, jpg], 'jpeg', 999, kindOf), jpg);
});
