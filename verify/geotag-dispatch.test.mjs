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
    if (spec === 'lucide-react') return { url: data('const i=()=>null;export {i as ChevronLeft,i as ChevronRight,i as Maximize2,i as Minimize2,i as Minus,i as Pause,i as Play,i as Plus};'), shortCircuit: true };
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
    if (parent === mapPanelUrl) {
      if (spec === './map.css') return { url: data('export {};'), shortCircuit: true };
      if (spec === './SegmentedControl') return { url: data('export const SegmentedControl=()=>null;'), shortCircuit: true };
      // mirrors filter.ts hasLocation exactly
      if (spec === './filter') return { url: data('export const hasLocation=({location})=>location!=null&&Math.abs(location.latitude)<=90&&Math.abs(location.longitude)<=180;'), shortCircuit: true };
      if (spec === './paths') return { url: data('export const baseName=(p)=>p;'), shortCircuit: true };
      if (spec === './tripOverlay') return { url: data('export const drawCard=()=>{};'), shortCircuit: true };
      if (spec === './tripStore') return { url: data('export const setTrip=()=>{};export const tripState=()=>({});export const useTrip=()=>({});'), shortCircuit: true };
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

const { TripScene } = await import(tripSceneUrl);
const { geotagSavedPlaces, geotagSavedPlacePage, geotagSavedPlaceTitles, geotagSavedPlaceNamePoints } = await import(mapPanelUrl);
const { tripStops } = await import('../app/src/tripModel.ts');
const { sameCoordinates } = await import('../app/src/geotagModel.ts');

// a TripScene driven through a fake map: the real dispatcher code, none of MapLibre
const feature = (layer, at, properties = {}) => ({ layer: { id: layer }, properties, geometry: { type: 'Point', coordinates: at } });
const leaf = (at, photo = 1) => ({ geometry: { type: 'Point', coordinates: at }, properties: { photo } });
function fakeScene({ features = [], leaves = [], expansionZoom = 12, zoom = 5, projection = 'mercator', geotag = true, roundTrip = true } = {}) {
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
    easeTo: (arg) => { calls.easeTo.push(arg); },
  };
  scene.options = { look: 'dark', projection, geotag };
  scene.stops = [];
  return { scene, calls, canvas };
}
const clickEvent = (x, y) => ({ originalEvent: { clientX: x, clientY: y }, point: [x, y], lngLat: { lng: 0, lat: 0 } });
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
  for (const [id, offset] of [['draft-pin-count', [4, -4]], ['draft-pin-label', [4, 18]]]) {
    const layer = style.layers.find((candidate) => candidate.id === id);
    assert.ok(layer, id);
    assert.equal(layer.layout['text-translate'], undefined, `${id} has no invalid layout property`);
    assert.deepEqual(layer.paint['text-translate'], offset, `${id} keeps its pixel offset in paint`);
  }
});

test('a click on a draft pin reviews its group; a drop stages at the draft’s own coordinates', async () => {
  const { scene } = fakeScene({ features: [feature('draft-pin', [30, 40], { draft: 42, approximate: true, label: 'Lagos' })] });
  const { calls, options } = spies();
  Object.assign(scene.options, options);
  // the pointer reads [10, 10] on empty map; the draft sits at [30, 40]
  await scene.click(clickEvent(100, 100));
  assert.deepEqual(calls.draft, [42], 'a click reviews, never retargets');
  assert.deepEqual(calls.location, []);
  const dropped = await scene.geotagDrop(100, 100);
  assert.deepEqual(dropped, { at: [30, 40], approximate: true, label: 'Lagos' }, 'a drop stages at the draft’s coordinates');
  assert.deepEqual(calls.location, [], 'a drop never fires the click callback');
});

test('a click on a draft without a review handler falls back to its coordinates', async () => {
  const { scene } = fakeScene({ features: [feature('draft-pin-label', [30, 40], { draft: 7, approximate: false, label: '' })] });
  const calls = [];
  scene.options.onLocation = (at, approximate) => calls.push([at, approximate]);
  await scene.click(clickEvent(100, 100));
  assert.deepEqual(calls, [[[30, 40], false]]);
  const dropped = await scene.geotagDrop(100, 100);
  assert.deepEqual(dropped, { at: [30, 40], approximate: false }, 'no empty label is carried');
});

test('an exact saved pin means its own coordinates for click and drop', async () => {
  const { scene } = fakeScene({ features: [feature('pin', [30, 40], { photo: 7 })] });
  const { calls, options } = spies();
  Object.assign(scene.options, options);
  await scene.click(clickEvent(100, 100));
  assert.deepEqual(calls.location, [[[30, 40], false]]);
  assert.deepEqual(await scene.geotagDrop(100, 100), { at: [30, 40], approximate: false });
});

test('glow, room, count and label layers keep their pin identity on drop', async () => {
  const cases = [
    ...['pin-glow', 'pin-room', 'pin-count', 'pin'].map((layer) =>
      [layer, { photo: 7 }, { at: [30, 40], approximate: false }]),
    ...['draft-pin-glow', 'draft-pin-count', 'draft-pin', 'draft-pin-label'].map((layer) =>
      [layer, { draft: 42, approximate: true, label: 'Lagos' }, { at: [30, 40], approximate: true, label: 'Lagos' }]),
    ...['stop-glow', 'stop-room', 'stop-count', 'stop'].map((layer) =>
      [layer, { stop: 0 }, { at: [30, 40], approximate: false }]),
  ];
  for (const [layer, properties, expected] of cases) {
    const { scene, calls } = fakeScene({ features: [feature(layer, [30, 40], properties)] });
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

test('an identical-coordinate cluster is one place at the common leaf coordinates', async () => {
  const leaves = [leaf([10, 20]), leaf([10.0000005, 20]), leaf([10, 19.9999995])];
  // the cluster's own geometry and the pointer both differ from the leaves
  const { scene, calls } = fakeScene({ features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 3 })], leaves });
  const { calls: picked, options } = spies();
  Object.assign(scene.options, options);
  await scene.click(clickEvent(100, 100));
  assert.deepEqual(picked.location, [[[10, 20], false]], 'the common leaf coordinates within 1e-6°');
  assert.deepEqual(await scene.geotagDrop(100, 100), { at: [10, 20], approximate: false });
  assert.deepEqual(calls.easeTo, [], 'no expansion for one place');
});

test('a mixed cluster expands on click and drop, and never stages', async () => {
  const leaves = [leaf([10, 20]), leaf([11, 21]), leaf([10, 20])];
  const { scene, calls } = fakeScene({ features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 3 })], leaves, zoom: 5, expansionZoom: 12 });
  const { calls: picked, options } = spies();
  Object.assign(scene.options, options);
  await scene.click(clickEvent(100, 100));
  assert.deepEqual(picked.location, [], 'a mixed cluster never stages a place');
  assert.deepEqual(calls.easeTo, [{ center: [5, 5], zoom: 12 }], 'expands around the cluster, not the pointer');
  calls.easeTo.length = 0;
  assert.equal(await scene.geotagDrop(100, 100), null, 'a drop on a mixed cluster stages nothing');
  assert.deepEqual(calls.easeTo, [{ center: [5, 5], zoom: 12 }], 'the drop still expands so the leaves can be told apart');
});

test('cluster leaves are read in bounded 256-leaf pages and stop at the first mismatch', async () => {
  const many = Array.from({ length: 1000 }, () => leaf([10, 20]));
  const same = fakeScene({ features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 1000 })], leaves: many });
  assert.deepEqual((await same.scene.geotagTargetAt(100, 100)).at, [10, 20]);
  assert.deepEqual(same.calls.leaves.map(([, limit, offset]) => [limit, offset]),
    [[256, 0], [256, 256], [256, 512], [232, 768]], 'bounded pages cover the whole cluster');

  const mixed = many.slice();
  mixed[1] = leaf([11, 21]);
  const early = fakeScene({ features: [feature('pin', [5, 5], { cluster_id: 7, point_count: 1000 })], leaves: mixed });
  const target = await early.scene.geotagTargetAt(100, 100);
  assert.equal(target.kind, 'expand');
  assert.equal(early.calls.leaves.length, 1, 'the first mismatch stops the read after one page');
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
