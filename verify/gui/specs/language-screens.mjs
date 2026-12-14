// SPDX-License-Identifier: GPL-3.0-or-later
// A walk of the interface in one language (Italian, Japanese, Portuguese): the
// case files italian-screens.mjs wrap it with a catalog.
import assert from 'node:assert/strict';
import { click, openTool } from '../support/controls.mjs';
import { until, pause } from '../support/webdriver.mjs';
import en from '../../../app/src/locales/en.json' with { type: 'json' };

const ESC = '';
// English interface text the Italian catalog changes: seen on screen, it is a
// string that does not go through t(); product names and shared terms are left out
const englishFor = it => new Set(Object.keys(en).filter(k => !k.startsWith('darktable.') && it[k] !== en[k]
  && /[a-z]{3}/.test(en[k]) && !/\{/.test(en[k])).map(k => en[k]));

// visible leaf text and the labels whose text is cut off by their box
function readScreen() {
  const seen = new Set(), clipped = [];
  for (const e of document.querySelectorAll('body *')) {
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height || r.bottom < 0 || r.top > innerHeight) continue;
    const own = [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
    if (own) seen.add(own);
    for (const a of ['title', 'aria-label', 'placeholder']) if (e.getAttribute(a)) seen.add(e.getAttribute(a).trim());
    const cs = getComputedStyle(e);
    if (own && cs.overflow !== 'visible' && e.scrollWidth > e.clientWidth + 1)
      clipped.push({ text: own.slice(0, 60), ellipsis: cs.textOverflow === 'ellipsis', width: Math.round(r.width) });
  }
  return { texts: [...seen], clipped: clipped.slice(0, 60) };
}

async function screen(t, name, english) {
  await pause(400);
  const { texts, clipped } = await t.driver.observe(readScreen);
  const untranslated = texts.filter(s => english.has(s));
  t.measure({ name, untranslated, clipped });
  await t.evidence(name);
  return untranslated;
}

// the walk for one interface language: `code` is the catalog's file name, `it` its strings
export async function languageScreens(t, code, it) {
  const english = englishFor(it);
  assert.equal(await t.driver.observe(() => document.documentElement.lang), code);
  const titles = await t.driver.observe(() => [...document.querySelectorAll('.titlebar [data-menu]')].map(b => b.textContent.trim()));
  for (const k of ['menu.title.file', 'menu.title.edit', 'menu.title.photo', 'menu.title.view', 'menu.title.help'])
    assert(titles.includes(it[k]), `menu title ${it[k]}`);
  const found = [];
  await openTool(t, 'adjust');
  found.push(...await screen(t, 'editor-adjust', english));
  for (const title of titles) {
    await click(t, `.titlebar [data-menu=${JSON.stringify(title)}]`);
    await until(() => t.driver.observe(() => !!document.querySelector('.menubar-menu')), `${title} open`);
    found.push(...await screen(t, `menu-${titles.indexOf(title)}`, english));
    await t.driver.keys(ESC);
    await until(() => t.driver.observe(() => !document.querySelector('.menubar-menu')), `${title} closed`);
  }
  for (const tool of ['crop', 'masks', 'heal', 'presets', 'print']) {
    if (await t.driver.observe(s => document.querySelector(s)?.disabled ?? true, `button[data-tour="${tool}"]`)) continue;
    await openTool(t, tool);
    found.push(...await screen(t, `tool-${tool}`, english));
    if (tool === 'crop') { await t.driver.keys(ESC); await pause(300); }
  }
  await click(t, 'button[data-tour="export"]');
  await until(() => t.driver.observe(() => !!document.querySelector('.modal.export')), 'export dialog');
  found.push(...await screen(t, 'export-dialog', english));
  await t.driver.keys(ESC);
  await until(() => t.driver.observe(() => !document.querySelector('.modal.export')), 'export dialog closed');
  await click(t, 'button[data-tour="prefs"]');
  await until(() => t.driver.observe(() => !!document.querySelector('.prefs')), 'Preferences');
  const tabs = await t.driver.observe(() => document.querySelectorAll('.prefs-tabs button').length);
  for (let i = 0; i < tabs; i++) {
    await click(t, `.prefs-tabs button:nth-of-type(${i + 1})`);
    found.push(...await screen(t, `prefs-${i}`, english));
  }
  await t.driver.keys(ESC);
  await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
  await openTool(t, 'library');
  found.push(...await screen(t, 'library', english));
  t.measure({ name: 'untranslated-total', strings: [...new Set(found)] });
}
