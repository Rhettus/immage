// SPDX-License-Identifier: GPL-3.0-or-later
// Engine-free tests for app/src/print.ts: unit conversions, single-photo layout
// (auto orientation, size cap, 9-point alignment, borderless hardware margins,
// non-fitting margins), cellsLayout (auto/custom grid, custom cellSize,
// non-fitting margins), sheetPages pagination, and sourcePpi.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

globalThis.window ??= globalThis;
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export async function invoke(){return {};}export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export async function listen(){return()=>{};}', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const {
  PDF_PAPERS,
  defaultPrintSettings,
  toUnit,
  fromUnit,
  shown,
  layout,
  cellsLayout,
  sheetPages,
  sourcePpi,
} = await import('../app/src/print.ts');

const LETTER = PDF_PAPERS.find((p) => p.name === 'na_letter_8.5x11in');

test('print: unit conversions and formatted strings', () => {
  assert.equal(toUnit(25.4, 'in'), 1);
  assert.equal(fromUnit(2, 'in'), 50.8);
  assert.equal(toUnit(100, 'mm'), 100);
  assert.equal(fromUnit(100, 'mm'), 100);
  assert.equal(shown(25.4, 'in'), '1 in');
  assert.equal(shown(12.7, 'in'), '0.5 in');
  assert.equal(shown(12.7, 'mm'), '13 mm');
});

test('print: single-photo layout handles auto orientation, size cap, alignment, and borderless margins', () => {
  const base = { ...defaultPrintSettings(), margins: { top: 10, bottom: 10, left: 10, right: 10 }, orientation: 'auto' };
  // Wide aspect -> auto landscape
  const wide = layout(LETTER, base, 1.5);
  assert.equal(wide.landscape, true);
  assert.equal(wide.fits, true);
  assert.ok(wide.page.width > wide.page.height);

  // Explicit size caps long edge; alignment 0 puts image at top-left, 8 at bottom-right
  const topLeft = layout(LETTER, { ...base, size: 100, alignment: 0 }, 2);
  assert.ok(Math.abs(topLeft.image.width - 100) < 1e-6);
  assert.ok(Math.abs(topLeft.image.height - 50) < 1e-6);
  assert.equal(topLeft.image.x, topLeft.area.x);
  assert.equal(topLeft.image.y, topLeft.area.y);

  const botRight = layout(LETTER, { ...base, size: 100, alignment: 8 }, 2);
  assert.ok(Math.abs(botRight.image.x + botRight.image.width - (botRight.area.x + botRight.area.width)) < 1e-6);
  assert.ok(Math.abs(botRight.image.y + botRight.image.height - (botRight.area.y + botRight.area.height)) < 1e-6);

  // Hardware margins rotate in landscape: hw.right becomes landscape top
  const hw = { top: 2, right: 15, bottom: 2, left: 2 };
  const landBorderless = layout(LETTER, { ...base, margins: { top: 10, right: 20, bottom: 20, left: 20 } }, 1.5, hw);
  assert.equal(landBorderless.borderless, true, 'top margin 10 < rotated hw.top (15)');
  const portOk = layout(LETTER, { ...base, orientation: 'portrait' }, 0.75, { top: 5, right: 5, bottom: 5, left: 5 });
  assert.equal(portOk.borderless, false);

  // Margins leaving <= 1mm do not fit
  const noFit = layout(LETTER, { ...base, margins: { top: 150, bottom: 150, left: 10, right: 10 } }, 1.5);
  assert.equal(noFit.fits, false);
});

test('print: cellsLayout, sheetPages, and sourcePpi', () => {
  const s = { ...defaultPrintSettings(), layout: 'cells', margins: { top: 10, bottom: 10, left: 10, right: 10 } };
  // Custom cellSize fits within area and distributes equal gaps
  const custom = cellsLayout(LETTER, { ...s, cellCount: 4, columns: 2, cellSize: { width: 80, height: 60 }, names: false }, 6);
  assert.equal(custom.fits, true);
  assert.equal(custom.columns, 2);
  assert.equal(custom.rows, 2);
  assert.equal(custom.perPage, 4);
  assert.equal(custom.pages, 2);
  assert.equal(custom.slots[0].label, null);

  const photos = Array.from({ length: 6 }, (_, i) => ({ imgid: i + 1, name: `P${i + 1}.ORF` }));
  const pages = sheetPages(custom, photos);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].length, 4);
  assert.equal(pages[1].length, 2);

  // Non-fitting margins produce 0 slots and fits: false
  const noFit = cellsLayout(LETTER, { ...s, margins: { top: 150, bottom: 150, left: 10, right: 10 } }, 4);
  assert.equal(noFit.fits, false);
  assert.equal(noFit.slots.length, 0);

  assert.equal(sourcePpi(3000, 254), 300);
  assert.equal(sourcePpi(3000, 0), 0);
});
