// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, inspect, openTool, undoRedo } from '../support/controls.mjs';
import { resetAll, choose, openStep } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { startup, settledPhoto, settledReset } from './smoke.mjs';
import { prepareNegative } from './workflows.mjs';

const input = '[data-control-id="neg_input_profile"] select';
// the border swatch sits in a folded step; the later steps unlock with the conversion
const converted = () => !document.querySelector('.negative .step[data-step="base"].locked');
const working = '[data-control-id="neg_working_profile"] select';
export async function colorProfiles(t) {
  await prepareNegative(t);
  await openStep(t, '.negative', 'profiles');
  const original = await settledPhoto(t);
  const values = async () => [Number((await t.driver.observe(inspect, input)).value),
    Number((await t.driver.observe(inspect, working)).value)];
  await until(async () => (await t.driver.observe(inspect, input))?.options?.some(o => o.label === 'Immage test scanner'), 'input ICC loaded');
  const inputOptions = (await t.driver.observe(inspect, input)).options;
  const workOptions = (await t.driver.observe(inspect, working)).options;
  assert(workOptions.some(o => o.label === 'Immage test working'), 'working ICC loaded');
  assert(!workOptions.some(o => o.label === 'Immage test scanner'), 'input-only ICC excluded from working menu');
  // the menus list only profiles that suit film scans (negProfiles.ts): the
  // synthetic negative is not a raw, so no camera matrices; Default for Photo
  // names the profile it resolves to; ICC files stay
  const labels = o => o.map(x => x.label);
  assert(!labels(inputOptions.filter(o => o.value !== '0')).some(l => /matrix|\bLab\b|XYZ|infrared|\bPQ\b|\bHLG\b/i.test(l)),
    `Input menu hides matrices, Lab, XYZ, infrared and HDR (${labels(inputOptions)})`);
  assert(!labels(workOptions.filter(o => o.value !== '0')).some(l => /sRGB|Adobe|matrix|\bLab\b|XYZ|infrared|\bPQ\b|\bHLG\b/i.test(l)),
    `Working menu lists only linear and ICC profiles (${labels(workOptions)})`);
  for (const [name, options] of [['Input', inputOptions], ['Working', workOptions]])
    assert(/^Default for Photo \(.+\)$/.test(options.find(o => o.value === '0')?.label ?? ''), `${name} Default for Photo names its profile`);
  assert(await t.driver.observe(() => /linear Rec2020/.test(document.querySelector('.negative .step.open')?.textContent ?? '')), 'Profiles hint suggests linear Rec2020');
  const defaults = await values();
  assert(defaults[0] > 0 && defaults[1] > 0);
  await choose(t, input, 3); // Adobe RGB
  const changed = await settledPhoto(t, p => p.hash !== original.hash);
  assert.equal((await values())[1], defaults[1], 'input choice preserves working profile');
  // Profiles step keeps its standing guidance; the change note is shown in Border & Photo Area
  assert(await t.driver.observe(() => document.querySelector('.negative .step.open').textContent.includes('pick the border and photo area again')), 'repick guidance in Profiles step');
  await openStep(t, '.negative', 'border');
  assert(await t.driver.observe(() => document.querySelector('.negative .step.open').textContent.includes('Profile changed: pick the film border')), 'repick note in Border step');
  await openStep(t, '.negative', 'profiles');
  await t.evidence('input-profile');
  await undoRedo(t, 'undo');
  await settledReset(t, original, changed, 'profile-undo');
  assert.deepEqual(await values(), defaults);
  await choose(t, working, 4); // linear Rec709
  await settledPhoto(t, p => p.hash !== original.hash);
  assert.equal((await values())[0], defaults[0], 'working choice preserves input profile');
  await choose(t, working, 0);
  await settledReset(t, original, changed, 'profile-default');
  const scanner = inputOptions.find(o => o.label === 'Immage test scanner').value;
  const work = workOptions.find(o => o.label === 'Immage test working').value;
  await choose(t, input, scanner);
  await choose(t, working, work);
  const icc = await settledPhoto(t, p => p.hash !== original.hash);
  await until(async () => (await t.sidecars()).some(s => s.includes('colorin')), 'color profile sidecar saved');
  await t.evidence('icc-profiles');
  await t.restart();
  await startup(t);
  await openTool(t, 'negative');
  await until(async () => (await values()).every((v, i) => v === Number([scanner, work][i])), 'ICC selections survive restart');
  assert.equal((await settledPhoto(t)).hash, icc.hash, 'ICC render survives restart');
  await t.evidence('profiles-after-restart');
  // Reset all includes both profiles, and undo brings back the conversion.
  await resetAll(t);
  await until(async () => !(await t.driver.observe(converted)), 'Reset all turns conversion off');
  assert.deepEqual(await values(), defaults, 'Reset all restores profile defaults');
  await settledPhoto(t, p => p.hash !== icc.hash);
  await t.evidence('profiles-reset');
  await undoRedo(t, 'undo');
  await until(async () => (await values()).every((v, i) => v === Number([scanner, work][i]))
    && await t.driver.observe(converted),
    'Undo Reset all restores conversion and profile selections', 10000);
  await settledPhoto(t, p => p.hash === icc.hash);
  assert.deepEqual(await values(), [Number(scanner), Number(work)]);
  t.measure({ name: 'color-profiles', defaults, icc: [scanner, work], restartHash: icc.hash });
}
