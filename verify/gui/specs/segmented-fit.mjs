// SPDX-License-Identifier: GPL-3.0-or-later
// Seven-language rendered fit coverage for every selector converted to or
// responsively fixed with the shared SegmentedControl in this change. Each case starts in a fresh English
// profile, chooses its language through Preferences, and relaunches only the
// isolated test app. Run with --fixture negative so Film Type is reachable;
// the runner also stages the real Auto Cull copies used by the compact drawer.
import assert from 'node:assert/strict';
import en from '../../../app/src/locales/en.json' with { type: 'json' };
import de from '../../../app/src/locales/de.json' with { type: 'json' };
import es from '../../../app/src/locales/es.json' with { type: 'json' };
import fr from '../../../app/src/locales/fr.json' with { type: 'json' };
import it from '../../../app/src/locales/it.json' with { type: 'json' };
import ja from '../../../app/src/locales/ja.json' with { type: 'json' };
import pt from '../../../app/src/locales/pt.json' with { type: 'json' };
import { click, openTool, reveal } from '../support/controls.mjs';
import { Blocked, choose, openStep, panel, textButton } from '../support/scenario.mjs';
import { exerciseSegmentedFit, observeSegmentedFit } from '../support/segmented-fit.mjs';
import { openCard, pick, turnOn } from '../support/cards.mjs';
import { until } from '../support/webdriver.mjs';
import { waitSettings } from '../support/settings.mjs';
import { startup } from './smoke.mjs';
import { arrange, openCulling, run as runCull, SHARP, SOFT, tile } from './auto-cull.mjs';

const CATALOGS = { de, en, es, fr, it, ja, pt };
const ESC = '\uE00C';
const exists = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const regex = text => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i');

// Node equivalent of fieldText.ts for expected rendered labels. Missing
// catalog entries deliberately remain source text, exactly as the app does.
function fieldTranslator(code, dict) {
  const keys = new Map(Object.entries(en).filter(([key]) => key.startsWith('fields.text.') || key.startsWith('darktable.'))
    .sort(([a], [b]) => Number(a.startsWith('darktable.')) - Number(b.startsWith('darktable.')))
    .map(([key, value]) => [value, key]));
  const folded = new Map([...keys].map(([text, key]) => [text.toLowerCase(), key]));
  const tr = key => {
    const template = dict[key] ?? en[key] ?? key;
    return template;
  };
  const field = text => {
    const exact = keys.get(text);
    if (exact) return tr(exact);
    const other = folded.get(text.toLowerCase());
    if (other) {
      const translated = tr(other);
      return text[0] !== text[0]?.toLowerCase() ? translated[0]?.toLocaleUpperCase(code) + translated.slice(1) : translated;
    }
    const separator = text.indexOf(': ');
    if (separator > 0) {
      const group = text.slice(0, separator), name = text.slice(separator + 2);
      if (keys.has(group) || folded.has(group.toLowerCase()))
        return (dict['fields.compositeLabel'] ?? en['fields.compositeLabel'] ?? '{group}: {field}')
          .replace('{group}', field(group)).replace('{field}', field(name));
    }
    return text;
  };
  return field;
}

const labelled = (dict, className, key) => `.segmented.${className}[aria-label=${JSON.stringify(dict[key])}]`;
const healLabels = dict => ['heal', 'clone', 'fill', 'blur'].map(mode => dict[`fields.heal.mode.${mode}`]);

async function openPreferencesTab(t, dict, key) {
  if (!await exists(t, '.prefs')) await click(t, 'button[data-tour="prefs"]');
  await textButton(t, '.prefs-tabs', dict[key]);
  await until(() => t.driver.observe(label => document.querySelector('.prefs-tabs button.on')?.textContent.trim() === label, dict[key]),
    `Preferences ${dict[key]} tab`);
}
async function closePreferences(t) {
  await click(t, '.prefs-foot button');
  await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
}

async function selectLanguage(t, code, dict) {
  // Preferences opens on General; use the stable row ID rather than assuming
  // the desktop's system language is English.
  if (!await exists(t, '.prefs')) await click(t, 'button[data-tour="prefs"]');
  await until(() => exists(t, '[data-pref-label="Language"] select'), 'Language preference');
  await choose(t, '[data-pref-label="Language"] select', code);
  await waitSettings(t, `language ${code} selected through Preferences`, m => m['immage.language'] === code);
  await closePreferences(t);
  await t.restart();
  await startup(t);
  assert.equal(await t.driver.observe(() => document.documentElement.lang), code, `document language is ${code}`);
  t.measure({ name: 'language-selected-through-ui', language: code, documentLanguage: await t.driver.observe(() => document.documentElement.lang) });
  await t.evidence(`language-${code}`);
}

async function setAdvanced(t, dict) {
  await openPreferencesTab(t, dict, 'prefs.tab.general');
  const button = '[data-pref-label="Editing mode"] button[data-value="advanced"]';
  if (!await t.driver.observe(s => document.querySelector(s)?.classList.contains('active'), button)) await click(t, button);
  await until(() => t.driver.observe(s => document.querySelector(s)?.classList.contains('active'), button), 'Advanced mode active');
  await closePreferences(t);
  await openTool(t, 'adjust');
  await until(() => exists(t, '.advanced-search'), 'Advanced module search');
}

async function openNegative(t, dict) {
  const button = await reveal(t, 'button[data-tour="negative"]');
  if (!button.active) await click(t, 'button[data-tour="negative"]');
  await until(() => t.driver.observe(() => !!document.querySelector('.neg-warn')
    || document.querySelector('button[data-tour="negative"]')?.classList.contains('active')), 'Negative tool or warning');
  if (await exists(t, '.neg-warn')) await textButton(t, '.neg-warn', dict['app.action.continue']);
  await openTool(t, 'negative');
  await openStep(t, '.negative', 'border');
}

async function openSupportBundle(t, dict) {
  const help = `.titlebar [data-menu=${JSON.stringify(dict['menu.title.help'])}]`;
  await click(t, help);
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'true', help),
    'Help menu open');
  await click(t, '[data-menu-item="support-bundle"]');
  await until(() => t.driver.observe(() => document.querySelectorAll('.sb-tabs > button').length > 0 && !!document.querySelector('.sb-line')),
    'Support Bundle file tabs and lines', 60000);
}

async function openPerfHud(t, dict) {
  await openPreferencesTab(t, dict, 'prefs.tab.performance');
  const toggle = '[data-pref-label="Performance overlay"] input.switch';
  if (!await t.driver.observe(s => document.querySelector(s)?.checked, toggle)) await click(t, toggle);
  await until(() => t.driver.observe(s => document.querySelector(s)?.checked, toggle), 'Performance overlay enabled');
  await closePreferences(t);
  await until(() => exists(t, '.perf-tabs'), 'Performance HUD');
}

async function openCompactSort(t) {
  if (!await exists(t, '.filmstrip.grid')) await t.driver.keys('g');
  await until(() => exists(t, '.filmstrip.grid'), 'grid view');
  for (const name of [...SHARP, ...SOFT]) await until(async () => !!(await tile(t, name)), `${name} is in the grid`, 60000);
  await openCulling(t);
  await runCull(t, 'quick', 'multilingual compact drawer');
  await arrange(t, 'set');
  const card = '.cg-card .cg-card-image';
  await until(() => exists(t, card), 'a compact set card');
  if (await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-expanded') === 'false', card)) await click(t, card);
  await until(() => exists(t, '.cg-drawer-head .cg-sort'), 'compact drawer Quality/Time selector');
}

// Find's Smart/Filename row (`.find-modewhere`) with its "Search in" label and
// folder select, at the default right-panel width (360) and the narrowest (280).
// Smart is only dimmed when the CLIP model is missing, so its button is not
// required to be enabled, and the e.g. placeholder is not required either.
const FIND_ROW = '.find-pop .find-modewhere';
const FIND_WIDTHS = [360, 280];
async function openFindInGrid(t) {
  if (!await exists(t, '.filmstrip.grid')) await click(t, '.rail .library-toggle');
  await until(() => exists(t, '.filmstrip.grid'), 'grid view');
  await until(() => t.driver.observe(s => document.querySelectorAll(s).length > 0, '.filmstrip .thumb[data-imgid]'), 'a photo in the grid', 120000);
  if (!await exists(t, '.find-pop')) await click(t, '.view-tools button[data-panel-toggle="find"]');
  await until(() => exists(t, FIND_ROW), 'Find mode row');
}
async function findWidth(t) {
  return t.driver.observe(() => document.querySelector('.right-slot aside.right')?.getBoundingClientRect().width ?? null);
}
async function resizeFind(t, width) {
  const before = await findWidth(t);
  const handle = await reveal(t, '.splitter.x:has(+ .right-slot)');
  const from = { x: Math.round(handle.x), y: Math.round(handle.y) };
  await t.driver.drag(from, { x: from.x + Math.round(before - width), y: from.y });
  await until(() => t.driver.observe(w => Math.abs((document.querySelector('.right-slot aside.right')?.getBoundingClientRect().width ?? 0) - w) <= 1, width),
    `Find panel at ${width}px`);
}
// read-only geometry of the row, its selector, label and select
function observeFindRow(selector, rowSelector) {
  const rect = e => { const r = e.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const row = document.querySelector(rowSelector);
  if (!row) return null;
  const seg = row.querySelector(selector), label = row.querySelector('.find-where-label'), sel = row.querySelector('.find-where select');
  const rowRect = rect(row);
  const parts = { selector: seg && rect(seg), label: label && rect(label), select: sel && rect(sel) };
  const inside = r => !!r && r.left >= rowRect.left - 1 && r.right <= rowRect.right + 1 && r.top >= rowRect.top - 1 && r.bottom <= rowRect.bottom + 1;
  const meets = (a, b) => !!a && !!b && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const buttons = seg ? [...seg.querySelectorAll(':scope > button')].map(b => ({
    label: b.textContent.trim(), disabled: b.getAttribute('aria-disabled') === 'true', active: b.classList.contains('active'),
    clipped: b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1,
    rect: rect(b),
  })) : [];
  return {
    row: rowRect, ...parts,
    intersections: { selectorLabel: meets(parts.selector, parts.label), selectorSelect: meets(parts.selector, parts.select), labelSelect: meets(parts.label, parts.select) },
    outside: { selector: !inside(parts.selector), label: !inside(parts.label), select: !inside(parts.select) },
    buttons,
    placeholder: document.querySelector('.find-pop .find-text')?.placeholder ?? null,
  };
}
async function findModeWhere(t, dict, code) {
  await openFindInGrid(t);
  const original = await findWidth(t);
  const results = [];
  try {
    for (const width of FIND_WIDTHS) {
      await resizeFind(t, width);
      const id = `find-mode-where-${width}`;
      const g = await t.driver.observe(observeFindRow, '.segmented', FIND_ROW);
      const observed = await t.driver.observe(observeSegmentedFit, '.find-pop .find-modewhere .segmented', FIND_ROW);
      const label = `${code} ${id}`;
      const detail = JSON.stringify({ g, clipped: observed?.buttons.map(b => ({ text: b.label, textRects: b.textRects.filter(r => r.outsideButton) })) });
      assert(g && g.selector && g.label && g.select, `${label}: selector, label and select are rendered (${detail})`);
      assert.equal(g.buttons.length, 2, `${label}: Smart and Filename options (${detail})`);
      assert.deepEqual(g.buttons.map(b => b.label), [dict['library.search.smart'], dict['library.search.filename']].map(s => s.replace(/\s+/g, ' ').trim()), `${label}: catalog labels`);
      assert(!g.intersections.selectorLabel && !g.intersections.selectorSelect && !g.intersections.labelSelect, `${label}: selector, label and select do not intersect (${detail})`);
      for (const part of ['selector', 'label', 'select']) assert(!g.outside[part], `${label}: ${part} extends outside .find-modewhere (${detail})`);
      for (const b of g.buttons) assert(!b.clipped, `${label}: "${b.label}" has clipped text (${detail})`);
      for (const b of observed.buttons) for (const r of b.textRects) assert(!r.outsideButton, `${label}: text "${r.text}" spills outside its button (${detail})`);
      assert(g.select.width >= 50, `${label}: folder select is at least 50px wide (${g.select.width})`);
      results.push({ width, panel: await findWidth(t), ...g });
      t.measure({ name: `segmented-fit-${id}`, id, language: code, status: 'pass', geometry: g, panelWidth: results.at(-1).panel });
      await t.evidence(`segmented-fit-${id}-${code}`);
    }
  } finally {
    // restore the width the grid's Find column had before this attempt
    if (original !== null) await resizeFind(t, Math.round(original)).catch(error => t.measure({ name: 'find-mode-where-restore-failed', error: error.message }));
  }
  return results;
}

export async function segmentedFit(t, code) {
  const dict = CATALOGS[code];
  assert(dict, `catalog ${code}`);
  const ft = fieldTranslator(code, dict);
  const blocked = [];
  const attempt = async (id, body) => {
    try { return await body(); }
    catch (error) {
      if (!(error instanceof Blocked)) throw error;
      blocked.push({ id, reason: error.message });
      t.measure({ name: `segmented-fit-${id}`, id, status: 'blocked', reason: error.message });
      return null;
    }
  };

  await selectLanguage(t, code, dict);

  await attempt('navigator-zooms', async () => {
    await exerciseSegmentedFit(t, { id: 'navigator-zooms', selector: '.nav-zooms', role: 'group',
      container: '.navigator',
      labels: [dict['library.toolbar.fit'], dict['library.navigator.fill'], '1:2', '1:1', '2:1'] });
  });

  await attempt('basic-treatment', async () => {
    await openTool(t, 'adjust');
    await panel(t, 'basic');
    await exerciseSegmentedFit(t, { id: 'basic-treatment', selector: '[data-control-id="bw_mode"]',
      labels: [ft('Color'), ft('B&W')] });
  });

  await attempt('negative-film-type', async () => {
    if (t.fixture.name !== 'negative') throw new Blocked('Negative Film Type requires --fixture negative');
    await openNegative(t, dict);
    await exerciseSegmentedFit(t, { id: 'negative-film-type', selector: '[data-control-id="neg_film"]',
      labels: [ft('Color'), ft('Black & White')] });
  });

  await attempt('heal-modes', async () => {
    await openTool(t, 'heal');
    const main = labelled(dict, 'heal-mode', 'fields.heal.title');
    const fillWith = labelled(dict, 'heal-mode', 'fields.heal.fill.with');
    const blurType = labelled(dict, 'heal-mode', 'fields.heal.blur.type');
    const affects = labelled(dict, 'heal-mode', 'fields.heal.fillblur.affects');
    const range = labelled(dict, 'heal-mode', 'fields.heal.fillblur.limit');
    const channels = labelled(dict, 'pm-tabs', 'fields.scope.channels');
    const show = labelled(dict, 'heal-mode', 'fields.heal.show');
    const affectsLabels = [dict['fields.heal.fillblur.colorOnly'], dict['fields.heal.fillblur.colorTone']];
    const rangeLabels = ['off', 'color', 'custom'].map(mode => dict[`fields.heal.fillblur.limit.${mode}`]);

    await exerciseSegmentedFit(t, { id: 'heal-modes', selector: main, labels: healLabels(dict) });
    await click(t, `${main} > button[data-value="fill"]`);
    await until(() => exists(t, fillWith), 'Fill with selector');
    await exerciseSegmentedFit(t, { id: 'fill-with', selector: fillWith,
      labels: [dict['fields.heal.fill.color'], dict['fields.heal.fill.erase']] });
    await exerciseSegmentedFit(t, { id: 'fill-affects', selector: affects, labels: affectsLabels });
    await exerciseSegmentedFit(t, { id: 'fill-color-range', selector: range, labels: rangeLabels });
    await click(t, `${range} > button[data-value="custom"]`);
    await until(() => exists(t, channels), 'parametric channel tabs');
    await exerciseSegmentedFit(t, { id: 'parametric-channels', selector: channels, role: 'tablist',
      labels: ['g', 'R', 'G', 'B', 'Jz', 'Cz', 'hz'].map(channel => dict[`fields.parametric.channel.${channel}`]) });
    await click(t, `${range} > button[data-value="off"]`);

    await click(t, `${main} > button[data-value="blur"]`);
    await until(() => exists(t, blurType), 'Blur type selector');
    await exerciseSegmentedFit(t, { id: 'blur-type', selector: blurType,
      labels: [dict['fields.heal.blur.gaussian'], dict['fields.heal.blur.bilateral']] });
    await exerciseSegmentedFit(t, { id: 'blur-affects', selector: affects, labels: affectsLabels });
    await exerciseSegmentedFit(t, { id: 'blur-color-range', selector: range, labels: rangeLabels });
    await exerciseSegmentedFit(t, { id: 'show-spots', selector: show,
      labels: ['always', 'selected', 'never'].map(mode => dict[`fields.heal.show.${mode}`]) });
    await click(t, `${main} > button[data-value="heal"]`);
  });

  await attempt('support-bundle-tabs', async () => {
    await openSupportBundle(t, dict);
    await exerciseSegmentedFit(t, { id: 'support-bundle-tabs', selector: '.sb-tabs', role: 'tablist' });
    await t.driver.keys(ESC);
    await until(() => t.driver.observe(() => !document.querySelector('.modal.support-bundle')), 'Support Bundle closed');
  });

  await attempt('perf-hud-tabs', async () => {
    await openPerfHud(t, dict);
    await exerciseSegmentedFit(t, { id: 'perf-hud-tabs', selector: '.perf-tabs', role: 'tablist',
      labels: [dict['interface.perf.now'], dict['interface.perf.session']] });
    await click(t, '.perf-close');
    await until(() => t.driver.observe(() => !document.querySelector('.perf-hud')), 'Performance HUD closed');
  });

  await attempt('find-mode-where', async () => {
    await findModeWhere(t, dict, code);
  });

  await attempt('advanced-inline-choices', async () => {
    await setAdvanced(t, dict);
    await openTool(t, 'adjust');

    const balance = await openCard(t, 'colorgrading', 'colorbalance');
    await turnOn(t, balance.sel);
    await exerciseSegmentedFit(t, { id: 'color-balance-slider-mode',
      selector: `${balance.sel} [data-control-id="adv:colorbalance:controls"]`,
      labels: [ft('HSL'), ft('RGBL'), ft('both')] });

    const exposure = await openCard(t, 'basic', 'exposure');
    await turnOn(t, exposure.sel);
    await pick(t, exposure.sel, 'adv:mode', regex(ft('manual')));
    await exerciseSegmentedFit(t, { id: 'exposure-area-mode',
      selector: `${exposure.sel} [data-control-id="adv:exposure-area-mode"]`,
      labels: [ft('Correction'), ft('Measure')] });

    const checker = await openCard(t, 'hsl', 'colorchecker');
    await turnOn(t, checker.sel);
    await exerciseSegmentedFit(t, { id: 'color-checker-target',
      selector: `${checker.sel} [data-control-id="adv:colorchecker:target"]`,
      labels: [dict['fields.patches.relative'], dict['fields.patches.absolute']] });
  });

  await attempt('auto-cull-compact-sort', async () => {
    await openCompactSort(t);
    await exerciseSegmentedFit(t, { id: 'auto-cull-compact-sort', selector: '.cg-drawer-head .cg-sort', role: 'group',
      container: '.cg-drawer-head', labels: [dict['cull.compact.quality'], dict['cull.compact.time']] });
  });

  t.measure({ name: 'segmented-fit-summary', language: code,
    blocked, note: 'Every non-blocked selector was clicked through all options and checked for text/scroll overflow, button and text overlap, tray spill and container containment.' });
  if (blocked.length) throw new Blocked(`${code}: ${blocked.map(b => `${b.id}: ${b.reason}`).join('; ')}`);
}

export const segmentedFitDe = t => segmentedFit(t, 'de');
export const segmentedFitEn = t => segmentedFit(t, 'en');
export const segmentedFitEs = t => segmentedFit(t, 'es');
export const segmentedFitFr = t => segmentedFit(t, 'fr');
export const segmentedFitIt = t => segmentedFit(t, 'it');
export const segmentedFitJa = t => segmentedFit(t, 'ja');
export const segmentedFitPt = t => segmentedFit(t, 'pt');
