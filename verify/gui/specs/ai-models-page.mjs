// SPDX-License-Identifier: GPL-3.0-or-later
// Preferences > General > AI models (AiModelsPrefs.tsx, PackCard.tsx,
// ModelCard.tsx, PackDialogs.tsx): the Faces, Select Subject, Generative
// removal and Eye state cards each show their name and state; the Faces card's Download (or, with
// the pack installed, Remove) opens its dialog, keyboard focus starts on
// Cancel and stays inside on Tab and Shift+Tab, and Escape closes the dialog and
// puts focus back on the button, leaving Preferences open. Nothing is
// downloaded or removed: the dialog is cancelled. Then Auto Cull's "Set up"
// link for a missing Subject or Eye state model opens this page.
import assert from 'node:assert/strict';
import { click, openTool, reveal, tabTo } from '../support/controls.mjs';
import { Blocked } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { openCulling } from './auto-cull.mjs';

const ESC = String.fromCharCode(0xE00C), TAB = String.fromCharCode(0xE004), SHIFT = String.fromCharCode(0xE008), ENTER = String.fromCharCode(0xE007);
const page = '.prefs .ai-models';
const dialog = '.pack-dialog[role="dialog"]';
const NAMES = { faces: 'Faces (YuNet + SFace)', subject: 'Select Subject (BiRefNet lite)', lama: 'Generative removal (LaMa)', eyes: 'Eye state (OCEC)' };
const has = (t, s) => t.driver.observe(s => !!document.querySelector(s), s);

async function openPage(t) {
  await click(t, 'button[data-tour="prefs"]');
  await until(() => has(t, '.prefs'), 'Preferences');
  const tab = await reveal(t, '.prefs-tabs button', 'General');
  if (!tab.active) await t.driver.point(tab.x, tab.y);
  await reveal(t, `${page} .ai-head`);
}

async function closePrefs(t) {
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.prefs'), 'Preferences closed');
}

// where keyboard focus is: inside the dialog or not, and on what
const focus = t => t.driver.observe(d => {
  const a = document.activeElement, box = document.querySelector(d);
  return { inside: !!box && box.contains(a), tag: a?.tagName, text: a?.textContent?.trim().slice(0, 40), first: a?.hasAttribute('data-first') };
}, dialog);

export async function aiModelsPage(t) {
  await openPage(t);
  const cards = await t.driver.observe((p, names) => Object.fromEntries(Object.keys(names).map(id => {
    const c = document.querySelector(`${p} section.pack[data-pack="${id}"]`);
    return [id, c && { name: c.querySelector('h5')?.textContent, state: c.dataset.state, pill: c.querySelector('.pack-st-text')?.textContent?.trim(),
      message: c.querySelector('.pack-msg-text')?.textContent?.trim(), actions: [...c.querySelectorAll('.pack-acts button')].map(b => b.textContent.trim()) }];
  })), page, NAMES);
  t.measure({ name: 'cards', cards });
  for (const [id, name] of Object.entries(NAMES)) {
    assert(cards[id], `the ${id} card is shown`);
    assert.equal(cards[id].name, name, `the ${id} card's name`);
    assert(cards[id].pill, `the ${id} card shows its state`);
    assert(cards[id].actions.length >= 1, `the ${id} card has an action`);
  }
  const layout = await t.driver.observe((p, names) => Object.fromEntries(Object.keys(names).map(id => {
    const card = document.querySelector(`${p} section.pack[data-pack="${id}"]`);
    const header = card?.querySelector('.pack-h');
    if (!card || !header) return [id, null];
    const box = element => {
      const r = element.getBoundingClientRect();
      return { text: element.textContent.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom,
        clipped: element.scrollWidth > element.clientWidth + 1 };
    };
    const head = header.getBoundingClientRect();
    const elements = [...header.querySelectorAll('.pack-t > *'), header.querySelector('.pack-st')].filter(Boolean).map(box);
    const overlaps = [];
    for (let i = 0; i < elements.length; i++) for (let j = i + 1; j < elements.length; j++) {
      const a = elements[i], b = elements[j];
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1
          && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1)
        overlaps.push([a.text, b.text]);
    }
    return [id, { elements, overlaps,
      outside: elements.filter(e => e.left < head.left - 1 || e.right > head.right + 1
        || e.top < head.top - 1 || e.bottom > head.bottom + 1).map(e => e.text),
      clipped: elements.filter(e => e.clipped).map(e => e.text),
      overflow: header.scrollWidth - header.clientWidth }];
  })), page, NAMES);
  t.measure({ name: 'card-header-layout', layout });
  for (const [id, card] of Object.entries(layout)) {
    assert(card, `the ${id} card header can be measured`);
    assert.deepEqual(card.overlaps, [], `the ${id} title, chips and status do not overlap`);
    assert.deepEqual(card.outside, [], `the ${id} header contains all of its labels`);
    assert.deepEqual(card.clipped, [], `the ${id} header labels are not clipped`);
    assert(card.overflow <= 1, `the ${id} header has no horizontal overflow`);
  }
  await t.evidence('ai-models-cards');

  // the Faces card: a Download or Remove button opens a dialog (never confirmed)
  const face = `${page} section.pack[data-pack="faces"] .pack-acts`;
  const index = await t.driver.observe(s => [...document.querySelectorAll(`${s} button`)]
    .findIndex(b => /^(Download|Remove)/.test(b.textContent.trim()) && !b.disabled), face);
  if (index < 0) throw new Blocked(`The Faces card has no Download or Remove button in state ${cards.faces.state}: ${cards.faces.actions}`);
  const opener = `${face} button:nth-of-type(${index + 1})`;
  const kind = (await t.driver.observe(s => document.querySelector(s).textContent.trim(), opener)).startsWith('Download') ? 'consent' : 'remove';
  await reveal(t, opener);
  // by keyboard, so that the focus to be restored is known
  await tabTo(t, opener, 400);
  await t.driver.keys(ENTER);
  await until(() => has(t, dialog), `the ${kind} dialog`);
  await pause(300);
  const start = await t.driver.observe(d => ({ modal: document.querySelector(d).getAttribute('aria-modal'), label: document.querySelector(d).getAttribute('aria-label'),
    buttons: [...document.querySelectorAll(`${d} button:not(:disabled), ${d} [tabindex="0"]`)].map(b => b.textContent.trim()) }), dialog);
  t.measure({ name: 'dialog', kind, ...start, focus: await focus(t) });
  assert.equal(start.modal, 'true');
  assert(start.label, 'the dialog has an accessible name');
  let f = await focus(t);
  assert(f.inside && f.first, `focus starts on the dialog's first button ${JSON.stringify(f)}`);
  await t.evidence(`ai-models-${kind}-dialog`);

  // Tab goes round the dialog's buttons and never leaves it
  const seen = [];
  for (let i = 0; i < start.buttons.length + 2; i++) {
    await t.driver.keys(TAB);
    f = await focus(t);
    seen.push(f.text);
    assert(f.inside, `Tab ${i + 1} stays inside the dialog ${JSON.stringify(f)}`);
  }
  t.measure({ name: 'tab-order', seen });
  // back on the first button, Shift+Tab goes to the last one
  for (let i = 0; i < 8 && !(f = await focus(t)).first; i++) await t.driver.keys(TAB);
  assert(f.first, 'Tab came back to the first button');
  await t.driver.chord(SHIFT, TAB);
  f = await focus(t);
  assert(f.inside && !f.first, `Shift+Tab from the first button goes to the last, inside the dialog ${JSON.stringify(f)}`);

  // Escape closes only the dialog, and the focus returns to its button
  await t.driver.keys(ESC);
  await until(async () => !await has(t, dialog), 'the dialog closed');
  assert(await has(t, '.prefs'), 'Preferences stays open after Escape closed the dialog');
  const back = await t.driver.observe(s => document.activeElement === document.querySelector(s), opener);
  assert(back, 'focus is back on the button that opened the dialog');
  const after = await t.driver.observe(s => document.querySelector(s)?.dataset.state, `${page} section.pack[data-pack="faces"]`);
  assert.equal(after, cards.faces.state, 'cancelling changed nothing');
  await t.evidence('ai-models-dialog-closed');
  await closePrefs(t);

  // Heal offers model setup only while LaMa is missing. With an installed
  // model the action stays hidden after the real status response.
  await openTool(t, 'heal');
  const installed = cards.lama.state === 'installed';
  await until(() => t.driver.observe(expected => document.querySelector('.heal-generative')?.getAttribute('data-model-installed') === expected,
    String(installed)), `Heal reports LaMa ${installed ? 'installed' : 'missing'}`, 10000);
  const setup = '.heal-generative .heal-generative-head button';
  assert.equal(await has(t, setup), !installed,
    `Heal ${installed ? 'hides' : 'shows'} Set up in Preferences for the ${cards.lama.state} model`);
  if (!installed) {
    await click(t, setup);
    const destination = await until(() => t.driver.observe(() => {
      const card = document.querySelector('.prefs [data-pref-card="ai-models/lama"]');
      const scroller = document.querySelector('.prefs .prefs-scroll');
      if (!card || !scroller) return false;
      const c = card.getBoundingClientRect(), s = scroller.getBoundingClientRect();
      const general = [...document.querySelectorAll('.prefs-tabs button')]
        .find(button => button.textContent.trim() === 'General')?.classList.contains('on');
      return general && c.bottom > s.top && c.top < s.bottom
        ? { general, cardTop: c.top, cardBottom: c.bottom, viewportTop: s.top, viewportBottom: s.bottom,
          label: card.querySelector('h5')?.textContent.trim() } : false;
    }), 'Heal setup opens General at the LaMa model card', 10000);
    assert.equal(destination.label, NAMES.lama);
    t.measure({ name: 'heal-model-preferences', ...destination });
    await t.evidence('heal-model-preferences', '.prefs [data-pref-card="ai-models/lama"]');
    await closePrefs(t);
  }

  // Auto Cull: a missing model's Set up link opens this page
  if (!await has(t, '.filmstrip.grid')) await t.driver.keys('g');
  await until(() => has(t, '.filmstrip.grid'), 'grid view');
  await openCulling(t);
  // Quick cull, a new profile's preset, has no Subject or Eye options: General has both
  const generalPreset = '.cull-genre [data-genre="general"]';
  if (await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-checked') !== 'true', generalPreset)) {
    await click(t, generalPreset);
    await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-checked') === 'true', generalPreset), 'General is the preset');
  }
  const link = await until(() => t.driver.observe(() => {
    const b = document.querySelector('.culling-card [data-cull-section="blur"] .cull-radio-setup, .culling-card [data-cull-section="eyes"] .cull-radio-setup');
    return b ? b.closest('[data-cull-section]').dataset.cullSection : null;
  }), 'a model setup link in Auto Cull', 30000).catch(() => null);
  if (!link) {
    // a model's options are disabled until it is known to be installed; with
    // no link either, Auto Cull has not learned whether the models are there
    const seen = await t.driver.observe(() => {
      const sel = id => document.querySelector(`.culling-card select#${id}`);
      const opts = s => s ? [...s.options].map(o => `${o.value}${o.disabled ? '-' : '+'}`).join(' ') : null;
      return { preset: document.querySelector('.cull-genre [aria-checked="true"]')?.dataset.genre ?? null,
        subject: opts(sel('cull-blur-subject')), eyes: opts(sel('cull-eyes-eyes')),
        sections: [...document.querySelectorAll('.culling-card [data-cull-section]')].map(e => e.dataset.cullSection) };
    });
    t.measure({ name: 'cull-no-link', ...seen, packs: Object.fromEntries(Object.entries(cards).map(([k, v]) => [k, v.state])) });
    throw new Blocked('The Subject and Eye state models are installed, so Auto Cull shows no setup link');
  }
  await t.evidence('ai-models-cull-link');
  await click(t, `.culling-card [data-cull-section="${link}"] .cull-radio-setup`);
  await until(() => has(t, page), 'Preferences opens at AI models');
  const shown = await reveal(t, `${page} .ai-head`);
  const general = await t.driver.observe(() => [...document.querySelectorAll('.prefs-tabs button')].find(b => b.textContent.trim() === 'General')?.classList.contains('on'));
  t.measure({ name: 'cull-link', section: link, general, visible: shown.visible });
  assert(general, 'the General tab is the open one');
  assert(shown.visible, 'the AI models card is in view');
  await t.evidence('ai-models-from-cull');
  await closePrefs(t);
}
