// SPDX-License-Identifier: GPL-3.0-or-later
// Face masks (Masks > Create New Mask > Face; FaceMaskCard.tsx, App.tsx createFaceMask). Controls are found by data
// attributes (data-face-menu, data-face-card, data-face-part, data-face-count, data-face-create, data-face-box,
// data-face-setup, data-pref-card); only status messages are matched against the English catalog, which the test app
// shows. Every input goes through the dedicated webview; page JavaScript only reads the DOM and canvas pixels.
// Fixtures (run.mjs): the configured fixture is the calibrated portrait woman_red_hair.jpg (1024x1024; face centre
// about .5,.55, lips .44,.76, left cheek .6,.65, hair to the left of .3 and a plain wall at the corners), no-face.jpg is
// the stairs sample, and the mask-face-parsing model folder is staged into the profile. face-mask-setup runs in a
// profile WITHOUT that model, so it must not share a launch with the other cases.
import assert from 'node:assert/strict';
import en from '../../../app/src/locales/en.json' with { type: 'json' };
import { click, reveal, openTool } from '../support/controls.mjs';
import { Blocked } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const ESC = String.fromCharCode(0xE00C);
const FACE = en['fields.masks.face'];
const has = (t, s) => t.driver.observe(s => !!document.querySelector(s), s);
const maskCount = t => t.driver.observe(() => document.querySelectorAll('.mask-list > li').length);
const maskNames = t => t.driver.observe(() => [...document.querySelectorAll('.mask-list > li .mask-row .name')].map(n => n.textContent.trim()));
const statusText = t => t.driver.observe(() => document.querySelector('.status')?.textContent ?? '');
const statusIs = (t, key) => until(async () => (await statusText(t)).includes(en[key]), `the status says ${en[key]}`, 120000);

// the strongest alpha of the mask overlay's canvases at fractions of the photo
const overlayAt = pts => {
  const out = pts.map(() => 0);
  let any = false;
  for (const c of document.querySelectorAll('canvas.mask-tint')) {
    if (!c.width || !c.height) continue;
    any = true;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    pts.forEach(([u, v], n) => {
      const x = Math.min(c.width - 1, Math.floor(u * c.width)), y = Math.min(c.height - 1, Math.floor(v * c.height));
      out[n] = Math.max(out[n], d[(y * c.width + x) * 4 + 3]);
    });
  }
  return any ? out : null;
};
// the panel's overlay switch says whether it is on; reading the tint while it is off would find nothing
async function overlayOn(t) {
  const on = () => t.driver.observe(() => !!document.querySelector('.masks-panel .panel-title .panel-action.on'));
  if (!(await on())) await t.driver.keys('o');
  await until(on, 'mask overlay on');
}
// Create New Mask, then Face: its card opens under the button
async function openFace(t) {
  await openTool(t, 'masks');
  await click(t, '.create-mask');
  await click(t, '[data-face-menu]');
  await until(() => has(t, '[data-face-card]'), 'the Face card');
  assert(!(await has(t, '.shape-menu-list')), 'the menu closes as the card opens');
  const hint = await t.driver.observe(h => [...document.querySelectorAll('.masks-panel .note-plain')].some(n => n.textContent.trim() === h), en['fields.masks.empty']);
  assert(!hint, 'the empty list\'s hint is hidden while the card is open');
}
const faceCount = t => t.driver.observe(() => document.querySelector('[data-face-count]')?.getAttribute('data-face-count') ?? '');
const canCreate = t => t.driver.observe(() => document.querySelector('[data-face-create]')?.disabled === false);
// the model is staged by the runner; without it the card offers only Set up
async function needModel(t) {
  await openFace(t);
  await until(async () => (await has(t, '[data-face-create]')) || (await has(t, '[data-face-setup]')), 'the Face card\'s controls');
  if (await has(t, '[data-face-setup]')) throw new Blocked('the face cases need the mask-face-parsing model in the test profile (run.mjs)');
}
// choose exactly these parts
async function setParts(t, wanted) {
  for (const p of ['face', 'skin', 'eyebrows', 'eyes', 'nose', 'lips', 'mouth', 'ears', 'hair', 'neck']) {
    const sel = `[data-face-part="${p}"]`;
    const on = await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', sel);
    if (on !== wanted.includes(p)) {
      await click(t, sel);
      await until(async () => (await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-pressed') === 'true', sel)) === wanted.includes(p), `part ${p} ${wanted.includes(p) ? 'ticked' : 'unticked'}`);
    }
  }
}

export async function faceMaskSetup(t) {
  await settledPhoto(t);
  await openFace(t);
  await until(() => has(t, '[data-face-setup]'), 'Set up in the Face card');
  assert.equal(await t.driver.observe(() => document.querySelectorAll('[data-face-part], [data-face-all], [data-face-pick], [data-face-create]').length), 0,
               'without the model Face offers only Set up');
  await t.evidence('face-mask-setup-menu');
  await click(t, '[data-face-setup]');
  await until(() => has(t, '.prefs'), 'Preferences');
  const card = '.prefs [data-pref-card="ai-models/face"]';
  await until(() => has(t, card), 'the Face masks card');
  await until(() => t.driver.observe(s => { const r = document.querySelector(s)?.getBoundingClientRect(); return !!r && r.height > 0 && r.top < window.innerHeight && r.bottom > 0; }, card),
              'the Face masks card is scrolled into view', 15000);
  await t.evidence('face-mask-setup-card', card);
  await t.driver.keys(ESC);
  await until(async () => !(await has(t, '.prefs')), 'Preferences closed');
}

// skin and lips: the one face found leaves no choice of faces; Create mask makes the mask and closes the card, and the
// overlay covers the parts and not the corners or the hair
export async function faceMaskAll(t) {
  await settledPhoto(t);
  await needModel(t);
  const n0 = await maskCount(t), names0 = await maskNames(t);
  await until(async () => (await faceCount(t)) === '1', 'one face found', 120000);
  assert(await has(t, '.face-box.on[data-face-box="0"]'), 'the face is outlined on the photo');
  assert(!(await has(t, '[data-face-pick]')), 'one face offers no choice of faces');
  await setParts(t, []);
  assert.equal(await canCreate(t), false, 'no parts, no mask');
  await setParts(t, ['skin', 'lips']);
  assert.equal(await maskCount(t), n0, 'choosing parts makes nothing');
  await t.evidence('face-mask-card');
  await click(t, '[data-face-create]');
  await until(async () => (await maskCount(t)) === n0 + 1, 'a face mask is created', 180000);
  await until(async () => !(await has(t, '[data-face-card]')) && !(await has(t, '.face-box')), 'the card and the outlines close');
  const added = (await maskNames(t)).filter(n => !names0.includes(n));
  assert(added.length === 1 && added[0].startsWith(FACE), `the new mask is named for Face (${added})`);
  await overlayOn(t);
  const a = await until(async () => {
    const v = await t.driver.observe(overlayAt, [[.6, .65], [.44, .76], [.02, .02], [.98, .02], [.02, .98], [.2, .4]]);
    return v && v[0] > 40 && v[1] > 40 && v[2] < 8 && v[3] < 8 && v[4] < 8 && v[5] < 8 ? v : false;
  }, 'the overlay covers the cheek and lips, not the corners or the hair', 30000);
  t.measure({ name: 'face-overlay', cheek_lips_corners_hair: a });
  assert(!(await statusText(t)).includes(en['app.status.noFace']), 'no no-face status');
  await t.evidence('face-mask-all');
}

// two faces (two-faces.jpg, the portrait beside itself): Pick faces turns each on and off by a click and makes nothing
// until Create mask, whose mask covers the picked face only; Esc closes the card and makes nothing
export async function faceMaskPick(t) {
  await click(t, '.filmstrip .thumb[title="two-faces.jpg"]');
  await settledPhoto(t);
  await needModel(t);
  await setParts(t, ['face']);
  const n0 = await maskCount(t);
  await until(async () => (await faceCount(t)) === '2', 'two faces found', 120000);
  const on = () => t.driver.observe(() => [...document.querySelectorAll('.face-box')].map(b => b.classList.contains('on')).join());
  assert.equal(await on(), 'true,true', 'all faces to begin with');
  await click(t, '[data-face-pick]');
  await until(async () => (await on()) === 'false,false', 'none picked yet');
  assert.equal(await canCreate(t), false, 'no face picked, no mask');
  const photo = await reveal(t, 'svg.mask-svg');
  const at = (u, v) => t.driver.point(photo.bounds.x + photo.bounds.width * u, photo.bounds.y + photo.bounds.height * v);
  await at(.25, .55);
  await until(async () => (await on()) === 'true,false', 'the left face picked');
  await at(.75, .55);
  await until(async () => (await on()) === 'true,true', 'the right face picked too');
  await at(.25, .55);
  await until(async () => (await on()) === 'false,true', 'the left face left out again');
  await at(.5, .02);
  await statusIs(t, 'app.status.noFaceHere');
  assert.equal(await on(), 'false,true', 'a click off the faces changes nothing');
  assert.equal(await maskCount(t), n0, 'picking makes nothing');
  await t.evidence('face-mask-pick');
  await click(t, '[data-face-create]');
  await until(async () => (await maskCount(t)) === n0 + 1, 'the picked face becomes a mask', 180000);
  await overlayOn(t);
  const a = await until(async () => {
    const v = await t.driver.observe(overlayAt, [[.8, .65], [.3, .65]]);
    return v && v[0] > 40 && v[1] < 8 ? v : false;
  }, 'the overlay covers the right cheek and not the left', 30000);
  t.measure({ name: 'face-pick-overlay', right_left: a });
  await openFace(t);
  await t.driver.keys(ESC);
  await until(async () => !(await has(t, '[data-face-card]')) && !(await has(t, '.face-box')), 'Esc closes the card');
  assert.equal(await maskCount(t), n0 + 1, 'Esc makes no mask');
}

// a photo without people: the card says so and offers no mask
export async function faceMaskNone(t) {
  await click(t, '.filmstrip .thumb[title="no-face.jpg"]');
  await settledPhoto(t);
  await needModel(t);
  await setParts(t, ['face']);
  await until(() => t.driver.observe(s => (document.querySelector('[data-face-count]')?.textContent ?? '').includes(s), en['app.status.noFace']), 'the card says there are no faces', 120000);
  assert.equal(await canCreate(t), false, 'Create mask is off');
  assert(!(await has(t, '.face-box')), 'nothing outlined');
  await t.evidence('face-mask-none');
}
