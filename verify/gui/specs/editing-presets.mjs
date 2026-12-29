// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, openTool, reveal, undoRedo } from '../support/controls.mjs';
import { textButton, Blocked } from '../support/scenario.mjs';
import { waitSetting } from '../support/settings.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const left = '[data-panel="editing-presets"]';
const grid = '.filmstrip.grid';
const cell = name => `${grid} .thumb[title=${JSON.stringify(name)}]`;
const stripCell = name => `.filmstrip .thumb[title=${JSON.stringify(name)}]`;
const targets = ['batch-target-1.jpg', 'batch-target-2.jpg'];
const source = 'GUI Lens 50mm';
const name = 'GUI Lens metadata preset';
const has = (t, selector) => t.driver.observe(sel => !!document.querySelector(sel), selector);

// the hover preview canvas (App.tsx hoverCanvas): shown when a preset row is
// hovered and the render came back; "off" (opacity 0) or zero-width when not
const hoverShown = t => t.driver.observe(() => {
  const c = document.querySelector('canvas.hover-preview');
  return !!c && !c.classList.contains('off') && c.width > 0;
});
const hoverCleared = async t => !(await hoverShown(t));

// move the pointer onto a row and wait for the preview (250 ms delay in
// showHover, then the engine render); or assert none comes for a no-preview row
async function hoverRow(t, rowSelector, expectPreview) {
  // park the pointer off the rows first: after Escape/wheel/leave clears the
  // preview the pointer still rests on the row, and moving to the same
  // coordinates fires no enter event, so the app never re-arms the preview
  await t.driver.move(4, 4);
  const row = await reveal(t, rowSelector);
  await t.driver.move(row.x, row.y);
  if (expectPreview) {
    await until(() => hoverShown(t), `hover preview shown for ${rowSelector}`, 10000);
  } else {
    // no preview: wait past the 250 ms delay plus render time, then assert
    await pause(1500);
    assert(await hoverCleared(t), `no hover preview for ${rowSelector}`);
  }
  return row;
}

export async function editingPresets(t) {
  if (t.fixture.raw) throw new Blocked('editing-presets uses the isolated JPEG fixture');
  await settledPhoto(t);
  if (!await has(t, `${left} .editing-presets-body`)) await click(t, `${left} .panel-title-label`);
  const builtins = `${left} .editing-presets-group[data-group="darktable"]`;
  const heading = `${builtins} > .group-heading > button`;
  // the search field is always there: wait for the catalog's darktable group itself
  await until(() => has(t, heading), 'installed preset catalog');
  assert(await has(t, `${heading}[aria-expanded="false"]`), 'darktable presets start collapsed');
  await click(t, heading);
  const catalog = await t.driver.observe(sel => [...document.querySelectorAll(sel)].map(row =>
    row.querySelector('.name')?.textContent), `${builtins} .editing-preset-row`);
  assert(catalog.length > 3, `expected installed module presets, got ${catalog.length}`);
  await click(t, heading);
  const query = `${left} .editing-presets-search`;
  await click(t, query);
  await t.driver.keys(...catalog[0]);
  await until(() => has(t, `${builtins} .editing-preset-row`), 'search reveals matching darktable presets');
  await t.driver.chord('\uE009', 'a');  // keys() presses one key at a time: Ctrl+A needs a chord
  await t.driver.keys('\uE003');
  await until(() => has(t, `${heading}[aria-expanded="false"]`), 'clearing search restores the collapsed group');
  await t.evidence('editing-presets-catalog');

  // --- Editing Presets row hover preview (c625e809) ---
  // The Immage group (builtin editing presets, no lens or module presets)
  // previews on the open photo after the 250 ms hover delay; the cleanup paths
  // (pointer leave, Escape, wheel, card close, photo switch) clear it; rows
  // with lens or module presets and darktable module presets show no preview.
  const immageGroup = `${left} .editing-presets-group[data-group="immage"]`;
  const immageRows = await t.driver.observe(sel => [...document.querySelectorAll(sel)].map(row =>
    row.querySelector('.name')?.textContent), `${immageGroup} .editing-preset-row`);
  if (immageRows.length > 0) {
    const immageRow = `${immageGroup} .editing-preset-row`;
    // hover shows the preview after the delay
    await hoverRow(t, immageRow, true);
    await t.evidence('editing-presets-hover-shown');
    // pointer leave clears it: move onto the panel title, off the rows
    const title = await reveal(t, `${left} .panel-title-label`);
    await t.driver.move(title.x, title.y);
    await until(() => hoverCleared(t), 'pointer leave clears the hover preview', 5000);
    // Escape clears it
    await hoverRow(t, immageRow, true);
    await t.driver.keys('\uE00C');
    await until(() => hoverCleared(t), 'Escape clears the hover preview', 5000);
    // wheel over the body clears it
    await hoverRow(t, immageRow, true);
    const body = await reveal(t, `${left} .editing-presets-body`);
    await t.driver.wheel(body.x, body.y, 120);
    await until(() => hoverCleared(t), 'wheel clears the hover preview', 5000);
    // closing the card clears it
    await hoverRow(t, immageRow, true);
    await click(t, `${left} .panel-title-label`);
    await until(() => hoverCleared(t), 'closing the card clears the hover preview', 5000);
    await until(async () => !await has(t, `${left} .editing-presets-body`), 'the card folded');
    await click(t, `${left} .panel-title-label`);
    await until(() => has(t, `${left} .editing-presets-body`), 'the card open again');
    // photo switch clears it: hover, then open another photo from the filmstrip
    await hoverRow(t, immageRow, true);
    await click(t, stripCell(targets[0]));
    await settledPhoto(t);
    await until(() => hoverCleared(t), 'switching photo clears the hover preview', 5000);
    // back to the fixture photo for the rest of the case
    await click(t, stripCell(t.fixture.file));
    await settledPhoto(t);
    // ensure the card is still open after the photo switch
    if (!await has(t, `${left} .editing-presets-body`)) await click(t, `${left} .panel-title-label`);
    await until(() => has(t, `${left} .editing-presets-body`), 'the card open after photo switch');
    t.measure({ name: 'hover-preview-cleanup', immageRows: immageRows.length });
  } else {
    t.measure({ name: 'hover-preview-skipped', reason: 'no Immage builtin preset rows' });
  }

  // darktable module presets (source "module") show no preview on hover
  await click(t, heading);
  await until(() => has(t, `${builtins} .editing-preset-row`), 'darktable group open for hover check');
  const dtRow = `${builtins} .editing-preset-row`;
  await hoverRow(t, dtRow, false);
  await click(t, heading);
  await until(() => has(t, `${heading}[aria-expanded="false"]`), 'darktable group collapsed again');

  // a click applies a built-in preset to the open photo; one Undo takes it back
  const vivid = `${immageGroup} .editing-preset-row[data-preset="Vivid"]`;
  const plain = await settledPhoto(t);
  await click(t, vivid);
  await settledPhoto(t, p => p.hash !== plain.hash);
  assert.equal(await has(t, '.editing-presets-dialog[open]'), false, 'no review for a preset without metadata');
  assert.equal(await has(t, `${left} .editing-presets-apply`), false, 'no apply button in Edit');
  // a second click keeps Amount working from the edit before the preset
  await click(t, vivid);
  const amount = `${left} .editing-presets-amount input[type="range"]`;
  await click(t, amount);
  await t.driver.keys('\uE011');
  await settledPhoto(t, p => p.hash === plain.hash);
  await click(t, amount, 2);
  await settledPhoto(t, p => p.hash !== plain.hash);
  await t.evidence('editing-presets-click-applied');
  await undoRedo(t, 'undo');
  await settledPhoto(t, p => p.hash === plain.hash);

  // --- Favorites (star) and drag-to-reorder ---
  const favGroup = `${left} .editing-presets-group[data-group="favorites"]`;
  const groupNames = groupSel => t.driver.observe(sel =>
    [...document.querySelectorAll(sel)].map(row => row.querySelector('.name')?.textContent),
    `${groupSel} .editing-preset-row`);
  const starIn = (groupSel, presetName) =>
    `${groupSel} .editing-preset-item:has(.editing-preset-row[data-preset=${JSON.stringify(presetName)}]) .editing-preset-star`;
  const rowIn = (groupSel, presetName) =>
    `${groupSel} .editing-preset-row[data-preset=${JSON.stringify(presetName)}]`;

  assert.equal(await has(t, favGroup), false, 'Favorites group is hidden until a preset is starred');
  await click(t, starIn(immageGroup, 'Moody'));
  await until(() => has(t, favGroup), 'starring a preset reveals the Favorites group');
  await click(t, starIn(immageGroup, 'Vivid'));
  await until(async () => (await groupNames(favGroup)).length === 2, 'second favorite added');
  assert.deepEqual(await groupNames(favGroup), ['Moody', 'Vivid'], 'Favorites keeps starred order');
  assert.equal(await has(t, `${starIn(favGroup, 'Moody')}[aria-pressed="true"]`), true, 'favorite star is pressed in Favorites');
  assert.equal(await has(t, `${starIn(immageGroup, 'Moody')}[aria-pressed="true"]`), true, 'favorite star is pressed in original group');
  await t.evidence('editing-presets-favorites');

  // drag Vivid above Moody inside Favorites; dragging must not apply the preset
  const dragPreset = async (groupSel, fromName, toName, fraction) => {
    const from = await reveal(t, rowIn(groupSel, fromName));
    const to = await reveal(t, rowIn(groupSel, toName));
    await t.driver.drag({ x: from.x, y: from.y }, { x: to.x, y: to.y + to.bounds.height * fraction });
  };
  await dragPreset(favGroup, 'Vivid', 'Moody', -0.25);
  await until(async () => JSON.stringify(await groupNames(favGroup)) === JSON.stringify(['Vivid', 'Moody']),
    'dragging Vivid above Moody reorders Favorites');
  await pause(300);
  await settledPhoto(t, p => p.hash === plain.hash);
  await waitSetting(t, 'immage.editingPresets.favorites',
    v => JSON.stringify(JSON.parse(v ?? '[]')) === JSON.stringify(['builtin:Vivid', 'builtin:Moody']),
    'reordered favorites saved to settings.json');
  await t.evidence('editing-presets-favorites-reordered');

  // drag Vivid back below Moody
  await dragPreset(favGroup, 'Vivid', 'Moody', 0.25);
  await until(async () => JSON.stringify(await groupNames(favGroup)) === JSON.stringify(['Moody', 'Vivid']),
    'dragging Vivid below Moody restores Favorites order');

  // drag inside the Immage group and verify custom order persists to settings.json
  const immageBefore = await groupNames(immageGroup);
  if (immageBefore.length >= 2) {
    const [first, second] = immageBefore;
    await dragPreset(immageGroup, second, first, -0.25);
    await until(async () => (await groupNames(immageGroup))[0] === second,
      'dragging reorders presets within the Immage group');
    await waitSetting(t, 'immage.editingPresets.order', v => {
      const parsed = JSON.parse(v ?? '{}');
      return Array.isArray(parsed.immage) && parsed.immage[0] === `builtin:${second}`;
    }, 'custom group order saved to settings.json');
    // restore alphabetical order
    await dragPreset(immageGroup, second, first, 0.25);
    await until(async () => (await groupNames(immageGroup))[0] === first,
      'dragging restores original Immage group order');
  }

  // unstarring removes from Favorites and hides the section when empty
  await click(t, starIn(favGroup, 'Moody'));
  await until(async () => JSON.stringify(await groupNames(favGroup)) === JSON.stringify(['Vivid']),
    'unstarring removes Moody from Favorites');
  assert.equal(await has(t, `${starIn(immageGroup, 'Moody')}[aria-pressed="false"]`), true,
    'Moody star resets in original group');
  await click(t, starIn(favGroup, 'Vivid'));
  await until(async () => !await has(t, favGroup), 'Favorites group hides when last favorite is unstarred');
  await waitSetting(t, 'immage.editingPresets.favorites',
    v => JSON.stringify(JSON.parse(v ?? '[]')) === '[]',
    'cleared favorites saved to settings.json');

  await click(t, `${left} .panel-title .panel-action[aria-label="New preset…"]`);
  const dialog = '.modal-backdrop .modal.new-preset';
  await until(() => has(t, dialog), 'new editing preset dialog');
  await click(t, `${dialog} .field:not([list])`);
  await t.driver.keys(...name);
  await click(t, `${dialog} .preset-metadata-toggle`);
  const lens = `${dialog} .preset-metadata-row:has(input[aria-label="Lens"])`;
  await click(t, `${lens} input[type="checkbox"]`);
  await click(t, `${lens} input.field`);
  await t.driver.keys(...source);
  await textButton(t, `${dialog} .modal-foot`, 'Create');
  await until(async () => !await has(t, dialog), 'preset saved');

  // a user preset with a lens name shows no hover preview (c625e809: a preset
  // that needs lens or module choices is not shown half done)
  const userGroup = `${left} .editing-presets-group[data-group="user"]`;
  const lensRow = `${userGroup} .editing-preset-row[title=${JSON.stringify(name)}]`;
  if (await has(t, lensRow)) {
    await hoverRow(t, lensRow, false);
    t.measure({ name: 'hover-preview-lens-row', noPreview: true });
  }

  await t.driver.keys('g');
  await until(() => has(t, grid), 'Library grid');
  for (const photo of targets) await until(() => has(t, cell(photo)), `${photo} in grid`);
  await click(t, cell(targets[0]));
  const second = await reveal(t, cell(targets[1]));
  const modifier = await t.driver.observe(() => /Mac/.test(navigator.userAgent) ? '\uE03D' : '\uE009');
  await t.driver.modifiedPoint(modifier, second.x, second.y);
  const selected = await t.driver.observe(sel =>
    [...document.querySelectorAll(sel)].map(tile => tile.title).sort(), `${grid} .thumb.selected`);
  assert.deepEqual(selected, targets, 'two copied photos selected');
  await click(t, `${left} .editing-preset-row[title=${JSON.stringify(name)}]`);
  await textButton(t, left, 'Review and apply…');
  const review = '.editing-presets-dialog[open]';
  await until(() => has(t, review), 'preset review');
  assert.match(await t.driver.observe(sel => document.querySelector(sel).textContent, review), /2 photos/);
  assert.equal(await t.driver.observe(sel => document.querySelector(sel).disabled, `${review} .btn.primary`), true);
  await click(t, `${review} input[type="checkbox"]:first-child`);
  await textButton(t, `${review} .modal-foot`, 'Apply preset');
  const lensSidecars = async () => (await t.sidecarsNamed()).filter(sidecar => sidecar.text.includes(source));
  await until(async () => (await lensSidecars()).length === 2
    && !await has(t, '[data-batch-paste="busy"]'), 'Lens metadata saved on two photos', 120000);
  assert.deepEqual((await lensSidecars()).map(sidecar => sidecar.file).sort(), targets.map(photo => `${photo}.xmp`));
  await t.evidence('editing-presets-lens-batch-applied');

  await undoRedo(t, 'undo');
  await until(async () => (await lensSidecars()).length === 0
    && !await has(t, '[data-batch-paste="busy"]'), 'batch Lens metadata undone', 120000);
  await t.evidence('editing-presets-lens-batch-undone');

  // leave the editor on the fixture photo alone, as the case found it: the
  // next case would otherwise start in the grid with two photos selected
  await click(t, cell(t.fixture.file));
  await openTool(t, 'adjust');
  await settledPhoto(t);
}
