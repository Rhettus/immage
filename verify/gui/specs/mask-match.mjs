// SPDX-License-Identifier: GPL-3.0-or-later
// Copy Settings' masks matched on each photo, in the window with the real
// Subject and landscape models: a brushed sky is read as Sky, pasted onto a
// mirrored copy of the photo (where its strokes would land on a summit) and
// onto a crop without sky. The runner stages the models and both photos.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { click, reveal, openTool, inspect, rangeSelector, undoRedo } from '../support/controls.mjs';
import { textButton, openMaskGroup, Blocked } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

export const MATCH_SKY = 'match-sky.jpg', MATCH_GROUND = 'match-ground.jpg';
// the sample mirrored, and its lower part: stones and heather, no sky
export function matchPhotos(source, sky, ground) {
  try {
    execFileSync('magick', [source, '-flop', '-quality', '92', sky], { stdio: 'pipe' });
    execFileSync('magick', [source, '-gravity', 'south', '-crop', '100%x55%+0+0', '+repage', '-quality', '92', ground], { stdio: 'pipe' });
  } catch (e) { throw new Blocked(`mask-match needs ImageMagick for its photos: ${String(e.stderr || e.message).trim()}`); }
}

const maskNames = () => [...document.querySelectorAll('.mask-list > li .mask-row .name')].map(n => n.textContent.trim());
const maskCount = () => document.querySelectorAll('.mask-list > li').length;
// the mask overlay's alpha at fractions of the photo
const overlayAt = pts => {
  const out = pts.map(() => 0);
  let any = false;
  for (const c of document.querySelectorAll('canvas.mask-tint')) {
    if (!c.width || !c.height) continue;
    any = true;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    pts.forEach(([u, v], n) => { out[n] = Math.max(out[n], d[(Math.floor(v * c.height) * c.width + Math.floor(u * c.width)) * 4 + 3]); });
  }
  return any ? out : null;
};
const px = (p, u, v) => { const i = (Math.floor(v * 64) * 64 + Math.floor(u * 64)) * 4; return p.rgba[i] + p.rgba[i + 1] + p.rgba[i + 2]; };
// the copy dialog: each listed mask's line and check, and whether Copy waits
const dialog = () => ({
  masks: [...document.querySelectorAll('.copy-settings input[data-copy-mask]')].map(i => ({
    name: i.dataset.copyMask, checked: i.checked, line: i.closest('label').textContent.trim() })),
  reading: !!document.querySelector('.copy-settings [role="status"]'),
  copyDisabled: [...document.querySelectorAll('.copy-settings .modal-foot button')].find(b => b.textContent.trim() === 'Copy')?.disabled ?? null,
});
const idle = t => until(() => t.driver.observe(() => !document.querySelector('[data-batch-paste="busy"]')), 'the batch finishes', 180000);

async function brush(t, from, to, n) {
  await click(t, '.create-mask'); await textButton(t, '.shape-menu-list', 'Brush');
  // the size stays for the next brush, whose panel a mask group opened since has folded
  if (n === 1) {
    const size = await reveal(t, rangeSelector('b_size'));
    await t.driver.point(size.x, size.y);
    for (let i = 0; i < 90; i++) {
      const at = +(await t.driver.observe(inspect, rangeSelector('b_size'))).value;
      if (Math.abs(at - 12) < .01) break;
      await t.driver.keys(...Array(Math.min(20, Math.max(1, Math.round(Math.abs(at - 12) / .5)))).fill(at > 12 ? '\uE012' : '\uE014'));
    }
    assert.equal(+(await t.driver.observe(inspect, rangeSelector('b_size'))).value, 12, 'brush size set');
  }
  const b = (await reveal(t, 'svg.mask-svg')).bounds, at = ([u, v]) => ({ x: b.x + b.width * u, y: b.y + b.height * v });
  await t.driver.drag(at(from), at(to));
  await until(async () => (await t.driver.observe(maskCount)) === n, `brush mask ${n}`);
}

// a mask that changes nothing is not kept once a photo is left, so each has an adjustment
async function lift(t, steps) {
  await openMaskGroup(t, 'Tone');
  // click waits for the group to stop sliding: without the slider's focus the arrows change the photo
  await click(t, rangeSelector('l_exposure')); await t.driver.keys(...Array(steps).fill('\uE014'));
  await until(async () => +(await t.driver.observe(inspect, rangeSelector('l_exposure'))).value > .05, 'the mask is lifted');
}

export async function maskMatch(t) {
  await openTool(t, 'masks');
  await brush(t, [.02, .06], [.98, .06], 1);
  await lift(t, 40);
  await settledPhoto(t);
  await t.evidence('mask-match-source');
  await brush(t, [.1, .85], [.4, .85], 2);
  await lift(t, 20);
  await settledPhoto(t);
  const names = await t.driver.observe(maskNames);
  t.measure({ name: 'source-masks', names });

  await click(t, '[data-action="copy-settings"]');
  // the dialog grows, and its buttons move, when the photo's modules are listed
  await until(() => t.driver.observe(() => !!document.querySelector('.copy-settings') && !document.querySelector('.copy-settings').textContent.includes('Reading modules')), 'the modules are listed', 30000);
  await textButton(t, '.copy-settings', 'Check None');
  await until(() => t.driver.observe(() => !document.querySelector('.copy-settings [data-copy-group]:checked')), 'Check None unchecks every group');
  await click(t, '[data-copy-group="masks"]');
  const listed = await until(async () => { const d = await t.driver.observe(dialog); return d.masks.length === 2 && d; }, 'both masks are offered', 30000);
  assert(listed.masks.every(m => !m.checked), 'matching is opt-in');
  assert.equal(listed.copyDisabled, false, 'Copy does not wait for masks nobody matches');
  const [sky, low] = listed.masks.map(m => m.name);
  const box = n => `[data-copy-mask=${JSON.stringify(n)}]`;

  // one mask unchecked while it is read and another checked: Copy waits for it
  await click(t, box(sky));
  const first = await t.driver.observe(dialog);
  await click(t, box(sky)); await click(t, box(low));
  const seen = [], started = Date.now();
  await until(async () => {
    const d = await t.driver.observe(dialog), m = d.masks.find(x => x.name === low);
    seen.push({ ms: Date.now() - started, reading: d.reading, copyDisabled: d.copyDisabled, line: m.line });
    return !d.reading && !d.copyDisabled;
  }, 'the second mask is read', 240000);
  const last = seen.at(-1);
  t.measure({ name: 'queued-read', first, samples: seen.length, waited: seen.filter(s => s.copyDisabled).length, last });
  assert(seen.some(s => s.copyDisabled && s.reading), 'Copy waited for the second mask');
  assert(!last.line.endsWith('match on each photo'), `Copy is free only once the mask is read: ${last.line}`);
  await click(t, box(low)); await click(t, box(sky));
  const read = await until(async () => { const d = await t.driver.observe(dialog); return !d.reading && !d.copyDisabled && d; }, 'the sky mask is read', 240000);
  const line = read.masks.find(m => m.name === sky).line;
  t.measure({ name: 'sky-line', line });
  assert.match(line, /Sky/, 'the brushed sky is read as Sky');
  // the app leaves the Subject model out, and says so, where memory is short
  const notes = await t.driver.observe(() => [...document.querySelectorAll('.copy-settings [role="note"]')].map(e => e.textContent));
  const ran = /"cmd":"ai_mask","kind":"subject"/.test(await t.engineLog());
  t.measure({ name: 'subject-model', ran, notes });
  assert.deepEqual(notes.map(n => /more free memory/.test(n)), ran ? [] : [true], 'the dialog says the Subject model was left out, and only then');
  await t.evidence('mask-match-dialog');
  await textButton(t, '.copy-settings .modal-foot', 'Copy');

  // before the paste, for the pixels it should and should not change
  await click(t, `.filmstrip .thumb[title="${MATCH_SKY}"]`);
  const plain = await settledPhoto(t);
  const other = await reveal(t, `.filmstrip .thumb[title="${MATCH_GROUND}"]`);
  await t.driver.modifiedPoint('\uE009', other.x, other.y);
  await click(t, '[data-action="paste-settings"]');
  const said = await until(() => t.driver.observe(() => [...document.querySelectorAll('.status')].map(e => e.textContent).find(s => /pasted onto|error/i.test(s))), 'the paste reports', 240000);
  await idle(t);
  t.measure({ name: 'paste-status', said });
  assert(said.includes(MATCH_GROUND) && said.includes(sky) && !said.includes(MATCH_SKY), `the message names the photo without sky: ${said}`);

  await openTool(t, 'masks');
  await until(async () => (await t.driver.observe(maskCount)) === 2, 'both masks on the photo with sky');
  const after = await settledPhoto(t);
  const row = (await t.driver.observe(maskNames)).indexOf(sky) + 1;
  await click(t, `.mask-list > li:nth-child(${row}) .mask-row .name`);
  if (!await t.driver.observe(() => !!document.querySelector('.masks-panel .panel-title .panel-action.on'))) await t.driver.keys('o');
  // mirrored: open sky at the left, the summit right of the middle
  const SKY = [.07, .12], SUMMIT = [.58, .17];
  const tint = await until(async () => { const a = await t.driver.observe(overlayAt, [SKY, SUMMIT]); return a && a[0] > 40 && a; }, 'the overlay covers the sky', 30000);
  t.measure({ name: 'pasted-sky', tint, sky: px(after, ...SKY) - px(plain, ...SKY), summit: px(after, ...SUMMIT) - px(plain, ...SUMMIT) });
  await t.evidence('mask-match-pasted');
  assert(tint[1] < 8, `the summit is not covered (${tint[1]})`);
  assert(px(after, ...SKY) > px(plain, ...SKY) + 6, 'this photo\'s own sky is lifted');
  assert(Math.abs(px(after, ...SUMMIT) - px(plain, ...SUMMIT)) <= 6, 'its summit is not');

  // one undo step for the whole paste, kept while the photo stays open
  const saved = async () => Object.fromEntries((await t.sidecarsNamed()).map(x => [x.file, x.text]));
  // (the photo is reopened with the Adjust tool, so Masks is opened again before its list is read)
  const step = async (which, pasted) => {
    await undoRedo(t, which);
    await until(async () => !!(await saved())[`${MATCH_GROUND}.xmp`]?.includes(low) === pasted, `${which} reaches the other photo`, 60000);
    await idle(t); await settledPhoto(t); await openTool(t, 'masks');
    await until(async () => await t.driver.observe(() => !!document.querySelector('.masks-panel .create-mask')) && (await t.driver.observe(maskCount)) === (pasted ? 2 : 0), `${which} changes the open photo's masks`, 30000);
  };
  await step('undo', false);
  await step('redo', true);

  await click(t, `.filmstrip .thumb[title="${MATCH_GROUND}"]`); await settledPhoto(t);
  await openTool(t, 'masks');
  await until(async () => (await t.driver.observe(maskNames)).length > 0, 'the photo without sky has a mask');
  assert.deepEqual(await t.driver.observe(maskNames), [low], 'the photo without sky gets only the other mask');
  await t.evidence('mask-match-no-sky');
}
