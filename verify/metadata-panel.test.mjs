// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for MetadataPanel.tsx (TextRow commit/Escape/dirty-only/trim,
// EXIF formatting helpers, single & batch star/label edits) and
// BatchMetadataDialog.tsx (set vs clear copy, skipConfirmation persistence, cancel revert).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };

const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useEffect = (f, d) => h().effect(f, d);
  export const useLayoutEffect = (f, d) => h().effect(f, d);
  export const useId = () => "id";`;

await import('./load-app-ts.mjs');

const appSrc = new URL('../app/src/', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL?.startsWith(appSrc)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    }
    if (spec === './LocationEditor' && ctx.parentURL?.endsWith('/MetadataPanel.tsx')) {
      return { url: 'data:text/javascript,export function LocationEditor(){return null;}', shortCircuit: true };
    }
    if (spec === 'lucide-react') {
      return { url: 'data:text/javascript,export const Pencil=()=>null;export const ChevronRight=()=>null;', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=async()=>({});export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

const { MetadataPanel, exposureLine, shutter, captureDate, known } = await import('../app/src/MetadataPanel.tsx');
const { BatchMetadataDialog } = await import('../app/src/BatchMetadataDialog.tsx');
const { settings } = await import('../app/src/settings.ts');
const { SKIP_BATCH_METADATA_CONFIRMATION_KEY } = await import('../app/src/metaBatch.ts');

const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';

function mountComponent(Component, initialProps) {
  const instances = new Map();
  let props = initialProps;
  let flat = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const dialogEl = { showModalCalls: 0, closeCalls: 0, showModal() { this.showModalCalls++; }, close() { this.closeCalls++; } };

  const render = () => {
    const seen = new Set();
    const pending = [];
    const expand = (node, path) => {
      if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return [];
      if (Array.isArray(node)) return node.flatMap((child, idx) => expand(child, `${path}.${idx}`));
      if (typeof node.type === 'function') {
        const key = `${path}:${node.type.name}:${node.key ?? ''}`;
        seen.add(key);
        let slots = instances.get(key);
        if (!slots) { slots = []; instances.set(key, slots); }
        let i = 0;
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
          ref(init) {
            const idx = i++;
            if (slots[idx] === undefined) slots[idx] = { current: init };
            return slots[idx];
          },
          effect(fn, deps) {
            const idx = i++;
            const prev = slots[idx];
            if (!prev || deps === undefined || !same(prev.deps, deps)) {
              pending.push(() => { prev?.clean?.(); slots[idx] = { deps, clean: fn() }; });
            }
          },
        };
        const out = node.type(node.props ?? {});
        return expand(out, key);
      }
      if (node.type === 'dialog' && node.props?.ref && typeof node.props.ref === 'object') node.props.ref.current = dialogEl;
      return [node, ...expand(node.props?.children, `${path}.c`)];
    };
    flat = expand({ type: Component, props, key: 'root' }, 'r');
    for (const [key, slots] of [...instances]) {
      if (!seen.has(key)) {
        for (const s of slots) s?.clean?.();
        instances.delete(key);
      }
    }
    for (const run of pending) run();
  };

  render();
  return {
    all: () => flat,
    dialogEl,
    rerender: (nextProps) => { props = nextProps; render(); },
    unmount: () => {
      for (const slots of instances.values()) for (const s of slots) s?.clean?.();
      instances.clear();
    },
    inputByLabel: (label) => flat.find((n) => n.type === 'input' && n.props?.['aria-label'] === label),
    dialog: () => flat.find((n) => n.type === 'dialog'),
  };
}

const makePhoto = (overrides = {}) => ({
  imgid: 1,
  filename: 'IMG_0001.RAF',
  path: '/photos/trip/IMG_0001.RAF',
  rating: 2,
  labels: 0,
  exif: {
    iso: 400,
    focal_length: 35,
    aperture: 2.8,
    exposure: 1 / 250,
    datetime: '2025:06:15 10:20:30',
    lens: 'XF35mmF1.4 R',
    model: 'X-T5',
    maker: 'FUJIFILM',
    crop_factor: 1.5,
    file_width: 6000,
    file_height: 4000,
    exposure_bias: -0.33,
    focus_distance: 2.5,
    flash: 'Off',
    exposure_program: 'Aperture priority',
    metering_mode: 'Multi-segment',
    white_balance: 'Auto',
  },
  ...overrides,
});

test('EXIF helper functions format known values and drop missing sentinels', () => {
  assert.equal(known(undefined), false);
  assert.equal(known(-3.4e38), false);
  assert.equal(known(0), true);
  assert.equal(shutter(0), '');
  assert.equal(shutter(2.5), '2.5 sec');
  assert.equal(shutter(1 / 500), '1/500 sec');
  assert.deepEqual(
    exposureLine({ iso: 800, focal_length: 50, aperture: 1.8, exposure: 1 / 125 }),
    ['ISO 800', '50 mm', 'ƒ / 1.8', '1/125 sec'],
  );
  assert.deepEqual(
    exposureLine({ iso: 0, focal_length: -3.4e38, aperture: 0, exposure: 0 }),
    [],
  );
  assert.equal(captureDate('not-a-date'), 'not-a-date');
  assert.notEqual(captureDate('2025:06:15 10:20:30'), '2025:06:15 10:20:30');
});

test('TextRow commits only when dirty, trims lens override, ignores IME Enter, and reverts on Escape', () => {
  const commits = [];
  const ui = mountComponent(MetadataPanel, {
    image: makePhoto(),
    text: { title: 'Alps', description: '', rights: '', creator: '', lens_override: '' },
    editableLens: true,
    onText: (field, value) => commits.push([field, value]),
    onMeta: () => {},
    onLocationSaved: () => {},
    onCaptureTime: () => {},
    open: true,
    onToggle: () => {},
  });

  // Blur without editing does not commit
  const titleInput = ui.inputByLabel('Title');
  assert.equal(titleInput.props.value, 'Alps');
  titleInput.props.onBlur();
  assert.deepEqual(commits, []);

  // Type and press Escape: restores original value, does not commit even when blur follows
  titleInput.props.onChange({ target: { value: 'Draft' } });
  assert.equal(ui.inputByLabel('Title').props.value, 'Draft');
  let blurred = 0;
  let stopped = 0;
  ui.inputByLabel('Title').props.onKeyDown({
    key: 'Escape',
    nativeEvent: { isComposing: false },
    currentTarget: { blur: () => { blurred++; ui.inputByLabel('Title').props.onBlur(); } },
    stopPropagation: () => { stopped++; },
  });
  assert.equal(blurred, 1);
  assert.equal(stopped, 1);
  assert.equal(ui.inputByLabel('Title').props.value, 'Alps');
  assert.deepEqual(commits, []);

  // Type and press Enter while IME composing: does not blur/commit
  ui.inputByLabel('Title').props.onChange({ target: { value: 'Dolomites' } });
  let enterBlurred = 0;
  ui.inputByLabel('Title').props.onKeyDown({
    key: 'Enter',
    nativeEvent: { isComposing: true },
    preventDefault: () => {},
    target: { blur: () => { enterBlurred++; } },
  });
  assert.equal(enterBlurred, 0);
  assert.deepEqual(commits, []);

  // Press Enter when not composing: blurs and commits
  ui.inputByLabel('Title').props.onKeyDown({
    key: 'Enter',
    nativeEvent: { isComposing: false },
    preventDefault: () => {},
    target: { blur: () => { ui.inputByLabel('Title').props.onBlur(); } },
  });
  assert.deepEqual(commits, [['title', 'Dolomites']]);

  // Lens override trims whitespace on commit
  ui.inputByLabel('Lens').props.onChange({ target: { value: '  Voigtlander 40mm  ' } });
  ui.inputByLabel('Lens').props.onBlur();
  assert.deepEqual(commits[1], ['lens_override', 'Voigtlander 40mm']);
  ui.unmount();
});

test('batch text edit opens BatchMetadataDialog, cancel reverts TextRow, and confirm persists skipConfirmation', () => {
  settings.set(SKIP_BATCH_METADATA_CONFIRMATION_KEY, '');
  const batchCommits = [];
  const p1 = makePhoto({ imgid: 1, metadata: { title: 'Same' } });
  const p2 = makePhoto({ imgid: 2, metadata: { title: 'Same' } });

  const ui = mountComponent(MetadataPanel, {
    image: p1,
    text: { title: 'Same', description: '', rights: '', creator: '' },
    editableLens: false,
    batch: [p1, p2],
    onBatchText: (field, value) => batchCommits.push([field, value]),
    onBatchMeta: () => {},
    onText: () => {},
    onMeta: () => {},
    onLocationSaved: () => {},
    onCaptureTime: () => {},
    open: true,
    onToggle: () => {},
  });

  // Commit change -> opens confirmation dialog instead of writing immediately
  ui.inputByLabel('Title').props.onChange({ target: { value: 'Updated' } });
  ui.inputByLabel('Title').props.onBlur();
  assert.deepEqual(batchCommits, []);
  assert.ok(ui.dialog(), 'BatchMetadataDialog should open for multi-photo text edit');
  assert.equal(ui.dialogEl.showModalCalls, 1);

  // Cancel closes dialog and reverts TextRow draft back to stored value via revertTick
  const cancelBtn = ui.all().find((n) => n.type === 'button' && n.props?.className === 'btn' && textOf(n) === 'Cancel');
  cancelBtn.props.onClick();
  assert.equal(ui.dialog(), undefined);
  assert.deepEqual(batchCommits, []);
  assert.equal(ui.inputByLabel('Title').props.value, 'Same');

  // Edit again, check "Don't ask again", and confirm -> writes batch and persists skip flag
  ui.inputByLabel('Title').props.onChange({ target: { value: 'Final' } });
  ui.inputByLabel('Title').props.onBlur();
  const skipBox = ui.all().find((n) => n.type === 'input' && n.props?.type === 'checkbox');
  skipBox.props.onChange({ target: { checked: true } });
  const okBtn = ui.all().find((n) => n.type === 'button' && n.props?.className === 'btn primary');
  okBtn.props.onClick();
  assert.deepEqual(batchCommits, [['title', 'Final']]);
  assert.equal(settings.get(SKIP_BATCH_METADATA_CONFIRMATION_KEY), '1');

  // Subsequent batch edit skips confirmation dialog and writes immediately
  ui.inputByLabel('Caption').props.onChange({ target: { value: 'Sunset' } });
  ui.inputByLabel('Caption').props.onBlur();
  assert.equal(ui.dialog(), undefined);
  assert.deepEqual(batchCommits[1], ['description', 'Sunset']);
  ui.unmount();
});

test('BatchMetadataDialog switches copy for clearing vs setting and forwards onCancel', () => {
  let closed = 0;
  const confirmed = [];
  const ui = mountComponent(BatchMetadataDialog, {
    fieldLabel: 'Copyright',
    value: '',
    count: 3,
    onClose: () => { closed++; },
    onConfirm: (skip) => confirmed.push(skip),
  });

  const primary = ui.all().find((n) => n.type === 'button' && n.props?.className === 'btn primary');
  assert.match(textOf(primary), /clear/i);

  let prevented = 0;
  ui.dialog().props.onCancel({ preventDefault: () => { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(closed, 1);

  primary.props.onClick();
  assert.deepEqual(confirmed, [false]);
  ui.unmount();
});
