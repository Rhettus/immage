// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors

import assert from 'node:assert/strict';
import { click, reveal } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';

const root = '.prefs .cache-rows';
const size = root + ' select.cache-size';
const clear = root + ' button.tool';

export async function sharedCachePrefs(t) {
  const openTab = async name => {
    const tab = await reveal(t, '.prefs-tabs button', name);
    if (!tab.active) await t.driver.point(tab.x, tab.y);
  };
  await click(t, 'button[data-tour="prefs"]');
  await openTab('Performance');
  const read = () => t.driver.observe(selector => {
    const card = document.querySelector(selector);
    const graph = card?.querySelector('.cache-bar');
    if (!graph?.title.includes('Immich originals:')) return null;
    return {
      rows: card.querySelectorAll('.pref-row').length,
      limit: +card.querySelector('select').value,
      summary: card.querySelector('.pref-hint').textContent.trim(),
      breakdown: graph.title.split('\n'),
      segments: [...graph.querySelectorAll('span > span')].filter(el => el.className)
        .map(el => ({ category: el.className, color: getComputedStyle(el).backgroundColor, width: parseFloat(el.style.width) })),
    };
  }, root);
  const initial = await until(read, 'shared cache footprint');
  // the shared row and, since 0.54, AI Denoise's prepared photos below it
  assert.equal(initial.rows, 2);
  assert.equal(initial.limit, 7.5 * 1024 ** 3);
  assert.deepEqual(initial.breakdown, [
    'Standard library thumbnails: 128 MB', 'Edited photo previews: 192 MB',
    'Immage Accelerator thumbnails: 256 MB', 'Immich thumbnails: 320 MB', 'Immich originals: 832 MB',
  ]);
  assert.equal(initial.segments.length, 5);
  assert.equal(new Set(initial.segments.map(segment => segment.color)).size, 5);
  assert.ok(initial.segments.every(segment => segment.width > 0));

  const help = await reveal(t, root + ' .pref-help');
  await t.driver.point(help.x, help.y);
  await until(() => t.driver.observe(() => document.querySelector('[role="tooltip"]')?.textContent.includes('Immich originals: 832 MB')),
    'visible cache breakdown');
  await t.evidence('shared-cache-breakdown');
  // the breakdown tooltip can cover the size menu below it. the clicked help keeps
  // focus, which holds the tip open (PrefsUI.tsx): Escape closes only the tip
  await t.driver.keys('\uE00C');
  await until(async () => !await t.driver.observe(() => !!document.querySelector('[role="tooltip"]')), 'cache breakdown closed');

  const menu = await reveal(t, size);
  await t.driver.point(menu.x, menu.y);
  await t.driver.keys('\uE011', '\uE007');
  await until(async () => (await read())?.limit === 2 * 1024 ** 3, 'selected 2 GB shared limit');

  await click(t, clear);
  const cleared = await until(async () => {
    const current = await read();
    return current?.segments.length === 1 && current;
  }, 'clear retains just the edited original');
  assert.deepEqual(cleared.breakdown, [
    'Standard library thumbnails: 0 MB', 'Edited photo previews: 0 MB',
    'Immage Accelerator thumbnails: 0 MB', 'Immich thumbnails: 0 MB', 'Immich originals: 384 MB',
  ]);
  await t.evidence('shared-cache-cleared');

  await openTab('Immage Accelerator');
  const credit = await until(() => t.driver.observe(() => {
    const credit = [...document.querySelectorAll('.prefs p.pref-hint')].find(el => el.textContent.includes('Frédéric Biron'));
    return credit && { text: credit.textContent, last: credit.parentElement.lastElementChild === credit };
  }), 'Accelerator attribution');
  assert.ok(credit.last);
  assert.match(credit.text, /grew out of morfPhoto.*evolved substantially/);
  await reveal(t, '.prefs p.pref-hint', credit.text);
  await t.evidence('accelerator-attribution-at-bottom');
  await click(t, '.prefs-foot .primary');
}
