// SPDX-License-Identifier: GPL-3.0-or-later
// Preferences' Filled sliders (app/src/filledSliders.ts, Controls.tsx): off
// unless set, a slider with the Look pad's share keeps its knob on its own
// value; on, one knob holds the sum, and no input at either end of the track
// makes the slider's own value jump.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const controlsUrl = new URL('../app/src/Controls.tsx', import.meta.url).href;
const hooks = { refs: [], effects: [] };
globalThis.__sliderHooks = hooks;
const stub = `
  const h = globalThis.__sliderHooks;
  export const useState = (v) => [typeof v === 'function' ? v() : v, () => {}];
  export const useRef = (v) => { const r = { current: v }; h.refs.push(r); return r; };
  export const useCallback = (f) => f;
  export const memo = (f) => f;
  export const useEffect = (f) => { h.effects.push(f); };
  export const useLayoutEffect = useEffect;
`;
// what Controls.tsx imports for its other controls, and the wheel's preferences
const unused = {
  './Preferences': ['loadSliderScroll', 'loadSliderScrollStep'],
  './PointCurve': ['CurveMarkView'],
  './agxProfiles': ['DELETE_AGX_PRESET_EVENT', 'importedProfiles', 'LOAD_AGX_PRESET_EVENT', 'useAgxProfiles'],
  './ModuleSwitch': ['ModuleSwitch'],
  './modulePicking': ['usePickButton'],
  './SegmentedControl': ['SegmentedControl'],
};
registerHooks({
  resolve(spec, ctx, next) {
    if (ctx.parentURL === controlsUrl) {
      if (spec === 'react') return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
      const file = './' + spec.split('/').pop().replace(/\.tsx?$/, '');
      const names = unused[file];
      if (names) return { url: 'data:text/javascript,' + encodeURIComponent(names.map((n) => `export const ${n} = () => ${
        n === 'loadSliderScroll' ? true : n === 'loadSliderScrollStep' ? 0.01 : '({})'};`).join('')), shortCircuit: true };
      if (file === './filledSliders') return { url: 'filled:test', shortCircuit: true };
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url !== 'filled:test') return next(url, ctx);
    const real = new URL('../app/src/filledSliders.ts', import.meta.url).href;
    return { format: 'module', shortCircuit: true,
             source: `export { onStep, ownValue, shownControl, shownRange } from ${JSON.stringify(real)};
                      export { loadFilledSliders as useFilledSliders } from ${JSON.stringify(real)};` };
  },
});
await import('./load-app-ts.mjs');
const F = await import('../app/src/filledSliders.ts');
const { settings } = await import('../app/src/settings.ts');
const { controlById } = await import('../app/src/manifest.ts');
const { LOOK_LAYER, lookLayer } = await import('../app/src/lookPadModel.ts');
const { SliderWidget } = await import(controlsUrl);

const find = (e, p) => {
  if (!e || typeof e !== 'object') return undefined;
  if (Array.isArray(e)) { for (const x of e) { const r = find(x, p); if (r) return r; } return undefined; }
  return p(e) ? e : find(e.props?.children, p);
};
function mount(id, value, layer) {
  hooks.refs.length = hooks.effects.length = 0;
  const sent = [];
  const tree = SliderWidget({ control: controlById.get(id), value, neutral: 0, disabled: false, onChange: (v) => sent.push(v), layer });
  let wheel;
  // the row's box is the first ref still empty
  hooks.refs.find((r) => r.current === null).current = {
    addEventListener: (type, f) => { if (type === 'wheel') wheel = f; }, removeEventListener() {} };
  hooks.effects[0]();
  return { sent, wheel: (deltaY) => wheel({ deltaY, preventDefault() {} }),
           range: find(tree, (e) => e.type === 'input' && e.props.type === 'range').props,
           readout: find(tree, (e) => e.type === 'span' && /^value/.test(e.props.className)).props };
}
const turn = (on) => F.storeFilledSliders(on);

test('the setting is off unless it was turned on', () => {
  settings.remove?.('immage.sliders.filled');
  assert.equal(F.loadFilledSliders(), false);
  turn(true); assert.equal(F.loadFilledSliders(), true);
  turn(false); assert.equal(F.loadFilledSliders(), false);
});

test('off: the knob is the slider\'s own value, with the share drawn beside it and no 0 mark', () => {
  turn(false);
  const m = mount('shadows', 12, 46);
  assert.equal(m.range.value, 12);
  assert.deepEqual([m.range.min, m.range.max], [-100, 100]);
  assert.equal(m.range.className, 'layered');
  assert.equal(m.range.style['--layer-pos'], 0.79);
  assert.equal(m.readout.children, controlById.get('shadows').format(58));
  m.range.onChange({ target: { value: '20' } });
  assert.deepEqual(m.sent, [20]);
  const plain = mount('shadows', 12, 0);
  assert.equal(plain.range.className, '');
  assert.equal(plain.range.style, undefined);
});

test('on: one knob at the value the photo gets, and the slider\'s own value is sent', () => {
  turn(true);
  const m = mount('shadows', 12, 46);
  assert.equal(m.range.value, 58);
  assert.equal(m.range.className, 'zeroed layered');
  m.range.onChange({ target: { value: '60' } });
  assert.deepEqual(m.sent, [14]);
  assert.equal(mount('shadows', 12, 0).range.className, 'zeroed');
});

test('on: at the ends of the track no input makes the own value jump', () => {
  turn(true);
  for (const [value, layer, out] of [[100, 55, -40], [-100, -24, 40]]) {
    const m = mount('shadows', value, layer);
    assert.ok(m.range.min <= value + layer && value + layer <= m.range.max, 'the knob is on the track');
    m.wheel(out);
    assert.ok(m.sent.every((v) => v === value), `a notch outward leaves ${value}: ${m.sent}`);
    m.sent.length = 0;
    m.wheel(-out);
    assert.ok(Math.abs(m.sent[0] - value) <= 2, `a notch inward is a notch: ${m.sent}`);
    m.sent.length = 0;
    m.range.onChange({ target: { value: String(value + layer - Math.sign(value)) } });
    assert.deepEqual(m.sent, [value - Math.sign(value)]);
  }
});

test('on: every slider the pad changes keeps its whole range, dragged and typed', () => {
  turn(true);
  for (const id of Object.keys(LOOK_LAYER)) {
    const c = controlById.get(id);
    assert.ok(!c.slider, `${id}: a mapped track would need its own range`);
    for (const [x, y] of [[100, 100], [-100, -100], [37, -61]]) {
      const layer = lookLayer(id, x, y, c.step, 200);
      const { lo, hi } = F.shownRange(c, layer);
      assert.ok(lo <= c.min + Math.min(0, layer) + 1e-6 && hi >= c.max + Math.max(0, layer) - 1e-6, id);
      for (const [value, end] of [[c.min, layer < 0 ? lo : null], [c.max, layer > 0 ? hi : null]]) {
        const s = F.shownControl(c, layer);
        assert.ok(Math.abs(F.ownValue(value === c.min ? s.min : s.max, layer) - value) < 1e-6);
        if (end === null) continue;
        const m = mount(id, 0, layer);
        m.range.onChange({ target: { value: String(end) } });
        assert.deepEqual(m.sent, [value], `${id} reaches ${value}`);
      }
    }
  }
});

test('on: the range input stands on a whole step, whatever the pad adds, and steps on from it', () => {
  turn(true);
  for (const id of Object.keys(LOOK_LAYER)) {
    const c = controlById.get(id);
    for (const y of [40, -40, 73]) for (const x of [40, -73]) {
      const layer = lookLayer(id, x, y, c.step, 100);
      if (!layer) continue;
      const { value, min } = mount(id, 0, layer).range;
      for (const n of [value, min]) assert.equal(n, Number((Math.round(n / c.step) * c.step).toFixed(6)), `${id} at ${n}`);
      const next = Number((value + c.step).toFixed(6));
      const m = mount(id, 0, layer);
      m.range.onChange({ target: { value: String(next) } });
      assert.equal(mount(id, m.sent[0], layer).range.value, next, `${id} one step on`);
    }
  }
});

test('adjust mode shows the sum only while the setting is on', () => {
  const c = controlById.get('shadows'), v = { look_x: 0, look_y: 100, look_strength: 100 };
  turn(false); assert.equal(F.shownLayer(c, v), 0);
  turn(true); assert.equal(F.shownLayer(c, v), 55);
  assert.equal(F.shownLayer(controlById.get('temp'), v), 0);
});
