// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for ExportDialog.tsx: preset application (preserving
// personal destination), request building in run(), conflict="ask" short-reply
// error and per-file/apply-all resolution, upscale model ensure, and the note
// about a removal that is not saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.setTimeout = () => 1;
globalThis.clearTimeout = () => {};
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };

const calls = [];
let invokeHandler = async () => ({});
globalThis.__invoke = async (cmd, args) => {
  calls.push([cmd, args]);
  return invokeHandler(cmd, args);
};
const startedJobs = [];
globalThis.__runExport = async (what, total, fn, summarize) => {
  startedJobs.push({ what, total });
  const reply = await fn(1);
  summarize(reply);
  return reply;
};

const component = new URL('../app/src/ExportDialog.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useMemo = (f, d) => h().memo(f, d);
  export const useEffect = (f, d) => h().effect(f, d);`;
const stubComponent = 'export default () => null;';
const icons = [
  'Aperture','Archive','BookOpen','Briefcase','Camera','CloudUpload','FileDown','Frame','Globe','Heart','Image',
  'Mail','MessageCircle','Monitor','Mountain','Palette','Proportions','Plus','Printer','Save','Share','Smartphone',
  'Star','Tag','Trash','Users',
].map((n) => `export const ${n}=()=>null;`).join('');

await import('./load-app-ts.mjs');

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === component) {
      return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    }
    if (spec === 'lucide-react') return { url: 'data:text/javascript,' + encodeURIComponent(icons), shortCircuit: true };
    if (spec === '@tauri-apps/api/core') {
      return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    }
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-dialog') return { url: 'data:text/javascript,export const open=async()=>null;', shortCircuit: true };
    if (spec === '@tauri-apps/plugin-opener') return { url: 'data:text/javascript,export const revealItemInDir=async()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (ctx.parentURL === component) {
      if (spec === './useDialogFocus') return { url: 'data:text/javascript,export const useDialogFocus=()=>({current:null});', shortCircuit: true };
      if (spec === './useExportFormats') return { url: 'data:text/javascript,export const useExportFormats=()=>null;', shortCircuit: true };
      if (spec === './Preferences') return { url: 'data:text/javascript,export const loadAccel=()=>({provider:"cpu",device:0});export const loadFocusMode=()=>false;', shortCircuit: true };
      if (spec === './Collapse') return { url: 'data:text/javascript,export const Chevron=()=>null;export const Collapse=({children})=>children;', shortCircuit: true };
      if (spec === './ExportFrame') return { url: 'data:text/javascript,export const ColorPick=()=>null;export const FrameEditor=()=>null;', shortCircuit: true };
      if (spec === './ExportFilenamePattern') return { url: 'data:text/javascript,export const ExportFilenamePattern=()=>null;', shortCircuit: true };
      if (spec === './NumberField') return { url: 'data:text/javascript,export const NumberField=()=>null;', shortCircuit: true };
      if (spec === './SegmentedControl') return { url: 'data:text/javascript,export const SegmentedControl=()=>null;', shortCircuit: true };
      if (spec === './Keywording') return { url: 'data:text/javascript,export const KeywordChips=()=>null;export const KeywordInput=()=>null;export const parseKeyword=(s)=>s.trim();', shortCircuit: true };
      if (spec === './background') return { url: 'data:text/javascript,export const runExport=(...a)=>globalThis.__runExport(...a);', shortCircuit: true };
      if (spec === './photoDrag') return { url: 'data:text/javascript,export const SLOP=5;', shortCircuit: true };
      if (spec === './aidenoiseQueue') return { url: 'data:text/javascript,export const usePlane=()=>({kind:"unknown"});export const want=async()=>{};export const unwant=()=>{};', shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

const { ExportDialog } = await import(component);
const { settings } = await import('../app/src/settings.ts');
const { DEFAULTS, loadSettings, saveSettings } = await import('../app/src/exportSettings.ts');

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function mount(props) {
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
        if (!prev || deps === undefined || !same(prev.deps, deps)) {
          pending.push(() => { prev?.clean?.(); const rec = { deps, clean: undefined }; slots[idx] = rec; rec.clean = fn(); });
        }
      },
    };
    tree = nodes(ExportDialog(props));
    for (const run of pending) run();
  };
  render();
  return {
    all: () => tree,
    unmount: () => { for (const s of slots) s?.clean?.(); },
    exportBtn: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn primary' && !String(textOf(n)).match(/overwrite|replace/i)),
    buttons: () => tree.filter((n) => n.type === 'button'),
    checkboxes: () => tree.filter((n) => n.type === 'input' && n.props?.type === 'checkbox'),
  };
}

const photo = (imgid, filename) => ({
  imgid,
  filename,
  path: `/photos/${filename}`,
  exif: { datetime: '2025:06:15 10:00:00' },
});

test('applyPreset updates export settings while keeping personal destination, and run() builds export_images request', async () => {
  calls.length = 0;
  startedJobs.length = 0;
  saveSettings({ ...DEFAULTS, dir: '/exports/custom', sourceFolder: false, conflict: 'overwrite', format: 'png', resize: false });

  invokeHandler = async (cmd) => {
    if (cmd === 'export_presets_load') return '[]';
    if (cmd === 'keywords') return [];
    if (cmd === 'meta') return { image: { metadata: {} } };
    if (cmd === 'export_images') return { written: ['/exports/custom/A.jpg'], skipped: [], failed: [] };
    return {};
  };

  let closed = 0;
  const p1 = photo(1, 'A.RAF');
  const ui = mount({
    current: p1,
    selected: [p1],
    shown: [p1],
    canUpscale: false,
    onClose: () => { closed++; },
  });
  await flush();

  // Click built-in "Web" preset button (switches to jpeg + resize, keeps dir "/exports/custom")
  const webPresetBtn = ui.buttons().find((b) => textOf(b).includes('Web') && b.props?.onClick);
  assert.ok(webPresetBtn, 'expected Web built-in preset button');
  webPresetBtn.props.onClick();

  const savedAfter = loadSettings();
  assert.equal(savedAfter.format, 'jpeg');
  assert.equal(savedAfter.dir, '/exports/custom', 'personal destination dir must be preserved');

  // Click Export -> invokes export_images with expected options and closes dialog
  ui.exportBtn().props.onClick();
  await flush();

  const exportCall = calls.find(([c]) => c === 'export_images');
  assert.ok(exportCall, 'expected export_images invocation');
  assert.equal(exportCall[1].options.dir, '/exports/custom');
  assert.equal(exportCall[1].options.format, 'jpeg');
  assert.equal(exportCall[1].options.conflict, 'overwrite');
  assert.equal(exportCall[1].items.length, 1);
  assert.equal(exportCall[1].items[0].stem, 'A');
  assert.equal(closed, 1);
  ui.unmount();
});

test('conflict="ask" stops on short export_existing reply, and resolves per-file / apply-all conflicts', async () => {
  calls.length = 0;
  startedJobs.length = 0;
  saveSettings({ ...DEFAULTS, dir: '/exports/out', sourceFolder: false, conflict: 'ask', format: 'jpeg', resize: false });

  const p1 = photo(1, 'A.RAF');
  const p2 = photo(2, 'B.RAF');

  // Case 1: short reply from export_existing (destination not answering) -> shows error and does not close
  invokeHandler = async (cmd) => {
    if (cmd === 'export_presets_load') return '[]';
    if (cmd === 'keywords') return [];
    if (cmd === 'meta') return { image: { metadata: {} } };
    if (cmd === 'export_existing') return [{ path: '/exports/out/A.jpg', exists: true }];
    return {};
  };

  let closed = 0;
  const uiShort = mount({ current: p1, selected: [p1, p2], shown: [p1, p2], canUpscale: false, onClose: () => { closed++; } });
  await flush();
  uiShort.exportBtn().props.onClick();
  await flush();
  assert.equal(closed, 0, 'must not close when destination is not answering');
  assert.equal(calls.filter(([c]) => c === 'export_images').length, 0);
  uiShort.unmount();

  // Case 2: both files exist -> check "Apply to all" and click Skip -> both items get conflict="skip"
  calls.length = 0;
  invokeHandler = async (cmd) => {
    if (cmd === 'export_presets_load') return '[]';
    if (cmd === 'keywords') return [];
    if (cmd === 'meta') return { image: { metadata: {} } };
    if (cmd === 'export_existing') {
      return [
        { path: '/exports/out/A.jpg', exists: true },
        { path: '/exports/out/B.jpg', exists: true },
      ];
    }
    if (cmd === 'export_images') return { written: [], skipped: ['A.jpg', 'B.jpg'], failed: [] };
    return {};
  };

  const uiAsk = mount({ current: p1, selected: [p1, p2], shown: [p1, p2], canUpscale: false, onClose: () => { closed++; } });
  await flush();
  uiAsk.exportBtn().props.onClick();
  await flush();

  // Conflict overlay is open: check "Apply to all" checkbox inside the conflict modal and click Skip
  const askModal = uiAsk.all().find((n) => n.props?.className === 'modal conflict');
  assert.ok(askModal, 'expected conflict prompt modal');
  const askNodes = nodes(askModal);
  const applyAllBox = askNodes.find((n) => n.type === 'input' && n.props?.type === 'checkbox');
  assert.ok(applyAllBox, 'expected Apply to all checkbox');
  applyAllBox.props.onChange({ target: { checked: true } });

  const skipBtn = nodes(uiAsk.all().find((n) => n.props?.className === 'modal conflict'))
    .find((n) => n.type === 'button' && /skip/i.test(textOf(n)));
  assert.ok(skipBtn, 'expected Skip button in conflict modal');
  skipBtn.props.onClick();
  await flush();

  const exportCall = calls.find(([c]) => c === 'export_images');
  assert.ok(exportCall, 'expected export_images after resolving conflict');
  assert.deepEqual(exportCall[1].items.map((it) => it.conflict), ['skip', 'skip']);
  assert.equal(closed, 1);
  uiAsk.unmount();
});

test('run() ensures upscale model before exporting when upscale is enabled', async () => {
  calls.length = 0;
  saveSettings({ ...DEFAULTS, dir: '/exports/up', sourceFolder: false, conflict: 'overwrite', format: 'jpeg', upscale: 2 });

  invokeHandler = async (cmd) => {
    if (cmd === 'export_presets_load') return '[]';
    if (cmd === 'keywords') return [];
    if (cmd === 'meta') return { image: { metadata: {} } };
    if (cmd === 'ai_model_ensure') return {};
    if (cmd === 'export_images') return { written: ['/exports/up/A.jpg'], skipped: [], failed: [] };
    return {};
  };

  const p1 = photo(1, 'A.RAF');
  const ui = mount({ current: p1, selected: [p1], shown: [p1], canUpscale: true, onClose: () => {} });
  await flush();
  ui.exportBtn().props.onClick();
  await flush();

  const ensureIdx = calls.findIndex(([c]) => c === 'ai_model_ensure');
  const exportIdx = calls.findIndex(([c]) => c === 'export_images');
  assert.ok(ensureIdx >= 0, 'expected ai_model_ensure call');
  assert.ok(exportIdx > ensureIdx, 'ai_model_ensure must run before export_images');
  assert.equal(calls[exportIdx][1].options.upscale, 2);
  ui.unmount();
});

test('an unsaved removal is noted when its photo is exported, and can be saved from the dialog', async () => {
  saveSettings({ ...DEFAULTS, dir: '/exports', sourceFolder: false });
  invokeHandler = async (cmd) => (cmd === 'export_presets_load' ? '[]' : cmd === 'keywords' ? [] : {});
  const p1 = photo(1, 'A.RAF'), p2 = photo(2, 'B.RAF');
  const order = [];
  const open = (current, unsavedRemoval) => mount({ current, selected: [current], shown: [p1, p2], canUpscale: false, unsavedRemoval,
                                                    onClose: () => order.push('close') });
  const line = (ui) => ui.all().find((n) => String(n.props?.className).includes('export-removal'));
  const removal = { imgid: 1, name: 'A.RAF', update: false, onSave: () => order.push('save') };

  const ui = open(p1, removal);
  await flush();
  assert.match(textOf(line(ui)), /A\.RAF.*leaves it out/);
  const save = nodes(line(ui)).find((n) => n.type === 'button');
  assert.equal(textOf(save), 'Save enhanced copy');
  save.props.onClick();
  assert.deepEqual(order, ['close', 'save']);
  ui.unmount();

  const other = open(p2, removal);
  await flush();
  assert.equal(line(other), undefined, 'another photo is exported');
  other.unmount();

  const none = open(p1, null);
  await flush();
  assert.equal(line(none), undefined, 'nothing is unsaved');
  none.unmount();

  const working = open(p1, { ...removal, update: true, onSave: null });
  await flush();
  const button = nodes(line(working)).find((n) => n.type === 'button');
  assert.equal(textOf(button), 'Update enhanced copy');
  assert.equal(button.props.disabled, true, 'a save cannot start while other work runs');
  working.unmount();
});
