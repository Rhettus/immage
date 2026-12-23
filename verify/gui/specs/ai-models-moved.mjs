// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Models downloaded before 0.53.0 (model_dirs.rs): run.mjs stages SAM 2.1 and
// LaMa loose in the profile's `models` folder, as an earlier release left them.
// They must be in models/darktable now, the same files and not new ones, and the
// app must take them as installed: Preferences says so for LaMa, Heal offers no
// setup, and Select Object makes a mask. The disk is checked before anything
// that would fetch a missing model.
import assert from 'node:assert/strict';
import { click, openTool, reveal } from '../support/controls.mjs';
import { textButton } from '../support/scenario.mjs';
import { until } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';

const card = '.prefs .ai-models section.pack[data-pack="lama"]';
const has = (t, s) => t.driver.observe(s => !!document.querySelector(s), s);

export async function aiModelsMoved(t) {
  const moved = async label => {
    for (const [model, files] of Object.entries(t.stagedModels)) {
      const now = await t.modelFolders(model);
      assert.equal(now.old, null, `${label}: ${model} is gone from the old place`);
      assert(now.moved, `${label}: ${model} is under models/darktable`);
      for (const [file, staged] of Object.entries(files))
        assert.deepEqual(now.moved[file], staged, `${label}: ${model}/${file} is the staged file, moved and not downloaded`);
    }
  };
  await settledPhoto(t);
  await moved('at launch');

  await click(t, 'button[data-tour="prefs"]');
  await until(() => has(t, '.prefs'), 'Preferences');
  const tab = await reveal(t, '.prefs-tabs button', 'General');
  if (!tab.active) await t.driver.point(tab.x, tab.y);
  await reveal(t, `${card} h5`);
  const lama = await until(() => t.driver.observe(s => {
    const c = document.querySelector(s);
    return c?.dataset.state === 'installed' && { pill: c.querySelector('.pack-st-text')?.textContent.trim(),
      actions: [...c.querySelectorAll('.pack-acts button')].map(b => b.textContent.trim()) };
  }, card), 'Generative removal is installed', 20000);
  assert.match(lama.pill, /^Installed/);
  assert.deepEqual(lama.actions, ['Remove'], 'no Download is offered');
  await t.evidence('ai-models-moved-preferences', card);
  await t.driver.keys('\uE00C');
  await until(async () => !await has(t, '.prefs'), 'Preferences closed');

  await openTool(t, 'heal');
  await until(() => has(t, '.heal-generative[data-model-installed="true"]'), 'Heal knows the model is installed', 20000);
  assert(!await has(t, '.heal-generative-head button'), 'Heal offers no setup in Preferences');

  await openTool(t, 'masks');
  await click(t, '.create-mask');
  await textButton(t, '.shape-menu-list', 'Select Object');
  const photo = await reveal(t, 'svg.mask-svg');
  await t.driver.point(photo.bounds.x + photo.bounds.width * .5, photo.bounds.y + photo.bounds.height * .5);
  await until(() => t.driver.observe(() => document.querySelectorAll('.mask-list > li').length === 1), 'Select Object makes a mask', 120000);
  await moved('after Select Object');
  await t.evidence('ai-models-moved-mask');
  t.measure({ name: 'ai-models-moved', models: Object.keys(t.stagedModels), lama });
}
