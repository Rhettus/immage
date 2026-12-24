// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { click, inspect } from '../support/controls.mjs';
import { inAdvanced, openCard, exists, choice, pick, undoRedo } from '../support/cards.mjs';

export async function rasterfileCard(t) {
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'technical', 'rasterfile');
    const statusSel = `${card.sel} .module-rasterfile-status`;
    const importBtn = `${card.sel} button[data-control-id="adv:rasterfile-import"]`;
    const clearBtn = `${card.sel} button[data-control-id="adv:rasterfile-clear"]`;
    const modeSelect = `${card.sel} [data-control-id="adv:mode"] select`;

    // 1. Wait for rasterfile_info to resolve and verify empty status.
    const status = await until(() => t.driver.observe(sel => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const text = el.textContent.trim();
      return text === 'No mask imported' ? { text, kind: el.getAttribute('data-raster-kind'), present: el.getAttribute('data-raster-present') } : null;
    }, statusSel), 'No mask imported status');
    assert.equal(status.kind, 'none', `empty raster kind: ${JSON.stringify(status)}`);
    assert.equal(status.present, 'false', `empty raster present: ${JSON.stringify(status)}`);

    // 2. Verify Import… button is present and enabled (do NOT click it — native dialog is outside boundary).
    const imp = await until(() => t.driver.observe(inspect, importBtn), 'Import… button');
    assert.equal(imp.disabled, false, 'Import… button must be enabled');
    assert.match(imp.text, /^Import/, `Import… button label: ${imp.text}`);

    // 3. Verify Clear button is absent or disabled when no mask is imported.
    if (await exists(t, clearBtn)) {
      const clr = await t.driver.observe(inspect, clearBtn);
      assert.equal(clr?.disabled, true, 'Clear button must be disabled when no mask is imported');
    }

    // 4. Verify Mode <select> updates cleanly across channel options.
    const initialMode = await until(() => choice(t, card.sel, 'adv:mode'), 'Mode select');
    assert.equal(initialMode.select, true, 'Mode renders as a <select>');
    assert(initialMode.options.length >= 3, `Mode options populated: ${JSON.stringify(initialMode.options)}`);

    await pick(t, card.sel, 'adv:mode', /^only red$/i);
    await until(async () => /^only red$/i.test((await choice(t, card.sel, 'adv:mode'))?.current ?? ''), 'Mode set to only red');
    const redState = await t.driver.observe(inspect, modeSelect);
    assert.equal(redState.value, '1', `only red value: ${redState.value}`);

    await pick(t, card.sel, 'adv:mode', /^only green$/i);
    await until(async () => /^only green$/i.test((await choice(t, card.sel, 'adv:mode'))?.current ?? ''), 'Mode set to only green');
    const greenState = await t.driver.observe(inspect, modeSelect);
    assert.equal(greenState.value, '2', `only green value: ${greenState.value}`);

    t.measure({
      name: 'rasterfile-empty-card',
      status,
      importLabel: imp.text,
      clearPresent: await exists(t, clearBtn),
      modeValue: greenState.value,
    });
    await t.evidence('rasterfile-empty-card');
  });
}

// The card with a mask: run.mjs has a headless engine import a 64 x 48 8-bit
// PNG into the photo's sidecars before launch. The card names it, Clear takes
// it off and Undo puts it back.
export async function rasterfileLoaded(t) {
  const { entry, width, height, bpc } = t.rasterFixture;
  const named = `${entry.slice(entry.indexOf('-') + 1).slice(0, 8)} · ${width} × ${height} · ${bpc}-bit`;
  await inAdvanced(t, async () => {
    const card = await openCard(t, 'technical', 'rasterfile');
    const clear = `${card.sel} button[data-control-id="adv:rasterfile-clear"]`;
    const shows = (text, kind, label) => until(() => t.driver.observe((s, text, kind) => {
      const e = document.querySelector(s);
      return e?.textContent.trim() === text && e.dataset.rasterKind === kind && e.dataset.rasterPresent === String(kind === 'entry');
    }, `${card.sel} .module-rasterfile-status`, text, kind), label, 20000);

    assert.deepEqual([width, height, bpc], [64, 48, 8], 'the generated mask was imported');
    await shows(named, 'entry', `the card names the mask ${named}`);
    assert.equal((await until(() => t.driver.observe(inspect, clear), 'Clear button')).disabled, false, 'Clear is enabled');
    await t.evidence('rasterfile-loaded');
    await click(t, clear);
    await shows('No mask imported', 'none', 'Clear empties the card');
    assert(!await exists(t, clear), 'Clear is gone with the mask');
    await t.evidence('rasterfile-cleared');
    await undoRedo(t, 'undo');
    await shows(named, 'entry', 'Undo restores the mask');
    await t.evidence('rasterfile-restored');
    t.measure({ name: 'rasterfile-loaded', named });
  });
}
