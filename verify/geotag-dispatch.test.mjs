// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free checks for the shared Geotag map click/drop dispatcher
// (app/src/tripScene.ts: geotagTargetAt/geotagOver/geotagDrop and the click
// handler) and for the keyboard saved-place choices (app/src/MapPanel.tsx:
// geotagSavedPlaces). Runs on plain Node with no browser and no engine: the
// real tripScene.ts and MapPanel.tsx load through a rolldown transform (their
// constructor parameter properties and JSX need it), everything else loads
// under Node's type stripping, and the dispatcher is driven through a fake map
// on TripScene's prototype. maplibre and the panel's component imports are
// shimmed; tripModel.ts and geotagModel.ts load unshimmed. library.ts and
// filter.ts are shimmed because strip-only Node cannot parse library.ts's
// constructor parameter properties; the shims mirror takenAt, isVideo,
// isPicked, LABEL_COLORS and hasLocation exactly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const data = (source) => 'data:text/javascript,' + encodeURIComponent(source);
const tripSceneUrl = new URL('../app/src/tripScene.ts', import.meta.url).href;
const mapPanelUrl = new URL('../app/src/MapPanel.tsx', import.meta.url).href;

// test-only stand-in for app/src/library.ts (see the header); mirrors
// takenAt/isVideo/isPicked/LABEL_COLORS exactly
const libraryShim = data(`
  export const LABEL_COLORS = ["#e5484d", "#f5c518", "#46a758", "#3e7bfa", "#9b5de5"];
  export const isPicked = (photo) => photo.keywords?.includes("Pick") ?? false;
  export const takenAt = (i) => i.exif.datetime || i.exif.file_datetime || "";
  const VIDEO_EXTENSIONS = new Set(["mov", "mp4", "m4v", "mts", "m2ts", "avi", "webm", "mkv"]);
  export const isVideo = (item) => item.media_kind
    ? item.media_kind === "video"
    : VIDEO_EXTENSIONS.has(item.filename.match(/\\.([^.]+)$/)?.[1].toLowerCase() ?? "");
`);

registerHooks({
  resolve(spec, ctx, next) {
    const parent = ctx.parentURL ?? '';
    if (spec === 'maplibre-gl') return { url: data('export const setWorkerUrl=()=>{};export const addProtocol=()=>{};export class Map{}'), shortCircuit: true };
    if (spec === 'maplibre-gl/dist/maplibre-gl.css') return { url: data('export {};'), shortCircuit: true };
    if (spec === 'maplibre-gl/dist/maplibre-gl-worker.mjs?url') return { url: data('export default "";'), shortCircuit: true };
    if (spec === 'lucide-react') return { url: data('const i=()=>null;export {i as ChevronLeft,i as ChevronRight,i as CircleDot,i as Maximize2,i as Minimize2,i as Minus,i as Pause,i as Play,i as Plus};'), shortCircuit: true };
    if (spec === 'react') return { url: data('export const useSyncExternalStore=(s,g)=>g();export const useEffect=()=>{};export const useLayoutEffect=()=>{};export const useMemo=(f)=>f();export const useRef=(v)=>({current:v});export const useState=(v)=>[typeof v==="function"?v():v,()=>{}];'), shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: data('export const jsx=()=>null;export const jsxs=()=>null;export const Fragment=Symbol("Fragment");'), shortCircuit: true };
    if (spec === 'react-dom') return { url: data('export const createPortal=()=>null;'), shortCircuit: true };
    if (spec === '@tauri-apps/api/core') return { url: data('export const invoke=async()=>({});export class Channel{}'), shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: data('export const listen=async()=>()=>{};'), shortCircuit: true };
    if (spec === '@tauri-apps/plugin-opener') return { url: data('export const revealItemInDir=async()=>{};'), shortCircuit: true };
    if (spec === '@immporter/api') return { url: data('export const api={};'), shortCircuit: true };
    if (spec === './library' && /\/app\/src\/(geotagModel|photoMarks|MapPanel)\.tsx?$/.test(parent)) return { url: libraryShim, shortCircuit: true };
    if (spec === './commands' && (parent === tripSceneUrl || parent === mapPanelUrl)) return { url: data('export const commands={placeNames:async()=>[]};'), shortCircuit: true };
    if (spec === './i18n' && (parent === tripSceneUrl || parent === mapPanelUrl)) return { url: data('export const language="en";export const formatDate=()=>"";export const formatNumber=(n)=>String(n);export const t=(k)=>k;'), shortCircuit: true };
    if (spec === './mapStyles' && (parent === tripSceneUrl || parent === mapPanelUrl)) return { url: data('export const FONT=[];export const MAP_SCHEME="immage-map";export const mapStyle=()=>({sources:{},layers:[]});export const mapCredit=()=>"";'), shortCircuit: true };
    if (spec === './i18n' && parent.endsWith('/placeTitle.ts')) return { url: data('export const language="en";export const formatNumber=(n)=>String(n);'), shortCircuit: true };
    if (parent === mapPanelUrl) {
      if (spec === './MapOverlays') return { url: data('const n=()=>null;export {n as MapHoverPhotos,n as MapPhotoStrip,n as MapSearch,n as MapThumb};export const usePlaceName=()=>"";'), shortCircuit: true };
      if (spec === './map.css') return { url: data('export {};'), shortCircuit: true };
      if (spec === './PeopleMenu') return { url: data('export const PeopleMenu=()=>null;'), shortCircuit: true };
      if (spec === './SegmentedControl') return { url: data('export const SegmentedControl=()=>null;'), shortCircuit: true };
      // mirrors filter.ts hasLocation exactly
      if (spec === './filter') return { url: data('export const hasLocation=({location})=>location!=null&&Math.abs(location.latitude)<=90&&Math.abs(location.longitude)<=180;'), shortCircuit: true };
      if (spec === './paths') return { url: data('export const baseName=(p)=>p;'), shortCircuit: true };
      if (spec === './tripOverlay') return { url: data('export const drawCard=()=>{};'), shortCircuit: true };
      if (spec === './tripStore') return { url: data('export const keepMapSize=()=>{};export const keptLarge=()=>true;export const setTrip=()=>{};export const tripState=()=>({});export const useTrip=()=>({});'), shortCircuit: true };
      if (spec === './geotagStore') return { url: data('export const clearGeotagDraft=()=>{};export const geotagState=()=>({draft:null,run:null,undo:null});export const useGeotag=()=>({draft:null,run:null,undo:null});'), shortCircuit: true };
      if (spec === './GeotagPanel') return { url: data('export const GeotagDiscardDialog=()=>null;'), shortCircuit: true };
      if (spec === './photoDrag') return { url: data('export const usePhotoDrag=()=>null;'), shortCircuit: true };
      if (spec === './TripVideoDialog') return { url: data('export const TripVideoDialog=()=>null;'), shortCircuit: true };
      if (spec === './background') return { url: data('export const runTripVideo=async()=>{};export const useJobs=()=>[];'), shortCircuit: true };
    }
    if (/^\.\.?\//.test(spec) && parent.startsWith('file:') && !/\.[cm]?[jt]sx?$/.test(spec)) {
      for (const ext of ['.ts', '.tsx']) {
        const url = new URL(spec + ext, parent);
        if (existsSync(fileURLToPath(url))) return next(url.href, ctx);
      }
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    // only the two files under test need a real transform; the rest of the
    // graph loads under Node's own type stripping
    if (url !== tripSceneUrl && url !== mapPanelUrl) return next(url, ctx);
    const path = fileURLToPath(url);
    const out = transformSync(path, readFileSync(path, 'utf8'), { jsx: { runtime: 'automatic' } });
    if (out.errors?.length) throw Error(JSON.stringify(out.errors));
    return { format: 'module', source: out.code, shortCircuit: true };
  },
});

globalThis.document = { elementFromPoint: () => null };

const { TripScene, sameMapDrafts } = await import(tripSceneUrl);
const { geotagSavedPlaces, geotagSavedPlacePage, geotagSavedPlaceTitles, geotagSavedPlaceNamePoints } = await import(mapPanelUrl);
const { tripStops } = await import('../app/src/tripModel.ts');
const { sameCoordinates } = await import('../app/src/geotagModel.ts');

// a TripScene driven through a fake map: the real dispatcher code, none of MapLibre
const feature = (layer, at, properties = {}) => ({ layer: { id: layer }, properties: { revision: 1, ...properties }, geometry: { type: 'Point', coordinates: at } });
const leaf = (at, photo = 1, revision = 1) => ({ geometry: { type: 'Point', coordinates: at }, properties: { photo, revision } });
function fakeScene({ features = [], leaves = [], photos = [], drafts = [], stops = [], expansionZoom = 12, zoom = 5, projection = 'mercator', geotag = true, roundTrip = true } = {}) {
  const scene = Object.create(TripScene.prototype);
  const canvas = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    contains: () => false,
  };
  const calls = { easeTo: [], leaves: [], layers: [] };
  scene.map = {
    getCanvas: () => canvas,
    queryRenderedFeatures: (_point, options) => {
      calls.layers.push(options?.layers ?? []);
      return features;
    },
    getSource: (id) => id === 'photos' ? {
      setData: () => {},
      getClusterLeaves: async (clusterId, limit, offset) => {
        calls.leaves.push([clusterId, limit, offset]);
        return leaves.slice(offset, offset + limit);
      },
      getClusterExpansionZoom: async () => expansionZoom,
    } : undefined,
    // the default projection round-trips exactly, so every canvas point is valid
    unproject: ([x, y]) => {
      if (!roundTrip) throw new Error('off the globe');
      return { lng: x / 10, lat: y / 10 };
    },
    project: ({ lng, lat }) => roundTrip ? { x: lng * 10, y: lat * 10 } : { x: 1e6, y: 1e6 },
    getZoom: () => zoom,
    getLayersOrder: () => [],
    easeTo: (arg) => { calls.easeTo.push(arg); },
  };
  scene.options = { look: 'dark', projection, geotag };
  scene.generation = 0;
  scene.gone = false;
  scene.photos = [];
  scene.drafts = [];
  scene.photoCoordinates = new Map();
  scene.draftRecords = new Map();
  scene.photoRevision = 0;
  scene.draftRevision = 0;
  scene.stopRevision = 0;
  // Object.create does not run class-field initializers; mirror stopFeatures
  // so the real setTrip path can be exercised by the fake map.
  scene.stopFeatures = () => scene.stops.map((stop, index) => ({
    type: 'Feature', properties: { stop: index, count: stop.photos.length, revision: scene.stopRevision },
    geometry: { type: 'Point', coordinates: stop.at },
  }));
  scene.setPhotos(photos);
  scene.setDrafts(drafts);
  scene.setTrip(stops);
  return { scene, calls, canvas };
}
const clickEvent = (x, y) => ({ originalEvent: { clientX: x, clientY: y }, point: [x, y], lngLat: { lng: 0, lat: 0 } });
const mockDragHandlers = (scene) => {
  for (const name of ['dragPan', 'scrollZoom', 'doubleClickZoom', 'dragRotate', 'boxZoom', 'touchZoomRotate', 'keyboard'])
    scene.map[name] = { disable() {}, enable() {} };
};
const spies = () => {
  const calls = { pick: [], location: [], draft: [] };
  return { calls, options: {
    onPick: (ids) => calls.pick.push(ids),
    onLocation: (at, approximate) => calls.location.push([at, approximate]),
    onDraft: (id) => calls.draft.push(id),
  } };
};

test.afterEach(() => { globalThis.document.elementFromPoint = () => null; });

test('draft symbol pixel offsets are paint properties accepted by MapLibre', () => {
  const { scene } = fakeScene();
  Object.assign(scene, { photos: [], drafts: [], route: [], mover: [], playing: false,
    stopFeatures: () => [], shown: { plane: true, route: true, names: true } });
  const style = scene.style();
  assert.deepEqual(style.sources.photos.clusterProperties, { revision: ['max', ['get', 'revision']], inside: ['max', ['get', 'inside']] },
    'cluster features carry the newest leaf source revision, and whether any leaf is in the picked area');
  for (const [id, offset] of [['draft-pin-count', [4, -4]], ['draft-pin-label', [4, 18]]]) {
    const layer = style.layers.find((candidate) => candidate.id === id);
    assert.ok(layer, id);
    assert.equal(layer.layout['text-translate'], undefined, `${id} has no invalid layout property`);
    assert.deepEqual(layer.paint['text-translate'], offset, `${id} keeps its pixel offset in paint`);
  }
});

test('a click on a draft pin reviews its group; a drop stages at the original draft coordinates', async () => {
  const at = [30.000000123, 40.000000456];
  const { scene } = fakeScene({
    features: [feature('draft-pin', [30, 40], { draft: 42, approximate: false, label: 'rendered' })],
    drafts: [{ id: 42, at, count: 2, approximate: true, label: 'Lagos' }],
  });
  const { calls, options } = spies();
  Object.assign(scene.options, options);
  // the pointer and rendered geometry both differ from the original draft
  await scene.click(clickEvent(100, 100));
  assert.deepEqual(calls.draft, [42], 'a click reviews, never retargets');
  assert.deepEqual(calls.location, []);
  const dropped = await scene.geotagDrop(100, 100);
  assert.deepEqual(dropped, { at, approximate: true, label: 'Lagos' }, 'a drop stages at the scene-owned draft');
  assert.deepEqual(calls.location, [], 'a drop never fires the click callback');
});

test('a click on a draft without a review handler falls back to its original coordinates', async () => {
  const at = [30.000000123, 40.000000456];
  const { scene } = fakeScene({
    features: [feature('draft-pin-label', [30, 40], { draft: 7, approximate: true, label: 'rendered' })],
    drafts: [{ id: 7, at, count: 1, approximate: false, label: '' }],
  });
  const calls = [];
  scene.options.onLocation = (at, approximate) => calls.push([at, approximate]);
  await scene.click(clickEvent(100, 100));
  assert.deepEqual(calls, [[at, false]]);
  const dropped = await scene.geotagDrop(100, 100);
  assert.deepEqual(dropped, { at, approximate: false }, 'no empty label is carried');
});

test('an exact saved pin means its original coordinates for click and drop', async () => {
  const at = [30.000000123, 40.000000456];
  const { scene } = fakeScene({ features: [feature('pin', [30, 40], { photo: 7 })], photos: [{ id: 7, at }] });
  const { calls, options } = spies();
  Object.assign(scene.options, options);
  await scene.click(clickEvent(100, 100));
  assert.deepEqual(calls.location, [[at, false]]);
  assert.deepEqual(await scene.geotagDrop(100, 100), { at, approximate: false });
});

test('missing draft, stop and photo IDs never stage rendered geometry', async () => {
  const cases = [
    [feature('draft-pin', [30, 40], { draft: 42, approximate: true, label: 'Lagos' })],
    [feature('stop', [30, 40], { stop: 0 })],
    [feature('pin', [30, 40], { photo: 7 })],
  ];
  for (const features of cases) {
    const { scene } = fakeScene({ features });
    assert.equal(await scene.geotagTargetAt(100, 100), null, features[0].layer.id);
    assert.equal(await scene.geotagDrop(100, 100), null, features[0].layer.id);
  }
});

test('setPhotos and setDrafts remove stale ID lookups', async () => {
  const pin = fakeScene({
    features: [feature('pin', [30, 40], { photo: 7 })],
    photos: [{ id: 7, at: [30.000000123, 40.000000456] }],
  });
  pin.scene.setPhotos([{ id: 8, at: [50.000000123, 60.000000456] }]);
  assert.equal(await pin.scene.geotagTargetAt(100, 100), null, 'the rendered pin’s old photo ID is stale');

  const draft = fakeScene({
    features: [feature('draft-pin', [30, 40], { draft: 42 })],
    drafts: [{ id: 42, at: [30.000000123, 40.000000456], count: 1 }],
  });
  draft.scene.setDrafts([{ id: 43, at: [50.000000123, 60.000000456], count: 1 }]);
  assert.equal(await draft.scene.geotagTargetAt(100, 100), null, 'the rendered draft’s old ID is stale');
});

test('a stable ID cannot resolve a stale rendered pin through new coordinates', async () => {
  const oldAt = [10.000000123, 20.000000456], newAt = [30.000000123, 40.000000456];
  const pin = fakeScene({
    features: [feature('pin', oldAt, { photo: 7 })], photos: [{ id: 7, at: oldAt }],
  });
  pin.scene.setPhotos([{ id: 7, at: newAt }]);
  assert.equal(await pin.scene.geotagTargetAt(100, 100), null,
    'the old rendered pin is rejected after the synchronous coordinate swap');
  assert.equal(await pin.scene.geotagDrop(100, 100), null, 'a drop is rejected through the same window');
  pin.scene.map.queryRenderedFeatures = () => [feature('pin', newAt, { photo: 7, revision: 2 })];
  assert.deepEqual(await pin.scene.geotagTargetAt(100, 100), { kind: 'place', at: newAt, approximate: false },
    'picking resumes when the replacement feature carries the current revision');

  const draft = fakeScene({
    features: [feature('draft-pin', oldAt, { draft: 42 })],
    drafts: [{ id: 42, at: oldAt, count: 1 }],
  });
  draft.scene.setDrafts([{ id: 42, at: newAt, count: 1 }]);
  assert.equal(await draft.scene.geotagTargetAt(100, 100), null, 'draft records have the same revision guard');
  draft.scene.map.queryRenderedFeatures = () => [feature('draft-pin', newAt, { draft: 42, revision: 2 })];
  assert.deepEqual(await draft.scene.geotagTargetAt(100, 100),
    { kind: 'draft', id: 42, at: newAt, approximate: false });

  const stop = fakeScene({
    features: [feature('stop', oldAt, { stop: 0 })],
    stops: [{ at: oldAt, photos: [3], from: '', to: '' }],
  });
  stop.scene.setTrip([{ at: newAt, photos: [3], from: '', to: '' }]);
  assert.equal(await stop.scene.geotagTargetAt(100, 100), null, 'saved stops cannot use a new index through an old pin');
  stop.scene.map.queryRenderedFeatures = () => [feature('stop', newAt, { stop: 0, revision: 2 })];
  assert.deepEqual(await stop.scene.geotagTargetAt(100, 100), { kind: 'place', at: newAt, approximate: false });
});

test('stale rendered clusters and stale worker leaves never stage new coordinates', async () => {
  const oldAt = [10.000000123, 20.000000456], newAt = [30.000000123, 40.000000456];
  const leaves = [leaf([10, 20], 1), leaf([10, 20], 2)];
  const { scene, calls } = fakeScene({
    features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 2 })], leaves,
    photos: [{ id: 1, at: oldAt }, { id: 2, at: oldAt }],
  });
  scene.setPhotos([{ id: 1, at: newAt }, { id: 2, at: newAt }]);
  assert.equal(await scene.geotagTargetAt(100, 100), null, 'the old cluster revision is rejected before leaf reads');
  assert.equal(calls.leaves.length, 0);

  scene.map.queryRenderedFeatures = () => [feature('pin', [5, 5], { cluster_id: 7, point_count: 2, revision: 2 })];
  assert.equal(await scene.geotagTargetAt(100, 100), null,
    'a current cluster cannot borrow leaves from the previous worker tree');
  assert.equal(calls.leaves.length, 1);
  for (const item of leaves) item.properties.revision = 2;
  assert.deepEqual(await scene.geotagTargetAt(100, 100), { kind: 'place', at: newAt, approximate: false },
    'matching cluster and leaf revisions resolve the new exact coordinates');
});

test('glow, room, count and label layers keep their identity and original coordinates on drop', async () => {
  const at = [30.000000123, 40.000000456];
  const cases = [
    ...['pin-glow', 'pin-room', 'pin-count', 'pin'].map((layer) =>
      [layer, { photo: 7 }, { at, approximate: false }, { photos: [{ id: 7, at }] }]),
    ...['draft-pin-glow', 'draft-pin-count', 'draft-pin', 'draft-pin-label'].map((layer) =>
      [layer, { draft: 42 }, { at, approximate: true, label: 'Lagos' },
        { drafts: [{ id: 42, at, count: 2, approximate: true, label: 'Lagos' }] }]),
    ...['stop-glow', 'stop-room', 'stop-count', 'stop'].map((layer) =>
      [layer, { stop: 0 }, { at, approximate: false },
        { stops: [{ at, photos: [3, 4], from: '', to: '' }] }]),
  ];
  for (const [layer, properties, expected, records] of cases) {
    const { scene, calls } = fakeScene({ ...records, features: [feature(layer, [30, 40], properties)] });
    assert.deepEqual(await scene.geotagDrop(100, 100), expected, layer);
    assert.ok(calls.layers[0].includes(layer), `${layer} is included in the rendered-feature query`);
  }
});

test('Places clicks on count badges still pick the pin or stop photos', async () => {
  const calls = [];
  const pin = fakeScene({ geotag: false, features: [feature('pin-count', [30, 40], { photo: 7, point_count: 2 })] });
  pin.scene.options.onPick = (ids) => calls.push(ids);
  await pin.scene.click(clickEvent(100, 100));
  const stop = fakeScene({ geotag: false, features: [feature('stop-count', [1, 2], { stop: 0, count: 2 })] });
  stop.scene.stops = [{ at: [1, 2], photos: [3, 4], from: '', to: '' }];
  stop.scene.options.onPick = (ids) => calls.push(ids);
  await stop.scene.click(clickEvent(100, 100));
  assert.deepEqual(calls, [[7], [3, 4]]);
});

test('an identical-original-coordinate cluster keeps the first leaf’s exact coordinates', async () => {
  const first = [10.000000123, 20.000000456];
  const leaves = [leaf([10, 20], 1), leaf([10.0000005, 20], 2), leaf([10, 19.9999995], 3)];
  const photos = [
    { id: 1, at: first },
    { id: 2, at: [10.0000005, 20.000000456] },
    { id: 3, at: [10.000000123, 20.000000001] },
  ];
  // the cluster, pointer and rendered leaves all differ from the originals
  const { scene, calls } = fakeScene({ features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 3 })], leaves, photos });
  const { calls: picked, options } = spies();
  Object.assign(scene.options, options);
  await scene.click(clickEvent(100, 100));
  assert.deepEqual(picked.location, [[first, false]], 'original leaf coordinates agree within 1e-6°');
  assert.deepEqual(await scene.geotagDrop(100, 100), { at: first, approximate: false });
  assert.deepEqual(calls.easeTo, [], 'no expansion for one place');
});

test('original cluster coordinates across the antimeridian remain one place', async () => {
  const first = [179.9999998, 10.000000123];
  const { scene, calls } = fakeScene({
    features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 2 })],
    leaves: [leaf([10, 20], 1), leaf([11, 21], 2)],
    photos: [{ id: 1, at: first }, { id: 2, at: [-179.9999998, 10.000000123] }],
  });
  assert.deepEqual(await scene.geotagTargetAt(100, 100), { kind: 'place', at: first, approximate: false });
  assert.deepEqual(calls.easeTo, [], 'the rendered leaf mismatch does not expand original coordinates that agree');
});

test('a cluster with mixed original coordinates expands even when rendered leaves agree', async () => {
  const first = [10.000000123, 20.000000456];
  const leaves = [leaf([10, 20], 1), leaf([10, 20], 2), leaf([10, 20], 3)];
  const photos = [{ id: 1, at: first }, { id: 2, at: [11.000000123, 21.000000456] }, { id: 3, at: first }];
  const { scene, calls } = fakeScene({
    features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 3 })], leaves, photos, zoom: 5, expansionZoom: 12,
  });
  const { calls: picked, options } = spies();
  Object.assign(scene.options, options);
  await scene.click(clickEvent(100, 100));
  assert.deepEqual(picked.location, [], 'a mixed cluster never stages a place');
  assert.deepEqual(calls.easeTo, [{ center: [5, 5], zoom: 12 }], 'only camera expansion uses rendered cluster geometry');
  calls.easeTo.length = 0;
  assert.equal(await scene.geotagDrop(100, 100), null, 'a drop on a mixed cluster stages nothing');
  assert.deepEqual(calls.easeTo, [{ center: [5, 5], zoom: 12 }], 'the drop still expands so the leaves can be told apart');
});

test('a cluster leaf with a missing photo ID never stages rendered geometry', async () => {
  const { scene } = fakeScene({
    features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 2 })],
    leaves: [leaf([10, 20], 1), leaf([10, 20], 999)],
    photos: [{ id: 1, at: [10.000000123, 20.000000456] }],
  });
  const target = await scene.geotagTargetAt(100, 100);
  assert.ok(target === null || target.kind === 'expand', 'an unresolved leaf is never a staging place');
  assert.equal(await scene.geotagDrop(100, 100), null);
});

test('cluster leaves are read in bounded 256-leaf pages and stop at the first original mismatch', async () => {
  const at = [10.000000123, 20.000000456];
  const many = Array.from({ length: 1000 }, (_, index) => leaf([10, 20], index + 1));
  const photos = Array.from({ length: 1000 }, (_, index) => ({ id: index + 1, at }));
  const same = fakeScene({ features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 1000 })], leaves: many, photos });
  assert.deepEqual((await same.scene.geotagTargetAt(100, 100)).at, at);
  assert.deepEqual(same.calls.leaves.map(([, limit, offset]) => [limit, offset]),
    [[256, 0], [256, 256], [256, 512], [232, 768]], 'bounded pages cover the whole cluster');

  const mixedPhotos = photos.slice();
  mixedPhotos[1] = { id: 2, at: [11.000000123, 21.000000456] };
  const early = fakeScene({
    features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 1000 })], leaves: many, photos: mixedPhotos,
  });
  const target = await early.scene.geotagTargetAt(100, 100);
  assert.equal(target.kind, 'expand');
  assert.equal(early.calls.leaves.length, 1, 'the first mismatch stops the read after one page');
});

test('deferred clicks keep their captured targets and stale scenes never commit', async () => {
  const at = [10.000000123, 20.000000456];
  const setup = () => {
    const leaves = [leaf([0, 0], 1), leaf([1, 1], 2)];
    const { scene } = fakeScene({
      features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 2 })],
      photos: [{ id: 1, at }, { id: 2, at }],
    });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    scene.map.getSource = () => ({
      setData: () => {},
      getClusterLeaves: async () => { await gate; return leaves; },
      getClusterExpansionZoom: async () => 12,
    });
    return { scene, release: () => release() };
  };

  const selection = setup(), staged = [];
  let selected = ['A'];
  selection.scene.options.captureLocation = () => {
    const captured = [...selected];
    return (point) => staged.push({ captured, point });
  };
  const click = selection.scene.click(clickEvent(100, 100));
  await Promise.resolve();
  selected = ['B'];
  selection.release();
  await click;
  assert.equal(staged.length, 1, 'a selection-only change does not retarget the click');
  assert.deepEqual(staged[0].captured, ['A']);
  assert.deepEqual(staged[0].point, { at, approximate: false });

  for (const invalidate of ['mode', 'photos', 'drop']) {
    const pending = setup(), commits = [];
    pending.scene.options.captureLocation = () => (point) => commits.push(point);
    const work = invalidate === 'drop'
      ? pending.scene.geotagDrop(100, 100)
      : pending.scene.click(clickEvent(100, 100));
    await Promise.resolve();
    if (invalidate === 'mode') pending.scene.setGeotag(false);
    else pending.scene.setPhotos([]);
    pending.release();
    assert.equal(await work, invalidate === 'drop' ? null : undefined, invalidate);
    assert.deepEqual(commits, [], `${invalidate} invalidates the deferred commit`);
  }
});

test('drag suspension alone never advances the scene generation', () => {
  const { scene } = fakeScene();
  mockDragHandlers(scene);
  const generation = scene.generation;
  scene.setDragSuspended(true);
  scene.setDragSuspended(false);
  assert.equal(scene.generation, generation);
});

test('a mixed cluster still expands when drag end reapplies identical pins', async () => {
  const initial = [{ id: 99, at: [0, 0], count: 1 }];
  const { scene, calls } = fakeScene({
    features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 2 })],
    photos: [{ id: 1, at: [10, 20] }, { id: 2, at: [11, 21] }], drafts: initial,
  });
  mockDragHandlers(scene);
  let releaseLeaves, releaseExpansion, markExpansion;
  const leaves = new Promise((resolve) => { releaseLeaves = resolve; });
  const expansion = new Promise((resolve) => { releaseExpansion = resolve; });
  const started = new Promise((resolve) => { markExpansion = resolve; });
  scene.map.getSource = () => ({
    setData: () => {},
    getClusterLeaves: async () => leaves,
    getClusterExpansionZoom: () => { markExpansion(); return expansion; },
  });
  const dropped = scene.geotagDrop(100, 100);
  releaseLeaves([leaf([10, 20], 1), leaf([11, 21], 2)]);
  await started;
  const generation = scene.generation;
  scene.setDragSuspended(false);
  scene.setDrafts([{ id: 99, at: [0, 0], count: 1 }]);
  assert.equal(scene.generation, generation);
  releaseExpansion(12);
  assert.equal(await dropped, null, 'a mixed cluster expands instead of staging');
  assert.equal(calls.easeTo.length, 1, 'the drag-end flush does not cancel expansion');
});

test('identical draft pins preserve a deferred drop but real pin changes invalidate it', async () => {
  const at = [10.000000123, 20.000000456];
  const initial = [{ id: 99, at: [0, 0], count: 1 }];
  const setup = () => {
    const { scene } = fakeScene({
      features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 2 })],
      photos: [{ id: 1, at }, { id: 2, at }], drafts: initial,
    });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    scene.map.getSource = () => ({
      setData: () => {},
      getClusterLeaves: async () => { await gate; return [leaf([0, 0], 1), leaf([1, 1], 2)]; },
      getClusterExpansionZoom: async () => 12,
    });
    return { scene, release: () => release() };
  };

  assert.equal(sameMapDrafts(initial, [{ id: 99, at: [0, 0], count: 1 }]), true);
  for (const changed of [
    [{ id: 98, at: [0, 0], count: 1 }],
    [{ id: 99, at: [0.000000001, 0], count: 1 }],
    [{ id: 99, at: [0, 0], count: 2 }],
    [{ id: 99, at: [0, 0], count: 1, approximate: true }],
    [{ id: 99, at: [0, 0], count: 1, label: 'named' }],
  ]) assert.equal(sameMapDrafts(initial, changed), false, JSON.stringify(changed));

  const same = setup();
  const dropped = same.scene.geotagDrop(100, 100);
  await Promise.resolve();
  const generation = same.scene.generation;
  same.scene.setDrafts([{ id: 99, at: [0, 0], count: 1 }]);
  assert.equal(same.scene.generation, generation, 'reapplying identical pins is not a scene change');
  same.release();
  assert.deepEqual(await dropped, { at, approximate: false });

  const changed = setup();
  const stale = changed.scene.geotagDrop(100, 100);
  await Promise.resolve();
  changed.scene.setDrafts([{ id: 99, at: [0, 0], count: 1, label: 'named' }]);
  assert.equal(changed.scene.generation, generation + 1, 'a real pin change advances the generation');
  changed.release();
  assert.equal(await stale, null);
});

test('a deferred cluster expansion cannot move a stale scene', async () => {
  const { scene, calls } = fakeScene({
    features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 2 })],
    photos: [{ id: 1, at: [10, 20] }, { id: 2, at: [11, 21] }],
  });
  let releaseLeaves, releaseExpansion, markExpansion;
  const leaves = new Promise((resolve) => { releaseLeaves = resolve; });
  const expansion = new Promise((resolve) => { releaseExpansion = resolve; });
  const started = new Promise((resolve) => { markExpansion = resolve; });
  scene.map.getSource = () => ({
    setData: () => {},
    getClusterLeaves: async () => leaves,
    getClusterExpansionZoom: () => { markExpansion(); return expansion; },
  });
  const click = scene.click(clickEvent(100, 100));
  releaseLeaves([leaf([5, 5], 1), leaf([5, 5], 2)]);
  await started;
  scene.setGeotag(false);
  releaseExpansion(12);
  await click;
  assert.deepEqual(calls.easeTo, []);
});

test('a validated empty-map point is a place; a zoomed-out globe drop is approximate', async () => {
  const flat = fakeScene({ features: [] });
  const { calls, options } = spies();
  Object.assign(flat.scene.options, options);
  await flat.scene.click(clickEvent(100, 100));
  assert.deepEqual(calls.location, [[[10, 10], false]]);
  assert.deepEqual(await flat.scene.geotagDrop(100, 100), { at: [10, 10], approximate: false });

  const globe = fakeScene({ features: [], projection: 'globe', zoom: 2 });
  assert.deepEqual(await globe.scene.geotagDrop(100, 100), { at: [10, 10], approximate: true });
  const zoomed = fakeScene({ features: [], projection: 'globe', zoom: 5 });
  assert.deepEqual(await zoomed.scene.geotagDrop(100, 100), { at: [10, 10], approximate: false });
});

test('overlays, outside-canvas points and globe-invalid reads all reject', async () => {
  const pin = [feature('pin', [30, 40], { photo: 7 })];
  const { scene } = fakeScene({ features: pin });
  const { calls, options } = spies();
  Object.assign(scene.options, options);

  await scene.click(clickEvent(-5, 100));
  assert.equal(await scene.geotagDrop(-5, 100), null);
  assert.equal(scene.geotagOver(-5, 100), false);
  assert.equal(scene.geotagOver(100, 700), false, 'below the canvas');

  // an overlay above the map rejects even where a pin is rendered under it
  globalThis.document.elementFromPoint = () => ({ overlay: true });
  await scene.click(clickEvent(100, 100));
  assert.equal(await scene.geotagDrop(100, 100), null);
  assert.equal(scene.geotagOver(100, 100), false);
  assert.deepEqual(calls.location, [], 'nothing fired through the overlay');
  globalThis.document.elementFromPoint = () => null;

  const offGlobe = fakeScene({ features: [], roundTrip: false });
  assert.equal(await offGlobe.scene.geotagTargetAt(100, 100), null);
  assert.equal(await offGlobe.scene.geotagDrop(100, 100), null);
  assert.equal(offGlobe.scene.geotagOver(100, 100), false);
});

test('over is synchronous and accepts pins, clusters, drafts and valid empty map', async () => {
  for (const features of [
    [feature('pin', [30, 40], { photo: 7 })],
    [feature('pin', [5, 5], { cluster_id: 7, point_count: 2 })],
    [feature('draft-pin', [30, 40], { draft: 3 })],
    [],
  ]) {
    const { scene } = fakeScene({ features, leaves: [leaf([10, 20]), leaf([10, 20])] });
    const over = scene.geotagOver(100, 100);
    assert.ok(!(over instanceof Promise), 'over never returns a promise');
    assert.equal(over, true);
  }
  const { scene } = fakeScene({ features: [] });
  assert.equal(scene.geotagOver(100, 100), true, 'valid empty map accepts the drag');
});

test('Places behavior is preserved: pins and stops pick photos, empty map does nothing', async () => {
  const exact = fakeScene({ geotag: false, features: [feature('pin', [30, 40], { photo: 7 })] });
  const { calls, options } = spies();
  Object.assign(exact.scene.options, options);
  await exact.scene.click(clickEvent(100, 100));
  assert.deepEqual(calls.pick, [[7]]);
  assert.deepEqual(calls.location, []);

  const cluster = fakeScene({ geotag: false, features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 2 })], leaves: [leaf([10, 20], 1), leaf([11, 21], 2)] });
  Object.assign(cluster.scene.options, options);
  await cluster.scene.click(clickEvent(100, 100));
  assert.deepEqual(calls.pick, [[7], [1, 2]], 'a Places cluster picks its leaves, mixed or not');

  const stop = fakeScene({ geotag: false, features: [feature('stop', [1, 2], { stop: 0 })] });
  stop.scene.stops = [{ at: [1, 2], photos: [3, 4], from: '', to: '' }];
  Object.assign(stop.scene.options, options);
  await stop.scene.click(clickEvent(100, 100));
  assert.deepEqual(calls.pick, [[7], [1, 2], [3, 4]]);

  const empty = fakeScene({ geotag: false, features: [] });
  Object.assign(empty.scene.options, options);
  await empty.scene.click(clickEvent(100, 100));
  assert.deepEqual(calls.pick, [[7], [1, 2], [3, 4]], 'empty map picks nothing in Places');
  assert.deepEqual(calls.location, [], 'empty map stages nothing in Places');
});

const photo = (imgid, latitude, longitude, taken = '2026:05:03 08:00:00') => ({
  imgid, path: `/p/${imgid}.ORF`, filename: `${imgid}.ORF`,
  location: latitude === null ? null : { latitude, longitude },
  exif: { datetime: taken },
});

// The original quadratic implementation, kept as an independent reference for
// floating-point bucket boundaries and first-match ordering.
const referenceSavedPlaces = (images) => {
  const places = [];
  for (const image of images) {
    const location = image.location;
    if (!location || !Number.isFinite(location.latitude) || !Number.isFinite(location.longitude)
      || Math.abs(location.latitude) > 90 || Math.abs(location.longitude) > 180) continue;
    const coordinates = { latitude: location.latitude, longitude: location.longitude };
    const place = places.find((candidate) => sameCoordinates(
      { latitude: candidate.at[1], longitude: candidate.at[0] }, coordinates));
    if (place) place.photos.push(image.imgid);
    else places.push({ at: [coordinates.longitude, coordinates.latitude], photos: [image.imgid] });
  }
  return places;
};

test('keyboard saved-place choices group actual photo coordinates within 1e-6°', () => {
  const places = geotagSavedPlaces([
    photo(1, 20, 10),
    photo(2, 20.0000005, 10),
    photo(3, 20, 10.0000005),
    photo(4, 20.001, 10.001),
  ]);
  assert.equal(places.length, 2);
  assert.deepEqual(places[0], { at: [10, 20], photos: [1, 2, 3] }, 'the first photo’s exact coordinates, not an average');
  assert.deepEqual(places[1], { at: [10.001, 20.001], photos: [4] });
});

test('keyboard choices include undated photos that trip stops leave out', () => {
  const images = [photo(1, 20, 10, ''), photo(2, 30, 40, '')];
  assert.deepEqual(geotagSavedPlaces(images).map((place) => place.at), [[10, 20], [40, 30]]);
  // the trip's stops are dated only: the old choices derived from them lost these photos
  assert.deepEqual(tripStops(images.map((i) => ({ id: i.imgid, latitude: i.location.latitude, longitude: i.location.longitude, taken: '' }))), []);
});

test('keyboard choices group across the antimeridian and skip unusable locations', () => {
  const places = geotagSavedPlaces([
    photo(1, 10, 179.9999998),
    photo(2, 10, -179.9999998),
    photo(3, null, null),
    photo(4, 91, 0),
    photo(5, 10, 181),
  ]);
  assert.deepEqual(places, [{ at: [179.9999998, 10], photos: [1, 2] }]);
});

test('bucket grouping survives floating-point quotient boundaries', () => {
  const places = geotagSavedPlaces([
    photo(1, 10, -179.99990300000002),
    photo(2, 10, -179.999902),
  ]);
  assert.deepEqual(places, [{ at: [-179.99990300000002, 10], photos: [1, 2] }]);
});

test('bucket grouping matches the quadratic reference at coordinate boundaries', () => {
  const longitudes = [-180, -179.99990300000002, -179.999902, -179.999999,
    -10.0000005, -10, -0.0000005, 0, 0.0000005, 10, 179.999999, 180];
  const latitudes = [-90, -10.0000005, -10, 0, 0.0000005, 10, 89.999999, 90];
  const deltas = [0, 0.0000004, -0.0000004, 0.0000006, -0.0000006, 0.0000015, -0.0000015];
  const images = [];
  let id = 0;
  for (const longitude of longitudes) for (const latitude of latitudes) for (const delta of deltas) {
    images.push(photo(++id, latitude + delta, longitude - delta));
  }
  assert.deepEqual(geotagSavedPlaces(images), referenceSavedPlaces(images));
});

test('bucket grouping preserves the first matching place across cell boundaries', () => {
  const places = geotagSavedPlaces([
    photo(1, 0.0000015, 0),
    photo(2, 0, 0),
    photo(3, 0.00000075, 0),
  ]);
  assert.deepEqual(places.map((place) => place.photos), [[1, 3], [2]]);
  assert.deepEqual(places[0].at, [0, 0.0000015], 'the first photo remains the representative');
});

test('bucket grouping retains every coordinate in a large distinct-place set', () => {
  const images = [];
  for (let i = 0; i < 5000; i++) {
    const latitude = -90 + (i % 1000) * 0.18;
    const longitude = -180 + Math.floor(i / 1000) * 0.36;
    images.push(photo(i * 2, latitude, longitude), photo(i * 2 + 1, latitude + 0.0000005, longitude));
  }
  const places = geotagSavedPlaces(images);
  assert.equal(places.length, 5000);
  assert.deepEqual(places[0], { at: [-180, -90], photos: [0, 1] });
  assert.deepEqual(places[4999].photos, [9998, 9999]);
});

test('saved-place paging mounts at most 24 choices and clamps every request', () => {
  assert.deepEqual(geotagSavedPlacePage(140000, 0), { page: 0, pages: 5834, start: 0, end: 24 });
  assert.deepEqual(geotagSavedPlacePage(140000, 999999), { page: 5833, pages: 5834, start: 139992, end: 140000 });
  assert.deepEqual(geotagSavedPlacePage(25, -4), { page: 0, pages: 2, start: 0, end: 24 });
  assert.deepEqual(geotagSavedPlacePage(25, 1), { page: 1, pages: 2, start: 24, end: 25 });
  assert.deepEqual(geotagSavedPlacePage(0, 99), { page: 0, pages: 1, start: 0, end: 0 });
});

test('saved-place names use their own bounded points and precise distinct labels', () => {
  const places = [
    { at: [10.123456, 20.654321], photos: [1] },
    { at: [10.123457, 20.654322], photos: [2] },
    { at: [30.123456, 40.654321], photos: [3] },
  ];
  assert.deepEqual(geotagSavedPlaceNamePoints(places), [
    [20.654321, 10.123456], [20.654322, 10.123457], [40.654321, 30.123456],
  ]);
  assert.deepEqual(geotagSavedPlaceTitles(places, [{ name: 'Same' }, { name: 'Same' }, {}]), [
    'Same · 20.654321°, 10.123456°',
    'Same · 20.654322°, 10.123457°',
    '40.654321°, 30.123456°',
  ]);
  assert.deepEqual(geotagSavedPlaceTitles(places, [{ name: 'One' }, { name: 'Two' }, { name: 'Three' }]),
    ['One', 'Two', 'Three'], 'unique names need no coordinate suffix');
  const page = Array.from({ length: 5000 }, (_, index) => ({ at: [index / 1000, index / 2000], photos: [index] }))
    .slice(0, geotagSavedPlacePage(5000, 0).end);
  assert.equal(geotagSavedPlaceNamePoints(page).length, 24, 'one page bounds the name lookup');
});
