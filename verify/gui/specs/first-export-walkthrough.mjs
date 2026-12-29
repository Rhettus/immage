// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
//
// Screens for a usability review, not a regression check: a true first launch
// (empty profile, no file argument) walked to a first finished export, with a
// screenshot at every point where a new user has to decide what to click next.
// Beside each screenshot the visible controls are recorded, so a reviewer's
// "I would click X" can be compared with what is there. Real input only. The
// native folder chooser is never opened: the export goes to a subfolder of the
// sample folder, which lies inside this run's own profile.
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { click, reveal, rangeSelector } from '../support/controls.mjs';
import { choose, panel, textButton } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { hideInfo } from '../support/privacy.mjs';
import { settledPhoto } from './smoke.mjs';

const dialog = '.modal.export';
const present = (t, s) => t.driver.observe(q => !!document.querySelector(q), s);

// what can be clicked now, in reading order; runs in the page, read only
const controls = () => {
  const top = [...document.querySelectorAll('.tour, .modal-backdrop')].pop() ?? document;
  return [...top.querySelectorAll('button, select, input, [role=button], [role=tab], a')].flatMap(e => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth
        || s.visibility !== 'visible' || +s.opacity === 0) return [];
    return [{ text: (e.tagName === 'SELECT' ? e.selectedOptions[0]?.label : e.textContent)?.trim().slice(0, 60) || null,
      tooltip: e.title || e.getAttribute('aria-label') || null, tag: e.tagName.toLowerCase(),
      primary: e.classList.contains('primary'), disabled: !!e.disabled, on: e.classList.contains('on') || e.classList.contains('active'),
      box: [r.x, r.y, r.width, r.height].map(Math.round) }];
  });
};

export async function firstExportWalkthrough(t) {
  let n = 0;
  const withheld = [];
  const shot = async (label, goal) => {
    const name = `${String(++n).padStart(2, '0')}-${label}`;
    const before = withheld.length;
    // the title strip shows the sample folder's full path in the grid; the
    // rest of the window is captured without it when that withholds the shot
    await t.evidence(name);
    if (!await access(join(t.caseDir, `${name}.png`)).then(() => true, () => false)) {
      withheld.push(name);
      await t.evidence(`${name}-window`, '.app');
    }
    t.measure({ name, goal, titleStripCropped: withheld.length > before, controls: await t.driver.observe(controls) });
  };

  await until(async () => { try { return await t.driver.guard(); } catch { return false; } }, 'Immage main window', 60000);
  await until(() => t.driver.observe(() => document.fonts.status === 'loaded'), 'fonts');
  await until(() => present(t, '.tour'), 'the quick start guide on first launch', 60000);
  // the wrapper maximizes the window from outside: wait for its size to hold
  let held = null, since = Date.now();
  await until(async () => {
    const v = await t.driver.observe(() => `${innerWidth}x${innerHeight}`);
    if (v !== held) { held = v; since = Date.now(); }
    return Date.now() - since > 5000;
  }, 'a steady window size', 40000);
  await settledPhoto(t);

  const first = 'edit this photo and save a copy to send to a friend';
  const steps = await t.driver.observe(() => document.querySelectorAll('.tour-dots span').length);
  // the photo info shows the sample folder's full path, which withholds a
  // screenshot, and the guide swallows the I key that hides it: go through the
  // guide once, hide the info, then capture the guide reopened from the rail
  for (let i = 1; i <= steps; i++) { await pause(200); await click(t, '.tour-foot .btn.primary'); }
  await until(async () => !await present(t, '.tour'), 'the first-launch guide closed');
  t.measure({ name: 'info-overlay-on-first-launch', shown: await present(t, '.info-overlay') });
  await hideInfo(t.driver);
  await click(t, '.tool[title="quick start guide"]');
  await until(() => present(t, '.tour'), 'the guide reopened');
  for (let i = 1; i <= steps; i++) {
    await pause(900); // the arrows and callouts finish drawing
    await shot(`guide-${i}`, first);
    const covered = await t.driver.observe(() => {
      const r = [...document.querySelectorAll('.tour-callout')].map(e => e.getBoundingClientRect());
      return r.some((b, k) => (k && b.top < r[k - 1].bottom) || b.bottom > innerHeight);
    });
    t.subcheck(`guide-${i}-notes-apart`, !covered);
    await click(t, '.tour-foot .btn.primary');
  }
  await until(async () => !await present(t, '.tour'), 'the guide closed');
  await pause(600);
  await shot('editor-after-guide', 'make this photo brighter');

  await panel(t, 'basic').catch(() => {});
  const exposure = rangeSelector('exposure');
  const s = await reveal(t, exposure);
  const x = v => s.bounds.x + 8 + (s.bounds.width - 16) * (v - s.min) / (s.max - s.min), y = s.bounds.y + s.bounds.height / 2;
  await t.driver.drag({ x: x(Number(s.value)), y }, { x: x(0.8), y });
  await settledPhoto(t);
  await shot('photo-edited', 'see how the photo looked before my change');
  await shot('photo-edited-export', 'save a copy of the edited photo to send to a friend');

  await click(t, 'button[data-tour="library"]');
  await until(() => present(t, '.filmstrip.grid'), 'the grid');
  await pause(1200);
  await shot('library-grid', 'open my own photos, which are in a folder on this computer');
  await shot('library-grid-return', 'go back to editing the sample photo');
  await click(t, '.filmstrip.grid .thumb[data-imgid]', 2);
  await until(async () => !await present(t, '.filmstrip.grid'), 'the editor again');
  await settledPhoto(t);

  await click(t, 'button[data-tour="export"]');
  await until(() => present(t, dialog), 'the export dialog');
  await pause(900);
  await shot('export-first-open', 'save a small copy to send to a friend');
  await textButton(t, `${dialog} .export-presets`, 'Web 2048').catch(async error => {
    t.measure({ name: 'preset-not-clicked', error: error.message.split('\n')[0],
      presets: await t.driver.observe(() => [...document.querySelectorAll('.export-presets button')].map(b => b.textContent.trim())) });
  });
  await pause(600);
  await shot('export-preset-chosen', 'finish the export');
  const said = await t.driver.observe(() => ({ why: document.querySelector('#export-missing')?.textContent ?? null,
    spill: [...document.querySelectorAll('.modal.export .segmented')].flatMap(e => [...e.children].filter(b => b.scrollWidth > b.clientWidth + 1
      || b.getBoundingClientRect().right > e.getBoundingClientRect().right).map(b => b.textContent)) }));
  t.subcheck('says-why-export-is-off', said.why === 'Choose a folder to export to', { observed: said.why });
  t.subcheck('no-label-spills', said.spill.length === 0, { observed: said.spill });

  const destination = `${dialog} [data-export-section="destination"]`;
  if (!await t.driver.observe(q => document.querySelector(q)?.classList.contains('open'), destination))
    await click(t, `${destination} > .export-section-head`);
  await choose(t, `${destination} select[data-export-field="folderMode"]`, 'sourceSubfolder');
  await pause(500);
  await shot('export-ready', 'finish the export');
  const go = `${dialog} .modal-foot .btn.primary`;
  assert.equal(await t.driver.observe(q => document.querySelector(q)?.disabled, go), false, 'Export is enabled once a folder is chosen');
  await click(t, go);
  await until(async () => !await present(t, dialog), 'the export dialog closed', 60000);
  await shot('export-started', 'know whether the export worked');
  // every text that appears over or under the photo until 20 s after the click
  const began = Date.now(), seen = [];
  let captured = false;
  while (Date.now() - began < 20000) {
    const text = await t.driver.observe(() => [...document.querySelectorAll('[role=status], [role=alert], .status, .toast, .notice, .activity')]
      .filter(e => e.getBoundingClientRect().width > 2 && +getComputedStyle(e).opacity > 0).map(e => e.textContent.trim()).filter(Boolean).join(' | '));
    if (seen.at(-1)?.text !== text) seen.push({ ms: Date.now() - began, text });
    if (!captured && text && !/Exporting/.test(text)) { captured = true; await shot('export-message', 'find the exported file'); }
    await pause(150);
  }
  t.measure({ name: 'export-messages', seen });
  // the button opens the system's file manager, outside this suite's reach: it is only looked at
  const done = seen.find(m => /^Exported/.test(m.text))?.text ?? '';
  t.subcheck('names-the-subfolder', done.includes('/Sample Photos/Export'), { observed: done.replace(/\/\S*\/app\.immage\//, '…/') });
  t.subcheck('offers-to-show-the-file', done.endsWith('Show in File Manager'));
  await shot('export-20s-later', 'find the exported file');
}
