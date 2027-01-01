// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for ThumbLoader in app/src/library.ts: queue ordering,
// generation guards across clear(), stale-after-edit invalidate(), adopt(),
// trim()/release() eviction without touching visible bitmaps, and display-size
// upgrades.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async(n,f)=>{globalThis.__listeners?.set(n,f);return ()=>{};};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec.startsWith('./') || spec.startsWith('../')) {
      for (const ext of ['.ts', '.tsx']) {
        const url = new URL(spec + ext, ctx.parentURL);
        if (existsSync(url)) return next(url.href, ctx);
      }
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const p = fileURLToPath(url);
    const source = withNodeLocales(url, readFileSync(p, 'utf8'));
    return { format: 'module', source: transformSync(p, source, { jsx: { runtime: 'automatic' } }).code, shortCircuit: true };
  },
});

// Minimal browser globals used by ThumbLoader / fetchThumb / fetchCachedThumb.
class FakeImageData {
  constructor(data, width, height) { this.data = data; this.width = width; this.height = height; }
}
class FakeBitmap {
  constructor(width, height, tag = '') {
    this.width = width; this.height = height; this.tag = tag; this.closed = false;
  }
  close() { this.closed = true; }
}
globalThis.ImageData = FakeImageData;
globalThis.createImageBitmap = async (src) => {
  if (src instanceof FakeImageData) return new FakeBitmap(src.width, src.height, 'engine');
  // Blob from JPEG bytes: encode width,height as first 8 bytes (Uint32LE) in our stub.
  const buf = await src.arrayBuffer();
  const dv = new DataView(buf);
  const w = dv.byteLength >= 8 ? dv.getUint32(0, true) : 240;
  const h = dv.byteLength >= 8 ? dv.getUint32(4, true) : 160;
  return new FakeBitmap(w, h, 'disk');
};
globalThis.window = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};
globalThis.__invoke = async () => { throw new Error('unscripted invoke'); };

const { ThumbLoader, fetchListedThumb, knownKey, openFolder } = await import('../app/src/library.ts');

function rawThumb(w, h) {
  const buf = new ArrayBuffer(8 + w * h * 4);
  const dv = new DataView(buf);
  dv.setUint32(0, w, true);
  dv.setUint32(4, h, true);
  return buf;
}
function jpegThumb(w, h) {
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setUint32(0, w, true);
  dv.setUint32(4, h, true);
  return buf;
}
const entry = (imgid, name = `IMG_${imgid}.RAF`, extra = {}) => ({
  imgid, filename: name, path: `/photos/${name}`, version: 0, edited: false, copy: false,
  rating: 0, rejected: false, exif: {}, ...extra,
});
const flush = (ms = 20) => new Promise((r) => setTimeout(r, ms));

test('queue priority: visible and urgent (first=true) load before background items, and disk misses fall through to engine', async () => {
  const entries = new Map([1, 2, 3, 4].map((id) => [id, entry(id)]));
  const order = [];
  globalThis.__invoke = async (cmd, args) => {
    if (cmd === 'thumb_cached') {
      order.push(`disk:${args.path}`);
      return args.path.endsWith('2.RAF') ? new ArrayBuffer(0) : jpegThumb(240, 160);
    }
    if (cmd === 'thumb') {
      order.push(`engine:${args.imgid}:${args.background ? 'bg' : 'fg'}`);
      return rawThumb(240, 160);
    }
    throw new Error(`unexpected ${cmd}`);
  };
  const loader = new ThumbLoader((id) => entries.get(id), () => 10_000_000);
  loader.show([2], true);
  loader.request([1, 2, 3]);
  loader.request([4], true);
  await flush(40);
  // Visible item 2 is checked on disk first, misses, and renders on the engine as foreground.
  assert.equal(order[0], 'disk:/photos/IMG_2.RAF');
  assert.ok(order.includes('engine:2:fg'), `expected foreground engine render for visible item: ${order}`);
  assert.equal(loader.get(2)?.tag, 'engine');
  assert.equal(loader.get(1)?.tag, 'disk');
  assert.equal(loader.get(4)?.tag, 'disk');
  assert.deepEqual(loader.progress(), { done: 4, total: 4 });
  loader.clear();
});

test('clear() during in-flight disk and engine reads discards stale results and closes stale engine bitmaps', async () => {
  const entries = new Map([[1, entry(1)], [2, entry(2)]]);
  let releaseDisk, releaseEngine;
  const created = [];
  const origCreate = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async (src) => {
    const b = await origCreate(src);
    created.push(b);
    return b;
  };
  try {
    globalThis.__invoke = async (cmd, args) => {
      if (cmd === 'thumb_cached') {
        if (args.path.endsWith('1.RAF')) return new Promise((r) => { releaseDisk = () => r(jpegThumb(240, 160)); });
        return new ArrayBuffer(0);
      }
      if (cmd === 'thumb') {
        return new Promise((r) => { releaseEngine = () => r(rawThumb(240, 160)); });
      }
      throw new Error(`unexpected ${cmd}`);
    };
    const loader = new ThumbLoader((id) => entries.get(id), () => 10_000_000);
    loader.request([1, 2]);
    await flush(15);
    // Item 1 is waiting on disk; item 2 missed disk and is waiting on engine (actually disk batch runs Promise.all, so release disk after clear).
    loader.clear();
    releaseDisk();
    await flush(25);
    assert.equal(loader.get(1), undefined, 'disk read resolved after clear() must not populate cache');
    assert.equal(loader.get(2), undefined);

    // Now test clear() during an in-flight engine render.
    globalThis.__invoke = async (cmd) => {
      if (cmd === 'thumb_cached') return new ArrayBuffer(0);
      if (cmd === 'thumb') return new Promise((r) => { releaseEngine = () => r(rawThumb(240, 160)); });
      throw new Error(`unexpected ${cmd}`);
    };
    loader.request([2]);
    await flush(15);
    assert.ok(releaseEngine, 'engine render should be in flight');
    loader.clear();
    releaseEngine();
    await flush(25);
    assert.equal(loader.get(2), undefined, 'engine render resolved after clear() must not populate cache');
    assert.ok(created.at(-1).closed, 'discarded engine bitmap must be closed');
  } finally {
    globalThis.createImageBitmap = origCreate;
  }
});

test('adopt(): known thumbnail moves to imgid, keeps aspect ratio, and re-verifies from disk/engine', async () => {
  const e = entry(7, 'A.RAF');
  const k = knownKey(e);
  let diskCalls = 0;
  globalThis.__invoke = async (cmd, args) => {
    if (cmd === 'thumb_known') return jpegThumb(300, 200);
    if (cmd === 'thumb_cached') { diskCalls++; return jpegThumb(240, 160); }
    throw new Error(`unexpected ${cmd}`);
  };
  const loader = new ThumbLoader((id) => (id === 7 ? e : undefined), () => 10_000_000);
  loader.requestKnown([e]);
  await flush(30);
  const knownBmp = loader.get(k);
  assert.ok(knownBmp, 'known thumbnail loaded');
  assert.equal(loader.aspectRatio(k), 1.5);

  // Adopting transfers the known bitmap to imgid 7 immediately and verifies it on disk.
  const watched = [];
  loader.watch(7, () => watched.push(loader.get(7)));
  loader.request([7]);
  assert.equal(loader.get(k), undefined, 'known key removed on adopt');
  assert.equal(loader.get(7), knownBmp, 'imgid adopts the known bitmap immediately');
  assert.equal(loader.aspectRatio(7), 1.5, 'aspect ratio transfers on adopt');
  await flush(30);
  assert.equal(diskCalls, 1, 'adopted bitmap is verified against disk cache');
  assert.equal(loader.get(7).width, 240);
  assert.ok(knownBmp.closed, 'replaced known bitmap is closed');
  assert.ok(watched.length >= 2);
  loader.clear();
});

test('invalidate(): stale-after-edit debounces, discards in-flight disk read, and forces fresh engine render', async () => {
  const e = entry(5);
  let releaseDisk;
  let engineCount = 0;
  const timers = new Map();
  let nextTimer = 1;
  const origWin = globalThis.window;
  globalThis.window = {
    setTimeout: (fn) => { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout: (id) => { timers.delete(id); },
  };
  try {
    globalThis.__invoke = async (cmd) => {
      if (cmd === 'thumb_cached') return new Promise((r) => { releaseDisk = () => r(jpegThumb(240, 160)); });
      if (cmd === 'thumb') { engineCount++; return rawThumb(240, 160); }
      throw new Error(`unexpected ${cmd}`);
    };
    const loader = new ThumbLoader((id) => (id === 5 ? e : undefined), () => 10_000_000);
    loader.request([5]);
    await flush(15);
    assert.ok(releaseDisk, 'disk read in flight');

    // Two rapid invalidate() calls debounce to one timer.
    loader.invalidate(5);
    loader.invalidate(5);
    assert.equal(timers.size, 1, 'rapid invalidations debounce to one timer');
    assert.equal(loader.refreshing(), true);
    assert.equal(loader.refreshPending(5), true);

    // Fire the debounce timer while disk read is still in flight -> marks stale.
    const [tid, fn] = [...timers.entries()][0];
    timers.delete(tid);
    fn();
    // Now disk read returns: because item 5 is stale, disk bitmap must be closed and replaced by engine render.
    releaseDisk();
    await flush(30);
    assert.equal(engineCount, 1, 'stale item must render fresh on engine');
    assert.equal(loader.get(5)?.tag, 'engine');
    assert.equal(loader.refreshPending(5), false);
    assert.equal(loader.refreshing(), false);
    loader.clear();
  } finally {
    globalThis.window = origWin;
  }
});

test('trim() and release(): evict oldest off-screen bitmaps, never evict visible ones, and preserve aspect ratios', async () => {
  const entries = new Map([1, 2, 3, 4].map((id) => [id, entry(id)]));
  globalThis.__invoke = async (cmd) => {
    if (cmd === 'thumb_cached') return jpegThumb(100, 50); // 100 * 50 * 4 = 20_000 bytes each
    throw new Error(`unexpected ${cmd}`);
  };
  // Limit of 40_000 bytes holds 2 bitmaps; adding 3rd and 4th triggers trim down to 90% (<= 36_000 -> 1 off-screen).
  const loader = new ThumbLoader((id) => entries.get(id), () => 40_000);
  loader.show([1], true); // item 1 is visible -> must NEVER be evicted
  loader.show([2], true); loader.show([2], false); // seen clock=2 (oldest off-screen)
  loader.show([3], true); loader.show([3], false); // seen clock=3
  loader.show([4], true); loader.show([4], false); // seen clock=4 (newest off-screen)
  loader.request([1, 2, 3, 4]);
  await flush(40);

  assert.ok(loader.get(1), 'visible bitmap must survive trim');
  assert.equal(loader.get(1).closed, false);
  assert.equal(loader.get(2), undefined, 'oldest off-screen bitmap is evicted');
  assert.equal(loader.aspectRatio(2), 2, 'aspect ratio survives bitmap eviction');

  // release() (trim(0)) evicts every remaining off-screen bitmap, keeping visible ones.
  loader.release();
  assert.ok(loader.get(1), 'visible bitmap survives release()');
  assert.equal(loader.get(3), undefined);
  assert.equal(loader.get(4), undefined);
  loader.clear();
});

test('trim(): larger pictures off screen go before standard ones, the longest unseen first', async () => {
  const loader = new ThumbLoader(() => undefined, () => 5_000_000);
  // three larger ones (600 x 400, 960 kB each), seen in this order, then standard ones never on screen
  for (const id of [1, 2, 3]) { loader.keep(id, new FakeBitmap(600, 400)); loader.show([id], true); loader.show([id], false); }
  for (let id = 10; id < 18; id++) loader.keep(id, new FakeBitmap(360, 240)); // 345.6 kB each
  assert.equal(loader.get(1), undefined, 'the longest unseen larger one goes');
  assert.ok(loader.get(2) && loader.get(3), 'the larger ones seen last stay, for scrolling back');
  for (let id = 10; id < 18; id++) assert.ok(loader.get(id), `standard ${id} stays`);
  loader.release();
  assert.equal(loader.cache.size, 0);
  loader.clear();
});

test('retain(): grid and independent strip owners cannot evict each other\'s bitmaps', async () => {
  const entries = new Map([1, 2, 3].map((id) => [id, entry(id)]));
  globalThis.__invoke = async (cmd) => {
    if (cmd === 'thumb_cached') return jpegThumb(100, 50);
    throw new Error(`unexpected ${cmd}`);
  };
  const loader = new ThumbLoader((id) => entries.get(id), () => 40_000);
  loader.show([1], true);
  const releaseStrip = loader.retain(1);
  loader.show([1], false); // the grid goes away; the strip still owns the bitmap
  loader.show([2], true); loader.show([2], false);
  loader.show([3], true); loader.show([3], false);
  loader.request([1, 2, 3]);
  await flush(40);
  loader.release();
  assert.ok(loader.get(1), 'a retained strip bitmap survives grid hide and release()');
  assert.equal(loader.get(2), undefined);
  assert.equal(loader.get(3), undefined);

  loader.show([1], true);
  releaseStrip(); // the strip goes away; the grid still owns the same bitmap
  loader.release();
  assert.ok(loader.get(1), 'releasing the strip cannot hide the grid owner');
  loader.show([1], false);
  loader.release();
  assert.equal(loader.get(1), undefined, 'the last owner releases the bitmap');

  loader.request([2]);
  await flush(30);
  const releaseA = loader.retain(2), releaseB = loader.retain(2);
  releaseA();
  loader.release();
  assert.ok(loader.get(2), 'one of two strip owners keeps the bitmap');
  releaseB();
  loader.release();
  assert.equal(loader.get(2), undefined, 'the second strip owner is the last owner');
  loader.clear();
});

test('requestDisplaySize(): upgrades visible thumbnail to next tier and skips upgrade when scrolled away or invalidated', async () => {
  const e = entry(9);
  const sizesAsked = [];
  globalThis.__invoke = async (cmd, args) => {
    if (cmd === 'thumb_cached') {
      sizesAsked.push(`disk:${args.size}`);
      return args.size === 240 ? jpegThumb(240, 160) : new ArrayBuffer(0);
    }
    if (cmd === 'thumb') {
      sizesAsked.push(`engine:${args.size}`);
      return rawThumb(args.size, Math.round(args.size * 2 / 3));
    }
    throw new Error(`unexpected ${cmd}`);
  };
  const loader = new ThumbLoader((id) => (id === 9 ? e : undefined), () => 10_000_000);
  loader.show([9], true);
  loader.request([9]);
  await flush(30);
  assert.equal(loader.get(9)?.width, 240);

  // Ask for 600px -> rounds up to JUSTIFIED_THUMB_SIZES tier 900.
  loader.requestDisplaySize(9, 600);
  await flush(30);
  assert.ok(sizesAsked.includes('disk:900') && sizesAsked.includes('engine:900'), `expected 900 tier upgrade: ${sizesAsked}`);
  assert.equal(loader.get(9)?.width, 900);

  // Ask for 1100px (tier 1200) but hide item 9 before disk check finishes -> must not hit engine.
  let releaseDisk;
  globalThis.__invoke = async (cmd, args) => {
    if (cmd === 'thumb_cached') return new Promise((r) => { releaseDisk = () => r(new ArrayBuffer(0)); });
    if (cmd === 'thumb') { sizesAsked.push(`engine:${args.size}`); return rawThumb(args.size, 800); }
    throw new Error(`unexpected ${cmd}`);
  };
  loader.requestDisplaySize(9, 1100);
  await flush(15);
  loader.show([9], false);
  releaseDisk();
  await flush(25);
  assert.ok(!sizesAsked.includes('engine:1200'), 'scrolled-away tile must not run engine upgrade');
  loader.clear();
});

test('holdOffscreen: only on-screen and asked-first thumbnails load; a cell coming on screen wakes it; release loads the rest', async () => {
  const entries = new Map([1, 2, 3, 4, 5].map((id) => [id, entry(id)]));
  const fetched = [];
  globalThis.__invoke = async (cmd, args) => {
    if (cmd === 'thumb_cached') { fetched.push(`disk:${args.path.match(/IMG_(\d+)/)[1]}`); return args.path.endsWith('5.RAF') ? new ArrayBuffer(0) : jpegThumb(240, 160); }
    if (cmd === 'thumb') { fetched.push(`engine:${args.imgid}`); return rawThumb(240, 160); }
    throw new Error(`unexpected ${cmd}`);
  };
  const loader = new ThumbLoader((id) => entries.get(id), () => 10_000_000);
  loader.holdOffscreen(true);
  assert.equal(loader.holding, true);
  loader.show([1], true);
  loader.request([1, 2, 3, 4, 5]);
  loader.request([1], true);
  await flush(40);
  assert.ok(loader.get(1), 'the visible cell loads while held');
  for (const id of [2, 3, 4, 5]) assert.equal(loader.get(id), undefined, `off-screen ${id} waits while held`);
  // scrolled into view, asked first as the filmstrip does
  loader.show([3], true);
  loader.request([3], true);
  await flush(40);
  assert.ok(loader.get(3), 'a cell coming on screen loads while held');
  assert.equal(loader.get(2), undefined);
  loader.holdOffscreen(false);
  await flush(60);
  for (const id of [2, 4, 5]) assert.ok(loader.get(id), `released, ${id} loads`);
  assert.ok(fetched.includes('engine:5'), 'a disk miss goes to the engine once released');
  assert.deepEqual(loader.progress(), { done: 5, total: 5 });
  loader.clear();
});

test('holdOffscreen: clear() while held leaves no sleeping loop behind', async () => {
  const entries = new Map([1, 2].map((id) => [id, entry(id)]));
  globalThis.__invoke = async (cmd) => {
    if (cmd === 'thumb_cached') return jpegThumb(240, 160);
    throw new Error(`unexpected ${cmd}`);
  };
  const loader = new ThumbLoader((id) => entries.get(id), () => 10_000_000);
  loader.holdOffscreen(true);
  loader.request([1, 2]);
  await flush(20);
  loader.clear();
  loader.holdOffscreen(false);
  loader.request([2]);
  await flush(40);
  assert.ok(loader.get(2), 'after clear and release, a request still loads');
  loader.clear();
});

test('holdOffscreen: an edit\'s refresh and a larger size on screen load while held', async () => {
  const entries = new Map([1, 2].map((id) => [id, entry(id)]));
  const engine = [];
  globalThis.__invoke = async (cmd, args) => {
    if (cmd === 'thumb_cached') return args.size > 240 ? new ArrayBuffer(0) : jpegThumb(240, 160);
    if (cmd === 'thumb') { engine.push(`${args.imgid}:${args.size}`); return rawThumb(args.size, 160); }
    throw new Error(`unexpected ${cmd}`);
  };
  const loader = new ThumbLoader((id) => entries.get(id), () => 100_000_000);
  loader.holdOffscreen(true);
  loader.show([1], true);
  loader.request([1, 2]);
  await flush(40);
  assert.ok(loader.get(1));
  // the loop sleeps now: 2 is off screen and held
  assert.equal(loader.get(2), undefined);
  loader.requestDisplaySize(1, 600);
  await flush(40);
  assert.ok(engine.includes('1:900'), `the larger size: ${engine}`);
  engine.length = 0;
  assert.equal(loader.refreshWaiting(1), false);
  loader.invalidate(1, undefined, 5);
  assert.equal(loader.refreshWaiting(1), true);
  await flush(60);
  assert.ok(engine.some((e) => e.startsWith('1:')), `the refresh: ${engine}`);
  assert.equal(loader.refreshWaiting(1), false);
  assert.equal(loader.get(2), undefined, 'off screen still waits');
  loader.clear();
  loader.holdOffscreen(false);
});

test('the Accelerator\'s picture of a photo edited since gives way to the local thumbnail', async () => {
  const listed = entry(1, 'IMG_1.RAF', { edited: true });
  const known = { ...entry(1), morfphotoPreview: true };
  const asked = [];
  globalThis.__invoke = async (cmd, args) => {
    asked.push(cmd);
    if (cmd === 'thumb_known') return jpegThumb(200, 100);
    if (cmd === 'thumb_known_current') return true;
    if (cmd === 'thumb_cached') return jpegThumb(240, 160);
    throw new Error(`unexpected ${cmd} ${args.path}`);
  };
  for (const [synced, width] of [[true, 240], [false, 200]]) {
    const loader = new ThumbLoader((id) => id === 1 ? listed : undefined, () => 10_000_000);
    loader.requestKnown([known], synced);
    await flush(30);
    loader.request([1]);
    await flush(30);
    assert.equal(loader.get(1)?.width, width, `synced ${synced}: ${asked}`);
    loader.clear();
  }
});

test('a person\'s photo takes the Accelerator\'s thumbnail, else the disk\'s, else one made from the file', async () => {
  let asked, has;
  globalThis.__invoke = async (cmd) => {
    asked.push(cmd);
    if (cmd === 'thumb') {
      if (!has.includes(cmd)) throw new Error('its drive is away');
      return rawThumb(240, 160);
    }
    return has.includes(cmd) ? jpegThumb(200, 100) : new ArrayBuffer(0);
  };
  const load = async (served, ...from) => {
    asked = []; has = from;
    const photo = entry(9, 'IMG_9.JPG', { morfphotoPreview: served });
    const loader = new ThumbLoader(() => undefined, () => 10_000_000, undefined, (key) => {
      assert.equal(key, knownKey(photo));
      return fetchListedThumb(photo);
    });
    const { imgid: _, ...known } = photo;
    loader.request([knownKey(known)]);
    await flush(30);
    return [!!loader.get(knownKey(known)), asked];
  };
  // the original is never read while the Accelerator has a picture
  assert.deepEqual(await load(true, 'morf_photo_thumbnail', 'thumb_cached', 'thumb'), [true, ['morf_photo_thumbnail']]);
  assert.deepEqual(await load(true, 'thumb'), [true, ['morf_photo_thumbnail', 'thumb_known', 'thumb']]);
  // another photo never asks the Accelerator, and a missing thumbnail is made
  assert.deepEqual(await load(false, 'morf_photo_thumbnail', 'thumb_cached'), [true, ['thumb_cached']]);
  assert.deepEqual(await load(false, 'thumb'), [true, ['thumb_cached', 'thumb']]);
  // the file cannot be read: the last thumbnail made of it, or none
  assert.deepEqual(await load(false, 'thumb_known'), [true, ['thumb_cached', 'thumb', 'thumb_known']]);
  assert.deepEqual(await load(false), [false, ['thumb_cached', 'thumb', 'thumb_known']]);
});

test('a saved Accelerator thumbnail shows without the server, which is asked once, on screen, whether it has another', async () => {
  const entries = new Map([1, 2, 3].map((id) => [id, entry(id, undefined, { morfphotoPreview: true })]));
  const asked = [];
  let answer;
  const gate = new Promise((r) => { answer = r; });
  globalThis.__invoke = async (cmd, args) => {
    if (cmd !== 'morf_photo_thumbnail') throw new Error(`unexpected ${cmd}`);
    asked.push(`${args.ask ?? 'server'}:${args.path.match(/\d/)[0]}:${args.edge}`);
    if (args.ask === 'changed') { await gate; return args.path.includes('_1') ? jpegThumb(400, 200) : new ArrayBuffer(0); }
    // the third has never been fetched
    if (args.ask === 'saved' && args.path.includes('_3')) return new ArrayBuffer(0);
    return jpegThumb(400, 300);
  };
  const loader = new ThumbLoader((id) => entries.get(id), () => 100_000_000);
  loader.show([1], true);
  loader.request([1, 2, 3]);
  await flush(30);
  assert.equal(loader.get(1)?.height, 300, 'the saved copy is up while the server has not answered');
  assert.equal(loader.get(3)?.height, 300);
  assert.deepEqual(asked.filter((a) => !a.startsWith('saved')).sort(), ['changed:1:null', 'server:3:null']);
  answer();
  await flush(20);
  assert.equal(loader.get(1)?.height, 200, 'the server had another');
  // coming on screen asks about it; one asked about, or fetched just now, is not asked about again
  loader.show([1], false);
  loader.show([1, 2, 3], true);
  await flush(20);
  assert.deepEqual(asked.filter((a) => a.startsWith('changed')), ['changed:1:null', 'changed:2:null']);
  assert.equal(loader.get(2)?.height, 300);
  loader.clear();
});

test('a late answer about a saved thumbnail changes neither another folder nor a photo edited since', async () => {
  for (const spoil of ['clear', 'edit']) {
    let photo = entry(1, undefined, { morfphotoPreview: true });
    let answer;
    const gate = new Promise((r) => { answer = r; });
    globalThis.__invoke = async (cmd, args) => {
      if (args.ask === 'changed') { await gate; return jpegThumb(400, 200); }
      return jpegThumb(400, 300);
    };
    const loader = new ThumbLoader(() => photo, () => 100_000_000);
    loader.show([1], true);
    loader.request([1]);
    await flush(20);
    if (spoil === 'clear') loader.clear(); else photo = { ...photo, edited: true };
    answer();
    await flush(20);
    assert.equal(loader.get(1)?.height, spoil === 'clear' ? undefined : 300, spoil);
    loader.clear();
  }
});

test('reorder(): what waits loads in the grid\'s order, on disk and in the engine, and the rest after it', async () => {
  const known = entry(9, 'IMG_9.RAF');
  const entries = new Map([1, 2, 3, 4].map((id) => [id, entry(id)]));
  const disk = [], engine = [];
  let open;
  const gate = new Promise((r) => { open = r; });
  globalThis.__invoke = async (cmd, args) => {
    if (cmd === 'thumb_cached') { disk.push(args.path); await gate; return new ArrayBuffer(0); }
    if (cmd === 'thumb_known') {
      // the read photos are asked for by path too, and have none saved
      if (args.path !== known.path) return new ArrayBuffer(0);
      disk.push(args.path);
      return jpegThumb(240, 160);
    }
    if (cmd === 'thumb') { engine.push(args.imgid); await flush(2); return rawThumb(240, 160); }
    throw new Error(`unexpected ${cmd}`);
  };
  const filler = Array.from({ length: 8 }, (_, k) => 101 + k);
  for (const id of filler) entries.set(id, entry(id));
  const loader = new ThumbLoader((id) => entries.get(id), () => 10_000_000);
  // the first eight are on their way before the grid turns
  loader.request(filler);
  loader.request([1, 2, 3, 4]);
  loader.requestKnown([known]);
  loader.reorder([knownKey(known), 4, 3, 2]);
  open();
  await flush(150);
  assert.deepEqual(disk.slice(8), [9, 4, 3, 2, 1].map((n) => `/photos/IMG_${n}.RAF`));
  assert.deepEqual(engine.filter((id) => id < 100), [4, 3, 2, 1]);
  assert.equal(new Set(engine).size, engine.length, 'nothing is made twice');
  assert.deepEqual(loader.progress(), { done: 12, total: 12 });
  loader.clear();
});

// thumbnails saved by path: shown first, checked afterwards
function savedLoader(ids, answers, limit = 10_000_000, asEntry = (id) => entry(id)) {
  const calls = [];
  globalThis.__invoke = async (cmd, args) => {
    calls.push({ cmd, ...args });
    if (!answers[cmd]) throw new Error(`unexpected ${cmd}`);
    return answers[cmd](args);
  };
  const entries = new Map(ids.map((id) => [id, asEntry(id)]));
  const loader = new ThumbLoader((id) => entries.get(id), () => limit);
  return { loader, calls, of: (cmd) => calls.filter((c) => c.cmd === cmd) };
}
const none = () => new ArrayBuffer(0);

test('a saved thumbnail shows before its photo is looked at, and stays when the photo is as it was', async () => {
  let answer;
  const { loader, of } = savedLoader([1], {
    thumb_known: () => jpegThumb(240, 160),
    thumb_known_current: () => new Promise((r) => { answer = r; }),
  });
  loader.show([1], true);
  loader.request([1], true);
  await flush(20);
  assert.equal(loader.get(1)?.width, 240, 'on show while the share has not answered');
  const shown = loader.get(1);
  answer(true);
  await flush(20);
  assert.equal(loader.get(1), shown);
  assert.equal(of('thumb').length + of('thumb_cached').length, 0);
  assert.equal(of('thumb_known_current').length, 1);
  loader.clear();
});

test('a photo changed since its saved thumbnail gets another: the disk\'s, else the engine\'s, once', async () => {
  for (const onDisk of [true, false]) {
    const { loader, of } = savedLoader([1], {
      thumb_known: () => jpegThumb(240, 160),
      thumb_known_current: () => false,
      thumb_cached: () => (onDisk ? jpegThumb(240, 120) : none()),
      thumb: () => rawThumb(240, 100),
    });
    loader.show([1], true);
    loader.request([1], true);
    await flush(60);
    assert.equal(loader.get(1).height, onDisk ? 120 : 100);
    assert.equal(of('thumb').length, onDisk ? 0 : 1);
    assert.equal(of('thumb_known_current').length, 1, 'not checked again and again');
    loader.clear();
  }
});

test('a saved thumbnail is kept when its drive does not answer, and an edit during the check wins', async () => {
  const away = savedLoader([1], {
    thumb_known: () => jpegThumb(240, 160),
    thumb_known_current: () => { throw new Error('not answering'); },
  });
  away.loader.show([1], true);
  away.loader.request([1], true);
  await flush(40);
  assert.equal(away.loader.get(1)?.width, 240);
  assert.equal(away.of('thumb_known_current').length, 1);
  away.loader.clear();

  let answer;
  const edited = savedLoader([1], {
    thumb_known: () => jpegThumb(240, 160),
    thumb_known_current: () => new Promise((r) => { answer = r; }),
    thumb: () => rawThumb(240, 90),
  });
  edited.loader.show([1], true);
  edited.loader.request([1], true);
  await flush(20);
  edited.loader.invalidate(1, new FakeBitmap(240, 91), 5);
  answer(false);
  await flush(60);
  assert.equal(edited.loader.get(1).height, 90);
  assert.equal(edited.of('thumb').length, 1);
  edited.loader.clear();
});

test('a photo with no saved thumbnail is made once, at the size its tile wants', async () => {
  const { loader, of } = savedLoader([1], {
    thumb_known: none, thumb_cached: none,
    thumb: ({ size }) => rawThumb(size, Math.round(size / 1.5)),
  });
  loader.show([1], true);
  loader.requestDisplaySize(1, 700);
  loader.request([1], true);
  await flush(60);
  assert.deepEqual(of('thumb').map((c) => c.size), [900]);
  assert.equal(loader.get(1).width, 900);
  loader.clear();
});

test('a larger thumbnail found by path never replaces one known to be right', async () => {
  const { loader, of } = savedLoader([1], {
    // only the larger size is saved, from before an edit
    thumb_known: ({ size }) => (size === 900 ? jpegThumb(900, 1) : none()),
    thumb_cached: ({ size }) => (size === 900 ? none() : jpegThumb(240, 160)),
    thumb_known_current: () => false,
    thumb: ({ size }) => rawThumb(size, 600),
  });
  loader.show([1], true);
  loader.request([1], true);
  await flush(20);
  assert.equal(loader.get(1).width, 240);
  const seen = [];
  loader.watch(1, () => seen.push(loader.get(1)?.height));
  loader.requestDisplaySize(1, 700);
  await flush(60);
  assert.deepEqual(seen, [600]);
  assert.equal(of('thumb').length, 1);
  loader.clear();
});

test('a check that ends while the larger saved one is read does not leave the tile soft', async () => {
  let answer, larger;
  const { loader } = savedLoader([1], {
    thumb_known: ({ size }) => (size === 900 ? new Promise((r) => { larger = r; }) : jpegThumb(240, 160)),
    thumb_known_current: () => new Promise((r) => { answer = r; }),
    thumb_cached: ({ size }) => jpegThumb(size, 600),
  });
  loader.show([1], true);
  loader.request([1], true);
  await flush(20);
  loader.requestDisplaySize(1, 700);
  await flush(20);
  answer(true);
  await flush(20);
  larger(jpegThumb(900, 599));
  await flush(40);
  assert.equal(loader.get(1).width, 900);
  loader.clear();
});

test('an edit waiting for its refresh is not checked again and again', async () => {
  const { loader, of } = savedLoader([1], {
    thumb_known: () => jpegThumb(240, 160),
    thumb_known_current: () => true,
    thumb: () => rawThumb(240, 90),
  });
  loader.request([1], true);
  await flush(20);
  loader.invalidate(1, undefined, 60);
  loader.show([1], true);
  await flush(150);
  assert.equal(loader.get(1).height, 90);
  assert.ok(of('thumb_known_current').length <= 1, `checked ${of('thumb_known_current').length} times`);
  loader.clear();
});

test('with memory full the rest of the folder is not read: saved ones are done, the others are made', async () => {
  const ids = Array.from({ length: 60 }, (_, k) => k + 1);
  const one = 240 * 160 * 4;
  const { loader, of } = savedLoader(ids, {
    thumb_known: ({ path }) => (path.includes('_60.') ? none() : jpegThumb(240, 160)),
    thumb_known_current: () => true,
    thumb_cached: none,
    thumb: () => rawThumb(240, 160),
    thumbs_saved: ({ photos }) => photos.map((p) => (p.path.includes('_60.') ? null : [300, 200])),
  }, one * 10);
  loader.request(ids);
  await flush(150);
  assert.deepEqual(loader.progress(), { done: 60, total: 60 });
  assert.ok(of('thumb_known').length <= 24, `read ${of('thumb_known').length}`);
  assert.deepEqual(of('thumb').map((c) => c.imgid), [60], 'one with nothing saved is still made');
  assert.equal(loader.aspectRatio(40), 1.5);
  // scrolled to, one left on disk is read
  assert.equal(loader.get(40), undefined);
  loader.show([40], true);
  loader.request([40], true);
  await flush(20);
  assert.equal(loader.get(40)?.width, 240);
  loader.clear();
});

test('openFolder(): the rows arrive as JSON in a string, and another read\'s are left out', async () => {
  globalThis.__listeners = new Map();
  const batches = [];
  const send = (progress) => globalThis.__listeners.get('folder-progress')({ payload: JSON.stringify(progress) });
  globalThis.__invoke = async (cmd, { token }) => {
    assert.equal(cmd, 'open_folder');
    send({ token: token + 1, done: 1, total: 1, images: [entry(9)] });
    send({ token, done: 1, total: 2, images: [entry(1)], files: ['/photos/it\u2028s "one".RAF'] });
    return { images: [entry(1)], unanswered: [] };
  };
  const images = await openFolder('/photos', false, [], (rows, done, total, files) => batches.push([rows.length, done, total, files]));
  delete globalThis.__listeners;
  assert.deepEqual(batches, [[1, 1, 2, ['/photos/it\u2028s "one".RAF']]]);
  assert.equal(images[0].imgid, 1);
});

test('an edited photo asks the Accelerator before the share or the engine', async () => {
  const image = entry(1, 'IMG_1.RAF', { edited: true, path: '/shared/a/IMG_1.RAF' });
  const run = async (reply, known, also = {}) => {
    const asked = [];
    globalThis.__invoke = async (cmd, args) => {
      asked.push(cmd);
      if (cmd === 'edited_thumbnail') { assert.equal(args.known, known); return reply; }
      if (cmd === 'thumb_known') return known ? jpegThumb(200, 100) : new ArrayBuffer(0);
      if (cmd === 'thumb_known_current') { assert.equal(args.shared, true); return true; }
      if (cmd in also) return also[cmd](args);
      throw new Error(`unexpected ${cmd}`);
    };
    const loader = new ThumbLoader((id) => id === 1 ? image : undefined, () => 10_000_000);
    if (known) { loader.requestKnown([image], false); await flush(30); }
    loader.request([1]);
    await flush(30);
    const width = loader.get(1)?.width;
    loader.clear();
    return [width, asked];
  };
  // a copy here, as good as the server's: nothing is read on the share
  assert.deepEqual(await run(new Uint8Array([1]).buffer, true), [200, ['thumb_known', 'edited_thumbnail']]);
  // the edit changed elsewhere: the server's new one is shown
  assert.deepEqual(await run(jpegThumb(240, 160), true), [240, ['thumb_known', 'edited_thumbnail']]);
  // the server has none: the copy is checked here, which also offers it for upload
  assert.deepEqual(await run(new ArrayBuffer(0), true), [200, ['thumb_known', 'edited_thumbnail', 'thumb_known_current']]);
  // no copy here
  assert.deepEqual(await run(jpegThumb(240, 160), false), [240, ['thumb_known', 'edited_thumbnail']]);
  const made = await run(new ArrayBuffer(0), false, {
    thumb_cached: () => new ArrayBuffer(0),
    thumb: (args) => { assert.equal(args.preview.shared, true); return rawThumb(240, 160); },
  });
  assert.deepEqual(made, [240, ['thumb_known', 'edited_thumbnail', 'thumb_cached', 'thumb']]);
});

test('a folder the Accelerator does not serve is asked about once; unedited photos never are', async () => {
  const images = new Map([1, 2, 3].map((id) => [id, entry(id, `IMG_${id}.RAF`, { edited: id !== 3, path: `/local/b/IMG_${id}.RAF` })]));
  const asked = [];
  globalThis.__invoke = async (cmd, args) => {
    asked.push(`${cmd}:${args.path}`);
    if (cmd === 'edited_thumbnail') return new Uint8Array([0]).buffer;
    if (cmd === 'thumb_cached') return jpegThumb(240, 160);
    throw new Error(`unexpected ${cmd}`);
  };
  const loader = new ThumbLoader((id) => images.get(id), () => 10_000_000);
  for (const id of [3, 1, 2]) { loader.request([id]); await flush(30); }
  assert.deepEqual(asked.filter((a) => a.startsWith('edited')), ['edited_thumbnail:/local/b/IMG_1.RAF']);
  assert.equal(loader.get(2)?.width, 240);
  loader.clear();
});
