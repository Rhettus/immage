// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';

const ROOT = '.modal-backdrop[aria-label="Culling preview"]';
const ARROW_RIGHT = '\uE014', ESCAPE = '\uE00C';
const hasPreview = () => !!document.querySelector('.modal-backdrop[aria-label="Culling preview"]');

const currentFile = () => {
  const root = document.querySelector('.modal-backdrop[aria-label="Culling preview"]');
  if (!root) return null;
  const sel = root.querySelector('select.culling-stack-file');
  if (sel) return sel.selectedOptions[0]?.textContent?.trim() ?? null;
  return root.querySelector('.culling-filename')?.textContent?.trim() ?? null;
};

const pairFormatValue = () =>
  document.querySelector('.modal-backdrop[aria-label="Culling preview"] [data-culling-pair-format]')
    ?.getAttribute('data-culling-pair-format') ?? null;

const canvasDrawn = () => {
  const c = document.querySelector('.modal-backdrop[aria-label="Culling preview"] canvas');
  if (!c || c.width < 16 || c.height < 16) return false;
  const ctx = c.getContext('2d');
  if (!ctx) return false;
  const { data } = ctx.getImageData(0, 0, Math.min(c.width, 64), Math.min(c.height, 64));
  for (let i = 3; i < data.length; i += 16) if (data[i] > 0) return true;
  return false;
};

// Pair format (library.culling.pairFormat): swap between RAW and JPEG in the culling preview,
// prioritize the chosen format in RAW+JPEG pairs, fall back to RAW for unpaired files, and
// remember the choice across closing and reopening.
export async function cullingPairFormat(t) {
  await until(() => t.driver.observe(() => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= 3),
    'pair fixtures loaded in folder', 120000);
  assert.equal(await t.driver.observe(() => !!document.querySelector('.titlebar-where')), false,
    'titlebar does not show a photo/folder path strip');
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');

  const clickIn = async (selector) => {
    const p = await t.driver.observe(sel => {
      const b = document.querySelector(sel);
      const r = b?.getBoundingClientRect();
      return r && r.width > 0 && r.height > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
    }, selector);
    assert(p, `${selector} is on screen`);
    await t.driver.point(p.x, p.y);
  };

  // Stack RAW+JPEG pairs in the grid view if not already stacked
  const stackBtn = await t.driver.observe(() => {
    const b = document.querySelector('button[aria-label="stack RAW, JPEG and DNG versions in this view"]');
    return b ? b.getAttribute('aria-pressed') : null;
  });
  if (stackBtn === 'false') {
    await clickIn('button[aria-label="stack RAW, JPEG and DNG versions in this view"]');
    await until(() => t.driver.observe(() => {
      const titles = [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(e => e.title);
      return titles.some(n => /^pair-01\./i.test(n)) && !titles.some(n => /^pair-01\.jpg$/i.test(n));
    }), 'RAW+JPEG pairs stacked in grid');
  }

  const cells = await t.driver.observe(() => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(e => {
    const r = e.getBoundingClientRect();
    return { title: e.title, x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }));
  const pair1 = cells.find(c => /^pair-01\./i.test(c.title));
  const pair2 = cells.find(c => /^pair-02\./i.test(c.title));
  const solo3 = cells.find(c => /^solo-03\./i.test(c.title));
  assert(pair1 && pair2 && solo3, `expected pair-01, pair-02, solo-03 tiles (got ${cells.map(c => c.title).join(', ')})`);

  const openOn = async (cell) => {
    await t.driver.point(cell.x, cell.y);
    await t.driver.keys('f');
    await until(() => t.driver.observe(hasPreview), 'culling preview opens');
  };

  const waitFile = (re, label) => until(async () => {
    const name = await t.driver.observe(currentFile);
    return !!name && re.test(name);
  }, label);

  // 1. Opens on pair-01 defaulting to RAW
  await openOn(pair1);
  assert.equal(await t.driver.observe(pairFormatValue), 'raw', 'Pair format defaults to raw');
  await waitFile(/^pair-01\.(orf|arw|cr2|rw2|dng|nef)$/i, 'pair-01 starts on RAW');
  await until(() => t.driver.observe(canvasDrawn), 'pair-01 RAW preview draws');
  await t.evidence('pair-format-raw');

  // 2. Click JPEG -> pair-01 immediately switches to pair-01.JPG
  await clickIn(`${ROOT} [data-culling-pair-format] button[role="radio"]:nth-of-type(2)`);
  await until(() => t.driver.observe(pairFormatValue).then(v => v === 'jpeg'), 'Pair format switches to jpeg');
  await waitFile(/^pair-01\.jpg$/i, 'pair-01 switches to JPEG');
  await until(() => t.driver.observe(canvasDrawn), 'pair-01 JPEG preview draws');
  await t.evidence('pair-format-jpeg');

  // 3. Step right to pair-02 -> prioritizes pair-02.JPG
  await t.driver.keys(ARROW_RIGHT);
  await waitFile(/^pair-02\.jpg$/i, 'pair-02 opens on JPEG');

  // 4. Step right to solo-03 -> falls back to solo-03 RAW while keeping JPEG preference
  await t.driver.keys(ARROW_RIGHT);
  await waitFile(/^solo-03\.(orf|arw|cr2|rw2|dng|nef)$/i, 'solo-03 falls back to RAW');
  assert.equal(await t.driver.observe(pairFormatValue), 'jpeg', 'Pair format stays jpeg on solo RAW');

  // 5. Close and reopen on pair-01 -> JPEG preference is remembered
  await t.driver.keys(ESCAPE);
  await until(() => t.driver.observe(() => !document.querySelector('.modal-backdrop[aria-label="Culling preview"]')), 'culling preview closes');
  await openOn(pair1);
  assert.equal(await t.driver.observe(pairFormatValue), 'jpeg', 'Pair format remembers jpeg after reopen');
  await waitFile(/^pair-01\.jpg$/i, 'pair-01 reopens on JPEG');

  // 6. Switch back to RAW -> pair-01 and pair-02 show RAW, remembered after reopen
  await clickIn(`${ROOT} [data-culling-pair-format] button[role="radio"]:nth-of-type(1)`);
  await until(() => t.driver.observe(pairFormatValue).then(v => v === 'raw'), 'Pair format switches back to raw');
  await waitFile(/^pair-01\.(orf|arw|cr2|rw2|dng|nef)$/i, 'pair-01 switches back to RAW');
  await t.driver.keys(ARROW_RIGHT);
  await waitFile(/^pair-02\.(orf|arw|cr2|rw2|dng|nef)$/i, 'pair-02 shows RAW');

  await t.driver.keys(ESCAPE);
  await until(() => t.driver.observe(() => !document.querySelector('.modal-backdrop[aria-label="Culling preview"]')), 'culling preview closes before final reopen');
  await openOn(pair1);
  assert.equal(await t.driver.observe(pairFormatValue), 'raw', 'Pair format remembers raw after reopen');
  await waitFile(/^pair-01\.(orf|arw|cr2|rw2|dng|nef)$/i, 'pair-01 reopens on RAW');

  await t.driver.keys(ESCAPE);
  await until(() => t.driver.observe(() => !document.querySelector('.modal-backdrop[aria-label="Culling preview"]')), 'culling preview closes at end');
}
