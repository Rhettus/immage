// SPDX-License-Identifier: GPL-3.0-or-later
// The People view (PeopleView.tsx) on real faces: turned on for the open folder, the panel on the right gone, a name
// typed into a tile and Tab to the next, a click that only selects, rename and Hide from the right-click menu, Unhide,
// a merge through the picker, a person's page, Undo, and back to the grid. Fixtures (run.mjs, peopleFixtures): copies
// of a local face test set, six people of six photos each, and the Faces model staged into the profile: nothing is
// downloaded. Right-clicks are in here, so the case runs alone (webdriver.mjs, rightClick).
import assert from 'node:assert/strict';
import { access, copyFile, cp, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import en from '../../../app/src/locales/en.json' with { type: 'json' };
import { click, reveal } from '../support/controls.mjs';
import { Blocked } from '../support/scenario.mjs';
import { pause, until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const REVISION = '47534e27c9851bb1128ccc0102f1145e27f23f98';
const WHO = ['Colin_Powell', 'Serena_Williams', 'Hans_Blix', 'Jennifer_Capriati', 'Gloria_Macapagal_Arroyo', 'George_HW_Bush'];
export const PER_PERSON = 6;

export async function peopleFixtures(root, fixtures, models) {
  const bench = join(root, 'build/face-bench');
  try { await access(join(bench, 'pack/models')); await access(join(bench, 'lfw/lfw', WHO[0])); }
  catch { throw new Blocked('people-view needs the Faces model and the LFW photos in build/face-bench (pack/, lfw/lfw/)'); }
  await mkdir(join(models, 'faces', REVISION), { recursive: true });
  await cp(join(bench, 'pack'), join(models, 'faces', REVISION), { recursive: true, dereference: true });
  for (const [i, name] of WHO.entries()) {
    const files = (await readdir(join(bench, 'lfw/lfw', name))).sort().slice(0, PER_PERSON);
    for (const [k, file] of files.entries()) await copyFile(join(bench, 'lfw/lfw', name, file), join(fixtures, `person-${i + 1}-${k + 1}.jpg`));
  }
  return { people: WHO.length, photosEach: PER_PERSON };
}

const ESC = '\uE00C', ENTER = '\uE007', TAB = '\uE004', SHIFT = '\uE008', CTRL = '\uE009';
const has = (t, s) => t.driver.observe(s => !!document.querySelector(s), s);
const tiles = t => t.driver.observe(() => [...document.querySelectorAll('.ptile')].map(x => ({ id: x.id, kind: x.dataset.kind,
  name: x.querySelector('.pname')?.textContent ?? '', sub: x.querySelector('.psub')?.textContent ?? '', selected: x.getAttribute('aria-selected') === 'true' })));
const named = async t => (await tiles(t)).filter(x => x.kind === 'person').map(x => x.name).sort();
const groups = async t => (await tiles(t)).filter(x => x.kind === 'group');
const css = id => `[id="${id}"]`;
const byName = async (t, name) => { const x = (await tiles(t)).find(y => y.name === name); assert(x, `a tile named ${name}`); return css(x.id); };
const type = (t, text) => t.driver.keys(...text);
const undoText = t => t.driver.observe(() => document.querySelector('.people-undo-text')?.textContent ?? '');
const section = (t, n) => click(t, `.people-tabs [role=tab]:nth-of-type(${n})`);
const menuNames = t => t.driver.observe(() => [...document.querySelectorAll('.people-menu .name')].map(x => x.textContent));
async function menu(t, tile, item) {
  const c = await reveal(t, `${tile} .pcrop`);
  await t.driver.rightClick(c.x, c.y);
  await until(() => has(t, '.people-menu'), 'the tile\'s menu');
  if (!item) return menuNames(t);
  const at = await t.driver.observe(name => { const b = [...document.querySelectorAll('.people-menu button')].find(x => x.querySelector('.name')?.textContent === name); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, item);
  assert(at, `the menu offers ${item}`);
  await t.driver.point(at.x, at.y);
  await until(async () => !await has(t, '.people-menu'), 'the menu closed');
}
// nothing leaves the view, tiles do not overlap, and no name field or button is cut
async function fits(t, name) {
  const out = await t.driver.observe(() => {
    const v = document.querySelector('.people-view').getBoundingClientRect(), bad = [];
    const bar = document.querySelector('.people-bar');
    if (bar.scrollWidth > bar.clientWidth + 1) bad.push('the toolbar overflows');
    for (const b of document.querySelectorAll('.people-view button')) {
      const r = b.getBoundingClientRect();
      if (r.width && !b.closest('.people-scroll') && (r.left < v.left - 1 || r.right > v.right + 1)) bad.push(`outside: ${b.textContent}`);
      if (r.width && !b.matches('.pname, .person-name button') && b.scrollWidth > b.clientWidth + 1) bad.push(`cut: ${b.textContent}`);
    }
    const t = [...document.querySelectorAll('.ptile')].map(x => x.getBoundingClientRect());
    for (let i = 1; i < t.length; i++) if (Math.abs(t[i].top - t[i - 1].top) < 2 && t[i].left < t[i - 1].right - 1) bad.push(`tiles ${i - 1} and ${i} overlap`);
    return bad;
  });
  assert.deepEqual(out, [], name);
}

export async function peopleView(t) {
  await settledPhoto(t);
  const right = () => t.driver.observe(() => { const s = document.querySelector('.slot.right-slot'); return !!s && !s.classList.contains('closed'); });
  await t.driver.keys('g');
  await pause(600);
  const rightInGrid = await right();
  await t.driver.chord(SHIFT, 'p');
  await until(() => has(t, '.people-consent'), 'the People card');
  assert.equal(await right(), false, 'no panel on the right in People');
  await t.evidence('consent');

  // on: the open folder is the default; nothing starts before the box is ticked
  assert.equal(await t.driver.observe(() => document.querySelector('.people-consent .people-btn.big').disabled), true, 'Turn on waits for the box');
  await click(t, '.people-consent label.check input');
  await until(() => t.driver.observe(() => !document.querySelector('.people-consent .people-btn.big')?.disabled), 'Turn on People enabled');
  await click(t, '.people-consent .people-btn.big');
  await until(async () => (await groups(t)).filter(g => parseInt(g.sub) >= 3).length >= 4, 'the scan finds the people', 180000);
  // the scan's line leaves when it is done
  await until(() => t.driver.observe(() => !/\d+ of \d+/.test(document.querySelector('.people-strip-text')?.textContent ?? '')), 'the scan ended', 180000);
  await pause(3000);
  t.measure({ name: 'found', tiles: await tiles(t) });
  await fits(t, 'after the scan');
  // every face in view is drawn (on a canvas; the screenshot shows whether the window painted it)
  await until(() => t.driver.observe(() => document.querySelectorAll('.ptile').length > 0 && document.querySelectorAll('.ptile .pph').length === 0
    && [...document.querySelectorAll('.ptile .pcrop canvas')].every(c => 'drawn' in c.dataset)), 'every face drawn', 30000);
  assert.equal(await has(t, '.people-inspector, .people-rail'), false, 'no inspector and no rail');
  await t.evidence('found');

  // a click selects and opens nothing; Escape clears
  let g = await groups(t);
  await click(t, `${css(g[0].id)} .pcrop`);
  await until(() => has(t, '.people-selbar'), 'the selection bar');
  assert.deepEqual((await tiles(t)).filter(x => x.selected).map(x => x.id), [g[0].id]);
  assert.equal(await has(t, '.person-head'), false, 'a click does not open');
  await t.evidence('selected');
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.people-selbar'), 'nothing selected');

  // a name typed into the tile; Tab names and goes to the next
  await click(t, `${css(g[0].id)} [data-edit]`);
  await until(() => has(t, '.people-inline input'), 'the name field');
  await type(t, 'Anna');
  await t.evidence('naming');
  await t.driver.keys(TAB);
  await until(async () => (await named(t)).includes('Anna') && await has(t, '.people-inline input'), 'Anna named, and the field on the next');
  await type(t, 'Ben');
  await t.driver.keys(ENTER);
  await until(async () => (await named(t)).join() === 'Anna,Ben' && !await has(t, '.people-inline'), 'Ben named');
  assert.match(await undoText(t), /Ben|Named/);
  await fits(t, 'after naming');
  await t.evidence('named');

  // Escape right after a group opened, with no click in between: back to People, not out of it
  g = await groups(t);
  await click(t, `${css(g[0].id)} .pcrop`, 2);
  await until(() => t.driver.observe(() => document.querySelector('.people-crumb')?.hidden === false), 'the group\'s faces');
  await pause(500);
  await t.evidence('group');
  await t.driver.keys(ESC);
  await until(() => t.driver.observe(() => document.querySelector('.people-crumb')?.hidden === true), 'back from the group');
  assert.equal(await has(t, '.people-view'), true, 'Escape left the group and not People');

  // the same new name for two groups in a row, as fast as it can be typed: one person, and Undo takes back both
  g = await groups(t);
  const before = g.length;
  await click(t, `${css(g[0].id)} [data-edit]`);
  await until(() => has(t, '.people-inline input'), 'the name field');
  await t.driver.keys(...'Dad', TAB, ...'Dad', ENTER);
  await until(async () => (await named(t)).join() === 'Anna,Ben,Dad' && (await groups(t)).length === before - 2, 'one Dad with both groups');
  assert.equal(await has(t, '.people-error'), false, 'nothing was refused');
  await t.driver.chord(CTRL, 'z');
  await until(async () => (await named(t)).join() === 'Anna,Ben' && (await groups(t)).length === before, 'both groups are back');

  // a name saved by clicking the next tile's name: that field opens on the tile that was clicked
  g = await groups(t);
  await click(t, `${css(g[0].id)} [data-edit]`);
  await until(() => has(t, '.people-inline input'), 'the name field');
  await type(t, 'Cleo');
  await click(t, `${css(g[1].id)} [data-edit]`);
  await until(async () => (await named(t)).includes('Cleo') && await has(t, '.people-inline input'), 'Cleo named, and the field on the tile clicked');
  await pause(600);
  assert.deepEqual((await tiles(t)).filter(x => x.selected).map(x => x.id), [g[1].id], 'the tile clicked is the one selected');
  await t.driver.keys(ESC);
  await t.driver.chord(CTRL, 'z');
  await until(async () => (await named(t)).join() === 'Anna,Ben' && (await groups(t)).length === before, 'Cleo undone');
  if (await has(t, '.people-selbar')) await t.driver.keys(ESC);

  // rename: a click on the name
  await click(t, `${await byName(t, 'Ben')} [data-edit]`);
  await until(() => has(t, '.ptile .pname-input'), 'the name in its field');
  await t.driver.chord(CTRL, 'a');
  await type(t, 'Benno');
  await t.driver.keys(ENTER);
  await until(async () => (await named(t)).join() === 'Anna,Benno', 'renamed');

  // the menu: Hide, then Unhide in Hidden
  assert.deepEqual(await menu(t, await byName(t, 'Benno')), ['menu.open', 'page.openGrid', 'act.rename', 'act.cover', 'act.mergeWith', 'act.ignore'].map(k => en[`people.${k}`]));
  await t.evidence('menu');
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.people-menu'), 'the menu closed');
  await menu(t, await byName(t, 'Benno'), en['people.act.ignore']);
  await until(async () => (await named(t)).join() === 'Anna', 'Benno hidden');
  await section(t, 3);
  await until(async () => (await tiles(t)).some(x => x.name === 'Benno'), 'Benno in Hidden');
  await t.evidence('hidden');
  await menu(t, await byName(t, 'Benno'), en['people.act.restore']);
  await until(async () => !(await tiles(t)).some(x => x.name === 'Benno'), 'Benno left Hidden');
  await section(t, 1);
  await until(async () => (await named(t)).join() === 'Anna,Benno', 'Benno is back');

  // Merge with...: a group goes to a person through the picker, and Ctrl+Z takes it back
  g = await groups(t);
  const count = g.length;
  await menu(t, css(g[0].id), en['people.act.mergeWith']);
  await until(() => has(t, '.people-pick'), 'the picker');
  await until(() => t.driver.observe(() => [...document.querySelectorAll('.people-pick canvas[data-drawn]')].length >= 2), 'the picker\'s faces');
  await t.evidence('picker');
  await type(t, 'Anna');
  await until(() => t.driver.observe(() => document.querySelectorAll('.people-pick button').length === 1), 'Anna alone in the picker');
  await click(t, '.people-pick button');
  await until(async () => (await groups(t)).length === count - 1, 'the group joined Anna');
  await t.driver.chord(CTRL, 'z');
  await until(async () => (await groups(t)).length === count, 'Ctrl+Z took the merge back');

  // a person's page: photos, faces, and back
  await click(t, `${await byName(t, 'Anna')} .pcrop`, 2);
  await until(() => has(t, '.person-head'), 'Anna\'s page');
  await until(() => t.driver.observe(() => document.querySelector('.person-name')?.textContent === 'Anna'), 'the page\'s name');
  await pause(1500);
  await fits(t, 'the person page');
  await t.evidence('person-photos');
  await click(t, '#person-tab-faces');
  await until(async () => (await tiles(t)).length >= 3, 'Anna\'s faces');
  await pause(800);
  await t.evidence('person-faces');
  await t.driver.keys(ESC);
  await until(async () => !await has(t, '.person-head'), 'back to People');

  // out: the grid, and its right panel as it was
  await t.driver.chord(SHIFT, 'p');
  await until(async () => !await has(t, '.people-view'), 'the grid is back');
  await until(async () => await right() === rightInGrid, 'the right panel is as it was');
  t.measure({ name: 'right-panel', inGrid: rightInGrid, inPeople: false });
}
