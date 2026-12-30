// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free pointer-event checks for the optional map photo-drop target.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';

class ClassList {
  values = new Set();
  add(...names) { for (const name of names) this.values.add(name); }
  remove(...names) { for (const name of names) this.values.delete(name); }
  toggle(name, force) {
    const on = force === undefined ? !this.values.has(name) : force;
    if (on) this.values.add(name); else this.values.delete(name);
    return on;
  }
}

class Element {
  constructor(tagName) {
    this.tagName = tagName;
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.classList = new ClassList();
    this.parent = null;
    this.textContent = '';
  }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest(selector) {
    if (selector === '[data-folder-path]' && this.dataset.folderPath) return this;
    if (selector === '[data-drop-set]' && this.dataset.dropSet) return this;
    if (selector === '[data-folded]' && this.dataset.folded) return this;
    return this.parent?.closest(selector) ?? null;
  }
  cloneNode() { return new Element(this.tagName); }
  getContext() { return { drawImage() {} }; }
}

class Canvas extends Element {
  constructor() { super('canvas'); this.width = 0; this.height = 0; }
}

const eventTarget = () => {
  const listeners = new Map();
  const addEventListener = (type, fn, options) => {
    const list = listeners.get(type) ?? [];
    list.push({ fn, once: typeof options === 'object' && options?.once });
    listeners.set(type, list);
  };
  const removeEventListener = (type, fn) => {
    listeners.set(type, (listeners.get(type) ?? []).filter((listener) => listener.fn !== fn));
  };
  return {
    addEventListener,
    removeEventListener,
    emit(type, event) {
      for (const listener of [...(listeners.get(type) ?? [])]) {
        if (listener.once) removeEventListener(type, listener.fn);
        listener.fn(event);
      }
    },
  };
};

const windowTarget = eventTarget();
const windowMock = {
  ...windowTarget,
  innerWidth: 1000,
  innerHeight: 800,
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  setInterval: (...args) => setInterval(...args),
  clearInterval: (...args) => clearInterval(...args),
};
globalThis.window = windowMock;
globalThis.HTMLCanvasElement = Canvas;

const documentTarget = eventTarget();
const documentMock = {
  ...documentTarget,
  body: new Element('body'),
  createElement: (tag) => tag === 'canvas' ? new Canvas() : new Element(tag),
  elementFromPoint: () => null,
  querySelector: () => null,
};
globalThis.document = documentMock;

const reactState = { value: null, initialized: false, updates: [] };
globalThis.__photoDragReact = {
  useState(initial) {
    if (!reactState.initialized) {
      reactState.value = typeof initial === 'function' ? initial() : initial;
      reactState.initialized = true;
    }
    return [reactState.value, (next) => {
      reactState.value = typeof next === 'function' ? next(reactState.value) : next;
      reactState.updates.push(reactState.value);
    }];
  },
  useEffect(fn) { fn(); },
};

const commandCalls = [];
globalThis.__photoDragCommands = {
  dragOut: async (paths) => { commandCalls.push(['dragOut', paths]); },
  pathKind: async (path) => { commandCalls.push(['pathKind', path]); return 'file'; },
};

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const photoDragUrl = new URL('../app/src/photoDrag.ts', import.meta.url).href;
const data = (source) => 'data:text/javascript,' + encodeURIComponent(source);
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: data('export const useState=(v)=>globalThis.__photoDragReact.useState(v);export const useEffect=(f)=>globalThis.__photoDragReact.useEffect(f);'), shortCircuit: true };
    if (spec === './commands' && ctx.parentURL === photoDragUrl) return { url: data('export const commands=globalThis.__photoDragCommands;'), shortCircuit: true };
    if (spec === './i18n' && ctx.parentURL === photoDragUrl) return { url: data('export const formatNumber=(n)=>String(n);'), shortCircuit: true };
    if (spec.startsWith('./') || spec.startsWith('../')) for (const ext of ['.ts', '.tsx']) {
      const url = new URL(spec + ext, ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (!url.startsWith('file:') || !/\.tsx?$/.test(url)) return next(url, ctx);
    const path = fileURLToPath(url);
    const out = transformSync(path, withNodeLocales(url, readFileSync(path, 'utf8')), { jsx: { runtime: 'automatic' } });
    if (out.errors?.length) throw Error(JSON.stringify(out.errors));
    return { format: 'module', source: out.code, shortCircuit: true };
  },
});

const { pressPhoto, usePhotoDrag, draggingOut, finishDragOut } = await import(photoDragUrl);
usePhotoDrag();

const cell = new Element('div');
const pointer = (x, y, extra = {}) => ({
  pointerId: 1, clientX: x, clientY: y, button: 0, pointerType: 'mouse', altKey: false, ...extra,
});
const fire = (target, type, init = {}) => {
  const event = { type, ...init };
  target.emit(type, event);
  return event;
};
const press = (start, x = 10, y = 10) => {
  reactState.updates.length = 0;
  pressPhoto({ ...pointer(x, y), currentTarget: cell }, start);
};
const move = (x, y, extra = {}) => fire(windowMock, 'pointermove', pointer(x, y, extra));
const up = (x, y, extra = {}) => fire(windowMock, 'pointerup', pointer(x, y, extra));
const baseStart = (extra = {}) => ({ count: () => 1, from: () => ['/source'], drop: () => {}, ...extra });
const readDrag = () => reactState.value;

test.afterEach(() => {
  fire(windowMock, 'blur');
  finishDragOut();
  commandCalls.length = 0;
  documentMock.elementFromPoint = () => null;
  documentMock.querySelector = () => null;
});

test('map drag starts with mapOver false, tracks the pointer, and drops only on the map', () => {
  const drops = [], folderDrops = [], zones = [], accepts = [];
  documentMock.elementFromPoint = () => { throw new Error('folder/set hit test'); };
  documentMock.querySelector = () => { throw new Error('review autoscroll'); };
  press(baseStart({
    zone: (value) => zones.push(value),
    sets: { accepts: (value) => { accepts.push(value); return value; }, name: () => 'set' },
    map: {
      over: (x, y) => x >= 100 && x <= 300 && y >= 100 && y <= 300,
      drop: (x, y) => drops.push([x, y]),
    },
    drop: (...args) => folderDrops.push(args),
  }));

  move(120, 140);
  assert.equal(reactState.updates[0].mapOver, false);
  assert.equal(reactState.updates[0].mapActive, true);
  assert.equal(readDrag().mapOver, true);
  assert.equal(readDrag().mapActive, true);
  assert.equal(readDrag().over, null);
  assert.equal(readDrag().rest, null);
  move(400, 140);
  assert.equal(readDrag().mapOver, false);
  move(120, 140);
  up(120, 140);

  assert.deepEqual(drops, [[120, 140]]);
  assert.deepEqual(folderDrops, []);
  assert.deepEqual(zones, []);
  assert.deepEqual(accepts, []);
  assert.equal(readDrag(), null);
});

test('releasing outside the map cancels without a folder or set fallback', () => {
  const drops = [], folderDrops = [];
  const row = new Element('div');
  row.dataset.folderPath = '/dest';
  documentMock.elementFromPoint = () => row;
  press(baseStart({
    map: { over: (x, y) => x < 100 && y < 100, drop: (x, y) => drops.push([x, y]) },
    drop: (...args) => folderDrops.push(args),
  }));
  move(20, 20);
  assert.equal(readDrag().mapOver, true);
  up(200, 200);
  assert.deepEqual(drops, []);
  assert.deepEqual(folderDrops, []);
  assert.equal(readDrag(), null);
});

test('Escape cancels a map drag and a later release cannot drop', () => {
  const drops = [];
  press(baseStart({ map: { over: () => true, drop: (x, y) => drops.push([x, y]) } }));
  move(20, 20);
  const event = fire(windowMock, 'keydown', {
    key: 'Escape', altKey: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.propagationStopped = true; },
  });
  assert.equal(event.defaultPrevented, true);
  assert.equal(event.propagationStopped, true);
  assert.equal(readDrag(), null);
  up(20, 20);
  assert.deepEqual(drops, []);
});

test('map drags omit OS handoff even when paths are supplied', () => {
  let pathReads = 0;
  const start = baseStart({
    paths: () => { pathReads++; return ['/photos/a.ORF']; },
    map: { over: () => true, drop: () => {} },
  });
  press(start);
  move(20, 20);
  fire(documentMock, 'pointerleave', { pointerId: 1, relatedTarget: null });
  assert.equal(pathReads, 0);
  assert.equal(commandCalls.length, 0);
  assert.equal(draggingOut(['/photos/a.ORF']), false);
  assert.equal(readDrag(), null);

  press(start);
  move(20, 20);
  move(-1, 20);
  assert.equal(pathReads, 0);
  assert.equal(commandCalls.length, 0);
  assert.equal(readDrag(), null);
});

test('folder drops are unchanged when map is absent', () => {
  const row = new Element('div');
  row.dataset.folderPath = '/dest';
  documentMock.elementFromPoint = () => row;
  const drops = [];
  press(baseStart({ drop: (...args) => drops.push(args) }));
  move(20, 20);
  assert.equal(readDrag().mapOver, false);
  assert.equal(readDrag().mapActive, false);
  assert.equal(readDrag().over, '/dest');
  up(20, 20, { altKey: true });
  assert.deepEqual(drops, [['/dest', true]]);
});

test('set drops are unchanged when map is absent', () => {
  const zone = new Element('div');
  zone.dataset.dropSet = 'alpha';
  documentMock.elementFromPoint = () => zone;
  const zones = [], drops = [];
  press(baseStart({ zone: (value) => zones.push(value), drop: (...args) => drops.push(args) }));
  move(20, 20);
  assert.equal(readDrag().over, 'set:alpha');
  assert.equal(readDrag().mapOver, false);
  assert.equal(readDrag().mapActive, false);
  up(20, 20);
  assert.deepEqual(zones, ['alpha']);
  assert.deepEqual(drops, []);
});

test('App snapshots drag targets and the scene rejects overlays and unbounded cluster reads', () => {
  const app = readFileSync(new URL('../app/src/App.tsx', import.meta.url), 'utf8');
  const scene = readFileSync(new URL('../app/src/tripScene.ts', import.meta.url), 'utf8');
  const panel = readFileSync(new URL('../app/src/MapPanel.tsx', import.meta.url), 'utf8');
  assert.match(app, /const targets = geotagTargets\(photo, imagesRef\.current, selectionRef\.current\);/);
  assert.ok(app.includes('stageGeotagTargets(point.coordinates, targets, point)'));
  assert.ok(!app.includes('if (point) stageGeotagPoint(point, photo);'));
  assert.ok(scene.includes('document.elementFromPoint(clientX, clientY)'));
  assert.ok(scene.includes('hit !== canvas && !canvas.contains(hit)'));
  assert.ok(scene.includes('const pageSize = 256'));
  assert.ok(scene.includes('getClusterExpansionZoom(clusterId)'));
  assert.ok(panel.includes('photoDrag?.mapActive'), 'only map drags suspend and annotate the map');
  const draftEffect = panel.slice(panel.indexOf('s.setGeotag(mode === "geotag")'), panel.indexOf('// Drag suspension is not a scene-data change.'));
  assert.ok(!draftEffect.includes('mapDragging'), 'drag completion cannot reapply drafts and cancel its own drop');
  assert.match(panel, /s\.setDragSuspended\(mapDragging && mode === "geotag"\);\s*\}, \[mapDragging, mode, state\]\);/);
  assert.ok(app.includes('onRefine={() => mapRefineReader.current?.()}'));
  assert.match(app, /pickPhoto\(photo, event, \w*[mM]apTargetPhotos, stripPickAnchor\)/);
});

test('the scene shares one Geotag dispatcher and the panel exposes the drop reader, keyboard choices and busy guard', () => {
  const scene = readFileSync(new URL('../app/src/tripScene.ts', import.meta.url), 'utf8');
  const panel = readFileSync(new URL('../app/src/MapPanel.tsx', import.meta.url), 'utf8');
  // one dispatcher serves both the click handler and the photo-drop reader
  assert.ok(scene.includes('async geotagTargetAt(clientX: number, clientY: number)'));
  assert.ok(scene.includes('geotagOver(clientX: number, clientY: number): boolean'));
  assert.ok(scene.includes('async geotagDrop(clientX: number, clientY: number)'));
  assert.match(scene, /this\.geotagTargetAt\(e\.originalEvent\.clientX, e\.originalEvent\.clientY\)/);
  // the optional drop reader prop; pointReader stays compatible
  assert.ok(panel.includes('dropReader?: MapDropReader'));
  assert.ok(panel.includes('over(x: number, y: number): boolean; drop(x: number, y: number): Promise<MapGeotagPoint | null>'));
  assert.ok(panel.includes('pointReader: MapPointReader'));
  // keyboard saved-place choices come from located-photo coordinates, not stop aggregates
  assert.ok(panel.includes('export function geotagSavedPlaces'));
  assert.ok(panel.includes('geotagSavedPlaces(located)'));
  assert.ok(!panel.includes('{stops.map((stop, i) => <button type="button" className="geotag-map-choice"'));
  // a busy Geotag refuses mode changes and draft discards, in changeMode and in the leave dialog
  assert.ok(panel.includes('geotagBusy?: boolean'));
  assert.ok(panel.includes('onGeotagBusy?: () => void'));
  assert.equal(panel.split('if (geotagBusy) { onGeotagBusy?.(); return; }').length - 1, 2);
});
