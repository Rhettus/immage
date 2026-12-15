// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click, openTool, reveal, undoRedo } from '../support/controls.mjs';
import { textButton, Blocked } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const left = '[data-panel="editing-presets"]';
const grid = '.filmstrip.grid';
const cell = name => `${grid} .thumb[title=${JSON.stringify(name)}]`;
const targets = ['batch-target-1.jpg', 'batch-target-2.jpg'];
const source = 'GUI Lens 50mm';
const name = 'GUI Lens metadata preset';
const has = (t, selector) => t.driver.observe(sel => !!document.querySelector(sel), selector);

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
