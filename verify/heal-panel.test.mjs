// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free tests for HealPanel.tsx: its two folding sections, what each
// holds, and that a fold is remembered.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';

globalThis.window ??= globalThis;
globalThis.document ??= { documentElement: { lang: '', dir: '' } };
await import('./load-app-ts.mjs');
// only the Masks panel's icons are used, and it brings most of the app along
registerHooks({
  resolve: (spec, context, next) => (spec === './MasksPanel'
    ? { url: 'data:text/javascript,export const TOOL_ICONS={};', shortCircuit: true } : next(spec, context)),
});

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { HealPanel } = await import('../app/src/HealPanel.tsx');
const { settings } = await import('../app/src/settings.ts');
const { CLOSED_SECTIONS_KEY, toggleClosedSection } = await import('../app/src/layoutPrefs.ts');
const { DEFAULT_FILL } = await import('../app/src/spots.ts');

const noop = () => {};
const tool = { mode: 'fill', size: 0.03, feather: 0.5, opacity: 1, fill_mode: 1, fill_color: [0.5, 0.4, 0.3], fill_brightness: 0,
               blur_type: 0, blur_radius: 10 };
const render = (props = {}) => renderToStaticMarkup(createElement(HealPanel, {
  tool, spots: [], selection: [], show: 'always', showOverlay: true, visualize: null, disabled: false, fill: DEFAULT_FILL,
  layers: [DEFAULT_FILL], activeLayer: 0, generativeBusy: false, generativePreview: false, modelInstalled: true,
  removeTool: null, removeErase: false, hasRemoval: false, removalObjects: null, removeFinding: false, removalCopy: null,
  removalSaved: null, coveringSpots: 0, aiBusy: false, canApply: false, undoDisabled: false, generativeApplying: false,
  picking: null, rangePreviewPinned: false, fillHidden: false,
  renderSlider: (c) => createElement('i', { key: c.id, 'data-control-id': c.id }),
  ...Object.fromEntries(['onSelect', 'onShowOverlay', 'onActiveLayer', 'onAddLayer', 'onRemoveLayer', 'onGenerativeRemove', 'onRemoveTool',
    'onRemoveErase', 'onClearRemoval', 'onDeleteCovering', 'onDismissGenerative', 'onOpenModelPreferences', 'onApply', 'onUndoRemoval',
    'onTool', 'onDeselect', 'onFill', 'onPick', 'onRangePreviewToggle', 'onRangeHover', 'onFillHidden', 'onSpot', 'onDelete', 'onClear',
    'onShow', 'onVisualize'].map((name) => [name, noop])),
  ...props,
}));
const parts = (html) => {
  const at = html.indexOf('class="heal-generative"');
  assert.ok(at > 0, 'Generative remove is there');
  return { spots: html.slice(0, at), generative: html.slice(at) };
};

test('every Fill control is under Spots, with Generative remove below them all', () => {
  const { spots, generative } = parts(render());
  for (const text of ['spot_fill_brightness', 'fill_strength', 'heal-layers-title', 'heal-show']) {
    assert.ok(spots.includes(text), `${text} is under Spots`);
    assert.ok(!generative.includes(text), `${text} is not under Generative remove`);
  }
  assert.ok(generative.includes('data-heal-go="remove"'));
});

test('the removal brush has its size and feather beside it', () => {
  assert.ok(!parts(render()).generative.includes('removal_size'));
  assert.ok(!parts(render({ removeTool: 'object' })).generative.includes('removal_size'));
  const { generative } = parts(render({ removeTool: 'brush' }));
  assert.ok(generative.includes('removal_size') && generative.includes('removal_feather'));
});

test('each section folds on its own and stays folded', () => {
  settings.set(CLOSED_SECTIONS_KEY, '[]');
  toggleClosedSection('heal/spots');
  let { spots, generative } = parts(render());
  assert.ok(!spots.includes('spot_size') && spots.includes('aria-expanded="false"'));
  assert.ok(generative.includes('data-heal-go') && generative.includes('aria-expanded="true"'));
  toggleClosedSection('heal/spots');
  toggleClosedSection('heal/generative');
  ({ spots, generative } = parts(render({ hasRemoval: true })));
  assert.ok(spots.includes('spot_size'));
  assert.ok(!generative.includes('data-heal-go'));
  assert.ok(generative.includes('Clear selection'), 'a selection can still be cleared from the heading');
  settings.set(CLOSED_SECTIONS_KEY, '[]');
});
