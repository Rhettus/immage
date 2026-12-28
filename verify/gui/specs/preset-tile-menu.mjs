// SPDX-License-Identifier: GPL-3.0-or-later
// Presets tool: a tile's ... menu opens inside the Presets panel (Presets.tsx
// keepMenuInside). Needs user presets or user looks to have a menu: when the
// panel has fewer than four tiles with one, the case creates "GUI Menu n"
// presets through the panel's New preset button and deletes them at the end.
// It opens the menu of a tile in the column at the panel's start edge, then of
// one in the other edge column, and checks the menu and its buttons lie inside the
// panel and the window; the same for a look tile when the library has one.
import assert from 'node:assert/strict';
import { click, openTool, reveal } from '../support/controls.mjs';
import { textButton, Blocked } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';

const panel = '.presets-panel';
const NAMES = [1, 2, 3, 4].map(n => `GUI Menu ${n}`);
const has = (t, s) => t.driver.observe(s => !!document.querySelector(s), s);
const tileOf = name => `${panel} .tile[title=${JSON.stringify(name)}]`;

// the tiles that have a menu button, where they are and whether they are a look (its button says only "export")
const menuTiles = t => t.driver.observe(p => [...document.querySelectorAll(`${p} .tile`)].filter(e => e.querySelector('.more')).map(e => {
  const r = e.getBoundingClientRect();
  return { title: e.title, left: Math.round(r.left), right: Math.round(r.right), look: /^export/.test(e.querySelector('.more').title) };
}), panel);

async function createPreset(t, name) {
  await click(t, `${panel} .preset-tools button.tool`);
  await until(() => has(t, '.modal.new-preset'), 'the new preset dialog');
  await click(t, '.modal.new-preset input.field');
  await t.driver.keys(...name);
  await textButton(t, '.modal.new-preset .modal-foot', 'Create');
  await until(async () => !await has(t, '.modal.new-preset'), 'the new preset dialog closed');
  await until(() => has(t, tileOf(name)), `the ${name} tile`);
}

// hover a tile, open its menu, and measure it against the panel and the window
async function menuInside(t, tile, label) {
  const target = await reveal(t, tileOf(tile.title));
  await t.driver.move(target.x, target.y);
  const more = `${tileOf(tile.title)} .more`;
  await until(() => t.driver.observe(s => document.querySelector(s) && getComputedStyle(document.querySelector(s)).visibility === 'visible', more), `${label}: the menu button shows on hover`);
  await click(t, more);
  const menu = `${tileOf(tile.title)} .tile-menu`;
  await until(() => has(t, menu), `${label}: the tile menu opens`);
  await pause(300);
  const m = await t.driver.observe((s, p) => {
    const e = document.querySelector(s), host = document.querySelector(p).getBoundingClientRect(), r = e.getBoundingClientRect();
    const buttons = [...e.querySelectorAll('button')].map(b => b.getBoundingClientRect());
    const inside = x => x.left >= host.left - 1 && x.right <= host.right + 1 && x.left >= 0 && x.right <= innerWidth && x.top >= 0 && x.bottom <= innerHeight;
    return { menu: { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) },
      panel: { left: Math.round(host.left), right: Math.round(host.right) }, window: { width: innerWidth, height: innerHeight },
      inside: inside(r), buttons: buttons.length, buttonsInside: buttons.every(inside), width: Math.round(r.width) };
  }, menu, panel);
  t.measure({ name: label, tile: tile.title, ...m });
  assert(m.width >= 100 && m.buttons >= 1, `${label}: the menu has its buttons ${JSON.stringify(m)}`);
  assert(m.inside, `${label}: the menu is inside the panel and the window ${JSON.stringify(m)}`);
  assert(m.buttonsInside, `${label}: every menu button is inside ${JSON.stringify(m)}`);
  await t.evidence(label);
  return { menu, more };
}

// hover a tile until its ... button shows: WebKitWebDriver occasionally drops
// a pointer move, and the hover state can go stale across the reflow that
// follows a deletion, so park the pointer off the tile first (a same-spot move
// fires no enter event) and move back onto it, retrying a few times
async function hoverMore(t, name) {
  const more = `${tileOf(name)} .more`;
  const shown = () => t.driver.observe(s => document.querySelector(s) && getComputedStyle(document.querySelector(s)).visibility === 'visible', more);
  for (let attempt = 0; attempt < 5; attempt++) {
    const target = await reveal(t, tileOf(name));
    await t.driver.move(4, 4);
    await t.driver.move(target.x, target.y);
    if (await until(shown, 'menu button', 2000).catch(() => false)) return;
  }
  await until(shown, 'menu button', 5000);
}

export async function presetTileMenu(t) {
  if (t.fixture.raw) throw new Blocked('preset-tile-menu uses the isolated JPEG fixture');
  // #132: the Presets tool shows only Looks; Editing Presets' Manage presets
  // opens it with the user presets and the New preset button
  await click(t, '[data-panel="editing-presets"] button[aria-label="Manage presets…"]');
  await until(() => has(t, `${panel} .preset-tools button.tool`), 'the Presets panel with its preset tools');
  const made = [];
  let failed = null;
  for (const name of NAMES) {
    if ((await menuTiles(t)).filter(x => !x.look).length >= 4) break;
    await createPreset(t, name);
    made.push(name);
  }
  try {
    const tiles = (await menuTiles(t)).filter(x => !x.look);
    assert(tiles.length >= 2, `the panel has presets with a menu: ${JSON.stringify(tiles)}`);
    const lefts = [...new Set(tiles.map(x => x.left))].sort((a, b) => a - b);
    t.measure({ name: 'columns', lefts, tiles: tiles.length });
    const picks = [{ tile: tiles.find(x => x.left === lefts[0]), label: 'preset-menu-first-column' }];
    if (lefts.length > 1) picks.push({ tile: tiles.find(x => x.left === lefts.at(-1)), label: 'preset-menu-last-column' });
    const looks = (await menuTiles(t)).filter(x => x.look);
    if (looks.length) picks.push({ tile: looks.reduce((a, b) => b.left < a.left ? b : a), label: 'look-menu-first-column' });
    for (const { tile, label } of picks) {
      const { more, menu } = await menuInside(t, tile, label);
      await click(t, more);
      await until(async () => !await has(t, menu), `${label}: the menu closes`);
    }
  } catch (e) {
    failed = e;
    throw e;
  } finally {
    // a cleanup that fails after a failed check must not replace its error
    try {
      // leave the user presets as found: delete the ones this case made, with the menu's two-step Delete
      for (const name of made) {
        if (!await has(t, tileOf(name))) continue;
        await hoverMore(t, name);
        await click(t, `${tileOf(name)} .more`);
        await textButton(t, `${tileOf(name)} .tile-menu`, 'Delete');
        await textButton(t, `${tileOf(name)} .tile-menu`, 'Delete: are you sure?');
        await until(async () => !await has(t, tileOf(name)), `${name} deleted`);
      }
    } catch (e) {
      if (!failed) throw e;
    }
  }
}
