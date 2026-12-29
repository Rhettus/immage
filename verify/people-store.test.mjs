// SPDX-License-Identifier: GPL-3.0-or-later
// peopleStore.ts on a stand-in backend: changes run one at a time and in order, a name goes to the faces that were on
// screen, Undo takes back what it showed, and a resting pointer neither reads nor changes the lists or the cards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const root = new URL('../app/src/', import.meta.url);
const data = (s) => 'data:text/javascript,' + encodeURIComponent(s);
const mocks = {
  react: 'export const useSyncExternalStore = (_, f) => f();',
  './commands': 'export const commands = {};',
  './settings': 'export const settings = { get: () => null, set() {}, remove() {} };',
  './i18n': 'export const t = (k) => k;',
  './faceOverlayModel': 'export const fromBackend = (x) => x;',
  './facesFilter': 'export const dropFaceSets = () => {}; export const setFaceSource = () => {};',
  './background': 'export const setScanJob = () => {};',
};
registerHooks({
  resolve(s, c, next) {
    if (c.parentURL?.startsWith(root.href)) {
      if (mocks[s]) return { url: data(mocks[s]), shortCircuit: true };
      const u = new URL(s + '.ts', c.parentURL);
      if (s.startsWith('./') && existsSync(u)) return { url: u.href, shortCircuit: true };
    }
    return next(s, c);
  },
  load(u, c, next) {
    if (!u.startsWith(root.href)) return next(u, c);
    return { format: 'module', source: transformSync(fileURLToPath(u), readFileSync(fileURLToPath(u), 'utf8')).code, shortCircuit: true };
  },
});
const P = await import(new URL('peopleStore.ts', root).href);

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const person = (id, name) => ({ id, uid: `u${id}`, name, state: 'active', faces: 1, photos: 1, cover_face_id: null, cover_manual: false, suggestions: 0 });
// groups: id -> faces. Every write takes `ms`, so changes overlap unless they wait for each other
let stores = 0;
function backend(groups, ms = 15) {
  const b = { people: [], groups: new Map(Object.entries(groups).map(([k, v]) => [Number(k), v])), calls: [], running: 0, overlap: false, pairs: [], undone: 0, instance: `store-${++stores}` };
  const write = (name, f) => async (...a) => {
    if (b.running++) b.overlap = true;
    await tick(ms);
    b.running--; b.calls.push([name, ...a]);
    return f(...a);
  };
  const take = (faces) => { for (const [g, list] of b.groups) { const rest = list.filter((x) => !faces.includes(x)); if (rest.length) b.groups.set(g, rest); else b.groups.delete(g); } };
  const read = (name, f) => async (...a) => { b.calls.push([name]); return f(...a); };
  b.api = {
    status: async () => ({ enabled: true, installed: true, scanned: 1, pending: 0, faces_found: 1, health: 'ok', failure: null, undo: null, offline_folders: 0, folders_waiting: 0, infer_ms: null, instance: b.instance,
      skipped_network_sources: 0, paused: false, totals: { photos: 1, failed_photos: 0, faces: 9, people: b.people.length, unreviewed: 1, groups: b.groups.size, suggestions: 0, unknown: 0, ignored_faces: 0, ignored_people: 0 } }),
    paused: async () => false,
    people: read('people', () => b.people.map((x) => ({ ...x }))),
    groups: read('groups', () => [...b.groups].map(([id, f]) => ({ id, rep_face_id: f[0], size: f.length, photos: f.length, members: f.slice(0, 4) }))),
    list: async (f) => (f.kind === 'cluster' ? (b.groups.get(f.id) ?? []).map((id) => ({ id })) : []),
    mergeSuggestions: read('pairs', () => b.pairs),
    createPerson: write('create', (name, faces) => {
      if (b.people.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new Error(`${name} already exists`);
      b.people.push(person(b.people.length + 1, name)); take(faces); return b.people.length;
    }),
    assign: write('assign', (_, faces) => take(faces)),
    notFace: write('notFace', take),
    mergeGroups: write('mergeGroups', (from) => { if (!b.groups.has(from)) throw 'No such group'; b.groups.delete(from); }),
    undo: write('undo', () => { b.undone++; return 'x'; }),
  };
  return b;
}
// each test has a face store of its own: what was remembered of the last one's faces goes with it, as after a restore
const open = async (b) => { P.setPeopleApi(b.api); P.resetPeople({ on: true, status: { instance: 'before' } }); await P.refreshAll(true); };
const writes = (b) => b.calls.filter(([n]) => ['create', 'assign', 'notFace', 'undo', 'mergeGroups'].includes(n));

test('the same new name twice in a row makes one person with both groups', async () => {
  const b = backend({ 1: [10, 11], 2: [20, 21] });
  await open(b);
  const one = P.nameTiles(['g:1'], { kind: 'create', name: 'Dad' });
  assert.deepEqual(P.peopleState().data.groups.map((g) => g.id), [2], 'the tile is gone in the same step');
  await Promise.all([one, P.nameTiles(['g:2'], { kind: 'create', name: 'dad' })]);
  assert.deepEqual(writes(b), [['create', 'Dad', [10, 11]], ['assign', 1, [20, 21]]]);
  assert.equal(b.overlap, false);
  assert.equal(P.peopleState().error, '');
  assert.deepEqual([P.peopleState().undo.n, P.peopleState().undo.steps], [4, 2]);
});

test('a name goes to the faces that were asked for when the field opened, whatever a regroup did', async () => {
  const b = backend({ 1: [10, 11], 2: [20, 21] });
  await open(b);
  const known = P.facesOf(['g:1']);
  await known;
  b.groups = new Map([[3, [20, 21]], [4, [10, 11, 12]]]);
  await P.nameTiles(['g:1'], { kind: 'create', name: 'Ann' }, known);
  assert.deepEqual(writes(b), [['create', 'Ann', [10, 11]]]);
});

test('a tile whose group is gone changes nothing and says so', async () => {
  const b = backend({ 1: [10, 11], 2: [20, 21] });
  await open(b);
  b.groups = new Map([[3, [10, 11, 20]]]);
  await P.ignoreTiles(['g:1']);
  assert.equal(P.peopleState().error, 'people.changed');
  await P.mergeGroups([1], 2);
  assert.equal(P.peopleState().error, 'people.changed');
  assert.deepEqual(writes(b).map(([n]) => n), ['mergeGroups']);
  await tick(20);
  assert.deepEqual(P.peopleState().data.groups.map((g) => g.id), [3], 'and the lists are read again');
});

test('Undo waits for the change before it, and the button undoes only what it showed', async () => {
  const b = backend({ 1: [10, 11], 2: [20, 21], 3: [30, 31] });
  await open(b);
  await P.ignoreTiles(['g:1']);
  const shown = P.peopleState().undo.id;
  const save = P.nameTiles(['g:2'], { kind: 'create', name: 'Ann' });
  await Promise.all([save, P.undoLast(shown)]);
  assert.equal(b.undone, 0, 'the button showed the older change');
  assert.equal(P.peopleState().undo.name, 'Ann');
  await Promise.all([P.nameTiles(['g:3'], { kind: 'create', name: 'Ben' }), P.undoLast()]);
  assert.deepEqual(writes(b).slice(-2).map(([n]) => n), ['create', 'undo']);
  assert.equal(b.overlap, false);
});

test('a refusal is still said after the next change went through', async () => {
  const b = backend({ 1: [10, 11], 2: [20, 21] });
  await open(b);
  b.people.push(person(9, 'Old'));
  await Promise.all([P.nameTiles(['g:1'], { kind: 'create', name: 'Old' }), P.nameTiles(['g:2'], { kind: 'create', name: 'New' })]);
  assert.match(P.peopleState().error, /already exists/);
  await tick(20);
  assert.deepEqual(P.peopleState().data.groups.map((g) => g.id), [1], 'the refused group is back');
});

test('a pointer on the grid stops the reads and keeps the cards; leaving brings both', async () => {
  const b = backend({ 1: [10, 11], 2: [20, 21] });
  b.pairs = [{ kind: 'groups', a: 1, b: 2, similarity: 0.8, confidence: 'high' }];
  await open(b);
  b.pairs = []; b.calls.length = 0;
  P.holdRefresh(true);
  await P.refreshAll();
  assert.deepEqual(b.calls, []);
  assert.equal(P.peopleState().suggestions.length, 1);
  P.holdRefresh(false);
  await tick(2500);
  assert.ok(b.calls.some(([n]) => n === 'groups'));
  assert.equal(P.peopleState().suggestions.length, 0);
  // the pointer came onto the grid while the read was under way
  b.pairs = [{ kind: 'groups', a: 1, b: 2, similarity: 0.8, confidence: 'high' }];
  await tick(2100);
  const reading = P.refreshAll();
  P.holdRefresh(true);
  await reading;
  assert.equal(P.peopleState().suggestions.length, 0);
  P.holdRefresh(false);
});

test('a read that a change overtook is thrown away', async () => {
  const b = backend({ 1: [10, 11], 2: [20, 21] }, 1);
  await open(b);
  const pairs = b.api.mergeSuggestions;
  b.api.mergeSuggestions = async () => { await tick(40); return pairs(); };
  const slow = P.refreshAll(true);
  await tick(5);
  b.people.push(person(1, 'Ann'));
  await P.ignoreTiles(['g:2']);
  await slow;
  await tick(120);
  assert.deepEqual(P.peopleState().data.people.map((p) => p.name), ['Ann']);
  assert.deepEqual(P.peopleState().data.groups.map((g) => g.id), [1]);
});

test('a refused change puts its tiles back even when the lists cannot be read, and they are read again later', async () => {
  const b = backend({ 1: [10, 11], 2: [20, 21] });
  await open(b);
  b.api.createPerson = async () => { throw 'database is locked'; };
  const read = b.api.groups;
  b.api.groups = async () => { throw 'database is locked'; };
  await P.nameTiles(['g:1'], { kind: 'create', name: 'Ann' });
  await tick(20);
  assert.deepEqual(P.peopleState().data.groups.map((g) => g.id).sort(), [1, 2]);
  b.groups.set(5, [50, 51]); b.api.groups = read;
  await tick(2300);
  assert.equal(P.peopleState().data.groups.length, 3);
});

test('a name saved by a press comes before what the press asks for, and its tile stays until the press ends', async () => {
  const b = backend({ 1: [10, 11], 2: [20, 21] });
  b.people.push(person(1, 'Bob'));
  await open(b);
  let up; const press = new Promise((r) => { up = r; });
  const ann = P.nameTiles(['g:1'], { kind: 'create', name: 'Ann' }, P.facesOf(['g:1']), press);
  await tick(20);
  assert.equal(P.peopleState().data.groups.length, 2);
  const bob = P.nameTiles(['g:1'], { kind: 'person', id: 1, name: 'Bob' });   // the card's Yes, on the same group
  up();
  await Promise.all([ann, bob]);
  assert.deepEqual(writes(b), [['create', 'Ann', [10, 11]]]);
  assert.equal(P.peopleState().error, 'people.changed');
});

test('the same name right after Undo makes the person again', async () => {
  const b = backend({ 1: [10, 11], 2: [20, 21] });
  await open(b);
  b.api.undo = async () => { b.people.length = 0; return 'x'; };
  await Promise.all([P.nameTiles(['g:1'], { kind: 'create', name: 'Ann' }), P.undoLast(), P.nameTiles(['g:2'], { kind: 'create', name: 'Ann' })]);
  assert.deepEqual(writes(b).map(([n]) => n), ['create', 'create']);
});

test('a hidden face that is unhidden is in the lists again', async () => {
  const b = backend({ 1: [10, 11] });
  let unknown = [{ id: 7 }];
  const list = b.api.list;
  b.api.list = async (f) => (f.kind === 'unknown' ? unknown : list(f));
  b.api.notFace = async () => { unknown = []; };
  b.api.unignore = async () => { unknown = [{ id: 7 }]; };
  await open(b);
  await P.ignoreTiles(['f:7']); await tick(20);
  assert.equal(P.peopleState().data.unknown.length, 0);
  await P.unignoreFaces(['f:7']); await tick(20);
  assert.equal(P.peopleState().data.unknown.length, 1);
});
