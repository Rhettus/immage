// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// The bottom bar's marks while the open photo is inside a collapsed stack: open
// the JPEG of a RAW+JPEG pair, give the two files different marks, collapse the
// stack around the open JPEG, and the bar still shows the JPEG's stars, color
// label and flag; a rating key and a bar button then mark the JPEG alone.
// run.mjs writes the pair (stack-01) and turns Stack RAW+JPEG pairs on.
import assert from 'node:assert/strict';
import { click } from '../support/controls.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const strip = '.filmstrip:not(.grid)';
const bar = '.mark-selection';
const RED = 0, BLUE = 3;

export async function marksInStack(t) {
  const names = t.stagedPair;
  const cell = name => `${strip} .thumb[data-imgid][title^="${name}"]`;
  const [raw, jpeg] = names.map(cell);
  const toggle = `${raw} .thumb-stack-toggle`;
  const has = s => t.driver.observe(s => !!document.querySelector(s), s);
  const expanded = () => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded'), toggle);
  const setExpanded = async on => {
    if (await expanded() !== String(on)) await click(t, toggle);
    await until(async () => await expanded() === String(on) && await has(jpeg) === on, `the stack ${on ? 'expands' : 'collapses'}`);
  };
  const open = async name => {
    await click(t, `${cell(name)} .thumb-image`);
    await until(() => has(`${cell(name)}.active`), `${name} opens`);
    await settledPhoto(t);
  };
  const marks = () => t.driver.observe(b => {
    const all = s => [...document.querySelectorAll(`${b} ${s}`)];
    const pressed = e => e.getAttribute('aria-pressed') === 'true';
    const stars = all('.mark-star'), labels = all('.swatch');
    return { stars: stars.filter(e => e.classList.contains('on')).length, rating: stars.findIndex(pressed) + 1,
      labels: labels.flatMap((e, i) => pressed(e) ? [i] : []), pick: pressed(all('.mark-pick')[0]), reject: pressed(all('.reject')[0]),
      mixed: all('.mixed').length, disabled: all('button:disabled').length };
  }, bar);
  const barShows = async (want, label) => {
    const full = { stars: 0, rating: want.stars, labels: [], pick: false, reject: false, mixed: 0, disabled: 0, ...want };
    let seen;
    try { await until(async () => JSON.stringify(seen = await marks()) === JSON.stringify({ ...seen, ...full }), label, 15000); }
    catch (error) { t.measure({ name: 'bar-mismatch', label, want: full, seen }); throw error; }
  };
  const star = n => `${bar} .mark-star:nth-of-type(${n})`;
  const swatch = i => `${bar} .swatch:nth-of-type(${i + 6})`;
  const thumbStars = name => t.driver.observe(s => document.querySelectorAll(`${s} .thumb-stars button.on`).length, cell(name));

  await settledPhoto(t);
  await until(() => has(toggle), 'the pair is one stack');
  await setExpanded(true);

  await open(names[1]);
  await click(t, star(4));
  await click(t, swatch(RED));
  await click(t, `${bar} .mark-pick`);
  const jpegMarks = { stars: 4, labels: [RED], pick: true };
  await barShows(jpegMarks, 'the JPEG has 4 stars, red and a pick flag');
  await open(names[0]);
  await click(t, star(2));
  await click(t, swatch(BLUE));
  await barShows({ stars: 2, labels: [BLUE] }, 'the RAW has 2 stars and blue');
  await open(names[1]);
  await barShows(jpegMarks, 'the JPEG again');

  await setExpanded(false);
  assert(!await has(`${strip} .thumb.active`), 'the open photo is not in the filmstrip');
  await barShows(jpegMarks, 'the bar keeps the hidden photo\'s marks');
  await pause(1500);
  await barShows(jpegMarks, 'and goes on showing them');
  await t.evidence('marks-in-stack-collapsed');

  await t.driver.keys('3');
  await barShows({ ...jpegMarks, stars: 3 }, '3 rates the hidden open photo');
  await click(t, star(5));
  await barShows({ ...jpegMarks, stars: 5 }, 'the bar\'s fifth star rates it too');
  await setExpanded(true);
  await until(() => has(`${jpeg}.active`), 'the JPEG is still the open photo');
  assert.equal(await thumbStars(names[1]), 5, 'the JPEG took the rating');
  assert.equal(await thumbStars(names[0]), 2, 'the RAW kept its own');
  await t.evidence('marks-in-stack-expanded');
  t.measure({ name: 'marks-in-stack', pair: names });
}
