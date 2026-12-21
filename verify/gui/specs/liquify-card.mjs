// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
import assert from 'node:assert/strict';
import { until } from '../support/webdriver.mjs';
import { click, inspect, undoRedo } from '../support/controls.mjs';
import { textButton } from '../support/scenario.mjs';
import { settledPhoto } from './smoke.mjs';
import { inAdvanced, openCard, cardOn, exists, meanError, pointAt, dragAt } from '../support/cards.mjs';

export async function liquifyCard(t) {
  await inAdvanced(t, async () => {
    const baseline = await settledPhoto(t);
    const card = await openCard(t, 'effects', 'liquify');
    const controls = `${card.sel} .liquify-controls`;
    const toolGroup = `${controls} [role="radiogroup"][aria-label="Tool"]`;
    const countSel = `${controls} .liquify-count`;
    const clearBtn = `${controls} button[data-control-id="adv:liquify-clear"]`;
    const finishBtn = `${controls} button[data-control-id="adv:liquify-finish-path"]`;
    const inspectorSel = `${controls} .liquify-inspector`;
    const warpGroup = `${inspectorSel} [role="radiogroup"][aria-label="Warp"]`;
    const deleteNodeBtn = `${inspectorSel} button[data-control-id="adv:liquify-delete-node"]`;
    const overlaySvg = 'svg.liquify-svg';

    const readCount = () => t.driver.observe(sel => {
      const text = document.querySelector(sel)?.textContent.trim() ?? '';
      const m = /^(\d+)\s*\/\s*(\d+)/.exec(text);
      return m ? { n: Number(m[1]), max: Number(m[2]), text } : null;
    }, countSel);

    const activeRadio = group => t.driver.observe(sel =>
      document.querySelector(`${sel} button[role="radio"][aria-checked="true"]`)?.textContent.trim() ?? null, group);

    // 1. Verify initial state: 0 / 100 nodes, Tool defaults to Edit, Clear all disabled.
    const initialCount = await until(readCount, 'Liquify initial node count');
    assert.equal(initialCount.n, 0, `initial node count: ${JSON.stringify(initialCount)}`);
    assert.equal(initialCount.max, 100, `max node count: ${JSON.stringify(initialCount)}`);
    assert.equal(await activeRadio(toolGroup), 'Edit', 'Tool defaults to Edit');
    const initialClear = await until(() => t.driver.observe(inspect, clearBtn), 'Clear all button');
    assert.equal(initialClear.disabled, true, 'Clear all starts disabled');
    await until(() => exists(t, overlaySvg), 'Liquify SVG overlay mounted');

    // 2. Switch tool to Point and drag on canvas to add a Linear point warp.
    await textButton(t, toolGroup, 'Point');
    await until(async () => (await activeRadio(toolGroup)) === 'Point', 'Point tool active');
    await dragAt(t, overlaySvg, [0.45, 0.45], [0.58, 0.50]);
    await until(async () => (await readCount())?.n === 1, 'node count becomes 1');
    const pointWarp = await settledPhoto(t, p => p.hash !== baseline.hash && meanError(p, baseline) > 0);
    t.measure({ name: 'point-warp', meanAbsoluteError: meanError(pointWarp, baseline) });
    await t.evidence('liquify-point-warp');

    // 3. Verify selected node inspector shows Warp (Linear / Grow / Shrink) and switch to Grow.
    await until(() => exists(t, inspectorSel), 'selected node inspector visible');
    const warpOpts = await t.driver.observe(sel =>
      [...document.querySelectorAll(`${sel} button[role="radio"]`)].map(b => b.textContent.trim()), warpGroup);
    assert.deepEqual(warpOpts, ['Linear', 'Grow', 'Shrink'], 'Warp options');
    assert.equal(await activeRadio(warpGroup), 'Linear', 'Point warp defaults to Linear');
    await textButton(t, warpGroup, 'Grow');
    await until(async () => (await activeRadio(warpGroup)) === 'Grow', 'Warp switched to Grow');
    const growWarp = await settledPhoto(t, p => p.hash !== pointWarp.hash);
    t.measure({ name: 'grow-warp', meanAbsoluteErrorFromPoint: meanError(growWarp, pointWarp) });

    // 4. Switch tool to Line, click two points to start a line path, verify Finish path, Escape finishes it.
    await textButton(t, toolGroup, 'Line');
    await until(async () => (await activeRadio(toolGroup)) === 'Line', 'Line tool active');
    await pointAt(t, overlaySvg, 0.30, 0.65);
    await until(() => exists(t, finishBtn), 'Finish path button appears');
    await pointAt(t, overlaySvg, 0.65, 0.65);
    await until(async () => (await readCount())?.n === 3, 'node count increases to 3');

    await t.driver.keys('\uE00C'); // Escape finishes active drawing path
    await until(async () => !(await exists(t, finishBtn)), 'Escape finishes the active path');
    assert.equal((await readCount())?.n, 3, 'finishing path keeps the 3 nodes');
    const lineWarp = await settledPhoto(t, p => p.hash !== baseline.hash && meanError(p, baseline) > 0);
    t.measure({ name: 'line-path', meanAbsoluteError: meanError(lineWarp, baseline) });
    await t.evidence('liquify-line-path');

    // 5. Delete node drops count to 2, Clear all returns count to 0.
    await click(t, deleteNodeBtn);
    await until(async () => (await readCount())?.n === 2, 'Delete node reduces count to 2');

    await click(t, clearBtn);
    await until(async () => (await readCount())?.n === 0, 'Clear all returns node count to 0');
    assert.equal((await t.driver.observe(inspect, clearBtn))?.disabled, true, 'Clear all disabled at 0 nodes');
    await settledPhoto(t, p => meanError(p, baseline) < 1);

    // 6. Undo (Ctrl+Z) brings the warp back.
    await undoRedo(t, 'undo');
    await until(async () => (await readCount())?.n === 2, 'Undo restores 2 nodes');
    const undoneWarp = await settledPhoto(t, p => p.hash !== baseline.hash && meanError(p, baseline) > 0);
    assert.equal((await t.driver.observe(inspect, clearBtn))?.disabled, false, 'Clear all re-enabled after Undo');
    t.measure({ name: 'undo-restored', meanAbsoluteError: meanError(undoneWarp, baseline) });

    // Clean up for any subsequent cases in the same session.
    if (await cardOn(t, card.sel)) {
      await click(t, `${card.sel} input.switch`);
      await until(async () => !(await cardOn(t, card.sel)), 'Liquify switched off');
      await settledPhoto(t, p => meanError(p, baseline) < 1);
    }
  });
}
