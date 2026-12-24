// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { click } from '../support/controls.mjs';
import { textButton } from '../support/scenario.mjs';
import { inAdvanced, openCard, turnOn, exists, readout } from '../support/cards.mjs';

const lit = t => t.driver.observe(() => [...document.querySelectorAll('.row-action.on')]
  .map(b => `${b.dataset.controlId}:${b.getAttribute('aria-pressed')}`));
const waitLit = (t, ids, label) => until(async () => JSON.stringify(await lit(t)) === JSON.stringify(ids.map(id => `${id}:true`)), label);

async function theme(t, name) {
  await click(t, 'button[data-tour="prefs"]');
  await textButton(t, '.prefs-tabs', 'General');
  const swatch = `[role="group"][aria-label="Theme"] button[aria-label=${JSON.stringify(name)}]`;
  await until(() => exists(t, swatch), `${name} swatch`);
  await click(t, swatch);
  await until(() => t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', swatch), `${name} theme`);
  await click(t, '.prefs-foot button');
  await until(async () => !await exists(t, '.prefs'), 'Preferences closed');
}

export async function modulePickActive(t) {
  await inAdvanced(t, async () => {
    const { sel } = await openCard(t, 'hsl', 'colorharmonizer');
    await turnOn(t, sel);
    const id = 'adv:pick-anchor_hue', button = `${sel} [data-control-id="${id}"]`;
    await until(() => exists(t, `${button}:not(:disabled)`), 'Anchor hue picker');

    // the menu gives way, not its label
    const rule = await t.driver.observe(s => {
      const row = document.querySelector(`${s} [data-control-id="adv:rule"]`), label = row.querySelector('span');
      const range = document.createRange(); range.selectNodeContents(label);
      const right = row.getBoundingClientRect().right, wand = row.querySelector('.row-action').getBoundingClientRect();
      return { lines: new Set([...range.getClientRects()].map(r => Math.round(r.top))).size, inside: wand.right <= right + 1 };
    }, sel);
    t.measure({ name: 'harmony-rule-row', ...rule });
    assert.deepEqual(rule, { lines: 1, inside: true }, 'Harmony rule keeps its label on one line');

    assert.deepEqual(await lit(t), [], 'no picker is lit before a press');
    await click(t, button);
    await waitLit(t, [id], 'the pressed picker is lit');
    assert(await exists(t, 'main.viewer.picking'), 'the photo waits for the pick');
    await t.evidence('pick-active-dark');
    await click(t, button);
    await waitLit(t, [], 'a second press cancels the pick');
    assert.equal(await exists(t, 'main.viewer.picking'), false, 'the photo stops waiting');

    await click(t, button);
    await waitLit(t, [id], 'the picker is lit again');
    await t.driver.keys('\uE00C');
    await waitLit(t, [], 'Escape cancels the pick');

    const before = (await readout(t, sel, 'anchor_hue')).shown;
    await click(t, button);
    await waitLit(t, [id], 'the picker is lit for the pick');
    const viewer = await t.driver.observe(() => {
      const r = document.querySelector('main.viewer').getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await t.driver.point(viewer.x - 40, viewer.y - 30);
    await waitLit(t, [], 'the pick puts the light out');
    await until(async () => (await readout(t, sel, 'anchor_hue')).shown !== before, 'Anchor hue takes the picked color');

    try {
      await theme(t, 'Light');
      await until(() => exists(t, `${button}:not(:disabled)`), 'Anchor hue picker in the light theme');
      await click(t, button);
      await waitLit(t, [id], 'the picker is lit in the light theme');
      const look = await t.driver.observe(s => {
        const css = q => { const c = getComputedStyle(document.querySelector(q)); return { color: c.color, background: c.backgroundColor }; };
        return { scheme: document.documentElement.style.colorScheme, on: css(s), idle: css('.row-action:not(.on):not(:disabled)') };
      }, button);
      t.measure({ name: 'light-theme', ...look });
      assert.equal(look.scheme, 'light', 'the light theme is applied');
      assert.notEqual(look.on.color, look.on.background, 'the lit icon shows on its background');
      await t.evidence('pick-active-light');
      await click(t, button);
      await waitLit(t, [], 'the light theme pick is cancelled');
      const balance = await openCard(t, 'colorgrading', 'colorbalance');
      await turnOn(t, balance.sel);
      await until(() => exists(t, `${balance.sel} .row-action:not(:disabled)`), 'Color balance pickers');
      await t.evidence('color-balance-light');
    } finally {
      await theme(t, 'Dark');
    }
  });
}
