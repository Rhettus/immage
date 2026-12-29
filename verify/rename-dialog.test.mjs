// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for RenameDialog.tsx: single vs multi-group defaults,
// stack/companion stem mapping with {originalname}/{seq}, lazy metadata fetch
// for {title}, debounced rename_preview, changed-only apply, and error states.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const timers = new Map();
let nextTid = 1;
globalThis.setTimeout = (fn) => { const id = nextTid++; timers.set(id, fn); return id; };
globalThis.clearTimeout = (id) => { timers.delete(id); };
globalThis.requestAnimationFrame = (fn) => { fn(); return 0; };
globalThis.window = globalThis;
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };
const runTimers = () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } };
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

const calls = [];
let invokeHandler = async () => ({});
globalThis.__invoke = async (cmd, args) => {
  calls.push([cmd, args]);
  return invokeHandler(cmd, args);
};

const component = new URL('../app/src/RenameDialog.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useMemo = (f, d) => h().memo(f, d);
  export const useEffect = (f, d) => h().effect(f, d);`;

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { RenameDialog } = await import(component);

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';

function mount(initialProps) {
  const slots = [];
  let props = initialProps;
  let tree = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const render = () => {
    let i = 0;
    const pending = [];
    globalThis.__hooks = {
      state(init) {
        const idx = i++;
        if (slots[idx] === undefined) slots[idx] = typeof init === 'function' ? init() : init;
        return [slots[idx], (v) => {
          const next = typeof v === 'function' ? v(slots[idx]) : v;
          if (Object.is(next, slots[idx])) return;
          slots[idx] = next;
          render();
        }];
      },
      ref(init) { const idx = i++; if (slots[idx] === undefined) slots[idx] = { current: init }; return slots[idx]; },
      memo(fn, deps) {
        const idx = i++;
        const prev = slots[idx];
        if (prev && same(prev.deps, deps)) return prev.value;
        const value = fn();
        slots[idx] = { deps, value };
        return value;
      },
      effect(fn, deps) {
        const idx = i++;
        const prev = slots[idx];
        if (!prev || !same(prev.deps, deps)) pending.push(() => { prev?.clean?.(); slots[idx] = { deps, clean: fn() }; });
      },
    };
    tree = nodes(RenameDialog(props));
    for (const run of pending) run();
  };
  render();
  return {
    all: () => tree,
    input: () => tree.find((n) => n.type === 'input' && n.props?.className === 'field'),
    button: (cls) => tree.find((n) => n.type === 'button' && n.props?.className === cls),
    alerts: () => tree.filter((n) => n.props?.role === 'alert').map(textOf),
    table: () => tree.find((n) => n.type === 'table'),
    example: () => textOf(tree.find((n) => n.props?.className === 'rename-example')),
  };
}

const photo = (imgid, filename) => ({
  imgid,
  filename,
  path: `/photos/${filename}`,
  exif: { datetime: '2025:06:15 10:20:30', camera: 'X-T5', lens: '35mm', focal: '35', aperture: '2.0', shutter: '1/250', iso: '160' },
});

test('single photo strips extension, stays disabled while unchanged, and applies only changed items', async () => {
  calls.length = 0;
  timers.clear();
  invokeHandler = async (cmd, args) => {
    if (cmd === 'rename_preview') {
      return {
        rows: args.items.map((it) => ({
          imgid: it.imgid,
          oldPath: it.path,
          newPath: `/photos/${it.stem}${it.path.slice(it.path.lastIndexOf('.'))}`,
          error: null,
        })),
      };
    }
    return {};
  };

  let closed = 0;
  const applied = [];
  const view = mount({
    groups: [[photo(1, 'IMG_0001.CR3')]],
    onApply: async (items) => {
      applied.push(items);
      return items.map((it) => ({ imgid: it.imgid, oldPath: it.path, newPath: `/photos/${it.stem}.CR3`, error: null }));
    },
    onClose: () => { closed++; },
  });

  assert.equal(view.input().props.value, 'IMG_0001');
  runTimers();
  await flush();
  // Unchanged name keeps Apply disabled.
  assert.equal(view.button('btn primary').props.disabled, true);

  view.input().props.onChange({ target: { value: 'sunset' } });
  runTimers();
  await flush();
  assert.equal(view.button('btn primary').props.disabled, false);
  assert.match(view.example(), /sunset\.CR3/);

  await view.button('btn primary').props.onClick();
  await flush();
  assert.deepEqual(applied, [[{ imgid: 1, path: '/photos/IMG_0001.CR3', stem: 'sunset' }]]);
  assert.equal(closed, 1);
});

test('multi-group stacks expand {originalname}-{seq} per group and align companion stems', async () => {
  calls.length = 0;
  timers.clear();
  invokeHandler = async (cmd, args) => {
    if (cmd === 'rename_preview') {
      return {
        rows: args.items.map((it) => ({
          imgid: it.imgid,
          oldPath: it.path,
          newPath: `/photos/${it.stem}${it.path.slice(it.path.lastIndexOf('.'))}`,
          error: null,
        })),
      };
    }
    return {};
  };

  const groups = [
    [photo(1, 'IMG_0001.CR3'), photo(2, 'IMG_0001.JPG')],
    [photo(3, 'IMG_0002.CR3')],
  ];
  const view = mount({ groups, onApply: async () => [], onClose: () => {} });
  assert.equal(view.input().props.value, '{originalname}-{seq}');

  runTimers();
  await flush();
  const previewCall = calls.find(([c]) => c === 'rename_preview');
  assert.ok(previewCall, 'rename_preview called after debounce');
  assert.deepEqual(previewCall[1].items, [
    { imgid: 1, path: '/photos/IMG_0001.CR3', stem: 'IMG_0001-001' },
    { imgid: 2, path: '/photos/IMG_0001.JPG', stem: 'IMG_0001-001' },
    { imgid: 3, path: '/photos/IMG_0002.CR3', stem: 'IMG_0002-002' },
  ]);
});

test('metadata token {title} fetches commands.meta before previewing expanded stems', async () => {
  calls.length = 0;
  timers.clear();
  invokeHandler = async (cmd, args) => {
    if (cmd === 'meta') {
      return { image: { metadata: { title: args.imgid === 1 ? 'Alps' : 'Lake', caption: '', creator: '', copyright: '' } } };
    }
    if (cmd === 'rename_preview') {
      return {
        rows: args.items.map((it) => ({
          imgid: it.imgid,
          oldPath: it.path,
          newPath: `/photos/${it.stem}.CR3`,
          error: null,
        })),
      };
    }
    return {};
  };

  const view = mount({
    groups: [[photo(1, 'A.CR3')], [photo(2, 'B.CR3')]],
    onApply: async () => [],
    onClose: () => {},
  });
  // Switch pattern to include {title} before initial debounce fires.
  view.input().props.onChange({ target: { value: '{title}-{seq}' } });
  await flush();
  runTimers();
  await flush();

  const metaCalls = calls.filter(([c]) => c === 'meta').map(([, a]) => a.imgid);
  assert.deepEqual(metaCalls, [1, 2]);
  const previewCall = calls.filter(([c]) => c === 'rename_preview').at(-1);
  assert.deepEqual(previewCall[1].items, [
    { imgid: 1, path: '/photos/A.CR3', stem: 'Alps-001' },
    { imgid: 2, path: '/photos/B.CR3', stem: 'Lake-002' },
  ]);
});

test('preview conflict disables Apply and partial apply failure keeps dialog open with outcome table', async () => {
  calls.length = 0;
  timers.clear();
  let failPreview = true;
  invokeHandler = async (cmd, args) => {
    if (cmd === 'rename_preview') {
      return {
        rows: args.items.map((it, idx) => ({
          imgid: it.imgid,
          oldPath: it.path,
          newPath: `/photos/${it.stem}.CR3`,
          error: failPreview && idx === 0 ? 'Already exists: /photos/A-1.CR3' : null,
        })),
      };
    }
    return {};
  };

  let closed = 0;
  const view = mount({
    groups: [[photo(1, 'A.CR3')], [photo(2, 'B.CR3')]],
    onApply: async (items) => [
      { imgid: items[0].imgid, oldPath: items[0].path, newPath: '/photos/X-1.CR3', error: null },
      { imgid: items[1].imgid, oldPath: items[1].path, newPath: '/photos/X-2.CR3', error: 'Invalid filename' },
    ],
    onClose: () => { closed++; },
  });

  runTimers();
  await flush();
  assert.equal(view.button('btn primary').props.disabled, true);
  assert.ok(view.alerts().some((a) => a.includes('/photos/A-1.CR3')), `expected conflict path in alert: ${view.alerts()}`);

  // Fix pattern so preview succeeds, then simulate partial failure in onApply.
  failPreview = false;
  view.input().props.onChange({ target: { value: 'X-{seq}' } });
  runTimers();
  await flush();
  assert.equal(view.button('btn primary').props.disabled, false);

  await view.button('btn primary').props.onClick();
  await flush();
  assert.equal(closed, 0, 'partial failure must keep dialog open');
  assert.ok(view.table(), 'outcome table should be rendered');
  assert.equal(view.button('btn primary'), undefined, 'Apply button hidden once outcome is shown');
});
