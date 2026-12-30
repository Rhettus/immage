// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { extname } from 'node:path';
import { click, rangeSelector, reveal } from '../support/controls.mjs';
import { panel } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

// Basic's Look tab: the pad and Strength show there, a keyboard move changes
// the photo and moves Exposure's one knob to the value the photo gets, in
// orange, the Sliders tab names the look and Show comes back, and Reset
// returns the photo
const CTRL = '\uE009';
const LOOK_TAB = '.basic-view button[data-value="look"]';
const SLIDERS_TAB = '.basic-view button[data-value="sliders"]';
export async function lookPad(t) {
  const state = () => t.driver.observe((exposure) => {
    const pad = document.querySelector('.look-pad');
    const strength = document.querySelector('[data-control-id="look_strength"]');
    const own = document.querySelector(exposure);
    const readout = own?.closest('.slider')?.querySelector('.value');
    return {
      pad: pad ? { text: pad.getAttribute('aria-valuetext'), visible: pad.getBoundingClientRect().width > 0 } : null,
      strength: !!strength && strength.getBoundingClientRect().width > 0,
      exposure: own ? Number(own.value) : null,
      layered: !!readout?.classList.contains('layered'),
      elsewhere: !!document.querySelector('.look-elsewhere'),
      reset: document.querySelector('.look-actions button')?.disabled ?? null,
    };
  }, rangeSelector('exposure'));
  await panel(t, 'basic');
  await click(t, LOOK_TAB);
  await until(async () => (await state()).pad?.visible, 'the Look pad on the Look tab');
  const start = await state();
  assert(start.strength, 'Strength shows under the pad');
  const original = await settledPhoto(t);
  t.measure({ name: 'look-pad-start', pad: start.pad.text, exposure: start.exposure });

  // focus the pad on its center (a click there sets it to the center), then
  // Shift+Up four times: Bright 40
  await click(t, '.look-pad');
  // Shift held for each arrow: keys() lets go of it before the next key
  for (let n = 0; n < 4; n++) await t.driver.chord('\uE008', '\uE013');
  const moved = await until(async () => { const s = await state(); return /40/.test(s.pad?.text ?? '') && s; },
    'the pad at Bright 40');
  const bright = await settledPhoto(t, photo => photo.hash !== original.hash);
  assert(moved.exposure > start.exposure, 'the Exposure knob stands at the value the photo gets');
  assert(moved.layered, 'Exposure shows the pad share in its readout');
  assert.equal(moved.reset, false, 'Reset is enabled once the pad moves');
  await t.evidence('look-bright-40');

  // the Sliders tab hides the pad and names the look; Show brings it back
  await click(t, SLIDERS_TAB);
  await until(async () => { const s = await state(); return !s.pad && s.elsewhere; }, 'the look note on the Sliders tab');
  await t.evidence('sliders-tab-note');
  await click(t, '.look-elsewhere button');
  await until(async () => (await state()).pad?.visible, 'Show returns to the Look tab');

  // Reset: the pad at its center and the photo as it was
  await click(t, '.look-actions button');
  await until(async () => { const s = await state(); return s.reset === true && !s.layered; }, 'the pad reset');
  assert.equal((await state()).exposure, start.exposure, 'the Exposure knob is back at its own value');
  await settledPhoto(t, photo => photo.hash === original.hash);
  t.measure({ name: 'look-pad', original: original.hash, bright: bright.hash });
  // leave Basic on the Sliders tab, as the other cases expect
  await click(t, SLIDERS_TAB);
}

// Preferences' Filled sliders: off to begin with; on, the knobs are filled, 0
// is marked, and the pad's share is part of Exposure's one knob. An arrow key
// there steps the shown value and the pad stays where it is
const FILLED = '[data-pref-label="Filled sliders"] input';
export async function lookPadFilled(t) {
  const setFilled = async on => {
    await click(t, 'button[data-tour="prefs"]');
    await until(() => t.driver.observe(s => !!document.querySelector(s), FILLED), 'Filled sliders in Preferences');
    const before = await t.driver.observe(s => document.querySelector(s).checked, FILLED);
    assert.equal(before, !on, `Filled sliders is ${on ? 'off' : 'on'} before the switch`);
    const below = await t.driver.observe(() => document.querySelector('[data-pref-label="Theme"]')?.nextElementSibling?.dataset.prefLabel);
    assert.equal(below, 'Filled sliders', 'the switch is right under Theme');
    await click(t, FILLED);
    await until(() => t.driver.observe(v => document.documentElement.hasAttribute('data-filled-sliders') === v, on), `Filled sliders ${on ? 'on' : 'off'}`);
    await t.evidence(`filled-preference-${on ? 'on' : 'off'}`);
    await click(t, '.prefs-foot button');
    await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
  };
  const range = rangeSelector('exposure');
  const state = () => t.driver.observe(sel => {
    const own = document.querySelector(sel);
    return { value: Number(own.value), readout: parseFloat(own.closest('.slider').querySelector('.value').textContent.replace('\u2212', '-')),
             zeroed: own.classList.contains('zeroed'), layered: own.classList.contains('layered'),
             pad: document.querySelector('.look-pad')?.getAttribute('aria-valuetext') ?? null,
             reset: document.querySelector('.look-actions button')?.disabled ?? null };
  }, range);
  await panel(t, 'basic');
  await click(t, LOOK_TAB);
  await until(async () => (await state()).pad !== null, 'the Look pad on the Look tab');
  const start = await state();
  assert.equal(start.zeroed, false, 'no 0 mark while the setting is off');
  const original = await settledPhoto(t);
  await setFilled(true);
  await until(async () => (await state()).zeroed, '0 marked on Exposure');

  const focus = () => t.driver.observe(() => ({ on: document.activeElement?.className ?? null,
    tab: document.querySelector('.basic-view button.active')?.dataset.value ?? null,
    pad: document.querySelector('.look-pad')?.getAttribute('aria-valuetext') ?? null }));
  t.measure({ name: 'after-preferences', ...await focus() });
  await click(t, '.look-pad');
  t.measure({ name: 'pad-clicked', ...await focus() });
  assert.equal((await focus()).on, 'look-pad', 'a click on the pad focuses it');
  // Shift held for each arrow: a step of 10
  for (let n = 1; n <= 4; n++) {
    await t.driver.chord('\uE008', '\uE013');
    t.measure({ name: `shift-up-${n}`, ...await focus() });
  }
  const moved = await until(async () => { const s = await state(); return /40/.test(s.pad) && s.layered && s; }, 'the pad at Bright 40');
  await settledPhoto(t, photo => photo.hash !== original.hash);
  assert(moved.value > start.value, 'the knob stands at the value the photo gets');
  assert(Math.abs(moved.value - moved.readout) < 0.011, `the knob and the readout agree: ${moved.value}, ${moved.readout}`);
  await t.evidence('filled-look-bright-40');

  // a press three quarters along the track puts the knob there, and an arrow
  // key steps on from it: the sum moves, the pad does not
  await reveal(t, range);
  const track = await t.driver.observe(sel => {
    const e = document.querySelector(sel), r = e.getBoundingClientRect();
    return { x: r.left + r.width * 0.75, y: r.top + r.height / 2, at: Number(e.min) + (e.max - e.min) * 0.75 };
  }, range);
  await t.driver.point(track.x, track.y);
  const pressed = await until(async () => { const s = await state(); return s.value > moved.value + 1 && s; }, 'the knob at the pressed place');
  // the ends of the track lie half a knob in from its box
  assert(Math.abs(pressed.value - track.at) < 0.4, `the knob is under the pointer: ${pressed.value}, ${track.at}`);
  assert(Math.abs(pressed.value - pressed.readout) < 0.011, `the readout follows: ${pressed.readout}`);
  assert(pressed.layered, 'the slider still holds the pad share');
  await t.driver.keys('\uE014');
  const stepped = await until(async () => { const s = await state(); return s.value !== pressed.value && s; }, 'Exposure stepped');
  assert(Math.abs(stepped.value - pressed.value - 0.01) < 0.006, `one step: ${pressed.value} to ${stepped.value}`);
  assert.equal(stepped.pad, moved.pad, 'the pad stays where it is');
  await t.driver.keys('\uE003');
  await until(async () => Math.abs((await state()).value - moved.value) < 0.011, 'Backspace returns the own value to 0');

  await click(t, '.look-actions button');
  await until(async () => { const s = await state(); return s.reset === true && !s.layered; }, 'the pad reset');
  await settledPhoto(t, photo => photo.hash === original.hash);
  await setFilled(false);
  const end = await state();
  assert.equal(end.zeroed, false, 'the 0 mark goes with the setting');
  assert.equal(end.value, start.value);
  await click(t, SLIDERS_TAB);
}

// A mouse drag on the pads. Once a pad's nine looks are in, the photo follows
// the dot from them (the blend), the release makes one edit and the blend goes
// when that edit is drawn; one undo takes it back. A drag begun while the next
// photo opens ends with the photo it began on: neither photo gets an edit
const MOOD_TAB = 'button[data-value="mood"]';
export const dragSecond = file => `drag-second${extname(file)}`;
const thumb = file => `.filmstrip .thumb[title=${JSON.stringify(file)}]`;
function padTools(t) {
  // both panels may be open, each with its pad
  let scope = '[data-panel-id="basic"]';
  const see = () => t.driver.observe((own) => {
    const pad = document.querySelector(`${own} .look-pad`), c = document.querySelector('canvas.hover-preview');
    const r = pad?.getBoundingClientRect();
    let hash = 0;
    if (c?.width) {
      const s = document.createElement('canvas'); s.width = s.height = 24;
      const x = s.getContext('2d'); x.drawImage(c, 0, 0, 24, 24);
      for (const v of x.getImageData(0, 0, 24, 24).data) hash = (hash * 31 + v) | 0;
    }
    return { text: pad?.getAttribute('aria-valuetext') ?? null, box: r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null,
      blend: !!c && !c.classList.contains('off'), hash, preparing: !!document.querySelector(`${own} .look-status`),
      active: document.querySelector('.filmstrip .thumb.active')?.title ?? null };
  }, scope);
  const ready = () => until(async () => { const s = await see(); return s.box && !s.preparing && s; }, 'the pad filled in', 90000);
  // a drag blends only once the full-size set is in as well, after the pad's own
  const place = (s, fx, fy) => ({ x: s.box.x + s.box.w * fx, y: s.box.y + s.box.h * fy });
  const blended = async (name) => {
    for (let n = 0; n < 12; n++) {
      const s = await ready();
      await t.driver.hold(place(s, 0.5, 0.5), place(s, 0.75, 0.3));
      const now = await see();
      if (now.blend) return now;
      // sent to the engine at each move: a real edit, taken back before the next try
      await t.driver.release();
      await click(t, `${scope} .look-pad`, 2);
      await settledPhoto(t);
      await pause(2000);
    }
    throw Error(`${name}: no drag was drawn from the pad's own looks`);
  };
  return { see, ready, place, blended, within: async id => { scope = await panel(t, id); return scope; } };
}

export async function lookPadDrag(t) {
  const { see, ready, blended, within } = padTools(t);
  for (const [id, tab] of [['basic', LOOK_TAB], ['colorgrading', MOOD_TAB]]) {
    const scope = await within(id);
    await click(t, `${scope} ${tab}`);
    await reveal(t, `${scope} .look-pad`);
    const start = await ready();
    const original = await settledPhoto(t);
    const held = await blended(id);
    assert.notEqual(held.text, start.text, `${id}: the dot follows the pointer`);
    await t.evidence(`${id}-held`);
    await t.driver.release();
    const edited = await settledPhoto(t, photo => photo.hash !== original.hash);
    const done = await until(async () => { const s = await see(); return !s.blend && s; }, `${id}: the blend goes once the edit is drawn`);
    assert.equal(done.text, held.text, `${id}: the dot stays where it was let go`);
    await t.evidence(`${id}-released`);
    await t.driver.chord(CTRL, 'z');
    await settledPhoto(t, photo => photo.hash === original.hash);
    assert.equal((await see()).text, start.text, `${id}: one undo takes the drag back`);
    t.measure({ name: `${id}-drag`, held: held.text, original: original.hash, edited: edited.hash });
  }
  await panel(t, 'basic');
  await click(t, SLIDERS_TAB);
}

export async function lookPadLeave(t) {
  const a = t.fixture.file, b = dragSecond(a);
  const { see, ready, place, blended, within } = padTools(t);
  // the next photo is clicked and the dot grabbed before it opens (the arrow
  // keys belong to the pad and Tab hides the panels, so no key does it)
  const scope = await within('basic');
  await click(t, LOOK_TAB);
  await reveal(t, `${scope} .look-pad`);
  const start = await ready();
  await blended('before leaving');
  await t.driver.release();
  await settledPhoto(t);
  await t.driver.chord(CTRL, 'z');
  await until(async () => (await see()).text === start.text, 'the first photo as it was');
  await settledPhoto(t);
  const pad = await ready();
  const to = await t.driver.observe(s => { const r = document.querySelector(s).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, thumb(b));
  await t.driver.point(to.x, to.y);
  await t.driver.hold(place(pad, 0.5, 0.5), place(pad, 0.75, 0.3));
  // whether the first photo's blend was up as the next one came in depends on the computer's speed
  const over = await see();
  t.measure({ name: 'grabbed-while-leaving', blend: over.blend, dot: over.text, active: over.active });
  await until(async () => (await see()).active === b, 'the second photo open', 30000);
  // a held button keeps every render a draft (App's `dragging`): the final
  // frame comes after the release
  await until(async () => { const s = await see(); return s.text === start.text && !s.blend; }, 'the next photo free of the drag while the dot is still held', 15000);
  await pause(1500);
  const kept = await see();
  t.measure({ name: 'still-held', blend: kept.blend, dot: kept.text });
  assert(kept.text === start.text && !kept.blend, 'and it stays so');
  await t.evidence('left-while-held');
  await t.driver.release();
  await settledPhoto(t);
  await until(async () => { const s = await see(); return s.text === start.text && !s.blend; },
    'the next photo has no pad edit and nothing painted over it', 15000);
  await t.evidence('left-released');
  await click(t, thumb(a));
  await until(async () => (await see()).active === a, 'the first photo again', 30000);
  await settledPhoto(t);
  await until(async () => (await see()).text === start.text, 'the first photo has no edit from it either', 15000);
  await click(t, SLIDERS_TAB);
}
