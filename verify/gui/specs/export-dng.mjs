// SPDX-License-Identifier: GPL-3.0-or-later
// Export > Format and size offers DNG and the probed AVIF/HEIF/OpenEXR formats
// (ExportDialog.tsx, exportSettings.ts, useExportFormats.ts; commits cd893dd3,
// 0f231e8e). Settings only: each format shows the options it has (Quality for
// JPEG, WebP, JPEG XL, AVIF and HEIF; Bit depth for TIFF, PNG, JPEG XL and the
// probed formats the engine can write; Color space for every format but DNG),
// the file name example in the preview ends in the format's extension, and
// going back to JPEG restores the JPEG options. The engine probes which
// AVIF/HEIF/OpenEXR formats and bit depths it can write (export_formats); the
// dialog offers only those.
//
// Two checks use central runner support (run.mjs; no Tauri calls from page JS
// per verify/gui/AGENTS.md):
//
// 1. Engine-reply comparison (checkAgainstEngineReply). The runner probes the
//    engine headlessly before the GUI launch — same pattern as
//    verify/export-output.py: start the engine via verify/engine_session.py,
//    send {'cmd': 'export_formats'}, read the reply — writes the reply JSON
//    into the run's evidence directory, and exposes it as
//    t.engineExportFormats() (a new t-context method reading that file). The
//    spec asserts the visible Format menu and each probed format's bit-depth
//    buttons match the reply exactly, not merely that they are subsets of the
//    theoretical maxima (which a failed probe or an arbitrarily narrowed menu
//    would also satisfy).
//
// 2. Saved-unavailable fallback (checkSavedUnavailableFallback, withSupport
//    in exportSettings.ts). The runner seeds 'immage.export' in the isolated
//    profile's settings.json (join(profile, 'data', 'app.immage',
//    'settings.json'), same pattern as the export-subfolders seeding at
//    run.mjs ~680) with a candidate the probe reply proves unavailable, plus
//    askMigrated: true. The seed must respect sane() validation: a format
//    from EXPORT_FORMATS and a bpp from BIT_DEPTHS — bogus values are
//    replaced by defaults before withSupport sees them. Two cases:
//    - FORMAT unavailable (a probed format absent from the reply or with zero
//      depths): withSupport falls back to JPEG. checkSavedFormatUnavailable
//      asserts the initial format is JPEG and saved settings are unchanged.
//    - DEPTH unavailable (format available, saved bpp not in the reply's
//      depths for it): withSupport keeps the format; depthOf returns
//      offered[0], the first engine-offered depth in theoretical-maxima
//      order (NOT the "nearest" despite the code comment).
//      checkSavedDepthUnavailable asserts the initial format is unchanged
//      (no JPEG fallback for depth), the shown selected depth equals the
//      first engine-offered depth, and saved settings are unchanged.
//    The runner seeds only a candidate proven unavailable by the real reply.
//    Separate --export-fallback format and --export-fallback depth launches
//    cover the two branches; an explicitly requested branch with no proven
//    candidate is Blocked, never a pass. The spec reads saved settings via
//    t.runtimeRead('settings.json') and the reply via t.engineExportFormats.
//    This check runs before any choose() call so the dialog still shows the
//    withSupport-computed initial values. Nothing is exported (that needs a
//    destination chosen in a native chooser) and the format is left as found.
import assert from 'node:assert/strict';
import { click, inspect } from '../support/controls.mjs';
import { choose } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';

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
// for the core (never probed) formats
const EXPECTED = {
  jpeg: { quality: true, bpp: [], colorSpace: true },
  tiff: { quality: false, bpp: ['8', '16'], colorSpace: true },
  png: { quality: false, bpp: ['8', '16'], colorSpace: true },
  webp: { quality: true, bpp: [], colorSpace: true },
  jxl: { quality: true, bpp: ['8', '10', '12', '16'], colorSpace: true },
  dng: { quality: false, bpp: [], colorSpace: false },
};
const EXT = { jpeg: 'jpg', tiff: 'tif', png: 'png', webp: 'webp', jxl: 'jxl', dng: 'dng' };

// the probed formats (0f231e8e): the engine answers which of these it can
// write and at which depths. The dialog offers only what worked. These are
// the theoretical maxima from exportSettings.ts (AV_DEPTHS, EXR_DEPTHS) and
// hasQuality; the engine's answer can only narrow them, never widen them.
const PROBED = ['avif', 'heif', 'exr'];
const PROBED_MAX_DEPTHS = { avif: ['8', '10', '12'], heif: ['8', '10', '12'], exr: ['16', '32'] };
const PROBED_QUALITY = { avif: true, heif: true, exr: false };
const PROBED_EXT = { avif: 'avif', heif: 'heic', exr: 'exr' };

// the format menu's current options, read from the page
const formatOptions = t => t.driver.observe(inspect, format);

// wait for the engine's export_formats answer to settle the Format menu: the
// dialog paints with every format until the probe answers (useExportFormats),
// then drops what the engine cannot write. The probe writes a 16x16 file per
// format and depth on its first call; give it time, then require two equal
// reads 400 ms apart. On probe failure every format stays (availableFormats
// (null)), which also settles.
async function settledFormats(t) {
  await pause(2000);
  let last = null;
  return until(async () => {
    const options = await formatOptions(t);
    const values = options.options.map(o => o.value).join();
    if (values === last) return options;
    last = values;
    await pause(400);
    return null;
  }, 'the Format menu settled after the engine probe', 15000);
}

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

// a probed format the engine offered: select it and assert the options the
// engine's answer allows. The bit depths shown must be a non-empty subset of
// the format's theoretical maxima (the engine filtered them); quality and
// color space follow hasQuality and the Color space row unconditionally.
async function checkProbed(t, name) {
  await choose(t, format, name);
  await until(async () => (await shown(t)).format === name, `${name} selected`, 5000);
  const s = await shown(t);
  assert.equal(s.quality, PROBED_QUALITY[name], `${name} shows Quality: ${s.quality}`);
  assert.equal(s.colorSpace, true, `${name} shows Color space`);
  assert(s.bpp.length > 0, `${name} offers at least one bit depth the engine can write`);
  const max = PROBED_MAX_DEPTHS[name];
  for (const depth of s.bpp)
    assert(max.includes(depth), `${name} bit depth ${depth} is within its theoretical maxima ${max}`);
  // the depths are the engine's answer filtered through bitDepths(): a subset
  // of the maxima, in the maxima's order
  const expected = max.filter(d => s.bpp.includes(d));
  assert.deepEqual(s.bpp, expected, `${name} bit depths ${s.bpp} are the engine-filtered subset of ${max}`);
  t.measure({ name: `options-${name}`, ...s, maxDepths: max });
  // the preview's file name ends in the format's extension (.heic for HEIF)
  const caption = await t.driver.observe(() => ({
    text: document.querySelector('.modal.export .preview-caption')?.textContent ?? null,
    warn: !!document.querySelector('.modal.export .preview-caption .warn'),
  }));
  if (caption.text && !caption.warn) {
    await until(async () => (await t.driver.observe(() => document.querySelector('.modal.export .preview-caption')?.textContent ?? ''))
      .replace(/\s*\(.*$/, '').endsWith(`.${PROBED_EXT[name]}`), `the file name example ends in .${PROBED_EXT[name]}`, 5000);
  } else t.measure({ name: `no-caption-${name}`, caption });
  return s;
}

// --- Central-support checks (need t.engineExportFormats from run.mjs) ---

// Compare the visible Format menu and bit-depth buttons against the engine's
// actual export_formats reply. Catches a failed probe or an arbitrarily
// narrowed menu that the subset-of-maxima assertions cannot distinguish from
// correct filtering. Saves and restores the format select value.
async function checkAgainstEngineReply(t, values) {
  if (typeof t.engineExportFormats !== 'function') {
    t.measure({ name: 'engine-reply-comparison',
      skipped: 'central support not wired: t.engineExportFormats() missing from run.mjs t-context' });
    return;
  }
  const reply = await t.engineExportFormats();
  if (!reply || !reply.formats) {
    t.measure({ name: 'engine-reply-comparison', skipped: 'no reply or no formats key', reply });
    return;
  }
  const engineFormats = reply.formats; // { avif: [8,10,12], heif: [...], exr: [...] }
  // the visible menu must offer exactly the probed formats the engine lists
  // with at least one depth, plus the core formats, in EXPORT_FORMATS order
  const expectedOffered = ['jpeg', 'tiff', 'png', 'webp', 'jxl'];
  for (const f of PROBED) {
    const depths = engineFormats[f];
    if (Array.isArray(depths) && depths.length > 0) expectedOffered.push(f);
  }
  expectedOffered.push('dng');
  assert.deepEqual(values, expectedOffered,
    `Format menu matches engine reply: visible [${values}] vs expected [${expectedOffered}] from ${JSON.stringify(engineFormats)}`);
  // each offered probed format's bit-depth buttons must match the reply exactly
  const saved = (await formatOptions(t)).value;
  for (const f of PROBED) {
    const depths = engineFormats[f];
    if (!Array.isArray(depths) || depths.length === 0) {
      assert(!values.includes(f), `${f} absent from menu (engine reply lists no depths for it)`);
      continue;
    }
    await choose(t, format, f);
    await until(async () => (await shown(t)).format === f, `${f} selected for reply comparison`, 5000);
    const s = await shown(t);
    const replyDepths = depths.map(String);
    assert.deepEqual(s.bpp, replyDepths,
      `${f} bit-depth buttons [${s.bpp}] match engine reply [${replyDepths}] exactly`);
    t.measure({ name: `engine-reply-${f}`, visible: s.bpp, reply: replyDepths });
  }
  if (saved !== (await formatOptions(t)).value) await choose(t, format, saved);
  t.measure({ name: 'engine-reply-comparison', pass: true, engineFormats });
}

// the currently selected bit depth in the bpp SegmentedControl: the button
// with aria-checked="true" (SegmentedControl radiogroup semantics)
const selectedDepth = t => t.driver.observe(f => {
  const el = document.querySelector(f.bpp);
  const active = el?.querySelector('button[aria-checked="true"]');
  return active?.dataset.value ?? null;
}, { bpp: field('bpp') });

// replicate exportSettings.ts bitDepths(format, support) for a probed format:
// the theoretical maxima filtered by the engine reply, in maxima order
const offeredDepths = (format, engineFormats) => {
  const max = PROBED_MAX_DEPTHS[format].map(Number);
  const reply = engineFormats[format];
  return Array.isArray(reply) ? max.filter(d => reply.includes(d)) : [];
};

// replicate exportSettings.ts depthOf's `wanted` for a probed format:
// avif/heif take the saved bpp when it is in the theoretical maxima, else 8;
// exr takes 16 when the saved bpp is 16, else 32
const wantedDepth = (format, bpp) => {
  const max = PROBED_MAX_DEPTHS[format].map(Number);
  if (format === 'exr') return bpp === 16 ? 16 : 32;
  return max.includes(bpp) ? bpp : 8;
};

// read the saved export settings from the isolated profile's settings.json
async function readSavedExport(t) {
  const text = await t.runtimeRead('settings.json');
  if (!text) return null;
  try {
    const settings = JSON.parse(text);
    return JSON.parse(settings['immage.export'] ?? '{}');
  } catch { return null; }
}

// assert the saved settings still hold the seeded values (not rewritten by
// the dialog opening: withSupport returns a new object, it does not save)
async function assertSavedUnchanged(t, savedExport, label) {
  const after = await readSavedExport(t);
  assert(after, `${label}: settings.json readable after dialog open`);
  assert.equal(after.format, savedExport.format,
    `${label}: saved format stays ${savedExport.format}, got ${after.format}`);
  if (savedExport.bpp != null) {
    assert.equal(after.bpp, savedExport.bpp,
      `${label}: saved bpp stays ${savedExport.bpp}, got ${after.bpp}`);
  }
}

// Case 1 — saved FORMAT unavailable (withSupport: availableFormats excludes
// it → format becomes "jpeg"). The runner seeds a valid EXPORT_FORMATS value
// (sane() rejects bogus strings) that the engine reply proves unavailable:
// a probed format absent from the reply or listed with zero depths. Asserts
// the dialog's INITIAL format is JPEG and the saved settings are unchanged.
async function checkSavedFormatUnavailable(t, savedExport, engineFormats, initialFormat) {
  const label = 'saved-format-unavailable';
  assert.equal(initialFormat, 'jpeg',
    `${label}: saved format ${savedExport.format} is unavailable → dialog shows JPEG, got ${initialFormat}`);
  await assertSavedUnchanged(t, savedExport, label);
  t.measure({ name: label, pass: true, savedFormat: savedExport.format, savedBpp: savedExport.bpp,
    dialogInitialFormat: initialFormat, engineFormats });
}

// Case 2 — saved format IS available but the saved BIT DEPTH is not
// (withSupport: format stays; depthOf returns offered[0] — the first
// engine-offered depth in theoretical-maxima order, NOT the "nearest" despite
// the code comment). The runner seeds a valid EXPORT_FORMATS format the reply
// lists with ≥1 depth, plus a valid BIT_DEPTHS bpp the reply does not include
// for that format. Asserts the initial format is unchanged (NOT JPEG), the
// shown selected depth equals the first engine-offered depth, and the saved
// settings are unchanged.
async function checkSavedDepthUnavailable(t, savedExport, engineFormats, initialFormat) {
  const label = 'saved-depth-unavailable';
  const format = savedExport.format;
  // the format must remain the saved one — withSupport only falls back to
  // JPEG when the FORMAT is unavailable, not when a depth is
  assert.equal(initialFormat, format,
    `${label}: format ${format} is available → dialog keeps it (no JPEG fallback for depth), got ${initialFormat}`);
  const offered = offeredDepths(format, engineFormats);
  assert(offered.length > 0, `${label}: engine offers depths for ${format}: ${offered}`);
  const wanted = wantedDepth(format, savedExport.bpp);
  assert(!offered.includes(wanted),
    `${label}: saved bpp ${savedExport.bpp} maps to wanted ${wanted}, which the engine does not offer ${offered}`);
  // depthOf returns offered[0]: the first engine-offered depth
  const expected = String(offered[0]);
  const shown = await selectedDepth(t);
  assert.equal(shown, expected,
    `${label}: shown depth ${shown} equals first engine-offered depth ${expected} (offered: ${offered})`);
  await assertSavedUnchanged(t, savedExport, label);
  t.measure({ name: label, pass: true, savedFormat: format, savedBpp: savedExport.bpp,
    dialogInitialFormat: initialFormat, wantedDepth: wanted, offeredDepths: offered,
    shownDepth: shown, engineFormats });
}

// Dispatcher: reads the saved export settings and the engine reply, determines
// which withSupport case the seeded values exercise, and runs the matching
// check. Runs before any choose() call so the dialog still shows the
// withSupport-computed initial values. Respects sane() validation: only
// formats in EXPORT_FORMATS and depths in BIT_DEPTHS are meaningful seeds.
async function checkSavedUnavailableFallback(t, initialFormat) {
  if (typeof t.engineExportFormats !== 'function') {
    t.measure({ name: 'saved-unavailable-fallback',
      skipped: 'central support not wired: t.engineExportFormats() missing from run.mjs t-context' });
    return;
  }
  const savedExport = await readSavedExport(t);
  if (!savedExport?.format) {
    t.measure({ name: 'saved-unavailable-fallback',
      skipped: 'no saved immage.export.format (runner did not seed one)' });
    return;
  }
  const reply = await t.engineExportFormats();
  const engineFormats = reply?.formats ?? {};
  const format = savedExport.format;
  const isProbed = PROBED.includes(format);
  const replyDepths = engineFormats[format];
  const formatAvailable = !isProbed || (Array.isArray(replyDepths) && replyDepths.length > 0);

  if (!formatAvailable) {
    // Case 1: the saved format is unavailable → JPEG fallback
    await checkSavedFormatUnavailable(t, savedExport, engineFormats, initialFormat);
    return;
  }
  // the format is available; check whether the saved depth is also available
  if (!isProbed || savedExport.bpp == null) {
    t.measure({ name: 'saved-unavailable-fallback',
      skipped: `saved ${format}/${savedExport.bpp}: core format or no bpp — no depth filtering applies`,
      savedFormat: format, savedBpp: savedExport.bpp, engineFormats });
    return;
  }
  const offered = offeredDepths(format, engineFormats);
  const wanted = wantedDepth(format, savedExport.bpp);
  if (offered.includes(wanted)) {
    t.measure({ name: 'saved-unavailable-fallback',
      skipped: `saved ${format}/${savedExport.bpp} (wanted ${wanted}) IS supported by this engine; ` +
        'runner should seed an unsupported candidate or record blocked on a fully capable engine',
      savedFormat: format, savedBpp: savedExport.bpp, wantedDepth: wanted,
      offeredDepths: offered, engineFormats });
    return;
  }
  // Case 2: format available, depth unavailable → first offered depth
  await checkSavedDepthUnavailable(t, savedExport, engineFormats, initialFormat);
}

export async function exportDng(t) {
  await openExport(t);
  // wait for the engine's export_formats probe to settle the Format menu
  // before reading what is offered (0f231e8e: the dialog filters once asked)
  const options = await settledFormats(t);
  const start = options.value;
  const values = options.options.map(o => o.value);
  assert.deepEqual(
    values.filter(v => !PROBED.includes(v)),
    ['jpeg', 'tiff', 'png', 'webp', 'jxl', 'dng'],
    'the Format menu lists the core formats in order with DNG last',
  );
  assert.equal(values.at(-1), 'dng', 'the Format menu lists DNG last');
  assert.equal(options.options.at(-1).label, 'DNG');

  // engine-capability filtering (0f231e8e): the offered probed formats are a
  // subset of AVIF/HEIF/OpenEXR, each in the menu's order before DNG; a format
  // the engine cannot write at any depth is not offered at all
  const offeredProbed = values.filter(v => PROBED.includes(v));
  for (const name of offeredProbed)
    assert(values.indexOf(name) < values.indexOf('dng'), `${name} is listed before DNG`);
  t.measure({ name: 'offered-formats', values, offeredProbed });

  // withSupport saved-unavailable-format fallback: runs FIRST, before any
  // choose() call, so the dialog still shows the initial withSupport value
  // computed from the saved settings (needs central runner support)
  await checkSavedUnavailableFallback(t, start);

  // compare the visible menu and depths against the engine's actual reply
  // (needs central runner support; saves and restores the format value)
  await checkAgainstEngineReply(t, values);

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

  // the other core formats keep their own options, then JPEG gets its back
  for (const name of ['tiff', 'png', 'webp', 'jxl']) await check(t, name);
  await check(t, 'dng');
  await check(t, 'jpeg');
  await t.evidence('export-dng-back-to-jpeg');

  // every probed format the engine actually offered: select it and assert its
  // quality, engine-filtered bit depths, color space and file extension
  // (cd893dd3 adds the formats; 0f231e8e filters them by engine capability)
  for (const name of offeredProbed) {
    await checkProbed(t, name);
    await t.evidence(`export-dng-${name}`);
  }
  // engine-capability filtering, observed: a probed format absent from the
  // menu was not offered because the engine cannot write it at any depth;
  // one present shows only the depths that worked. Both are consistent with
  // the dialog offering exactly what export_formats answered. Return to JPEG
  // so the probed formats' options are left as the engine allows.
  await check(t, 'jpeg');

  if (start !== 'jpeg') await choose(t, format, start);
  await t.driver.keys('');
  await until(async () => !await has(t, dialog), 'the dialog closed');
}
