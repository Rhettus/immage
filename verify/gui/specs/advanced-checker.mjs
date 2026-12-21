// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { box, count, inAdvanced, meanError, openCard, turnOn, undoRedo } from '../support/cards.mjs';
import { click, inspect } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';
import { Blocked } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';

// The engine result recorded for the overlay's default box on the synthetic
// 24-patch chart (verify/gui/fixtures.py, "checker"), with the engine built
// at HEAD (b978b8f9's CIEDE2000 fix, darktable pin d4a74f5c73) on the CPU:
// open the fixture, enable channelmixerrgb#0 with darktable's default params,
// then checker_analyze chart 0 (pre-2014), optimization 0 (none), scale 0.5,
// box [0.1,0.1, 0.9,0.1, 0.9,0.9, 0.1,0.9] — validate, recompute, apply the
// reply's fields, validate again. report[0]/[1] are the average and maximum
// CIEDE2000; the card displays them rounded to two decimals. The values are
// recorded, not derived here, and only valid for this fixture checksum (the
// case refuses another fixture below) and this checker math: re-record both
// when either changes. Pre-fix (b978b8f9^) the same recording reads 1.579/
// 4.077 unprofiled and 1.488/3.980 input, so the tolerance below still
// catches that math regression on most lines.
const RECORDED = {
  sha256: '7d756b0827a8656ba0477910f166a8fa794b242618968d41a521be69591c8bda',
  // validate with the module at its default params, before any profile
  unprofiled: { average: 1.6290788650512695, maximum: 4.1221723556518555 },
  // recompute (the fit): output, input and white-balance delta-E, illuminant
  fit: {
    output: { average: 0.7769991755485535, maximum: 1.9908725023269653 },
    input: { average: 1.5455455780029297, maximum: 4.20823335647583 },
    wb: { average: 1.558358907699585, maximum: 4.138217449188232 },
    illuminant: 4930.44970703125,
  },
  // validate after accepting the fit's profile
  profiled: { average: 0.8990259766578674, maximum: 1.8926345109939575 },
};
// the card rounds delta-E to two decimals; allow the rounding plus small
// render noise, far below the shift the pre-fix math shows on most lines
const TOLERANCE = 0.02;

// the card's report as displayed: the quality label, each delta-E line's
// average and maximum, the illuminant, and the matrix cell count. Read-only.
const readReport = (t, sel) => t.driver.observe(s => {
  const report = document.querySelector(`${s} .checker-report`);
  if (!report) return null;
  const number = text => {
    const n = parseFloat(text.replace(/[^0-9.]/g, ''));
    return Number.isFinite(n) ? n : null;
  };
  const line = re => {
    const m = report.textContent.match(re);
    return m ? { average: number(m[1]), maximum: number(m[2]) } : null;
  };
  const illuminant = report.textContent.match(/Estimated illuminant · ([0-9.,]+) K/);
  return {
    text: report.textContent,
    quality: (report.querySelector('strong')?.textContent ?? '').split('·').pop().trim(),
    output: line(/Output ΔE · average ([0-9.,]+), maximum ([0-9.,]+)/),
    input: line(/Input ΔE · average ([0-9.,]+), maximum ([0-9.,]+)/),
    wb: line(/White balance ΔE · average ([0-9.,]+), maximum ([0-9.,]+)/),
    illuminant: illuminant ? number(illuminant[1]) : null,
    matrix: report.querySelectorAll('.checker-matrix td').length,
    cells: [...report.querySelectorAll('.checker-matrix td')].map(td => td.textContent.trim()),
  };
}, sel);

// the readout plumbing every report must show: finite numbers, the average
// not above the maximum, a real measurement (not zeros), and the quality
// label the card derives from the same average (ModuleChecker.tsx: <= 1.2
// very good, <= 2.3 good, <= 3.4 passable, else bad). The displayed average
// is rounded, so the label may sit in either band bordering it.
function checkPlumbing(report, what) {
  assert(report && report.output, `${what}: no Output ΔE line in "${report?.text}"`);
  const { average, maximum } = report.output;
  assert(Number.isFinite(average) && Number.isFinite(maximum), `${what}: unparseable delta-E ${JSON.stringify(report.output)}`);
  assert(maximum > 0, `${what}: a zero maximum delta-E is not a measurement`);
  assert(average <= maximum + 1e-9, `${what}: average ${average} above maximum ${maximum}`);
  const band = v => v <= 1.2 ? 'very good' : v <= 2.3 ? 'good' : v <= 3.4 ? 'passable' : 'bad';
  const bands = new Set([band(average - 0.005), band(average + 0.005)]);
  assert(bands.has(report.quality), `${what}: quality "${report.quality}" matches no band of average ${average}`);
}

// a validate reply carries no fit lines: no input or white-balance delta-E,
// no illuminant, no matrix (checker.c sends fields only when not validating)
function checkValidateShape(report, what) {
  assert(!report.input && !report.wb && report.illuminant === null && report.matrix === 0,
    `${what}: a validate report shows fit lines: ${JSON.stringify(report)}`);
}

// the displayed line against the recorded engine result
function checkRecorded(what, displayed, recorded) {
  for (const key of ['average', 'maximum']) {
    assert(Math.abs(displayed[key] - recorded[key]) <= TOLERANCE,
      `${what}: displayed ${key} ${displayed[key]} against the recorded ${recorded[key]}`);
  }
}

// click a measure button and wait for a fresh report, not the previous
// measure's still-displayed text (measure clears the result while busy)
async function measureReport(t, sel, button, before) {
  await click(t, button);
  return until(async () => {
    const report = await readReport(t, sel);
    return report && report.output && report.text !== before ? report : false;
  }, 'a fresh delta-E report');
}

export async function advancedChecker(t) {
  if (t.fixture.name !== "checker") throw new Blocked("advanced-checker requires --fixture checker");
  // the recorded delta-E result above is only valid for this fixture
  const sha = createHash('sha256').update(await readFile(join(t.fixtureDir, t.fixture.file))).digest('hex');
  if (sha !== RECORDED.sha256) {
    throw new Blocked(`advanced-checker's recorded delta-E result is for checker fixture sha256 ${RECORDED.sha256}, not ${sha}; re-record RECORDED in the spec for the new fixture`);
  }
  await inAdvanced(t, async () => {
    const { sel } = await openCard(t, 'basic', 'channelmixerrgb');
    await turnOn(t, sel);
    const baseline = await settledPhoto(t);
    const control = suffix => `${sel} [data-control-id="adv:checker${suffix}"]`;
    await click(t, control(''));
    await until(async () => await count(t, '.checker-box polygon') === 25, 'chart outline and 24 patches');
    assert.equal(await count(t, '.checker-corner'), 4);

    // 1. the overlay's default box, before any drag, so the readouts can be
    // asserted against the recorded engine result: validate the enabled
    // module at darktable's default params, recompute, accept, validate again
    await until(() => t.driver.observe(s => document.querySelector(s)?.disabled === false, control('-validate')), 'validate enabled');
    const unprofiled = await measureReport(t, sel, control('-validate'), '');
    checkPlumbing(unprofiled, 'unprofiled validate');
    checkValidateShape(unprofiled, 'unprofiled validate');
    checkRecorded('unprofiled validate', unprofiled.output, RECORDED.unprofiled);
    t.measure({ name: 'checker-unprofiled', ...unprofiled.output, quality: unprofiled.quality });
    await t.evidence('unprofiled-validate');

    // recompute: the fit's report adds the input and white-balance delta-E,
    // the illuminant and the 3x3 matrix in adaptation space
    const fit = await measureReport(t, sel, control('-recompute'), unprofiled.text);
    checkPlumbing(fit, 'recompute');
    for (const [what, line, recorded] of [['input', fit.input, RECORDED.fit.input],
      ['white balance', fit.wb, RECORDED.fit.wb]]) {
      assert(line && Number.isFinite(line.average) && Number.isFinite(line.maximum)
        && line.maximum > 0 && line.average <= line.maximum + 1e-9,
      `recompute: ${what} delta-E line ${JSON.stringify(line)}`);
      checkRecorded(`recompute ${what}`, line, recorded);
    }
    assert(fit.illuminant !== null && fit.illuminant > 0, `recompute: illuminant ${fit.illuminant}`);
    assert(Math.abs(fit.illuminant - RECORDED.fit.illuminant) <= 2,
      `recompute: illuminant ${fit.illuminant} K against the recorded ${RECORDED.fit.illuminant} K`);
    checkRecorded('recompute output', fit.output, RECORDED.fit.output);
    assert.equal(fit.matrix, 9, 'recompute: the 3x3 matrix');
    for (const cell of fit.cells) assert.match(cell, /^-?[0-9]+\.[0-9]{4}$/, `recompute: matrix cell "${cell}"`);
    await until(() => t.driver.observe(s => document.querySelector(s)?.disabled === false, control('-accept')), 'computed profile');
    t.measure({ name: 'checker-fit', output: fit.output, input: fit.input, wb: fit.wb, illuminant: fit.illuminant });
    await t.evidence('computed-profile');

    // accept applies the fit's fields; the frame changes
    await click(t, control('-accept'));
    await settledPhoto(t, frame => meanError(frame, baseline) > 0.05);

    // validate the applied profile: the same plumbing and recorded result,
    // and the independent expectation that a profile fitted to minimize
    // delta-E measures better than the default params did
    const profiled = await measureReport(t, sel, control('-validate'), fit.text);
    checkPlumbing(profiled, 'profiled validate');
    checkValidateShape(profiled, 'profiled validate');
    checkRecorded('profiled validate', profiled.output, RECORDED.profiled);
    assert.equal((await t.driver.observe(inspect, control('-accept'), null)).disabled, true);
    assert(profiled.output.average < unprofiled.output.average,
      `the accepted profile must measure better than the default params: ${profiled.output.average} not below ${unprofiled.output.average}`);
    t.measure({ name: 'checker-profiled', ...profiled.output, quality: profiled.quality, unprofiledAverage: unprofiled.output.average });
    await t.evidence('validated-profile');
    await undoRedo(t, 'undo');
    await settledPhoto(t, frame => meanError(frame, baseline) < 1);

    // 2. a dragged corner moves the box by viewer pixels, so this phase
    // asserts the plumbing only, not recorded values
    const handle = '.checker-corner:first-of-type';
    const first = await box(t, handle);
    const from = { x: first.x + first.w / 2, y: first.y + first.h / 2 };
    await t.driver.drag(from, { x: from.x + 9, y: from.y + 7 });
    await until(async () => (await box(t, handle)).x > first.x + 4, 'the corner moves after dragging');
    const dragged = await measureReport(t, sel, control('-recompute'), profiled.text);
    checkPlumbing(dragged, 'dragged recompute');
    assert(dragged.input && dragged.wb && dragged.illuminant !== null && dragged.matrix === 9,
      `dragged recompute: fit lines ${JSON.stringify(dragged)}`);
    await until(() => t.driver.observe(s => document.querySelector(s)?.disabled === false, control('-accept')), 'computed profile');
    await t.evidence('computed-profile-dragged');
    await click(t, control('-accept'));
    await settledPhoto(t, frame => meanError(frame, baseline) > 0.05);
    const draggedValidated = await measureReport(t, sel, control('-validate'), dragged.text);
    checkPlumbing(draggedValidated, 'dragged validate');
    checkValidateShape(draggedValidated, 'dragged validate');
    assert.equal((await t.driver.observe(inspect, control('-accept'), null)).disabled, true);
    await t.evidence('validated-profile-dragged');
    await undoRedo(t, 'undo');
    await settledPhoto(t, frame => meanError(frame, baseline) < 1);
  });
}
