// SPDX-License-Identifier: GPL-3.0-or-later
// The book editor's pure model (app/src/books/bookModel.ts and bookPhotos.ts): the views a reader turns through,
// page labels and references, the photos in use, the crop that keeps a focus in view (it must match
// books_layout.rs cover_crop), the Undo stack and the order of a new book's photos. Also the editor's copy of
// books_layout.rs (bookLayout.ts, bookApply.ts), checked against the geometry Rust wrote for the harness, and
// the edits a moved photo or a chosen layout makes (bookEdits.ts). No engine, no browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const load = async (name) => {
  const path = fileURLToPath(new URL(`../app/src/${name}`, import.meta.url));
  const code = transformSync(path, readFileSync(path, 'utf8')).code;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
};
// a module with relative imports: each file transformed beside the others in a scratch folder
const scratch = mkdtempSync(join(tmpdir(), 'books-model-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
const loadTree = async (name) => {
  const done = new Set();
  const put = (rel) => {
    if (done.has(rel)) return;
    done.add(rel);
    if (rel.endsWith('.json')) {
      const json = readFileSync(fileURLToPath(new URL(`../app/src/${rel}`, import.meta.url)), 'utf8');
      writeFileSync(join(scratch, `${rel.replace(/\//g, '__')}.mjs`), `export default ${json};\n`);
      return;
    }
    const path = fileURLToPath(new URL(`../app/src/${rel}.ts`, import.meta.url));
    let code = transformSync(path, readFileSync(path, 'utf8')).code;
    code = code.replace(/from\s+["'](\.\/[^"']+)["']/g, (_, spec) => {
      put(join(dirname(rel), spec));
      return `from "${spec}.mjs"`;
    });
    writeFileSync(join(scratch, `${rel.replace(/\//g, '__')}.mjs`), code.replace(/from "\.\/([^"]+)\.mjs"/g, (_, spec) => `from "./${join(dirname(rel), spec).replace(/\//g, '__')}.mjs"`));
  };
  put(name);
  return import(pathToFileURL(join(scratch, `${name.replace(/\//g, '__')}.mjs`)).href);
};
const M = await load('books/bookModel.ts');
const P = await load('books/bookPhotos.ts');

const page = (layout, photos = [], text = '') => ({ layout, photos: photos.map((ref) => ({ ref, focus: [0.5, 0.5] })), text });
const book = (spreads = 3) => ({
  id: 'b-1', revision: 1, title: 'T', binding: 'hardcover', size: 'any.8x10',
  cover: { photo: { ref: 0, focus: [0.5, 0.5] } },
  first: page('text', [], 'T'), last: page('full', [5]),
  spreads: Array.from({ length: spreads }, (_, k) => k === 1
    ? { id: `s${k}`, reason: '', across: { ref: 3, focus: [0.5, 0.5] }, pages: null }
    : { id: `s${k}`, reason: '', across: null, pages: [page('full', [k + 1]), page('blank')] }),
  photos: Array.from({ length: 7 }, (_, i) => ({ path: `/p/${i}.jpg`, version: 0, w: 3000, h: 2000 })),
  pool: [0, 1, 2, 3, 4, 5, 6],
});

test('views: cover, page 1, each spread, the last page, the back cover', () => {
  const v = M.views(book());
  assert.deepEqual(v.map((x) => [x.kind, x.left, x.right]), [
    ['cover', null, 0], ['open', null, 1], ['spread', 2, 3], ['spread', 4, 5], ['spread', 6, 7], ['close', 8, null], ['back', null, null]]);
  assert.equal(v[3].spread, 's1');
});

test('the view showing a page', () => {
  const b = book();
  assert.deepEqual([0, 1, 2, 3, 4, 7, 8, 99].map((n) => M.viewOfPage(b, n)), [0, 1, 2, 2, 3, 4, 5, 5]);
});

test('labels', () => {
  const t = (k, p) => `${k}${p ? JSON.stringify(p) : ''}`;
  const v = M.views(book());
  assert.equal(M.viewLabel(v[0], t), 'books.view.cover');
  assert.equal(M.viewLabel(v[1], t), 'books.view.page{"page":1}');
  assert.equal(M.viewLabel(v[2], t), 'books.view.pages{"first":2,"second":3}');
  assert.equal(M.viewLabel(v[5], t), 'books.view.page{"page":8}');
});

test('page references and plans', () => {
  const b = book();
  assert.equal(M.pageRef(b, 1), 'first');
  assert.equal(M.pageRef(b, 8), 'last');
  assert.deepEqual(M.pageRef(b, 3), { spread: 's0', side: 1 });
  assert.deepEqual(M.pageRef(b, 6), { spread: 's2', side: 0 });
  assert.equal(M.pagePlan(b, 4), null, 'a photo across the spread has no page plan');
  assert.equal(M.pagePlan(b, 2).layout, 'full');
  assert.equal(M.spreadOfPage(b, 1), null);
  assert.equal(M.spreadOfPage(b, 5).id, 's1');
});

test('photos in use', () => {
  assert.deepEqual([...M.usedPhotos(book())].sort(), [0, 1, 3, 5]);
});

test('cover crop keeps the focus in view, as books_layout.rs does', () => {
  // a 3:2 photo in a square box: two thirds of its width, all its height
  const c = M.coverCrop(1.5, 100, 100, [0.5, 0.5]);
  assert.ok(Math.abs(c.w - 2 / 3) < 1e-9 && c.h === 1 && Math.abs(c.x - 1 / 6) < 1e-9 && c.y === 0);
  assert.equal(M.coverCrop(1.5, 100, 100, [0, 0.5]).x, 0, 'clamped to the left edge');
  assert.ok(Math.abs(M.coverCrop(1.5, 100, 100, [1, 0.5]).x - 1 / 3) < 1e-9, 'clamped to the right edge');
  // a tall box crops the height
  const t = M.coverCrop(1.5, 100, 200, [0.5, 0.2]);
  assert.equal(t.h, 1);
  assert.ok(t.w < 1);
});

test('undo and redo', () => {
  const a = { ...book(), revision: 1 }, b = { ...a, revision: 2 }, c = { ...a, revision: 3 };
  let h = M.pushed(M.NO_HISTORY, a, 'one');
  h = M.pushed(h, b, 'two');
  const u = M.undone(h, c);
  assert.equal(u.book.revision, 2);
  assert.equal(u.label, 'two');
  const r = M.redone(u.history, u.book);
  assert.equal(r.book.revision, 3);
  assert.equal(M.undone(M.NO_HISTORY, a), null);
  assert.equal(M.pushed(u.history, b, 'x').future.length, 0, 'a new change ends redo');
});

test('a new book takes the photos in the order taken, then by name', () => {
  const list = [
    { path: '/b', filename: 'b.jpg', width: 3, height: 2, exif: { datetime: '2024:05:02 10:00:00' } },
    { path: '/a', filename: 'a.jpg', width: 3, height: 2, exif: { datetime: '2024:05:01 10:00:00' } },
    { path: '/c', filename: 'c.jpg', width: 2, height: 3, version: 2, exif: { datetime: '', file_datetime: '2024:05:01 09:00:00' } },
  ];
  assert.deepEqual(P.bookPhotos(list).map((p) => [p.path, p.version, p.w, p.h]), [['/c', 2, 2, 3], ['/a', 0, 3, 2], ['/b', 0, 3, 2]]);
});

test('placement styles are percentages of the trimmed page', () => {
  assert.deepEqual(M.boxStyle({ x: 10, y: 0, w: 50, h: 100 }, { width_mm: 100, height_mm: 200 }), { left: '10%', top: '0%', width: '50%', height: '50%' });
  assert.deepEqual(M.cropStyle({ x: 0.25, y: 0, w: 0.5, h: 1 }), { width: '200%', height: '100%', left: '-50%', top: '0%' });
});

const L = await loadTree('books/bookLayout');
const A = await loadTree('books/bookApply');
const E = await loadTree('books/bookEdits');
const fixtures = JSON.parse(readFileSync(new URL('../app/harness/books-fixtures.json', import.meta.url), 'utf8'));
const SIZE = { width_mm: 203.2, height_mm: 254, bleed_mm: 3.175 };

test('the editor lays out pages as books_layout.rs does', () => {
  for (const [binding, v] of Object.entries(fixtures)) {
    const g = L.geometryOf(v.book, SIZE);
    assert.equal(g.pages.length, v.geometry.pages.length, binding);
    assert.deepEqual(g.adapted, v.geometry.adapted, `${binding}: pages that fell back to a border`);
    for (const want of v.geometry.pages) {
      const got = g.pages.find((p) => p.number === want.number);
      assert.ok(got, `${binding} page ${want.number}`);
      assert.equal(got.layout, want.layout, `${binding} page ${want.number} layout`);
      assert.equal(got.items.length, want.items.length, `${binding} page ${want.number} items`);
      want.items.forEach((w, i) => {
        const it = got.items[i];
        const at = `${binding} page ${want.number} item ${i}`;
        assert.equal(it.kind, w.kind, at);
        for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(it.box[k] - w.box[k]) < 0.01, `${at} box.${k} ${it.box[k]} vs ${w.box[k]}`);
        if (w.kind === 'photo') {
          assert.equal(it.photo, w.photo, at);
          assert.equal(it.slot, w.slot, at);
          for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(it.crop[k] - w.crop[k]) < 1e-3, `${at} crop.${k}`);
          assert.ok(Math.abs((it.border ?? 0) - (w.border ?? 0)) < 1e-3, `${at} border`);
        } else {
          assert.equal(it.text, w.text, at);
          assert.equal(it.role, w.role, at);
        }
      });
    }
  }
});

test('edits apply as books_layout.rs applies them', () => {
  const b = book();
  const two = A.applyOps(b, [{ op: 'set_page', page: { spread: 's0', side: 1 }, layout: 'two', photos: [4, 6], text: null }]);
  assert.deepEqual(two.spreads[0].pages[1].photos.map((s) => s.ref), [4, 6]);
  assert.throws(() => A.applyOps(b, [{ op: 'set_page', page: { spread: 's0', side: 1 }, layout: 'two', photos: [4], text: null }]), /needs 2/);
  // a photo across a spread, taken down, is a blank page and a bordered one
  const down = A.applyOps(b, [{ op: 'set_across', spread: 's1', photo: null }]);
  assert.deepEqual(down.spreads[1].pages.map((p) => [p.layout, p.photos.map((s) => s.ref)]), [['blank', []], ['border', [3]]]);
  const moved = A.applyOps(b, [{ op: 'move_spread', spread: 's0', to: 2 }]);
  assert.deepEqual(moved.spreads.map((s) => s.id), ['s1', 's2', 's0']);
  const focus = A.applyOps(b, [{ op: 'set_focus', page: { spread: 's1', side: 1 }, slot: 0, focus: [0.2, 0.9] }]);
  assert.deepEqual(focus.spreads[1].across.focus, [0.2, 0.9]);
  assert.equal(b.spreads[0].pages[1].layout, 'blank', 'the book itself is left alone');
});

test('moving photos: place, swap, take off, grow', () => {
  const b = book();
  // a strip photo onto a frame replaces what is there
  assert.deepEqual(E.placeOps(b, 6, { page: 2, slot: 0 }), [{ op: 'set_page', page: { spread: 's0', side: 0 }, layout: 'full', photos: [6], text: null }]);
  assert.deepEqual(E.placeOps(b, 6, { page: 0, slot: 0 }), [{ op: 'set_cover', photo: 6, focus: [0.5, 0.5] }]);
  // frame to frame across spreads swaps, keeping each photo's framing
  const withFocus = A.applyOps(b, [{ op: 'set_focus', page: { spread: 's0', side: 0 }, slot: 0, focus: [0.1, 0.2] }]);
  const swap = E.moveOps(withFocus, { page: 2, slot: 0 }, { page: 6, slot: 0 });
  const after = A.applyOps(withFocus, swap);
  assert.equal(after.spreads[2].pages[0].photos[0].ref, 1);
  assert.deepEqual(after.spreads[2].pages[0].photos[0].focus, [0.1, 0.2]);
  assert.equal(after.spreads[0].pages[0].photos[0].ref, 3);
  // two photos on one page swap in one edit
  const twoPage = A.applyOps(b, [{ op: 'set_page', page: { spread: 's0', side: 1 }, layout: 'two', photos: [4, 6], text: null }]);
  const inPage = E.moveOps(twoPage, { page: 3, slot: 0 }, { page: 3, slot: 1 });
  assert.equal(inPage.filter((o) => o.op === 'set_page').length, 1);
  assert.deepEqual(A.applyOps(twoPage, inPage).spreads[0].pages[1].photos.map((s) => s.ref), [6, 4]);
  // taking one off: two keep the other with a border; one goes blank; across goes down
  assert.deepEqual(A.applyOps(twoPage, E.removeOps(twoPage, { page: 3, slot: 0 })).spreads[0].pages[1], { layout: 'border', photos: [{ ref: 6, focus: [0.5, 0.5] }], text: '' });
  assert.equal(A.applyOps(b, E.removeOps(b, { page: 2, slot: 0 })).spreads[0].pages[0].layout, 'blank');
  const off = A.applyOps(b, E.removeOps(b, { page: 5, slot: 0 }));
  assert.deepEqual(off.spreads[1].pages.map((p) => p.layout), ['blank', 'blank']);
  // a full page grows to two, the new photo on the side it was dropped
  const grow = E.pageDrop(b, 2, 0);
  assert.deepEqual(grow, { kind: 'grow', layout: 'two', at: 0 });
  assert.deepEqual(A.applyOps(b, E.dropOnPageOps(b, 6, null, 2, grow)).spreads[0].pages[0].photos.map((s) => s.ref), [6, 1]);
  // a blank page takes a photo full page; moved from another frame, that frame lets it go
  const fill = E.dropOnPageOps(b, 2, { page: 6, slot: 0 }, 3, E.pageDrop(b, 3));
  const filled = A.applyOps(b, fill);
  assert.deepEqual([filled.spreads[0].pages[1].layout, filled.spreads[0].pages[1].photos[0].ref, filled.spreads[2].pages[0].layout], ['full', 2, 'blank']);
  // a page across a spread has no room; nor does dropping on its own page change anything
  assert.equal(E.pageDrop(b, 4).kind, 'full');
  assert.deepEqual(E.dropOnPageOps(b, 1, { page: 2, slot: 0 }, 2, grow), []);
  // a spread in the list: a blank page first
  assert.deepEqual(E.viewDrop(b, M.views(b)[2]), { page: 3, drop: { kind: 'fill', layout: 'full' } });
  assert.equal(E.viewDrop(b, M.views(b)[0]), null);
});

test('layouts chosen for a page, and where each photo is', () => {
  const b = book();
  const used = M.usedPhotos(b);
  // two photos: the page's own, then the first unused
  assert.deepEqual(E.layoutOps(b, 2, 'two', used), [{ op: 'set_page', page: { spread: 's0', side: 0 }, layout: 'two', photos: [1, 2], text: null }]);
  // across both pages takes the spread's first photo; a page layout on an across spread takes it down first
  assert.deepEqual(E.layoutOps(b, 2, 'across', used), [{ op: 'set_across', spread: 's0', photo: 1 }]);
  assert.deepEqual(E.layoutOps(b, 5, 'full', used).map((o) => o.op), ['set_across', 'set_page']);
  const plan = E.layoutPlan(b, 2, 'two', used);
  assert.deepEqual(plan.photos.map((s) => s.ref), [1, 2]);
  assert.deepEqual([...E.usage(b)].sort((x, y) => x[0] - y[0]), [[0, ['cover']], [1, ['2']], [3, ['4–5', '6']], [5, ['8']]]);
  assert.equal(E.pageOfPhoto(b, 3), 4);
});

test('a layout that needs more photos takes moments, not frames of one burst', () => {
  // photo k taken at these seconds: 0-3 a burst, then 4 at 40 s, 5 at 41 s, 6 at 90 s; 7 has no time
  const times = [0, 1, 2, 3, 40, 41, 90, null];
  const b = { photos: times.map((t, k) => ({ path: `/p${k}.jpg`, version: 0, insight: t === null ? null : { captured: t } })), pool: [0, 1, 2, 3, 4, 5, 6, 7] };
  const none = new Set();
  assert.deepEqual(E.fillPhotos(b, [0], 4, none), [0, 4, 6, 7]);
  // starting from the page's own photo: the story stays near it
  assert.deepEqual(E.fillPhotos(b, [4], 2, none), [4, 6]);
  // with too few moments left, the frames furthest apart, then used photos
  assert.deepEqual(E.fillPhotos(b, [0], 6, none), [0, 4, 6, 7, 3, 1]);
  assert.deepEqual(E.fillPhotos(b, [0], 3, new Set([4, 5, 6, 7])), [0, 3, 1]);
  assert.equal(E.fillPhotos({ ...b, pool: [0] }, [0], 2, none), null);
});

test('a portrait frame whose sensor size reads landscape is laid out upright', () => {
  const p = { path: '/p/x.jpg', version: 0, w: 7952, h: 5304, insight: { aspect: 0.667 } };
  assert.ok(Math.abs(M.aspectOf(p) - 5304 / 7952) < 1e-6);
  assert.ok(Math.abs(M.aspectOf({ ...p, insight: { aspect: 1.5 } }) - 7952 / 5304) < 1e-6);
  assert.ok(Math.abs(M.aspectOf({ ...p, insight: undefined }) - 7952 / 5304) < 1e-6);
});
