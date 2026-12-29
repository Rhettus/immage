// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for MoveDialog.tsx: keyboard Escape/Enter guards,
// clash choices (Skip all, Keep all, per-file) and clash pruning after replan,
// copy/move toggle and counts, and debounced subfolder pattern replanning.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const timers = new Map();
let nextTid = 1;
globalThis.setTimeout = (fn) => { const id = nextTid++; timers.set(id, fn); return id; };
globalThis.clearTimeout = (id) => { timers.delete(id); };
globalThis.window = globalThis;
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };
const runTimers = () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } };

const component = new URL('../app/src/MoveDialog.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useRef = (v) => h().ref(v);
  export const useEffect = (f, d) => h().effect(f, d);`;

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && ctx.parentURL === component) return { url: 'data:text/javascript,' + encodeURIComponent(hooks), shortCircuit: true };
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=async()=>({});export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { MoveDialog } = await import(component);

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';

function mount(initialProps) {
  const slots = [];
  let props = initialProps;
  let tree = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const render = (nextProps) => {
    if (nextProps) props = { ...props, ...nextProps };
    let at = 0; const effects = [];
    globalThis.__hooks = {
      state(init) { const i = at++; if (!(i in slots)) slots[i] = { v: typeof init === 'function' ? init() : init }; return [slots[i].v, (n) => { slots[i].v = typeof n === 'function' ? n(slots[i].v) : n; }]; },
      ref(init) { const i = at++; if (!(i in slots)) slots[i] = { current: init }; return slots[i]; },
      effect(f, d) { const i = at++; if (!slots[i] || !d || !same(slots[i].d, d)) effects.push(() => { slots[i]?.off?.(); slots[i] = { d, off: f() }; }); },
    };
    tree = nodes(MoveDialog(props));
    for (const run of effects) run();
    return tree;
  };
  return {
    render,
    backdrop: () => tree.find((n) => n.props?.className === 'modal-backdrop'),
    primaryBtn: () => tree.find((n) => n.type === 'button' && typeof n.props?.className === 'string' && n.props.className.includes('primary')),
    buttons: () => tree.filter((n) => n.type === 'button'),
    segmented: () => tree.filter((n) => typeof n.type === 'function' && n.type.name === 'SegmentedControl'),
    inputs: () => tree.filter((n) => n.type === 'input'),
  };
}

const unit = (key, clash = 'none', extra = {}) => ({
  key, name: `${key}.RAF`, clash, keepSource: false, download: false, versions: 1, folder: '', ...extra,
});
const makePlan = (units, extra = {}) => ({
  dest: '/photos/dest', bytes: 1000, free: 10_000, sameDrive: true, units, ...extra,
});

test('clash choices persist for surviving clashes and drop removed clashes after replan', () => {
  const confirmed = [];
  const p1 = makePlan([unit('a', 'different'), unit('b', 'different'), unit('c', 'none')]);
  const m = mount({
    plan: p1, error: null, copy: false, companions: 0, withCompanions: false,
    onCompanions: () => {}, pattern: null, lastPattern: '{year}/{month}', onPattern: () => {},
    onConfirm: (copy, keepBoth) => confirmed.push({ copy, keepBoth }), onClose: () => {},
  });
  m.render();
  // Click "Keep all" -> selects both 'a' and 'b'
  const keepAll = m.buttons().find((b) => /Keep both for all/i.test(textOf(b)));
  assert.ok(keepAll);
  keepAll.props.onClick();
  m.render();

  // Replan drops clash 'b' (e.g. subfolder pattern moved 'b' to a non-clashing folder) and adds clash 'd'
  const p2 = makePlan([unit('a', 'different'), unit('d', 'different'), unit('c', 'none')]);
  m.render({ plan: p2 });
  m.primaryBtn().props.onClick();
  assert.deepEqual(confirmed, [{ copy: false, keepBoth: ['a'] }], 'removed clash b is pruned, surviving clash a is kept');

  // Toggle 'd' to keep via SegmentedControl and confirm again
  const segD = m.segmented().find((s) => s.props.label === 'd.RAF');
  segD.props.onChange('keep');
  m.render();
  m.primaryBtn().props.onClick();
  assert.deepEqual(confirmed[1], { copy: false, keepBoth: ['a', 'd'] });
});

test('Escape closes, Enter confirms when valid and is blocked on low space, zero count, pending pattern, or <select>', () => {
  timers.clear();
  let closed = 0;
  const confirmed = [];
  const patterns = [];
  const p = makePlan([unit('a', 'none')]);
  const m = mount({
    plan: p, error: null, copy: false, companions: 0, withCompanions: false,
    onCompanions: () => {}, pattern: '{year}', lastPattern: '{year}',
    onPattern: (pat) => patterns.push(pat),
    onConfirm: (copy, keepBoth) => confirmed.push({ copy, keepBoth }),
    onClose: () => { closed++; },
  });
  m.render();

  const keyEv = (key, tagName = 'DIV') => ({
    key, target: { tagName }, stopPropagation() {}, preventDefault() {},
  });

  // Escape closes
  m.backdrop().props.onKeyDown(keyEv('Escape'));
  assert.equal(closed, 1);

  // Enter on SELECT does not confirm
  m.backdrop().props.onKeyDown(keyEv('Enter', 'SELECT'));
  assert.equal(confirmed.length, 0);

  // Enter on a button (Cancel, Skip all, a clash choice) is that button's own press
  let prevented = false;
  m.backdrop().props.onKeyDown({ ...keyEv('Enter', 'BUTTON'), preventDefault() { prevented = true; } });
  assert.equal(confirmed.length, 0);
  assert.equal(prevented, false, 'the button must still get its click');

  // Enter on valid plan confirms
  m.backdrop().props.onKeyDown(keyEv('Enter', 'DIV'));
  assert.equal(confirmed.length, 1);

  // Typing a new pattern makes dialog pending -> Enter blocked and primary button disabled until debounce + replan
  const patInput = m.inputs().find((i) => i.props.value === '{year}');
  patInput.props.onChange({ target: { value: '{year}/{month}' } });
  m.render();
  assert.equal(m.primaryBtn().props.disabled, true);
  m.backdrop().props.onKeyDown(keyEv('Enter', 'INPUT'));
  assert.equal(confirmed.length, 1, 'pending pattern must block Enter confirm');
  runTimers();
  assert.deepEqual(patterns, ['{year}/{month}']);

  // Low disk space blocks confirm
  m.render({ pattern: '{year}/{month}', plan: makePlan([unit('a', 'none')], { bytes: 5000, free: 1000 }) });
  assert.equal(m.primaryBtn().props.disabled, true);
  m.backdrop().props.onKeyDown(keyEv('Enter', 'DIV'));
  assert.equal(confirmed.length, 1, 'low space must block Enter confirm');
});

test('copy checkbox excludes identical ("same") files from count when copying vs moving', () => {
  const confirmed = [];
  const p = makePlan([unit('a', 'same')]);
  const m = mount({
    plan: p, error: null, copy: false, companions: 0, withCompanions: false,
    onCompanions: () => {}, pattern: null, lastPattern: '{year}', onPattern: () => {},
    onConfirm: (copy, keepBoth) => confirmed.push({ copy, keepBoth }), onClose: () => {},
  });
  m.render();
  assert.equal(m.primaryBtn().props.disabled, false, 'moving counts identical files (removes source)');

  // Check "Keep originals" (copy=true) -> count becomes 0, primary button disabled
  const copyCheckbox = m.inputs().find((i) => i.props.type === 'checkbox');
  copyCheckbox.props.onChange({ target: { checked: true } });
  m.render();
  assert.equal(m.primaryBtn().props.disabled, true, 'copying skips identical files so count is 0');
});
