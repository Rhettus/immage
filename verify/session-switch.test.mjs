// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 the Immage authors
// A photo being left takes no more edits, and a closed one sends the engine
// nothing: its requests name no photo, so they would land in the next one. The
// page's Session under Node on a real engine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture, rawPhoto, Session, TM_AGX, commands, request, sent as shim, view } from './paste-fixture.mjs';

// every command the page sends, in order
const sent = [];
shim.hook = (cmd) => { sent.push(cmd); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const mark = { type: 'ellipse', x: .5, y: .5, rx: .2, ry: .2, angle: 0, feather: .2 };
const spot = { type: 'circle', x: .5, y: .5, r: .1, sx: .3, sy: .3, feather: .5, opacity: 100, mode: 'heal' };
const hsl = { id: 1, ucsHue: .2, fulcrum: .2, hue: 10, saturation: 0, lightness: 0, uniformity: 0, hidden: false,
  range: { type: 'color', hue: .2, width: .04, feather: .04, chroma: .1 } };

// every method that edits, as the page calls it, on a photo with the mask "m"
const EDITS = {
  set: (s) => s.set('exposure', 1.5),
  setMany: (s) => s.setMany([['exposure', 1.5]]),
  setCustomHsl: (s) => s.setCustomHsl([hsl]),
  setSpots: (s) => s.setSpots([spot]),
  setFill: (s) => s.setFill(0, { opacity: 40 }),
  setLayers: (s) => s.setLayers([{ ...s.layers[0], opacity: 40 }]),
  addLayer: (s) => s.addLayer(),
  removeLayer: (s) => s.removeLayer(0),
  addMask: (s) => s.addMask('n', [mark]),
  setShapes: (s) => s.setShapes('m', [{ ...mark, x: .3 }]),
  setLocal: (s) => s.setLocal('m', 'l_exposure', 1),
  setLocalMany: (s) => s.setLocalMany('m', [['l_exposure', 1]]),
  setInvert: (s) => s.setInvert('m', true),
  setOpacity: (s) => s.setOpacity('m', 40),
  setHidden: (s) => s.setHidden('m', true),
  addMaskModule: (s) => s.addMaskModule('m', 'sharpen'),
  removeMaskModule: (s) => s.removeMaskModule('m', 'exposure'),
  setRefine: (s) => s.setRefine('m', { feather: 10, blur: 0, contrast: 0, brightness: 0 }),
  duplicateMask: (s) => s.duplicateMask('m', 'n'),
  resetMaskAdjustments: (s) => s.resetMaskAdjustments('m'),
  setMaskStates: (s) => s.setMaskStates('m', {}, { exposure: { exposure: 1 } }),
  setMaskModuleFlags: (s) => s.setMaskModuleFlags('m', ['exposure'], []),
  renameMask: (s) => s.renameMask('m', 'n'),
  deleteMask: (s) => s.deleteMask('m'),
  setLook: (s) => s.setLook('/none.cube', 'none'),
  setLookAmount: (s) => s.setLookAmount(40),
  resetModules: (s) => s.resetModules(),
  setModuleState: (s) => s.setModuleState({ op: 'exposure', priority: 0 }, { enabled: false }),
  setLiquify: (s) => s.setLiquify(0, [], true),
  restoreLiquify: (s) => s.restoreLiquify(new Map([[0, { priority: 0, enabled: true, paths: [] }]])),
  setFields: (s) => s.setFields('exposure', 0, { exposure: 1 }),
  setAdvancedEnabled: (s) => s.setAdvancedEnabled('sharpen', 0, true),
  restoreAdvanced: (s) => s.restoreAdvanced(new Map(), new Set(['colorbalancergb']), false, { enabled: true, params: { contrast: .2 } }),
  addModule: (s) => s.addModule('sharpen'),
  addNamedModule: (s) => s.addNamedModule('diffuse', 'x'),
  switchModule: (s) => s.switchModule('agx', 0, 'sigmoid'),
  resetAdvanced: (s) => s.resetAdvanced('exposure', 0),
  applyPreset: (s) => s.applyPreset('exposure', 0, 'x'),
  instanceAction: (s) => s.instanceAction({ action: 'new', op: 'exposure', priority: 0 }),
  restoreInstances: (s) => s.restoreInstances([]),
  setModuleOrder: async (s) => assert.ok(await s.setModuleOrder('reset')),
  replaceAgxLook: (s) => s.replaceAgxLook(),
  disableOtherToneMappers: (s) => s.disableOtherToneMappers(),
  refreshModuleChoices: (s) => s.refreshModuleChoices(),
  endBaseline: (s) => s.endBaseline(),
  commitBaseline: (s) => s.commitBaseline(),
  bypass: (s) => s.bypass('crop', true),
  showBefore: (s) => s.showBefore(() => false),
  peek: (s) => s.peek(new Set(['exposure'])),
};
// what may only be asked of the engine while the photo is open in it
const DIRECT = {
  pasteAdvanced: (s) => s.pasteAdvanced([{ op: 'exposure', priority: 0, name: '', state: { enabled: true } }]),
  rasterfileEdit: (s) => s.rasterfileEdit(0, 'clear'),
  compressHistory: (s) => s.compressHistory(),
  removalEdit: (s) => s.removalEdit(async () => ({ was: '', state: { enabled: false, params: '', blend: null }, count: 0 }), () => true),
  inPlaceRemovals: (s) => s.inPlaceRemovals('/x'),
};
const READS = {
  copyAdvanced: (s) => s.copyAdvanced(), copyAgx: (s) => s.copyAgx(), refreshMaskStates: (s) => s.refreshMaskStates(),
  refreshFilmPackIdentity: (s) => s.refreshFilmPackIdentity(), refreshWb: (s) => s.refreshWb(),
  rereadAgxProfile: (s) => s.rereadAgxProfile(), saveForPreview: (s) => s.saveForPreview(),
  saveForSnapshot: (s) => s.saveForSnapshot(), flush: (s) => s.flush(), close: (s) => s.close(), closeConfirmed: (s) => s.close(true),
  requestRender: (s) => s.requestRender(), redraw: (s) => s.redraw(), reloadShapes: (s) => s.reloadShapes(),
};
// nothing to do on this JPEG with no AgX preset, no other tone mapper, and its baseline over
const IDLE_HERE = ['addNamedModule', 'commitBaseline', 'disableOtherToneMappers', 'endBaseline', 'refreshModuleChoices',
  'replaceAgxLook'];
// public or private, these change no edit by themselves or are reached only through the methods above
const NOT_EDITS = new Set([
  'startingCrop', 'uncropped', 'adjustedModules', 'skipToneMapper', 'resolveModuleChoice', 'syncNoTmChoices',
  'activeToneMappers', 'inheritUndo', 'chooseModules', 'preferredModules', 'snap', 'submitEdits', 'flushEdits',
  'conversionChanged', 'orient', 'turned', 'turnedTo', 'markUnsaved', 'settled', 'agxAutoLevels', 'matchCamera', 'withCameraMatch', 'stopMatch', 'yieldMatch',
  'trialEdits', 'releaseInitialRender', 'waitForProgress', 'notifyProgress',
  'filmicDiagnostics', 'filmicMask', 'rgbLevelsAuto', 'rgbLevelsPick', 'filmicAuto', 'filmicPick',
  'agxDiagnostics', 'toneequalAuto', 'toneequalHistogram', 'satcurvergbHistogram', 'toneequalMask',
  'colorequalMask', 'colorzonesMask', 'satcurvergbMask', 'contrastntextureMask', 'colorBalanceMask',
  'profilegammaAuto', 'exposureInfo', 'exposurePick', 'agxPick', 'profilegammaPick', 'colorequalHuePick',
  'colorbalancePick', 'colorequalWhitePick', 'monochromePick', 'colorharmonizerAuto', 'colorharmonizerPick',
  'graduatedndPick', 'channelmixerrgbPick', 'splittoningPick', 'colorizePick', 'pickRgbColor', 'pickVec3Range',
  'bordersPick', 'watermarkPick', 'colorbalanceLggPick', 'colorcheckerPick', 'tonecurvePick', 'rgbcurvePick',
  'colorzonesPick', 'satcurvergbPick', 'rgbcurveSetValues', 'graduatedndPoints', 'pickModuleArea',
  'readModule', 'readout', 'placeModule', 'pumpEdit', 'setFillPreviewHidden', 'hold', 'release', 'finishEdit', 'direct', 'readSpots', 'loadMasks', 'applyMasks',
  'mask', 'dirtyCustomHsl', 'setMaskModuleEnabled', 'markLocal', 'sendMasks', 'sendMaskQueues', 'preview',
  'sent', 'queueModuleState', 'setInstances', 'loadInstances', 'maskCardEnabled', 'loadAdvanced',
  'loadAdvancedBatch', 'dragPause', 'settleDraftSize', 'scheduleSettle', 'notePipeTime', 'predictRenderMs', 'hasFrame',
  'loadLiquify', 'historyLiquify', 'reloadAdvanced', 'rasterfileEditNow', 'changesFields',
  'historyColorBalance', 'historyAdvanced', 'markNamedAdded', 'setAdvanced', 'loadPresets',
  'importModulePreset', 'instanceLayout', 'moduleOrder', 'layoutOrder', 'sendInstance', 'loadNewCards',
  'staleAdvanced', 'copyValues', 'basicBeyond', 'beyondOf', 'pasteAdvancedNow', 'isForeign',
  'hasUnmappedAgxProfile', 'agxBeyondBasic', 'reread', 'moduleEdit', 'mappedEdit', 'rememberColorBalance',
  'requestLoupe', 'draftView', 'draftTimed', 'warmDrafts', 'endPadTurn', 'stopSharp', 'dropPadTurn', 'beginPadTurn', 'rested', 'stopBase', 'requestThumb', 'renderView',
  'frameKey', 'keepFrame', 'trimFrames', 'dropFrames', 'heldFor', 'changed', 'requestCopy', 'requestFit', 'cut',
  'idleRender', 'pumpTyped', 'pump', 'scheduleSave', 'saveFailed', 'saveNow', 'settledAndSaved',
  'removalState', 'applyRemoval', 'compressHistoryNow', 'abandon', 'closeNow', 'finish',
]);
const state = (s) => JSON.stringify([s.values, s.masks, s.spots, s.layers, s.customHsl, s.look, s.lookAmount,
  [...s.advanced], [...s.liquify], [...s.moduleStates], s.baseline]);

async function live(image) {
  const errors = [];
  const s = await Session.open(image.path, image.imgid, view, () => {}, (e) => errors.push(String(e)), false);
  s.endBaseline();
  await s.loadInstances();
  if (!s.masks.length) s.addMask('m', [mark]);
  s.setLocal('m', 'l_exposure', .5);
  await s.settled();
  return { s, errors };
}

test('switching photos', { timeout: 300000 }, async (t) => {
  await fixture(async ({ dir, images }) => {
    const [, a, b] = images;

    await t.test('the lists above name every method the session has', () => {
      const names = Object.entries(Object.getOwnPropertyDescriptors(Session.prototype))
        .filter(([, d]) => typeof d.value === 'function').map(([n]) => n);
      const unlisted = names.filter((n) => !(n in EDITS) && !(n in DIRECT) && !(n in READS) && !NOT_EDITS.has(n));
      assert.deepEqual(unlisted, [], 'a method that edits belongs in EDITS, any other in NOT_EDITS');
    });

    await t.test('trial edits prepare preview parameters without changing the open photo', async () => {
      const { s } = await live(a);
      const before = sent.length;
      const trial = s.trialEdits({ exposure: 1.5 });
      assert.ok(Array.isArray(trial));
      assert.deepEqual(sent.slice(before), []);
      s.abandon();
      await request({ cmd: 'close' });
    });

    await t.test('a fresh RAW renders the same final pixels with gated defaults, and opens without defaults', async () => {
      const capture = async (defer, applyDefaults) => {
        const raw = await rawPhoto(dir, `open-${defer}-${applyDefaults}.dng`);
        const frames = [], errors = [], start = sent.length;
        const renders = () => sent.slice(start).filter(c => c === 'render').length;
        const s = await Session.open(raw.path, raw.imgid, view, (f) => frames.push(new Uint8Array(f.pixels)),
          (e) => errors.push(String(e)), false, null, defer);
        try {
          assert.equal(s.raw, true);
          assert.equal(s.wasEdited, false);
          if (applyDefaults) s.setMany([['tm_mode', TM_AGX], ['exp_comp', 0.25]]);
          if (defer) assert.equal(renders(), 0);
          if (defer) s.releaseInitialRender();
          await s.settled();
          assert.deepEqual(errors, []);
          assert.equal(renders(), defer ? 1 : 2);
          assert.ok(frames.length, 'the opening render is delivered');
          return frames.at(-1);
        } finally {
          s.abandon();
          await request({ cmd: 'close' });
        }
      };
      const ordinary = await capture(false, true);
      const gated = await capture(true, true);
      assert.deepEqual(gated, ordinary, 'synchronous fresh-RAW defaults preserve final RGBA');
      const noDefaults = await capture(true, false);
      assert.ok(noDefaults.length, 'releasing with no defaults still renders');
    });

    await t.test('a Basic sibling or Before during an Advanced drag keeps the applied exposure', async () => {
      const raw = await rawPhoto(dir, 'adv-drag.dng');
      const errors = [];
      const s = await Session.open(raw.path, raw.imgid, view, () => {}, e => errors.push(String(e)));
      const read = async () => (await commands.getParams({
        exposure: ['exposure', 'compensate_exposure_bias'],
      })).modules.exposure.params;
      await s.settled();
      const original = await read();
      const render = commands.render;
      try {
        const offset = original.exposure - s.values.exposure;
        for (const [action, exposure, expected, bias] of [
          ['sibling', 2, 2, 0],
          ['before', 3, 3, 0],
          ['reset', 4, 3, 1],
          ['failure', 5, 5, 1],
        ]) {
          const held = Promise.withResolvers(), ready = Promise.withResolvers();
          commands.render = async args => {
            commands.render = render;
            const frame = await render(args);
            ready.resolve();
            await held.promise;
            if (action === 'failure') throw Error('lost preview');
            return frame;
          };
          s.setFields('exposure', 0, { exposure }, true);
          s.flushEdits();
          await ready.promise;
          if (action === 'sibling') s.set('exp_bias', 0);
          if (action === 'before') s.showBefore(() => false);
          if (action === 'reset') s.setMany([['exposure', s.values.exposure], ['exp_bias', 1]]);
          held.resolve();
          await s.settled();
          if (action === 'before') {
            s.showBefore(null);
            await s.settled();
          }
          const actual = await read();
          assert.equal(actual.exposure, expected, action);
          assert.equal(actual.compensate_exposure_bias, bias, action);
          assert.ok(Math.abs(s.values.exposure + offset - actual.exposure) < .001, action);
        }
        assert.equal(errors.length, 1);
        assert.match(errors[0], /lost preview/);
        s.setFields('exposure', 0, original);
        await s.settled();
        assert.deepEqual(await read(), original);
      } finally {
        commands.render = render;
        s.abandon();
        await request({ cmd: 'close' });
      }
    });

    await t.test('the edits above do edit a photo in use', async () => {
      const idle = [];
      for (const [name, edit] of Object.entries(EDITS)) {
        const { s } = await live(a);
        const was = state(s), before = sent.length;
        await edit(s);
        await s.settled().catch(() => {});
        const asked = sent.slice(before).filter((c) => c !== 'render' && c !== 'get_params');
        if (state(s) === was && !asked.length) idle.push(name);
        s.abandon();
        await request({ cmd: 'close' });
      }
      assert.deepEqual(idle.sort(), IDLE_HERE);
    });

    await t.test('a held photo refuses edits, and sends those made before', async () => {
      const { s, errors } = await live(a);
      s.setMany([['contrast', 20]]);
      s.hold();
      const was = state(s);
      for (const [name, edit] of Object.entries(EDITS)) {
        await edit(s);
        assert.equal(state(s), was, name);
      }
      for (const [name, edit] of Object.entries(DIRECT)) await assert.rejects(edit(s), /being closed/, name);
      await s.settled();
      const before = sent.length;
      for (const edit of Object.values(EDITS)) await edit(s);
      // the save due and the white balance panel's read are of the open photo
      await wait(900);
      assert.deepEqual(sent.slice(before).filter((c) => c !== 'save' && c !== 'get_params'), []);
      s.release();
      s.setMany([['contrast', 30]]);
      assert.equal(s.values.contrast, 30);
      await s.close();
      assert.deepEqual(errors, []);
    });

    await t.test('a closed photo sends nothing, and the next one keeps its edit', async () => {
      const { s } = await live(a);
      s.setMany([['exposure', 1.2]]);
      await s.close();
      await request({ cmd: 'close' });
      const next = await live(b);
      await wait(900); // its own saves
      const sidecar = readFileSync(b.path + '.xmp', 'utf8'), before = sent.length;
      for (const [name, edit] of Object.entries({ ...EDITS, ...DIRECT, ...READS })) {
        await Promise.race([Promise.resolve(edit(s)).catch(() => {}), wait(3000).then(() => assert.fail(`${name} hangs`))]);
        assert.deepEqual(sent.slice(before), [], name);
      }
      await wait(900);
      assert.deepEqual(sent.slice(before), []);
      assert.equal(readFileSync(b.path + '.xmp', 'utf8'), sidecar);
      await next.s.close();
    });

    await t.test('an edit made during a slow save is saved once, and nothing after the close', async () => {
      const { s } = await live(a);
      await wait(900);
      const real = commands.save;
      let calls = 0;
      commands.save = async () => { const n = calls++; if (!n) await wait(2000); return real(); };
      try {
        s.setMany([['exposure', .4]]);
        await wait(900);                 // its autosave is under way, and slow
        assert.equal(calls, 1);
        s.setMany([['exposure', .7]]);
        await wait(100);
        const closed = s.close();        // before the second edit's autosave falls due
        await closed;
        await wait(900);
        assert.equal(calls, 2);
      } finally { commands.save = real; }
    });

    await t.test('a close waits for an edit sent outside the queue', async () => {
      const { s } = await live(a);
      const real = commands.history;
      let done = false;
      commands.history = async (...x) => { await wait(500); const r = await real(...x); done = true; return r; };
      try {
        const compress = s.compressHistory();
        await wait(20);
        await s.close();
        assert.equal(done, true);
        await compress;
      } finally { commands.history = real; }
    });

    await t.test('a close that cannot save gives the photo back', async () => {
      const { s } = await live(a);
      const real = commands.save;
      commands.save = () => Promise.reject('error: disk full');
      s.setMany([['exposure', -.4]]);
      s.hold();
      try { await assert.rejects(s.close(), /disk full/); } finally { commands.save = real; }
      assert.equal(s.closing, true);    // still held
      s.release();
      s.setMany([['exposure', -.9]]);
      assert.equal(s.values.exposure, -.9);
      await s.close();
    });

    await t.test('an edit asked for before the switch still lands on its photo', async () => {
      const { s } = await live(a);
      s.hold();
      s.finishEdit(() => s.setMany([['exposure', 1.7]]));
      assert.equal(s.values.exposure, 1.7);
      s.setMany([['exposure', .1]]);
      assert.equal(s.values.exposure, 1.7);
      await s.close();
      const again = await live(a);
      assert.ok(Math.abs(again.s.values.exposure - 1.7) < .01);
      await again.s.close();
      s.finishEdit(() => assert.fail('ran after the close'));
    });

    await t.test('two closes at once share one outcome', async () => {
      const { s } = await live(a);
      const epoch = () => 7;
      s.readoutEpoch = epoch;
      const real = commands.save;
      let calls = 0;
      commands.save = async () => { calls++; await wait(200); throw 'error: disk full'; };
      s.setMany([['exposure', .3]]);
      try {
        const [one, two] = await Promise.allSettled([s.close(), s.close(true)]);
        assert.equal(one.status, 'rejected'); assert.equal(two.status, 'rejected');
        assert.equal(calls, 1);
      } finally { commands.save = real; }
      assert.equal(s.closing, false);
      assert.equal(s.readoutEpoch, epoch);
      await s.close();
    });

    await t.test('a card shows the engine again after an edit it refused', async () => {
      const { s } = await live(a);
      await s.loadAdvanced('exposure', 0, ['exposure']);
      const was = s.advanced.get('exposure#0').params.exposure, real = commands.setParams;
      commands.setParams = () => Promise.reject('error: refused');
      try {
        s.setFields('exposure', 0, { exposure: 2.5 });
        await s.reloadAdvanced('exposure', 0);
      } finally { commands.setParams = real; }
      assert.equal(s.advanced.get('exposure#0').params.exposure, was);
      s.abandon();
      await request({ cmd: 'close' });
    });
  });
});
