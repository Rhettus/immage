// SPDX-License-Identifier: GPL-3.0-or-later
// The rest of the Map panel (map-view.mjs has Places and the trip): a folder with one place, the Geotag tab's
// strip on the large map, locations staged, applied and undone in the photos' own sidecars, and the rules for
// photos that already have a location. They share map-view's fixtures: map-1..5 have a place, the open photo none.
import assert from 'node:assert/strict';
import { link, mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { click } from '../support/controls.mjs';
import { pause, until } from '../support/webdriver.mjs';
import { mapSidecar } from './map-view.mjs';
import { dismissTour } from './smoke.mjs';

export const ONE_PLACE = 'one-place';
// two photos taken in one place, in a folder of their own
export async function onePlaceFixtures(folder, photo) {
  const dir = join(folder, ONE_PLACE);
  await mkdir(dir);
  for (const n of [1, 2]) {
    const file = join(dir, `single-${n}${extname(photo)}`);
    await link(photo, file);
    await writeFile(`${file}.xmp`, mapSidecar('38,43.2N', '9,8.4W', `2026:05:03 11:0${n}:00`));
  }
}

const SHIFT = '\uE008', ENTER = '\uE007';
const tab = n => `.right [role=tablist] button:nth-child(${n})`;
const large = '.map-tools button:nth-child(3)';
const apply = '[data-geotag-apply-main]', undo = '[data-geotag-undo-main]';
const folderRow = path => `.folders [data-folder-path=${JSON.stringify(path)}]`;
const tile = name => `.geotag-strip-photo[title=${JSON.stringify(name)}]`;
const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const text = (t, selector) => t.driver.observe(s => document.querySelector(s)?.textContent ?? '', selector);
const grid = t => t.driver.observe(() => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(e => e.title));
const strip = t => t.driver.observe(() => [...document.querySelectorAll('.geotag-strip-photo')].map(e => ({
  name: e.title, selected: e.classList.contains('selected'), badge: e.querySelector('.geotag-strip-badge')?.textContent ?? '' })));
const selectedNames = async t => (await strip(t)).filter(c => c.selected).map(c => c.name);
// the location a photo's sidecar holds, null when it has none
async function saved(t, name) {
  const sidecar = (await t.sidecarsNamed()).find(s => s.file === `${name}.xmp`)?.text ?? '';
  const read = key => sidecar.match(new RegExp(`exif:${key}(?:="|>)([^"<]+)`))?.[1];
  const latitude = read('GPSLatitude'), longitude = read('GPSLongitude');
  return latitude && longitude ? { latitude, longitude } : null;
}

async function openMap(t) {
  await dismissTour(t);
  if (!await present(t, '.filmstrip.grid')) await click(t, '.rail .library-toggle');
  await until(async () => (await grid(t)).some(n => n.startsWith('map-5')), 'the photos in the grid', 60000);
  if (!await present(t, '.right .map-stage, .map-large')) await click(t, '.rail [data-tool=map]');
  await until(() => present(t, '.map-stage .maplibregl-canvas'), 'the map', 60000);
}
async function openStrip(t) {
  await openMap(t);
  if (!await present(t, '.geotag-panel')) await click(t, tab(2));
  await until(() => present(t, '.geotag-panel'), 'the Geotag tab');
  if (!await present(t, '.map-large')) await click(t, large);
  await until(() => t.driver.observe(() => document.querySelectorAll('.geotag-strip-photo canvas').length >= 6), 'the strip with its pictures', 60000);
}
async function setLocation(t, value) {
  await click(t, '[data-geotag-set-location]');
  await until(() => present(t, '.modal input.field'), 'the location dialog');
  await click(t, '.modal input.field');
  await t.driver.keys(...value);
}

export async function mapOnePlace(t) {
  await openMap(t);
  assert(await present(t, '.map-play') && await present(t, '.map-export'), 'two places make a trip');
  const one = join(t.fixtureDir, ONE_PLACE);
  if (!await t.driver.observe(() => document.querySelector('.folders-panel > .panel-title')?.classList.contains('open')))
    await click(t, '.folders-panel > .panel-title');
  await until(() => present(t, folderRow(t.fixtureDir)), 'the folder in Folders');
  if (!await present(t, folderRow(one))) await click(t, `${folderRow(t.fixtureDir)} .twisty`);
  await until(() => present(t, folderRow(one)), 'the folder with one place');
  await click(t, `${folderRow(one)} .name`);
  await until(async () => { const n = await grid(t); return n.length === 2 && n.every(x => x.startsWith('single-')); }, 'its photos', 60000);
  await until(() => t.driver.observe(() => document.querySelectorAll('.map-places li').length === 1), 'one place');
  assert(!await present(t, '.map-play') && !await present(t, '.map-export'), 'one place is not a trip: no playback, no video');
  await t.evidence('map-one-place');
  await click(t, `${folderRow(t.fixtureDir)} .name`);
  await until(async () => (await grid(t)).some(n => n.startsWith('map-5')), 'the first folder again', 60000);
  await until(() => present(t, '.map-play'), 'its trip again', 30000);
}

export async function geotagStrip(t) {
  await openStrip(t);
  assert(await present(t, '.rail [data-tool=map].on') && !await present(t, '.rail .library-toggle.on'), 'only Map is lit in the rail');
  const tiles = await t.driver.observe(() => {
    const box = document.querySelector('.geotag-target-strip-list').getBoundingClientRect();
    return [...document.querySelectorAll('.geotag-strip-photo')].map(e => {
      const at = s => e.querySelector(s).getBoundingClientRect(), r = e.getBoundingClientRect();
      const image = at('.thumb-image'), canvas = at('canvas');
      return { title: e.title, thumb: e.classList.contains('thumb'), name: e.querySelector('.thumb-name').textContent, type: e.querySelector('.thumb-type').textContent,
        inside: r.top >= box.top - 1 && r.bottom <= box.bottom + 1, order: at('.thumb-head').bottom <= image.top + 1 && image.bottom <= at('.thumb-foot').top + 1,
        picture: canvas.height > 40 && canvas.top >= image.top - 1 && canvas.bottom <= image.bottom + 1 };
    });
  });
  for (const c of tiles) assert(c.thumb && c.title.startsWith(c.name) && c.type && c.inside && c.order && c.picture, `a filmstrip tile, laid out: ${JSON.stringify(c)}`);
  const ext = extname(t.fixture.file), names = [1, 2, 3].map(n => `map-${n}${ext}`);
  assert.equal((await strip(t)).find(c => c.name === names[0]).badge, 'Saved', 'a photo with a location says so');
  assert.equal((await strip(t)).find(c => c.name === t.fixture.file).badge, '', 'one without says nothing');

  await click(t, tile(names[0]));
  await until(async () => (await selectedNames(t)).join() === names[0], 'a click selects one photo');
  const order = (await strip(t)).map(c => c.name), from = order.indexOf(names[0]), to = order.indexOf(names[2]);
  const end = await t.driver.observe(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, tile(names[2]));
  await t.driver.modifiedPoint(SHIFT, end.x, end.y);
  await until(async () => (await selectedNames(t)).length === Math.abs(to - from) + 1, 'Shift-click selects the run');
  assert(await present(t, '.map-large'), 'selecting stays on the map');
  await t.evidence('geotag-strip');

  await click(t, '.geotag-target-strip-actions button:nth-child(2)');
  await until(async () => (await strip(t)).map(c => c.name).join() === t.fixture.file, 'Needs location shows only the photo without one');
  await click(t, '.geotag-target-strip-actions button:nth-child(1)');
  await until(async () => (await selectedNames(t)).join() === t.fixture.file, 'Select All selects what the strip shows');
  await click(t, '.geotag-target-strip-actions button:nth-child(2)');
  await until(async () => (await strip(t)).length === order.length, 'every photo again');
}

export async function geotagApply(t) {
  await openStrip(t);
  const name = t.fixture.file;
  assert.equal(await saved(t, name), null, 'the photo starts without a location');
  await click(t, tile(name));
  await until(async () => (await selectedNames(t)).join() === name, 'the photo is selected');

  await setLocation(t, '95, 10');
  await until(() => present(t, '.modal .geotag-error'), 'an impossible latitude is refused');
  assert(await t.driver.observe(() => document.querySelector('.modal button[type=submit]').disabled), 'it cannot be staged');
  await t.driver.keys('\uE00C');
  await until(async () => !await present(t, '.modal'), 'Escape closes the dialog');

  await setLocation(t, '48.8584, 2.2945');
  await until(() => t.driver.observe(() => document.querySelector('.modal button[type=submit]')?.disabled === false), 'a real place is accepted');
  await t.driver.keys(ENTER);
  await until(async () => (await strip(t)).find(c => c.name === name)?.badge === 'Draft', 'the photo is a draft');
  await pause(1000);
  assert.equal(await saved(t, name), null, 'staging writes nothing');
  await t.evidence('geotag-draft');

  await click(t, apply);
  const written = await until(() => saved(t, name), 'the location in the sidecar', 60000);
  assert(/^48,51\.5/.test(written.latitude) && /N$/.test(written.latitude) && /^2,17\.6/.test(written.longitude) && /E$/.test(written.longitude), `the place asked for: ${JSON.stringify(written)}`);
  await until(() => present(t, '.geotag-results.good'), 'Apply says how it went');
  await t.evidence('geotag-applied');

  await click(t, undo);
  await until(async () => await saved(t, name) === null, 'Undo takes the location out again', 60000);
  await until(async () => (await strip(t)).find(c => c.name === name)?.badge !== 'Saved', 'the strip follows');
}

export async function geotagReplace(t) {
  await openStrip(t);
  const name = `map-1${extname(t.fixture.file)}`, before = await saved(t, name);
  assert(before, 'the photo starts with a location');
  // a run left by another case is put away first
  if (await present(t, '.geotag-results')) await click(t, '.geotag-apply-buttons .btn.primary');
  await click(t, tile(name));
  await until(async () => (await selectedNames(t)).join() === name, 'the photo is selected');
  await setLocation(t, '48.8584, 2.2945');
  await t.driver.keys(ENTER);
  await until(async () => (await strip(t)).find(c => c.name === name)?.badge === 'Draft', 'the photo is a draft');
  const disabled = () => t.driver.observe(s => document.querySelector(s)?.disabled, apply);
  assert.equal(await disabled(), true, 'a photo with a location is skipped: nothing to apply');
  await click(t, '.geotag-replace input');
  await until(async () => await disabled() === false, 'Replace existing locations offers it');
  assert(await present(t, '.geotag-hint.warn'), 'with a warning');
  assert(/1/.test(await text(t, apply)), 'the button counts it');
  await t.evidence('geotag-replace');

  await click(t, '.geotag-form-actions button:nth-child(2)');
  await until(() => present(t, '.modal .btn.danger'), 'Clear draft asks first');
  await click(t, '.modal .btn.danger');
  await until(async () => (await strip(t)).find(c => c.name === name)?.badge === 'Saved', 'the draft is gone');
  assert.deepEqual(await saved(t, name), before, 'the photo kept its location');
}
