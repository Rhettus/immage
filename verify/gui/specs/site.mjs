// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
//
// Screenshots for the website (Rhettus/immage-site), taken through the
// same app-only WebDriver session as every other case: real pointer and
// keyboard input on the dedicated test app, webview screenshots only.
// Each shot is independent; one that cannot be reached is recorded and
// skipped rather than failing the others. The photo canvas bounds are
// measured with every shot so a before/after pair can be cropped to the
// photo alone.
import { openFind, category } from './find.mjs';
import { click, reveal, inspect, rangeSelector, openTool } from '../support/controls.mjs';
import { resetAll, panel, textButton, openMaskGroup, choose } from '../support/scenario.mjs';
import { until, pause } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';
import { revealCulling } from './culling-panel.mjs';
import { arrange } from './auto-cull.mjs';
import { hideInfo as hideInfoKeys, pathFree } from '../support/privacy.mjs';

const canvasBounds = () => {
  const c = document.querySelector('canvas.layer.sharp');
  const r = c?.getBoundingClientRect();
  return r && { x: r.x, y: r.y, width: r.width, height: r.height, scale: devicePixelRatio };
};

// The runner withholds any screenshot that shows a path; here a hidden
// photo info is required, so a shot fails loudly instead.
async function hideInfo(t) {
  if (!await hideInfoKeys(t.driver)) throw Error('photo info overlay still shown');
}

const boundsOf = s => {
  const r = document.querySelector(s)?.getBoundingClientRect();
  return r && { x: r.x, y: r.y, width: r.width, height: r.height, scale: devicePixelRatio };
};

// `element`: also measure that element, for a guide image cropped to it
// `settled: false` for a dialog that covers the photo
async function shot(t, label, element, { settled = true } = {}) {
  if (settled) await settledPhoto(t);
  await hideInfo(t);
  await pause(400); // let panel transitions finish
  const path = await pathFree(t.driver);
  if (path) throw Error(`${path}; shot not taken`);
  await t.evidence(label);
  t.measure({ name: label, canvas: await t.driver.observe(canvasBounds),
    ...(element && { element: await t.driver.observe(boundsOf, element) }) });
}

// open a left-panel card by its title, if it is closed
async function card(t, selector) {
  if (!await t.driver.observe(s => document.querySelector(`${s} > .panel-title`)?.classList.contains('open'), selector))
    await click(t, `${selector} > .panel-title`);
  await pause(400);
}

// a few Basic moves, so the photo and its history show an edit
async function edit(t) {
  await tool(t, 'adjust');
  await panel(t, 'basic');
  for (const [id, value] of [['contrast', 22], ['highlights', -45], ['shadows', 35], ['vibrance', 28]]) {
    try { await slide(t, id, value); } catch (error) { t.measure({ name: `edit-${id}`, skipped: error.message.split('\n')[0] }); }
  }
  await settledPhoto(t);
}

// Drag a range control to a value through its visible track.
async function slide(t, id, target) {
  const s = await reveal(t, rangeSelector(id));
  const { x, y, width, height } = s.bounds;
  const at = v => ({ x: x + 8 + (width - 16) * (v - s.min) / (s.max - s.min), y: y + height / 2 });
  await t.driver.drag(at(Number(s.value)), at(target));
  await until(async () => Math.abs(Number((await t.driver.observe(inspect, rangeSelector(id))).value) - target)
    <= Math.max((s.max - s.min) * .04, s.step || 0), `${id} near ${target}`);
}

// A tool panel opens at the previous panel's scroll offset; wheel the
// shared side panel back to its top so each shot starts there.
async function panelsTop(t) {
  for (let i = 0; i < 20; i++) {
    const s = await t.driver.observe(() => {
      const p = document.querySelector('.right .panels'), r = p?.getBoundingClientRect();
      return r && { x: r.right - 6, y: r.top + r.height / 2, top: p.scrollTop };
    });
    if (!s || s.top <= 0) return;
    await t.driver.wheel(s.x, s.y, -600);
    await pause(150);
  }
  throw Error('side panel did not scroll to its top');
}

// open a tool; its button closes it again when it is already open
async function tool(t, name) {
  await panelsTop(t);
  await openTool(t, name);
  await pause(300);
  await panelsTop(t);
}

// SITE_SHOTS=masks,heal runs only those steps (for a retake).
const only = process.env.SITE_SHOTS?.split(',').map(s => s.trim()).filter(Boolean);

async function attempt(t, name, fn) {
  if (only && !only.includes(name)) return;
  try { await fn(); }
  catch (error) {
    t.measure({ name, skipped: error.message.split('\n')[0] });
    try { await t.driver.keys('\uE00C'); } catch {} // Escape out of any open tool
  }
}

export async function siteShots(t) {
  // The window is floated and sized from outside the runner (an authorized,
  // app-only desktop step); wait until this webview has that size.
  let last, stable = 0;
  const size = await until(async () => {
    const now = await t.driver.observe(() => `${innerWidth}x${innerHeight}`);
    stable = now === last ? stable + 1 : 0; last = now;
    return stable >= 5 && Number(now.split('x')[0]) >= 1200 && now;
  }, 'a stable, sized window', 60000);
  t.measure({ name: 'viewport', size });
  await settledPhoto(t);
  await hideInfo(t);

  // Guide screenshots (app/docs/images), first launch first while the
  // app is as it opens.
  // the photo the edit steps work on: the grid steps select others, and
  // Find's filters can leave a black and white copy open
  let home = null;
  const activeName = () => t.driver.observe(() => document.querySelector('.filmstrip .thumb.active[data-imgid]')?.title.split(',')[0] ?? null);
  const reopen = async () => {
    if (!home) return;
    const id = await t.driver.observe(n => [...document.querySelectorAll('.filmstrip .thumb[data-imgid]')]
      .find(el => el.title.split(',')[0] === n)?.dataset.imgid, home);
    if (!id) return;
    const a = await reveal(t, `.filmstrip .thumb[data-imgid="${id}"]`);
    await t.driver.point(a.x, a.y);
    await until(async () => (await activeName()) === home, `${home} is open again`);
  };

  await attempt(t, 'first-launch', async () => { await shot(t, 'first-launch'); });

  await attempt(t, 'library-folders', async () => {
    await card(t, '.folders-panel');
    await shot(t, 'library-folders', '.folders-panel');
  });

  // Label and rate the folder's copies (the runner adds them for this
  // step), two in black and white, then the grid.
  await attempt(t, 'library-grid', async () => {
    const marks = [['5', '6'], ['4', 'bw'], ['x'], ['3', '8'], ['2', 'bw'], ['4']];
    for (const [i, keys] of marks.entries()) {
      for (const k of keys) {
        if (k === 'bw') { await tool(t, 'adjust'); await textButton(t, await panel(t, 'basic'), 'B&W'); }
        else await t.driver.keys(k);
        await pause(250);
      }
      // by its thumbnail: after B&W the arrow keys belong to that control
      if (i < marks.length - 1) {
        const next = await t.driver.observe(() => {
          const all = [...document.querySelectorAll('.filmstrip .thumb[data-imgid]')];
          return all[all.findIndex(e => e.classList.contains('active')) + 1]?.dataset.imgid;
        });
        const a = await reveal(t, `.filmstrip .thumb[data-imgid="${next}"]`);
        await t.driver.point(a.x, a.y);
        await until(() => t.driver.observe(id => document.querySelector('.filmstrip .thumb.active[data-imgid]')?.dataset.imgid === id, next), 'the next photo');
        await settledPhoto(t);
      }
    }
    await t.driver.keys('g');
    await until(() => t.driver.observe(() => !!document.querySelector('.filmstrip.grid')), 'grid view');
    await pause(2500); // thumbnails
    await shot(t, 'library-grid');
    await t.driver.keys('g');
    await until(() => t.driver.observe(() => !document.querySelector('.filmstrip.grid')), 'loupe view');
  });

  // Find in the grid, as the right-hand column in the sidebar's place,
  // with a rating and a file type chip on (selectors as in specs/find.mjs).
  // Filters are cleared and the loupe restored afterwards for the steps that follow.
  await attempt(t, 'find', async () => {
    const pop = '.find-pop', grid = '.filmstrip.grid';
    const present = s => t.driver.observe(q => !!document.querySelector(q), s);
    const photos = () => t.driver.observe(() => document.querySelectorAll('.filmstrip .thumb[data-imgid]').length);
    const cleanUp = async () => {
      try {
        if (await t.driver.observe(() => document.querySelector('.find-pop .find-clear')?.disabled === false)) await click(t, '.find-pop .find-clear');
        await pause(800);
        await reopen();
        if (await present(grid)) { await t.driver.keys('g'); await until(async () => !await present(grid), 'loupe view'); }
      } catch {}
    };
    try {
      home ??= await activeName();
      if (!await present(grid)) await t.driver.keys('g');
      await until(() => present(grid), 'grid view');
      await pause(1500); // thumbnails
      const all = await photos();
      await openFind(t);
      await until(() => present(pop), 'Find in the right-hand column');
      await pause(400);
      await category(t, 'Rating & flags');
      await click(t, `${pop} .fe-stars button[aria-label="3 stars and up"]`);
      await until(async () => await t.driver.observe(() => document.querySelectorAll('.find-pop .fr-row.on').length) >= 1, 'rating row on');
      await category(t, 'File type');
      await click(t, `${pop} .fr-editor .filter-ticks button`);
      await until(async () => await t.driver.observe(() => document.querySelectorAll('.find-pop .fr-row.on').length) >= 2, 'file type row on');
      // then the ISO range, left open at its full range
      await category(t, 'Exposure');
      await until(() => present(`${pop} .fr-editor .range-thumb[data-side="max"]`), 'the ISO slider');
      const kept = await photos();
      if (kept < 3 || kept >= all) throw Error(`filters left ${kept} of ${all} photos`);
      await shot(t, 'find', pop);
    } finally { await cleanUp(); }
  });

  // Auto Cull on the burst the runner copies in (SITE_BURST): select the
  // burst, run, and shoot the review by set. The plan is reset and the
  // photo that was open is opened again for the steps that follow.
  // `auto-cull-sets` culls the whole folder instead and shoots it By set.
  for (const name of ['auto-cull', 'auto-cull-sets']) await attempt(t, name, async () => {
    const bySet = name === 'auto-cull-sets';
    const grid = '.filmstrip.grid', present = s => t.driver.observe(q => !!document.querySelector(q), s);
    const tiles = () => t.driver.observe(() => [...document.querySelectorAll('.filmstrip.grid .thumb[data-imgid]')]
      .map(el => ({ id: el.dataset.imgid, name: el.title.split(',')[0], active: el.classList.contains('active') })));
    const tileAt = async id => (await reveal(t, `${grid} .thumb[data-imgid="${id}"]`));
    if (!await present(grid)) await t.driver.keys('g');
    await until(() => present(grid), 'grid view');
    await pause(1500);
    home ??= await activeName();
    const before = await tiles(), opened = home && before.find(x => x.name === home);
    const burst = before.filter(x => /^PB/.test(x.name));
    if (burst.length < 4) throw Error(`no burst in the folder (${burst.length} photos): set SITE_BURST`);
    const restore = async () => {
      try {
        const reset = '.culling-card .panel-title .find-clear';
        if (await t.driver.observe(s => document.querySelector(s)?.disabled === false, reset)) {
          await click(t, reset);
          await pause(800);
          if (await present('.modal-backdrop .modal button.danger')) await click(t, '.modal-backdrop .modal button.danger');
          await until(() => t.driver.observe(() => !document.querySelector('.cull-badge')), 'the plan is cleared');
        }
        if (opened) { const a = await tileAt(opened.id); await t.driver.point(a.x, a.y); await pause(500); }
        if (await present(grid)) { await t.driver.keys('g'); await until(async () => !await present(grid), 'loupe view'); }
        // the run's finished line waits for OK in the loupe
        await pause(800);
        const ok = await t.driver.observe(() => [...document.querySelectorAll('.activities button')].some(b => b.textContent === 'OK'));
        if (ok) await textButton(t, '.activities', 'OK');
      } catch {}
    };
    try {
      const a = await tileAt(burst[0].id); await t.driver.point(a.x, a.y);
      if (!bySet) {
        const b = await tileAt(burst.at(-1).id); await t.driver.modifiedPoint('\uE008', b.x, b.y);
      }
      if (!bySet) await until(async () => await t.driver.observe(() => document.querySelectorAll('.filmstrip.grid .thumb.selected').length) === burst.length,
        'the burst is selected');
      await revealCulling(t);
      if (await t.driver.observe(() => document.querySelector('.culling-card .panel-title-label')?.getAttribute('aria-expanded') !== 'true'))
        await click(t, '.culling-card .panel-title-label');
      await until(() => present('.culling-card .cull-go'), 'Culling card is open');
      await until(async () => !(await t.driver.observe(inspect, '.culling-card .cull-go'))?.disabled, 'Run is enabled');
      await click(t, '.culling-card .cull-go');
      await until(() => t.driver.observe(() => !document.querySelector('.cull-pill-main') && !!document.querySelector('.cull-badge')),
        'the cull finishes', 600000);
      if (await present('.cull-pill .failed, .cull-finish.failed')) throw Error('the cull failed');
      await pause(1500);
      // the set's rejects are folded into one tile: unfold them so every frame shows its verdict
      if (await present('.cg-tile[aria-expanded="false"]')) { await click(t, '.cg-tile[aria-expanded="false"]'); }
      if (await present('.cull-finish-x')) await click(t, '.cull-finish-x');
      if (bySet) {
        await arrange(t, 'set');
        await until(() => present('.cg-card[data-set-menu]'), 'the set cards');
        // the Culling card again, with this cull under Unfinished culls
        if (await t.driver.observe(() => document.querySelector('.culling-card .panel-title-label')?.getAttribute('aria-expanded') !== 'true'))
          await click(t, '.culling-card .panel-title-label');
      }
      // selecting the burst can leave the grid scrolled part of a row: wheel it back to its top
      for (let i = 0; ; i++) {
        const g = await t.driver.observe(s => {
          const p = document.querySelector(s), r = p?.getBoundingClientRect();
          return r && { x: r.x + r.width / 2, y: r.y + r.height / 2, top: p.scrollTop };
        }, grid);
        if (!g || g.top <= 0) break;
        if (i === 20) throw Error('the grid did not scroll to its top');
        await t.driver.wheel(g.x, g.y, -600);
        await pause(150);
      }
      await t.driver.move(4, 4);
      await pause(3000); // thumbnails and the set bands
      await shot(t, name);
    } finally { await restore(); }
  });

  await attempt(t, 'before-after-split', async () => {
    await edit(t);
    for (let i = 0; i < 6 && !await t.driver.observe(() => !!document.querySelector('.split-bar:not(.h)')); i++) {
      await t.driver.keys('y'); await pause(400);
    }
    if (!await t.driver.observe(() => !!document.querySelector('.split-bar:not(.h)'))) throw Error('no split left / right view');
    await shot(t, 'before-after-split');
    for (let i = 0; i < 6 && await t.driver.observe(() => !!document.querySelector('.split-bar, .split-label')); i++) {
      await t.driver.keys('y'); await pause(400);
    }
  });

  await attempt(t, 'history', async () => {
    if (!await t.driver.observe(() => document.querySelectorAll('.history-list li').length > 2)) await edit(t);
    await card(t, '.panel.history');
    // one snapshot, so the card shows its list
    if (!await t.driver.observe(() => !!document.querySelector('.panel.history .snapshot-list li[data-snapshot]'))) {
      await click(t, '.panel.history .panel-action[aria-label="Take snapshot"]');
      await until(() => t.driver.observe(() => !!document.querySelector('.panel.history .snapshot-list li[data-snapshot]')), 'a snapshot');
    }
    await shot(t, 'history', '.panel.history');
  });

  await attempt(t, 'tone-curve', async () => {
    await tool(t, 'adjust');
    const p = await panel(t, 'tonecurve');
    await reveal(t, `${p} .tabs button`); // scrolled to; the first is Point
    await textButton(t, `${p} .tabs`, 'Point');
    const g = await reveal(t, `${p} svg.point-curve`), b = g.bounds;
    const at = (x, y) => ({ x: b.x + b.width * x, y: b.y + b.height * (1 - y) });
    await t.driver.drag(at(.25, .25), at(.25, .19));
    await t.driver.drag(at(.75, .75), at(.75, .81));
    await settledPhoto(t);
    const photo = await t.driver.observe(canvasBounds);
    await t.driver.move(photo.x + photo.width * .45, photo.y + photo.height * .55);
    await pause(600);
    await shot(t, 'tone-curve', p);
  });

  await attempt(t, 'scopes-vectorscope', async () => {
    // the scope button shows while the pointer is over the histogram
    const h = await reveal(t, '.histogram');
    await t.driver.move(h.x, h.y); await pause(400);
    await click(t, '.scope-button');
    await textButton(t, '.scope-list', 'Vectorscope');
    await textButton(t, '.scope-list', 'RYB');
    await choose(t, '.scope-list select', 4); // complementary
    await click(t, '.scope-button');
    await pause(600);
    await shot(t, 'scopes-vectorscope');
    // back to the standard histogram for every later shot
    await t.driver.move(h.x, h.y); await pause(400);
    await click(t, '.scope-button');
    await textButton(t, '.scope-list', 'Histogram');
    await click(t, '.scope-button');
    await pause(400);
  });

  await attempt(t, 'preferences-general', async () => {
    await click(t, 'button[data-tour="prefs"]');
    await textButton(t, '.prefs-tabs', 'General');
    await shot(t, 'preferences-general', '.modal.prefs', { settled: false });
    await textButton(t, '.prefs-foot', 'Done');
  });

  // 1. Before: the photo flat (Reset all drops the New Photos preset and
  // every edit). After: Basic moves and the Kodachrome 64 look.
  await attempt(t, 'basic', async () => {
    const opened = await settledPhoto(t);
    await resetAll(t);
    try { await settledPhoto(t, q => q.hash !== opened.hash); } catch {}
    await panel(t, 'basic');
    // the New Photos profile outlives Reset all: Unmodified Primaries is the least processed
    await choose(t, '[data-control-id="profile"] select', 11);
    await settledPhoto(t);
    await shot(t, 'basic-before');
    await choose(t, '[data-control-id="profile"] select', 0);
    for (const [id, value] of [['contrast', 40], ['highlights', -55], ['shadows', 45], ['whites', 15],
      ['blacks', -18], ['vibrance', 35]]) {
      try { await slide(t, id, value); } catch (error) { t.measure({ name: `basic-${id}`, skipped: error.message.split('\n')[0] }); }
    }
    await tool(t, 'presets');
    const nth = await t.driver.observe(() => {
      const g = [...document.querySelectorAll('.preset-group')].find(e => e.querySelector('.group-heading')?.textContent.includes('Color Slide'));
      return g && !g.querySelector('.group-heading .chevron.open') ? [...g.parentElement.children].indexOf(g) + 1 : 0;
    });
    if (nth) await click(t, `.preset-group:nth-child(${nth}) > .group-heading > button`);
    await click(t, '.tile[title="Kodak Kodakchrome 64"]');
    await until(() => t.driver.observe(() => /Kodakchrome 64/.test(document.querySelector('.look-chip b')?.textContent ?? '')), 'Kodachrome 64 applied');
    await tool(t, 'adjust');
    await panel(t, 'basic');
    await shot(t, 'basic-after');
    // take the look off again so the other shots show the plain photo
    await tool(t, 'presets');
    try { await click(t, '.look-chip button'); } catch {}
    await tool(t, 'adjust');
    await settledPhoto(t);
  });

  // 2. A linear gradient mask from the top, darkened, with its overlay.
  await attempt(t, 'masks', async () => {
    await tool(t, 'masks');
    await click(t, '.create-mask');
    await textButton(t, '.shape-menu-list', 'Linear Gradient');
    const photo = await reveal(t, 'svg.mask-svg');
    await t.driver.drag({ x: photo.x, y: photo.bounds.y + photo.bounds.height * .08 },
      { x: photo.x, y: photo.bounds.y + photo.bounds.height * .42 });
    await until(() => t.driver.observe(() => document.querySelectorAll('.mask-list > li').length > 0), 'created mask');
    await openMaskGroup(t, 'Tone');
    try { await slide(t, 'l_exposure', -0.7); } catch {}
    await panelsTop(t);
    await shot(t, 'masks');
    await t.driver.keys('o');
    await shot(t, 'masks-overlay');
    await t.driver.keys('o');
  });

  // 3. Heal: one spot with its source.
  await attempt(t, 'heal', async () => {
    await tool(t, 'heal');
    const canvas = await reveal(t, 'svg.spot-svg');
    await t.driver.point(canvas.bounds.x + canvas.bounds.width * .62, canvas.bounds.y + canvas.bounds.height * .7);
    await until(() => t.driver.observe(() => !!document.querySelector('.spot-sel')), 'spot created');
    await shot(t, 'heal');
  });

  // The removal brush: a stroke of tint over the thing to remove, not run.
  // The runner stages the LaMa model for this step.
  await attempt(t, 'heal-remove', async () => {
    const section = '.heal-generative', layer = '[data-removal-shapes] svg.mask-svg.drawing';
    if (!await t.driver.observe(s => !!document.querySelector(s), section)) await tool(t, 'heal');
    await until(() => t.driver.observe(s => document.querySelector(s)?.dataset.modelInstalled === 'true', section), 'the removal model is installed');
    await textButton(t, section, 'Brush');
    const { bounds: b } = await reveal(t, layer);
    const at = (x, y) => ({ x: b.x + b.width * x, y: b.y + b.height * y });
    await t.driver.drag(at(.55, .8), at(.72, .8));
    await until(() => t.driver.observe(s => [...document.querySelectorAll(`${s} button`)]
      .some(x => x.textContent.trim() === 'Clear selection' && !x.disabled), section), 'an area is painted');
    await panelsTop(t);
    await shot(t, 'heal-remove');
    await textButton(t, section, 'Clear selection');
    await textButton(t, section, 'Brush');
  });

  // 4. Crop with its guides.
  await attempt(t, 'crop', async () => {
    await tool(t, 'crop');
    await pause(800);
    await shot(t, 'crop');
    await t.driver.keys('\uE00C');
  });

  // 5. Presets and looks, with live previews of this photo.
  await attempt(t, 'presets', async () => {
    await tool(t, 'presets');
    await until(() => t.driver.observe(() => document.querySelectorAll('.presets-panel .tiles img, .presets-panel .tiles canvas').length > 3),
      'preset previews', 60000);
    await pause(1500);
    await shot(t, 'presets');
  });

  // 6. Black and white, then the Zone System; back to color afterwards.
  await attempt(t, 'zones', async () => {
    await tool(t, 'adjust');
    const p = await panel(t, 'basic');
    await textButton(t, p, 'B&W');
    await settledPhoto(t);
    await tool(t, 'zones');
    await until(() => t.driver.observe(() => document.querySelectorAll('.zone-col').length >= 10), 'zone columns');
    await shot(t, 'zones');
  });
  await attempt(t, 'color', async () => {
    await tool(t, 'adjust');
    await textButton(t, await panel(t, 'basic'), 'Color');
    await settledPhoto(t);
  });

  // 7. Last, so it tints nothing else: a gentle split tone on the
  // Shadows (toward teal) and Highlights (toward orange) wheels.
  await attempt(t, 'colorgrading', async () => {
    const p = await panel(t, 'colorgrading');
    await textButton(t, `${p} .tabs`, '3-Way');
    // Shadows and Highlights share the second row (Midtones is alone in the
    // first, so `.wheel-cell:last-child` would match it); on a short window
    // scroll to each before dragging it, so its center is on screen
    const wheel = async n => {
      const r = (await reveal(t, `${p} .wheel-row:not(.single) .wheel-cell:nth-child(${n}) .wheel`)).bounds;
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width };
    };
    const sh = await wheel(1);
    await t.driver.drag(sh, { x: sh.x - sh.w * .09, y: sh.y + sh.w * .04 });
    const hi = await wheel(2);
    await t.driver.drag(hi, { x: hi.x + hi.w * .08, y: hi.y - hi.w * .06 });
    await shot(t, 'color-grading');
  });

  // 8. Film Simulation (downloads its film data on first use), then off again.
  await attempt(t, 'film', async () => {
    await tool(t, 'film');
    await until(() => t.driver.observe(() => !!document.querySelector('.panel.film button, .panel.film select')), 'film panel');
    if (await t.driver.observe(() => [...document.querySelectorAll('.panel.film button')].some(b => /Download Film Data/.test(b.textContent)))) {
      await textButton(t, '.panel.film', 'Download Film Data');
      await until(() => t.driver.observe(() => [...document.querySelectorAll('.panel.film button')].some(b => /Convert to Film/.test(b.textContent))),
        'film data downloaded', 180000);
    }
    await textButton(t, '.panel.film', 'Convert to Film');
    await until(() => t.driver.observe(() => !!document.querySelector('.panel.film .step[data-step="stock"] .tile.on')), 'a film tile selected');
    // tiles render one by one while the engine is idle: wait until none in view is still a blank placeholder
    await until(() => t.driver.observe(() => {
      const foot = document.querySelector('.positive-foot')?.getBoundingClientRect().top ?? innerHeight;
      const tiles = [...document.querySelectorAll('.panel.film .step[data-step="stock"] .tile-img')].filter(c => {
        const r = c.getBoundingClientRect();
        return r.height > 0 && r.bottom > 0 && r.top < foot;
      });
      return tiles.length > 0 && tiles.every(c => !c.classList.contains('empty'));
    }), 'film tiles in view rendered', 120000);
    await settledPhoto(t);
    await pause(1000);
    await shot(t, 'film-simulation');
    await textButton(t, '.positive-foot', 'Turn Off Film Simulation');
    await settledPhoto(t);
  });

  // 9. Print: the page in the viewer, saving as PDF (nothing is printed).
  await attempt(t, 'print', async () => {
    await tool(t, 'print');
    await until(() => t.driver.observe(() => !!document.querySelector('.panel.print')), 'print panel');
    const printers = '.panel.print select[data-action="print-printer"]';
    await until(() => t.driver.observe(s => !!document.querySelector(s)?.querySelector('option[value=""]'), printers), 'Save as PDF offered');
    await choose(t, printers, '');
    await pause(1500);
    await shot(t, 'print');
  });

  // 10. The whole workspace, Adjustments open (the guide's overview image).
  await attempt(t, 'workspace', async () => {
    await tool(t, 'adjust');
    await panel(t, 'basic');
    await shot(t, 'workspace');
  });

  // 11. Export dialog with Frame with EXIF and its Frame & Captions section.
  // Nothing is exported: the dialog is cancelled.
  await attempt(t, 'export', async () => {
    await click(t, 'button[data-tour="export"]');
    await until(() => t.driver.observe(() => !!document.querySelector('.modal.export')), 'export dialog');
    await textButton(t, '.export-presets', 'Frame with EXIF');
    const open = await t.driver.observe(() => document.querySelector('[data-export-section="frame"]')?.classList.contains('open'));
    if (!open) await click(t, '[data-export-section="frame"] > .export-section-head');
    await pause(2500);
    await shot(t, 'export-dialog', '.export-preview', { settled: false });
    await textButton(t, '.export .modal-foot', 'Cancel');
  });
}
