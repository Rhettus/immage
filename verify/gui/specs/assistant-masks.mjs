// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// The assistant's mask tools on the open window (mcp/masks.ts). Same setup and boundary as
// specs/assistant-window.mjs: `immage mcp` of this run's binary and profile is the assistant's side,
// and the assertions are on the webview (Masks panel, History, canvas) and on the render it returns.
//
// An assistant's new mask is not selected by the window, so the case clicks its row before it reads
// the sliders, as a user would.
import assert from 'node:assert/strict';
import en from '../../../app/src/locales/en.json' with { type: 'json' };
import { until, pause } from '../support/webdriver.mjs';
import { Blocked, panel, openMaskGroup } from '../support/scenario.mjs';
import { click, openTool, inspect, rangeSelector, undoRedo } from '../support/controls.mjs';
import { settledPhoto } from './smoke.mjs';
import { prepare, ensureOn, withClient, windowPhoto, historyRows } from './assistant-window.mjs';

const label = (key, values) => Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, v), en[key]);
const step = (key, name) => label('fields.history.assistant', { step: label(key, { name }) });

const maskNames = t => t.driver.observe(() => [...document.querySelectorAll('.mask-list > li .mask-row .name')].map(n => n.textContent.trim()));
const selectedName = t => t.driver.observe(() => document.querySelector('.mask-list > li.on .mask-row .name')?.textContent.trim() ?? null);
const partNames = t => t.driver.observe(() => [...document.querySelectorAll('.mask-list > li.on .shape-list li .name')].map(n => n.textContent.trim()));
const namesAre = (t, want, what) => until(async () => JSON.stringify(await maskNames(t)) === JSON.stringify(want), what);
// the steps that count: a new step drops the undone ones
const live = async t => (await historyRows(t)).filter(r => !r.undone);

const meanError = (a, b) => { let e = 0; for (let i = 0; i < a.rgba.length; i++) e += Math.abs(a.rgba[i] - b.rgba[i]); return e / a.rgba.length; };
// mean luma and mean error of rows y0..y1 (fractions) of the settled 64x64 frame
const rowsOf = (y0, y1) => ({ from: Math.floor(y0 * 64) * 256, to: Math.floor(y1 * 64) * 256 });
const lumaIn = (p, y0, y1) => {
  const { from, to } = rowsOf(y0, y1); let sum = 0;
  for (let i = from; i < to; i += 4) sum += p.rgba[i] * .2126 + p.rgba[i + 1] * .7152 + p.rgba[i + 2] * .0722;
  return sum * 4 / (to - from);
};
const errorIn = (a, b, y0, y1) => {
  const { from, to } = rowsOf(y0, y1); let sum = 0;
  for (let i = from; i < to; i++) sum += Math.abs(a.rgba[i] - b.rgba[i]);
  return sum / (to - from);
};
// the top and bottom quarter of a returned render: mean red minus the mean of green and blue
const redness = (t, data) => t.driver.command('POST', '/execute/async', { args: [data], script: `
  const [b64, done] = [arguments[0], arguments[arguments.length - 1]];
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0, 64, 64);
    const lead = y => { const d = x.getImageData(0, y, 64, 16).data; let s = 0;
      for (let i = 0; i < d.length; i += 4) s += d[i] - (d[i + 1] + d[i + 2]) / 2; return s / 1024; };
    done({ w: img.naturalWidth, h: img.naturalHeight, top: lead(0), bottom: lead(48) });
  };
  img.onerror = () => done(null);
  img.src = 'data:image/jpeg;base64,' + b64;` });

// the Masks tool with no mask, and its settled picture
async function openMasks(t) {
  await openTool(t, 'masks');
  assert.deepEqual(await maskNames(t), [], 'the photo has no mask to begin with');
  return settledPhoto(t);
}
async function select(t, name) {
  if (await selectedName(t) !== name) await click(t, '.mask-list > li .mask-row .name');
  await until(async () => await selectedName(t) === name, `${name} selected`);
}
async function sliderIs(t, group, id, value) {
  await openMaskGroup(t, group);
  await until(async () => {
    const c = await t.driver.observe(inspect, rangeSelector(id));
    return c && Math.abs(+c.value - value) < .005;
  }, `${id} shows ${value}`);
}

// a top-down linear gradient: covers the top of the photo, not the bottom
const TOP = { type: 'gradient', x: .5, y: .5, angle: 90, width: .2 };

export async function assistantMask(t) {
  await prepare(t);
  await ensureOn(t);
  const baseline = await openMasks(t);
  const before = await live(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    const added = await c.call('add_mask', { parts: [TOP], values: { l_exposure: -2 } });
    assert(!added.isError && added.json?.mask?.name, `add_mask answered (${added.text})`);
    const name = added.json.mask.name;
    await namesAre(t, [name], 'the mask is listed in the Masks panel');
    let rows = await historyRows(t);
    assert.deepEqual(rows.slice(before.length).map(r => r.text), [step('fields.history.assistantMaskNew', name)],
      'exactly one new History step, the assistant\'s New mask');
    await select(t, name);
    await sliderIs(t, 'Tone', 'l_exposure', -2);
    const masked = await settledPhoto(t, p => p.hash !== baseline.hash);
    t.measure({ name: 'assistant-mask-canvas', top: [lumaIn(baseline, 0, .25), lumaIn(masked, 0, .25)],
      bottomError: errorIn(baseline, masked, .75, 1) });
    assert(lumaIn(masked, 0, .25) < lumaIn(baseline, 0, .25) - 3, 'the masked top is darker');
    assert(errorIn(baseline, masked, .75, 1) < 1, 'the bottom, outside the mask, did not change');
    await t.evidence('assistant-mask-added');

    const plain = await c.call('render', { size: 256 });
    const overlaid = await c.call('render', { size: 256, mask: name });
    assert(!plain.isError && plain.image && !overlaid.isError && overlaid.image, `both renders answered (${plain.text} / ${overlaid.text})`);
    const a = await redness(t, plain.image.data), b = await redness(t, overlaid.image.data);
    assert(a && b, 'both renders decode');
    t.measure({ name: 'assistant-mask-render', plain: a, overlaid: b });
    assert(b.top > a.top + 20, `the render with the mask is redder where the mask is (${a.top} -> ${b.top})`);
    assert(Math.abs(b.bottom - a.bottom) < 8, `and not outside it (${a.bottom} -> ${b.bottom})`);

    const renamed = 'Darker top';
    const edited = await c.call('edit_mask', { mask: name, rename: renamed });
    assert(!edited.isError, `edit_mask answered (${edited.text})`);
    await namesAre(t, [renamed], 'the list shows the new name');
    await until(async () => await selectedName(t) === renamed, 'the selection followed the rename');
    await sliderIs(t, 'Tone', 'l_exposure', -2);
    rows = await historyRows(t);
    assert.equal(rows.length, before.length + 2, 'one step for the rename');
    assert.equal(rows.at(-1).text, step('fields.history.assistantMask', name), 'it is named for the mask as it was');
    await t.evidence('assistant-mask-renamed');

    const deleted = await c.call('delete_mask', { mask: renamed });
    assert(!deleted.isError, `delete_mask answered (${deleted.text})`);
    await namesAre(t, [], 'the list is empty');
    rows = await historyRows(t);
    assert.equal(rows.length, before.length + 3, 'one step for the delete');
    assert.equal(rows.at(-1).text, step('fields.history.assistantMaskDelete', renamed), 'labelled as a delete');
    await settledPhoto(t, p => meanError(p, baseline) < 1);

    await undoRedo(t, 'undo');
    await namesAre(t, [renamed], 'Undo brings the mask back');
    assert((await historyRows(t)).at(-1).undone, 'the delete step is the undone one');
    await settledPhoto(t, p => meanError(p, masked) < 1);
    await select(t, renamed);
    await sliderIs(t, 'Tone', 'l_exposure', -2);
    await t.evidence('assistant-mask-undo');
    await undoRedo(t, 'redo');
    await namesAre(t, [], 'Redo removes it');
    assert(!(await historyRows(t)).at(-1).undone, 'the delete step applies again');
    await settledPhoto(t, p => meanError(p, baseline) < 1);

    // Path component from plain [x, y] points (Immage computes curves)
    const pathAdded = await c.call('add_mask', {
      parts: [{ type: 'path', points: [[0.1, 0.05], [0.9, 0.05], [0.9, 0.35], [0.1, 0.35]], feather: 0.01 }],
      values: { l_exposure: -2 },
    });
    assert(!pathAdded.isError && pathAdded.json?.mask?.parts?.[0]?.type === 'path',
      `add_mask path answered (${pathAdded.text})`);
    const pathName = pathAdded.json.mask.name;
    await namesAre(t, [pathName], 'the path mask is listed in the Masks panel');
    const pathDel = await c.call('delete_mask', { mask: pathName });
    assert(!pathDel.isError, `delete_mask path answered (${pathDel.text})`);
    await namesAre(t, [], 'the path mask is deleted');
  });
  await openTool(t, 'adjust');
}

export async function assistantMaskRefused(t) {
  await prepare(t);
  await ensureOn(t);
  const exposure = async () => { await panel(t, 'basic'); return +(await t.driver.observe(inspect, rangeSelector('exposure'))).value; };
  const start = await exposure();
  const target = start + 1 > 4 ? start - 1 : start + 1;
  await withClient(t, async c => {
    await windowPhoto(t, c);
    // a redo entry to keep
    const set = await c.call('set_adjustments', { values: { exposure: target } });
    assert(!set.isError, `the first edit (${set.text})`);
    await until(async () => Math.abs(await exposure() - target) < .05, 'the edit shown');
    await undoRedo(t, 'undo');
    await until(async () => Math.abs(await exposure() - start) < .05, 'undone');
    const picture = await openMasks(t);
    const before = await historyRows(t);
    assert(before.at(-1).undone, 'a redo entry exists');

    const bad = await c.call('add_mask', { parts: [TOP], values: { l_temp: 20, l_exposure: 99 } });
    t.measure({ name: 'refused-reply', text: bad.text.slice(0, 300) });
    assert(bad.isError && /nothing was changed/.test(bad.text) && /l_exposure/.test(bad.text), `the call is refused for the bad slider (${bad.text})`);
    await pause(1500);
    assert.deepEqual(await historyRows(t), before, 'History is exactly as it was: no step, redo kept');
    assert.deepEqual(await maskNames(t), [], 'no mask was made');
    assert(meanError(await settledPhoto(t), picture) < 1, 'the picture did not change');
    await t.evidence('assistant-mask-refused');
    await undoRedo(t, 'redo');
    await until(async () => Math.abs(await exposure() - target) < .05, 'Redo still brings the earlier step back');
    await undoRedo(t, 'undo');
    await until(async () => Math.abs(await exposure() - start) < .05, 'undone again');
  });
}

export async function assistantMaskAi(t) {
  await prepare(t);
  await ensureOn(t);
  const baseline = await openMasks(t);
  const before = await live(t);
  await withClient(t, async c => {
    await windowPhoto(t, c);
    // the subtracted strip makes a second part, so the panel names the AI one in its part list
    const added = await c.call('add_mask', { parts: [{ type: 'object', box: [.25, .25, .75, .75] },
      { type: 'gradient', x: .5, y: .05, angle: 90, width: .05, mode: 'subtract' }], values: { l_exposure: -2 } });
    t.measure({ name: 'ai-mask-reply', isError: added.isError, text: added.text.slice(0, 400) });
    if (added.isError && /Object model is not installed/.test(added.text))
      throw new Blocked('assistant-mask-ai needs the mask-object-sam21-small model in build/ai-models (the runner copies it into the test profile)');
    assert(!added.isError && added.json?.mask?.name, `add_mask answered (${added.text})`);
    const name = added.json.mask.name;
    assert(name.startsWith('Object'), `the mask is named for its AI selection (${name})`);
    assert.equal(added.json.mask.parts[0].type, 'object');
    await namesAre(t, [name], 'the mask is listed');
    assert.deepEqual((await historyRows(t)).slice(before.length).map(r => r.text), [step('fields.history.assistantMaskNew', name)], 'one step');
    await select(t, name);
    await until(async () => JSON.stringify(await partNames(t)) === JSON.stringify(['Object', 'Linear Gradient']), 'the panel lists the Object part');
    await sliderIs(t, 'Tone', 'l_exposure', -2);
    const masked = await settledPhoto(t, p => p.hash !== baseline.hash);
    assert(lumaIn(masked, 0, 1) < lumaIn(baseline, 0, 1), 'the selection darkens the picture');
    // the window keeps the soft edge as pixels beside the photo (this run's copy)
    await until(async () => (await t.fixtureFiles()).includes(`${t.fixture.file}.dtdata`), 'the mask\'s pixels are in a .dtdata beside the photo');
    await t.evidence('assistant-mask-ai');

    // Subject's model is not in the test profile: refused, and nothing is downloaded or changed
    const rows = await historyRows(t);
    const missing = await c.call('add_mask', { parts: [{ type: 'subject' }], values: { l_exposure: 1 } });
    t.measure({ name: 'missing-model-reply', text: missing.text.slice(0, 300) });
    assert(missing.isError && /nothing was changed/.test(missing.text) && /Subject model is not installed/.test(missing.text),
      `a missing model is refused (${missing.text})`);
    await pause(1500);
    assert.deepEqual(await historyRows(t), rows, 'no History step');
    assert.deepEqual(await maskNames(t), [name], 'no mask was added');
    assert(meanError(await settledPhoto(t), masked) < 1, 'the picture did not change');
    await t.evidence('assistant-mask-ai-missing');

    const deleted = await c.call('delete_mask', { mask: name });
    assert(!deleted.isError, `delete_mask cleans up (${deleted.text})`);
    await namesAre(t, [], 'the list is empty again');
  });
  await openTool(t, 'adjust');
}
