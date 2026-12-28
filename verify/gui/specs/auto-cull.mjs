// SPDX-License-Identifier: GPL-3.0-or-later
// Auto Cull in the Culling card: the Blur and Duplicate detection sections, the blocked Very accurate option,
// a blur run, the culling lightbox's Compare view with the review keys, Reset, and a duplicate run.
//
// 47826e4b (Compare 1-6 panes with a full-screen toggle): step h drives the Splits slider through 3, 4, 5
// and 6 and asserts the pane geometry and per-pane decisions the fixture set permits, then drives the
// lightbox's full-screen toggle on and off. A set shows its best frame plus up to splits-1 other frames
// (cullLightbox.ts compareView), so a set of M members shows min(splits, M) panes; the runner copies
// SHARP plus the auto-cull-only WIDE copies make six identical sharp copies,
// so this case exercises genuine 3/4/5/6-pane layouts. The sibling cases keep
// the original three-copy SHARP fixture; they import SHARP/SOFT from here.
import assert from 'node:assert/strict';
import { until, pause } from '../support/webdriver.mjs';
import { click, inspect, reveal, tabTo, assertSegmented } from '../support/controls.mjs';
import { revealCulling } from './culling-panel.mjs';

export const SHARP = [1, 2, 3].map(n => `cull-sharp-0${n}`);
export const WIDE = [4, 5, 6].map(n => `cull-sharp-0${n}`);
export const SOFT = [1, 2].map(n => `cull-soft-0${n}`);
export const NEXT = [1, 2].map(n => `cull-next-0${n}`);
const CTRL = '', ENTER = '', ESC = '', HOME = '', RIGHT = '', DOWN = '';
const LEFT = '\uE012'; // WebDriver ArrowLeft, as an escape beside the literal codes above
const RUN_MS = 180000;

// 77963e38, 526edd36: the decision buttons of Culling Preview (Single's bottom bar and each Compare pane) use
// the cull colors when pressed: Keep green (--cull-keep), Reject red (--cull-reject), Make best yellow
// (--cull-best). Read only: computed colors against the CSS variables the cull badges use
const decisionButtons = scope => {
  const hex = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const rgb = h => { const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h); return m ? `rgb(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)})` : h; };
  const want = { keep: rgb(hex('--cull-keep')), reject: rgb(hex('--cull-reject')), best: rgb(hex('--cull-best')) };
  return { want, buttons: [...document.querySelectorAll(`${scope} .cull-decide .cull-btn`)].map(b => {
    const kind = ['keep', 'reject', 'best'].find(k => b.classList.contains(k));
    return { kind, pressed: b.getAttribute('aria-pressed') === 'true', bg: getComputedStyle(b).backgroundColor, color: getComputedStyle(b).color };
  }) };
};
async function assertDecisionColors(t, scope, pressed, label) {
  const { want, buttons } = await until(async () => {
    const r = await t.driver.observe(decisionButtons, scope);
    return r.buttons.some(b => b.kind === pressed && b.pressed) && r;
  }, `${label}: the ${pressed} button shows pressed`);
  for (const b of buttons.filter(x => x.pressed))
    assert.equal(b.bg, want[b.kind], `${label}: the pressed ${b.kind} button is the cull color ${want[b.kind]} (read ${b.bg})`);
  assert(buttons.filter(x => x.pressed).some(b => b.kind === pressed), `${label}: ${pressed} is pressed`);
  for (const b of buttons.filter(x => !x.pressed))
    assert.notEqual(b.bg, want[b.kind], `${label}: the unpressed ${b.kind} button is not filled with its cull color`);
  assert(want.keep !== want.reject && want.best !== want.keep, `${label}: the three cull colors differ (${JSON.stringify(want)})`);
  return { want, buttons };
}

const section = id => `.culling-card [data-cull-section="${id}"]`;
const go = () => '.culling-card .cull-go';   // the card's one Run, for blur and duplicates together
const resetButton = '.culling-card .panel-title .find-clear';

// a grid tile by its photo's file name (the tile's title begins with it), with its cull verdict and set
const tileOf = name => {
  const el = [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].find(c => c.title.startsWith(name + '.'));
  if (!el) return null;
  const badge = el.querySelector('.cull-badge'), r = el.getBoundingClientRect();
  const group = el.dataset.dropSet ?? /Set (\d+)/.exec(badge?.textContent ?? '')?.[1] ?? null;
  return { id: el.dataset.imgid, title: el.title, x: r.x + r.width / 2, y: r.y + r.height / 2,
    badge: badge ? ['best', 'keep', 'reject'].find(k => badge.classList.contains(k)) : null,
    group: group === 'single' ? null : group, rejectedFlag: el.classList.contains('rejected') };
};
export const tile = (t, name) => t.driver.observe(tileOf, name);
export const allTiles = t => t.driver.observe(() => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')].map(el => {
  const badge = el.querySelector('.cull-badge');
  const group = el.dataset.dropSet ?? /Set (\d+)/.exec(badge?.textContent ?? '')?.[1] ?? null;
  return { name: el.title.split(',')[0], badge: badge ? ['best', 'keep', 'reject'].find(k => badge.classList.contains(k)) : null,
    group: group === 'single' ? null : group, rejectedFlag: el.classList.contains('rejected') };
}));
export const clickTile = async (t, name) => {
  const c = await tile(t, name);
  assert(c, `${name} is in the grid`);
  await click(t, `.filmstrip.grid .thumb[data-imgid="${c.id}"]`);
  await until(() => t.driver.observe(id => document.querySelector(`.filmstrip.grid .thumb[data-imgid="${id}"]`)?.classList.contains('active'), c.id),
    `${name} is selected`);
  return c;
};
const settled = t => until(() => t.driver.observe(() => !document.getAnimations().some(a =>
  a.playState === 'running' && a.effect?.target?.closest?.('.culling-card'))), 'Culling card animations settle');

// the review bar's More menu: Arrange to Folder order or By set, or one of its other items (data-bar)
export async function arrange(t, view) {
  await click(t, '.cull-bar [data-bar="more"]');
  const item = `.cull-bar-menu [data-bar="view-${view}"]`;
  await until(() => t.driver.observe(s => !!document.querySelector(s), item), "the review bar's More menu");
  if (await t.driver.observe(s => document.querySelector(s).getAttribute('aria-checked') === 'true', item)) await t.driver.keys(ESC);
  else await click(t, item);
  await until(() => t.driver.observe(() => !document.querySelector('.cull-bar-menu')), "the review bar's More menu closes");
}
export async function reviewMore(t, action) {
  await click(t, '.cull-bar [data-bar="more"]');
  const item = `.cull-bar-menu [data-bar="${action}"]`;
  await until(() => t.driver.observe(s => !!document.querySelector(s), item), "the review bar's More menu");
  await click(t, item);
}

export async function openCulling(t) {
  await revealCulling(t);
  if (await t.driver.observe(() => document.querySelector('.culling-card .panel-title-label')?.getAttribute('aria-expanded') !== 'true'))
    await click(t, '.culling-card .panel-title-label');
  await until(() => t.driver.observe(() => !!document.querySelector('.culling-card .culling-panel')), 'Culling card is open');
  await settled(t);
}
// the section is inside the card horizontally and nothing in it is clipped sideways
async function assertInside(t, id, label) {
  const r = await t.driver.observe(i => {
    const body = document.querySelector(`.culling-card [data-cull-section="${i}"]`), card = document.querySelector('.culling-card');
    const b = body.getBoundingClientRect(), c = card.getBoundingClientRect();
    // text kept for screen readers only is 1px wide on purpose
    const shown = e => !e.closest('.cull-live, .sr-only') && e.getBoundingClientRect().width > 1;
    const scrolled = [body, ...body.querySelectorAll('*')].filter(shown).filter(e => e.scrollWidth > e.clientWidth + 1
      && getComputedStyle(e).overflowX !== 'visible').map(e => e.className || e.tagName);
    const spill = [...body.querySelectorAll('*')].filter(shown).filter(e => { const x = e.getBoundingClientRect();
      return x.width > 0 && (x.left < c.left - 1 || x.right > c.right + 1); }).map(e => e.className || e.tagName);
    return { inside: b.left >= c.left - 1 && b.right <= c.right + 1, body: [b.left, b.right], card: [c.left, c.right],
      clippedBody: body.scrollWidth > body.clientWidth + 1, scrolled, spill };
  }, id);
  assert(r.inside, `${label}: ${id} body is inside the Culling card horizontally ${JSON.stringify(r)}`);
  assert(!r.clippedBody && r.scrolled.length === 0, `${label}: ${id} body is not clipped horizontally ${JSON.stringify(r)}`);
  assert.equal(r.spill.length, 0, `${label}: nothing in ${id} spills out of the card ${JSON.stringify(r)}`);
}
const badges = t => t.driver.observe(() => document.querySelectorAll('.filmstrip.grid .cull-badge').length);
const failed = t => t.driver.observe(() => !!document.querySelector('.cull-pill .failed, .cull-finish.failed, .cull-run-note.warn'));

// runs one section and waits until every named photo has a verdict and the progress line is gone
export async function run(t, id, label) {
  await until(async () => !(await t.driver.observe(inspect, go()))?.disabled, `${label}: Run is enabled`, 30000);
  await click(t, go());
  // while it runs, the bottom-left activity line is its only progress: no second card or block, no hidden job line
  let extra = null;
  const ended = await until(async () => {
    const f = await failed(t);
    const seen = await t.driver.observe(() => ({
      idle: !document.querySelector('.cull-pill-main') && !!document.querySelector('.cull-badge, .cg-card'),
      extra: document.querySelectorAll('.cull-pill-main').length > 1 ? 'two progress lines'
        : document.querySelector('.cg-fill, .cull-run') ? 'a second progress panel'
        : document.querySelector('.cull-pill-main') && !document.querySelector('.activities .cull-pill-main') ? 'the line is not with the activity lines' : null,
    }));
    extra ??= seen.extra;
    return (f || seen.idle) && { failed: f };
  }, `${label}: the run finishes`, RUN_MS);
  assert(!ended.failed, `${label}: the run did not fail`);
  assert(!extra, `${label}: one progress line (${extra})`);
  // a run that finds sets arranges the grid by set with the rejects folded away: Folder order shows every tile
  await arrange(t, 'folder');
  await until(async () => {
    const tiles = await Promise.all([...SHARP, ...SOFT].map(n => tile(t, n)));
    return tiles.every(x => x?.badge) && 'ok';
  }, `${label}: every test photo has a verdict`, 30000);
}
// Reset: confirms when asked; `cancelFirst` presses Escape on the dialog and checks the plan stays
async function reset(t, { expectConfirm, cancelFirst = false, label }) {
  await click(t, resetButton);
  const read = () => t.driver.observe(() => {
    const d = document.querySelector('.modal-backdrop .modal[role="dialog"]');
    return d ? { title: d.querySelector('h2')?.textContent, text: d.querySelector('.modal-body')?.textContent } : null;
  });
  // without changes Reset clears at once: give a dialog a moment to show before deciding there is none
  const dialog = expectConfirm ? await until(read, `${label}: confirm dialog appears`, 10000)
    : await until(async () => (await read()) || ((await badges(t)) === 0 && 'none'), `${label}: Reset finishes or asks`, 10000).then(d => d === 'none' ? null : d);
  if (expectConfirm) assert(dialog, `${label}: Reset asks first because there are changes`);
  if (dialog) {
    assert.equal(dialog.title, 'Reset culling?', `${label}: dialog title`);
    await t.evidence(`auto-cull-${label}-confirm`);
    if (cancelFirst) {
      await t.driver.keys(ESC);
      await until(() => t.driver.observe(() => !document.querySelector('.modal-backdrop .modal[role="dialog"]')), `${label}: Escape closes the dialog`);
      assert(await badges(t) > 0, `${label}: cancelling keeps the plan shown`);
      assert(!(await t.driver.observe(inspect, resetButton)).disabled, `${label}: Reset stays enabled after cancelling`);
      await click(t, resetButton);
      await until(() => t.driver.observe(() => !!document.querySelector('.modal-backdrop .modal[role="dialog"]')), `${label}: Reset asks again`);
    }
    await click(t, '.modal-backdrop .modal button.danger');
    await until(() => t.driver.observe(() => !document.querySelector('.modal-backdrop .modal[role="dialog"]')), `${label}: dialog closes on confirm`);
  }
  await until(async () => (await badges(t)) === 0, `${label}: the plan is cleared (no cull badges)`);
  await until(async () => (await t.driver.observe(inspect, resetButton)).disabled, `${label}: Reset is disabled again`);
}

// every drawn picture in the lightbox, with its CSS and bitmap size (read-only)
const fitScale = () => [...document.querySelectorAll('.culling-backdrop canvas')].filter(c => c.closest('.lbc-view, .culling-lightbox') && !c.closest('.lbc-strip') && c.width > 1)
  .map(c => { const r = c.getBoundingClientRect(); return { css: [r.width, r.height], pixels: [c.width, c.height], dpr: devicePixelRatio }; });
const upscaled = (list) => list.filter(x => x.css[0] * x.dpr > x.pixels[0] + 2 || x.css[1] * x.dpr > x.pixels[1] + 2);
// the lightbox's photo names: Single's toolbar name, or each Compare pane's name
// (Compare draws no toolbar)
const lightboxNames = () => [...document.querySelectorAll('.culling-backdrop .culling-filename, .culling-backdrop .lbc-name')].map(e => e.textContent);
const pane = (i) => { // read-only view of a Compare pane
  const p = document.querySelectorAll('.lbc-pane')[i];
  if (!p) return null;
  const cv = p.querySelector('.lbc-view canvas');
  let ink = 0;
  if (cv && cv.width > 1 && cv.height > 1) {
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    for (let k = 3; k < d.length; k += 4 * 97) if (d[k] > 0) ink++;
  }
  // 526edd36: a pane names its photo and tag in its label ("name · tag"); the
  // tone is the pressed decision under it
  const [name, ...rest] = (p.getAttribute('aria-label') ?? '').split(' · ');
  const pressed = document.querySelectorAll('.lbc-pane-controls')[i]?.querySelector('.cull-btn[aria-pressed="true"]');
  return { tag: rest.join(' · ') || null, tone: pressed ? ['best', 'keep', 'reject'].find(k => pressed.classList.contains(k)) : null, name: rest.length ? name : null,
    outline: !!p.querySelector('.cull-region'), loaded: ink > 0 };
};
export async function openLightbox(t, name, label) {
  await clickTile(t, name);
  await t.driver.keys('f');
  await until(() => t.driver.observe(lightboxNames).then(n => n.some(x => x.startsWith(name + '.'))), `${label}: F opens ${name} in the lightbox`)
    .catch(async e => {
      const seen = await t.driver.observe(() => { const a = document.activeElement, b = document.querySelector('.culling-backdrop');
        return { active: a ? `${a.tagName}.${a.className}` : null, backdrop: !!b, names: [...document.querySelectorAll('.culling-backdrop .culling-filename, .culling-backdrop .lbc-name')].map(x => x.textContent),
          modals: [...document.querySelectorAll('[role=dialog], .modal-backdrop')].map(x => x.getAttribute('aria-label') ?? x.className) }; });
      throw Error(`${e.message}; seen ${JSON.stringify(seen)}`);
    });
}
export async function closeLightbox(t, label) {
  await t.driver.keys(ESC);
  await until(() => t.driver.observe(() => !document.querySelector('.culling-backdrop')), `${label}: Escape closes the lightbox`);
}
export async function setSplits(t, n) {
  const sel = '.culling-backdrop .lbc-splits input[type="range"]';
  await reveal(t, sel);
  await tabTo(t, sel);
  // Step from the current value with the arrow keys, one press at a time. Home would cross 1, where the
  // lightbox leaves Compare and the slider remounts in the Single toolbar (GridCulling.tsx renders
  // lightboxActions in .culling-toolbar when !compareOn), dropping keyboard focus mid-sequence and
  // stranding the remaining presses on the page.
  const read = () => t.driver.observe(s => {
    const el = document.querySelector(s);
    return el ? Number(el.value) : NaN;
  }, sel);
  let value = await read();
  assert(Number.isInteger(value) && value >= 1 && value <= 6, `the Splits slider reads ${value}`);
  for (let guard = 0; value !== n && guard < 6; guard++) {
    const step = n > value ? 1 : -1;
    await t.driver.keys(step > 0 ? RIGHT : LEFT);
    value += step;
    await until(async () => (await read()) === value, `Splits slider steps to ${value}`, 10000);
  }
  assert.equal(value, n, `Splits slider set to ${n}`);
}
async function showCompare(t, label) {
  const splits = await t.driver.observe(() => document.querySelector('.lbc-splits input[type="range"]')?.value ?? null);
  assert(splits !== null, `${label}: the lightbox has a Splits slider`);
  // nothing in this case chooses Single (1), so Compare (2) is what a review opens with
  assert.equal(splits, '2', `${label}: the lightbox opens in Compare`);
  await until(() => t.driver.observe(() => document.querySelectorAll('.lbc-pane').length === 2), `${label}: Compare shows two panes`);
}
const panesLoaded = (t, label) => until(async () => {
  const a = await t.driver.observe(pane, 0), b = await t.driver.observe(pane, 1);
  return a?.loaded && b?.loaded && [a, b];
}, `${label}: both Compare panes have drawn their photo`, 60000);

// 47826e4b: read-only state of the Compare panes grid and the Splits slider (cullLightbox.ts compareGrid:
// 1-3 panes in one row of n columns, 4 in 2x2, 5-6 in 3x2; styles.css .lbc-panes lays the panes out on
// repeat(var(--lbc-cols), minmax(0, 1fr)) tracks with an 8px gap)
const gridOf = n => (n <= 3 ? [n, 1] : n === 4 ? [2, 2] : [3, 2]);
const PANE_GAP = 8;
const compareState = () => {
  const box = document.querySelector('.culling-backdrop .lbc-panes');
  if (!box) return null;
  const br = box.getBoundingClientRect(), cs = getComputedStyle(box);
  const tracks = s => (s || '').trim().split(/\s+/).filter(Boolean).length;
  const slider = document.querySelector('.culling-backdrop .lbc-splits input[type="range"]');
  const panes = [...box.querySelectorAll('.lbc-pane')].map(p => {
    const r = p.getBoundingClientRect();
    const cv = p.querySelector('.lbc-view canvas');
    let ink = 0;
    if (cv && cv.width > 1 && cv.height > 1) {
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
      for (let k = 3; k < d.length; k += 4 * 97) if (d[k] > 0) ink++;
    }
    // 526edd36: a pane names its photo and tag in its label; the tone is its one pressed decision
    const pressed = p.querySelector('.lbc-pane-controls .cull-btn[aria-pressed="true"]');
    const [name, ...rest] = (p.getAttribute('aria-label') ?? '').split(' · ');
    return { name: rest.length ? name : null, tag: rest.join(' · ') || null,
      tone: pressed ? ['best', 'keep', 'reject'].find(k => pressed.classList.contains(k)) : null,
      buttons: p.querySelectorAll('.lbc-pane-controls .cull-decide .cull-btn').length,
      loaded: ink > 0, rect: { x: r.x, y: r.y, w: r.width, h: r.height } };
  });
  return { value: slider?.value ?? null, valuetext: slider?.getAttribute('aria-valuetext') ?? null,
    count: document.querySelector('.culling-backdrop .lbc-splits-count')?.textContent ?? null,
    cols: box.style.getPropertyValue('--lbc-cols'), rows: box.style.getPropertyValue('--lbc-rows'),
    trackCols: tracks(cs.gridTemplateColumns), trackRows: tracks(cs.gridTemplateRows),
    box: { x: br.x, y: br.y, w: br.width, h: br.height }, panes };
};

// 47826e4b: read-only state of the lightbox's full-screen toggle (GridCulling.tsx lightboxActions and
// styles.css .culling-fullscreen: the backdrop loses its dim, the lightbox loses border, radius and
// shadow, and the reviewing body is sized to the whole window instead of fitLightbox's 90% frame)
const fullscreenState = () => {
  const backdrop = document.querySelector('.culling-backdrop');
  const lightbox = backdrop?.querySelector('.culling-lightbox');
  const body = backdrop?.querySelector('.culling-body');
  const button = [...(backdrop?.querySelectorAll('.culling-actions button') ?? [])]
    .find(b => ['Full screen', 'Exit full screen'].includes(b.getAttribute('aria-label')));
  if (!backdrop || !lightbox || !body || !button) return null;
  const br = body.getBoundingClientRect(), ls = getComputedStyle(lightbox);
  return { label: button.getAttribute('aria-label'), pressed: button.getAttribute('aria-pressed'),
    backdropFull: backdrop.classList.contains('culling-fullscreen'),
    lightboxFull: lightbox.classList.contains('culling-fullscreen'),
    background: getComputedStyle(backdrop).backgroundColor,
    border: ls.borderTopWidth, radius: ls.borderTopLeftRadius,
    body: { w: br.width, h: br.height }, viewport: [window.innerWidth, window.innerHeight] };
};

export async function autoCull(t) {
  // a. the grid, the Culling card, Focus mode
  await until(() => t.driver.observe(n => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length >= n, 6),
    'the test photos are in the folder', 120000);
  if (!await t.driver.observe(() => !!document.querySelector('.filmstrip.grid'))) await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');
  for (const n of [...SHARP, ...SOFT]) await until(async () => !!(await tile(t, n)), `${n} is in the grid`, 60000);
  await click(t, 'button[data-tour="prefs"]');
  const focus = '[data-pref-label="Focus mode"] input.switch';
  await until(() => t.driver.observe(s => !!document.querySelector(s), focus), 'Focus mode setting');
  if (!await t.driver.observe(s => document.querySelector(s).checked, focus)) await click(t, focus);
  await click(t, '.prefs-foot button');
  await until(() => t.driver.observe(() => !document.querySelector('.prefs')), 'Preferences closed');
  await openCulling(t);
  await until(() => t.driver.observe(() => {
    const presets = document.querySelector('.cull-genre');
    const quick = presets?.querySelector('[data-genre="quick"]');
    const general = presets?.querySelector('[data-genre="general"]');
    return quick?.getAttribute('aria-checked') === 'true' && general
      && quick.getBoundingClientRect().bottom <= general.getBoundingClientRect().top + 1;
  }), 'Quick cull starts selected above the shoot types');
  await t.evidence('auto-cull-a-card');
  await click(t, '.cull-genre [data-genre="general"]');

  // b. both Blur and Duplicate options are visible together and stay inside the card
  const strict = '#cull-blur-blur';
  await until(() => t.driver.observe(s => !!document.querySelector(s), strict), 'Blur strictness slider appears inside the card');
  assert((await t.driver.observe(inspect, strict)).visible, 'Blur strictness slider is visible');
  assert(await t.driver.observe(s => !!document.querySelector(s), go()), 'Auto Cull has a Run button');
  const defaultStrictness = await t.driver.observe(s => document.querySelector(s).value, strict);
  await assertInside(t, 'blur', 'Both visible');
  await assertInside(t, 'duplicates', 'Both visible');
  await t.evidence('auto-cull-b-both');

  const chooseType = type => click(t, `.cull-genre [data-genre="${type}"]`);
  const readType = () => t.driver.observe(() => ({
    eyes: !!document.querySelector('[data-cull-section="eyes"]'),
    subject: document.querySelector('#cull-blur-subject')?.value ?? null,
    scope: document.querySelector('.cull-scope')?.textContent,
  }));
  const general = await readType();
  await chooseType('portrait');
  await until(() => t.driver.observe(() => {
    const subject = document.querySelector('#cull-blur-subject');
    const eyes = document.querySelector('#cull-eyes-eyes');
    return subject?.value === 'off' && subject.querySelector('option[value="all"]')?.disabled
      && !!document.querySelector('#cull-blur-subject-need .cull-radio-setup')
      && eyes?.value === 'off' && eyes.querySelector('option[value="on"]')?.disabled
      && !!document.querySelector('#cull-eyes-eyes-need .cull-radio-setup');
  }), 'Portrait shows setup for unavailable subject and closed-eyes models');
  await chooseType('wildlife');
  assert.equal((await readType()).eyes, false, 'Wildlife hides Closed eyes');
  await click(t, strict);
  await t.driver.keys(HOME);
  const wildlifeStrictness = await t.driver.observe(s => document.querySelector(s).value, strict);
  await chooseType('landscape');
  assert.deepEqual(await readType(), { eyes: false, subject: null, scope: general.scope },
    'Landscape hides both optional checks and keeps the same photo scope');
  await chooseType('wildlife');
  assert.equal(await t.driver.observe(s => document.querySelector(s).value, strict), wildlifeStrictness,
    'Wildlife recalls its edited strictness');
  await chooseType('general');
  assert.deepEqual(await readType(), general, 'General restores its own controls and scope');

  // c. Very accurate is blocked without the CLIP model
  const radios = `${section('duplicates')} button[data-tier]`;
  const fastRadio = `${section('duplicates')} button[data-tier="hash"]`;
  const blocked = `${section('duplicates')} button[role="radio"].blocked`;
  await until(() => t.driver.observe(s => !!document.querySelector(s), blocked), 'Very accurate is shown blocked (CLIP is not installed)');
  const info = await t.driver.observe(s => { const b = document.querySelector(s), need = document.getElementById(b.getAttribute('aria-describedby'));
    return { disabledAttr: b.disabled, aria: b.getAttribute('aria-disabled'), checked: b.getAttribute('aria-checked'),
      described: !!document.getElementById(b.getAttribute('aria-describedby')), setUp: !!need?.querySelector('.cull-radio-setup'), need: need?.textContent ?? '' }; }, blocked);
  assert.equal(info.aria, 'true', 'Very accurate is aria-disabled');
  assert(!info.disabledAttr, 'Very accurate stays focusable (not a disabled button)');
  assert.equal(info.checked, 'false', 'Very accurate is not selected');
  assert(info.setUp, 'a Set up button sits under the tier control');
  assert(/Smart search|CLIP/.test(info.need), `the line under it says what is needed: ${info.need}`);
  await t.evidence('auto-cull-c-need-model');
  await click(t, blocked);
  assert.equal(await t.driver.observe(s => document.querySelector(s).getAttribute('aria-checked'), blocked), 'false', 'clicking Very accurate does not select it');
  assert.equal(await t.driver.observe(s => document.querySelectorAll(s + '[aria-checked="true"]').length, radios), 1, 'exactly one tier stays selected');
  // keyboard: arrows move focus onto it without choosing it
  await click(t, fastRadio);
  await t.driver.keys(DOWN, DOWN);
  await until(() => t.driver.observe(s => document.activeElement === document.querySelector(s), blocked), 'arrow keys move focus to Very accurate');
  assert.equal(await t.driver.observe(s => document.querySelector(s).getAttribute('aria-checked'), blocked), 'false', 'focus does not select Very accurate');

  // d. Quick cull is a preset and the standard button starts the run.
  await chooseType('quick');
  await until(() => t.driver.observe(() => {
    const preset = document.querySelector('.cull-genre [data-genre="quick"]');
    const duplicates = document.querySelector('[data-cull-section="duplicates"]');
    return preset?.getAttribute('aria-checked') === 'true'
      && !document.querySelector('#cull-blur-subject, [data-cull-section="eyes"], .cull-pill-main')
      && duplicates?.querySelector('.cull-note')?.textContent === 'Accurate'
      && document.querySelectorAll('.culling-card .cull-go').length === 1;
  }), 'Quick cull selects Accurate and waits for Run Auto Cull');
  await run(t, 'blur', 'Blur run');
  await t.evidence('auto-cull-d-blur-result');
  for (const n of SOFT) assert.equal((await tile(t, n)).badge, 'reject', `${n} (blurred) is a suggested reject`);
  const afterBlur = await allTiles(t);
  // other cases' fixtures add identical copies of the same photo (bm-, cr-, tf-),
  // so the kept photo of the sharp copies' set can be one of those
  const sharpSet = afterBlur.find(x => x.name.startsWith(SHARP[0]))?.group;
  const kept = afterBlur.filter(x => (sharpSet ? x.group === sharpSet : SHARP.some(n => x.name.startsWith(n))) && x.badge !== 'reject');
  assert(kept.length > 0, `the sharp copies' set keeps a photo: ${JSON.stringify(afterBlur)}`);
  assert(afterBlur.every(x => !x.rejectedFlag), 'the cull suggestion did not mark any photo rejected in the library');

  // e. Compare in the lightbox on a soft reject
  const soft = SOFT[0];
  await openLightbox(t, soft, 'Blur');
  await showCompare(t, 'Blur');
  const sw = '.culling-backdrop .cull-switch';
  // 526edd36: Compare keeps the switch in the side panel that its "why" button opens
  const why = '.culling-backdrop button.tool[aria-expanded="false"][aria-label^="Show why Auto Cull decided this"]';
  if (!await t.driver.observe(s => !!document.querySelector(s), sw) && await t.driver.observe(s => !!document.querySelector(s), why)) await click(t, why);
  await until(() => t.driver.observe(s => !!document.querySelector(s), sw), 'the review pane offers the softest-area outline');
  if (await t.driver.observe(s => document.querySelector(s).getAttribute('aria-checked'), sw) !== 'true') await click(t, sw);
  await until(() => t.driver.observe(() => !!document.querySelector('.lbc-pane .cull-region')), 'the softest-area outline is drawn');
  const [left, right] = await panesLoaded(t, 'Blur');
  assert.equal(left.tag, 'Rejected as soft', 'left pane is tagged as the soft reject');
  assert.equal(left.tone, 'reject', 'left tag is in the reject tone');
  assert(left.name.startsWith(soft + '.'), `left pane shows ${soft}, not ${left.name}`);
  assert(left.outline, 'the softest-area outline is on the left pane');
  assert.equal(right.tag, 'Nearest kept frame', 'right pane is the nearest kept frame');
  assert(right.name && !right.name.startsWith('cull-soft'), `right pane shows a sharp photo, not ${right.name}`);
  assert(!right.outline, 'no outline on the kept frame');
  assert.equal(await t.driver.observe(() => document.querySelectorAll('.lbc-pane').length), 2, 'two panes');
  // no picture is upscaled at Fit: each Compare pane shows at most one bitmap pixel per screen pixel
  const compareScales = await t.driver.observe(fitScale);
  assert(compareScales.length >= 2, 'both Compare panes have a canvas');
  assert.deepEqual(upscaled(compareScales), [], `Compare panes are not upscaled at Fit (${JSON.stringify(compareScales)})`);
  await t.evidence('auto-cull-e-compare-blur');
  // 526edd36 (GridCulling.tsx lightboxActions, CullStrip only when !compareOn): Compare draws no one-line strip; the
  // inspector is the side column behind the toolbar's button. The open state is kept across photos, so fold it again
  // here and let f2 check that Single starts with the one-line strip
  assert(await t.driver.observe(() => !document.querySelector('.culling-backdrop .cull-strip') && !!document.querySelector('.culling-backdrop .cull-side')),
    'Compare shows the inspector as the side column, not the one-line strip');
  await click(t, '.culling-backdrop .lbc-header button.tool[aria-expanded="true"]');
  await until(() => t.driver.observe(() => !document.querySelector('.culling-backdrop .cull-side')), 'the Compare inspector button folds the side column');

  // f. X toggles the cull's decision, K keeps; the library flag is untouched
  const verdict = () => tile(t, soft).then(x => x.badge);
  await t.driver.keys('x');
  await until(async () => (await verdict()) === 'keep', 'X turns the soft reject into a keep (cull decision)');
  await t.evidence('auto-cull-f-x-keep');
  await t.driver.keys('x');
  await until(async () => (await verdict()) === 'reject', 'X again puts it back to reject');
  await until(() => t.driver.observe(() => document.querySelectorAll('.lbc-pane').length === 2), 'Compare returns for the reject');
  assert.equal(await t.driver.observe(() => document.querySelector('.lbc-pane:first-child .lbc-pane-controls .cull-decide button:nth-child(2)')?.getAttribute('aria-pressed')), 'true',
    'the soft photo’s Reject button shows pressed again');
  await t.driver.keys('k');
  await until(async () => (await verdict()) === 'keep', 'K keeps the photo (cull decision)');
  await t.evidence('auto-cull-f-k-keep');

  // f2. the inspector folded to one line (Single only); a kept photo of the Blurry photos stop stays in Compare, so choose
  // Single: it shows the photo with Keep, Reject and Make best in the bottom bar, not upscaled at Fit
  await setSplits(t, 1);
  assert(await t.driver.observe(() => !!document.querySelector('.culling-backdrop .cull-strip') && !document.querySelector('.culling-backdrop .cull-side')),
    'the inspector starts folded to one line over the photo');
  await until(() => t.driver.observe(() => !document.querySelector('.lbc-pane') && !!document.querySelector('.culling-bottom-bar .cull-decide')),
    'the kept photo shows in Single view with the decision buttons in the bottom bar');
  const single = await until(async () => { const l = await t.driver.observe(fitScale); return l.length && l; }, 'Single view draws the photo', 60000);
  assert.deepEqual(upscaled(single), [], `Single view is not upscaled at Fit (${JSON.stringify(single)})`);
  const bar = await t.driver.observe(() => {
    const b = document.querySelector('.culling-bottom-bar'), d = b?.querySelector('.cull-decide');
    const br = b?.getBoundingClientRect(), dr = d?.getBoundingClientRect();
    return { buttons: [...(d?.querySelectorAll('button') ?? [])].map(x => x.firstChild.textContent.trim()), inside: !!br && !!dr && dr.right <= br.right + 1 && dr.left >= br.left - 1,
      oneRow: !!br && br.height < 60 };
  });
  assert.deepEqual(bar.buttons, ['Keep', 'Reject', 'Make best'], 'the bottom bar has Keep, Reject and Make best');
  assert(bar.inside && bar.oneRow, `the decision buttons fit in the bottom bar (${JSON.stringify(bar)})`);
  await t.evidence('auto-cull-f2-single-bar');
  // the kept photo's Keep button is the cull green in Single view
  await assertDecisionColors(t, '.culling-bottom-bar', 'keep', 'Single bar');
  // the bar's Reject rejects; Compare is chosen again for the reject, and Single shows the bar again for Keep
  const barReject = '.culling-bottom-bar .cull-decide button:nth-child(2)';
  const rejectAt = await click(t, barReject);
  await until(async () => (await verdict()) === 'reject', 'the bottom bar Reject rejects the photo (cull decision)')
    .catch(async e => {
      // say where a click goes: what is under the pointer, which events a second click makes, and whether it works
      const under = await t.driver.observe(p => { const x = document.elementFromPoint(p.x, p.y);
        return { under: x && `${x.tagName}.${x.className}`, focus: `${document.activeElement?.tagName}.${document.activeElement?.className}` }; }, { x: rejectAt.x, y: rejectAt.y });
      await t.driver.observe(() => { window.__clicks = [];
        for (const k of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'pointercancel', 'click'])
          window.addEventListener(k, ev => window.__clicks.push(`${k}:${ev.target?.tagName}.${ev.target?.className}`), { capture: true }); });
      await click(t, barReject).catch(() => {});
      await pause(1500);
      const again = await t.driver.observe(() => window.__clicks);
      t.measure({ name: 'reject-click', at: { x: rejectAt.x, y: rejectAt.y }, ...under, again, verdictAfterSecondClick: await verdict() });
      const seen = await t.driver.observe(() => ({
        problems: [...document.querySelectorAll('.culling-backdrop .cull-note.warn, [role=alert], .status')].map(x => `${x.className}: ${x.title || x.textContent}`.slice(0, 300)),
        buttons: [...document.querySelectorAll('.culling-bottom-bar .cull-decide button')].map(b => `${b.className} disabled=${b.disabled} pressed=${b.getAttribute('aria-pressed')}`),
        name: document.querySelector('.culling-backdrop .culling-filename')?.textContent ?? null }));
      throw Error(`${e.message}; seen ${JSON.stringify(seen)}`);
    });
  // the view chosen stays: Single until Compare is chosen again
  await setSplits(t, 2);
  await until(() => t.driver.observe(() => document.querySelectorAll('.lbc-pane').length === 2), 'the reject opens in Compare when chosen');
  await assertDecisionColors(t, '.lbc-pane:first-child .lbc-pane-controls', 'reject', 'Compare (blur reject)');
  await t.evidence('auto-cull-f2-compare-reject-colors');
  await setSplits(t, 1);
  await until(() => t.driver.observe(() => !!document.querySelector('.culling-bottom-bar .cull-decide')), 'Single view shows the bottom bar');
  await click(t, '.culling-bottom-bar .cull-decide button:nth-child(1)');
  await until(async () => (await verdict()) === 'keep', 'the bottom bar Keep keeps it again');
  await assertDecisionColors(t, '.culling-bottom-bar', 'keep', 'Single bar after Keep');
  // f3. Why opens the column, the fold button closes it
  await click(t, '.culling-backdrop .cull-why');
  await until(() => t.driver.observe(() => !!document.querySelector('.culling-backdrop .cull-side .cull-factors') && !document.querySelector('.culling-backdrop .cull-strip')),
    'Why opens the inspector column with the reasons');
  await t.evidence('auto-cull-f3-column');
  await click(t, '.culling-backdrop .cull-side .cull-head button');
  await until(() => t.driver.observe(() => !document.querySelector('.culling-backdrop .cull-side') && !!document.querySelector('.culling-backdrop .cull-strip')),
    'the fold button returns the inspector to one line');
  // Compare again, which the later steps expect the lightbox to open with: X brings the slider back, K keeps
  await t.driver.keys('x');
  await until(async () => (await verdict()) === 'reject', 'X rejects it once more');
  await setSplits(t, 2);
  await until(() => t.driver.observe(() => document.querySelectorAll('.lbc-pane').length === 2), 'Compare returns');
  await t.driver.keys('k');
  await until(async () => (await verdict()) === 'keep', 'K keeps it again');
  await closeLightbox(t, 'Blur review');
  assert((await allTiles(t)).every(x => !x.rejectedFlag), 'X and K changed only the cull decision: no photo is rejected in the library');

  // g. Reset with changes: confirm, cancel with Escape, confirm
  await openCulling(t);
  await click(t, strict);
  await t.driver.keys(HOME);
  assert.notEqual(await t.driver.observe(s => document.querySelector(s).value, strict), defaultStrictness, 'strictness was moved off its default');
  assert(!(await t.driver.observe(inspect, resetButton)).disabled, 'Reset is enabled with a plan shown');
  await reset(t, { expectConfirm: true, cancelFirst: true, label: 'Reset 1' });
  await openCulling(t);
  assert.equal(await t.driver.observe(s => document.querySelector(s).value, strict), defaultStrictness, 'Reset puts Strictness back to its default');
  await t.evidence('auto-cull-g-reset');
  await chooseType('general');

  // h. a duplicate run: the sharp copies form one set
  const fast = `${section('duplicates')} button[data-tier="hash"]`;
  await click(t, fast);
  await until(() => t.driver.observe(s => document.querySelector(s).getAttribute('aria-checked') === 'true', fast), 'Fast is selected');
  await run(t, 'duplicates', 'Duplicate run');
  await t.evidence('auto-cull-h-duplicates-result');
  const dups = await allTiles(t);
  const mine = [...SHARP, ...WIDE].map(n => dups.find(x => x.name.startsWith(n)));
  assert(mine.every(x => x?.group), `the sharp copies each belong to a set ${JSON.stringify(mine)}`);
  assert.equal(new Set(mine.map(x => x.group)).size, 1, 'the six sharp copies are in one set');
  const setId = mine[0].group;
  const members = dups.filter(x => x.group === setId);
  const nextSet = NEXT.map(n => dups.find(x => x.name.startsWith(n + '.')));
  assert(nextSet.every(x => x?.group && x.group !== setId), 'the next-set copies are in a separate set');
  assert.equal(nextSet[0].group, nextSet[1].group, 'the next-set copies belong together');
  assert.equal(members.filter(x => x.badge === 'best').length, 1, 'the set has exactly one best');
  assert(members.some(x => x.badge === 'reject'), 'the set has suggested rejects');
  const rejectName = members.find(x => x.badge === 'reject').name.replace(/\.[^.]+$/, '');
  const bestBefore = members.find(x => x.badge === 'best').name;
  await openLightbox(t, rejectName, 'Set');
  await showCompare(t, 'Set');
  const [bestPane, rejPane] = await panesLoaded(t, 'Set');
  assert.equal(bestPane.tag, 'Best of set', 'left pane is the best of the set');
  assert.equal(bestPane.tone, 'best', 'left tag is in the best tone');
  assert.equal(bestPane.name, bestBefore, 'left pane shows the best photo');
  assert(/^Suggested reject/.test(rejPane.tag), `right pane is a suggested reject: ${rejPane.tag}`);
  assert(rejPane.name.startsWith(rejectName + '.'), 'right pane shows the opened reject');
  const strip = await t.driver.observe(() => [...document.querySelectorAll('.lbc-strip .lbc-frame-btn')].map(b => b.querySelector('.lbc-badge')?.className.replace('lbc-badge', '').trim()));
  assert.equal(strip.length, members.length, 'the strip shows every frame of the set');
  assert(strip.includes('best') && strip.includes('reject'), `the strip carries Best and Reject badges ${strip}`);
  await t.evidence('auto-cull-h-compare-set');
  // the lightbox's zoom: Z is 100% in both panes, Space + drag pans them together, Z again is Fit
  const views = () => [...document.querySelectorAll('.lbc-view')].map(v => {
    const c = v.querySelector('canvas');
    return { cw: v.clientWidth, ch: v.clientHeight, w: c?.getBoundingClientRect().width ?? 0, h: c?.getBoundingClientRect().height ?? 0,
      x: v.scrollLeft, y: v.scrollTop, label: document.querySelector('.lbc-actions .zoom-bar')?.textContent ?? null };
  });
  await t.driver.keys('z');
  const zoomed = await until(async () => {
    const v = await t.driver.observe(views);
    return v.length === 2 && v.every(p => p.w > p.cw || p.h > p.ch) && /100\s*%/.test(v[0].label ?? '') && v;
  }, 'Z zooms both Compare panes to 100%');
  await until(async () => {
    const scales = await t.driver.observe(fitScale);
    return scales.length === 2 && upscaled(scales).length === 0;
  }, '100% zoom draws detail-sized bitmaps in both panes', 60000);
  await t.evidence('auto-cull-h-compare-zoomed');
  const box = await t.driver.observe(() => { const r = document.querySelectorAll('.lbc-view')[1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await t.driver.keyDrag(' ', box, { x: box.x - 120, y: box.y - 80 });
  const panned = await until(async () => {
    const v = await t.driver.observe(views);
    return v.every((p, i) => Math.abs(p.x - zoomed[i].x) + Math.abs(p.y - zoomed[i].y) > 40) && v;
  }, 'Space + drag pans both Compare panes');
  assert(panned.every(p => p.w > p.cw || p.h > p.ch), 'the drag pans without leaving 100% (a click would have gone to Fit)');
  await t.driver.keys('z');
  await until(async () => {
    const v = await t.driver.observe(views);
    return v.every(p => p.w <= p.cw + 1 && p.h <= p.ch + 1) && /Fit/.test(v[0].label ?? '') && 'ok';
  }, 'Z again fits both panes');
  // each pane holds its decisions and a crispness note
  const actions = '.lbc-pane:last-child .lbc-pane-controls .cull-decide';
  assert.equal(await t.driver.observe(() => document.querySelectorAll('.lbc-pane .lbc-pane-controls .cull-decide').length), 2,
    'each displayed photo has its own decisions');
  await click(t, `${actions} button:first-child`);
  await until(async () => (await tile(t, rejectName)).badge === 'keep', 'the right photo’s Keep changes its proposal');
  await assertDecisionColors(t, '.lbc-pane.active .lbc-pane-controls', 'keep', 'Compare (set) after Keep');
  await t.evidence('auto-cull-h-keep-colors');
  assert.equal((await t.driver.observe(pane, 0)).name, bestBefore, 'keeping the right photo leaves the Best frame in place');
  await click(t, `${actions} button:nth-child(2)`);
  await until(async () => (await tile(t, rejectName)).badge === 'reject', 'the right photo’s Reject changes its proposal');
  await assertDecisionColors(t, '.lbc-pane.active .lbc-pane-controls', 'reject', 'Compare (set) after Reject');
  await t.evidence('auto-cull-h-reject-colors');
  await t.driver.keys('b');
  await until(async () => (await t.driver.observe(pane, 0))?.name?.startsWith(rejectName + '.'), 'B makes the active photo the best (left pane changes)');
  assert.notEqual((await t.driver.observe(pane, 0)).name, bestBefore, 'the left pane no longer shows the old best');
  await assertDecisionColors(t, '.lbc-pane.active .lbc-pane-controls', 'best', 'Compare (set) after Make best');
  await t.evidence('auto-cull-h-made-best');
  const nextButton = await t.driver.observe(() => {
    // 526edd36: the button is a .culling-set-button at the end of .lbc-review (the footer's last block);
    // Compare has the same check mark as Single's button since 585420f2 (GridCulling.tsx nextSet)
    const button = document.querySelector('.lbc-actions .lbc-review .culling-set-button');
    return { label: button?.textContent.trim(), shortcut: button?.title,
      check: !!button?.querySelector('.culling-next-check'), arrow: !!button?.querySelector('.culling-set-arrow'),
      atEnd: button === document.querySelector('.lbc-actions .lbc-review')?.lastElementChild
        && document.querySelector('.lbc-actions .lbc-review') === document.querySelector('.lbc-actions')?.lastElementChild };
  });
  assert.equal(nextButton.label, 'Reviewed');
  assert.match(nextButton.shortcut, /Ctrl\+Enter/);
  assert(nextButton.check && nextButton.arrow && nextButton.atEnd, `the advance button is at the end of the Compare footer, with a check mark and an arrow (${JSON.stringify(nextButton)})`);
  // every frame of Compare's strip shows its photo
  const frames = await until(async () => {
    const r = await t.driver.observe(() => [...document.querySelectorAll('.lbc-strip canvas')].map(c => {
      let lit = 0;
      try { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 3; i < d.length; i += 4 * 97) if (d[i] > 0) lit++; } catch { lit = -1; }
      return { title: c.parentElement?.title, w: c.width, h: c.height, lit };
    }));
    return r.length && r.every(f => f.lit > 0) ? r : null;
  }, 'every Compare strip frame shows its photo', 10000).catch(async e => {
    const r = await t.driver.observe(() => [...document.querySelectorAll('.lbc-strip canvas')].map(c => ({ title: c.parentElement?.title, w: c.width, h: c.height })));
    throw new Error(`${e.message} ${JSON.stringify(r)}`);
  });
  assert(frames.length > 1);

  // 47826e4b: drive the Splits slider through 3, 4, 5 and 6. The open photo is the set's best (B above),
  // so compareView shows the best plus up to splits-1 other frames: min(splits, members.length) panes.
  // Where the fixture set caps the pane count below the slider value, that cap is asserted and recorded.
  for (const n of [3, 4, 5, 6]) {
    const want = Math.min(n, members.length);
    await setSplits(t, n);
    const seen = await until(async () => {
      const s = await t.driver.observe(compareState);
      // the count label is React-rendered, so requiring it also waits out the state render: the range
      // input's own DOM value moves natively on the key press, before React re-renders the panes
      return s && s.value === String(n) && s.count === String(n)
        && s.panes.length === want && s.panes.every(p => p.loaded) ? s : null;
    }, `Splits ${n}: ${want} Compare panes drawn`, 60000);
    assert.equal(seen.value, String(n), `Splits ${n}: the slider holds ${n}`);
    assert.equal(seen.count, String(n), `Splits ${n}: the count label reads ${n}`);
    assert.equal(seen.valuetext, `${n} photos (Compare)`, `Splits ${n}: the slider's value text names ${n} photos`);
    // the grid follows the panes actually shown (compareGrid of the pane count, not of the slider value)
    const [cols, rows] = gridOf(want);
    assert.equal(Number(seen.cols), cols, `Splits ${n}: the panes grid declares ${cols} columns`);
    assert.equal(Number(seen.rows), rows, `Splits ${n}: the panes grid declares ${rows} rows`);
    assert.equal(seen.trackCols, cols, `Splits ${n}: ${cols} column tracks are laid out`);
    assert.equal(seen.trackRows, rows, `Splits ${n}: ${rows} row tracks are laid out`);
    // geometry: every pane fills its equal grid cell inside the container, and no two panes overlap
    const cellW = (seen.box.w - PANE_GAP * (cols - 1)) / cols;
    const cellH = (seen.box.h - PANE_GAP * (rows - 1)) / rows;
    for (const p of seen.panes) {
      assert(p.rect.x >= seen.box.x - 1 && p.rect.x + p.rect.w <= seen.box.x + seen.box.w + 1
        && p.rect.y >= seen.box.y - 1 && p.rect.y + p.rect.h <= seen.box.y + seen.box.h + 1,
      `Splits ${n}: pane ${p.name} lies inside the panes grid (${JSON.stringify(p.rect)} vs ${JSON.stringify(seen.box)})`);
      assert(Math.abs(p.rect.w - cellW) <= 2 && Math.abs(p.rect.h - cellH) <= 2,
        `Splits ${n}: pane ${p.name} fills its grid cell (${p.rect.w}x${p.rect.h} vs ${cellW.toFixed(1)}x${cellH.toFixed(1)})`);
    }
    for (let i = 0; i < seen.panes.length; i++) for (let j = i + 1; j < seen.panes.length; j++) {
      const a = seen.panes[i].rect, b = seen.panes[j].rect;
      assert(a.x + a.w <= b.x + 1 || b.x + b.w <= a.x + 1 || a.y + a.h <= b.y + 1 || b.y + b.h <= a.y + 1,
        `Splits ${n}: panes ${i} and ${j} do not overlap`);
    }
    // decisions: the best frame leads with Make best pressed, and every pane keeps its own three buttons
    assert.equal(seen.panes[0].tag, 'Best of set', `Splits ${n}: the best frame leads the panes`);
    assert.equal(seen.panes[0].tone, 'best', `Splits ${n}: the leading pane's Make best is pressed`);
    for (const p of seen.panes) {
      assert.equal(p.buttons, 3, `Splits ${n}: pane ${p.name} keeps Keep, Reject and Make best`);
      assert(p.tone && p.name && p.tag, `Splits ${n}: pane ${p.name} shows its name, tag and decision`);
    }
    if (want < n) t.measure({ name: `auto-cull-splits-${n}`, status: 'capped', panes: want, slider: n, members: members.length,
      reason: `the set has ${members.length} members, so Compare shows ${want} panes at Splits ${n}; ${n} distinct panes need a set of ${n} members (central fixture support: more identical sharp copies)` });
    await t.evidence(`auto-cull-h-splits-${n}`);
    // a pane can pass the drawn check and still be black in the screenshot: capture again a moment later
    if (n === 6) {
      await pause(1500);
      const later = await t.driver.observe(compareState);
      console.log('SPLITS-6 later', JSON.stringify(later.panes.map(p => `${p.name}:${p.loaded ? 'drawn' : 'blank'}`)));
      await t.evidence('auto-cull-h-splits-6-later');
      // read only: the brightest color and the box of each pane's canvas (alpha alone counts a black bitmap as drawn)
      console.log('SPLITS-6 canvases', JSON.stringify(await t.driver.observe(() => [...document.querySelectorAll('.lbc-pane')].map(p => ({
        name: p.getAttribute('aria-label')?.split(' \u00b7 ')[0],
        canvases: [...p.querySelectorAll('.lbc-view canvas')].map(c => {
          let max = 0;
          if (c.width > 1 && c.height > 1) {
            const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
            for (let k = 0; k < d.length; k += 4 * 97) max = Math.max(max, d[k], d[k + 1], d[k + 2]);
          }
          const r = c.getBoundingClientRect(), v = c.closest('.lbc-view');
          return { pixels: [c.width, c.height], css: [Math.round(r.width), Math.round(r.height)], at: [Math.round(r.x), Math.round(r.y)], scroll: [v.scrollLeft, v.scrollTop], opacity: getComputedStyle(c).opacity, visibility: getComputedStyle(c).visibility, max };
        }),
      })))));
    }
  }
  // restore the two-pane Compare the following steps expect, with the best frame still leading
  await setSplits(t, 2);
  await until(() => t.driver.observe(() => document.querySelectorAll('.lbc-pane').length === 2), 'Compare returns to two panes');
  assert((await t.driver.observe(pane, 0)).name.startsWith(rejectName + '.'), 'the best frame still leads after the splits walk');

  // 47826e4b: the lightbox's full-screen toggle grows the review to the whole window and back. The button
  // also asks the native window for simple fullscreen (commands.previewFullscreen); only the webview's
  // own state is asserted here, and the toggle is driven back off before the review continues.
  const fsButton = label => `.culling-backdrop .culling-actions button[aria-label="${label}"]`;
  const before = await until(async () => {
    const s = await t.driver.observe(fullscreenState);
    return s && s.label === 'Full screen' && s.pressed === 'false' && !s.backdropFull && s;
  }, 'the full-screen button starts unpressed');
  assert(!before.lightboxFull, 'the lightbox starts out of full screen');
  await click(t, fsButton('Full screen'));
  const fsOn = await until(async () => {
    const s = await t.driver.observe(fullscreenState);
    return s && s.pressed === 'true' && s.label === 'Exit full screen' && s.backdropFull && s.lightboxFull
      && s.border === '0px' && s.radius === '0px' && s.background !== before.background
      && Math.abs(s.body.w - s.viewport[0]) <= 4 && Math.abs(s.body.h - s.viewport[1]) <= 4
      && s.body.w > before.body.w + 4 && s;
  }, 'full screen grows the review to the whole window', 15000);
  assert(fsOn.body.w > before.body.w + 4, `the review frame grows (${before.body.w} -> ${fsOn.body.w})`);
  await t.evidence('auto-cull-h-fullscreen');
  assert.equal(await t.driver.observe(() => document.querySelectorAll('.lbc-pane').length), 2, 'the Compare panes stay open in full screen');
  await click(t, fsButton('Exit full screen'));
  await until(async () => {
    const s = await t.driver.observe(fullscreenState);
    if (!s) return null;
    // culling.ts fitLightbox: the fitted frame is 90% of the window, at most 32px smaller
    const fitW = Math.max(1, Math.min(s.viewport[0] * .9, s.viewport[0] - 32));
    const fitH = Math.max(1, Math.min(s.viewport[1] * .9, s.viewport[1] - 32));
    return s.pressed === 'false' && s.label === 'Full screen' && !s.backdropFull && !s.lightboxFull
      && s.border === '1px' && s.radius === '12px' && s.background === before.background
      && Math.abs(s.body.w - fitW) <= 4 && Math.abs(s.body.h - fitH) <= 4 && s;
  }, 'leaving full screen restores the fitted review frame', 15000);
  await until(() => t.driver.observe(() => document.querySelectorAll('.lbc-pane').length === 2), 'the Compare panes are back after full screen');

  // More opens its menu over the lightbox, for the right-hand photo; Escape closes the menu, not the lightbox
  await click(t, '.lbc-actions .lbc-more');
  await until(() => t.driver.observe(() => !!document.querySelector('.cg-menu .cg-ask')), 'More opens its menu over the lightbox');
  await t.evidence('auto-cull-h-more');
  await t.driver.keys(ESC);
  await until(() => t.driver.observe(() => !document.querySelector('.cg-menu')), 'Escape closes the More menu');
  assert.equal(await t.driver.observe(() => document.querySelectorAll('.lbc-pane').length), 2, 'the lightbox stays open under the menu');
  await closeLightbox(t, 'Set review');
  assert.equal(await t.driver.observe(() => document.querySelectorAll('.cg-viewer').length), 0, 'the grid has no inline set viewer');
  assert((await allTiles(t)).every(x => !x.rejectedFlag), 'the set review changed no library flags');
  await arrange(t, 'set');
  const card = `.cg-card[data-drop-set="${setId}"] .cg-card-image`;
  await until(() => t.driver.observe(s => !!document.querySelector(s + ' canvas')?.width, card), 'By set shows the set card preview');
  if (await t.driver.observe(s => document.querySelector(s).getAttribute('aria-expanded') === 'false', card)) await click(t, card);
  const drawer = `.cg-drawer-head[data-drop-set="${setId}"]`;
  await until(() => t.driver.observe(s => !!document.querySelector(s), drawer), 'the set opens its inline drawer');
  assert.equal(await t.driver.observe(() => document.querySelectorAll('.cg-drawer-head').length), 1, 'only one drawer is open');
  const sort = `${drawer} .cg-sort`;
  await assertSegmented(t, sort, 'group');
  await click(t, `${sort} button:last-child`);
  assert.equal(await t.driver.observe(s => document.querySelector(s).getAttribute('aria-pressed'), `${sort} button:last-child`), 'true', 'Time sort is active');
  await click(t, `${sort} button:first-child`);
  const rejectCount = () => t.driver.observe(id => document.querySelectorAll(`.filmstrip.grid .thumb.cull-dim[data-drop-set="${id}"]`).length, setId);
  assert(await rejectCount() > 0, 'the open drawer shows its rejected frames');
  await click(t, `${drawer} .cg-rejects`);
  await until(async () => (await rejectCount()) === 0, 'hiding rejects removes their drawer frames');
  await click(t, `${drawer} .cg-rejects`);
  await until(async () => (await rejectCount()) > 0, 'showing rejects restores their drawer frames');
  await t.evidence('auto-cull-compact-drawer');
  await arrange(t, 'folder');
  await until(() => t.driver.observe(() => !document.querySelector('.cg-card')), 'Folder order hides the set cards');
  // in Folder order, a double-click on a photo of the review opens it in the lightbox, not the editor
  const again = await tile(t, rejectName);
  await click(t, `.filmstrip.grid .thumb[data-imgid="${again.id}"]`, 2);
  await until(() => t.driver.observe(lightboxNames).then(n => n.some(x => x.startsWith(rejectName + '.'))), 'a double-click opens the photo in the lightbox');
  await closeLightbox(t, 'Double-click');
  // The drawer's Compare action opens the set comparison with the best first.
  await arrange(t, 'set');
  if (await t.driver.observe(s => document.querySelector(s).getAttribute('aria-expanded') === 'false', card)) await click(t, card);
  await click(t, `${drawer} .cg-compare`);
  await showCompare(t, 'Drawer Compare');
  const [drawerBest] = await panesLoaded(t, 'Drawer Compare');
  assert.equal(drawerBest.tone, 'best', 'the drawer opens Culling Preview with the best frame first');
  await t.evidence('auto-cull-compact-compare');
  await t.driver.chord(CTRL, ENTER);
  await until(async () => { const names = await t.driver.observe(lightboxNames); return nextSet.some(x => names.includes(x.name)); }, 'Ctrl+Enter opens the next unreviewed set');
  await t.evidence('auto-cull-h-reviewed');
  await setSplits(t, 1);
  await until(() => t.driver.observe(() => !!document.querySelector('.culling-bottom-bar .cull-decide')), 'Single view is visible');
  await click(t, '.culling-bar-end .culling-set-button');
  // the last set leads to the Blurry photos stop when photos in no set were rejected for blur (this fixture's soft photos);
  // otherwise it closes the lightbox back to the grid
  await until(() => t.driver.observe(() => !document.querySelector('.culling-backdrop') || !!document.querySelector('[data-blur-checked]')),
    'the visible Reviewed button in Single leads to the Blurry photos stop, or back to the grid');
  if (await t.driver.observe(() => !!document.querySelector('[data-blur-checked]'))) {
    await t.evidence('auto-cull-h-blurry-stop');
    await click(t, '.culling-bar-end [data-blur-checked]');
    await until(() => t.driver.observe(() => !document.querySelector('.culling-backdrop')), 'Checked, back to grid closes the lightbox');
  }

  // i. Reset again
  await reset(t, { expectConfirm: false, label: 'Reset 2' });
  await openCulling(t);
  assert.equal(await t.driver.observe(s => document.querySelector(s).value, strict), defaultStrictness, 'options are at their defaults');
  await t.evidence('auto-cull-i-reset');
  t.measure({ name: 'auto-cull', sharp: SHARP.length, soft: SOFT.length, setSize: members.length });
}

export async function autoCullLearning(t) {
  const preference = '[data-pref-label="Learn from my reviews"]';
  const prefs = 'button[data-tour="prefs"]';
  const closePrefs = () => click(t, '.prefs-foot button');
  const status = (text) => until(() => t.driver.observe((s, word) =>
    document.querySelector(s + ' .pref-hint')?.textContent.includes(word), preference, text), text);
  const dot = '.cg-card .cg-dot';
  const undo = () => reviewMore(t, 'undo-edit');
  const redo = () => reviewMore(t, 'redo-edit');

  await click(t, prefs);
  await status('Off');
  assert.equal((await t.driver.observe(inspect, preference + ' input')).checked, false);
  await click(t, preference + ' input');
  await status('In use, learned from 48 reviewed sets');
  await closePrefs();

  await t.driver.keys('g');
  await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');
  await openCulling(t);
  await run(t, 'quick', 'Personalized Quick cull');
  const name = await until(() => t.driver.observe(() =>
    document.querySelector('.filmstrip.grid .thumb:has(.cull-badge.best)')?.title.replace(/\.[^.]+$/, '')),
    'Best photo in the duplicate set');
  await clickTile(t, name);
  await t.driver.keys('f');
  await until(() => t.driver.observe(() => !!document.querySelector('.culling-backdrop')), 'personalized review opens');
  if (await t.driver.observe(() => document.querySelector('.lbc-splits input[type="range"]')?.value !== '1'))
    await setSplits(t, 1);
  if (!await t.driver.observe(() => !!document.querySelector('.cull-factors')))
    await click(t, '.cull-why');
  await until(() => t.driver.observe(() => [...document.querySelectorAll('.cull-factors strong')].some(e => e.textContent === 'Your reviews')), 'Your reviews explanation');
  await t.evidence('learning-why');
  await closeLightbox(t, 'Personalized review');
  await arrange(t, 'set');
  await until(() => t.driver.observe(s => !!document.querySelector(s), dot), 'set review control');
  await click(t, dot);
  // a reviewed set leaves To review for the folded Reviewed section
  await until(() => t.driver.observe(() => !!document.querySelector('.cg-section[data-section="done"] button[aria-expanded="false"]')), 'set marked reviewed');
  await click(t, prefs);
  await status('learned from 49 reviewed sets');
  await closePrefs();

  await undo();
  await click(t, prefs);
  await status('learned from 48 reviewed sets');
  await closePrefs();
  await redo();
  await click(t, prefs);
  await status('learned from 49 reviewed sets');

  const backupButton = '[data-pref-label="Backup"] .pref-control button:first-child';
  const closeBackup = () => click(t, '.backup-dialog .modal-foot button:first-child');
  const backupRow = () => t.driver.observe(() => {
    const labels = [...document.querySelectorAll('.backup-dialog label')];
    return labels.findIndex(e => e.querySelector('span')?.textContent === 'Auto Cull learning') + 1;
  });
  await click(t, backupButton);
  const index = await until(backupRow, 'Auto Cull learning backup selection');
  // each row is its own box since People added a note under one of them
  const checkbox = `.backup-dialog [role="group"] > div:nth-child(${index}) input`;
  assert.equal((await t.driver.observe(inspect, checkbox)).checked, true);
  await click(t, checkbox);
  assert.equal((await t.driver.observe(inspect, checkbox)).checked, false);
  await t.evidence('learning-backup-selection');
  await closeBackup();
  await closePrefs();

  await undo();
  await click(t, prefs);
  await status('learned from 48 reviewed sets');
  await click(t, preference + ' button.btn');
  await status('Nothing yet');
  await t.evidence('learning-forgotten');
  await closePrefs();
  await redo();
  await click(t, prefs);
  await status('Nothing yet');
  await click(t, backupButton);
  await until(() => t.driver.observe(() => !!document.querySelector('.backup-dialog [role="group"]')), 'backup selections load');
  assert.equal(await backupRow(), 0, 'no learning component after Forget and redo');
  await closeBackup();
  await closePrefs();
}
