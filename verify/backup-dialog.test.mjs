// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for BackupDialog.tsx: create flow (available filter,
// checkbox toggles, settings.flush + backup_create, empty state, error),
// restore flow (inspect, newer warning, settings.discard + reload timer),
// and Escape/backdrop close guards while busy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const timers = new Map();
let nextTid = 1;
let reloaded = 0;
globalThis.window = globalThis;
globalThis.location = { reload: () => { reloaded++; } };
globalThis.setTimeout = (fn, ms) => { const id = nextTid++; timers.set(id, { fn, ms }); return id; };
globalThis.clearTimeout = (id) => { timers.delete(id); };
globalThis.document = { activeElement: null, documentElement: { lang: '', dir: '' } };

const calls = [];
let invokeHandler = async () => ({});
globalThis.__invoke = async (cmd, args) => {
  calls.push([cmd, args]);
  return invokeHandler(cmd, args);
};

const component = new URL('../app/src/BackupDialog.tsx', import.meta.url).href;
const hooks = `const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useEffect = (f, d) => h().effect(f, d);`;

await import('./load-app-ts.mjs');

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

const { BackupDialog } = await import(component);
const { settings } = await import('../app/src/settings.ts');

const nodes = (n) => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === 'object' ? [n, ...nodes(n.props?.children)] : [];
const textOf = (n) => typeof n === 'string' || typeof n === 'number' ? String(n)
  : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' ? textOf(n.props?.children) : '';
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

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
      effect(fn, deps) {
        const idx = i++;
        const prev = slots[idx];
        if (!prev || deps === undefined || !same(prev.deps, deps)) {
          pending.push(() => { prev?.clean?.(); slots[idx] = { deps, clean: fn() }; });
        }
      },
    };
    tree = nodes(BackupDialog(initialProps));
    for (const run of pending) run();
  };
  render();
  return {
    all: () => tree,
    checkboxes: () => tree.filter((n) => n.type === 'input' && n.props?.type === 'checkbox'),
    primary: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn primary'),
    cancel: () => tree.find((n) => n.type === 'button' && n.props?.className === 'btn'),
    backdrop: () => tree.find((n) => n.props?.className === 'modal-backdrop'),
    alerts: () => tree.filter((n) => n.props?.role === 'alert').map(textOf),
    statuses: () => tree.filter((n) => n.props?.role === 'status').map(textOf),
  };
}

test('create mode filters available components, toggles selection, flushes settings, and creates backup', async () => {
  calls.length = 0;
  let flushed = 0;
  const origFlush = settings.flush.bind(settings);
  settings.flush = async () => { flushed++; };

  invokeHandler = async (cmd) => {
    if (cmd === 'backup_components') {
      return [
        { id: 'settings', label: 'Settings', bytes: 512, files: 1, available: true },
        { id: 'looks', label: 'Looks', bytes: 2048, files: 3, available: true },
        { id: 'plugins', label: 'Plugins', bytes: 0, files: 0, available: false },
      ];
    }
    if (cmd === 'backup_pick_save') return '/tmp/immage-backup.zip';
    if (cmd === 'backup_create') return {};
    return {};
  };

  try {
    let closed = 0;
    const ui = mount({ mode: 'create', onClose: () => { closed++; } });
    await flush();

    // Only the two available components are rendered and checked by default
    assert.equal(ui.checkboxes().length, 2);
    assert.equal(ui.checkboxes().every((c) => c.props.checked), true);
    assert.equal(ui.primary().props.disabled, false);

    // Unchecking both disables the primary Create button
    ui.checkboxes()[0].props.onChange();
    ui.checkboxes()[1].props.onChange();
    assert.equal(ui.primary().props.disabled, true);

    // Re-check looks only and run create
    ui.checkboxes()[1].props.onChange();
    assert.equal(ui.primary().props.disabled, false);
    ui.primary().props.onClick();
    await flush();

    assert.equal(flushed, 1, 'settings.flush must run before backup_create');
    const createCall = calls.find(([c]) => c === 'backup_create');
    assert.ok(createCall, 'expected backup_create call');
    assert.deepEqual(createCall[1], { path: '/tmp/immage-backup.zip', components: ['looks'] });
    assert.equal(ui.primary(), undefined, 'primary button hides once backup is done');
    assert.match(ui.statuses().join('\n'), /\/tmp\/immage-backup\.zip/);

    // Done button closes dialog
    ui.cancel().props.onClick();
    assert.equal(closed, 1);
  } finally {
    settings.flush = origFlush;
  }
});

test('create mode shows empty message when no components are available and reports errors', async () => {
  calls.length = 0;
  invokeHandler = async (cmd) => cmd === 'backup_components'
    ? [{ id: 'settings', label: 'Settings', bytes: 0, files: 0, available: false }]
    : {};

  const uiEmpty = mount({ mode: 'create', onClose: () => {} });
  await flush();
  assert.equal(uiEmpty.checkboxes().length, 0);
  assert.equal(uiEmpty.primary().props.disabled, true);

  invokeHandler = async (cmd) => {
    if (cmd === 'backup_components') throw new Error('disk unreadable');
    return {};
  };
  const uiErr = mount({ mode: 'create', onClose: () => {} });
  await flush();
  assert.match(uiErr.alerts().join('\n'), /disk unreadable/);
});

test('restore mode inspects archive, warns on newer version, discards settings, and schedules reload', async () => {
  calls.length = 0;
  timers.clear();
  reloaded = 0;
  let discarded = 0;
  const origDiscard = settings.discard.bind(settings);
  settings.discard = () => { discarded++; };

  invokeHandler = async (cmd) => {
    if (cmd === 'backup_pick_open') return '/tmp/old.zip';
    if (cmd === 'backup_inspect') {
      return {
        version: '0.99.0',
        created: '2026-12-20T10:00:00Z',
        newer: true,
        components: [
          { id: 'settings', label: 'Settings', bytes: 400, files: 1 },
          { id: 'presets', label: 'Presets', bytes: 1500, files: 2 },
        ],
      };
    }
    if (cmd === 'backup_restore') return { savedTo: '/tmp/safety-copy.zip' };
    return {};
  };

  try {
    const ui = mount({ mode: 'restore', onClose: () => {} });
    assert.equal(ui.checkboxes().length, 0);

    // Choose file -> inspect -> displays newer warning + components
    ui.primary().props.onClick();
    await flush();
    assert.equal(ui.checkboxes().length, 2);
    assert.match(ui.alerts().join('\n'), /0\.99\.0/, 'newer backup version shows alert');

    // Uncheck settings, restore presets only
    ui.checkboxes()[0].props.onChange();
    ui.primary().props.onClick();
    await flush();

    const restoreCall = calls.find(([c]) => c === 'backup_restore');
    assert.deepEqual(restoreCall[1], { path: '/tmp/old.zip', components: ['presets'] });
    assert.equal(discarded, 1, 'settings.discard must run after backup_restore');
    assert.match(ui.statuses().join('\n'), /\/tmp\/safety-copy\.zip/);

    // Scheduled reload fires after 1200ms timer
    assert.equal(timers.size, 1);
    const [{ fn, ms }] = [...timers.values()];
    assert.equal(ms, 1200);
    fn();
    assert.equal(reloaded, 1);
  } finally {
    settings.discard = origDiscard;
  }
});

test('Escape and backdrop pointerDown close only when idle, not while busy', async () => {
  calls.length = 0;
  let resolvePick;
  invokeHandler = (cmd) => {
    if (cmd === 'backup_pick_open') return new Promise((r) => { resolvePick = r; });
    return Promise.resolve({});
  };

  let closed = 0;
  const ui = mount({ mode: 'restore', onClose: () => { closed++; } });

  // Idle: Escape and self backdrop click both close
  let stopped = 0;
  ui.backdrop().props.onKeyDown({ key: 'Escape', stopPropagation: () => { stopped++; } });
  assert.equal(stopped, 1);
  assert.equal(closed, 1);
  ui.backdrop().props.onPointerDown({ target: ui.backdrop(), currentTarget: ui.backdrop() });
  assert.equal(closed, 2);

  // Start choosing file (now busy): Escape and backdrop click are ignored
  ui.primary().props.onClick();
  ui.backdrop().props.onKeyDown({ key: 'Escape', stopPropagation: () => {} });
  ui.backdrop().props.onPointerDown({ target: ui.backdrop(), currentTarget: ui.backdrop() });
  assert.equal(closed, 2, 'must not close while busy');

  // Canceling file picker clears busy and allows closing again
  resolvePick(null);
  await flush();
  ui.backdrop().props.onKeyDown({ key: 'Escape', stopPropagation: () => {} });
  assert.equal(closed, 3);
});
