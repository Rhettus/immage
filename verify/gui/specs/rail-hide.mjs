// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { click, reveal } from '../support/controls.mjs';
import { waitSetting } from '../support/settings.mjs';
import { until } from '../support/webdriver.mjs';

const RAIL = 'nav.rail';
const RAIL_FILL = 'nav.rail .rail-fill';
const RAIL_MENU = '.context-menu[role="menu"][aria-label="Tool rail"]';
const STORAGE_KEY = 'immage.rail.hidden';
const HIDEABLE = ['people', 'map', 'zones', 'film', 'negative', 'presets', 'print'];

async function readRail(t) {
  return t.driver.observe((hideable) => {
    const rail = document.querySelector('nav.rail');
    if (!rail) return null;
    const shown = hideable.filter((id) => !!rail.querySelector(`button[data-rail-item="${id}"]`));
    const buttons = [...rail.querySelectorAll('button.tool')].map((b) => ({
      railItem: b.dataset.railItem ?? null,
      tour: b.dataset.tour ?? null,
      title: b.getAttribute('title') ?? '',
    }));
    const panelTitle = document.querySelector('aside.right .panel-head h1')?.textContent?.trim() ?? null;
    return { shown, count: buttons.length, buttons, panelTitle };
  }, HIDEABLE);
}

async function readRailMenu(t) {
  return t.driver.observe((sel) => {
    const menu = document.querySelector(sel);
    if (!menu) return null;
    const items = [...menu.querySelectorAll('button[role="menuitem"]')].map((b) => b.textContent.trim());
    const notes = [...menu.querySelectorAll('.people-menu-note')].map((n) => n.textContent.trim());
    return { items, notes };
  }, RAIL_MENU);
}

async function clickMenuItem(t, label) {
  const pos = await t.driver.observe((sel, text) => {
    const menu = document.querySelector(sel);
    const btn = [...(menu?.querySelectorAll('button[role="menuitem"]') ?? [])]
      .find((b) => b.textContent.trim() === text);
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, RAIL_MENU, label);
  assert(pos, `Rail menu item "${label}" not found`);
  await t.driver.point(pos.x, pos.y);
  await until(() => t.driver.observe((sel) => !document.querySelector(sel), RAIL_MENU), `rail menu closes after "${label}"`);
}

async function rightClickEmptyRail(t) {
  const pos = await t.driver.observe((railSel, fillSel) => {
    const rail = document.querySelector(railSel);
    const fill = document.querySelector(fillSel);
    if (!rail || !fill) return null;
    const rr = rail.getBoundingClientRect();
    const fr = fill.getBoundingClientRect();
    if (rr.width < 1 || fr.height < 1) return null;
    return { x: rr.left + rr.width / 2, y: fr.top + fr.height / 2 };
  }, RAIL, RAIL_FILL);
  assert(pos, `Empty rail area not visible for right-click: ${RAIL_FILL}`);
  await t.driver.rightClick(pos.x, pos.y);
}

async function rightClickSelector(t, sel) {
  const pos = await t.driver.observe((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
  assert(pos, `Element not visible for right-click: ${sel}`);
  await t.driver.rightClick(pos.x, pos.y);
}

export async function railHide(t) {
  // Ensure editor view so all rail edit/print panels are active.
  if (await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) {
    await click(t, '.rail .library-toggle');
    await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')), 'editor view');
  }

  // 1. All 7 hideable rail items start visible.
  const initial = await until(() => readRail(t), 'tool rail mounted');
  assert.deepEqual(initial.shown, HIDEABLE, `all optional rail items start visible: ${JSON.stringify(initial.shown)}`);

  // 2. Right-clicking empty rail when nothing is hidden shows the "All optional tools are shown" note.
  await rightClickEmptyRail(t);
  const emptyMenu = await until(() => readRailMenu(t), 'empty-rail menu');
  assert.deepEqual(emptyMenu.items, [], 'no Show items when nothing is hidden');
  assert.deepEqual(emptyMenu.notes, ['All optional tools are shown']);
  await t.driver.keys('\uE00C'); // Escape
  await until(() => t.driver.observe((sel) => !document.querySelector(sel), RAIL_MENU), 'Escape closes rail menu');

  // 3. Right-clicking essential icons (Export, Quick Start Guide, Keyboard Shortcuts, Preferences) does not open the rail menu.
  for (const sel of [
    `${RAIL} button[data-tour="export"]`,
    `${RAIL} button[title="quick start guide"]`,
    `${RAIL} button[title^="keyboard shortcuts"]`,
    `${RAIL} button[data-tour="prefs"]`,
  ]) {
    await rightClickSelector(t, sel);
    const menu = await readRailMenu(t);
    assert.equal(menu, null, `essential icon ${sel} must not open the hide menu`);
  }

  // 4. Open Print, then hide Print via right-click -> switches panel back to Adjustments and persists.
  await reveal(t, `${RAIL} button[data-rail-item="print"]`);
  await click(t, `${RAIL} button[data-rail-item="print"]`);
  await until(async () => (await readRail(t))?.panelTitle === 'Print', 'Print panel opens');
  await rightClickSelector(t, `${RAIL} button[data-rail-item="print"]`);
  const printMenu = await until(() => readRailMenu(t), 'Print right-click menu');
  assert.deepEqual(printMenu.items, ['Hide Print']);
  await clickMenuItem(t, 'Hide Print');
  const afterPrint = await until(async () => {
    const r = await readRail(t);
    return r && !r.shown.includes('print') && r.panelTitle === 'Adjustments' ? r : false;
  }, 'Print hidden and right panel returned to Adjustments');
  assert.equal(afterPrint.shown.includes('print'), false);
  await waitSetting(t, STORAGE_KEY, (v) => v === JSON.stringify(['print']), 'immage.rail.hidden persisted print');

  // 5. Hide Map and People as well.
  await rightClickSelector(t, `${RAIL} button[data-rail-item="map"]`);
  const mapMenu = await until(() => readRailMenu(t), 'Map right-click menu');
  assert.deepEqual(mapMenu.items, ['Hide Map']);
  await clickMenuItem(t, 'Hide Map');

  await rightClickSelector(t, `${RAIL} button[data-rail-item="people"]`);
  const peopleMenu = await until(() => readRailMenu(t), 'People right-click menu');
  assert.deepEqual(peopleMenu.items, ['Hide People']);
  await clickMenuItem(t, 'Hide People');

  await until(async () => {
    const r = await readRail(t);
    return r && !r.shown.includes('people') && !r.shown.includes('map') && !r.shown.includes('print');
  }, 'People, Map, and Print hidden');
  await waitSetting(t, STORAGE_KEY, (v) => v === JSON.stringify(['people', 'map', 'print']), 'immage.rail.hidden persisted people,map,print');
  await t.evidence('rail-hidden');

  // 6. Right-click empty rail -> shows hidden items in rail order + Show all; re-enable Map first.
  await rightClickEmptyRail(t);
  const restoreMenu = await until(() => readRailMenu(t), 'empty-rail restore menu');
  assert.deepEqual(restoreMenu.items, ['Show People', 'Show Map', 'Show Print', 'Show all']);
  await clickMenuItem(t, 'Show Map');
  await until(async () => {
    const r = await readRail(t);
    return r && r.shown.includes('map') && !r.shown.includes('people') && !r.shown.includes('print');
  }, 'Map restored while People and Print stay hidden');
  await waitSetting(t, STORAGE_KEY, (v) => v === JSON.stringify(['people', 'print']), 'immage.rail.hidden updated after Show Map');

  // 7. Right-click empty rail -> Show all restores everything and clears the setting.
  await rightClickEmptyRail(t);
  const restoreAllMenu = await until(() => readRailMenu(t), 'empty-rail Show all menu');
  assert.deepEqual(restoreAllMenu.items, ['Show People', 'Show Print', 'Show all']);
  await clickMenuItem(t, 'Show all');
  const restored = await until(async () => {
    const r = await readRail(t);
    return r && r.shown.length === HIDEABLE.length ? r : false;
  }, 'all optional rail items restored');
  assert.deepEqual(restored.shown, HIDEABLE);
  await waitSetting(t, STORAGE_KEY, (v) => v === null, 'immage.rail.hidden cleared after Show all');
  await t.evidence('rail-restored');
}
