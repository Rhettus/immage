// SPDX-License-Identifier: GPL-3.0-or-later
// The Negative panel's steps after the profiles: Crop & Straighten and Adjust
// in their places and locked until the border is picked; the note after the
// border pick; a crop on a converted negative setting its photo area and
// balancing once, in one undo step with the crop; Adjust's Temp, Whites and
// Dehaze moving the photo and sharing Basic's rows; and the settings surviving
// Turn Off Conversion and a new border pick. Values are read from the slider
// inputs and step texts, the render from the viewer's canvas.
import assert from 'node:assert/strict';
import { click, inspect, openTool, rangeSelector, reveal, undoRedo } from '../support/controls.mjs';
import { Blocked, expandSections, openStep, panel, textButton } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const steps = t => t.driver.observe(() => Object.fromEntries([...document.querySelectorAll('.negative .step')]
  .map(e => [e.dataset.step, { open: e.classList.contains('open'), locked: e.classList.contains('locked'),
    sum: e.querySelector('.step-sum')?.textContent ?? '' }])));
const order = t => t.driver.observe(() => [...document.querySelectorAll('.negative .step')].map(e => e.dataset.step));
const stepText = (t, id) => t.driver.observe(i => document.querySelector(`.negative .step[data-step="${i}"]`)?.textContent ?? '', id);
const converted = () => !document.querySelector('.negative .step[data-step="base"].locked');
const value = async (t, id, scope = '.negative') =>
  Number((await t.driver.observe(inspect, `${scope} ${rangeSelector(id)}`)).value);
// Adjust's sliders are mounted while its step is open
const adjustValues = async t => {
  await openStep(t, '.negative', 'adjust');
  return { temp: await value(t, 'neg_temp'), tint: await value(t, 'neg_tint'), whites: await value(t, 'neg_whites'),
           dehaze: await value(t, 'neg_dehaze') };
};
// drag a slider's thumb from where it is by `by` of its range
async function nudge(t, id, by) {
  const selector = `.negative ${rangeSelector(id)}`;
  const s = await reveal(t, selector);
  const at = v => ({ x: s.bounds.x + 8 + (s.bounds.width - 16) * (v - s.min) / (s.max - s.min), y: s.y });
  const from = +s.value, span = s.max - s.min;
  const to = Math.min(s.max - span * .05, Math.max(s.min + span * .05, from + span * by));
  await t.driver.drag(at(from), at(to));
  await until(async () => Math.abs(await value(t, id) - from) > span * .02, `${id} moved`);
  return value(t, id);
}
async function openNegative(t) {
  const b = await reveal(t, 'button[data-tour="negative"]');
  if (!b.active) {
    await click(t, 'button[data-tour="negative"]');
    const warned = await until(() => t.driver.observe(() => document.querySelector('.neg-warn') ? 'warn'
      : document.querySelector('button[data-tour="negative"]:is(.on,.active)') ? 'open' : ''), 'negative warning or tool', 10000).catch(() => '');
    // the dialog can render a frame after the button turns active
    if (warned === 'warn' || await until(() => t.driver.observe(() => !!document.querySelector('.neg-warn')), 'negative warning', 3000).then(() => true, () => false))
      await textButton(t, '.neg-warn', 'Continue');
  }
  await openTool(t, 'negative');
  await until(() => t.driver.observe(() => !!document.querySelector('.negative .step')), 'negative steps');
}
async function pickBorder(t) {
  await openStep(t, '.negative', 'border');
  await textButton(t, '.negative', 'Pick Film Border');
  const c = await reveal(t, '.zone-object-box');
  await t.driver.point(c.bounds.x + c.bounds.width * .02, c.bounds.y + c.bounds.height * .02);
  await until(() => t.driver.observe(converted), 'negative converted');
}

export async function negativeSteps(t) {
  if (t.fixture.name !== 'negative') throw new Blocked('Use --fixture negative for conversion tests');
  await openNegative(t);
  // an earlier case in the same launch can leave the photo converted: turn it off first
  if (await t.driver.observe(converted)) {
    await openStep(t, '.negative', 'export');
    await textButton(t, '.positive-foot', 'Turn Off Conversion');
    await until(async () => !(await t.driver.observe(converted)), 'conversion turned off', 15000);
  }
  const baseline = await settledPhoto(t);

  // the steps in order; Crop and Adjust are locked until the border is picked
  const listed = await order(t);
  const at = id => listed.indexOf(id);
  assert(at('border') >= 0 && at('crop') === at('border') + 1, `Crop & Straighten follows Border & Photo Area (${listed})`);
  assert(at('tone') >= 0 && at('adjust') === at('tone') + 1, `Adjust follows Tone (${listed})`);
  let state = await steps(t);
  for (const id of ['crop', 'adjust']) assert(state[id].locked, `${id} locked before the border is picked`);
  await t.evidence('locked');

  // the border pick converts; the note says to crop or pick the area
  await pickBorder(t);
  const first = await settledPhoto(t, p => p.hash !== baseline.hash);
  state = await steps(t);
  for (const id of ['crop', 'adjust']) assert(!state[id].locked, `${id} unlocked by the border`);
  await openStep(t, '.negative', 'border');
  assert((await stepText(t, 'border')).includes('crop to the picture or pick the photo area'), 'the crop-or-area note follows the border pick');
  assert.equal((await adjustValues(t)).temp, 0, 'Temp starts at 0 on the converted negative');
  await t.evidence('converted');

  // Crop & Straighten opens the crop tool; an inward drag and Done crop the
  // photo, set the area from the crop and balance once
  await openStep(t, '.negative', 'crop');
  assert.equal((await steps(t)).crop.sum, 'Not cropped', 'summary before the crop');
  await textButton(t, '.negative .step[data-step="crop"]', 'Crop');
  const handle = await until(() => t.driver.observe(() => {
    const h = document.querySelector('.crop-rect .crop-handle.nw')?.getBoundingClientRect();
    return h && { x: h.x + h.width / 2, y: h.y + h.height / 2 };
  }), 'crop handle');
  await t.driver.drag(handle, { x: handle.x + 60, y: handle.y + 40 });
  await textButton(t, '.crop-buttons', 'Done');
  await openNegative(t);
  await until(async () => (await steps(t)).crop.sum.startsWith('Cropped'), 'the Crop step reads Cropped');
  await openStep(t, '.negative', 'border');
  await until(async () => (await stepText(t, 'border')).includes('the crop is now the photo area'), 'the note says the crop is the area', 30000);
  const balanced = await until(async () => {
    const v = await adjustValues(t); return (v.temp !== 0 || v.tint !== 0) && v;
  }, 'Auto white balance ran once after the crop', 30000);
  const cropped = await settledPhoto(t, p => p.hash !== first.hash);
  await t.evidence('cropped-balanced');
  t.measure({ name: 'crop-balance', temp: balanced.temp, tint: balanced.tint });

  // one undo takes the crop, the area's values and the balance together
  await undoRedo(t, 'undo');
  await until(async () => {
    const v = await adjustValues(t); const s = await steps(t);
    return s.crop.sum === 'Not cropped' && v.temp === 0 && v.tint === 0;
  }, 'one undo restores the uncropped crop and Temp and Tint 0', 15000);
  await settledPhoto(t, p => p.hash !== cropped.hash);
  await t.evidence('crop-undone');

  // Adjust's Temp changes the photo and is Basic's Temp row
  const before = await settledPhoto(t);
  const temp = await nudge(t, 'neg_temp', .2);
  const warmed = await settledPhoto(t, p => p.hash !== before.hash);
  await t.evidence('temp');
  await openTool(t, 'adjust');
  const basic = await panel(t, 'basic');
  await expandSections(t, basic);
  const row = `${basic} ${rangeSelector('neg_temp')}`;
  await until(() => t.driver.observe(s => !!document.querySelector(s), row), 'Basic Temp row edits the negative');
  const shown = await t.driver.observe(inspect, row);
  assert(!shown.disabled, 'Basic Temp is not greyed on a converted negative');
  assert.equal(Number(shown.value), temp, 'Basic and Adjust show the same Temp');
  await openNegative(t);

  // Whites in Adjust changes the photo
  await openStep(t, '.negative', 'adjust');
  const whites = await nudge(t, 'neg_whites', .2);
  const brighter = await settledPhoto(t, p => p.hash !== warmed.hash);
  await t.evidence('whites');

  // Dehaze in Adjust changes the photo and is Basic's Dehaze row, not greyed
  const dehaze = await nudge(t, 'neg_dehaze', .15);
  const dehazed = await settledPhoto(t, p => p.hash !== brighter.hash);
  await t.evidence('dehaze');
  await openTool(t, 'adjust');
  await expandSections(t, basic);
  const hazeRow = `${basic} ${rangeSelector('neg_dehaze')}`;
  await until(() => t.driver.observe(s => !!document.querySelector(s), hazeRow), 'Basic Dehaze row edits the negative');
  const hazeShown = await t.driver.observe(inspect, hazeRow);
  assert(!hazeShown.disabled, 'Basic Dehaze is not greyed on a converted negative');
  assert.equal(Number(hazeShown.value), dehaze, 'Basic and Adjust show the same Dehaze');
  await openNegative(t);

  // turning the conversion off keeps the settings for turning it back on
  await openStep(t, '.negative', 'export');
  await textButton(t, '.positive-foot', 'Turn Off Conversion');
  await settledPhoto(t, p => p.hash === baseline.hash);
  assert((await steps(t)).adjust.locked, 'Adjust locks again once the conversion is off');
  await pickBorder(t);
  await settledPhoto(t, p => p.hash !== baseline.hash);
  const back = await adjustValues(t);
  assert(Math.abs(back.temp - temp) < .5, `Temp kept through turn off and on (${temp} then ${back.temp})`);
  assert.equal(back.whites, whites, 'Whites kept through turn off and on');
  assert.equal(back.dehaze, dehaze, 'Dehaze kept through turn off and on');
  await t.evidence('turned-back-on');
  t.measure({ name: 'negative-steps', temp, whites, dehaze, back,
              hashes: [baseline.hash, first.hash, cropped.hash, warmed.hash, brighter.hash, dehazed.hash] });
}
