// SPDX-License-Identifier: GPL-3.0-or-later
// AI masks stored as pixels (darktable pixel forms in the photo's .dtdata
// sidecar). Written and statically checked, not yet run live: each case is
// marked liveValidated: false in suites.mjs until an approved run passes.
// Every input goes through the dedicated webview (WebDriver pointer and
// keyboard); the sidecar is read through the runner's own fixture-folder
// helpers (sidecarsNamed, fixtureFiles), not through the app.
import assert from 'node:assert/strict';
import { click, reveal, openTool, inspect, rangeSelector, undoRedo } from '../support/controls.mjs';
import { textButton, Blocked, openMaskGroup } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const maskRows = () => document.querySelectorAll('.mask-list > li').length;
const shapeNames = () => [...document.querySelectorAll('.mask-list > li.on .shape-list li .name')].map(n => n.textContent.trim());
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
// the overlay's partial alpha (neither clear nor full): a soft, hair-like edge
const softShare = () => {
  let soft = 0, set = 0;
  for (const c of document.querySelectorAll('canvas.mask-tint')) {
    if (!c.width || !c.height) continue;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) { set++; if (d[i] < 120) soft++; }
  }
  return set ? soft / set : 0;
};
// summed RGB of the 64x64 settled frame at (u, v)
const pxAt = (p, u, v) => { const x = Math.min(63, Math.floor(u * 64)), y = Math.min(63, Math.floor(v * 64)), i = (y * 64 + x) * 4; return p.rgba[i] + p.rgba[i + 1] + p.rgba[i + 2]; };
// mean of pxAt over the 3x3 cells around (u, v)
const areaAt = (p, u, v) => { let e = 0; for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) e += pxAt(p, u + dx / 64, v + dy / 64); return e / 9; };
const meanError = (a, b) => { let e = 0; for (let i = 0; i < a.rgba.length; i++) e += Math.abs(a.rgba[i] - b.rgba[i]); return e / a.rgba.length; };

// the masks listed now: the cases of a suite share one session, so a case
// waits for one more than it found, not for exactly one
const maskCount = (t) => t.driver.observe(() => document.querySelectorAll('.mask-list > li').length);
const oneMore = async (t, n0, what, ms) => until(async () => (await maskCount(t)) === n0 + 1, what, ms);

// the panel's overlay switch says whether it is on; the tint canvas may not be
// drawn yet, so reading it would toggle an overlay that is already on back off
async function overlayOn(t) {
  const on = () => t.driver.observe(() => !!document.querySelector('.masks-panel .panel-title .panel-action.on'));
  if (!(await on())) await t.driver.keys('o');
  await until(on, 'mask overlay on');
}
async function createObject(t, at = [.5, .5], menu = '.create-mask') {
  await click(t, menu);
  await textButton(t, '.shape-menu-list', 'Select Object');
  const photo = await reveal(t, 'svg.mask-svg');
  await t.driver.point(photo.bounds.x + photo.bounds.width * at[0], photo.bounds.y + photo.bounds.height * at[1]);
}
async function exposure(t, steps) {
  await openMaskGroup(t, 'Tone');
  const slider = await reveal(t, rangeSelector('l_exposure'));
  await t.driver.point(slider.x, slider.y);
  await t.driver.keys(...Array(steps).fill(''));
  await until(async () => +(await t.driver.observe(inspect, rangeSelector('l_exposure'))).value > .05, 'local adjustment applied');
}
async function needModel(t) {
  // the runner copies the SAM2 model into the test profile (run.mjs); without it the menu item stays disabled
  await openTool(t, 'masks');
  await click(t, '.create-mask');
  const disabled = await t.driver.observe(() => [...document.querySelectorAll('.shape-menu-list button')]
    .find(b => b.textContent.trim() === 'Select Object')?.disabled ?? true);
  await click(t, '.create-mask');
  if (disabled) throw new Blocked('Select Object needs the mask-object-sam21-small model in the test profile');
}

// Select Object on a photo: the mask appears with its overlay outline and the
// adjustment renders inside the object only. On the `fur` fixture the edge
// carries partial alpha (strands), and a second click refines the mask.
export async function pixelMaskSelect(t) {
  await needModel(t);
  const baseline = await settledPhoto(t);
  const n0 = await maskCount(t);
  await createObject(t);
  await oneMore(t, n0, 'AI object mask created', 180000);
  await overlayOn(t);
  const inside = await until(async () => {
    const a = await t.driver.observe(overlayAt, [[.5, .5], [.02, .02]]);
    return a && a[0] > 40 && a[1] < 8 ? a : false;
  }, 'the overlay covers the object and not the corner', 30000);
  t.measure({ name: 'overlay-centre-corner', inside });
  await t.evidence('pixel-mask-overlay');
  if (t.fixture.name === 'fur') {
    const soft = await t.driver.observe(softShare);
    t.measure({ name: 'overlay-soft-share', soft });
    // 0.035 in three live runs (2026-12-01; the model and the fixture are fixed, so it did not vary)
    assert(soft > .03, `a fur edge keeps partial alpha in the overlay (${soft})`);
  }
  await exposure(t, 100);
  const edited = await settledPhoto(t, p => meanError(p, baseline) > .5);
  // the render changed, but only where the object is: the corner pixel stays
  const px = (p, u, v) => { const x = Math.min(63, Math.floor(u * 64)), y = Math.min(63, Math.floor(v * 64)), i = (y * 64 + x) * 4; return p.rgba[i] + p.rgba[i + 1] + p.rgba[i + 2]; };
  assert(px(edited, .5, .5) > px(baseline, .5, .5) + 6, 'the object is lifted');
  assert(Math.abs(px(edited, .02, .02) - px(baseline, .02, .02)) <= 3, 'the corner is untouched');
  // a refine: a second Select Object click adds to the mask; the first stays
  const before = await t.driver.observe(shapeNames);
  await createObject(t, [.3, .5], '.mask-list > li.on .mask-op:not(.sub)');
  await until(async () => (await t.driver.observe(shapeNames)).length > before.length, 'a second object part', 180000);
  await settledPhoto(t);
  await t.evidence('pixel-mask-refined');
}

// the object subtracted from a brush stroke: the brush adds, the AI object
// takes away, so the render is lifted along the stroke except inside the object
export async function pixelMaskSubtract(t) {
  await needModel(t);
  const n0 = await maskCount(t);
  await click(t, '.create-mask'); await textButton(t, '.shape-menu-list', 'Brush');
  const photo = await reveal(t, 'svg.mask-svg');
  await t.driver.drag({ x: photo.bounds.x + photo.bounds.width * .2, y: photo.bounds.y + photo.bounds.height * .5 },
                      { x: photo.bounds.x + photo.bounds.width * .8, y: photo.bounds.y + photo.bounds.height * .5 });
  await oneMore(t, n0, 'brush mask');
  await exposure(t, 100);
  const brushed = await settledPhoto(t);
  // Subtract > Select Object on the same mask
  await createObject(t, [.5, .5], '.mask-list > li.on .mask-op.sub');
  await until(async () => (await t.driver.observe(shapeNames)).length === 2, 'the object joins the brush', 180000);
  assert.equal(await t.driver.observe(() => !!document.querySelector('.shape-list li:nth-child(2) button.mode.sub')), true,
               'the object is shown as taking away');
  const cut = await settledPhoto(t, p => meanError(p, brushed) > .3);
  const px = (p, u, v) => { const x = Math.min(63, Math.floor(u * 64)), y = Math.min(63, Math.floor(v * 64)), i = (y * 64 + x) * 4; return p.rgba[i] + p.rgba[i + 1] + p.rgba[i + 2]; };
  assert(px(cut, .5, .5) < px(brushed, .5, .5) - 6, 'inside the object the stroke is taken away');
  assert(Math.abs(px(cut, .25, .5) - px(brushed, .25, .5)) <= 3, 'outside the object the stroke stays');
  await t.evidence('pixel-mask-subtract');
}

// save, switch photo, return: the mask is still there. A second selection is
// autosaved and then undone: Undo restores the previous selection, whose
// sidecar entry must still be there (a save never sweeps; the sweep waits for
// the undo stack to be dropped)
const SECOND = [.22, .82];
export async function pixelMaskPersist(t) {
  await needModel(t);
  const n0 = await maskCount(t);
  await createObject(t);
  await oneMore(t, n0, 'AI object mask created', 180000);
  await exposure(t, 100);
  const first = await settledPhoto(t);
  const name = t.fixture.file;
  const saved = async () => (await t.sidecarsNamed()).find(s => s.file === `${name}.xmp`);
  await until(async () => (await saved())?.text.includes('<darktable:masks_history>'), 'the edit is saved to the XMP', 60000);
  assert((await t.fixtureFiles()).includes(`${name}.dtdata`), 'the object\'s pixels are in a .dtdata beside the photo');
  // switch away and back
  await click(t, '.filmstrip .thumb[title="batch-untouched.jpg"]'); await settledPhoto(t);
  await click(t, `.filmstrip .thumb[title=${JSON.stringify(name)}]`);
  const back = await settledPhoto(t, p => meanError(p, first) < 1.5);
  await openTool(t, 'masks');
  assert.equal(await t.driver.observe(maskRows), n0 + 1, 'the mask is back after returning');
  assert(meanError(back, first) < 1.5, 'and it renders as before');
  // this case's mask is the newest; earlier cases of the suite left theirs above it
  await click(t, '.mask-list > li:last-child .mask-row');
  await until(() => t.driver.observe(() => !!document.querySelector('.mask-list > li:last-child.on')), 'this case\'s mask selected');
  // a second selection, autosaved, then Undo
  // the heather, lower left: no earlier case of the suite lifted it (the
  // select case refines at .3,.5 and the subtract case's stroke runs along .5)
  await createObject(t, SECOND, '.mask-list > li.on .mask-op:not(.sub)');
  await until(async () => (await t.driver.observe(shapeNames)).length === 2, 'the second selection', 180000);
  // the second part is small: judged where it was clicked, not over the frame
  const second = await settledPhoto(t, p => areaAt(p, ...SECOND) > areaAt(back, ...SECOND) + 6);
  await until(async () => (await saved())?.text !== undefined, 'autosaved');
  await new Promise(r => setTimeout(r, 4000));
  await undoRedo(t, 'undo');
  const undone = await settledPhoto(t, p => areaAt(p, ...SECOND) < areaAt(second, ...SECOND) - 6);
  assert(meanError(undone, first) < 1.5, 'Undo after the autosave restores the previous selection (its pixels still exist)');
  assert.equal(await t.driver.observe(() => document.querySelectorAll('.mask-list > li:last-child .shape-list li').length), 0,
               'back to the one selection');
  await t.evidence('pixel-mask-undo');
  // leaving the photo drops the undo stack and sweeps: the photo is still intact afterwards
  await click(t, '.filmstrip .thumb[title="batch-untouched.jpg"]'); await settledPhoto(t);
  await click(t, `.filmstrip .thumb[title=${JSON.stringify(name)}]`);
  const after = await settledPhoto(t, p => meanError(p, first) < 1.5);
  assert(meanError(after, first) < 1.5, 'the swept sidecar still has the selection in use');
}

// a photo whose mask holds an object darktable made (no Immage recipe): its
// row reads "AI object (darktable)" and it survives an edit. The fixture is a
// copy of the photo with an XMP and .dtdata made by
// verify/gui/support/pixel-object-fixture.py (runner: run.mjs).
export async function pixelMaskDarktable(t) {
  const file = t.fixture.file.replace(/^[^.]*/, 'darktable-object');
  if (!(await t.fixtureFiles()).includes(`${file}.dtdata`))
    throw new Blocked('pixel-mask-darktable needs darktable-object with the generated pixel-object sidecars');
  await click(t, `.filmstrip .thumb[title=${JSON.stringify(file)}]`);
  await settledPhoto(t);
  await openTool(t, 'masks');
  await until(() => t.driver.observe(maskRows).then(n => n === 1), 'the mask of the photo', 30000);
  // a mask of one part lists no parts: add a drawn part through the mask's Add menu so the list shows
  await click(t, '.mask-list > li.on .mask-op:not(.sub)');
  await textButton(t, '.shape-menu-list', 'Radial Gradient');
  const photo = await reveal(t, 'svg.mask-svg');
  await t.driver.drag({ x: photo.bounds.x + photo.bounds.width * .4, y: photo.bounds.y + photo.bounds.height * .5 },
                      { x: photo.bounds.x + photo.bounds.width * .6, y: photo.bounds.y + photo.bounds.height * .6 });
  await until(async () => (await t.driver.observe(shapeNames)).includes('AI object (darktable)'),
              'the row AI object (darktable)', 30000);
  t.measure({ name: 'rows', rows: await t.driver.observe(shapeNames) });
  const lifted = await settledPhoto(t);
  await exposure(t, 60);
  const edited = await settledPhoto(t, p => meanError(p, lifted) > .3);
  void edited;
  await t.evidence('pixel-mask-darktable');
  await until(async () => (await t.sidecarsNamed()).find(s => s.file === `${file}.xmp`)?.text.includes('<darktable:masks_history>'), 'saved', 60000);
  await click(t, '.filmstrip .thumb[title="batch-untouched.jpg"]'); await settledPhoto(t);
  await click(t, `.filmstrip .thumb[title=${JSON.stringify(file)}]`); await settledPhoto(t);
  await openTool(t, 'masks');
  assert(await t.driver.observe(() => [...document.querySelectorAll('.shape-list li .name')].some(n => n.textContent.includes('AI object (darktable)'))),
         'the darktable object is still in the mask after the edit and a switch');
}
