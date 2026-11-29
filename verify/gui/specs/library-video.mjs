// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { click } from '../support/controls.mjs';
import { until } from '../support/webdriver.mjs';

export const videoFixtureName = 'library-video.mp4';
const grid = '.filmstrip.grid';
const tile = `${grid} .thumb[title="${videoFixtureName}"]`;
const preview = '.culling-backdrop';
const player = `${preview} .culling-video video`;

function center(selector) {
  const element = document.querySelector(selector);
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

function playing(selector) {
  const video = document.querySelector(selector);
  if (!video || video.paused || video.currentTime <= 0.1) return null;
  return { muted: video.muted, controls: video.controls, loop: video.loop };
}

export async function libraryVideo(t) {
  if (!await t.driver.observe(selector => !!document.querySelector(selector), grid)) await t.driver.keys('g');
  const clip = await until(() => t.driver.observe(center, tile), 'video tile in the grid');
  const photo = await until(() => t.driver.observe(center,
    `${grid} .thumb[data-imgid]:not([title="${videoFixtureName}"])`), 'photo tile in the grid');

  await t.driver.move(clip.x, clip.y);
  const hover = await until(() => t.driver.observe(playing, `${tile} video`), 'video hover playback', 15000);
  assert.deepEqual(hover, { muted: true, controls: false, loop: true });
  await t.driver.move(photo.x, photo.y);
  await until(() => t.driver.observe(selector => !document.querySelector(selector), `${tile} video`),
    'hover player is removed on exit');

  await t.driver.point(clip.x, clip.y);
  assert(await t.driver.observe(selector => !!document.querySelector(selector), `${tile}.active`));
  assert(await t.driver.observe(selector => !document.querySelector(selector), preview));

  await t.driver.point(clip.x, clip.y, 2);
  const opened = await until(() => t.driver.observe(playing, player), 'muted lightbox playback', 15000);
  assert.deepEqual(opened, { muted: true, controls: true, loop: false });
  assert(await t.driver.observe(selector => !document.querySelector(selector), `${tile} video`));

  const stars = count => `${preview} .culling-rating-controls button[aria-label^="${count} star"]`;
  await click(t, stars(3));
  await click(t, stars(4));
  await until(() => t.driver.observe(selector => document.querySelector(selector)?.getAttribute('aria-pressed') === 'true',
    stars(4)), 'latest video rating in the lightbox');
  await until(async () => (await t.sidecarsNamed()).some(({ file, text }) =>
    file === `${videoFixtureName}.xmp` && /(?:Rating="4"|Rating>4<)/.test(text)),
  'latest video rating persisted to XMP');

  const navigate = await t.driver.observe(center, `${preview} .culling-arrow:enabled`);
  assert(navigate, 'one adjacent photo is available');
  await t.driver.point(navigate.x, navigate.y);
  await until(() => t.driver.observe((video, photo) =>
    !document.querySelector(video) && !!document.querySelector(photo), player, `${preview} canvas`),
  'photo preview replaces the video');
  await t.driver.keys('\uE00C');
  await until(() => t.driver.observe(selector => !document.querySelector(selector), preview), 'culling lightbox closes');
}
