// SPDX-License-Identifier: GPL-3.0-or-later
// Export > Format and size offers HDR output (commit 5a249973; ExportDialog.tsx,
// exportSettings.ts canHdr/colorSpaces/withHdrMode/bitDepths): for AVIF, HEIF,
// JPEG XL and PNG a Dynamic range row (Off / PQ / HLG, data-export-field="hdr"),
// absent for JPEG. HDR swaps the Color space list for Rec. 2020 and Display P3
// (pq_/hlg_ values), shows a PQ peak field (203-10000 nits, default 1000) only
// for PQ, drops the 8-bit depth, and shows a hint. Switching to JPEG shows the
// SDR color spaces again. Finally one PQ Rec. 2020 PNG is exported into the
// run's own export-dest/ (seeded into the isolated profile's saved export
// settings by run.mjs, so no native chooser is operated) and its bytes are
// parsed here in Node: 16-bit, cICP primaries 9 (Rec. 2020), transfer 16 (PQ).
// Controls are matched by data attributes and option values, not translated
// labels. Not yet live-validated.
import assert from 'node:assert/strict';
import { readdir, readFile, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Blocked, choose } from '../support/scenario.mjs';
import { click, reveal } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';

const TAB = '\uE004';
const dialog = '.modal.export';
const section = `${dialog} [data-export-section="format"]`;
const field = name => `${section} [data-export-field="${name}"]`;
const format = field('format');
const present = (t, s) => t.driver.observe(s => !!document.querySelector(s), s);
const option = (name, value) => `${field(name)} button[data-value="${value}"]`;

// laid out by run.mjs before launch: the empty destination the profile is seeded with
export async function exportHdrFixtures(fixtures) {
  const dest = join(fixtures, 'export-dest');
  await mkdir(dest);
  return dest;
}

async function openExport(t) {
  await click(t, 'button[data-tour="export"]');
  await until(() => present(t, dialog), 'the export dialog');
  const open = await t.driver.observe(s => document.querySelector(s)?.classList.contains('open'), section);
  assert(open !== undefined && open !== null, 'the Format and size section exists');
  if (!open) await click(t, `${section} > .export-section-head`);
  await until(() => present(t, format), 'the Format menu');
}

// option values of a segmented row and the active one
const segmented = (t, name) => t.driver.observe(s => {
  const row = document.querySelector(s);
  if (!row) return null;
  const buttons = [...row.querySelectorAll('button')];
  return { values: buttons.map(b => b.dataset.value), active: buttons.find(b => b.classList.contains('active'))?.dataset.value ?? null };
}, field(name));

const formatValues = t => t.driver.observe(s => [...(document.querySelector(s)?.options ?? [])].map(o => o.value), format);
const peak = t => t.driver.observe(s => document.querySelector(s)?.value ?? null, field('pqPeak'));
const hintShown = t => t.driver.observe(s => !![...document.querySelectorAll(`${s} .hint`)].find(h => h.getBoundingClientRect().height > 0), section);

async function setHdr(t, mode) {
  await click(t, option('hdr', mode));
  await until(async () => (await segmented(t, 'hdr'))?.active === mode, `HDR is ${mode}`);
}

async function expectSpaces(t, values, active, why) {
  await until(async () => {
    const s = await segmented(t, 'colorSpace');
    return s && s.values.join() === values.join();
  }, `${why}: color spaces ${values}`, 5000).catch(async () => {
    assert.deepEqual((await segmented(t, 'colorSpace'))?.values, values, `${why}: color spaces`);
  });
  assert.equal((await segmented(t, 'colorSpace')).active, active, `${why}: ${active} is selected`);
}

// every file under dir, relative, with its size
async function tree(dir) {
  const out = {};
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) for (const [k, v] of Object.entries(await tree(p))) out[join(e.name, k)] = v;
    else out[p.slice(dir.length + 1)] = (await stat(p)).size;
  }
  return out;
}

// a PNG's bit depth (IHDR) and cICP chunk (primaries, transfer), as cicp_of in verify/export-output.py
export function pngFacts(data) {
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'a PNG signature');
  const facts = { depth: null, cicp: null };
  for (let at = 8; at + 8 <= data.length;) {
    const size = data.readUInt32BE(at), kind = data.toString('latin1', at + 4, at + 8);
    if (kind === 'IHDR') facts.depth = data[at + 8 + 8];
    if (kind === 'cICP') facts.cicp = [data[at + 8], data[at + 9]];
    at += 12 + size;
  }
  return facts;
}

export async function exportHdr(t) {
  const dest = join(t.fixtureDir, 'export-dest');
  if (!await stat(dest).catch(() => null)) throw new Blocked('the export destination was not laid out');
  await openExport(t);
  const offered = await formatValues(t);
  assert(offered.includes('png'), `PNG is offered (${offered})`);

  // JPEG has no HDR row
  await choose(t, format, 'jpeg');
  await until(async () => !await present(t, field('hdr')), 'JPEG hides the HDR row');
  assert(await present(t, field('colorSpace')), 'JPEG shows Color space');

  // PNG: the row is Off / PQ / HLG, Off selected, the four SDR spaces
  await choose(t, format, 'png');
  await until(() => present(t, field('hdr')), 'PNG shows the HDR row');
  const row = await segmented(t, 'hdr');
  assert.deepEqual(row.values, ['off', 'pq', 'hlg'], 'HDR options');
  assert.equal(row.active, 'off', 'HDR starts Off');
  assert(!await present(t, field('pqPeak')), 'no PQ peak with HDR off');
  assert(!await hintShown(t), 'no HDR hint with HDR off');
  await expectSpaces(t, ['srgb', 'adobergb', 'displayp3', 'prophoto'], 'srgb', 'HDR off');

  // PQ: Rec. 2020 and Display P3 only, a peak field at 1000 nits, no 8-bit, the hint
  await setHdr(t, 'pq');
  await expectSpaces(t, ['pq_rec2020', 'pq_p3'], 'pq_rec2020', 'PQ');
  await until(() => present(t, field('pqPeak')), 'PQ shows the peak field');
  assert.equal(await peak(t), '1000', 'the PQ peak defaults to 1000 nits');
  const depths = await segmented(t, 'bpp');
  t.measure({ name: 'png-pq-depths', depths });
  assert(!depths || !depths.values.includes('8'), `no 8-bit with HDR (${depths?.values})`);
  assert(await hintShown(t), 'the HDR hint is shown');
  // typing keeps every digit: double-click selects the value, 2000 replaces it
  const c = await reveal(t, field('pqPeak'));
  await t.driver.point(c.x, c.y, 2);
  await t.driver.keys(...'2000');
  assert.equal(await peak(t), '2000', 'the peak holds 2000 while typing');
  await t.driver.keys(TAB);
  await until(async () => await peak(t) === '2000', 'the peak keeps 2000 after leaving it');
  await t.evidence('export-hdr-pq');

  // HLG: its own spaces, no peak field
  await setHdr(t, 'hlg');
  await expectSpaces(t, ['hlg_rec2020', 'hlg_p3'], 'hlg_rec2020', 'HLG');
  await until(async () => !await present(t, field('pqPeak')), 'HLG hides the peak field');
  assert(await hintShown(t), 'the HDR hint stays with HLG');
  await t.evidence('export-hdr-hlg');

  // Display P3 HDR, then JPEG: the SDR list returns with Display P3 selected
  await click(t, option('colorSpace', 'hlg_p3'));
  await until(async () => (await segmented(t, 'colorSpace')).active === 'hlg_p3', 'HLG Display P3 selected');
  await choose(t, format, 'jpeg');
  await until(async () => !await present(t, field('hdr')), 'JPEG hides the HDR row again');
  await expectSpaces(t, ['srgb', 'adobergb', 'displayp3', 'prophoto'], 'displayp3', 'JPEG after P3 HDR');
  assert(!await hintShown(t), 'JPEG shows no HDR hint');

  // Rec. 2020 HDR, then JPEG: sRGB
  await choose(t, format, 'png');
  await until(() => present(t, field('hdr')), 'PNG shows the HDR row again');
  await setHdr(t, 'pq');
  await click(t, option('colorSpace', 'pq_rec2020'));
  await choose(t, format, 'jpeg');
  await expectSpaces(t, ['srgb', 'adobergb', 'displayp3', 'prophoto'], 'srgb', 'JPEG after Rec. 2020 HDR');
  await t.evidence('export-hdr-jpeg-sdr');

  // optional: AVIF where the engine can write it (its absence is not a failure)
  if ((await formatValues(t)).includes('avif')) {
    await choose(t, format, 'avif');
    await until(() => present(t, field('hdr')), 'AVIF shows the HDR row');
    await setHdr(t, 'pq');
    const av = await segmented(t, 'bpp');
    t.measure({ name: 'avif-pq-depths', depths: av });
    assert(av && av.values.length > 0 && av.values.every(v => ['10', '12'].includes(v)), `AVIF HDR depths are 10/12 (${av?.values})`);
    await setHdr(t, 'off');
  } else t.measure({ name: 'avif', skipped: 'AVIF is not offered by this engine' });

  // export one PQ Rec. 2020 PNG
  await choose(t, format, 'png');
  await until(() => present(t, field('hdr')), 'PNG shows the HDR row for the export');
  await setHdr(t, 'pq');
  await click(t, option('colorSpace', 'pq_rec2020'));
  await until(async () => (await segmented(t, 'colorSpace')).active === 'pq_rec2020', 'PQ Rec. 2020 selected');
  assert.equal(await peak(t), '2000', 'the peak typed earlier was kept');
  await t.evidence('export-hdr-before-export');
  const button = `${dialog} .modal-foot .btn.primary`;
  await until(() => t.driver.observe(s => document.querySelector(s)?.disabled === false, button), 'Export enabled', 30000);
  await click(t, button);
  await until(async () => {
    const f = await tree(dest);
    const names = Object.keys(f);
    return names.some(n => n.endsWith('.png')) && names.every(n => !n.endsWith('.part') && f[n] > 0);
  }, 'a finished PNG under the destination (no .part left)', 120000);
  await until(async () => !await present(t, dialog), 'the export dialog closed', 60000);
  const files = Object.keys(await tree(dest));
  t.measure({ name: 'export', files });
  assert.deepEqual(files.filter(n => !n.endsWith('.png')), [], `only PNG files were written (${files})`);
  assert.equal(files.length, 1, `exactly one file (${files})`);
  const facts = pngFacts(await readFile(join(dest, files[0])));
  t.measure({ name: 'png-facts', ...facts });
  assert.equal(facts.depth, 16, 'the PNG is 16-bit');
  assert.deepEqual(facts.cicp, [9, 16], 'cICP is primaries 9 (Rec. 2020), transfer 16 (PQ)');
  await t.evidence('export-hdr-done');
}
