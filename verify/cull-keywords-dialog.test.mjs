// SPDX-License-Identifier: GPL-3.0-or-later
// CullKeywordsDialog: snapshot filtering (skips remote photos, keeps remote videos),
// everywhere/per-row typing & chip toggling, Escape-in-input guard, Apply + Undo flow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

let timers = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.window ??= globalThis;
window.setTimeout = (fn, ms) => { const id = timers.length + 1; timers.push({ id, fn, ms, cleared: false }); return id; };
window.clearTimeout = (id) => { const t = timers.find((x) => x.id === id); if (t) t.cleared = true; };
globalThis.document ??= { body: { nodeType: 1 }, activeElement: null, documentElement: { lang: '', dir: '' } };
globalThis.IntersectionObserver ??= class { observe() {} disconnect() {} };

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
function memo(fn, deps) {
  const slots = activeSlots, idx = cursor++, prev = slots[idx];
  if (!prev || !deps || !sameDeps(prev.deps, deps)) { const val = fn(); slots[idx] = { deps, val }; return val; }
  return prev.val;
}
const reactStub = {
  useState: state, useRef: ref, useMemo: memo,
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
  Fragment: Symbol.for('react.fragment'),
};

await import('./load-app-ts.mjs');

const stateMock = {
  plan: null,
  entries: new Map(),
  scores: new Map(),
  toast: null,
  keywordUndo: null,
  remembered: [],
  metaCalls: [],
  videoMetaCalls: [],
};

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react') return { url: 'stub:react', shortCircuit: true };
    if (spec === 'react/jsx-runtime') return { url: 'stub:jsx', shortCircuit: true };
    if (spec === 'lucide-react') return { url: 'stub:lucide', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'stub:immporter', shortCircuit: true };
    if (spec === './commands') return { url: 'stub:commands', shortCircuit: true };
    if (spec === './CullEditDialogs') return { url: 'stub:CullEditDialogs', shortCircuit: true };
    if (spec === './cullEdits') return { url: 'stub:cullEdits', shortCircuit: true };
    if (spec === './cullStore') return { url: 'stub:cullStore', shortCircuit: true };
    if (spec === './FrameImage') return { url: 'stub:FrameImage', shortCircuit: true };
    if (spec === './Keywording') return { url: 'stub:Keywording', shortCircuit: true };
    if (spec === './keywordScores') return { url: 'stub:keywordScores', shortCircuit: true };
    if (spec === './KeywordSuggestions') return { url: 'stub:KeywordSuggestions', shortCircuit: true };
    if (spec === './keywordLanguage') return { url: 'stub:keywordLanguage', shortCircuit: true };
    if (spec === './VideoMedia') return { url: 'stub:VideoMedia', shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === 'stub:react') return { format: 'module', shortCircuit: true, source: 'export const { useState, useRef, useMemo, useEffect, Fragment } = globalThis.__react;' };
    if (url === 'stub:jsx') return { format: 'module', shortCircuit: true, source: 'export const Fragment = Symbol.for("react.fragment"); export const jsx = (type, props, key) => ({ type, props, key }); export const jsxs = jsx;' };
    if (url === 'stub:lucide') return { format: 'module', shortCircuit: true, source: 'export const Check = () => null; export const X = () => null;' };
    if (url === 'stub:immporter') return { format: 'module', shortCircuit: true, source: 'export const api = {};' };
    if (url === 'stub:commands') return {
      format: 'module', shortCircuit: true,
      source: `export const commands = {
        meta: async (id) => { globalThis.__m.metaCalls.push(id); return { image: { keywords: [] } }; },
        videoMetadata: async (...args) => { globalThis.__m.videoMetaCalls.push(args); return { keywords: [] }; },
      };`,
    };
    if (url === 'stub:CullEditDialogs') return { format: 'module', shortCircuit: true, source: 'export const Modal = (p) => ({ type: "modal", props: p });' };
    if (url === 'stub:cullEdits') return { format: 'module', shortCircuit: true, source: 'export const reviewBridge = () => ({ entry: (d) => globalThis.__m.entries.get(d.id) });' };
    if (url === 'stub:cullStore') return {
      format: 'module', shortCircuit: true,
      source: `
        export const cullState = () => ({ plan: globalThis.__m.plan, keywordUndo: globalThis.__m.keywordUndo });
        export const clearToast = () => { globalThis.__m.toast = null; };
        export const showToast = (t) => { globalThis.__m.toast = t; };
        export const setKeywordUndo = (fn) => { globalThis.__m.keywordUndo = fn; };
        export const undoKeywords = async () => { const fn = globalThis.__m.keywordUndo; globalThis.__m.keywordUndo = null; if (fn) await fn(); };
      `,
    };
    if (url === 'stub:FrameImage') return { format: 'module', shortCircuit: true, source: 'export const FrameImage = () => null;' };
    if (url === 'stub:Keywording') return {
      format: 'module', shortCircuit: true,
      source: `
        export const KeywordInput = (p) => ({ type: "keyword-input", props: p });
        export const loadExcludedKeywords = () => new Set();
        export const loadRecentKeywords = () => [];
        export const parseKeyword = (s) => s.trim();
        export const rememberKeywords = (ks) => globalThis.__m.remembered.push(...ks);
      `,
    };
    if (url === 'stub:keywordScores') return {
      format: 'module', shortCircuit: true,
      source: 'export const readScores = async (_asked, _fn, cb) => { cb(new Map(globalThis.__m.scores)); };',
    };
    if (url === 'stub:KeywordSuggestions') return { format: 'module', shortCircuit: true, source: 'export const dismissedKeywords = () => new Set();' };
    if (url === 'stub:keywordLanguage') return { format: 'module', shortCircuit: true, source: 'export const keywordScores = async () => [];' };
    if (url === 'stub:VideoMedia') return { format: 'module', shortCircuit: true, source: 'export const videoIdentity = (e) => [e.path];' };
    return next(url, ctx);
  },
});

globalThis.__react = reactStub;
globalThis.__m = stateMock;

const { CullKeywordsDialog } = await import('../app/src/CullKeywordsDialog.tsx');

function expand(node, store, path = 'root') {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((c, i) => expand(c, store, `${path}[${c?.key ?? i}]`));
  if (typeof node.type === 'function') {
    const k = `${path}:${node.type.name}:${node.key ?? ''}`;
    if (!store.has(k)) store.set(k, []);
    const prevSlots = activeSlots, prevCursor = cursor;
    activeSlots = store.get(k);
    cursor = 0;
    const out = node.type(node.props);
    activeSlots = prevSlots;
    cursor = prevCursor;
    return expand(out, store, k);
  }
  if (node.props?.children !== undefined) {
    return { ...node, props: { ...node.props, children: expand(node.props.children, store, path) } };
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
const flush = () => new Promise((r) => realSetTimeout(r, 0));

function mount(props) {
  const store = new Map();
  timers = [];
  let tree = null;
  const render = () => {
    pendingEffects = [];
    tree = expand({ type: CullKeywordsDialog, props, key: null }, store);
    const effs = pendingEffects;
    pendingEffects = [];
    for (const run of effs) run();
    return tree;
  };
  rerender = render;
  render();
  return {
    get tree() { return tree; },
    unmount() { for (const s of store.values()) for (const slot of s) slot?.clean?.(); rerender = null; },
  };
}

test('CullKeywordsDialog skips remote photos, applies typed keywords, registers Undo, and guards Escape in inputs', async () => {
  stateMock.entries = new Map([
    [1, { imgid: 1, path: '/trip/a.jpg', filename: 'a.jpg', version: 0, keywords: [], exif: { datetime: '2026:05:01 10:00:00' } }],
    [2, { imgid: -2, path: 'immich://remote-photo', filename: 'remote.jpg', version: 0, keywords: [] }],
    [3, { imgid: -3, path: 'immich://remote-video', filename: 'clip.mp4', version: 0, keywords: [], media: 'video' }],
  ]);
  stateMock.plan = {
    session: { id: 10 },
    decisions: [
      { id: 1, status: 'keep', group: 1, best: true, captured: 1000 },
      { id: 2, status: 'keep', group: 1, best: false, captured: 1001 },
      { id: 3, status: 'keep', group: null, best: false, captured: 2000 },
    ],
    sets: [{ id: 1, origin: 'auto' }],
  };
  stateMock.scores = new Map([[1, { analyzed: true, words: [] }]]);
  stateMock.toast = null;
  stateMock.keywordUndo = null;
  stateMock.remembered = [];
  stateMock.metaCalls = [];
  stateMock.videoMetaCalls = [];

  const written = [];
  let closed = 0;
  const m = mount({
    access: {
      all: [...stateMock.entries.values()],
      known: ['vacation', 'sunset'],
      write: async (changes) => {
        written.push(changes);
        return changes.map(() => ({ status: 'fulfilled', value: null }));
      },
    },
    onClose: () => { closed++; },
  });

  // Trigger the 50ms readScores timer.
  assert.equal(timers.length, 1);
  timers[0].fn();
  await flush();

  // Remote photo (#2) was excluded; Set 1 has only photo #1, and singles row has remote video #3.
  const rows = findAll(m.tree, (n) => n.type === 'section' && n.props.className === 'cull-kw-row');
  assert.equal(rows.length, 2);

  // Apply starts disabled until a keyword is added.
  const applyBtn = () => findAll(m.tree, (n) => n.type === 'button' && n.props.className === 'btn primary')[0];
  assert.equal(applyBtn().props.disabled, true);

  // keepEscape stops Escape propagation when focused input has text, and allows it when empty.
  const body = findAll(m.tree, (n) => n.props?.className === 'modal-body')[0];
  let stopped = 0;
  body.props.onKeyDown({ key: 'Escape', target: { tagName: 'INPUT', value: 'trip' }, stopPropagation() { stopped++; } });
  body.props.onKeyDown({ key: 'Escape', target: { tagName: 'INPUT', value: '' }, stopPropagation() { stopped++; } });
  assert.equal(stopped, 1);

  // Add "vacation" to "Apply to every photo" -> enables Apply for both kept items (photo #1 and remote video #3).
  const everyInput = findAll(m.tree, (n) => n.type === 'keyword-input')[0];
  everyInput.props.onAdd(['  vacation  ']);
  assert.equal(applyBtn().props.disabled, false);

  await applyBtn().props.onClick();
  await flush();
  assert.equal(closed, 1);
  assert.deepEqual(stateMock.metaCalls, [1]);
  assert.deepEqual(stateMock.videoMetaCalls, [['immich://remote-video']]);
  assert.deepEqual(stateMock.remembered, ['vacation']);
  assert.equal(written.length, 1);
  assert.equal(written[0].length, 2);
  assert.ok(stateMock.keywordUndo, 'successful apply must register keywordUndo');
  assert.ok(stateMock.toast?.onUndo, 'toast must offer Undo');

  // Invoke Undo via toast -> removes keywords via write().
  await stateMock.toast.onUndo();
  assert.equal(written.length, 2);
  assert.deepEqual(written[1].map((c) => c.remove), [['vacation'], ['vacation']]);
  m.unmount();
});
