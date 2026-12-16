// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free: what the Folders list takes from the Library Index (catalogTree.ts): which folders it lists,
// what a row's icon says, counts by path, merging the backend's replies, and the 2 s throttle.
import test from 'node:test';
import assert from 'node:assert/strict';
import './load-app-ts.mjs';

const C = await import('../app/src/catalogTree.ts');

const src = (id, name, over = {}, online = true) => ({
  source: { id, name, kind: 'nas', volume_key: 'smb:h/s', fs_type: 'cifs', host: 'h', host_hash: null, share: 's', mount_path: '/mnt/s', rel_root: name, enabled: true,
    treat_as_network: null, scan_policy: 'manual', include_subfolders: true, dir_skip: false, state: 'complete', error: null, last_scan_start: 1, last_scan_end: 2, last_ok: 2,
    created_at: 1, photos: 100, missing: 0, ...over },
  availability: online ? { state: 'Online', detail: { mount_point: '/mnt/s', abs_root: `/mnt/s/${name}` } } : { state: 'Offline', detail: { reason: 'x' } },
});
const n = (parent, name, direct, subtree, has = false, status = 'ok') => ({ parent, rel: parent ? `${parent}/${name}` : name, name, has_children: has, direct, subtree, status });
const reply = (nodes, over = {}) => ({ generation: 7, unchanged: false, root: { parent: '', rel: '', name: '', has_children: nodes.some((x) => x.parent === ''), direct: 1, subtree: 100, status: 'ok' }, nodes, ...over });
const accel = (over = {}) => src(9, 'Photos', { kind: 'accelerator', volume_key: 'accelerator', host: null, share: null, mount_path: '/mnt/gone/Photos', rel_root: '', photos: 30, ...over }, false);

test('the list has the folders added, then the indexed ones not inside them, the Accelerator first', () => {
  const sources = [src(1, 'A'), src(2, 'B'), accel()];
  assert.deepEqual(C.listedFolders(['/home/me/x', '/mnt/s/A'], sources, false), ['/home/me/x', '/mnt/s/A', '/mnt/gone/Photos', '/mnt/s/B']);
  assert.deepEqual(C.listedFolders(['/mnt/s'], sources, false), ['/mnt/s', '/mnt/gone/Photos'], 'one inside a listed folder shows in its tree');
  assert.deepEqual(C.listedFolders(['/home/me/x', '/mnt/s'], sources, true), ['/mnt/s/A', '/mnt/s/B', '/mnt/gone/Photos'], 'Index only keeps All folders order');
  assert.deepEqual(C.listedFolders(['/home/me/x', '/mnt/s/A'], sources, true), ['/mnt/s/A', '/mnt/gone/Photos', '/mnt/s/B'], 'Index only keeps listed root before unlisted Accelerator');
  assert.deepEqual(C.listedFolders(['/home/me/x'], [], false), ['/home/me/x']);
});

test('a row: indexed, inside an indexed folder, holding one, or free to add', () => {
  const sources = [src(1, 'A'), accel(), src(3, 'Gone', {}, false)];
  const row = (p, listed = true, jobs = {}) => C.rowIndex(p, listed, sources, jobs);
  assert.deepEqual([row('/mnt/s/A').kind, row('/mnt/s/A').state, row('/mnt/s/A').accelerator], ['in', 'online', false]);
  assert.equal(row('/mnt/s/A/2019', false).kind, 'under', 'a subfolder leaves the icon to the folder above it');
  assert.equal(row('/mnt/s/A/2019', true).kind, 'in', 'one listed by itself has its own');
  assert.equal(row('/mnt/gone/Photos').accelerator, true);
  assert.equal(row('/mnt/s/Gone').state, 'offline');
  assert.equal(row('/mnt/s/AB').kind, 'add', 'a name that only starts the same is another folder');
  assert.equal(row('/mnt/s/A', true, { 1: { pipeline: true } }).state, 'indexing');
});

test('a folder with indexed ones inside is partly indexed, and says what they need', () => {
  const sources = [src(1, 'A'), src(2, 'B/2019'), src(3, 'C', {}, false), accel()];
  const row = (p, jobs = {}, over = sources) => C.rowIndex(p, true, over, jobs);
  const whole = row('/mnt/s');
  assert.deepEqual([whole.kind, whole.inside.map((s) => s.source.id), whole.state, whole.accelerator, whole.whole], ['holds', [1, 2, 3], 'online', false, true]);
  assert.equal(row('/mnt/s', { 2: { pipeline: true } }).state, 'indexing');
  assert.equal(row('/mnt/s', {}, [src(1, 'A', { state: 'failed' }), src(2, 'B')]).state, 'attention');
  assert.equal(row('/mnt/s', {}, [src(3, 'C', {}, false)]).state, 'offline', 'only when none of them is there');
  // around the Accelerator's folder: shown as its own, and never indexed as one folder
  assert.deepEqual([row('/mnt/gone').accelerator, row('/mnt/gone').whole], [true, false]);
  assert.deepEqual([row('/mnt').accelerator, row('/mnt').whole], [false, false]);
  // the folder itself indexed, with another drive's folder mounted in it: each keeps its own
  const nested = [src(1, 'A'), src(5, 'A/usb')];
  assert.equal(row('/mnt/s/A', {}, nested).source.source.id, 1);
  assert.equal(row('/mnt/s/A/usb/x', {}, nested).source.source.id, 5);
  assert.equal(row('/mnt/s/A/usb/x', {}, [...nested].reverse()).source.source.id, 5);
});

test('the index is asked about open folders, and about the parent of a listed folder inside a source', () => {
  const sources = [src(1, 'A'), src(2, 'B')];
  const keys = C.keysFor(['/mnt/s/A', '/mnt/s/B/2019/Iceland', '/elsewhere'], ['/mnt/s/A/2020', '/elsewhere/x'], sources);
  assert.deepEqual([...keys].sort(), ['src:1:', 'src:1:2020', 'src:2:2019']);
});

test('a folder\'s counts are found by its path; what the index does not know is null', () => {
  let t = C.applyReply(undefined, ['', '2019'], reply([n('', '2019', 4, 10, true), n('2019', 'Iceland', 6, 6)]));
  assert.equal(C.nodeAt(t, '').subtree, 100);
  assert.equal(C.nodeAt(t, '2019').subtree, 10);
  assert.equal(C.nodeAt(t, '2019/Iceland').direct, 6);
  assert.equal(C.nodeAt(t, '2018'), null);
  assert.equal(C.nodeAt(t, '2018/x'), null);
  assert.equal(C.nodeAt(undefined, ''), null);
});

test('a reply replaces the asked folders only, an unchanged reply keeps everything, an asked folder with no children empties', () => {
  let t = C.applyReply(undefined, [''], reply([n('', 'a', 1, 11, true), n('', 'b', 2, 2)]));
  t = C.applyReply(t, ['', 'a'], reply([n('', 'a', 1, 11, true), n('', 'b', 2, 2), n('a', 'x', 10, 10)], { generation: 8 }));
  assert.equal(t.generation, 8);
  assert.deepEqual(t.kids.get('a').map((k) => k.rel), ['a/x']);
  const same = C.applyReply(t, ['', 'a'], { generation: 8, unchanged: true, root: null, nodes: [] });
  assert.equal(same, t);
  const gone = C.applyReply(t, ['', 'a'], reply([n('', 'a', 1, 1), n('', 'b', 2, 2)], { generation: 9 }));
  assert.deepEqual(gone.kids.get('a'), []);
  assert.deepEqual(C.parentsToAsk(1, new Set([C.treeKey(1, ''), C.treeKey(1, 'a'), C.treeKey(2, 'z')])), ['', 'a']);
});

test('paths: a rel joins to the source root, a path under a root gives its rel, keys name the source and the rel', () => {
  assert.equal(C.folderPath('/mnt/s/A', '2019/x'), '/mnt/s/A/2019/x');
  assert.equal(C.folderPath('/mnt/s/A/', '2019'), '/mnt/s/A/2019');
  assert.equal(C.folderPath('/mnt/s/A', ''), '/mnt/s/A');
  assert.equal(C.folderPath('C:\\Photos', '2019/x'), 'C:\\Photos\\2019\\x');
  assert.equal(C.relUnder('/mnt/s/A', '/mnt/s/A/2019/x/'), '2019/x');
  assert.equal(C.relUnder('/mnt/s/A', '/mnt/s/A'), '');
  assert.equal(C.relUnder('/mnt/s/A', '/mnt/s/AB'), null);
  assert.equal(C.relUnder('C:\\Photos', 'C:\\Photos\\2019'), '2019');
  assert.deepEqual(C.parseKey(C.treeKey(3, '2019/Iceland')), { sourceId: 3, rel: '2019/Iceland' });
  assert.equal(C.parseKey('/mnt/x'), null);
});

test('the scan tick is throttled to one ask in 2 s: the first at once, the last after the wait, nothing when idle', () => {
  let now = 0, asks = 0;
  const timers = [];
  const clock = { now: () => now, later: (f, ms) => { const h = { f, at: now + ms }; timers.push(h); return h; }, cancel: (h) => { timers.splice(timers.indexOf(h), 1); } };
  const advance = (ms) => { now += ms; for (const h of [...timers]) if (h.at <= now) { timers.splice(timers.indexOf(h), 1); h.f(); } };
  const tick = C.throttle(() => { asks++; }, 2000, clock);
  assert.equal(timers.length, 0, 'no timer before anything scans');
  tick(); assert.equal(asks, 1, 'the leading call runs at once');
  now = 100; tick(); now = 500; tick(); now = 900; tick();
  assert.equal(asks, 1);
  assert.equal(timers.length, 1, 'one trailing call is waiting');
  advance(1100); assert.equal(asks, 2, 'the trailing call runs at the end of the window');
  assert.equal(timers.length, 0, 'and leaves no timer behind');
  advance(5000); tick(); assert.equal(asks, 3, 'after a quiet spell the next call is immediate again');
  now += 10; tick(); tick.cancel(); assert.equal(timers.length, 0);
});
