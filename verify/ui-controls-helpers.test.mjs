// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for modulePicking.ts (usePickButton press/toggle/cancel,
// external pick lights no button) and NumberField.tsx (live in-range typing,
// comma decimals, integer parsing, clamp on blur/Enter, no-op on unchanged/invalid).
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const modulePickingUrl = new URL('../app/src/modulePicking.ts', import.meta.url).href;
const numberFieldUrl = new URL('../app/src/NumberField.tsx', import.meta.url).href;

const reactStub = `
  const h = () => globalThis.__hooks;
  export const useState = (v) => h().state(v);
  export const useCallback = (f, d) => h().callback(f, d);
  export const useId = () => h().id();
  export const useSyncExternalStore = (sub, get) => h().sync(sub, get);
`;

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react' && (ctx.parentURL === modulePickingUrl || ctx.parentURL === numberFieldUrl)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(reactStub), shortCircuit: true };
    }
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const MP = await import(modulePickingUrl);
const { NumberField } = await import(numberFieldUrl);

function mountHook(fn, fixedId = 'btn-1') {
  const slots = [];
  const same = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  let value;
  const render = (...args) => {
    let at = 0;
    globalThis.__hooks = {
      id: () => fixedId,
      state(init) {
        const i = at++;
        if (!(i in slots)) slots[i] = { v: typeof init === 'function' ? init() : init };
        return [slots[i].v, (n) => { slots[i].v = typeof n === 'function' ? n(slots[i].v) : n; }];
      },
      callback(f, d) {
        const i = at++;
        if (!slots[i] || !d || !same(slots[i].d, d)) slots[i] = { f, d };
        return slots[i].f;
      },
      sync(sub, get) {
        const i = at++;
        if (!slots[i]) slots[i] = { off: sub(() => {}) };
        return get();
      },
    };
    value = fn(...args);
    return value;
  };
  const unmount = () => { for (const s of slots) s?.off?.(); };
  return { render, unmount };
}

test('modulePicking: lights only the button that started the pick, press-again cancels, external pick lights none', () => {
  const a = mountHook(() => MP.usePickButton(), 'pick-a');
  const b = mountHook(() => MP.usePickButton(), 'pick-b');
  try {
    assert.equal(a.render().on, false);
    assert.equal(b.render().on, false);

    // Pressing button A and calling pickStarted lights only A.
    let cancelled = 0;
    a.render().press(() => MP.pickStarted(() => { cancelled++; MP.pickEnded(); }));
    assert.equal(a.render().on, true);
    assert.equal(b.render().on, false);

    // Pressing button A again cancels instead of re-running its handler.
    let ranAgain = false;
    a.render().press(() => { ranAgain = true; });
    assert.equal(cancelled, 1);
    assert.equal(ranAgain, false);
    assert.equal(a.render().on, false);

    // External pickStarted (outside any button press) lights neither button.
    MP.pickStarted(() => {});
    assert.equal(a.render().on, false);
    assert.equal(b.render().on, false);
    MP.pickEnded();

    // Pressing B while A is active switches the active button to B.
    a.render().press(() => MP.pickStarted(() => MP.pickEnded()));
    assert.equal(a.render().on, true);
    b.render().press(() => MP.pickStarted(() => MP.pickEnded()));
    assert.equal(a.render().on, false);
    assert.equal(b.render().on, true);
    MP.pickEnded();
    assert.equal(b.render().on, false);
  } finally {
    a.unmount();
    b.unmount();
  }
});

test('NumberField: parses comma decimals, defers out-of-range clamping until blur/Enter, supports integer mode', () => {
  const changes = [];
  let value = 100;
  const nf = mountHook((props) => NumberField(props));
  const render = (extra = {}) => nf.render({
    value,
    min: 16,
    max: 10000,
    onChange: (v) => { changes.push(v); value = v; },
    ...extra,
  });

  // Typing "5" (below min 16) keeps draft without firing onChange until valid or blurred.
  let el = render();
  el.props.onFocus({});
  el = render();
  el.props.onChange({ target: { value: '5' } });
  el = render();
  assert.equal(el.props.value, '5');
  assert.deepEqual(changes, []);

  // Completing to "5128" (in range) fires onChange immediately.
  el.props.onChange({ target: { value: '5128' } });
  el = render();
  assert.deepEqual(changes, [5128]);

  // Comma decimal in non-integer mode parses cleanly.
  el.props.onChange({ target: { value: '24,5' } });
  el = render();
  assert.deepEqual(changes, [5128, 24.5]);

  // Out-of-range value clamps on Enter.
  el.props.onChange({ target: { value: '99999' } });
  el = render();
  assert.deepEqual(changes, [5128, 24.5], 'above max does not fire while typing');
  el.props.onKeyDown({ key: 'Enter' });
  el = render();
  assert.deepEqual(changes, [5128, 24.5, 10000]);
  assert.equal(el.props.value, '10000');

  // Unparseable text on blur does not call onChange and restores displayed value.
  el.props.onFocus({});
  el = render();
  el.props.onChange({ target: { value: 'abc' } });
  el = render();
  el.props.onBlur({});
  el = render();
  assert.deepEqual(changes, [5128, 24.5, 10000]);
  assert.equal(el.props.value, '10000');

  // Integer mode truncates fractional part and sets inputMode="numeric".
  value = 50;
  changes.length = 0;
  el = render({ integer: true });
  assert.equal(el.props.inputMode, 'numeric');
  el.props.onFocus({});
  el = render({ integer: true });
  el.props.onChange({ target: { value: '42.9' } });
  el = render({ integer: true });
  assert.deepEqual(changes, [42]);

  // Blurring with unchanged clamped value does not re-fire onChange.
  el.props.onBlur({});
  render({ integer: true });
  assert.deepEqual(changes, [42]);
});
