// SPDX-License-Identifier: GPL-3.0-or-later
// Advanced mode's hidden modules (app/src/hiddenModules.ts): the stored list,
// filtering of search and Add module by it, and the Essentials set. Headless.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('./') && ctx.parentURL?.endsWith('.ts')) {
      const url = new URL(spec + '.ts', ctx.parentURL);
      if (existsSync(url)) return next(url.href, ctx);
    }
    return next(spec, ctx);
  },
});

const {
  hiddenKey,
  isHidden,
  visibleLayouts,
  essentialsHidden,
  ESSENTIAL_OPS,
  loadHiddenModules,
  storeHiddenModules,
  loadPinnedModules,
  storePinnedModules,
  isPinned,
  togglePinnedModule,
  BUILTIN_PRESET_ALL,
  BUILTIN_PRESET_ESSENTIALS,
  builtinAdvancedPresets,
  loadAdvancedPresets,
  loadUserAdvancedPresets,
  loadActiveAdvancedPresetId,
  applyAdvancedPreset,
  saveAdvancedPreset,
  updateAdvancedPreset,
  renameAdvancedPreset,
  deleteAdvancedPreset,
  isPresetModified,
  subscribeModuleVisibility,
  getModuleVisibilityRevision,
} = await import('../app/src/hiddenModules.ts');
const { searchModules } = await import('../app/src/advancedSearch.ts');
const { LAYOUTS, groupLayouts } = await import('../app/src/advancedLayout.ts');
const { settings } = await import('../app/src/settings.ts');

const groups = [{ id: 'detail', title: 'Detail' }, { id: 'basic', title: 'Basic' }];

test('a hidden module leaves the search, only in its own group', () => {
  assert.ok(searchModules(LAYOUTS, groups, 'lowpass').some((h) => h.op === 'lowpass'));
  const hidden = new Set([hiddenKey('detail', 'lowpass')]);
  assert.equal(searchModules(visibleLayouts(LAYOUTS, hidden), groups, 'lowpass').some((h) => h.op === 'lowpass'), false);
  // diffuse or sharpen is in Basic and Detail; hiding Detail's leaves Basic's
  const d = new Set([hiddenKey('detail', 'diffuse')]);
  const hits = searchModules(visibleLayouts(LAYOUTS, d), groups, 'diffuse or sharpen');
  assert.deepEqual(hits.map((h) => h.group), ['basic']);
});

test('a hidden module leaves its group\'s Add module choices', () => {
  const hidden = new Set([hiddenKey('detail', 'sharpen')]);
  const ops = visibleLayouts(groupLayouts('detail'), hidden).map((l) => l.op);
  assert.ok(!ops.includes('sharpen') && ops.includes('lowpass'));
  assert.equal(isHidden(hidden, 'detail', 'sharpen'), true);
  assert.equal(isHidden(hidden, 'basic', 'sharpen'), false);
});

test('Essentials resolves to real ops and keeps them in every group', () => {
  const all = new Set(LAYOUTS.map((l) => l.op));
  for (const op of ESSENTIAL_OPS) assert.ok(all.has(op), `${op} has no layout`);
  const hidden = new Set(essentialsHidden(LAYOUTS));
  for (const l of LAYOUTS) {
    const keep = ESSENTIAL_OPS.includes(l.op) || !!l.instance;
    assert.equal(hidden.has(hiddenKey(l.group, l.op)), !keep, `${l.group}:${l.op}`);
  }
  assert.ok(!hidden.has('basic:exposure') && hidden.has('detail:lowpass') && !hidden.has('bw:channelmixerrgb'));
});

test('the stored list round-trips and ignores junk', () => {
  storeHiddenModules(['b:x', 'a:y', 'a:y']);
  assert.deepEqual([...loadHiddenModules()].sort(), ['a:y', 'b:x']);
  storeHiddenModules([]);
  assert.equal(loadHiddenModules().size, 0);
});

test('pinned modules round-trip, deduplication, and sorting', () => {
  storePinnedModules(['b:x', 'a:y', 'a:y', '']);
  assert.deepEqual([...loadPinnedModules()], ['a:y', 'b:x']);
  assert.equal(isPinned(loadPinnedModules(), 'a', 'y'), true);
  assert.equal(isPinned(loadPinnedModules(), 'b', 'z'), false);
  storePinnedModules([]);
  assert.equal(loadPinnedModules().size, 0);
});

test('hidden and pinned modules are mutually exclusive', () => {
  storeHiddenModules(['detail:lowpass']);
  assert.equal(isHidden(loadHiddenModules(), 'detail', 'lowpass'), true);
  assert.equal(isPinned(loadPinnedModules(), 'detail', 'lowpass'), false);

  const pinned = togglePinnedModule('detail', 'lowpass');
  assert.equal(pinned, true);
  assert.equal(isPinned(loadPinnedModules(), 'detail', 'lowpass'), true);
  assert.equal(isHidden(loadHiddenModules(), 'detail', 'lowpass'), false);

  storeHiddenModules(['detail:lowpass']);
  assert.equal(isHidden(loadHiddenModules(), 'detail', 'lowpass'), true);
  assert.equal(isPinned(loadPinnedModules(), 'detail', 'lowpass'), false);

  storePinnedModules(['detail:lowpass']);
  assert.equal(isPinned(loadPinnedModules(), 'detail', 'lowpass'), true);
  assert.equal(isHidden(loadHiddenModules(), 'detail', 'lowpass'), false);
  storeHiddenModules([]);
  storePinnedModules([]);
});

test('built-in presets and application', () => {
  const presets = builtinAdvancedPresets(LAYOUTS);
  assert.equal(presets.length, 2);
  assert.equal(presets[0].id, BUILTIN_PRESET_ALL);
  assert.equal(presets[0].builtin, true);
  assert.equal(presets[1].id, BUILTIN_PRESET_ESSENTIALS);
  assert.equal(presets[1].builtin, true);

  storePinnedModules(['detail:lowpass']);
  const appliedEssentials = applyAdvancedPreset(BUILTIN_PRESET_ESSENTIALS, LAYOUTS);
  assert.equal(appliedEssentials, true);
  assert.equal(loadActiveAdvancedPresetId(), BUILTIN_PRESET_ESSENTIALS);
  assert.equal(loadPinnedModules().size, 0);
  assert.deepEqual([...loadHiddenModules()].sort(), essentialsHidden(LAYOUTS).sort());

  const appliedAll = applyAdvancedPreset(BUILTIN_PRESET_ALL, LAYOUTS);
  assert.equal(appliedAll, true);
  assert.equal(loadActiveAdvancedPresetId(), BUILTIN_PRESET_ALL);
  assert.equal(loadHiddenModules().size, 0);
  assert.equal(loadPinnedModules().size, 0);

  assert.equal(applyAdvancedPreset('nonexistent', LAYOUTS), false);
});

test('user presets CRUD and modification check', () => {
  storeHiddenModules(['detail:lowpass']);
  storePinnedModules(['basic:exposure']);

  assert.throws(() => saveAdvancedPreset('   '), /Preset name required/);

  const preset = saveAdvancedPreset('  My Custom Preset  ');
  assert.equal(preset.name, 'My Custom Preset');
  assert.equal(loadActiveAdvancedPresetId(), preset.id);

  const loadedPresets = loadAdvancedPresets(LAYOUTS);
  assert.ok(loadedPresets.some((p) => p.id === preset.id && p.name === 'My Custom Preset'));

  assert.equal(isPresetModified(preset, loadHiddenModules(), loadPinnedModules()), false);
  storeHiddenModules(['detail:sharpen']);
  assert.equal(isPresetModified(preset, loadHiddenModules(), loadPinnedModules()), true);

  const updated = updateAdvancedPreset(preset.id, ['detail:sharpen'], []);
  assert.ok(updated);
  assert.equal(updated.hidden.includes('detail:sharpen'), true);
  assert.equal(updateAdvancedPreset(BUILTIN_PRESET_ESSENTIALS, [], []), null);
  assert.equal(updateAdvancedPreset('unknown-id', [], []), null);

  const renamed = renameAdvancedPreset(preset.id, '  Renamed Preset  ');
  assert.ok(renamed);
  assert.equal(renamed.name, 'Renamed Preset');
  assert.equal(renameAdvancedPreset(preset.id, '   '), null);
  assert.equal(renameAdvancedPreset(BUILTIN_PRESET_ESSENTIALS, 'New'), null);
  assert.equal(renameAdvancedPreset('unknown-id', 'New'), null);

  assert.equal(deleteAdvancedPreset(BUILTIN_PRESET_ESSENTIALS), false);
  assert.equal(deleteAdvancedPreset('unknown-id'), false);

  assert.equal(deleteAdvancedPreset(preset.id), true);
  assert.equal(loadActiveAdvancedPresetId(), null);
});

test('subscribeModuleVisibility and getModuleVisibilityRevision', () => {
  const initialRev = getModuleVisibilityRevision();
  let firedCount = 0;
  const unsubscribe = subscribeModuleVisibility(() => {
    firedCount++;
  });

  storeHiddenModules(['detail:lowpass']);
  assert.ok(getModuleVisibilityRevision() > initialRev);
  assert.equal(firedCount >= 1, true);

  const revBeforeUnsub = getModuleVisibilityRevision();
  unsubscribe();

  storeHiddenModules([]);
  assert.ok(getModuleVisibilityRevision() > revBeforeUnsub);
  const firedAfterUnsub = firedCount;
  storePinnedModules(['basic:exposure']);
  assert.equal(firedCount, firedAfterUnsub);
});

test('clean up settings state', () => {
  settings.remove('immage.hiddenModules');
  settings.remove('immage.pinnedModules');
  settings.remove('immage.advancedModulePresets');
  settings.remove('immage.activeAdvancedPreset');
  assert.equal(loadHiddenModules().size, 0);
  assert.equal(loadPinnedModules().size, 0);
  assert.equal(loadUserAdvancedPresets().length, 0);
  assert.equal(loadActiveAdvancedPresetId(), null);
});
