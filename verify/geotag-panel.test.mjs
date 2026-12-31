// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for GeotagPanel.tsx: the pure per-row decision helpers
// (retained Undo actions, reviewable draft rows, the outcome-first strip row
// model) and the mounted panel over the real geotag store — the explicit
// Review dialog flow, retained Undo per-target actions, stale-epoch guards,
// and the strip's outcome-first badges and busy guards. Runs on plain Node
// with rolldown transforming the TSX (verify/load-app-ts.mjs); react, i18n,
// library.ts and the Tauri bridge are stubbed, and t() returns its key so
// assertions name the exact translation keys the panel uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
globalThis.HTMLElement ??= class HTMLElement {};
globalThis.requestAnimationFrame ??= () => 1;
globalThis.cancelAnimationFrame ??= () => {};
globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};
globalThis.document ??= {
  body: { nodeType: 1 },
  activeElement: null,
  documentElement: { lang: '', dir: '' },
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
  removeEventListener: () => {},
};
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

// --- the react stub: slot-based hooks, as verify/catalog-pack-dialogs.test.mjs //
let activeSlots = null, cursor = 0, rerender = null, pendingEffects = [];
function sameDeps(a, b) { return a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i])); }
function state(init) {
  const slots = activeSlots, idx = cursor++;
  if (!(idx in slots)) slots[idx] = typeof init === 'function' ? init() : init;
  return [slots[idx], (v) => {
    const next = typeof v === 'function' ? v(slots[idx]) : v;
    if (!Object.is(next, slots[idx])) { slots[idx] = next; if (rerender) rerender(); }
  }];
}
function ref(init) { const slots = activeSlots, idx = cursor++; if (!(idx in slots)) slots[idx] = { current: init }; return slots[idx]; }
const reactStub = {
  useState: state,
  useRef: ref,
  useCallback: (f, deps) => {
    const slots = activeSlots, idx = cursor++, prev = slots[idx];
    if (!prev || !deps || !sameDeps(prev.deps, deps)) {
      const rec = { deps, value: f };
      slots[idx] = rec;
      return f;
    }
    return prev.value;
  },
  useMemo: (f, deps) => {
    const slots = activeSlots, idx = cursor++, prev = slots[idx];
    if (!prev || !deps || !sameDeps(prev.deps, deps)) {
      const rec = { deps, value: f() };
      slots[idx] = rec;
      return rec.value;
    }
    return prev.value;
  },
  useId: () => 'stub-id',
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  useEffect: (fn, deps) => {
    const slots = activeSlots, idx = cursor++, prev = slots[idx];
    if (!prev || !deps || !sameDeps(prev.deps, deps)) {
      pendingEffects.push(() => {
        prev?.clean?.();
        const rec = { deps, clean: undefined };
        slots[idx] = rec;
        rec.clean = fn();
      });
    }
  },
  useLayoutEffect: (fn, deps) => reactStub.useEffect(fn, deps),
  Fragment: Symbol.for('react.fragment'),
};

await import('./load-app-ts.mjs');

const libraryShim = `export const LABEL_COLORS = ["#e5484d", "#f5c518", "#46a758", "#3e7bfa", "#9b5de5"];
export const isPicked = (photo) => photo.keywords?.includes("Pick") ?? false;
const VIDEO_EXTENSIONS = new Set(["mov", "mp4", "m4v", "mts", "m2ts", "avi", "webm", "mkv"]);
export const isVideo = (item) => item.media_kind
  ? item.media_kind === "video"
  : VIDEO_EXTENSIONS.has(item.filename.match(/\\.([^.]+)$/)?.[1].toLowerCase() ?? "");`;

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === 'react-dom') return { url: 'stub:react-dom', shortCircuit: true };
    if (spec.endsWith('.css')) return { url: 'stub:css', shortCircuit: true };
    if (spec === './i18n' && ctx.parentURL?.includes('/app/src/')) return { url: 'stub:i18n', shortCircuit: true };
    if (spec === './library' && ctx.parentURL?.includes('/app/src/')) {
      return { url: 'data:text/javascript,' + encodeURIComponent(libraryShim), shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=async()=>({});export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    // PhotoTile's icons: lucide's own module needs React itself
    if (spec === './icons' || spec === './VideoMedia') return { url: 'data:text/javascript,export const EditedIcon=()=>null;export const VideoBadge=()=>null;', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') return { format: 'module', shortCircuit: true, source: 'export const { useState, useRef, useCallback, useMemo, useId, useSyncExternalStore, useEffect, useLayoutEffect, Fragment } = globalThis.__react;' };
    if (url === 'stub:jsx') return { format: 'module', shortCircuit: true, source: 'export const Fragment = Symbol.for("react.fragment"); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;' };
    if (url === 'stub:react-dom') return { format: 'module', shortCircuit: true, source: 'export const createPortal = (el) => el;' };
    if (url === 'stub:css') return { format: 'module', shortCircuit: true, source: 'export default {};' };
    if (url === 'stub:i18n') return { format: 'module', shortCircuit: true, source: 'export const t = (key, params) => { (globalThis.__tCalls ??= []).push([key, params]); return key; }; export const formatNumber = (n) => String(n);' };
    return next(url, ctx);
  },
});
globalThis.__react = reactStub;

const panel = await import('../app/src/GeotagPanel.tsx');
const {
  GeotagPanel, GeotagTargetStrip, geotagDraftCanReread, geotagUndoRowActions, geotagReviewableTargets, geotagStripRowModel,
  geotagPanelRows, groupGeotagPanelRows, summarizeGeotagAttempts, geotagRowOffsets, geotagListWindow,
  geotagRowAnchorDelta, GEOTAG_ROW_ESTIMATE, GEOTAG_ROW_OVERSCAN,
  geotagScrollMaximum, geotagRowRevealOffset, geotagRectVisible, geotagRevealDelta, geotagCanFocus,
  geotagStripScrollOffset, geotagFocusScrollerOutside,
} = panel;
const store = await import('../app/src/geotagStore.ts');
const {
  geotagTargetKey, indexGeotagPhotos, geotagTargetPhoto, geotagTargetEligibility, geotagTargetProposal,
  ordinaryAttempt, reviewedAttempt,
} = await import('../app/src/geotagModel.ts');

// translation calls with their params, so counts are asserted as operations,
// not as rendered text: t() itself returns only the key
const tCalls = (key) => (globalThis.__tCalls ?? []).filter(([k]) => k === key).map(([, params]) => params);

// --- the deep-render helpers, as verify/catalog-pack-dialogs.test.mjs ---------
function expand(node, storeMap, path = 'root') {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((c, i) => expand(c, storeMap, `${path}[${c?.key ?? i}]`));
  if (typeof node.type === 'function') {
    const k = `${path}:${node.type.name}:${node.key ?? ''}`;
    if (!storeMap.has(k)) storeMap.set(k, []);
    const prevSlots = activeSlots, prevCursor = cursor;
    activeSlots = storeMap.get(k);
    cursor = 0;
    const out = node.type(node.props);
    activeSlots = prevSlots;
    cursor = prevCursor;
    return expand(out, storeMap, k);
  }
  if (node.props?.children !== undefined) {
    return { ...node, props: { ...node.props, children: expand(node.props.children, storeMap, path) } };
  }
  return node;
}
function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { for (const c of node) walk(c, visit); return; }
  visit(node);
  if (node.props?.children !== undefined) walk(node.props.children, visit);
}
function findAll(tree, pred) { const out = []; walk(tree, (n) => { if (pred(n)) out.push(n); }); return out; }
function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.props?.children);
}
function mount(Comp, initialProps) {
  const storeMap = new Map();
  let props = initialProps, tree = null;
  const render = () => {
    pendingEffects = [];
    tree = expand({ type: Comp, props, key: null }, storeMap);
    const effs = pendingEffects;
    pendingEffects = [];
    for (const run of effs) run();
    return tree;
  };
  rerender = render;
  render();
  return {
    get tree() { return tree; },
    rerender: () => render(),
    setProps: (next) => { props = next; render(); },
    unmount() { for (const s of storeMap.values()) for (const slot of s) slot?.clean?.(); rerender = null; },
  };
}

// --- fixtures ------------------------------------------------------------------
const PROPOSED = { latitude: 38.7121, longitude: -9.1301 };
const photo = (imgid, name, extra = {}) => ({
  imgid, path: `/photos/${name}`, version: 0, filename: name, location: null, ...extra,
});
const draftTarget = (key, outcome) => ({
  path: `/photos/${key}`, version: 0, epoch: 7, imgid: 1, before: { known: false },
  expected: { known: true, value: null }, outcome,
});
const undoTarget = (name, outcome, epoch = 7) => ({
  path: `/photos/${name}`, version: 0, epoch, imgid: 1,
  before: { latitude: 1, longitude: 2, elevation: 30 }, after: { ...PROPOSED, elevation: null }, outcome,
});

function resetGeotag() {
  store.reviewGeotagGroup(null);
  store.dismissGeotagRun();
  store.clearGeotagDraft();
  store.beginGeotagRun('apply'); // an empty apply run clears the Undo entry
  store.dismissGeotagRun();
  assert.deepEqual(store.geotagState(), { draft: null, run: null, undo: null });
}

// --- pure helper: retained Undo row actions ------------------------------------
test('retained Undo rows: unknown re-reads only, stale epoch re-reads only, conflict reviews then retries', () => {
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'pending' }), 7), []);
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'undone' }), 7), []);
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'unknown', reason: 'reply-lost' }), 7), ['reread']);
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'unknown', reason: 'reply-lost' }), 8), ['reread']);
  // a stale epoch never retries, whatever the retained outcome
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'failed', reason: 'write-failed' }, 6), 7), ['reread']);
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'conflicted', current: null, reviewed: true }, 6), 7), ['reread']);
  // current-epoch outcomes retry explicitly, one row at a time
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'failed', reason: 'write-failed' }), 7), ['retry']);
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'not-attempted', reason: 'stopped' }), 7), ['retry']);
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'unchanged' }), 7), ['retry']);
  // a conflict offers Review and Re-read, and Retry only after the review
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'conflicted', current: null, reviewed: false }), 7), ['review', 'reread']);
  assert.deepEqual(geotagUndoRowActions(undoTarget('a.jpg', { status: 'conflicted', current: null, reviewed: true }), 7), ['reread', 'retry']);
});

test('reviewable draft rows: unreviewed failures and conflicts with a current value only', () => {
  const rows = [
    { target: draftTarget('a.jpg', { status: 'failed', reason: 'write-failed', reviewed: false }) },
    { target: draftTarget('b.jpg', { status: 'failed', reason: 'write-failed', reviewed: true }) },
    { target: draftTarget('c.jpg', { status: 'conflicted', current: null, reviewed: false }) },
    { target: draftTarget('d.jpg', { status: 'conflicted', reviewed: false }) }, // no current value: cannot move the baseline
    { target: draftTarget('e.jpg', { status: 'conflicted', current: { latitude: 1, longitude: 2 }, reviewed: true }) },
    { target: draftTarget('f.jpg', { status: 'unknown', reason: 'reply-lost' }) },
    { target: draftTarget('g.jpg', { status: 'pending' }) },
    { target: draftTarget('h.jpg', { status: 'skipped', category: 'located' }) },
    { target: draftTarget('i.jpg', { status: 'not-attempted', reason: 'stopped' }) },
  ];
  assert.deepEqual(geotagReviewableTargets(rows).map((target) => target.path),
    ['/photos/a.jpg', '/photos/c.jpg']);
});

test('draft Re-read covers every stale epoch and current unknown/conflict rows only', () => {
  for (const outcome of [
    { status: 'pending' },
    { status: 'failed', reason: 'write-failed', reviewed: false },
    { status: 'skipped', category: 'located' },
    { status: 'not-attempted', reason: 'stopped' },
  ]) {
    assert.equal(geotagDraftCanReread(draftTarget('a.jpg', outcome), 7), false);
    assert.equal(geotagDraftCanReread({ ...draftTarget('a.jpg', outcome), epoch: 6 }, 7), true,
      'every stale outcome can be revalidated manually');
  }
  assert.equal(geotagDraftCanReread(draftTarget('a.jpg', { status: 'unknown', reason: 'reply-lost' }), 7), true);
  assert.equal(geotagDraftCanReread(draftTarget('a.jpg', { status: 'conflicted', current: null, reviewed: false }), 7), true);
});

test('permanent remote and video rows lose Re-read while index-only stays recoverable', () => {
  const video = photo(-(2 ** 41) - 1, 'clip.mov');
  const remote = photo(-2, 'remote.jpg');
  const offline = photo(3, 'offline.jpg', { indexOnly: true });
  const stale = (name, outcome) => ({ ...draftTarget(name, outcome), epoch: 6 });
  assert.equal(geotagDraftCanReread(stale('clip.mov', { status: 'skipped', category: 'video' }), 7), false,
    'a recorded mounted-video skip is permanent even without a current row');
  assert.equal(geotagDraftCanReread(stale('remote.jpg', { status: 'skipped', category: 'remote' }), 7), false);
  assert.equal(geotagDraftCanReread(stale('a.jpg', { status: 'pending' }), 7, video), false);
  assert.equal(geotagDraftCanReread(stale('a.jpg', { status: 'pending' }), 7, remote), false);
  assert.equal(geotagDraftCanReread(stale('offline.jpg', { status: 'pending' }), 7, offline), true,
    'index-only can be a temporary offline row');
  assert.equal(geotagDraftCanReread(stale('missing.jpg', { status: 'skipped', category: 'index-only' }), 7), true,
    'an online missing row keeps the read/error path');
  assert.deepEqual(geotagUndoRowActions(undoTarget('clip.mov', { status: 'failed', reason: 'write-failed' }, 6), 7, video), []);
  assert.deepEqual(geotagUndoRowActions(undoTarget('offline.jpg', { status: 'failed', reason: 'write-failed' }, 6), 7, offline), ['reread']);
  assert.deepEqual(geotagUndoRowActions(undoTarget('remote.jpg', { status: 'unknown', reason: 'reply-lost' }), 7, remote), []);
});

// --- pure helper: the outcome-first strip row model -----------------------------
test('strip rows with a draft target never fall through to the Draft badge', () => {
  const base = { photo: photo(1, 'a.jpg'), group: { id: 1, proposed: PROPOSED }, eligibility: 'eligible', undoTarget: undefined, epoch: 7 };
  const failed = geotagStripRowModel({ ...base, target: draftTarget('a.jpg', { status: 'failed', reason: 'write-failed', reviewed: false }) });
  assert.equal(failed.badge, 'failed');
  assert.equal(failed.cellClass, ' outcome-failed');
  assert.deepEqual(failed.status, { kind: 'reason', reason: 'write-failed' });
  assert.equal(failed.place, null);
  const conflicted = geotagStripRowModel({ ...base, target: draftTarget('a.jpg', { status: 'conflicted', current: null, reviewed: false }) });
  assert.equal(conflicted.badge, 'conflicted');
  assert.deepEqual(conflicted.status, { kind: 'current', current: null });
  const unknown = geotagStripRowModel({ ...base, target: draftTarget('a.jpg', { status: 'unknown', reason: 'reply-lost' }) });
  assert.equal(unknown.badge, 'unknown');
  const notAttempted = geotagStripRowModel({ ...base, target: draftTarget('a.jpg', { status: 'not-attempted', reason: 'stopped' }) });
  assert.equal(notAttempted.badge, 'not-attempted');
  assert.deepEqual(notAttempted.status, { kind: 'not-attempted', reason: 'stopped' });
  const skipped = geotagStripRowModel({ ...base, target: draftTarget('a.jpg', { status: 'skipped', category: 'located' }) });
  assert.equal(skipped.badge, 'skipped');
  assert.deepEqual(skipped.status, { kind: 'eligibility', eligibility: 'located' });
  // only a pending draft shows the Draft badge and its place line
  const pending = geotagStripRowModel({ ...base, target: draftTarget('a.jpg', { status: 'pending' }) });
  assert.equal(pending.badge, 'draft');
  assert.equal(pending.place, base.group);
  assert.deepEqual(pending.status, { kind: 'eligibility', eligibility: 'eligible' });
});

test('strip rows with no draft target show retained Undo outcomes, then Saved or Skip', () => {
  const base = { target: undefined, group: null, eligibility: null, epoch: 7 };
  const undoFailed = geotagStripRowModel({ ...base, photo: photo(1, 'a.jpg', { location: { ...PROPOSED } }), undoTarget: undoTarget('a.jpg', { status: 'failed', reason: 'write-failed' }) });
  assert.equal(undoFailed.badge, 'failed');
  assert.equal(undoFailed.undo, true);
  const undoConflicted = geotagStripRowModel({ ...base, photo: photo(1, 'a.jpg'), undoTarget: undoTarget('a.jpg', { status: 'conflicted', current: null, reviewed: false }) });
  assert.equal(undoConflicted.badge, 'conflicted');
  assert.equal(undoConflicted.undo, true);
  const undoUnknown = geotagStripRowModel({ ...base, photo: photo(1, 'a.jpg'), undoTarget: undoTarget('a.jpg', { status: 'unknown', reason: 'reply-lost' }) });
  assert.equal(undoUnknown.badge, 'unknown');
  assert.equal(undoUnknown.undo, true);
  const undoNotAttempted = geotagStripRowModel({ ...base, photo: photo(1, 'a.jpg'), undoTarget: undoTarget('a.jpg', { status: 'not-attempted', reason: 'stopped' }) });
  assert.equal(undoNotAttempted.badge, 'not-attempted');
  assert.equal(undoNotAttempted.undo, true);
  const undoUnchanged = geotagStripRowModel({ ...base, photo: photo(1, 'a.jpg'), undoTarget: undoTarget('a.jpg', { status: 'unchanged' }) });
  assert.equal(undoUnchanged.badge, 'unchanged');
  assert.equal(undoUnchanged.undo, true);
  const stalePending = geotagStripRowModel({ ...base, photo: photo(1, 'a.jpg', { location: { ...PROPOSED } }),
    undoTarget: undoTarget('a.jpg', { status: 'pending' }, 6) });
  assert.equal(stalePending.badge, 'unknown');
  assert.equal(stalePending.undo, true);
  assert.deepEqual(stalePending.status, { kind: 'stale' });
  const currentPending = geotagStripRowModel({ ...base, photo: photo(1, 'a.jpg', { location: { ...PROPOSED } }),
    undoTarget: undoTarget('a.jpg', { status: 'pending' }, 7) });
  assert.equal(currentPending.badge, 'saved', 'a current pending Undo remains with the main action, not a retained badge');
  assert.equal(currentPending.undo, false);
  // a draft outcome wins over a retained Undo outcome for the same photo
  const both = geotagStripRowModel({ ...base, photo: photo(1, 'a.jpg'), target: draftTarget('a.jpg', { status: 'pending' }), group: { id: 1, proposed: PROPOSED }, eligibility: 'eligible', undoTarget: undoTarget('a.jpg', { status: 'failed', reason: 'write-failed' }) });
  assert.equal(both.badge, 'draft');
  assert.equal(both.undo, false);
  // no draft and no retained Undo outcome: the photo's own state
  const saved = geotagStripRowModel({ ...base, photo: photo(1, 'a.jpg', { location: { latitude: 1, longitude: 2 } }), undoTarget: undefined });
  assert.equal(saved.badge, 'saved');
  assert.equal(saved.cellClass, ' saved');
  const remote = geotagStripRowModel({ ...base, photo: photo(-1, 'b.jpg', { location: { latitude: 1, longitude: 2 } }), undoTarget: undefined });
  assert.equal(remote.badge, 'skip');
  assert.deepEqual(remote.status, { kind: 'eligibility', eligibility: 'remote' });
  const video = geotagStripRowModel({ ...base, photo: photo(2, 'c.mov'), undoTarget: undefined });
  assert.equal(video.badge, 'skip');
  assert.deepEqual(video.status, { kind: 'eligibility', eligibility: 'video' });
  const indexOnly = geotagStripRowModel({ ...base, photo: photo(3, 'd.jpg', { indexOnly: true }), undoTarget: undefined });
  assert.equal(indexOnly.badge, 'skip');
  assert.deepEqual(indexOnly.status, { kind: 'eligibility', eligibility: 'index-only' });
  const plain = geotagStripRowModel({ ...base, photo: photo(4, 'e.jpg'), undoTarget: undefined });
  assert.equal(plain.badge, null);
  assert.equal(plain.status, null);
});

// --- the mounted panel over the real store --------------------------------------
function panelProps(photos, spies, epoch = 7) {
  return {
    photos, view: photos, selection: new Set(photos.map((p) => p.imgid)), companions: new Map(),
    busy: false, epoch,
    onStage() {}, onApply(mode) { spies.apply.push(mode); }, onStop() {},
    onUndo(selection) { spies.undo.push(selection); }, onReread(target) { spies.reread.push(geotagTargetKey(target)); },
  };
}
const buttons = (tree) => findAll(tree, (n) => n.type === 'button');
const buttonTexts = (tree) => buttons(tree).map(textOf);

test('a failed draft row opens the explicit Review dialog, which marks the group reviewed and leaves Retry to the user', () => {
  resetGeotag();
  const photos = [photo(1, 'a.jpg'), photo(2, 'b.jpg'), photo(3, 'c.jpg')];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const runId = store.beginGeotagRun('apply');
  const [keyA, keyB] = photos.map((p) => geotagTargetKey(p));
  store.recordGeotagOutcome(keyA, { status: 'failed', reason: 'write-failed' }, runId);
  store.recordGeotagOutcome(keyB, { status: 'unknown', reason: 'reply-lost' }, runId);
  store.finishGeotagRun(runId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    // the failed row offers Review, not an inline reviewed mark; unknown offers Re-read only
    const reviewButtons = buttons(m.tree).filter((b) => textOf(b) === 'geotag.review');
    assert.equal(reviewButtons.length, 1, 'one unreviewed failure offers Review');
    const rereadButtons = buttons(m.tree).filter((b) => textOf(b) === 'geotag.reread');
    assert.equal(rereadButtons.length, 1, 'the unknown row offers Re-read');
    assert.ok(!buttonTexts(m.tree).some((text) => text === 'geotag.retry'), 'nothing reviewed yet, so no Retry');
    assert.ok(!textOf(m.tree).includes('geotag.reviewed'), 'nothing is marked reviewed inline');

    // Review opens the group dialog with old/current/proposed columns and the explicit action
    reviewButtons[0].props.onClick();
    m.rerender();
    const dialog = findAll(m.tree, (n) => n.props?.className?.includes('geotag-review-dialog'))[0];
    assert.ok(dialog, 'the Review dialog opens');
    const dialogText = textOf(dialog);
    assert.ok(dialogText.includes('geotag.oldValue') && dialogText.includes('geotag.currentValue') && dialogText.includes('geotag.proposedValue'));
    const mark = buttons(dialog).find((b) => textOf(b) === 'geotag.markReviewed');
    assert.ok(mark, 'the dialog has the explicit review action');
    assert.equal(store.geotagState().draft.targets.find((t) => geotagTargetKey(t) === keyA).outcome.reviewed, false,
      'opening the dialog does not mark anything reviewed');

    // the explicit action marks the group's failed row reviewed, then closes
    mark.props.onClick();
    m.rerender();
    assert.equal(store.geotagState().draft.targets.find((t) => geotagTargetKey(t) === keyA).outcome.reviewed, true);
    assert.equal(findAll(m.tree, (n) => n.props?.className?.includes('geotag-review-dialog')).length, 0, 'the dialog closes');
    assert.ok(textOf(m.tree).includes('geotag.reviewed'), 'the row shows its reviewed mark');

    // only now does Retry appear, and it sends the reviewed Retry mode
    const retry = buttons(m.tree).find((b) => textOf(b) === 'geotag.retry');
    assert.ok(retry, 'Retry appears after the review');
    retry.props.onClick();
    assert.deepEqual(spies.apply, ['retry']);
    assert.deepEqual(spies.reread, [], 'no implicit re-read');
  } finally { m.unmount(); }
});

test('stale drafts and current conflicts offer manual Re-read without an implicit Retry', () => {
  resetGeotag();
  const photos = [photo(1, 'a.jpg'), photo(2, 'b.jpg')];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const runId = store.beginGeotagRun('apply');
  const [keyA, keyB] = photos.map((p) => geotagTargetKey(p));
  store.recordGeotagOutcome(keyA, { status: 'conflicted', current: { latitude: 9, longitude: 9 } }, runId);
  store.recordGeotagOutcome(keyB, { status: 'failed', reason: 'write-failed' }, runId);
  store.finishGeotagRun(runId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies, 7));
  try {
    const rows = () => findAll(m.tree, (n) => n.type === 'li' && n.props?.className === 'geotag-target');
    assert.deepEqual(buttons(rows()[0]).map(textOf), ['geotag.review', 'geotag.reread'],
      'a current conflict offers Review and Re-read');
    assert.deepEqual(buttons(rows()[1]).map(textOf), ['geotag.review'],
      'a current failure has no App revalidation path');
    buttons(rows()[0]).find((b) => textOf(b) === 'geotag.reread').props.onClick();
    assert.deepEqual(spies.reread, [keyA]);

    m.setProps(panelProps(photos, spies, 8));
    assert.deepEqual(buttons(rows()[1]).map(textOf), ['geotag.review', 'geotag.reread'],
      'a stale failure can be re-read before any Retry');
    assert.ok(textOf(rows()[1]).includes('geotag.staleEpoch'));
    assert.ok(!buttonTexts(m.tree).some((text) => text === 'geotag.retry'), 'nothing is reviewed, so no Retry');
    buttons(rows()[1]).find((b) => textOf(b) === 'geotag.reread').props.onClick();
    assert.deepEqual(spies.reread, [keyA, keyB]);
    assert.deepEqual(spies.apply, [], 'Re-read never starts Apply or Retry');
  } finally { m.unmount(); }
});

test('retained Undo outcomes render per-target actions; the main Undo covers pending targets only', () => {
  resetGeotag();
  const photos = [photo(1, 'a.jpg'), photo(2, 'b.jpg'), photo(3, 'c.jpg'), photo(4, 'd.jpg')];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const applyId = store.beginGeotagRun('apply');
  for (const p of photos) {
    store.recordGeotagOutcome(geotagTargetKey(p), {
      status: 'applied', before: { latitude: 1, longitude: 2, elevation: 30 }, after: { ...PROPOSED, elevation: null },
    }, applyId);
  }
  store.finishGeotagRun(applyId);
  assert.equal(store.geotagState().undo.targets.length, 4);

  // an Undo run retains one failed, one conflicted, one unknown; one stays pending
  const keys = photos.map((p) => geotagTargetKey(p));
  const undoId = store.beginGeotagRun('undo', keys.slice(0, 3));
  store.recordGeotagUndoOutcome(keys[0], { status: 'failed', reason: 'write-failed' }, undoId);
  store.recordGeotagUndoOutcome(keys[1], { status: 'conflicted', current: { latitude: 9, longitude: 9, elevation: null } }, undoId);
  store.recordGeotagUndoOutcome(keys[2], { status: 'unknown', reason: 'reply-lost' }, undoId);
  store.finishGeotagRun(undoId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    const undoList = findAll(m.tree, (n) => n.props?.className === 'geotag-targets geotag-undo-targets')[0];
    assert.ok(undoList, 'the retained Undo list renders');
    const rows = findAll(undoList, (n) => n.type === 'li');
    assert.equal(rows.length, 3, 'every retained outcome is visible');
    const rowButtons = rows.map((row) => buttons(row).map(textOf));
    assert.deepEqual(rowButtons[0], ['geotag.retryUndo'], 'a current-epoch failure retries explicitly');
    assert.deepEqual(rowButtons[1], ['geotag.review', 'geotag.reread'], 'a conflict reviews and re-reads, no Retry yet');
    assert.deepEqual(rowButtons[2], ['geotag.reread'], 'unknown re-reads only, never Retry');

    // the main Undo button counts the one still-pending target and sends no selection
    const undo = buttons(m.tree).find((b) => textOf(b) === 'geotag.undo');
    assert.ok(undo, 'the main Undo button shows the pending count');
    undo.props.onClick();
    assert.deepEqual(spies.undo, [undefined], 'main Undo sends no selection');

    // the per-row Retry sends exactly that row's key
    buttons(rows[0]).find((b) => textOf(b) === 'geotag.retryUndo').props.onClick();
    assert.deepEqual(spies.undo, [undefined, [keys[0]]]);

    // reviewing the Undo conflict shows current and the full location to restore
    buttons(rows[1]).find((b) => textOf(b) === 'geotag.review').props.onClick();
    m.rerender();
    const dialog = findAll(m.tree, (n) => n.props?.className?.includes('geotag-review-dialog'))[0];
    assert.ok(dialog, 'the Undo conflict dialog opens');
    const dialogText = textOf(dialog);
    assert.ok(dialogText.includes('geotag.reviewUndoTitle'));
    assert.ok(dialogText.includes('geotag.currentValue') && dialogText.includes('geotag.restoreValue'));
    assert.ok(dialogText.includes('geotag.elevationValue'), 'the restore value keeps its elevation');
    buttons(dialog).find((b) => textOf(b) === 'geotag.markReviewed').props.onClick();
    m.rerender();
    const conflicted = store.geotagState().undo.targets.find((t) => geotagTargetKey(t) === keys[1]);
    assert.equal(conflicted.outcome.reviewed, true, 'the review moved the conflict baseline');
    // after the review the row offers its explicit Retry
    const updatedRows = findAll(findAll(m.tree, (n) => n.props?.className === 'geotag-targets geotag-undo-targets')[0], (n) => n.type === 'li');
    assert.deepEqual(buttons(updatedRows[1]).map(textOf), ['geotag.reread', 'geotag.retryUndo']);
    buttons(updatedRows[1]).find((b) => textOf(b) === 'geotag.retryUndo').props.onClick();
    assert.deepEqual(spies.undo.at(-1), [keys[1]]);
  } finally { m.unmount(); }
});

test('a stale engine epoch leaves retained Undo rows with Re-read only', () => {
  resetGeotag();
  const photos = [photo(1, 'a.jpg')];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const applyId = store.beginGeotagRun('apply');
  const key = geotagTargetKey(photos[0]);
  store.recordGeotagOutcome(key, { status: 'applied', before: null, after: { ...PROPOSED, elevation: null } }, applyId);
  store.finishGeotagRun(applyId);
  const undoId = store.beginGeotagRun('undo', [key]);
  store.recordGeotagUndoOutcome(key, { status: 'failed', reason: 'write-failed' }, undoId);
  store.finishGeotagRun(undoId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies, 8)); // the engine restarted: epoch 8
  try {
    const undoList = findAll(m.tree, (n) => n.props?.className === 'geotag-targets geotag-undo-targets')[0];
    const rows = findAll(undoList, (n) => n.type === 'li');
    assert.equal(rows.length, 1);
    assert.deepEqual(buttons(rows[0]).map(textOf), ['geotag.reread'], 'a stale snapshot never offers Retry');
    assert.ok(textOf(rows[0]).includes('geotag.staleEpoch'), 'the row says why');
    buttons(rows[0])[0].props.onClick();
    assert.deepEqual(spies.reread, [key]);
    assert.deepEqual(spies.undo, [], 'no implicit Undo run');
  } finally { m.unmount(); }
});

test('the strip renders outcome-first badges, data-strip-index cells, and guards actions while busy', () => {
  resetGeotag();
  const photos = [
    photo(1, 'saved.jpg', { location: { latitude: 1, longitude: 2 } }),
    photo(-2, 'remote.jpg', { location: { latitude: 1, longitude: 2 } }),
    photo(3, 'clip.mov'),
    photo(4, 'index.jpg', { indexOnly: true }),
    photo(5, 'plain.jpg'),
  ];
  const thumbs = { get: () => undefined, request() {}, watch: () => () => {} };
  const picks = [], presses = [];
  let needsOnly = false;
  const props = {
    photos, thumbs, selection: new Set([1]), epoch: 7, busy: false, needsOnly,
    onNeedsOnly(on) { needsOnly = on; }, onSelectAll() {},
    onPick(p) { picks.push(p.imgid); }, onPress(p) { presses.push(p.imgid); },
  };
  const m = mount(GeotagTargetStrip, props);
  try {
    const cells = findAll(m.tree, (n) => n.props?.['data-geotag-target'] !== undefined);
    assert.equal(cells.length, photos.length, 'every photo mounts at this width');
    assert.deepEqual(cells.map((c) => c.props['data-strip-index']), [0, 1, 2, 3, 4]);
    const badgeOf = (cell) => textOf(findAll(cell, (n) => n.props?.className === 'geotag-strip-badge')[0]);
    assert.equal(badgeOf(cells[0]), 'geotag.savedBadge', 'a saved local location gets the Saved badge');
    assert.equal(badgeOf(cells[1]), 'geotag.skipBadge', 'a remote photo gets Skip');
    assert.ok(textOf(cells[1]).includes('geotag.statusRemote'), 'Skip names its reason');
    assert.equal(badgeOf(cells[2]), 'geotag.skipBadge');
    assert.ok(textOf(cells[2]).includes('geotag.statusVideo'));
    assert.equal(badgeOf(cells[3]), 'geotag.skipBadge');
    assert.ok(textOf(cells[3]).includes('geotag.statusIndexOnly'));
    assert.equal(badgeOf(cells[4]), '', 'a plain local photo without a location has no badge');

    // each cell is the filmstrip's tile, and holds no button of its own
    assert.ok(cells.every((c) => /\bthumb\b/.test(c.props.className) && findAll(c, (n) => n.type === 'button').length === 1));
    assert.equal(textOf(findAll(cells[0], (n) => n.props?.className === 'thumb-name')[0]), 'saved');

    // the scroll region is labelled and focusable
    const region = findAll(m.tree, (n) => n.props?.className === 'geotag-target-strip-list')[0];
    assert.equal(region.props.tabIndex, 0);
    assert.equal(region.props.role, 'region');
    assert.equal(region.props['aria-label'], 'geotag.targetStrip');

    // selection and drag props stay exact while idle
    cells[4].props.onClick({});
    cells[4].props.onPointerDown({});
    assert.deepEqual(picks, [5]);
    assert.deepEqual(presses, [5]);
  } finally { m.unmount(); }

  // busy disables the head actions and guards pick and drag
  const busyProps = { ...props, busy: true };
  const busyMount = mount(GeotagTargetStrip, busyProps);
  try {
    const headButtons = findAll(busyMount.tree, (n) => n.props?.className?.includes('btn small'));
    assert.ok(headButtons.length >= 2 && headButtons.every((b) => b.props.disabled), 'strip actions disable while busy');
    const cell = findAll(busyMount.tree, (n) => n.props?.['data-geotag-target'] !== undefined)[4];
    cell.props.onClick({});
    cell.props.onPointerDown({});
    assert.deepEqual(picks, [5], 'a busy strip does not pick');
    assert.deepEqual(presses, [5], 'a busy strip does not drag');
  } finally { busyMount.unmount(); }
});

test('the strip shows retained Undo outcomes with their origin named', () => {
  resetGeotag();
  const photos = [photo(1, 'a.jpg', { location: { ...PROPOSED } })];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const applyId = store.beginGeotagRun('apply');
  const key = geotagTargetKey(photos[0]);
  store.recordGeotagOutcome(key, { status: 'applied', before: null, after: { ...PROPOSED, elevation: null } }, applyId);
  store.finishGeotagRun(applyId);
  const undoId = store.beginGeotagRun('undo', [key]);
  store.recordGeotagUndoOutcome(key, { status: 'conflicted', current: { latitude: 9, longitude: 9, elevation: null } }, undoId);
  store.finishGeotagRun(undoId);

  const thumbs = { get: () => undefined, request() {}, watch: () => () => {} };
  const m = mount(GeotagTargetStrip, {
    photos, thumbs, selection: new Set(), epoch: 7, busy: false, needsOnly: false,
    onNeedsOnly() {}, onSelectAll() {}, onPick() {}, onPress() {},
  });
  try {
    const cell = findAll(m.tree, (n) => n.props?.['data-geotag-target'] !== undefined)[0];
    const badge = textOf(findAll(cell, (n) => n.props?.className === 'geotag-strip-badge')[0]);
    assert.equal(badge, 'geotag.undoBadge: geotag.outcomeConflicted', 'the retained Undo outcome stays visible and names its origin');
    assert.ok(cell.props.className.includes('outcome-conflicted'));
  } finally { m.unmount(); }
});

// --- action-specific Apply/Retry summaries -------------------------------------
test('summarizeGeotagAttempts derives independent Apply and Retry summaries without double counting', () => {
  const row = (attempt, retryAttempt, eligibility) => ({ attempt, retryAttempt, eligibility });
  const rows = [
    row('write', 'blocked', 'eligible'),      // pending, no location: Apply writes
    row('write', 'blocked', 'replace'),       // pending, located, replace on: Apply writes and replaces
    row('skip', 'blocked', 'located'),        // pending, located, replace off: Apply skips
    row('unchanged', 'blocked', 'unchanged'), // pending at the proposal: Apply records unchanged
    row('blocked', 'write', 'replace'),       // reviewed conflict: Retry writes and replaces
    row('blocked', 'write', 'eligible'),      // reviewed failure, no location: Retry writes
    row('blocked', 'skip', 'located'),        // reviewed conflict, replace off: Retry skips
    row('blocked', 'unchanged', 'unchanged'), // reviewed conflict already at the proposal
    row('blocked', 'blocked', 'eligible'),    // unknown: neither action offers it
  ];
  const { apply, retry } = summarizeGeotagAttempts(rows);
  assert.deepEqual(apply, { actionable: 4, writes: 2, replacing: 1, locatedSkips: 1 });
  assert.deepEqual(retry, { actionable: 4, writes: 2, replacing: 1, locatedSkips: 1 });
  // the two attempt rules are mutually exclusive per row, so no target feeds both
  for (const r of rows) assert.ok(!(r.attempt !== 'blocked' && r.retryAttempt !== 'blocked'));
  assert.deepEqual(summarizeGeotagAttempts([]), {
    apply: { actionable: 0, writes: 0, replacing: 0, locatedSkips: 0 },
    retry: { actionable: 0, writes: 0, replacing: 0, locatedSkips: 0 },
  });
});

test('summarizeGeotagAttempts excludes stale target epochs from both offered actions', () => {
  const row = (epoch) => ({ target: { epoch }, attempt: 'write', retryAttempt: 'write', eligibility: 'replace' });
  const { apply, retry } = summarizeGeotagAttempts([row(7), row(8)], 8);
  assert.deepEqual(apply, { actionable: 1, writes: 1, replacing: 1, locatedSkips: 0 });
  assert.deepEqual(retry, { actionable: 1, writes: 1, replacing: 1, locatedSkips: 0 });
});

test('a settled run shows the reviewed Retry replacement count and warning, never replaceNone', () => {
  resetGeotag();
  const photos = [photo(1, 'a.jpg', { location: { latitude: 1, longitude: 2 } })];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  assert.equal(store.setGeotagReplaceExisting(true), true);
  const runId = store.beginGeotagRun('apply');
  const key = geotagTargetKey(photos[0]);
  store.recordGeotagOutcome(key, { status: 'conflicted', current: { latitude: 1, longitude: 2 } }, runId);
  store.finishGeotagRun(runId);
  assert.equal(store.reviewGeotagConflict(key, { latitude: 1, longitude: 2 }), true);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    globalThis.__tCalls = [];
    m.rerender();
    // the reviewed conflict has retryAttempt=write and eligibility=replace
    assert.equal(tCalls('geotag.apply').length, 0, 'the settled run hides ordinary Apply');
    assert.equal(tCalls('geotag.retry').at(-1)?.n, 1, 'Retry offers the one reviewed write');
    assert.deepEqual(tCalls('geotag.replaces').map((params) => params?.n), [1],
      'only the Retry button claims the replacement');
    assert.equal(tCalls('geotag.replaceWarning').at(-1)?.n, 1, 'the warning counts the Retry replacement');
    assert.equal(tCalls('geotag.replaceNone').length, 0, 'replaceNone never shows for the offered Retry');
    const retry = findAll(m.tree, (n) => n.props?.['data-geotag-retry'] !== undefined)[0];
    retry.props.onClick();
    assert.deepEqual(spies.apply, ['retry'], 'Retry still sends the reviewed mode');
  } finally { m.unmount(); }
});

test('a stopped run with no offered action does not claim there is nothing to replace', () => {
  resetGeotag();
  const photos = [photo(1, 'located.jpg', { location: { latitude: 1, longitude: 2 } })];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  assert.equal(store.setGeotagReplaceExisting(true), true);
  const runId = store.beginGeotagRun('apply');
  assert.equal(store.stopGeotagRun('stopped', runId), true);
  assert.equal(store.geotagState().run.status, 'stopped');
  assert.equal(store.geotagState().draft.targets[0].outcome.status, 'not-attempted');

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    globalThis.__tCalls = [];
    m.rerender();
    assert.equal(tCalls('geotag.apply').length, 0, 'the settled run hides ordinary Apply');
    assert.equal(tCalls('geotag.retry').length, 0, 'an unreviewed not-attempted row offers no Retry');
    assert.equal(tCalls('geotag.replaceNone').length, 0,
      'no empty Retry summary turns into a false no-replacement warning');
    assert.equal(tCalls('geotag.replaceWarning').length, 0, 'no action means no action-specific hint');
  } finally { m.unmount(); }
});

test('replace off shows the reviewed Retry skip behavior after a settled run', () => {
  resetGeotag();
  const photos = [photo(1, 'a.jpg', { location: { latitude: 1, longitude: 2 } })];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const runId = store.beginGeotagRun('apply');
  const key = geotagTargetKey(photos[0]);
  store.recordGeotagOutcome(key, { status: 'conflicted', current: { latitude: 1, longitude: 2 } }, runId);
  store.finishGeotagRun(runId);
  assert.equal(store.reviewGeotagConflict(key, { latitude: 1, longitude: 2 }), true);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    globalThis.__tCalls = [];
    m.rerender();
    assert.equal(tCalls('geotag.apply').length, 0, 'Apply stays hidden');
    assert.equal(tCalls('geotag.skipHint').at(-1)?.n, 1, 'the skip hint counts the reviewed Retry skip');
    assert.equal(tCalls('geotag.replaceHintDefault').length, 0, 'the default hint does not hide the skip');
    assert.equal(tCalls('geotag.retry').at(-1)?.n, 1, 'Retry offers the one actionable reviewed decision');
    assert.equal(tCalls('geotag.replaces').length, 0, 'a skip replaces nothing');
  } finally { m.unmount(); }
});

test('when Apply and Retry are both offered, each keeps its own count and none is double counted', () => {
  resetGeotag();
  const photos = [
    photo(1, 'a.jpg', { location: { latitude: 1, longitude: 2 } }),
    photo(2, 'b.jpg', { location: { latitude: 3, longitude: 4 } }),
  ];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  assert.equal(store.setGeotagReplaceExisting(true), true);
  const runId = store.beginGeotagRun('apply');
  const [keyA] = photos.map((p) => geotagTargetKey(p));
  store.recordGeotagOutcome(keyA, { status: 'failed', reason: 'write-failed' }, runId);
  store.finishGeotagRun(runId);
  store.dismissGeotagRun(); // clears the run; the failed outcome stays
  assert.equal(store.reviewGeotagFailure(keyA), true, 'the failure is reviewed with no run open');

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    globalThis.__tCalls = [];
    m.rerender();
    // Apply is offered for the pending located row, Retry for the reviewed failure
    assert.equal(tCalls('geotag.apply').at(-1)?.n, 1, 'Apply counts only its own write');
    assert.equal(tCalls('geotag.retry').at(-1)?.n, 1, 'Retry counts only its own write');
    assert.deepEqual(tCalls('geotag.replaces').map((params) => params?.n), [1, 1],
      'each button names its own single replacement');
    assert.deepEqual(tCalls('geotag.replaceWarning').map((params) => params?.n), [1],
      'the hint follows one offered action, never the sum');
    const retry = findAll(m.tree, (n) => n.props?.['data-geotag-retry'] !== undefined)[0];
    retry.props.onClick();
    assert.deepEqual(spies.apply, ['retry']);
  } finally { m.unmount(); }
});

test('mixed Apply and Retry replacement behavior suppresses only the ambiguous shared hint', () => {
  resetGeotag();
  const photos = [
    photo(1, 'pending.jpg'),
    photo(2, 'conflict.jpg', { location: { latitude: 1, longitude: 2 } }),
  ];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  assert.equal(store.setGeotagReplaceExisting(true), true);
  const runId = store.beginGeotagRun('apply');
  const conflictKey = geotagTargetKey(photos[1]);
  store.recordGeotagOutcome(conflictKey, { status: 'conflicted', current: { latitude: 1, longitude: 2 } }, runId);
  store.finishGeotagRun(runId);
  store.dismissGeotagRun();
  assert.equal(store.reviewGeotagConflict(conflictKey, { latitude: 1, longitude: 2 }), true);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    globalThis.__tCalls = [];
    m.rerender();
    assert.equal(tCalls('geotag.apply').at(-1)?.n, 1, 'Apply still offers the pending photo');
    assert.equal(tCalls('geotag.retry').at(-1)?.n, 1, 'Retry still offers the reviewed conflict');
    assert.deepEqual(tCalls('geotag.replaces').map((params) => params?.n), [1],
      'only Retry claims its replacement on its own button');
    assert.equal(tCalls('geotag.replaceNone').length, 0, 'Apply cannot contradict Retry with replaceNone');
    assert.equal(tCalls('geotag.replaceWarning').length, 0, 'no single warning misdescribes both actions');
    assert.equal(tCalls('geotag.replaceHintDefault').length, 0, 'the ambiguous shared hint is omitted');
  } finally { m.unmount(); }
});

// --- indexed resolution and windowing -------------------------------------------
test('geotagPanelRows matches scan-based resolution, eligibility and both attempt rules', () => {
  const located = { latitude: 1, longitude: 2 };
  const photos = [
    photo(1, 'plain.jpg'),
    photo(2, 'located.jpg', { location: located }),
    photo(3, 'same.jpg', { location: { ...PROPOSED } }),
    photo(-2, 'remote.jpg'),
    photo(4, 'clip.mov'),
    photo(5, 'index.jpg', { indexOnly: true }),
    photo(6, 'dupe.jpg', { location: located }),
    photo(7, 'dupe.jpg'), // same path+version as the previous row: first write wins
  ];
  const target = (name, outcome, extra = {}) => ({
    path: `/photos/${name}`, version: 0, epoch: 7, imgid: 1,
    before: { known: false }, expected: { known: true, value: null }, outcome, ...extra,
  });
  const targets = [
    target('plain.jpg', { status: 'pending' }),
    target('located.jpg', { status: 'pending' }),
    target('same.jpg', { status: 'pending' }),
    target('remote.jpg', { status: 'pending' }),
    target('clip.mov', { status: 'pending' }),
    target('index.jpg', { status: 'pending' }),
    target('dupe.jpg', { status: 'pending' }),
    target('missing.jpg', { status: 'pending' }), // no photo row: stays index-only
    target('plain.jpg', { status: 'conflicted', current: located, reviewed: true }, { groupId: 99 }), // unknown group: first-group fallback
    target('located.jpg', { status: 'failed', reason: 'write-failed', reviewed: true }, { authoritativeCurrent: null }),
    target('plain.jpg', { status: 'unknown', reason: 'reply-lost' }),
    target('same.jpg', { status: 'skipped', category: 'located' }),
    target('plain.jpg', { status: 'not-attempted', reason: 'stopped' }),
  ];
  for (const replaceExisting of [false, true]) {
    const draft = { proposed: PROPOSED, replaceExisting, targets, groups: [{ id: 1, proposed: PROPOSED }] };
    const rows = geotagPanelRows(draft, indexGeotagPhotos(photos));
    assert.equal(rows.length, targets.length);
    rows.forEach((row, i) => {
      const t = targets[i];
      const eligibility = geotagTargetEligibility(photos, t, geotagTargetProposal(draft, t), replaceExisting);
      assert.equal(row.key, geotagTargetKey(t));
      assert.equal(row.photo, geotagTargetPhoto(photos, t), `photo resolution matches the scan for ${t.path}`);
      assert.equal(row.eligibility, eligibility, `eligibility matches for ${t.path} (replace ${replaceExisting})`);
      assert.equal(row.attempt, ordinaryAttempt(t, eligibility));
      assert.equal(row.retryAttempt, reviewedAttempt(t, eligibility));
    });
    assert.equal(rows[7].photo, undefined, 'a missing row resolves to undefined');
    assert.equal(rows[7].eligibility, 'index-only', 'a missing row stays index-only');
    assert.equal(rows[6].photo, photos[6], 'duplicate path+version rows resolve first-write-wins');
    assert.equal(rows[6].photo.imgid, 6, 'the first dupe row wins, not the later one');
  }
  const draft = { proposed: PROPOSED, replaceExisting: false, targets, groups: [{ id: 1, proposed: PROPOSED }] };
  const rows = geotagPanelRows(draft, indexGeotagPhotos(photos));
  assert.equal(rows[8].eligibility, 'located', 'the conflict current overrides the cached row');
  assert.equal(rows[8].retryAttempt, 'skip', 'replace off skips the reviewed conflict');
  assert.equal(rows[8].attempt, 'blocked', 'ordinary Apply never retries a conflict');
  assert.equal(rows[9].eligibility, 'eligible', 'an authoritative null current clears the cached location');
  assert.equal(rows[9].retryAttempt, 'write');
});

test('groupGeotagPanelRows groups rows by group id with the legacy default', () => {
  const row = (key, groupId) => ({ key, target: { groupId } });
  const grouped = groupGeotagPanelRows([row('a', 1), row('b', 2), row('c', 1), row('d', undefined)]);
  assert.deepEqual([...grouped.keys()].sort(), [0, 1, 2]);
  assert.deepEqual(grouped.get(1).map((r) => r.key), ['a', 'c']);
  assert.deepEqual(grouped.get(2).map((r) => r.key), ['b']);
  assert.deepEqual(grouped.get(0).map((r) => r.key), ['d'], 'a missing group id keeps the legacy group 0');
});

test('geotagRowOffsets and geotagListWindow bound the mounted range at start, middle and end', () => {
  const keys = Array.from({ length: 200 }, (_, i) => `0:/photos/p${i}.jpg`);
  const { starts, total } = geotagRowOffsets(keys, new Map(), GEOTAG_ROW_ESTIMATE);
  assert.equal(starts.length, 201);
  assert.equal(total, 200 * GEOTAG_ROW_ESTIMATE);
  const viewport = 200;
  const bound = Math.ceil(viewport / GEOTAG_ROW_ESTIMATE) + 2 * GEOTAG_ROW_OVERSCAN + 1;
  for (const offset of [0, 3000, total - viewport, total + 5000, -50]) {
    const { start, end } = geotagListWindow(starts, offset, viewport, GEOTAG_ROW_OVERSCAN);
    assert.ok(end > start, `a non-empty window at offset ${offset}`);
    assert.ok(end - start <= bound, `bounded at offset ${offset}: ${end - start} <= ${bound}`);
    assert.ok(start >= 0 && end <= 200, 'clamped to the list');
  }
  assert.deepEqual(geotagListWindow(starts, 0, viewport, GEOTAG_ROW_OVERSCAN), { start: 0, end: 13 });
  assert.deepEqual(geotagListWindow(starts, 3000, viewport, GEOTAG_ROW_OVERSCAN), { start: 94, end: 113 });
  assert.equal(geotagListWindow(starts, total - viewport, viewport, GEOTAG_ROW_OVERSCAN).end, 200,
    'the last row mounts at the end');
  assert.deepEqual(geotagListWindow([0], 0, viewport, GEOTAG_ROW_OVERSCAN), { start: 0, end: 0 },
    'an empty list mounts nothing');
  // measured sizes replace the estimate per row key
  const measured = geotagRowOffsets(keys, new Map([[keys[0], 60], [keys[1], 10]]), GEOTAG_ROW_ESTIMATE);
  assert.equal(measured.starts[1], 60);
  assert.equal(measured.starts[2], 70);
  assert.equal(measured.total, total - 60 + 70);
  assert.equal(geotagRowOffsets(keys, new Map(), 0).total, 200, 'a zero estimate falls back to 1px rows');
  assert.ok(geotagListWindow(starts, Number.NaN, Number.NaN, GEOTAG_ROW_OVERSCAN).start >= 0, 'NaN inputs stay safe');
});

test('row measurement batches use one pre-measurement anchor in either ref order', () => {
  const starts = [2820, 3000, 3030, 3060];
  const measurements = [
    { index: 0, size: 300, estimated: GEOTAG_ROW_ESTIMATE },
    { index: 1, size: 45, estimated: GEOTAG_ROW_ESTIMATE },
    { index: 2, size: 90, estimated: GEOTAG_ROW_ESTIMATE },
  ];
  // Row 0 starts above 3000 and grows by 270. Row 1 starts exactly at the
  // original anchor, so it must not join merely because row 0 moved the
  // browser to 3270. Row 2 is below the anchor and also contributes nothing.
  assert.equal(geotagRowAnchorDelta(starts, 3000, measurements), 270);
  assert.equal(geotagRowAnchorDelta(starts, 3000, [...measurements].reverse()), 270,
    'ref callback order cannot change the accumulated anchor');
  assert.equal(geotagRowAnchorDelta(starts, 3001, measurements), 285,
    'a row genuinely above the fixed anchor contributes exactly once');
});

test('run-only updates rebuild neither the photo index nor the view scan', () => {
  resetGeotag();
  // operation counters: every photo.path read is an index-build operation
  const countingPhoto = (imgid, name, bucket, extra = {}) => {
    const p = photo(imgid, name, extra);
    const path = p.path, location = p.location;
    Object.defineProperty(p, 'path', { get: () => { bucket.path++; return path; }, configurable: true });
    Object.defineProperty(p, 'location', { get: () => { bucket.location++; return location; }, configurable: true });
    return p;
  };
  const photoBucket = { path: 0, location: 0 };
  const viewBucket = { path: 0, location: 0 };
  const photos = Array.from({ length: 20 }, (_, i) => countingPhoto(i + 1, `p${i}.jpg`, photoBucket));
  const view = Array.from({ length: 20 }, (_, i) => countingPhoto(i + 1, `p${i}.jpg`, viewBucket));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  photoBucket.path = 0; photoBucket.location = 0; viewBucket.path = 0; viewBucket.location = 0;

  const spies = { apply: [], undo: [], reread: [] };
  const props = { ...panelProps(photos, spies), view };
  const m = mount(GeotagPanel, props);
  try {
    const builtPath = photoBucket.path, builtLocation = photoBucket.location, builtView = viewBucket.path;
    // 20 targets over 20 photos: one read per photo builds the index once. Any
    // remaining per-target scan would read path targets*photos times instead.
    assert.equal(builtPath, photos.length, 'the photo index reads each photo path exactly once');
    assert.ok(builtView > 0, 'the view scan runs for not-in-view');
    assert.ok(builtLocation > 0, 'eligibility reads the resolved rows');

    // run-only updates keep every input reference: nothing rebuilds
    const runId = store.beginGeotagRun('apply');
    m.rerender();
    assert.equal(photoBucket.path, builtPath, 'run start does not rebuild the photo index');
    assert.equal(viewBucket.path, builtView, 'run start does not rebuild the view scan');
    assert.equal(photoBucket.location, builtLocation, 'run start does not recompute eligibility');
    store.finishGeotagRun(runId);
    m.rerender();
    assert.equal(photoBucket.path, builtPath, 'run finish does not rebuild the photo index');
    assert.equal(viewBucket.path, builtView, 'run finish does not rebuild the view scan');
    assert.equal(photoBucket.location, builtLocation, 'run finish does not recompute eligibility');

    // a draft update recomputes the rows from the index but does not rebuild it
    assert.equal(store.setGeotagReplaceExisting(true), true);
    m.rerender();
    assert.equal(photoBucket.path, builtPath, 'a draft update reuses the photo index');
    assert.equal(viewBucket.path, builtView, 'a replace toggle keeps the draft targets, so the view scan holds');
    assert.equal(photoBucket.location, builtLocation + photos.length,
      'eligibility recomputes once per target from the resolved rows');

    // new photo inputs rebuild the index exactly once
    const nextPhotos = Array.from({ length: 20 }, (_, i) => countingPhoto(i + 1, `p${i}.jpg`, photoBucket));
    m.setProps({ ...props, photos: nextPhotos });
    assert.equal(photoBucket.path, builtPath + photos.length, 'new photos rebuild the index once');
  } finally { m.unmount(); }
});

test('scroll helpers include DOM chrome, center whole rows and accept visible oversized actions', () => {
  assert.equal(geotagRowRevealOffset(3000, 3030, 200, 5800), 2915,
    'a 30px row is centered using both boundaries in a 200px viewport');
  assert.equal(geotagRowRevealOffset(3000, 3240, 180, 6000), 3000,
    'an oversized row starts at its top for action-level reveal');
  assert.equal(geotagScrollMaximum({ scrollHeight: 6040, clientHeight: 200 }, 6000), 5840,
    'a 40px Review header remains in the actual scroll extent');
  assert.equal(geotagScrollMaximum({ clientHeight: 200 }, 6000), 5800,
    'the row-total fallback remains available to test doubles');
  assert.equal(geotagRectVisible({ top: 150, bottom: 180 }, { top: 0, bottom: 180 }), true);
  assert.equal(geotagRectVisible({ top: 100, bottom: 300 }, { top: 0, bottom: 180 }), true,
    'an oversized action can be focused once its top is visible');
  assert.equal(geotagRectVisible({ top: 200, bottom: 230 }, { top: 0, bottom: 180 }), false);
});

test('focus fallback rejects disabled, ARIA-disabled, inert and zero-rectangle controls', () => {
  const base = {
    disabled: false, hidden: false, getAttribute: () => null, closest: () => null,
    getClientRects: () => [1],
  };
  assert.equal(geotagCanFocus(base), true);
  assert.equal(geotagCanFocus({ ...base, disabled: true }), false);
  assert.equal(geotagCanFocus({ ...base, getAttribute: (key) => key === 'aria-disabled' ? 'true' : null }), false);
  assert.equal(geotagCanFocus({ ...base, closest: () => ({ inert: true }) }), false);
  assert.equal(geotagCanFocus({ ...base,
    closest: (selector) => selector.includes("[aria-disabled='true']") ? {} : null }), false,
  'an ARIA-disabled ancestor is rejected too');
  assert.equal(geotagCanFocus({ ...base, getClientRects: () => [] }), false);
  assert.equal(geotagCanFocus(null), false);
});

test('large draft lists mount bounded rows at start, middle and end with counts and actions intact', () => {
  resetGeotag();
  const N = 200;
  const photos = Array.from({ length: N }, (_, i) => photo(i + 1, `p${i}.jpg`));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const runId = store.beginGeotagRun('apply');
  const keys = photos.map((p) => geotagTargetKey(p));
  for (const key of keys) store.recordGeotagOutcome(key, { status: 'failed', reason: 'write-failed' }, runId);
  store.finishGeotagRun(runId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    const draftList = () => findAll(m.tree, (n) => n.props?.className === 'geotag-targets')[0];
    const mountedRows = () => findAll(draftList(), (n) => n.type === 'li' && n.props?.className === 'geotag-target');
    const mountedIndexes = () => mountedRows().map((li) => li.props['data-geotag-row-index']);
    const BOUND = 40;
    const { starts, total } = geotagRowOffsets(keys, new Map(), GEOTAG_ROW_ESTIMATE);

    // start: bounded window, counts computed from all 200 rows
    let indexes = mountedIndexes();
    assert.ok(indexes.length > 0 && indexes.length <= BOUND, `start mounts a bounded window (${indexes.length})`);
    assert.equal(indexes[0], 0);
    assert.ok(indexes.length < N, 'not every row mounts');
    const counts = findAll(m.tree, (n) => n.props?.className === 'geotag-draft-count').map(textOf);
    assert.ok(counts.includes(String(N)), 'the group count names all 200 targets');
    assert.ok(mountedRows().every((li) => buttons(li).some((b) => textOf(b) === 'geotag.review')),
      'mounted rows keep their Review action');

    // middle: the window tracks the scroll offset and spacers keep the scroll height
    draftList().props.onScroll({ currentTarget: { scrollTop: 3000, clientHeight: 200 } });
    indexes = mountedIndexes();
    const expected = geotagListWindow(starts, 3000, 200, GEOTAG_ROW_OVERSCAN);
    assert.ok(indexes.length > 0 && indexes.length <= BOUND, `middle mounts a bounded window (${indexes.length})`);
    assert.equal(indexes[0], expected.start, 'the window starts where the pure computation says');
    assert.equal(indexes.at(-1), expected.end - 1, 'the window ends where the pure computation says');
    assert.ok(indexes[0] > 0 && indexes.at(-1) < N - 1, 'the middle window sits between the ends');
    const spacers = findAll(draftList(), (n) => n.type === 'li' && n.props?.['aria-hidden'] === 'true');
    assert.ok(spacers.length >= 1 && spacers.length <= 2, 'at most two spacer rows');
    assert.ok(spacers[0].props.style.blockSize > 0, 'a top spacer keeps the full scroll height');
    assert.ok(mountedRows().every((li) => buttons(li).some((b) => textOf(b) === 'geotag.review')),
      'middle rows keep their Review action');

    // end: the last row mounts, still bounded
    draftList().props.onScroll({ currentTarget: { scrollTop: total - 200, clientHeight: 200 } });
    indexes = mountedIndexes();
    assert.ok(indexes.length > 0 && indexes.length <= BOUND, `end mounts a bounded window (${indexes.length})`);
    assert.equal(indexes.at(-1), N - 1, 'the last row mounts at the end');
    assert.ok(mountedRows().every((li) => buttons(li).some((b) => textOf(b) === 'geotag.review')),
      'end rows keep their Review action');
  } finally { m.unmount(); }
});

test('the Review dialog mounts bounded rows while Mark reviewed and Retry cover every row', () => {
  resetGeotag();
  const N = 200;
  const photos = Array.from({ length: N }, (_, i) => photo(i + 1, `p${i}.jpg`));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const runId = store.beginGeotagRun('apply');
  const keys = photos.map((p) => geotagTargetKey(p));
  for (const key of keys) store.recordGeotagOutcome(key, { status: 'failed', reason: 'write-failed' }, runId);
  store.finishGeotagRun(runId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    // the always-mounted group heading opens the Review dialog
    findAll(m.tree, (n) => n.props?.['data-geotag-draft-main'] !== undefined)[0].props.onClick();
    m.rerender();
    const dialog = () => findAll(m.tree, (n) => n.props?.className?.includes('geotag-review-dialog'))[0];
    assert.ok(dialog(), 'the Review dialog opens');
    const mountedTr = () => findAll(dialog(), (n) => n.type === 'tr' && n.props?.['data-geotag-row-index'] !== undefined);
    assert.ok(mountedTr().length > 0 && mountedTr().length <= 40 && mountedTr().length < N,
      `the dialog mounts a bounded window (${mountedTr().length})`);

    // scroll the dialog to the end: the last row mounts
    const scroll = findAll(dialog(), (n) => n.props?.className === 'geotag-review-scroll')[0];
    scroll.props.onScroll({ currentTarget: { scrollTop: N * GEOTAG_ROW_ESTIMATE - 200, clientHeight: 200 } });
    assert.equal(mountedTr().at(-1).props['data-geotag-row-index'], N - 1, 'the last review row mounts at the end');

    // Mark reviewed covers all 200 rows, not only the mounted ones
    buttons(dialog()).find((b) => textOf(b) === 'geotag.markReviewed').props.onClick();
    m.rerender();
    assert.ok(store.geotagState().draft.targets.every((t) => t.outcome.reviewed === true),
      'every row is marked reviewed, including offscreen ones');
    assert.equal(dialog(), undefined, 'the dialog closes after the review');

    // Retry now counts all 200 reviewed rows and still sends the reviewed mode
    globalThis.__tCalls = [];
    m.rerender();
    assert.equal(tCalls('geotag.retry').at(-1)?.n, N, 'Retry counts every reviewed row');
    findAll(m.tree, (n) => n.props?.['data-geotag-retry'] !== undefined)[0].props.onClick();
    assert.deepEqual(spies.apply, ['retry']);
  } finally { m.unmount(); }
});

test('Review preserves its scroll window across close and resets for a different group', () => {
  resetGeotag();
  const photos = Array.from({ length: 200 }, (_, i) => photo(i + 1, `p${i}.jpg`));
  const otherPlace = { latitude: 48.8566, longitude: 2.3522 };
  store.assignGeotagDraft({ proposed: PROPOSED, photos: photos.slice(0, 100), epoch: 7 });
  store.assignGeotagDraft({ proposed: otherPlace, photos: photos.slice(100), epoch: 7 });
  const [firstId, secondId] = store.geotagState().draft.groups.map((group) => group.id);
  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  const heading = (id) => findAll(m.tree, (n) => n.props?.['data-geotag-draft-main'] === id)[0];
  const scroll = () => findAll(m.tree, (n) => n.props?.className === 'geotag-review-scroll')[0];
  const open = (id) => { heading(id).props.onClick(); m.rerender(); assert.ok(scroll()); };
  const close = () => {
    scroll().props.ref(null);
    store.reviewGeotagGroup(null);
    m.rerender();
    assert.equal(scroll(), undefined);
  };
  try {
    open(firstId);
    const first = { scrollTop: 0, clientHeight: 200 };
    scroll().props.ref(first);
    first.scrollTop = 1500;
    scroll().props.onScroll({ currentTarget: first });
    assert.equal(first.scrollTop, 1500);
    close();

    open(firstId);
    const reopened = { scrollTop: 0, clientHeight: 200 };
    scroll().props.ref(reopened);
    assert.equal(reopened.scrollTop, 1500, 'the same group restores its saved offset on element attachment');
    const mounted = findAll(scroll(), (n) => n.type === 'tr' && n.props?.['data-geotag-row-index'] !== undefined);
    assert.ok(mounted.some((row) => row.props['data-geotag-row-index'] >= 40),
      'the restored window mounts rows around the saved offset');
    close();

    open(secondId);
    const different = { scrollTop: 0, clientHeight: 200 };
    scroll().props.ref(different);
    assert.equal(different.scrollTop, 0, 'a different group starts a new review window');
  } finally { m.unmount(); }
});

test('Review restoration includes the table header in the actual scroll extent', () => {
  resetGeotag();
  const N = 100, header = 40, rowTotal = N * GEOTAG_ROW_ESTIMATE, viewport = 200;
  const bottom = rowTotal + header - viewport;
  const photos = Array.from({ length: N }, (_, i) => photo(i + 1, `p${i}.jpg`));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const groupId = store.geotagState().draft.groups[0].id;
  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  const heading = () => findAll(m.tree, (n) => n.props?.['data-geotag-draft-main'] === groupId)[0];
  const scroll = () => findAll(m.tree, (n) => n.props?.className === 'geotag-review-scroll')[0];
  try {
    heading().props.onClick();
    m.rerender();
    const first = { scrollTop: 0, clientHeight: viewport, scrollHeight: rowTotal + header };
    scroll().props.ref(first);
    first.scrollTop = bottom;
    scroll().props.onScroll({ currentTarget: first });
    scroll().props.ref(null);
    store.reviewGeotagGroup(null);
    m.rerender();

    heading().props.onClick();
    m.rerender();
    const reopened = { scrollTop: 0, clientHeight: viewport, scrollHeight: rowTotal + header };
    scroll().props.ref(reopened);
    assert.equal(reopened.scrollTop, bottom,
      'the saved bottom offset is not clamped upward by the header height');
    const mounted = findAll(scroll(), (n) => n.type === 'tr' && n.props?.['data-geotag-row-index'] !== undefined);
    assert.equal(mounted.at(-1).props['data-geotag-row-index'], N - 1,
      'the last row remains mounted at the restored bottom');
  } finally { m.unmount(); }
});

test('the retained Undo list mounts bounded rows with its count and per-row actions intact', () => {
  resetGeotag();
  const N = 100;
  const photos = Array.from({ length: N }, (_, i) => photo(i + 1, `p${i}.jpg`));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const applyId = store.beginGeotagRun('apply');
  const keys = photos.map((p) => geotagTargetKey(p));
  for (const key of keys) {
    store.recordGeotagOutcome(key, {
      status: 'applied', before: { latitude: 1, longitude: 2, elevation: 30 }, after: { ...PROPOSED, elevation: null },
    }, applyId);
  }
  store.finishGeotagRun(applyId);
  const undoId = store.beginGeotagRun('undo', keys);
  for (const key of keys) store.recordGeotagUndoOutcome(key, { status: 'failed', reason: 'write-failed' }, undoId);
  store.finishGeotagRun(undoId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    const undoList = () => findAll(m.tree, (n) => n.props?.className === 'geotag-targets geotag-undo-targets')[0];
    const mountedRows = () => findAll(undoList(), (n) => n.type === 'li' && n.props?.className === 'geotag-target');
    let indexes = mountedRows().map((li) => li.props['data-geotag-row-index']);
    assert.ok(indexes.length > 0 && indexes.length <= 40 && indexes.length < N,
      `bounded Undo window (${indexes.length})`);
    assert.equal(indexes[0], 0);
    const counts = findAll(m.tree, (n) => n.props?.className === 'geotag-draft-count').map(textOf);
    assert.ok(counts.includes(String(N)), 'the Undo card counts all 100 retained outcomes');

    // scroll to the end: the last row mounts and keeps its explicit Retry
    undoList().props.onScroll({ currentTarget: { scrollTop: N * GEOTAG_ROW_ESTIMATE - 200, clientHeight: 200 } });
    indexes = mountedRows().map((li) => li.props['data-geotag-row-index']);
    assert.equal(indexes.at(-1), N - 1, 'the last retained row mounts at the end');
    const retryButton = buttons(mountedRows().at(-1)).find((b) => textOf(b) === 'geotag.retryUndo');
    assert.ok(retryButton, 'the row keeps its explicit Retry action');
    retryButton.props.onClick();
    assert.deepEqual(spies.undo, [[keys[N - 1]]], 'the per-row Retry sends exactly that row key');
  } finally { m.unmount(); }
});

test('a scrolled draft restores its viewport through two collapse and reopen cycles', () => {
  resetGeotag();
  const N = 200;
  const photos = Array.from({ length: N }, (_, i) => photo(i + 1, `p${i}.jpg`));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const runId = store.beginGeotagRun('apply');
  for (const p of photos) store.recordGeotagOutcome(geotagTargetKey(p), { status: 'failed', reason: 'write-failed' }, runId);
  store.finishGeotagRun(runId);

  const OriginalObserver = globalThis.ResizeObserver;
  const observers = [];
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(element) { this.element = element; }
    disconnect() { this.disconnected = true; }
  };
  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    const draftList = () => findAll(m.tree, (n) => n.props?.className === 'geotag-targets')[0];
    const toggle = () => findAll(m.tree, (n) => n.type === 'button'
      && findAll(n, (child) => child.props?.className === 'group-heading-label'
        && textOf(child) === 'geotag.targets').length > 0)[0];
    const mountedIndexes = () => findAll(draftList(), (n) => n.type === 'li'
      && n.props?.className === 'geotag-target').map((li) => li.props['data-geotag-row-index']);
    const first = { scrollTop: 0, clientHeight: 200 };
    draftList().props.ref(first);
    assert.ok(observers.some((observer) => observer.element === first), 'the actual first element is observed');
    first.scrollTop = 3000;
    draftList().props.onScroll({ currentTarget: first });
    let offset = 3000;

    for (let cycle = 0; cycle < 2; cycle++) {
      const detach = draftList().props.ref;
      toggle().props.onClick({ altKey: false });
      detach(null);
      assert.equal(draftList(), undefined, `cycle ${cycle} closes the list`);
      toggle().props.onClick({ altKey: false });
      const replacement = { scrollTop: 0, clientHeight: cycle === 1 ? 0 : 200 };
      draftList().props.ref(replacement);
      if (cycle === 1) {
        assert.equal(replacement.scrollTop, 0, 'a zero-height Collapse frame does not erase the saved offset');
        draftList().props.onScroll({ currentTarget: replacement });
        replacement.clientHeight = 200;
        observers.findLast((observer) => observer.element === replacement).callback();
      }
      assert.equal(replacement.scrollTop, offset, `cycle ${cycle} restores the old offset before measurement`);
      const { starts } = geotagRowOffsets(photos.map((p) => geotagTargetKey(p)), new Map(), GEOTAG_ROW_ESTIMATE);
      const expected = geotagListWindow(starts, offset, 200, GEOTAG_ROW_OVERSCAN);
      assert.deepEqual(mountedIndexes(), Array.from({ length: expected.end - expected.start },
        (_, index) => expected.start + index), `cycle ${cycle} never renders only a spacer`);
      if (cycle === 0) {
        offset = 5000;
        replacement.scrollTop = offset;
        draftList().props.onScroll({ currentTarget: replacement });
      }
    }
  } finally {
    m.unmount();
    globalThis.ResizeObserver = OriginalObserver;
  }
});

test('row measurement anchors once without reattaching the element restoration effect', () => {
  resetGeotag();
  const photos = Array.from({ length: 200 }, (_, i) => photo(i + 1, `p${i}.jpg`));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const runId = store.beginGeotagRun('apply');
  for (const p of photos) store.recordGeotagOutcome(geotagTargetKey(p), { status: 'failed', reason: 'write-failed' }, runId);
  store.finishGeotagRun(runId);

  const OriginalObserver = globalThis.ResizeObserver;
  const observers = [];
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(element) { this.element = element; }
    disconnect() { this.disconnected = true; }
  };
  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    const list = () => findAll(m.tree, (n) => n.props?.className === 'geotag-targets')[0];
    const element = { scrollTop: 0, clientHeight: 200 };
    list().props.ref(element);
    element.scrollTop = 3000;
    list().props.onScroll({ currentTarget: element });
    const attached = () => observers.filter((observer) => observer.element === element);
    assert.equal(attached().length, 1);

    const row = findAll(list(), (n) => n.type === 'li' && n.props?.className === 'geotag-target')[0];
    row.props.ref({ offsetHeight: GEOTAG_ROW_ESTIMATE + 15 });
    assert.equal(element.scrollTop, 3015, 'the above-viewport measurement anchors by its delta once');
    assert.equal(attached().length, 1,
      'a total change must not reconnect the observer and reapply an older offset');
    assert.equal(attached()[0].disconnected, undefined, 'the original observer remains live');

    row.props.ref({ offsetHeight: GEOTAG_ROW_ESTIMATE + 15 });
    assert.equal(element.scrollTop, 3015, 'remeasuring the same size has no second anchoring effect');
    assert.equal(attached().length, 1);
  } finally {
    m.unmount();
    globalThis.ResizeObserver = OriginalObserver;
  }
});

test('a retained Undo list is measured when it first appears after panel mount', () => {
  resetGeotag();
  const N = 100;
  const photos = Array.from({ length: N }, (_, i) => photo(i + 1, `p${i}.jpg`));
  const OriginalObserver = globalThis.ResizeObserver;
  const observers = [];
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(element) { this.element = element; }
    disconnect() { this.disconnected = true; }
  };
  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    assert.equal(findAll(m.tree, (n) => n.props?.className === 'geotag-targets geotag-undo-targets').length, 0);
    assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
    const applyId = store.beginGeotagRun('apply');
    for (const p of photos) store.recordGeotagOutcome(geotagTargetKey(p), {
      status: 'applied', before: null, after: PROPOSED,
    }, applyId);
    store.finishGeotagRun(applyId);
    const undoId = store.beginGeotagRun('undo');
    for (const p of photos) store.recordGeotagUndoOutcome(geotagTargetKey(p), {
      status: 'failed', reason: 'write-failed',
    }, undoId);
    store.finishGeotagRun(undoId);
    m.rerender();

    const list = findAll(m.tree, (n) => n.props?.className === 'geotag-targets geotag-undo-targets')[0];
    const element = { scrollTop: 0, clientHeight: 180 };
    list.props.ref(element);
    const observer = observers.find((candidate) => candidate.element === element);
    assert.ok(observer, 'the late-mounted element gets its own ResizeObserver');
    element.scrollTop = N * GEOTAG_ROW_ESTIMATE - 180;
    observer.callback();
    const rows = findAll(m.tree, (n) => n.type === 'li' && n.props?.className === 'geotag-target'
      && n.props?.['data-geotag-row-index'] !== undefined);
    assert.equal(rows.at(-1).props['data-geotag-row-index'], N - 1,
      'observer measurement alone moves the window to the last row');
  } finally {
    m.unmount();
    globalThis.ResizeObserver = OriginalObserver;
  }
});

test('Done reveals the post-dismiss issue outside the mounted window', async () => {
  resetGeotag();
  const N = 200;
  const photos = Array.from({ length: N }, (_, i) => photo(i + 1, `p${i}.jpg`));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const runId = store.beginGeotagRun('apply');
  for (const p of photos.slice(0, -1)) store.recordGeotagOutcome(geotagTargetKey(p), {
    status: 'skipped', category: 'located',
  }, runId);
  const lastKey = geotagTargetKey(photos.at(-1));
  store.recordGeotagOutcome(lastKey, { status: 'failed', reason: 'write-failed' }, runId);
  store.finishGeotagRun(runId);
  assert.equal(store.reviewGeotagFailure(lastKey), true,
    'the offscreen issue is reviewed before Done, then needs a fresh review after dismissal');

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  let focused = null;
  try {
    const mountedIssues = () => findAll(m.tree, (n) => n.props?.['data-geotag-review-issue'] !== undefined);
    const mountedRows = () => findAll(m.tree, (n) => n.type === 'li' && n.props?.className === 'geotag-target');
    assert.equal(mountedIssues().length, 0, 'the reviewed offscreen issue has no mounted Review action yet');
    const element = {
      scrollTop: 0, clientHeight: 200,
      querySelectorAll: (selector) => {
        if (selector === '[data-geotag-review-issue]') return mountedIssues().map((node) => ({
          dataset: { geotagReviewIssue: String(node.props['data-geotag-review-issue']) },
          focus: () => { focused = String(node.props['data-geotag-review-issue']); },
        }));
        if (selector === '[data-geotag-row-index]') return mountedRows().map((node) => ({
          dataset: { geotagRowIndex: String(node.props['data-geotag-row-index']) },
          offsetHeight: GEOTAG_ROW_ESTIMATE,
        }));
        return [];
      },
    };
    findAll(m.tree, (n) => n.props?.className === 'geotag-targets')[0].props.ref(element);
    const done = buttons(m.tree).find((button) => textOf(button) === 'geotag.done');
    assert.ok(done, 'the settled run offers Done');
    done.props.onClick();
    assert.equal(focused, null, 'Done keeps focus pending while mounted rows are unmeasured');
    const measured = new Set();
    for (let pass = 0; pass < 20; pass++) {
      const pending = mountedRows().filter((row) => {
        const index = row.props['data-geotag-row-index'];
        return !measured.has(geotagTargetKey(photos[index]));
      });
      if (!pending.length) break;
      for (const row of pending) {
        const index = row.props['data-geotag-row-index'];
        measured.add(geotagTargetKey(photos[index]));
        row.props.ref({ offsetHeight: GEOTAG_ROW_ESTIMATE });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(focused, lastKey,
      'first measurements at the estimate height still settle and focus the exact issue');
    assert.ok(element.scrollTop > 0, 'the offscreen row is revealed in the actual list element');
    assert.ok(mountedIssues().some((node) => node.props['data-geotag-review-issue'] === lastKey));
  } finally { m.unmount(); }
});

test('Done reveals a tall Undo action by its button instead of retrying the whole row', async () => {
  resetGeotag();
  const photoOne = photo(1, 'a.jpg'), key = geotagTargetKey(photoOne);
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos: [photoOne], epoch: 7 }), true);
  const applyId = store.beginGeotagRun('apply');
  store.recordGeotagOutcome(key, { status: 'applied', before: null, after: PROPOSED }, applyId);
  store.finishGeotagRun(applyId);
  const undoId = store.beginGeotagRun('undo');
  store.recordGeotagUndoOutcome(key, { status: 'failed', reason: 'write-failed' }, undoId);
  store.finishGeotagRun(undoId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps([photoOne], spies));
  const list = () => findAll(m.tree, (n) => n.props?.className === 'geotag-targets geotag-undo-targets')[0];
  const rows = () => findAll(list(), (n) => n.type === 'li' && n.props?.className === 'geotag-target');
  let focused = null;
  const row = { getBoundingClientRect: () => ({ top: -element.scrollTop, bottom: 240 - element.scrollTop }) };
  const button = {
    dataset: { geotagUndoRetry: key }, closest: () => row,
    getBoundingClientRect: () => ({ top: 210 - element.scrollTop, bottom: 240 - element.scrollTop }),
    focus: () => { focused = key; },
  };
  const element = {
    scrollTop: 0, clientHeight: 180, scrollHeight: 240,
    getBoundingClientRect: () => ({ top: 0, bottom: 180 }),
    querySelectorAll: (selector) => {
      if (selector === '[data-geotag-row-index]') return rows().map((node) => ({
        dataset: { geotagRowIndex: String(node.props['data-geotag-row-index']) }, offsetHeight: 240,
      }));
      if (selector === '[data-geotag-undo-retry]') return [button];
      return [];
    },
  };
  try {
    list().props.ref(element);
    for (const node of rows()) node.props.ref({ offsetHeight: 240 });
    const done = buttons(m.tree).find((candidate) => textOf(candidate) === 'geotag.done');
    assert.ok(done, 'the failed Undo run offers Done');
    done.props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    m.rerender();
    assert.equal(element.scrollTop, 60, 'the 30px action is revealed inside the 180px viewport');
    assert.equal(focused, key, 'focus succeeds although the 240px row cannot fit');
    await new Promise((resolve) => setTimeout(resolve, 10));
    m.rerender();
    assert.equal(element.scrollTop, 60, 'the reveal settles instead of repeating the same clipped offset');
  } finally { m.unmount(); }
});

test('Done focuses unknown draft Re-read and retained Undo actions', async () => {
  const scenario = async (mode, outcome) => {
    resetGeotag();
    const photos = [photo(1, 'a.jpg')];
    const key = geotagTargetKey(photos[0]);
    assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
    let runId;
    if (mode === 'apply') {
      runId = store.beginGeotagRun('apply');
      store.recordGeotagOutcome(key, { status: outcome, reason: 'reply-lost' }, runId);
    } else {
      const applyId = store.beginGeotagRun('apply');
      store.recordGeotagOutcome(key, { status: 'applied', before: null, after: PROPOSED }, applyId);
      store.finishGeotagRun(applyId);
      runId = store.beginGeotagRun('undo');
      store.beginGeotagAttempt(runId, key);
      store.recordGeotagUndoOutcome(key, { status: outcome, reason: 'write-failed' }, runId);
    }
    store.finishGeotagRun(runId);
    const spies = { apply: [], undo: [], reread: [] };
    const m = mount(GeotagPanel, panelProps(photos, spies));
    let focused = null;
    const selectors = [];
    const listClass = mode === 'apply' ? 'geotag-targets' : 'geotag-targets geotag-undo-targets';
    const list = () => findAll(m.tree, (n) => n.props?.className === listClass)[0];
    const rows = () => findAll(list(), (n) => n.type === 'li' && n.props?.className === 'geotag-target');
    const action = mode === 'apply' ? 'reread' : outcome === 'unknown' ? 'reread' : 'retry';
    const attribute = mode === 'apply' ? 'data-geotag-reread' : `data-geotag-undo-${action}`;
    const datasetKey = mode === 'apply' ? 'geotagReread' : action === 'retry' ? 'geotagUndoRetry' : 'geotagUndoReread';
    const element = {
      scrollTop: 0, clientHeight: 200,
      querySelectorAll: (selector) => {
        selectors.push(selector);
        if (selector === '[data-geotag-row-index]') return rows().map((node) => ({
          dataset: { geotagRowIndex: String(node.props['data-geotag-row-index']) }, offsetHeight: GEOTAG_ROW_ESTIMATE,
        }));
        if (selector !== `[${attribute}]`) return [];
        return findAll(list(), (n) => n.props?.[attribute] !== undefined).map((node) => ({
          dataset: { [datasetKey]: String(node.props[attribute]) },
          closest: () => null,
          focus: () => { focused = String(node.props[attribute]); },
        }));
      },
    };
    try {
      list().props.ref(element);
      for (const row of rows()) row.props.ref({ offsetHeight: GEOTAG_ROW_ESTIMATE });
      const done = buttons(m.tree).find((button) => textOf(button) === 'geotag.done');
      assert.ok(done, `${mode}/${outcome} offers Done`);
      done.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 10));
      m.rerender();
      assert.equal(focused, key, `${mode}/${outcome} focuses its own ${action} action`);
      assert.ok(selectors.includes(`[${attribute}]`), `${mode}/${outcome} uses the action-specific selector`);
    } finally { m.unmount(); }
  };
  await scenario('apply', 'unknown');
  await scenario('undo', 'failed');
  await scenario('undo', 'unknown');
});

test('Done skips a permanent skipped video and focuses the later actionable local failure', async () => {
  resetGeotag();
  const video = photo(-(2 ** 41) - 1, 'clip.mov'), local = photo(2, 'local.jpg');
  const photos = [video, local], videoKey = geotagTargetKey(video), localKey = geotagTargetKey(local);
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 6 }), true);
  const runId = store.beginGeotagRun('apply');
  store.recordGeotagOutcome(videoKey, { status: 'skipped', category: 'video' }, runId);
  store.recordGeotagOutcome(localKey, { status: 'failed', reason: 'write-failed' }, runId);
  store.finishGeotagRun(runId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies, 7));
  const list = () => findAll(m.tree, (n) => n.props?.className === 'geotag-targets')[0];
  const rows = () => findAll(list(), (n) => n.type === 'li' && n.props?.className === 'geotag-target');
  let focused = null;
  const element = {
    scrollTop: 0, clientHeight: 200, scrollHeight: 60,
    querySelectorAll: (selector) => {
      if (selector === '[data-geotag-row-index]') return rows().map((node) => ({
        dataset: { geotagRowIndex: String(node.props['data-geotag-row-index']) }, offsetHeight: GEOTAG_ROW_ESTIMATE,
      }));
      if (selector === '[data-geotag-review-issue]') return findAll(list(), (n) => n.props?.['data-geotag-review-issue'] !== undefined).map((node) => ({
        dataset: { geotagReviewIssue: String(node.props['data-geotag-review-issue']) },
        closest: () => null,
        focus: () => { focused = String(node.props['data-geotag-review-issue']); },
      }));
      return [];
    },
  };
  try {
    assert.equal(findAll(m.tree, (n) => n.props?.['data-geotag-reread'] === videoKey).length, 0,
      'the permanent video has no unusable Re-read action');
    list().props.ref(element);
    for (const node of rows()) node.props.ref({ offsetHeight: GEOTAG_ROW_ESTIMATE });
    const done = buttons(m.tree).find((candidate) => textOf(candidate) === 'geotag.done');
    assert.ok(done, 'the settled Apply run offers Done');
    done.props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 15));
    m.rerender();
    assert.equal(focused, localKey, 'Done skips the video and focuses the local Review action');
  } finally { m.unmount(); }
});

test('Done falls past a disabled Apply to the enabled Undo control', async () => {
  resetGeotag();
  const photos = [
    photo(1, 'applied.jpg'),
    photo(2, 'located.jpg', { location: { latitude: 1, longitude: 2 } }),
  ];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const runId = store.beginGeotagRun('apply');
  store.recordGeotagOutcome(geotagTargetKey(photos[0]), { status: 'applied', before: null, after: PROPOSED }, runId);
  store.recordGeotagOutcome(geotagTargetKey(photos[1]), { status: 'skipped', category: 'located' }, runId);
  store.finishGeotagRun(runId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  const originalQueryAll = document.querySelectorAll;
  const focused = [];
  try {
    const done = buttons(m.tree).find((candidate) => textOf(candidate) === 'geotag.done');
    assert.ok(done, 'the partially applied run offers Done');
    done.props.onClick();
    m.rerender();
    const apply = findAll(m.tree, (n) => n.props?.['data-geotag-apply-main'] !== undefined)[0];
    const undo = findAll(m.tree, (n) => n.props?.['data-geotag-undo-main'] !== undefined)[0];
    assert.ok(apply && undo, 'the dismissed draft and pending Undo both remain');
    assert.equal(apply.props.disabled, true, 'no writable draft target leaves Apply disabled');
    assert.equal(undo.props.disabled, false, 'the pending Undo is enabled');
    const wrap = (node, name) => ({
      disabled: node.props.disabled, hidden: false,
      getAttribute: () => null, closest: () => null, getClientRects: () => [1],
      focus: () => focused.push(name),
    });
    document.querySelectorAll = (selector) => {
      if (selector === '[data-geotag-apply-main]') return [wrap(apply, 'apply')];
      if (selector === '[data-geotag-undo-main]') return [wrap(undo, 'undo')];
      return [];
    };
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.deepEqual(focused, ['undo'], 'the disabled Apply never receives focus');
  } finally {
    document.querySelectorAll = originalQueryAll;
    m.unmount();
  }
});

test('a stale pending Undo row keeps Re-read while the main Undo counts only current rows', () => {
  resetGeotag();
  const photos = [photo(1, 'a.jpg'), photo(2, 'b.jpg')];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const applyId = store.beginGeotagRun('apply');
  for (const p of photos) store.recordGeotagOutcome(geotagTargetKey(p), {
    status: 'applied', before: null, after: PROPOSED,
  }, applyId);
  store.finishGeotagRun(applyId);
  const current = store.geotagState().undo.targets[0];
  assert.equal(store.rereadGeotagUndoTarget(current, {
    path: current.path, version: current.version, imgid: current.imgid, epoch: 8, current: current.after,
  }), true);
  assert.deepEqual(store.geotagState().undo.targets.map((target) => target.epoch), [8, 7]);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies, 8));
  try {
    globalThis.__tCalls = [];
    m.rerender();
    assert.equal(tCalls('geotag.undo').at(-1)?.n, 1, 'only the current pending row is offered to main Undo');
    const list = findAll(m.tree, (n) => n.props?.className === 'geotag-targets geotag-undo-targets')[0];
    assert.ok(list, 'the stale pending row remains visible');
    const rows = findAll(list, (n) => n.type === 'li' && n.props?.className === 'geotag-target');
    assert.equal(rows.length, 1);
    assert.ok(textOf(rows[0]).includes('b.jpg'), 'the current row is not duplicated in the retained list');
    assert.ok(textOf(rows[0]).includes('geotag.valueUnknown'),
      'an Undo that never started is not mislabeled as unchanged');
    assert.ok(!textOf(rows[0]).includes('geotag.outcomeUnchanged'));
    assert.ok(textOf(rows[0]).includes('geotag.staleEpoch'));
    const reread = buttons(rows[0]).find((button) => textOf(button) === 'geotag.reread');
    assert.ok(reread, 'the stale pending row has an explicit Re-read action');
    reread.props.onClick();
    assert.deepEqual(spies.reread, [geotagTargetKey(photos[1])]);

    const strip = mount(GeotagTargetStrip, {
      photos, thumbs: { get: () => undefined, request() {}, watch: () => () => {} },
      selection: new Set(), epoch: 8, busy: false, needsOnly: false,
      onNeedsOnly() {}, onSelectAll() {}, onPick() {}, onPress() {},
    });
    try {
      const cells = findAll(strip.tree, (n) => n.props?.['data-strip-index'] !== undefined);
      assert.ok(textOf(cells[1]).includes('geotag.undoBadge: geotag.outcomeUnknown'),
        'the strip names the stale pending Undo origin without calling it unchanged');
      assert.ok(textOf(cells[1]).includes('geotag.staleEpoch'));
      assert.ok(!textOf(cells[0]).includes('geotag.undoBadge'),
        'the current pending row stays with the main Undo action');
    } finally { strip.unmount(); }
  } finally { m.unmount(); }
});

test('a mounted negative video id reaches the video branch, not the remote one', () => {
  resetGeotag();
  // Shared isRemote still claims every negative ID; Geotag's own helper must
  // override the strict mounted-video floor. Immich keeps ordinary negative IDs.
  const photos = [photo(-(2 ** 41) - 1, 'clip.mov'), photo(-2, 'remote.jpg')];
  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  try {
    globalThis.__tCalls = [];
    m.rerender();
    assert.equal(tCalls('geotag.ineligibleVideo').at(-1)?.n, 1, 'the mounted video counts as video');
    assert.equal(tCalls('geotag.ineligibleRemote').at(-1)?.n, 1, 'the Immich entry still counts as remote');
    assert.equal(geotagStripRowModel({ photo: photos[0], epoch: 7 }).status.eligibility, 'video',
      'strip badges use the same mounted-video exception as the summary');
    assert.equal(geotagStripRowModel({ photo: photos[1], epoch: 7 }).status.eligibility, 'remote');
  } finally { m.unmount(); }
});

test('Review row anchoring subtracts the table header from the scroll offset', () => {
  const starts = [0, 30, 60, 90, 120];
  const boundary = [{ index: 2, size: 45, estimated: GEOTAG_ROW_ESTIMATE }];
  assert.equal(geotagRowAnchorDelta(starts, 100, boundary), 15,
    'without the header, a row at the real viewport top looks above it');
  assert.equal(geotagRowAnchorDelta(starts, 100, boundary, 40), 0,
    'header 40 + row start 60 - offset 100 puts the row exactly at the top');
  const above = [{ index: 1, size: 45, estimated: GEOTAG_ROW_ESTIMATE }];
  assert.equal(geotagRowAnchorDelta(starts, 100, above, 40), 15,
    'a row genuinely above the header-adjusted anchor still contributes');
});

test('Review measurement anchoring leaves a header-boundary row fixed', () => {
  resetGeotag();
  const photos = Array.from({ length: 100 }, (_, i) => photo(i + 1, `p${i}.jpg`));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const groupId = store.geotagState().draft.groups[0].id;
  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  const heading = () => findAll(m.tree, (n) => n.props?.['data-geotag-draft-main'] === groupId)[0];
  const scroll = () => findAll(m.tree, (n) => n.props?.className === 'geotag-review-scroll')[0];
  const row = (index) => findAll(scroll(), (n) => n.type === 'tr'
    && n.props?.['data-geotag-row-index'] === index)[0];
  try {
    heading().props.onClick();
    m.rerender();
    const element = { scrollTop: 0, clientHeight: 200, scrollHeight: 3040, querySelectorAll: () => [] };
    scroll().props.ref(element);
    const head = findAll(scroll(), (n) => n.type === 'thead')[0];
    head.props.ref({ offsetHeight: 40 });
    element.scrollTop = 100;
    scroll().props.onScroll({ currentTarget: element });
    assert.ok(row(2), 'the boundary row is mounted');
    row(2).props.ref({ offsetHeight: 45 });
    assert.equal(element.scrollTop, 100,
      'header 40 + row start 60 is exactly the viewport top, so its growth does not anchor');
    row(1).props.ref({ offsetHeight: 45 });
    assert.equal(element.scrollTop, 115, 'a genuinely above-viewport row still anchors by its growth');
  } finally { m.unmount(); }
});

test('reveal movement settles instead of oscillating at the viewport height', () => {
  const view = { top: 0, bottom: 180 };
  let scrollTop = 0, moves = 0;
  const rect = () => ({ top: 100.5 - scrollTop, bottom: 280.5 - scrollTop });
  while (!geotagRectVisible(rect(), view) && moves < 6) {
    scrollTop += geotagRevealDelta(rect(), view);
    moves++;
  }
  assert.equal(moves, 1);
  assert.equal(scrollTop, 101, 'the bottom aligns without an extra overshoot pixel');
  assert.equal(geotagRectVisible(rect(), view), true);
  assert.deepEqual(rect(), { top: -0.5, bottom: 179.5 });
  assert.equal(geotagRevealDelta({ top: -1.5, bottom: 178.5 }, view), -2,
    'the upward alignment also stays inside the tolerance after one move');
});

test('Done keeps focus in the panel when every remaining action is unavailable', async () => {
  resetGeotag();
  const only = photo(1, 'only.jpg'), key = geotagTargetKey(only);
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos: [only], epoch: 7 }), true);
  const applyId = store.beginGeotagRun('apply');
  store.recordGeotagOutcome(key, { status: 'applied', before: null, after: PROPOSED }, applyId);
  store.finishGeotagRun(applyId);
  const undoId = store.beginGeotagRun('undo', [key]);
  store.recordGeotagUndoOutcome(key, { status: 'undone' }, undoId);
  store.finishGeotagRun(undoId);

  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps([], spies));
  const originalQueryAll = document.querySelectorAll;
  let focused = 0;
  try {
    const region = findAll(m.tree, (n) => n.props?.className === 'geotag-apply')[0];
    region.props.ref.current = { focus: () => { focused++; } };
    document.querySelectorAll = () => [];
    const done = buttons(m.tree).find((candidate) => textOf(candidate) === 'geotag.done');
    assert.ok(done, 'the completed Undo offers Done');
    done.props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(focused, 1, 'the tabIndex=-1 apply region receives the final fallback focus');
  } finally {
    document.querySelectorAll = originalQueryAll;
    m.unmount();
  }
});

test('LTR strip geometry tracks scrolling, End focus, and the scroller fallback', () => {
  resetGeotag();
  assert.equal(geotagStripScrollOffset(
    { left: 100, right: 900 }, { left: -2900, right: 5260 }, false), 3000);
  assert.equal(geotagStripScrollOffset(
    { left: 100, right: 900 }, { left: -7100, right: 3900 }, true), 3000);

  const photos = Array.from({ length: 60 }, (_, i) => photo(i + 1, `p${i}.jpg`));
  const thumbs = { get: () => undefined, request() {}, watch: () => () => {} };
  const m = mount(GeotagTargetStrip, {
    photos, thumbs, selection: new Set(), epoch: 7, busy: false, needsOnly: false,
    onNeedsOnly() {}, onSelectAll() {}, onPick() {}, onPress() {},
  });
  const originalGetComputedStyle = globalThis.getComputedStyle;
  const originalActiveElement = document.activeElement;
  let scrollLeft = 0, focusedIndex = null, prevented = 0, scrollerFocused = 0;
  const region = () => findAll(m.tree, (n) => n.props?.className === 'geotag-target-strip-list')[0];
  const spacer = () => findAll(m.tree, (n) => n.props?.className === 'geotag-target-strip-spacer')[0];
  const indexes = () => findAll(m.tree, (n) => n.props?.['data-strip-index'] !== undefined)
    .map((cell) => cell.props['data-strip-index']);
  const scrollerElement = {
    clientWidth: 800,
    contains: () => true,
    focus: () => { scrollerFocused++; document.activeElement = scrollerElement; },
    getBoundingClientRect: () => ({ left: 100, right: 900 }),
    querySelector: (selector) => {
      const match = selector.match(/data-strip-index="(\d+)"/);
      if (!match) return null;
      const index = Number(match[1]);
      if (!indexes().includes(index)) return null;
      return {
        focus: () => { focusedIndex = index; },
        scrollIntoView: () => {
          scrollLeft = Math.max(0, index * 136 + 136 - 800);
          region().props.onScroll();
        },
      };
    },
  };
  const spacerElement = {
    getBoundingClientRect: () => ({
      left: 100 - scrollLeft, right: 100 - scrollLeft + photos.length * 136,
    }),
  };
  try {
    globalThis.getComputedStyle = () => ({ direction: 'ltr' });
    region().props.ref.current = scrollerElement;
    spacer().props.ref.current = spacerElement;
    scrollLeft = 3000;
    region().props.onScroll();
    assert.ok(indexes().includes(22) && indexes()[0] > 0,
      `the middle scroll mounts its own window: ${indexes()}`);

    region().props.onKeyDown({
      code: 'End', currentTarget: scrollerElement, preventDefault() { prevented++; }, stopPropagation() {},
    });
    assert.equal(prevented, 1, 'End reaches the strip navigation handler');
    assert.ok(indexes().includes(59), `End mounts the last cell: ${indexes()}, scrollLeft=${scrollLeft}`);
    assert.equal(scrollLeft, 7360, `End reveals the last cell, focused=${focusedIndex}`);
    assert.equal(focusedIndex, 59);
    assert.ok(indexes().includes(focusedIndex),
      `the focused End cell remains mounted after measurement: ${indexes()}`);

    const active = new HTMLElement();
    active.closest = () => ({ dataset: { stripIndex: '59' } });
    document.activeElement = active;
    scrollLeft = 0;
    region().props.onScroll();
    assert.equal(scrollerFocused, 1, 'scrolling the focused cell out moves focus to the scroller');
    assert.equal(document.activeElement, scrollerElement);
    assert.ok(!indexes().includes(59), 'the old focused cell has left the mounted window');

    region().props.onKeyDown({
      code: 'End', currentTarget: scrollerElement, preventDefault() { prevented++; }, stopPropagation() {},
    });
    assert.equal(prevented, 2);
    assert.equal(focusedIndex, 59, 'End still works from the scroller');
    assert.ok(indexes().includes(59), 'the last cell is mounted again after keyboard navigation');
  } finally {
    document.activeElement = originalActiveElement;
    if (originalGetComputedStyle === undefined) delete globalThis.getComputedStyle;
    else globalThis.getComputedStyle = originalGetComputedStyle;
    m.unmount();
  }
});

test('window scroll moves focus to the scroller only when the focused child leaves', () => {
  const original = document.activeElement;
  const element = new HTMLElement(), active = new HTMLElement();
  let index = 50, focused = 0;
  element.contains = () => true;
  element.focus = () => { focused++; document.activeElement = element; };
  active.closest = (selector) => ({
    dataset: selector === '[data-strip-index]' ? { stripIndex: String(index) } : { geotagRowIndex: String(index) },
  });
  try {
    document.activeElement = active;
    geotagFocusScrollerOutside(element, 0, 10);
    assert.equal(focused, 1, 'an outside row moves focus to the scroller');
    assert.equal(document.activeElement, element);

    index = 5; focused = 0; document.activeElement = active;
    geotagFocusScrollerOutside(element, 0, 10);
    assert.equal(focused, 0, 'a mounted focused row keeps its own focus');
    assert.equal(document.activeElement, active);

    index = 50; document.activeElement = active;
    geotagFocusScrollerOutside(element, 0, 10, 'strip');
    assert.equal(focused, 1, 'an outside strip cell uses the same scroller fallback');

    focused = 0; document.activeElement = active; element.contains = () => false;
    geotagFocusScrollerOutside(element, 0, 10);
    assert.equal(focused, 0, 'focus outside this list is left alone');
  } finally { document.activeElement = original; }
});

test('draft scrolling moves focus from an unmounting row to its scroller', () => {
  resetGeotag();
  const photos = Array.from({ length: 200 }, (_, i) => photo(i + 1, `p${i}.jpg`));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const runId = store.beginGeotagRun('apply');
  for (const p of photos) store.recordGeotagOutcome(geotagTargetKey(p), { status: 'failed', reason: 'write-failed' }, runId);
  store.finishGeotagRun(runId);
  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  const original = document.activeElement;
  const active = new HTMLElement();
  active.closest = () => ({ dataset: { geotagRowIndex: '0' } });
  let focused = 0;
  const element = {
    scrollTop: 0, clientHeight: 200, contains: () => true, querySelectorAll: () => [],
    focus: () => { focused++; document.activeElement = element; },
  };
  try {
    const list = findAll(m.tree, (n) => n.props?.className === 'geotag-targets')[0];
    list.props.ref(element);
    document.activeElement = active;
    list.props.onScroll({ currentTarget: element });
    assert.equal(focused, 0, 'row zero is inside the initial window');
    element.scrollTop = 3000;
    list.props.onScroll({ currentTarget: element });
    assert.equal(focused, 1, 'row zero leaves the middle window, so the scroller receives focus');
    assert.equal(document.activeElement, element);
  } finally {
    document.activeElement = original;
    m.unmount();
  }
});

test('Review header resize updates anchoring without reopening the dialog', () => {
  resetGeotag();
  const photos = Array.from({ length: 100 }, (_, i) => photo(i + 1, `p${i}.jpg`));
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const groupId = store.geotagState().draft.groups[0].id;
  const OriginalObserver = globalThis.ResizeObserver;
  const observers = [];
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(element) { this.element = element; }
    disconnect() { this.disconnected = true; }
  };
  const spies = { apply: [], undo: [], reread: [] };
  const m = mount(GeotagPanel, panelProps(photos, spies));
  const heading = () => findAll(m.tree, (n) => n.props?.['data-geotag-draft-main'] === groupId)[0];
  const scroll = () => findAll(m.tree, (n) => n.props?.className === 'geotag-review-scroll')[0];
  try {
    heading().props.onClick();
    m.rerender();
    const element = { scrollTop: 0, clientHeight: 200, scrollHeight: 3040, querySelectorAll: () => [] };
    scroll().props.ref(element);
    const header = { offsetHeight: 40 };
    const head = findAll(scroll(), (n) => n.type === 'thead')[0];
    head.props.ref(header);
    const observer = observers.find((candidate) => candidate.element === header);
    assert.ok(observer, 'the actual thead is observed for resize');
    element.scrollTop = 100;
    scroll().props.onScroll({ currentTarget: element });

    header.offsetHeight = 70;
    observer.callback();
    const row = findAll(scroll(), (n) => n.type === 'tr' && n.props?.['data-geotag-row-index'] === 1)[0];
    assert.ok(row, 'the boundary row remains mounted after header resize');
    row.props.ref({ offsetHeight: 45 });
    assert.equal(element.scrollTop, 100,
      'with header 70, row start 30 is exactly the top and must not anchor as above it');
    head.props.ref(null);
    assert.equal(observer.disconnected, true, 'closing Review disconnects only the header observer');
  } finally {
    m.unmount();
    globalThis.ResizeObserver = OriginalObserver;
  }
});

test('the not-in-view count keeps the path+version rule and the imgid fallback', () => {
  resetGeotag();
  const photos = [photo(1, 'a.jpg'), photo(2, 'b.jpg'), photo(3, 'c.jpg')];
  assert.equal(store.stageGeotagDraft({ proposed: PROPOSED, photos, epoch: 7 }), true);
  const spies = { apply: [], undo: [], reread: [] };
  // the view shows b.jpg by path+version; a path-less legacy row matches a.jpg by imgid
  const view = [photo(2, 'b.jpg'), { imgid: 1, filename: 'legacy.jpg' }];
  const m = mount(GeotagPanel, { ...panelProps(photos, spies), view });
  try {
    globalThis.__tCalls = [];
    m.rerender();
    assert.equal(tCalls('geotag.notInView').at(-1)?.n, 1,
      'only c.jpg is missing: path+version wins and the imgid fallback covers the path-less row');
  } finally { m.unmount(); }
});
