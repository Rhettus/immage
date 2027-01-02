// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for DenoiseDialog.tsx: persisted amount loading/clamping,
// preview fetch + error display, run/close/Escape/backdrop flows, batch counts,
// and shared-recipe (already denoised / missing base / undo) button states.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const listeners = new Map();
globalThis.window = globalThis;
globalThis.devicePixelRatio = 2;
globalThis.addEventListener = (type, fn) => {
  if (!listeners.has(type)) listeners.set(type, new Set());
  listeners.get(type).add(fn);
};
globalThis.removeEventListener = (type, fn) => { listeners.get(type)?.delete(fn); };
globalThis.requestAnimationFrame = () => 1;
globalThis.cancelAnimationFrame = () => {};
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };

const calls = [];
let invokeHandler = async () => new ArrayBuffer(16);
globalThis.__invoke = async (cmd, args) => {
  calls.push([cmd, args]);
  return invokeHandler(cmd, args);
};

const component = new URL('../app/src/DenoiseDialog.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useEffect = (f, d) => h().effect(f, d);`;

await import('./load-app-ts.mjs');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    }
    if (spec === './useDialogFocus' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,export const useDialogFocus=()=>({current:null});', shortCircuit: true };
    }
    if (spec === './Controls' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,export const Slider=()=>null;', shortCircuit: true };
    }
    if (spec === './Collapse' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,export const Collapse=()=>null,Chevron=()=>null;', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

const { DenoiseDialog } = await import(component);
const { settings } = await import('../app/src/settings.ts');

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

function mount(initialProps) {
  const slots = [];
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
      effect(fn, deps) {
        const idx = i++;
        const prev = slots[idx];
        if (!prev || deps === undefined || !same(prev.deps, deps)) {
          pending.push(() => { prev?.clean?.(); slots[idx] = { deps, clean: fn() }; });
        }
      },
    };
    tree = nodes(DenoiseDialog(initialProps));
    for (const run of pending) run();
  };
  render();
  return {
    all: () => tree,
    unmount: () => { for (const s of slots) s?.clean?.(); },
    slider: () => tree.find((n) => n.type === 'input' && n.props?.type === 'range'),
    buttons: () => tree.filter((n) => n.type === 'button'),
    backdrop: () => tree.find((n) => n.props?.className === 'modal-backdrop'),
    stateText: () => textOf(tree.find((n) => String(n.props?.className || '').includes('denoise-state'))),
  };
}

function fakePiece(w = 2, h = 2) {
  const count = w * h * 3;
  const buf = new ArrayBuffer(16 + 12 * count);
  const view = new DataView(buf);
  view.setUint32(0, w, true);
  view.setUint32(4, h, true);
  view.setFloat32(8, 0.25, true);
  view.setFloat32(12, 0.25, true);
  return buf;
}

test('loads persisted amount, fetches preview at DPR-scaled size, and persists new amount on run', async () => {
  calls.length = 0;
  listeners.clear();
  settings.set('immage.denoiseAmount', '65');
  invokeHandler = async (cmd) => cmd === 'ai_denoise_preview' ? fakePiece() : {};

  let prepared = 0;
  const ran = [];
  let closed = 0;
  const ui = mount({
    imgid: 42, path: '/raws/a.cr2',
    center: { u: 0.5, v: 0.4 },
    prepare: async () => { prepared++; },
    onRun: (choice) => ran.push(choice),
    onClose: () => { closed++; },
  });

  await flush();
  assert.equal(prepared, 1);
  assert.equal(ui.slider().props.value, 65);
  const previewCall = calls.find(([cmd]) => cmd === 'ai_denoise_preview');
  assert.ok(previewCall, 'expected ai_denoise_preview invocation');
  assert.deepEqual(previewCall[1], { u: 0.5, v: 0.4, size: 960, imgid: 42, path: '/raws/a.cr2', inplace: false, edits: [], mask: null });
  assert.equal(ui.stateText(), '', 'busy overlay clears after preview arrives');

  // Change slider and click primary Denoise button
  ui.slider().props.onChange({ target: { value: '82' } });
  assert.equal(ui.slider().props.value, 82);
  const primary = ui.buttons().find((b) => b.props.className === 'btn primary');
  primary.props.onClick();

  assert.deepEqual(ran, [{ amount: 82, detail: 0, sharpening: {} }]);
  assert.equal(closed, 1);
  assert.equal(settings.get('immage.denoiseAmount'), '82');
  ui.unmount();
});

test('invalid stored amount defaults to 100, preview failure shows error, and Escape/backdrop close', async () => {
  calls.length = 0;
  listeners.clear();
  settings.set('immage.denoiseAmount', '0');
  invokeHandler = async (cmd) => {
    if (cmd === 'ai_denoise_preview') throw new Error('GPU out of memory');
    return {};
  };

  let closed = 0;
  const ran = [];
  const ui = mount({
    imgid: 7,
    center: { u: 0.5, v: 0.5 },
    prepare: async () => {},
    onRun: (choice) => ran.push(choice),
    onClose: () => { closed++; },
  });

  await flush();
  assert.equal(ui.slider().props.value, 100, 'out-of-range 0 falls back to 100');
  assert.match(ui.stateText(), /GPU out of memory/);

  // Dispatch Escape on window
  for (const fn of [...(listeners.get('keydown') ?? [])]) fn({ key: 'Escape' });
  assert.equal(closed, 1);
  assert.deepEqual(ran, []);

  // Backdrop click on self closes; click on child does not
  const bd = ui.backdrop();
  bd.props.onPointerDown({ target: {}, currentTarget: bd });
  assert.equal(closed, 1);
  bd.props.onPointerDown({ target: bd, currentTarget: bd });
  assert.equal(closed, 2);
  ui.unmount();
});

test('a shared DNG previews its base from the saved denoise, and guards missing base / undo', async () => {
  calls.length = 0;
  listeners.clear();
  let undone = 0;
  let prepared = 0;

  // Missing base with removals: slider, primary, and Undo are all disabled
  const uiLocked = mount({
    imgid: 10,
    center: { u: 0.5, v: 0.5 },
    prepare: async () => { prepared++; },
    onRun: () => {},
    onClose: () => {},
    onUndo: () => { undone++; },
    shared: { denoise: 0.42, base_available: false, removals: [{ id: 1 }] },
  });
  await flush();
  assert.equal(prepared, 0, 'nothing to prepare without the base');
  assert.equal(calls.filter(([c]) => c === 'ai_denoise_preview').length, 0);
  assert.equal(uiLocked.slider().props.value, 42);
  assert.equal(uiLocked.slider().props.disabled, true);
  assert.equal(uiLocked.buttons().find((b) => b.props.className === 'btn primary').props.disabled, true);
  const undoBtnLocked = uiLocked.buttons().find((b) => textOf(b).toLowerCase().includes('undo'));
  assert.ok(undoBtnLocked, 'Undo button rendered when shared.denoise is set');
  assert.equal(undoBtnLocked.props.disabled, true, 'Undo disabled when base missing and removals present');
  uiLocked.unmount();

  // Missing base without removals: Undo stays enabled and invokes onUndo
  const uiUndoable = mount({
    imgid: 11,
    center: { u: 0.5, v: 0.5 },
    prepare: async () => {},
    onRun: () => {},
    onClose: () => {},
    onUndo: () => { undone++; },
    shared: { denoise: 0.75, base_available: false, removals: [] },
  });
  await flush();
  const undoBtn = uiUndoable.buttons().find((b) => textOf(b).toLowerCase().includes('undo'));
  assert.equal(undoBtn.props.disabled, false);
  undoBtn.props.onClick();
  assert.equal(undone, 1);
  uiUndoable.unmount();

  // with its base, the same preview as a raw's
  invokeHandler = async (cmd) => cmd === 'ai_denoise_preview' ? fakePiece() : {};
  const uiShared = mount({
    imgid: 12, center: { u: 0.5, v: 0.5 }, prepare: async () => { prepared++; }, onRun: () => {}, onClose: () => {},
    onUndo: () => {}, shared: { denoise: 0.75, detail: 0.2, base_available: true, removals: [] },
  });
  await flush();
  assert.equal(prepared, 1);
  assert.equal(calls.filter(([c]) => c === 'ai_denoise_preview').length, 1);
  assert.deepEqual(uiShared.all().filter((n) => n.type === 'input' && n.props?.type === 'range').map((r) => r.props.value), [75, 20]);
  uiShared.unmount();
});

test('batch mode passes preview path and renders count and skipped notes', async () => {
  calls.length = 0;
  listeners.clear();
  invokeHandler = async (cmd) => cmd === 'ai_denoise_preview' ? fakePiece() : {};

  const ui = mount({
    imgid: 99,
    path: '/raws/DSC0001.ARW',
    batch: { preview: { imgid: 99, path: '/raws/DSC0001.ARW' }, count: 5, skipped: 2 },
    center: { u: 0.3, v: 0.7 },
    prepare: async () => {},
    onRun: () => {},
    onClose: () => {},
  });
  await flush();

  const previewCall = calls.find(([c]) => c === 'ai_denoise_preview');
  assert.equal(previewCall[1].path, '/raws/DSC0001.ARW');
  const notes = ui.all().filter((n) => n.type === 'p' && n.props?.className === 'note-plain').map(textOf).join('\n');
  assert.match(notes, /\b5\b/);
  assert.match(notes, /\b2\b/);
  ui.unmount();
});

test('Enter runs the denoise, but on a button it is that button\'s own press, and without the base file it does nothing', () => {
  const press = (key, tagName) => { for (const fn of [...(listeners.get('keydown') ?? [])]) fn({ key, target: { tagName } }); };
  const open = (base_available) => {
    listeners.clear();
    const got = { ran: [], closed: 0 };
    got.ui = mount({
      imgid: 1, center: { u: 0.5, v: 0.5 }, prepare: async () => {}, shared: { denoise: 0.5, base_available, removals: [] },
      onRun: ({ amount }) => got.ran.push(amount), onClose: () => { got.closed++; }, onUndo: () => {},
    });
    return got;
  };
  const got = open(true);
  press('Enter', 'BUTTON');
  assert.deepEqual([got.ran, got.closed], [[], 0]);
  press('Enter', 'INPUT');
  assert.deepEqual([got.ran, got.closed], [[50], 1]);
  got.ui.unmount();
  const missing = open(false);
  press('Enter', 'BODY');
  assert.deepEqual([missing.ran, missing.closed], [[], 0]);
  press('Escape', 'BODY');
  assert.equal(missing.closed, 1);
  missing.ui.unmount();
});

test('in place: the same loupe, with Detail, the photo\'s Sharpening tried in the engine, and Undo', async () => {
  calls.length = 0;
  listeners.clear();
  invokeHandler = async (cmd) => cmd === 'ai_denoise_preview' ? fakePiece() : {};
  const ran = [];
  let undone = 0;
  const control = { id: 'usm_amount', label: 'Amount', min: 0, max: 100, step: 1, neutral: 0 };
  const ui = mount({
    imgid: 5, center: { u: 0.5, v: 0.5 }, prepare: async () => {}, onClose: () => {},
    onRun: (choice) => ran.push(choice), onUndo: () => { undone++; },
    inPlace: { on: true, amount: 70, detail: 20 },
    sharpening: { controls: [control], values: { usm_amount: 10 }, neutral: { usm_amount: 0 },
                  edits: (changed) => [{ op: 'sharpen', params: { amount: changed.usm_amount }, enabled: true }] },
  });
  await flush();
  const previews = () => calls.filter(([c]) => c === 'ai_denoise_preview').map(([, a]) => a);
  assert.equal(previews().length, 1, 'the loupe opens in place too');
  assert.equal(previews()[0].inplace, true);
  assert.deepEqual(previews()[0].edits, []);
  const ranges = () => ui.all().filter((n) => n.type === 'input' && n.props?.type === 'range');
  assert.deepEqual(ranges().map((r) => r.props.value), [70, 20], 'the photo\'s own Amount and Detail');

  ranges()[1].props.onChange({ target: { value: '35' } });
  await flush();
  assert.equal(previews().length, 1, 'Detail is mixed here, without the engine');

  const slider = ui.all().find((n) => n.props?.control === control);
  assert.equal(slider.props.value, 10);
  slider.props.onChange(40);
  slider.props.onChange(55);
  await new Promise((r) => setTimeout(r, 200));
  await flush();
  assert.equal(previews().length, 2, 'one render for a drag\'s last value');
  assert.deepEqual(previews()[1].edits, [{ op: 'sharpen', params: { amount: 55 }, enabled: true }]);

  ui.buttons().find((b) => textOf(b).toLowerCase().includes('undo')).props.onClick();
  assert.equal(undone, 1);
  ui.buttons().find((b) => b.props.className === 'btn primary').props.onClick();
  assert.deepEqual(ran, [{ amount: 70, detail: 35, sharpening: { usm_amount: 55 } }]);
  ui.unmount();
});

test('a photo still being prepared is waited out, with no error, and not after the dialog closes', async () => {
  calls.length = 0;
  listeners.clear();
  let busy = 2;
  invokeHandler = async (cmd) => {
    if (cmd !== 'ai_denoise_preview') return {};
    if (busy-- > 0) throw 'AI Denoise is still preparing a photo';
    return fakePiece();
  };
  const open = () => mount({ imgid: 5, path: '/raws/b.cr2', center: { u: 0.5, v: 0.5 }, prepare: async () => {},
                             onClose: () => {}, onRun: () => {}, inPlace: {} });
  const asked = () => calls.filter(([c]) => c === 'ai_denoise_preview').length;
  const errors = (ui) => ui.all().filter((n) => String(n.props?.className ?? '').includes('denoise-state error')).length;
  const ui = open();
  await flush();
  assert.equal(asked(), 1);
  assert.equal(errors(ui), 0, 'busy is not an error');
  await new Promise((r) => setTimeout(r, 750));
  await flush();
  assert.equal(asked(), 3, 'asked again until the engine is free, and then no more');
  assert.equal(errors(ui), 0);
  ui.unmount();

  busy = 100;
  const closed = open();
  await flush();
  closed.unmount();
  const before = asked();
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(asked(), before, 'a closed dialog asks no more');
});

test('Color noise is tried in the engine, Sharpening remembers if it is open, and Masking shows its mask while held', async () => {
  calls.length = 0;
  listeners.clear();
  settings.set('immage.denoiseColor', '40');
  settings.set('immage.denoiseMore', '0');
  let refuse = false;
  invokeHandler = async (cmd, args) => {
    if (refuse && args.mask) throw 'denoise_mask_unsupported';
    return cmd === 'ai_denoise_preview' ? fakePiece() : {};
  };
  const ran = [];
  const masking = { id: 'sharp_masking', label: 'Masking', min: 0, max: 100, step: 1, neutral: 0, optionPreview: 'mask' };
  const radius = { id: 'sharp_radius', label: 'Radius', min: 0, max: 8, step: 1, neutral: 2, optionPreview: 'gray' };
  const ui = mount({
    imgid: 5, center: { u: 0.5, v: 0.5 }, prepare: async () => {}, onClose: () => {}, onRun: (choice) => ran.push(choice),
    sharpening: { controls: [masking, radius], values: { sharp_masking: 25, sharp_radius: 2 }, neutral: { sharp_masking: 0, sharp_radius: 2 },
                  edits: (changed) => [{ op: 'diffuse', params: { m: changed.sharp_masking }, enabled: true }],
                  maskOp: () => 'diffuse#sharpen' },
    colorNoise: { value: 0, edits: (v) => [{ op: 'denoiseprofile', params: { v }, enabled: v > 0 }] },
  });
  await flush();
  const previews = () => calls.filter(([c]) => c === 'ai_denoise_preview').map(([, a]) => a);
  assert.deepEqual(previews()[0].edits, [{ op: 'denoiseprofile', params: { v: 40 }, enabled: true }], 'the last Color noise is offered');
  const color = () => ui.all().find((n) => n.props?.id === 'denoise-color');
  color().props.onChange({ target: { value: '50' } });
  await new Promise((r) => setTimeout(r, 200));
  await flush();
  assert.equal(previews().at(-1).edits[0].params.v, 50);

  const head = () => ui.buttons().find((b) => 'aria-expanded' in b.props);
  assert.equal(head().props['aria-expanded'], false);
  head().props.onClick();
  assert.equal(head().props['aria-expanded'], true);
  assert.equal(settings.get('immage.denoiseMore'), '1');

  const slider = (c) => ui.all().find((n) => n.props?.control === c);
  slider(masking).props.onOption(true);
  await flush();
  assert.equal(previews().at(-1).mask, 'diffuse#sharpen');
  slider(masking).props.onChange(60);
  await flush();
  assert.equal(previews().at(-1).mask, 'diffuse#sharpen');
  assert.equal(previews().at(-1).edits.at(-1).params.m, 60, 'the mask follows the drag');
  slider(masking).props.onOption(false);
  await new Promise((r) => setTimeout(r, 200));
  await flush();
  assert.equal(previews().at(-1).mask, null);

  const asked = previews().length;
  slider(radius).props.onOption(true);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(previews().length, asked, 'gray is made here');
  slider(radius).props.onOption(false);

  refuse = true;
  slider(masking).props.onOption(true);
  await flush();
  assert.equal(ui.stateText(), '', 'a photo without a mask keeps its picture');
  assert.ok(ui.all().some((n) => n.props?.className === 'denoise-tag'), 'and says so');
  slider(masking).props.onOption(false);

  ui.buttons().find((b) => b.props.className === 'btn primary').props.onClick();
  assert.deepEqual(ran.map((c) => [c.color, c.sharpening]), [[50, { sharp_masking: 60 }]]);
  assert.equal(settings.get('immage.denoiseColor'), '50');
  ui.unmount();
});

test('a photo already denoised keeps its own Color noise, and one without a place for it has no slider', async () => {
  listeners.clear();
  settings.set('immage.denoiseColor', '40');
  invokeHandler = async (cmd) => cmd === 'ai_denoise_preview' ? fakePiece() : {};
  const base = { imgid: 5, center: { u: 0.5, v: 0.5 }, prepare: async () => {}, onClose: () => {}, onRun: () => {} };
  const color = (ui) => ui.all().find((n) => n.props?.id === 'denoise-color')?.props.value;
  const done = mount({ ...base, inPlace: { on: true, amount: 100, detail: 0 }, colorNoise: { value: 0, edits: () => [] } });
  assert.equal(color(done), 0);
  done.unmount();
  const batch = mount(base);
  assert.equal(color(batch), undefined);
  batch.unmount();
  await flush();
});

test('compare bar shows visible hint, switches to split view with draggable divider, and persists choice', async () => {
  calls.length = 0;
  listeners.clear();
  settings.set('immage.denoiseCompare', 'single');
  invokeHandler = async (cmd) => cmd === 'ai_denoise_preview' ? fakePiece() : {};
  const ui = mount({
    imgid: 15, path: '/raws/c.cr2', center: { u: 0.5, v: 0.5 },
    prepare: async () => {}, onRun: () => {}, onClose: () => {},
  });
  await flush();

  const barText = () => textOf(ui.all().find((n) => n.props?.className === 'denoise-compare-bar'));
  assert.match(barText(), /Hold to see it without AI Denoise/);
  assert.equal(ui.all().some((n) => n.props?.className === 'split-bar'), false);

  const seg = ui.all().find((n) => Array.isArray(n.props?.options) && n.props.options.some((o) => o.value === 'split'));
  assert.ok(seg, 'expected Single / Split segmented control');
  assert.equal(seg.props.value, 'single');

  seg.props.onChange('split');
  assert.equal(settings.get('immage.denoiseCompare'), 'split');
  assert.match(barText(), /Drag the divider to compare/);
  const divider = ui.all().find((n) => n.props?.className === 'split-bar');
  assert.ok(divider, 'split divider rendered in split mode');
  assert.equal(divider.props['aria-valuenow'], 50);

  // Keyboard arrow moves divider
  divider.props.onKeyDown({ code: 'ArrowRight', preventDefault() {} });
  const moved = ui.all().find((n) => n.props?.className === 'split-bar');
  assert.equal(moved.props['aria-valuenow'], 55);
  ui.unmount();
});

test('the divider stays on the before/after boundary of a picture narrower than its box', async () => {
  listeners.clear();
  settings.set('immage.denoiseCompare', 'split');
  // 8 pixels at a ratio of 2: 4 CSS pixels, centered in the 480 pixel box
  const W = 8;
  const buf = fakePiece(W, 1);
  // before is black, after is white
  new Float32Array(buf, 16 + 4 * 3 * W).fill(1);
  invokeHandler = async (cmd) => cmd === 'ai_denoise_preview' ? buf : {};
  const raf = globalThis.requestAnimationFrame;
  let drawn = null;
  const canvas = {
    style: {},
    getBoundingClientRect: () => ({ left: 238, width: W / 2 }),
    getContext: () => ({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (img) => { drawn = img.data; },
    }),
  };
  // the canvas ref is set before the effects run, as React does
  globalThis.requestAnimationFrame = (fn) => { fn(); return 1; };
  const ui = mount({
    imgid: 102, center: { u: 0.5, v: 0.5 }, prepare: async () => {}, onRun: () => {}, onClose: () => {},
  });
  try {
    ui.all().find((n) => n.type === 'canvas').props.ref.current = canvas;
    await flush();
    const bar = () => ui.all().find((n) => n.props?.className === 'split-bar');
    const target = { setPointerCapture: () => {} };
    const drag = (clientX) => {
      bar().props.onPointerDown({ stopPropagation: () => {}, currentTarget: target, pointerId: 1, clientX });
      bar().props.onPointerUp({ clientX });
      const before = [...Array(W).keys()].filter((x) => drawn[x * 4] === 0).length;
      const [, px] = /^calc\(50% \+ (-?[\d.]+)px\)$/.exec(bar().props.style.left);
      return { before, line: 240 + Number(px), now: bar().props['aria-valuenow'] };
    };
    assert.deepEqual(drag(241), { before: 6, line: 241, now: 75 });
    // past either edge the divider stops there, with no strip of the other side left
    assert.deepEqual(drag(470), { before: W, line: 242, now: 100 });
    assert.deepEqual(drag(10), { before: 0, line: 238, now: 0 });
  } finally {
    ui.unmount();
    globalThis.requestAnimationFrame = raf;
    settings.set('immage.denoiseCompare', 'single');
  }
});
