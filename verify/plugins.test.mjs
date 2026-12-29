// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// Engine-free: Edit In plugin loading, legacy migration, write serialization,
// strategy helpers, app naming, and eligibility checks in app/src/plugins.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }, configurable: true });
const calls = [];
let handler = async () => [];
globalThis.__invoke = async (cmd, args) => {
  calls.push([cmd, args]);
  return handler(cmd, args);
};

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === '@tauri-apps/api/core') return { url: 'data:text/javascript,export const invoke=(c,a)=>globalThis.__invoke(c,a);export class Channel{}', shortCircuit: true };
    if (spec === '@tauri-apps/api/event') return { url: 'data:text/javascript,export const listen=async()=>()=>{};', shortCircuit: true };
    if (spec === '@immporter/api') return { url: 'data:text/javascript,export const api={};', shortCircuit: true };
    if (spec === '@immporter/importTexts') return { url: new URL('../immporter/src/importTexts.ts', import.meta.url).href, shortCircuit: true };
    return next(spec, ctx);
  },
});

await import('./load-app-ts.mjs');
const { settings } = await import('../app/src/settings.ts');
const P = await import('../app/src/plugins.ts');

const pureRawCfg = {
  id: 'dxo-pureraw:1', kind: 'dxo-pureraw', name: 'DxO PureRAW',
  app: '/opt/PureRAW', send: 'original', outputDir: '', onReturn: { lens: true, noise: false, sharpen: true },
};
const macroCfg = {
  id: 'macro-studio:1', kind: 'macro-studio', name: 'Macro Studio',
  app: '/opt/MacroStudio', outputDir: '', defaultAction: 'raw', look: 'natural', onReturn: {},
};
const bogusCfg = { id: 'bogus:1', kind: 'no-such-kind', name: 'Bogus', app: '/bin/bogus', outputDir: '', onReturn: {} };

test('loadPlugins migrates valid legacy settings, filters unknown kinds, and clears the legacy key', async () => {
  calls.length = 0;
  settings.set('immage.plugins', JSON.stringify([pureRawCfg, bogusCfg]));
  handler = async (cmd) => {
    if (cmd === 'plugin_config') return [pureRawCfg, bogusCfg];
    return null;
  };
  const loaded = await P.loadPlugins();
  assert.deepEqual(loaded, [pureRawCfg]);
  const call = calls.find(([c]) => c === 'plugin_config');
  assert.deepEqual(call[1].legacy, [pureRawCfg], 'unknown kinds dropped from legacy payload');
  assert.equal(settings.get('immage.plugins'), null, 'legacy key removed after migration');
});

test('loadPlugins handles corrupt legacy JSON by passing null and still cleans up the key', async () => {
  calls.length = 0;
  settings.set('immage.plugins', '{not valid json');
  handler = async (cmd) => (cmd === 'plugin_config' ? [macroCfg] : null);
  const loaded = await P.loadPlugins();
  assert.deepEqual(loaded, [macroCfg]);
  const call = calls.find(([c]) => c === 'plugin_config');
  assert.equal(call[1].legacy, null);
  assert.equal(settings.get('immage.plugins'), null);
});

test('loadPlugins returns fallback and preserves legacy key when backend call fails', async () => {
  calls.length = 0;
  const raw = JSON.stringify([pureRawCfg]);
  settings.set('immage.plugins', raw);
  handler = async (cmd) => {
    if (cmd === 'plugin_config') throw new Error('disk offline');
    return null;
  };
  const fallback = [macroCfg];
  const loaded = await P.loadPlugins(fallback);
  assert.equal(loaded, fallback);
  assert.equal(settings.get('immage.plugins'), raw, 'legacy key kept when backend failed');
  settings.remove('immage.plugins');
});

test('storePlugins, addPlugin, and choosePluginApp serialize writes and recover after an error', async () => {
  const order = [];
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  handler = async (cmd) => {
    order.push(`start:${cmd}`);
    if (cmd === 'plugin_config_save') {
      await firstGate;
      order.push(`end:${cmd}`);
      throw new Error('save failed');
    }
    if (cmd === 'plugin_add_app') {
      order.push(`end:${cmd}`);
      return [pureRawCfg, bogusCfg];
    }
    if (cmd === 'plugin_choose_app') {
      order.push(`end:${cmd}`);
      return [macroCfg];
    }
    return null;
  };
  const p1 = P.storePlugins([pureRawCfg]);
  const p2 = P.addPlugin(pureRawCfg);
  const p3 = P.choosePluginApp('macro-studio:1');
  releaseFirst();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1, null, 'failed save resolves to null');
  assert.deepEqual(r2, [pureRawCfg], 'subsequent write still runs and filters unknown kinds');
  assert.deepEqual(r3, [macroCfg]);
  assert.deepEqual(order, [
    'start:plugin_config_save', 'end:plugin_config_save',
    'start:plugin_add_app', 'end:plugin_add_app',
    'start:plugin_choose_app', 'end:plugin_choose_app',
  ]);
});

test('newPlugin, resetCustomStrategy, and pluginHandoff map strategies cleanly', () => {
  const customKind = P.kindOf('custom');
  const c = P.newPlugin(customKind, '/usr/bin/Affinity Photo.AppImage');
  assert.equal(c.name, 'Affinity Photo');
  assert.equal(P.customStrategy(c), 'raw');
  assert.equal(c.rawCopy, false);
  assert.equal(P.pluginHandoff(c), 'pureraw');

  const stacker = P.resetCustomStrategy(c, 'stacker');
  assert.equal(stacker.autoDng, false);
  assert.equal(stacker.tiffWhere, 'beside');
  assert.equal(P.pluginHandoff(stacker), 'helicon');

  const raster = P.resetCustomStrategy(c, 'raster');
  assert.equal(raster.editFormat, '16tiff');
  assert.equal(P.pluginHandoff(raster), 'photocraft');

  const generic = P.resetCustomStrategy(c, 'generic');
  assert.equal(generic.editFormat, 'original');
  assert.equal(P.pluginHandoff(generic), 'photocraft');

  const pr = P.newPlugin(P.kindOf('dxo-pureraw'), '/opt/PureRAW');
  assert.deepEqual(pr.onReturn, { lens: true, noise: true, sharpen: false });
  assert.equal(P.pluginHandoff(pr), 'pureraw');
});

test('appName, isZereneStacker, candidateName, and suggestCustomStrategy classify known apps', () => {
  assert.equal(P.appName('/Applications/Adobe Photoshop.app'), 'Adobe Photoshop');
  assert.equal(P.appName('C:\\Program Files\\GIMP.EXE'), 'GIMP');
  assert.equal(P.appName('/opt/Tool.AppImage'), 'Tool');

  assert.equal(P.isZereneStacker('/opt/ZereneStacker.bsh'), true);
  assert.equal(P.isZereneStacker('/opt/zerenstk.exe'), true);
  assert.equal(P.isZereneStacker('/opt/OtherApp'), false);

  assert.equal(P.candidateName({ path: '/opt/zerenstk.exe' }), 'Zerene Stacker');
  assert.equal(P.candidateName({ kind: P.kindOf('macro-studio'), path: '/opt/MacroStudio.AppImage' }), 'Macro Studio');
  assert.equal(P.candidateName({ kind: P.kindOf('photocraft'), path: '/opt/PhotoCraft.app' }), 'PhotoCraft');

  assert.equal(P.suggestCustomStrategy('/opt/ZereneStacker.bsh'), 'stacker');
  assert.equal(P.suggestCustomStrategy('/Applications/Affinity Photo 2.app'), 'raster');
  assert.equal(P.suggestCustomStrategy('/Applications/Adobe Photoshop.app'), 'raster');
  assert.equal(P.suggestCustomStrategy('/usr/bin/gimp-2.10'), 'raster');
  assert.equal(P.suggestCustomStrategy('/Applications/Capture One 23.app'), 'generic');
  assert.equal(P.suggestCustomStrategy('/usr/bin/darktable'), undefined);
});

test('unfit and returnValues enforce target eligibility and on-return defaults', () => {
  const raw = { filename: 'IMG_0001.ORF' };
  const jpg = { filename: 'IMG_0002.JPG' };
  const remoteOnly = { filename: 'IMG_0003.ORF', remote: { id: 'r1' } };
  const remoteCached = { filename: 'IMG_0004.ORF', remote: { id: 'r2', localPath: '/tmp/a.orf' } };

  assert.ok(P.unfit({ cfg: bogusCfg }, [raw]));
  assert.ok(P.unfit({ cfg: { ...pureRawCfg, app: '' } }, [raw]));
  assert.ok(P.unfit({ cfg: pureRawCfg }, [remoteOnly]));
  assert.equal(P.unfit({ cfg: pureRawCfg }, [remoteCached]), null);
  assert.ok(P.unfit({ cfg: pureRawCfg }, []));
  assert.ok(P.unfit({ cfg: pureRawCfg }, [jpg]), 'PureRAW requires RAW files');
  assert.equal(P.unfit({ cfg: pureRawCfg }, [raw]), null);
  assert.ok(P.unfit({ cfg: macroCfg }, [raw]), 'Macro Studio requires at least 2 photos');
  assert.equal(P.unfit({ cfg: macroCfg }, [raw, jpg]), null);

  const customStacker = P.resetCustomStrategy(P.newPlugin(P.kindOf('custom'), '/opt/Zerene'), 'stacker');
  assert.ok(P.unfit({ cfg: customStacker }, [jpg]));
  assert.equal(P.unfit({ cfg: customStacker }, [jpg, raw]), null);

  // returnValues uses cfg ticks when present, and kind defaults when cfg is undefined
  const fromCfg = P.returnValues('dxo-pureraw', pureRawCfg);
  assert.deepEqual(fromCfg.values, { lens_profile: 0, lens_ca: 0, sharp_amount: 0, usm_amount: 0, capture: 0 });
  assert.deepEqual(fromCfg.labels, ['lens corrections', 'sharpening']);

  const fromDefaults = P.returnValues('dxo-pureraw', undefined);
  assert.deepEqual(fromDefaults.values, { lens_profile: 0, lens_ca: 0, nr_luminance: 0, nr_color: 0 });
  assert.deepEqual(fromDefaults.labels, ['lens corrections', 'noise reduction']);
});
