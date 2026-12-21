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
import { exerciseSegmentedFit } from '../support/segmented-fit.mjs';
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
