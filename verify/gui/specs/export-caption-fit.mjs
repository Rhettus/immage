// SPDX-License-Identifier: GPL-3.0-or-later
// Export > Frame & Captions: a caption card keeps every control inside the
// card (ExportFrame.tsx CaptionCard, `.row-controls` in styles.css). Adds a
// caption, checks the Font, Size, Color, Offset and Opacity rows with "More"
// open, types a long caption, checks again, and removes the caption. Settings
// only; nothing is exported.
import assert from 'node:assert/strict';
import { click } from '../support/controls.mjs';
import { until, pause } from '../support/webdriver.mjs';

const ESC = String.fromCharCode(0xE00C);
const CTRL = String.fromCharCode(0xE009);
const dialog = '.modal.export';
const section = `${dialog} [data-export-section="frame"]`;
const captions = `${section} .frame-editor > .frame-part:nth-of-type(3)`;
const card = `${captions} .frame-item:last-of-type`;
const has = (t, s) => t.driver.observe(s => !!document.querySelector(s), s);
const count = (t) => t.driver.observe(s => document.querySelectorAll(`${s} .frame-item`).length, captions);

// every visible control of the card against the card's own box, and any scrolling ancestor against its width
function fit(cardSelector) {
  const c = document.querySelector(cardSelector);
  if (!c) return null;
  const box = c.getBoundingClientRect();
  const body = c.querySelector('.frame-item-body');
  const out = [];
  for (const e of body.querySelectorAll('select, input, button, textarea, label, .swatch, .segmented, .color-choice, .pos-grid, .row-controls')) {
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (r.left < box.left - 1 || r.right > box.right + 1)
      out.push({ what: `${e.tagName.toLowerCase()}.${e.className}`.slice(0, 50), left: Math.round(r.left - box.left), right: Math.round(r.right - box.right) });
  }
  const scrolled = [];
  for (let p = c; p && p !== document.body; p = p.parentElement)
    if (getComputedStyle(p).overflowX !== 'visible' && p.scrollWidth > p.clientWidth + 1) {
      // name what runs past the content box (into the end padding, which counts
      // as scrollable), so a failure says where to look
      const edge = p.getBoundingClientRect().left + p.clientWidth - parseFloat(getComputedStyle(p).paddingRight);
      const wide = [...p.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > edge + 1 && ![...e.children].some(k => k.getBoundingClientRect().right > edge + 1))
        .slice(0, 4).map(e => `${e.tagName.toLowerCase()}.${e.className} +${Math.round(e.getBoundingClientRect().right - edge)}`.slice(0, 80));
      scrolled.push({ what: p.className || p.tagName, by: p.scrollWidth - p.clientWidth, wide });
    }
  const selects = [...body.querySelectorAll('select')].map(s => ({ cls: s.className, width: Math.round(s.getBoundingClientRect().width) }));
  // a label wider or taller than its selector button is cut off
  const cut = [...body.querySelectorAll('.segmented button')].filter(e => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1)
    .map(e => `${e.textContent}: ${e.scrollWidth} in ${e.clientWidth}`);
  return { cut, card: { width: Math.round(box.width) }, outside: out, scrolled, selects, controls: body.querySelectorAll('select, input, button, textarea').length };
}

async function assertFit(t, label) {
  await pause(300);
  const r = await t.driver.observe(fit, card);
  assert(r, `${label}: the caption card is mounted`);
  t.measure({ name: label, ...r });
  assert.deepEqual(r.outside, [], `${label}: every control is inside the card ${JSON.stringify(r)}`);
  assert.deepEqual(r.scrolled, [], `${label}: nothing around the card scrolls sideways ${JSON.stringify(r)}`);
  assert.deepEqual(r.cut, [], `${label}: no selector label is cut off ${JSON.stringify(r.cut)}`);
  assert(r.selects.length >= 3, `${label}: the font, face and a unit menu are there`);
  assert(r.selects.every(s => s.width > 20), `${label}: no menu is squeezed away ${JSON.stringify(r.selects)}`);
}

export async function exportCaptionFit(t) {
  await click(t, 'button[data-tour="export"]');
  await until(() => has(t, dialog), 'the export dialog');
  const open = await t.driver.observe(s => document.querySelector(s)?.classList.contains('open'), section);
  assert(open !== undefined && open !== null, 'the Frame & Captions section exists');
  if (!open) await click(t, `${section} > .export-section-head`);
  await until(() => has(t, captions), 'the Captions part');

  const before = await count(t);
  await click(t, `${captions} .frame-part-head button.btn`);
  await until(async () => await count(t) === before + 1, 'a caption card is added');
  await until(() => has(t, `${card} .frame-item-body textarea`), 'its card is open');
  await assertFit(t, 'new-caption');
  await t.evidence('export-caption-new');

  // the second group of rows
  await click(t, `${card} .more-toggle`);
  await until(() => has(t, `${card} .frame-item-body .check-inline[title]`), 'More: offset, opacity, backdrop');
  await assertFit(t, 'more-open');
  await t.evidence('export-caption-more');

  // a long caption, including a long unbroken word: it wraps in its own box
  await click(t, `${card} textarea`);
  await t.driver.chord(CTRL, 'a');
  await t.driver.keys(...'Caption with a very long line of words that keeps going and going, then ' + 'x'.repeat(70) + ' end');
  await until(async () => (await t.driver.observe(s => document.querySelector(`${s} textarea`)?.value.length, card)) > 100, 'the long caption is typed');
  await assertFit(t, 'long-caption');
  await t.evidence('export-caption-long');

  // leave the saved settings as found
  await click(t, `${card} .frame-item-head .item-tools button:last-child`);
  await until(async () => await count(t) === before, 'the caption is removed');
  await t.driver.keys(ESC);
  await until(async () => !await has(t, dialog), 'the dialog closed');
}
