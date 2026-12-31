// SPDX-License-Identifier: GPL-3.0-or-later
// The Map panel beside the Library grid: its rail button, a place picked in the list and all places again,
// the map in the grid's place, the trip played, and the video dialog up to the file chooser (a native one).
import assert from 'node:assert/strict';
import { link, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { click } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';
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
  assert(await present(t, '.filmstrip.grid'), 'the grid stays');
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

  await click(t, '.map-tools button:nth-child(3)');
  await until(() => present(t, '.map-large .maplibregl-canvas'), 'the map in the grid\'s place');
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
