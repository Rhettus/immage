// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Every missing model downloaded after one consent, and when Immage asks to index the library again (modelInstall.ts)
import test from 'node:test';
import assert from 'node:assert/strict';

const calls = [], replies = {};
globalThis.window = new EventTarget();
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
window.__TAURI_INTERNALS__ = { transformCallback: () => 0, invoke: async (cmd, args) => {
  calls.push([cmd, args]);
  const r = replies[cmd];
  if (r instanceof Error) throw String(r.message);
  return typeof r === 'function' ? r(args) : r ?? null;
} };
globalThis.__TAURI_INTERNALS__ = window.__TAURI_INTERNALS__;
await import('./load-app-ts.mjs');
const I = await import('../app/src/modelInstall.ts');

const source = (over = {}, state = 'Online') => ({
  source: { id: 1, name: 'Trip', kind: 'local', mount_path: '/p', rel_root: 'Trip', host: null, state: 'online', error: null, last_scan_start: 1, last_scan_end: 2, photos: 4, ...over },
  availability: { state, detail: state === 'Online' ? { mount_point: '/p', abs_root: '/p/Trip' } : { reason: 'unmounted' } },
});
const index = (...sources) => Object.assign(replies, { sources_list: sources, catalog_status: {}, catalog_settings_get: { auto_index: true, excluded: [], effective_excluded: [] } });
const faces = (state) => ({ id: 'faces', state, bytes: 39e6, bytes_left: 39e6, license: 'MIT', free_bytes: 5e9, error: null });
const one = (installed) => ({ installed, bytes: 1, download_bytes: 2 });
Object.assign(replies, {
  search_status: { model_installed: false, model: { bytes: 608e6 } }, pack_list: [faces('notInstalled')],
  ai_model_status: () => one(false), eyes_model_status: { installed: true, detector: false, bytes: 5 },
});
const asked = (cmd) => calls.filter(([c]) => c === cmd).map(([, a]) => a);

test('the list names every model, its size and its license, and which are only for non-commercial use', async () => {
  const { items, free } = await I.listModels();
  assert.deepEqual(items.map((m) => m.key), ['clip', 'faces', 'subject', 'lama', 'face', 'eyes']);
  assert.deepEqual(items.filter((m) => m.restricted).map((m) => m.key), ['lama', 'face']);
  assert.deepEqual(items.filter((m) => m.installed).map((m) => m.key), ['eyes']);
  assert.ok(items.every((m) => m.licence && m.bytes > 0 && (m.text || m.repo)));
  assert.equal(free, 5e9);
  replies.pack_list = [faces('unsupported')];
  assert.ok(!(await I.listModels()).items.some((m) => m.key === 'faces'), 'a model that cannot run here is not downloaded');
  replies.pack_list = [faces('notInstalled')];
});

test('one that fails does not keep the others, and the question comes once, at the end', async () => {
  index(source());
  const { items } = await I.listModels();
  replies.pack_download = () => { replies.pack_list = [faces('installed')]; };
  replies.ai_model_ensure = ({ id }) => { assert.equal(I.getInstall().offer, null); if (id === 'lama') throw 'no space'; };
  await I.downloadAll(items.filter((m) => !m.installed));
  assert.deepEqual(asked('ai_model_ensure').map((a) => a.id), ['mask-subject-birefnet-lite', 'lama', 'mask-face-parsing']);
  assert.equal(asked('eyes_model_download').length, 0, 'an installed one is left alone');
  const { all, offer } = I.getInstall();
  assert.deepEqual([all.running, all.done, all.failed.map((f) => f.why)], [false, 4, ['no space']]);
  assert.deepEqual(offer, ['clip', 'faces']);
  I.dismissOffer();
});

test('Faces already on its way is waited for, not started twice', async () => {
  index(source());
  const { items } = await I.listModels();
  calls.length = 0;
  let reads = 0;
  replies.pack_list = () => [faces(++reads < 3 ? 'downloading' : 'installed')];
  await I.downloadAll(items.filter((m) => m.key === 'faces'));
  assert.equal(asked('pack_download').length, 0);
  assert.deepEqual([I.getInstall().all.failed, I.getInstall().offer], [[], ['faces']]);
  I.dismissOffer();
  replies.pack_list = [faces('notInstalled')];
});

test('nothing is asked with no indexed folder that answers, nor for a model that does not read the library', async () => {
  for (const list of [[], [source({}, 'Offline')], [source({ kind: 'accelerator', volume_key: 'accelerator' })]]) {
    index(...list);
    await I.offerReindex(['clip']);
    assert.equal(I.getInstall().offer, null);
  }
  index(source());
  const { items } = await I.listModels();
  replies.ai_model_ensure = null;
  await I.downloadAll(items.filter((m) => m.key === 'lama' || m.key === 'subject'));
  assert.equal(I.getInstall().offer, null);
});

test('Stop ends the model being downloaded and starts no other', async () => {
  const { items } = await I.listModels();
  calls.length = 0;
  let end;
  replies.search_model_download = () => new Promise((_, no) => { end = no; });
  replies.search_model_cancel = () => { end('Model download cancelled'); };
  const run = I.downloadAll(items.filter((m) => m.key === 'clip' || m.key === 'lama'));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(I.getInstall().all.running, true);
  assert.equal(I.getInstall().all.at?.key, 'clip');
  await I.stopAll();
  await run;
  assert.equal(asked('ai_model_ensure').length, 0);
  assert.deepEqual(I.getInstall().all, { running: false, at: null, failed: [], done: 0 }, 'stopping is no failure');
  replies.search_model_download = null;
});

test('a yes scans the folders that answer, and has faces read again only for the Faces model', async () => {
  index(source(), source({ id: 2 }, 'Offline'), source({ id: 3, kind: 'accelerator', volume_key: 'accelerator' }));
  await I.offerReindex(['clip']);
  calls.length = 0;
  await I.reindexFor(['clip']);
  assert.deepEqual(asked('scan_start').map((a) => a.sourceIds), [[1]]);
  assert.equal(asked('faces_reprocess').length, 0);
  replies.faces_status = { enabled: false };
  await I.reindexFor(['faces']);
  assert.equal(asked('faces_reprocess').length, 0, 'People is off');
  replies.faces_status = { enabled: true };
  await I.reindexFor(['faces']);
  assert.equal(asked('scan_start').length, 1, 'a folder already being indexed is left to it');
  assert.equal(asked('faces_reprocess').length, 1);
});

test('a download or an update of Faces is an arrival; a repair, a check or a stopped one is not', () => {
  const run = (...states) => { const a = I.arrivals(); return states.map(a).includes(true); };
  assert.ok(run('notInstalled', 'downloading', 'installed'));
  assert.ok(run('stopped', 'downloading', 'downloading', 'installed'));
  assert.ok(run('updateAvailable', 'downloading', 'installed'));
  assert.ok(!run('needsRepair', 'downloading', 'installed'));
  assert.ok(!run('installed', 'installed'));
  assert.ok(!run('notInstalled', 'downloading', 'stopped'));
});
