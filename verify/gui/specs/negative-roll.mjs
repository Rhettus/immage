// SPDX-License-Identifier: GPL-3.0-or-later
// Calibrate roll (11edbd55; app/src/rollAuto.ts, App.tsx calibrateRoll): five
// camera-scanned color negatives of one roll. The first is converted by a film
// border drag and a photo area drag; with all five selected the Negative
// panel offers "Calibrate roll (5 photos)". It converts the others, gives all
// five one set of negadoctor values, shows its progress and Stop, and ends with
// the "Calibrated 5 frames" status. One Undo puts every photo back. run.mjs
// copies five RAWs from local.json's negativeRoll folder, without sidecars,
// as roll-1..roll-5 and launches with roll-1. Reads the sidecars of the run's
// own fixture folder only.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { click, openTool, reveal, undoRedo } from '../support/controls.mjs';
import { Blocked, openStep, textButton } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const en = JSON.parse(await readFile(new URL('../../../app/src/locales/en.json', import.meta.url), 'utf8'));
const say = (key, n) => en[key].replaceAll('{n}', String(n));
const COUNT = 5;
const cell = name => `.filmstrip .thumb[title=${JSON.stringify(name)}]`;
const converted = () => !document.querySelector('.negative .step[data-step="base"].locked');
const selected = t => t.driver.observe(() => [...document.querySelectorAll('.filmstrip .thumb.selected')].map(e => e.dataset.imgid).sort());
const status = t => t.driver.observe(() => document.querySelector('.status')?.textContent ?? '');
const busy = t => t.driver.observe(() => !!document.querySelector('[data-batch-paste="busy"]'));

// The latest negadoctor history entry in effect (below history_end) of a sidecar
// text, or null: { enabled, params }. The params blob is darktable's own string.
export function negadoctorState(text) {
  const end = Number(text.match(/darktable:history_end="(\d+)"/)?.[1] ?? Infinity);
  let last = null;
  for (const entry of text.match(/<rdf:li\s[^>]*?darktable:operation="negadoctor"[^>]*?\/>/gs) ?? []) {
    const num = Number(entry.match(/darktable:num="(\d+)"/)?.[1]);
    if (num >= end) continue;
    if (!last || num >= last.num)
      last = { num, enabled: entry.match(/darktable:enabled="(\d)"/)?.[1] === '1', params: entry.match(/darktable:params="([^"]*)"/)?.[1] ?? '' };
  }
  return last && { enabled: last.enabled, params: last.params };
}
const sidecarState = async (t, file) => {
  const s = (await t.sidecarsNamed()).find(x => x.file === `${file}.xmp`);
  return s ? negadoctorState(s.text) : null;
};
// the sidecar is written after the edit: wait until four reads in a row agree
async function stableState(t, file, test = () => true, what = file) {
  let last = null, same = 0;
  return until(async () => {
    const now = await sidecarState(t, file);
    same = now && last && now.params === last.params && now.enabled === last.enabled ? same + 1 : 0;
    last = now;
    return same >= 4 && test(now) && now;
  }, `sidecar of ${what} settled`, 60000);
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
}
// Drag a box over the photo while an eyedropper waits. The box element covers
// the shown (uncropped) frame, so its bounds map the image-relative corners
// [x0, y0, x1, y1] (0-1) to screen points.
async function dragBox(t, [x0, y0, x1, y1]) {
  const box = await until(async () => {
    const c = await reveal(t, '.zone-object-box').catch(() => null);
    return c?.bounds?.width > 50 && c.bounds.height > 50 && c;
  }, 'the photo box waiting for a drag');
  const { x, y, width, height } = box.bounds;
  await t.driver.drag({ x: x + width * x0, y: y + height * y0 }, { x: x + width * x1, y: y + height * y1 });
  return { x, y, width, height };
}

export async function negativeRoll(t) {
  if (!t.fixture.raw || !/^roll-1\./.test(t.fixture.file))
    throw new Blocked('negative-roll needs the runner\'s negativeRoll fixture (add "negativeRoll" to local.json)');
  const names = Array.from({ length: COUNT }, (_, i) => `roll-${i + 1}${t.fixture.file.match(/\.[^.]+$/)[0]}`);
  for (const name of names)
    await until(() => t.driver.observe(s => !!document.querySelector(s), cell(name)), `imported ${name}`, 60000);
  const baseline = await settledPhoto(t);
  await openNegative(t);
  await until(() => t.driver.observe(() => !!document.querySelector('.negative .step')), 'negative steps');

  // the film's outer edge, outside the sprocket holes, in the uncropped frame:
  // the strip between the holes and the picture is too thin to miss their edges
  await openStep(t, '.negative', 'border');
  await textButton(t, '.negative', 'Pick Film Border');
  const frame = await dragBox(t, [.40, .075, .60, .095]);
  await until(() => t.driver.observe(converted), 'negative converted', 120000);
  await settledPhoto(t, p => p.hash !== baseline.hash);
  await t.evidence('border-picked');

  // the photo inside the border
  await openStep(t, '.negative', 'border');
  await textButton(t, '.negative', 'Pick Photo Area');
  await dragBox(t, [.22, .23, .78, .78]);
  await until(() => t.driver.observe(() => /area\s+set/i.test(document.querySelector('.negative .step[data-step="border"] .step-sum')?.textContent ?? '')),
    'photo area set', 30000);
  const first = await settledPhoto(t);
  await t.evidence('area-picked');
  const firstBefore = await stableState(t, `${names[0]}`, s => s.enabled, 'roll-1 before the roll');
  const untouched = await Promise.all(names.slice(1).map(n => sidecarState(t, n)));
  assert(untouched.every(s => !s?.enabled), 'the other frames are unconverted before the roll');

  // all five selected: the open photo plus four guarded modifier clicks
  const modifier = await t.driver.observe(() => /Mac/.test(navigator.userAgent) ? '' : '');
  const active = await t.driver.observe(() => document.querySelector('.filmstrip .thumb.active')?.dataset.imgid);
  for (const name of names.slice(1)) {
    const at = await reveal(t, cell(name));
    await t.driver.modifiedPoint(modifier, at.x, at.y);
  }
  await until(async () => (await selected(t)).length === COUNT, `${COUNT} photos selected`);
  assert.equal(await t.driver.observe(() => document.querySelector('.filmstrip .thumb.active')?.dataset.imgid), active, 'the first photo stays open');
  await openStep(t, '.negative', 'border');
  const label = say('app.negative.calibrateRoll_other', COUNT);
  await until(() => t.driver.observe(l => [...document.querySelectorAll('.negative button')].some(b => b.textContent.trim() === l), label),
    `the "${label}" button`);
  await t.evidence('roll-offered');

  // calibrate: the activity bar with Stop while it runs, then the status line
  await textButton(t, '.negative', label);
  const done = say('app.status.rollDone_other', COUNT);
  let sawBar = false, sawStop = false, text = '';
  await until(async () => {
    const now = await t.driver.observe(() => ({
      bar: !!document.querySelector('.activities .activity [role="progressbar"]'),
      stop: !!document.querySelector('.activities .activity-stop'),
      status: document.querySelector('.status')?.textContent ?? '',
    }));
    sawBar ||= now.bar; sawStop ||= now.stop; text = now.status;
    return text.startsWith(done);
  }, `status "${done}"`, 300000);
  assert(sawBar, 'the progress bar showed while the roll was calibrated');
  assert(sawStop, 'the Stop button showed while the roll was calibrated');
  assert(text.startsWith(done), `status reads "${done}" (read "${text}")`);
  await until(async () => !(await busy(t)), 'roll calibration finished', 60000);
  await settledPhoto(t, p => p.hash !== first.hash);
  await t.evidence('roll-calibrated');
  // fe459df4: calibrating the roll leaves the Negative tool and its panel open
  const stays = await t.driver.observe(() => ({
    button: !!document.querySelector('button[data-tour="negative"]:is(.on,.active)'),
    panel: !!document.querySelector('.negative .step'),
  }));
  assert(stays.button && stays.panel, `the Negative tool stays active after the roll is calibrated: ${JSON.stringify(stays)}`);
  await t.evidence('roll-negative-still-active');

  // every frame has one negadoctor set, identical across the roll
  const after = [];
  for (const name of names)
    after.push(await stableState(t, name, s => s.enabled, name));
  assert(after.every(s => s.params === after[0].params && s.params.length > 0), 'all five frames carry identical negadoctor params');
  const changed = after[0].params !== firstBefore.params; // recorded; the pooled values may match the pick

  // one Undo: the open photo returns to its own conversion, the rest to unconverted
  await undoRedo(t, 'undo');
  await until(async () => !(await busy(t)), 'undo finished', 120000);
  await settledPhoto(t);
  const undone = await until(async () => {
    const states = await Promise.all(names.map(n => sidecarState(t, n)));
    return states[0]?.params === firstBefore.params && states.slice(1).every(s => !s?.enabled) && states;
  }, 'one undo restores every sidecar', 60000);
  await t.evidence('roll-undone');
  t.measure({ name: 'negative-roll', status: text, frame, params: after[0].params.length, openPhotoChanged: changed,
    undone: undone.map(s => s && { enabled: s.enabled }) });
}
