// SPDX-License-Identifier: GPL-3.0-or-later
// Export > Format and size offers DNG (ExportDialog.tsx, exportSettings.ts).
// Settings only: each format shows the options it has (Quality for JPEG, WebP and
// JPEG XL; Bit depth for TIFF, PNG and JPEG XL; Color space for every format but
// DNG), the file name example in the preview ends in .dng, and going back to
// JPEG restores the JPEG options. Nothing is exported (that needs a destination
// chosen in a native chooser) and the format is left as it was found.
import assert from 'node:assert/strict';
import { click, inspect } from '../support/controls.mjs';
import { choose } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';

const dialog = '.modal.export';
const section = `${dialog} [data-export-section="format"]`;
const field = name => `${section} [data-export-field="${name}"]`;
const format = field('format');
const quality = `${section} input[type="range"]`;
const has = (t, s) => t.driver.observe(s => !!document.querySelector(s), s);

async function openExport(t) {
  await click(t, 'button[data-tour="export"]');
  await until(() => has(t, dialog), 'the export dialog');
  const open = await t.driver.observe(s => document.querySelector(s)?.classList.contains('open'), section);
  assert(open !== undefined && open !== null, 'the Format and size section exists');
  if (!open) await click(t, `${section} > .export-section-head`);
  await until(() => has(t, format), 'the Format menu');
}

// the options this format shows, read from the page
const shown = t => t.driver.observe(f => {
  const bppEl = document.querySelector(f.bpp);
  const bpp = bppEl
    ? (bppEl.tagName === 'SELECT'
      ? [...bppEl.options].map(o => o.value)
      : [...bppEl.querySelectorAll('button')].map(b => b.dataset.value))
    : [];
  return {
    quality: !!document.querySelector(f.quality),
    bpp,
    colorSpace: !!document.querySelector(f.colorSpace),
    format: document.querySelector(f.format)?.value,
  };
}, { quality, bpp: field('bpp'), colorSpace: field('colorSpace'), format });

// what exportSettings.ts hasQuality / bitDepths and the Color space row show
const EXPECTED = {
  jpeg: { quality: true, bpp: [], colorSpace: true },
  tiff: { quality: false, bpp: ['8', '16'], colorSpace: true },
  png: { quality: false, bpp: ['8', '16'], colorSpace: true },
  webp: { quality: true, bpp: [], colorSpace: true },
  jxl: { quality: true, bpp: ['8', '10', '12', '16'], colorSpace: true },
  dng: { quality: false, bpp: [], colorSpace: false },
};
const EXT = { jpeg: 'jpg', tiff: 'tif', png: 'png', webp: 'webp', jxl: 'jxl', dng: 'dng' };

async function check(t, name) {
  await choose(t, format, name);
  await until(async () => {
    const s = await shown(t);
    return s.format === name && s.quality === EXPECTED[name].quality && s.colorSpace === EXPECTED[name].colorSpace
      && s.bpp.join() === EXPECTED[name].bpp.join();
  }, `${name} shows its own options`, 5000).catch(async () => {
    assert.deepEqual(await shown(t), { format: name, ...EXPECTED[name] }, `${name} options`);
  });
  t.measure({ name: `options-${name}`, ...await shown(t) });
  // the preview's file name ends in the format's extension, unless the preview failed to render
  const caption = await t.driver.observe(() => ({
    text: document.querySelector('.modal.export .preview-caption')?.textContent ?? null,
    warn: !!document.querySelector('.modal.export .preview-caption .warn'),
  }));
  if (caption.text && !caption.warn) {
    await until(async () => (await t.driver.observe(() => document.querySelector('.modal.export .preview-caption')?.textContent ?? ''))
      .replace(/\s*\(.*$/, '').endsWith(`.${EXT[name]}`), `the file name example ends in .${EXT[name]}`, 5000);
  } else t.measure({ name: `no-caption-${name}`, caption });
}

export async function exportDng(t) {
  await openExport(t);
  const options = await t.driver.observe(inspect, format);
  const start = options.value;
  const values = options.options.map(o => o.value);
  assert.deepEqual(
    values.filter(v => !['avif', 'heif', 'exr'].includes(v)),
    ['jpeg', 'tiff', 'png', 'webp', 'jxl', 'dng'],
    'the Format menu lists the core formats in order with DNG last',
  );
  assert.equal(values.at(-1), 'dng', 'the Format menu lists DNG last');
  assert.equal(options.options.at(-1).label, 'DNG');

  await check(t, 'jpeg');
  await t.evidence('export-dng-jpeg');
  await check(t, 'dng');
  await t.evidence('export-dng-dng');

  // folded, the section's summary names DNG
  await click(t, `${section} > .export-section-head`);
  await until(async () => !(await t.driver.observe(s => document.querySelector(s)?.classList.contains('open'), section)), 'the format section folded');
  const summary = await t.driver.observe(s => document.querySelector(`${s} .summary-text`)?.textContent ?? '', section);
  assert(summary.startsWith('DNG'), `the folded summary names DNG: ${summary}`);
  await click(t, `${section} > .export-section-head`);
  await until(() => has(t, format), 'the Format menu again');

  // the other formats keep their own options, then JPEG gets its back
  for (const name of ['tiff', 'png', 'webp', 'jxl']) await check(t, name);
  await check(t, 'dng');
  await check(t, 'jpeg');
  await t.evidence('export-dng-back-to-jpeg');

  if (start !== 'jpeg') await choose(t, format, start);
  await t.driver.keys('');
  await until(async () => !await has(t, dialog), 'the dialog closed');
}
