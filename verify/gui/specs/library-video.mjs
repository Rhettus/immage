// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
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

// WebKitGTK aborts on any video element when GStreamer lacks gst-plugins-good's
// autoaudiosink; Immage then plays nothing (video.rs, video_playback_ready).
// The same check as the app's, for its usual plugin folders.
function gstreamerGood() {
  if (process.platform !== 'linux') return true;
  const dirs = [];
  for (const lib of ['/usr/lib', '/usr/lib64', '/usr/local/lib', '/lib']) {
    dirs.push(join(lib, 'gstreamer-1.0'));
    try { for (const e of readdirSync(lib)) if (e.includes('-linux-')) dirs.push(join(lib, e, 'gstreamer-1.0')); } catch {}
  }
  const has = f => dirs.some(d => existsSync(join(d, f)));
  return has('libgstautodetect.so') || !has('libgstcoreelements.so');
}

export async function libraryVideo(t) {
  const playable = gstreamerGood();
  t.measure({ name: 'gstreamer-good', playable });
  if (!await t.driver.observe(selector => !!document.querySelector(selector), grid)) await t.driver.keys('g');
  const clip = await until(() => t.driver.observe(center, tile), 'video tile in the grid');
  const photo = await until(() => t.driver.observe(center,
    `${grid} .thumb[data-imgid]:not([title="${videoFixtureName}"])`), 'photo tile in the grid');

  await t.driver.move(clip.x, clip.y);
  if (playable) {
    const hover = await until(() => t.driver.observe(playing, `${tile} video`), 'video hover playback', 15000);
    assert.deepEqual(hover, { muted: true, controls: false, loop: true });
  } else {
    // nothing may make a video element, or the page would abort
    await new Promise(r => setTimeout(r, 3000));
    assert(await t.driver.observe(() => !document.querySelector('video')), 'no video element without the plugins');
  }
  await t.driver.move(photo.x, photo.y);
  await until(() => t.driver.observe(selector => !document.querySelector(selector), `${tile} video`),
    'hover player is removed on exit');

  await t.driver.point(clip.x, clip.y);
  assert(await t.driver.observe(selector => !!document.querySelector(selector), `${tile}.active`));
  assert(await t.driver.observe(selector => !document.querySelector(selector), preview));

  await t.driver.point(clip.x, clip.y, 2);
  if (playable) {
    const opened = await until(() => t.driver.observe(playing, player), 'muted lightbox playback', 15000);
    assert.deepEqual(opened, { muted: true, controls: true, loop: false });
  } else {
    const note = await until(() => t.driver.observe(s => document.querySelector(s)?.textContent, `${preview} .culling-video .video-error`),
      'the player names the missing plugins', 15000);
    assert(/gst-plugins-good/.test(note), `the note names the package (${note})`);
    assert(await t.driver.observe(() => !document.querySelector('video')), 'no video element in the lightbox');
    await t.evidence('video-needs-plugins');
  }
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
