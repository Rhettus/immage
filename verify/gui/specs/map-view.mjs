// SPDX-License-Identifier: GPL-3.0-or-later
// The Map panel beside the Library grid: its rail button, a place picked in the list and all places again,
// the map in the grid's place, the trip played, and the video dialog up to the file chooser (a native one).
import assert from 'node:assert/strict';
import { link, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { click } from '../support/controls.mjs';
import { pause, until } from '../support/webdriver.mjs';
import { dismissTour } from './smoke.mjs';

export const mapSidecar = (latitude, longitude, date) => `<?xml version="1.0" encoding="UTF-8"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:DateTimeOriginal="${date}" exif:GPSVersionID="2.2.0.0" exif:GPSLatitude="${latitude}" exif:GPSLongitude="${longitude}"/>
</rdf:RDF></x:xmpmeta>`;

// two photos in Lisbon, then three in Marrakesh
const places = [['38,43.2N', '9,8.4W', 3], ['38,43.2N', '9,8.4W', 3], ['31,37.8N', '7,59.4W', 7], ['31,37.8N', '7,59.4W', 7], ['31,37.8N', '7,59.4W', 7]];
export async function mapFixtures(folder, photo) {
  for (const [i, [latitude, longitude, day]] of places.entries()) {
    const file = join(folder, `map-${i + 1}${extname(photo)}`), date = `2026:05:0${day} 10:0${i}:00`;
    await link(photo, file);
    await writeFile(`${file}.xmp`, mapSidecar(latitude, longitude, date));
  }
  return places.length;
}

const present = (t, selector) => t.driver.observe(s => !!document.querySelector(s), selector);
const shown = t => t.driver.observe(() => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(e => e.title));
const nth = n => `.map-places li:nth-child(${n}) button`;

export async function mapView(t) {
  await dismissTour(t);
  if (!await present(t, '.filmstrip.grid')) await click(t, '.rail .library-toggle');
  await until(async () => (await shown(t)).length > places.length, 'the photos in the grid', 60000);
  const all = (await shown(t)).length;
  await click(t, '.rail [data-tool=map]');
  await until(() => present(t, '.map-stage .maplibregl-canvas'), 'the map', 60000);
  assert(await present(t, '.map-large .map-stage'), 'the map opens large');
  assert(await present(t, '.rail [data-tool=map].on') && !await present(t, '.rail .library-toggle.on'), 'only Map is lit in the rail');
  await until(() => t.driver.observe(() => document.querySelectorAll('.map-places li').length === 2), 'two places');
  await until(() => t.driver.observe(() => /Lisbon|Lisboa/.test(document.querySelector('.map-places b')?.textContent)), 'the first place has its name');
  assert(await t.driver.observe(() => !!document.querySelector('.map-credit')?.textContent.includes('OpenStreetMap')), 'the credit shows');
  await until(() => present(t, '.map-stage[data-drawn]'), 'the map is drawn', 60000);
  // the open photo's tools have no place here: Reset beside a map would undo its edit
  assert(!await t.driver.observe(() => !!document.querySelector('.right .histogram, .right .right-foot, .right .edit-mode')), 'no photo tools in the panel');
  await t.evidence('map-panel');

  await click(t, nth(2));
  await until(async () => { const s = await shown(t); return s.length === 3 && s.every(n => /^map-[345]/.test(n)); }, 'only that place in the grid');
  await until(() => t.driver.observe(() => document.querySelectorAll('.map-strip .geotag-strip-photo canvas').length === 3), 'that place\'s photos over the map');
  await t.evidence('map-picked');
  await click(t, '.map-all');
  await until(async () => (await shown(t)).length === all, 'every photo again');

  // closing the panel ends a pick too: nothing would say why photos are missing
  await click(t, nth(1));
  await until(async () => (await shown(t)).length === 2, 'the other place');
  await click(t, '.rail [data-tool=map]');
  await until(async () => (await shown(t)).length === all, 'every photo with the panel closed');
  await click(t, '.rail [data-tool=map]');
  await until(() => present(t, '.map-stage .maplibregl-canvas'), 'the map again', 30000);
  assert(!await present(t, '.map-all'), 'nothing is picked');

  // the size is the user's from here on: closed and opened again, the map is still in the panel
  await click(t, '.map-tools button:nth-child(3)');
  await until(() => present(t, '.map-small .maplibregl-canvas'), 'the map in the panel');
  await click(t, '.rail [data-tool=map]');
  await until(async () => !await present(t, '.map-stage'), 'the panel is closed');
  await click(t, '.rail [data-tool=map]');
  await until(() => present(t, '.map-small .maplibregl-canvas'), 'the map in the panel again', 30000);
  await click(t, '.map-tools button:nth-child(3)');
  await until(() => present(t, '.map-large .maplibregl-canvas'), 'the map in the grid\'s place');

  // the search finds the photos' own places without a key
  await click(t, '.map-search input');
  await t.driver.keys(...'Lis');
  await until(() => present(t, '.map-search-result'), 'a place of the photos');
  await t.evidence('map-search');
  await click(t, '.map-search-result');
  await until(async () => (await shown(t)).length === 2, 'its photos');
  // the map stops over them: the pointer on their dot shows both, and leaving takes them away
  const middle = await t.driver.observe(() => { const b = document.querySelector('.map-stage').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
  await pause(2500);
  await t.driver.move(middle.x + 60, middle.y + 60);
  await t.driver.move(middle.x, middle.y);
  await until(() => t.driver.observe(() => document.querySelectorAll('.map-ring .map-photo canvas').length === 2), 'both photos around their dot');
  await t.evidence('map-hover');
  await t.driver.move(middle.x + 400, middle.y);
  await until(async () => !await present(t, '.map-ring'), 'they close');
  // an area over both places picks all five; a plain drag inside it moves the map and not the area
  await click(t, '.map-all');
  await pause(2500);
  await click(t, '[data-map-area]');
  await until(() => present(t, '.map-drag-hint'), 'the area is ready to draw');
  await t.driver.drag(middle, { x: middle.x + 420, y: middle.y });
  await until(async () => { const s = await shown(t); return s.length === 5 && s.every(n => n.startsWith('map-')); }, 'the photos in the area');
  assert(!await present(t, '.map-drag-hint'), 'one drag draws one area');
  await t.evidence('map-area');
  await t.driver.drag({ x: middle.x + 90, y: middle.y - 150 }, { x: middle.x + 160, y: middle.y - 110 });
  await pause(800);
  assert.equal((await shown(t)).length, 5, 'the area stays when the map moves');
  await t.evidence('map-area-moved-map');
  // the dates: only the first place's photos stay, the area with them, and Find's row says the same
  await click(t, '#map-row-taken');
  await t.driver.observe(() => {
    const to = document.querySelectorAll('.map-dates input[type=date]')[1];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(to, '2026-05-04');
    to.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await until(async () => (await shown(t)).length === 2, 'the photos of the area from those dates');
  assert(await present(t, '[data-map-clear]'), 'the area stays');
  await t.evidence('map-dates');
  await click(t, '.map-dates .fr-x');
  await until(async () => (await shown(t)).length === 5, 'all the photos of the area');
  await click(t, '#map-row-taken');
  await click(t, '[data-map-clear]');
  await until(async () => (await shown(t)).length === all, 'every photo again');
  await click(t, nth(1));
  await until(async () => (await shown(t)).length === 2, 'the first place');
  // a photo opened from the large map is not under it, and Map brings the large map back
  await click(t, '.map-strip .geotag-strip-photo');
  await t.driver.keys('\uE007');
  await until(async () => !await present(t, '.map-large') && !await present(t, '.filmstrip.grid'), 'the photo, with no map over it', 60000);
  await t.evidence('map-photo-open');
  await click(t, '.rail [data-tool=map]');
  await until(() => present(t, '.map-large .maplibregl-canvas'), 'the large map again', 60000);

  await click(t, '.map-play button');
  await until(() => t.driver.observe(() => Number(document.querySelector('.map-play input').value) > 1), 'the trip plays', 20000);
  await t.evidence('map-playing');
  await click(t, '.map-play button');
  await click(t, '.map-tools button:nth-child(3)');
  await until(async () => !await present(t, '.map-large'), 'the grid is back');

  await click(t, '.map-export');
  await until(() => present(t, '[data-trip-video]'), 'the video dialog');
  await t.evidence('map-video-dialog');
  await t.driver.keys('\uE00C');
  await until(async () => !await present(t, '[data-trip-video]'), 'Escape closes it');
}
