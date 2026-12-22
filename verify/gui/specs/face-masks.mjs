// SPDX-License-Identifier: GPL-3.0-or-later
// Face masks (Masks > Create New Mask > Face; MasksPanel.tsx FaceMenu/ShapeMenu, App.tsx selectFace). Written and
// statically checked, not yet run live: each case is marked liveValidated: false in suites.mjs until an approved run
// passes. Controls are found by data attributes (data-face-menu, data-face-part, data-face-all, data-face-pick,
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
// Create New Mask, then Face expanded
async function openFace(t) {
  await openTool(t, 'masks');
  await click(t, '.create-mask');
  await click(t, '[data-face-menu]');
}
const closeMenu = async t => { if (await has(t, '.shape-menu-list')) await click(t, '.create-mask'); };
// the model is staged by the runner; without it the menu offers only Set up
async function needModel(t) {
  await openFace(t);
  await until(async () => (await has(t, '[data-face-all]')) || (await has(t, '[data-face-setup]')), 'the Face menu items');
  if (await has(t, '[data-face-setup]')) throw new Blocked('the face cases need the mask-face-parsing model in the test profile (run.mjs)');
}
// tick exactly these parts; a toggle keeps the menu open
async function setParts(t, wanted) {
  for (const p of ['face', 'skin', 'eyebrows', 'eyes', 'nose', 'lips', 'mouth', 'ears', 'hair', 'neck']) {
    const sel = `[data-face-part="${p}"]`;
    const on = await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-checked') === 'true', sel);
    if (on !== wanted.includes(p)) {
      await click(t, sel);
      await until(async () => (await t.driver.observe(s => document.querySelector(s)?.getAttribute('aria-checked') === 'true', sel)) === wanted.includes(p), `part ${p} ${wanted.includes(p) ? 'ticked' : 'unticked'}`);
      assert(await has(t, '.shape-menu-list'), 'toggling a part keeps the menu open');
    }
  }
}

export async function faceMaskSetup(t) {
  await settledPhoto(t);
  await openFace(t);
  await until(() => has(t, '[data-face-setup]'), 'Set up in the Face menu');
  assert.equal(await t.driver.observe(() => document.querySelectorAll('[data-face-part], [data-face-all], [data-face-pick]').length), 0,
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

// skin and lips of every face: the overlay covers them and not the corners or the hair
export async function faceMaskAll(t) {
  await settledPhoto(t);
  await needModel(t);
  await setParts(t, ['skin', 'lips']);
  const n0 = await maskCount(t), names0 = await maskNames(t);
  await click(t, '[data-face-all]');
  await until(async () => (await maskCount(t)) === n0 + 1, 'a face mask is created', 180000);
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

// Pick faces: a click on the face adds it, a click off any face says so, Esc puts the tool down
export async function faceMaskPick(t) {
  await settledPhoto(t);
  await needModel(t);
  await setParts(t, ['face']);
  const n0 = await maskCount(t);
  await click(t, '[data-face-pick]');
  const photo = await reveal(t, 'svg.mask-svg');
  const at = (u, v) => t.driver.point(photo.bounds.x + photo.bounds.width * u, photo.bounds.y + photo.bounds.height * v);
  await at(.5, .55);
  await until(async () => (await maskCount(t)) === n0 + 1, 'the clicked face becomes a mask', 180000);
  await t.evidence('face-mask-pick');
  // the tool stays on: a click on the wall at the corner finds no face
  await at(.04, .04);
  await statusIs(t, 'app.status.noFaceHere');
  assert.equal(await maskCount(t), n0 + 1, 'no mask for a click off the face');
  // Esc puts the tool down: another click on the face adds nothing
  await t.driver.keys(ESC);
  await openFace(t);
  assert.equal(await t.driver.observe(() => document.querySelector('[data-face-pick]')?.classList.contains('on')), false, 'Pick faces is off after Esc');
  await closeMenu(t);
  await at(.5, .55);
  await new Promise(r => setTimeout(r, 4000));
  assert.equal(await maskCount(t), n0 + 1, 'a click after Esc adds no mask');
}

// a photo without people: Mask all faces says so and creates nothing
export async function faceMaskNone(t) {
  await click(t, '.filmstrip .thumb[title="no-face.jpg"]');
  await settledPhoto(t);
  await needModel(t);
  await setParts(t, ['face']);
  const n0 = await maskCount(t);
  await click(t, '[data-face-all]');
  await statusIs(t, 'app.status.noFace');
  assert.equal(await maskCount(t), n0, 'no mask is created');
  await t.evidence('face-mask-none');
}
