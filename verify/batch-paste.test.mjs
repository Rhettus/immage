// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, copyFileSync, existsSync, readFileSync, rmSync, mkdirSync, renameSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { Session, applyClip, applyPresetMetadata, pasteTargets, runPaste, runReset, restorePaste, makeClip, AGX_FIELDS, profileSelection, setUserProfiles, TM_AGX, TM_NONE, TM_SIGMOID, commands, startEngine, stopEngine, request, requestTagged, sent, root, batch, view, open, fixture } from './paste-fixture.mjs';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { transformSync } = await import(require.resolve('rolldown/experimental'));
const { metadataFieldIncomplete, metadataErrorText } = await import('../app/src/library.ts');

test('paste targets are exactly selected local versions, including a single non-active target', () => {
  const images=[{imgid:1,path:'a'}, {imgid:2,path:'b'}, {imgid:3,path:'a'}, {imgid:-4,path:'remote'}];
  const choose = selection => pasteTargets(images,new Set(selection),images[0],i=>i.imgid<0);
  assert.deepEqual(choose([2,3,-4]),{targets:[images[1],images[2]],skipped:1});
  assert.deepEqual(choose([2]).targets,[images[1]]);
  assert.deepEqual(choose([]).targets,[images[0]]);
  assert.deepEqual(choose([-4]).targets,[]);
});

test('Metadata presets replace unreadable values explicitly but never clear or infer them', async () => {
  const originalMeta = commands.meta, originalSet = commands.metaSet;
  const writes = [];
  let image;
  commands.meta = async () => ({ image });
  commands.metaSet = async (imgid, fields) => { writes.push({ imgid, fields }); };
  const base = {
    metadata: { title: '', description: '', creator: '', rights: '', lens_override: '' },
    rating: 0, rejected: false, labels: 0, location: null,
    exif: { datetime: '2026:01:02 03:04:05', lens: '' },
  };
  try {
    image = { ...base, metadata_incomplete: true, metadata_incomplete_fields: ['metadata.rights'] };
    assert.equal(await applyPresetMetadata(7, { metadata: { rights: '', creator: 'Creator' } }), true);
    assert.deepEqual(writes, [{ imgid: 7, fields: { creator: 'Creator' } }]);

    writes.length = 0;
    assert.equal(await applyPresetMetadata(7, { metadata: { rights: 'Replacement' } }), true);
    assert.deepEqual(writes, [{ imgid: 7, fields: { rights: 'Replacement' } }]);

    writes.length = 0;
    image = { ...base, metadata_incomplete: true, metadata_incomplete_fields: null };
    assert.equal(await applyPresetMetadata(7, { metadata: { rights: '' } }), false);
    assert.deepEqual(writes, []);

    image = { ...base, metadata_incomplete: true, metadata_incomplete_fields: ['exif.lens'] };
    assert.equal(await applyPresetMetadata(7, { lens: { name: 'Manual 50mm', replace: false } }), false);
    assert.equal(await applyPresetMetadata(7, { lens: { name: 'Manual 50mm', replace: true } }), true);
    assert.deepEqual(writes, [{ imgid: 7, fields: { lens_override: 'Manual 50mm' } }]);
  } finally {
    commands.meta = originalMeta;
    commands.metaSet = originalSet;
  }
});

test('Preferences defaults cannot overwrite actual unreadable IPTC metadata', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'immage-iptc-default-'));
  startEngine(process.env.IMMAGE_TEST_ENGINE || join(root, 'build/bin/darktable-engine'), join(dir, 'runtime'), null);
  try {
    await promisify(execFile)(join(root, 'build/bin/immage-thumbnail-check'), [dir, '--iptc-only']);
    const path = join(dir, 'latin1.jpg'), original = readFileSync(path);
    const opened = await request({ cmd: 'open', path });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    const image = (await commands.meta(opened.imgid)).image;
    assert.deepEqual(image.metadata_incomplete_fields, ['metadata.creator', 'metadata.rights']);

    const app = readFileSync(join(root, 'app/src/App.tsx'), 'utf8');
    const start = app.indexOf('  const fillEditedMeta = async');
    const end = app.indexOf('\n  };', start) + 5;
    assert.ok(start >= 0 && end > 5);
    const source = transformSync('app.ts', app.slice(start, end)).code;
    const writes = [], errors = [], defaults = { rights: 'DEFAULT-COPYRIGHT', creator: 'DEFAULT-CREATOR' };
    const env = {
      loadEditedMeta: () => defaults,
      metaTextRef: { current: null },
      imagesRef: { current: [{ imgid: opened.imgid, exif: image.exif, metadata: image.metadata }] },
      currentEntryOf: (id) => id === opened.imgid ? image : null,
      commands: {
        meta: (id) => commands.meta(id),
        metaSet: async (id, fields) => { writes.push({ id, fields }); return commands.metaSet(id, fields); },
      },
      editedMetaFor: () => defaults,
      metadataFieldIncomplete,
      metadataErrorText,
      patchImage: () => {}, session: { current: null }, setMetaText: () => {},
      setStatus: (message) => errors.push(message), t: (key, params) => params?.error ?? key,
    };
    const fill = new Function('env', `with(env) { ${source}; return fillEditedMeta; }`)(env);
    await fill(opened.imgid);
    assert.deepEqual(writes, [], 'an automatic default reached the engine');
    assert.deepEqual(errors, []);

    assert.equal((await request({ cmd: 'baseline_end' })).ok, true);
    assert.equal((await request({ cmd: 'set', op: 'exposure', enabled: true, params: { exposure: 1 } })).ok, true);
    await assert.rejects(request({ cmd: 'save' }),
      /unreadable metadata fields: metadata\.creator, metadata\.rights/);
    assert.deepEqual(readFileSync(path), original);
    assert.equal(existsSync(path + '.xmp'), false, 'a default or failed save created a sidecar');
  } finally {
    await request({ cmd: 'close' }).catch(() => {});
    await stopEngine();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Editing Presets combine a darktable preset, adjustments and Lens metadata with batch undo', { timeout: 120000 }, async () => fixture(async ({ images }) => {
  const [source, first, second, untouched] = images;
  const name = 'Batch exposure';
  const s = await open(source);
  s.setMany([['exposure', 1.25]]);
  await s.settled();
  const presets = await s.loadPresets('exposure', 0, { action: 'save', name });
  const version = presets.find((preset) => preset.name === name).version;
  await s.close();
  await commands.closeImage();
  const catalog = await commands.presets('', 0, null, null, null, null);
  assert.ok(catalog.presets.some((preset) => preset.op === 'exposure' && preset.name === name));
  assert.ok(new Set(catalog.presets.map((preset) => preset.op)).size > 3);
  const lens = async (photo) => (await commands.meta(photo.imgid)).image.metadata.lens_override || '';
  await commands.metaSet(second.imgid, { lens_override: 'Existing lens' });
  const result = await runPaste([first, second], { values: { vibrance: 21 } }, () => {}, () => {}, undefined, {
    modules: [{ op: 'exposure', name, version }], lens: { name: 'Manual 50mm', replace: false },
  });
  assert.equal(result.error, null);
  assert.equal(await lens(first), 'Manual 50mm');
  assert.equal(await lens(second), 'Existing lens');
  assert.equal(await lens(untouched), '');
  const edited = await open(first);
  assert.equal(edited.values.exposure, 1.25);
  assert.equal(edited.values.vibrance, 21);
  await edited.close();
  await commands.closeImage();
  assert.ok((await restorePaste(result.token, 'undo')).every((update) => !update.error));
  assert.equal(await lens(first), '');
  const before = await open(first);
  assert.ok(Math.abs(before.values.exposure - 0.2) < 0.001);
  assert.equal(before.values.vibrance, 5);
  await before.close();
  await commands.closeImage();
  assert.ok((await restorePaste(result.token, 'redo')).every((update) => !update.error));
  assert.equal(await lens(first), 'Manual 50mm');
  await batch('release', result.token, null);

  const calls = [];
  sent.hook = (command) => calls.push(command);
  let lensOnly;
  try {
    lensOnly = await runPaste([second], { values: {} }, () => {}, () => {}, undefined, {
      lens: { name: 'Replacement lens', replace: true },
    });
  } finally { sent.hook = null; }
  assert.equal(lensOnly.error, null);
  assert.ok(!calls.includes('open_image'));
  assert.equal(await lens(second), 'Replacement lens');
  assert.ok((await restorePaste(lensOnly.token, 'undo')).every((update) => !update.error));
  assert.equal(await lens(second), 'Existing lens');
  await batch('release', lensOnly.token, null);
}));

test('Metadata presets undo selected fields without replacing later unrelated metadata', { timeout: 120000 }, async () => fixture(async ({ images }) => {
  const [, first, second, untouched] = images;
  const meta = async (photo) => (await commands.meta(photo.imgid)).image;
  const before = await meta(first);
  const stamp = '2026:06:15 13:14:15.000';
  const metadata = {
    title: 'Summer walk', description: 'Trail in the evening', creator: 'Example Photographer',
    rights: 'All rights reserved', rating: 4, labels: 8, captureTime: stamp,
    location: { latitude: 35.25, longitude: -110.5 },
  };
  const outcome = await runPaste([first, second], { values: {} }, () => {}, () => {}, undefined, { metadata });
  assert.equal(outcome.error, null);
  for (const photo of [first, second]) {
    const image = await meta(photo);
    assert.equal(image.metadata.title, metadata.title);
    assert.equal(image.metadata.description, metadata.description);
    assert.equal(image.metadata.creator, metadata.creator);
    assert.equal(image.metadata.rights, metadata.rights);
    assert.equal(image.rating, metadata.rating);
    assert.equal(image.labels, metadata.labels);
    assert.deepEqual(image.location, metadata.location);
    assert.equal(image.exif.datetime, stamp);
  }
  assert.notEqual((await meta(untouched)).metadata.title, metadata.title);
  await commands.metaSet(first.imgid, { notes: 'Unrelated note' });
  assert.ok((await restorePaste(outcome.token, 'undo')).every(update => !update.error));
  const undone = await meta(first);
  assert.equal(undone.metadata.title, before.metadata.title);
  assert.equal(undone.metadata.notes, 'Unrelated note');
  assert.equal(undone.rating, before.rating);
  assert.equal(undone.labels, before.labels);
  assert.deepEqual(undone.location, before.location);
  assert.equal(undone.exif.datetime, before.exif.datetime);
  assert.ok((await restorePaste(outcome.token, 'redo')).every(update => !update.error));
  assert.equal((await meta(first)).metadata.title, metadata.title);
  assert.equal((await meta(first)).metadata.notes, 'Unrelated note');
  await batch('release', outcome.token, null);
}));

test('Profile alone pastes a custom AgX profile and range onto a Sigmoid RAW', { timeout: 120000 }, async () => fixture(async ({ dir, images }) => {
  const sourcePath = join(dir, 'source.dng');
  const targetPath = join(dir, 'target.dng');
  await promisify(execFile)('python3', [join(root, 'verify/gui/hotpixels-fixture.py'), '--output', sourcePath]);
  copyFileSync(sourcePath, targetPath);
  const importPhoto = async (path) => ({ path, imgid: (await request({ cmd: 'open', path })).imgid });
  const source = await importPhoto(sourcePath);
  const target = await importPhoto(targetPath);
  const jpeg = images[2];
  let s = await open(source);
  const { defaults } = (await commands.getParams({ agx: AGX_FIELDS })).modules.agx;
  const params = { ...defaults, look_brightness: 1.17, range_black_relative_ev: -8, range_white_relative_ev: 5 };
  setUserProfiles([{ value: 100, label: 'Custom AgX', params }]);
  try {
    s.endBaseline();
    s.setMany(Object.entries(profileSelection(100)));
    await s.close();
    s = await open(source);
    const clip = makeClip(new Set(['basic:Profile']), s.values, undefined, []);
    assert.deepEqual(clip.values, { profile: 100, tm_mode: TM_AGX, agx_black: -8, agx_white: 5 });
    assert.deepEqual(makeClip(new Set(), s.values, undefined, []).values, {});
    await s.close();

    s = await open(target);
    s.endBaseline();
    s.setMany([['tm_mode', TM_SIGMOID]]);
    await s.close();
    s = await open(target);
    assert.equal(s.values.tm_mode, TM_SIGMOID);
    await s.close();

    const result = await runPaste([target, jpeg], clip, () => {}, () => {});
    assert.equal(result.error, null);
    s = await open(target);
    assert.equal(s.values.profile, 100);
    assert.equal(s.values.tm_mode, TM_AGX);
    assert.equal(s.values.agx_black, -8);
    assert.equal(s.values.agx_white, 5);
    assert.deepEqual(s.activeToneMappers().map(({ op }) => op), ['agx']);
    await s.close();
    s = await open(jpeg);
    assert.equal(s.values.tm_mode, TM_NONE);
    assert.notEqual(s.values.profile, 100);
    await s.close();
  } finally {
    setUserProfiles([]);
  }
}));

// every way a photo can hold an AgX look, pasted onto every kind of target:
// the target must end with the source's AgX settings, all of them, whether or
// not Basic's Profile can name the look (#161)
test('AgX looks survive copy and paste, listed in Profile or not', { timeout: 300000 }, async () => fixture(async ({ dir }) => {
  let made = 0;
  const photo = async () => {
    const path = join(dir, `agx-${made++}.dng`);
    await promisify(execFile)('python3', [join(root, 'verify/gui/hotpixels-fixture.py'), '--output', path]);
    return { path, imgid: (await request({ cmd: 'open', path })).imgid };
  };
  const agxOf = async () => {
    const { enabled, params } = (await commands.getParams({ agx: AGX_FIELDS })).modules.agx;
    return { enabled, params };
  };
  const make = async (edit) => {
    const i = await photo(), s = await open(i);
    s.endBaseline(); s.setMany([['tm_mode', TM_AGX], ['exposure', 0.5]]); await s.settled();
    await edit(s); await s.settled(); await s.close();
    return i;
  };
  const probe = await photo(), first = await open(probe);
  const { defaults } = (await commands.getParams({ agx: AGX_FIELDS })).modules.agx;
  await first.close();
  const look = { red_inset: 0.31, look_saturation: 1.4, curve_contrast_around_pivot: 3.1 };
  const listed = [{ value: 100, label: 'Mine', params: { ...defaults, ...look } }];
  const card = (params) => async (s) => { s.setFields('agx', 0, params); };
  const sources = [
    ['AgX Default', async () => {}, []],
    ['a listed preset', card(look), listed],
    ['a listed preset and a Basic slider', async (s) => { s.setFields('agx', 0, look); await s.settled(); s.setMany([['contrast', 20]]); }, listed],
    ['a preset not in Profile', card(look), []],
    ['a listed preset edited since', card({ ...look, green_inset: 0.4 }), listed],
    ['a listed preset with another pivot', card({ ...look, curve_pivot_x: 0.55 }), listed],
    ['a preset changed since it was applied', card(look), [{ ...listed[0], params: { ...listed[0].params, red_inset: 0.1 } }]],
    ['a deleted preset', card(look), [{ ...listed[0], deleted: true }]],
  ];
  const targets = [
    ['a plain photo', async () => {}],
    ['an unlisted AgX look', card({ red_inset: 0.2, curve_gamma: 2.6, curve_contrast_around_pivot: 4 })],
    ['Sigmoid', async (s) => { s.setMany([['tm_mode', TM_SIGMOID]]); }],
  ];
  const groups = new Set(['basic:Profile', 'basic:Tone', 'basic:Presence']);
  try {
    for (const [name, edit, profiles] of sources) {
      setUserProfiles(profiles);
      const source = await make(edit);
      let s = await open(source);
      const want = await agxOf();
      const clip = makeClip(groups, s.values, undefined, [], undefined, undefined, await s.copyAgx());
      const without = makeClip(new Set(['basic:Tone']), s.values, undefined, [], undefined, undefined, await s.copyAgx());
      assert.equal(without.agx, undefined, 'AgX settings travel only with Profile');
      await s.close();
      for (const [onto, prior] of targets) {
        const target = await make(prior);
        const result = await runPaste([target], clip, () => {}, () => {});
        assert.equal(result.error, null, `${name} onto ${onto}`);
        s = await open(target);
        const got = await agxOf();
        assert.equal(got.enabled, true, `${name} onto ${onto}`);
        for (const f of AGX_FIELDS)
          assert.ok(Math.abs(got.params[f] - want.params[f]) < 1e-4, `${name} onto ${onto}: ${f} is ${got.params[f]}, not ${want.params[f]}`);
        assert.deepEqual(s.activeToneMappers().map(({ op }) => op), ['agx'], `${name} onto ${onto}`);
        await s.close();
        await batch('release', result.token, null);
      }
    }
  } finally {
    setUserProfiles([]);
  }
}));

test('History restores custom AgX and highlight brilliance after replaying mapped controls', { timeout: 120000 }, async () => fixture(async ({ dir }) => {
  const path = join(dir, 'history.dng');
  await promisify(execFile)('python3', [join(root, 'verify/gui/hotpixels-fixture.py'), '--output', path]);
  let pixels;
  const errors = [];
  const s = await Session.open(path, null, () => ({ ...view(), scale: 0.2, x: 0, y: 0 }),
    frame => { pixels = frame.pixels; }, error => errors.push(error));
  await s.settled();
  const { defaults } = (await commands.getParams({ agx: AGX_FIELDS })).modules.agx;
  setUserProfiles([{ value: 100, label: 'Custom AgX', params: {
    ...defaults, red_inset: 0.1, red_rotation: 0, curve_shoulder_power: defaults.curve_shoulder_power * 1.4,
  } }]);
  try {
    s.endBaseline();
    s.setMany(Object.entries({ ...profileSelection(100), tm_mode: TM_AGX }));
    await s.settled();
    await s.loadAdvanced('agx', 0, AGX_FIELDS);
    const readNative = async () => {
      const { agx, colorbalancergb } = (await commands.getParams({
        agx: AGX_FIELDS, colorbalancergb: ['brilliance_highlights'],
      })).modules;
      return { agx: agx.params, balance: { enabled: colorbalancergb.enabled, ...colorbalancergb.params } };
    };
    const snap = async () => {
      assert.ok(pixels?.length, 'the edited RAW rendered');
      return { values: { ...s.values }, advanced: new Map(s.advanced), customAgx: s.hasUnmappedAgxProfile(),
        colorBalance: s.historyColorBalance(), native: await readNative(), pixels: pixels.slice() };
    };
    const restore = async (target) => {
      const rewritten = new Set();
      const restoreColorBalance = target.customAgx || s.hasUnmappedAgxProfile();
      s.setMany(Object.entries(target.values), false, rewritten);
      s.restoreAdvanced(target.advanced, rewritten, target.customAgx, restoreColorBalance ? target.colorBalance : undefined);
      await s.settled();
      assert.deepEqual(errors, []);
      assert.deepEqual(await readNative(), target.native);
      assert.deepEqual(s.advanced.get('agx#0').params, target.native.agx);
      assert.deepEqual(pixels, target.pixels);
    };
    for (const hasBrilliance of [false, true]) {
      if (hasBrilliance) {
        s.setMany(Object.entries(profileSelection(100)));
        s.setMany([['whites', 5], ['whites_brilliance', 30]]);
        await s.settled();
      }
      const preset = await snap();
      s.setFields('agx', 0, { red_inset: 0.5208 });
      await s.settled();
      const edited = await snap();
      assert.notEqual(edited.values.profile, preset.values.profile);
      assert.notEqual(edited.values.whites, preset.values.whites);
      assert.equal(preset.customAgx, false);
      assert.equal(edited.customAgx, true);
      assert.equal(edited.native.balance.enabled, hasBrilliance);
      assert.equal(edited.native.balance.brilliance_highlights > 0, hasBrilliance);
      assert.deepEqual(edited.native.balance, preset.native.balance);
      assert.equal(edited.native.agx.red_rotation, preset.native.agx.red_rotation);
      assert.equal(s.advanced.has('colorbalancergb#0'), false);
      await restore(preset);
      await restore(edited);
    }
  } finally {
    setUserProfiles([]);
    await s.close();
  }
}));

test('Auto White Balance estimates the destination and is restored by batch undo and redo', { timeout: 120000 }, async () => fixture(async ({ images }) => {
  const groups = new Set(['basic:White Balance', 'auto-wb-on-paste', 'basic:Tone']);
  const source = { temp: 2400, tint: -120, exposure: 0.8 };
  const clip = makeClip(groups, source, undefined, []);
  assert.equal(clip.autoWB, true);
  assert.deepEqual(clip.values, { exposure: source.exposure });
  groups.delete('auto-wb-on-paste');
  assert.deepEqual(makeClip(groups, source, undefined, []).values, source);
  const [, color, mono] = images;
  let s = await open(mono);
  s.setMany([['bw_mode', 1]]);
  await s.close();
  // an edited photo the engine has decoded would otherwise open for its edit
  // alone, with no pipe for the estimate's previews (editOnlyMode)
  s = await open(color);
  s.setMany([['contrast', 5]]);
  await s.close();
  const whiteBalance = async (image) => {
    const session = await open(image);
    const { temp, tint } = session.values;
    await session.close();
    return { temp, tint };
  };
  const before = await whiteBalance(color);
  const monoBefore = await whiteBalance(mono);
  const asked = [];
  sent.hook = (cmd, args) => { if (cmd === 'open_image') asked.push(args.editOnly ?? null); };
  const result = await runPaste([color, mono], clip, () => {}, () => {}).finally(() => { sent.hook = null; });
  assert.equal(result.error, null);
  assert.deepEqual(asked, [null, null], 'auto white balance opens each photo with its pipe');
  const adjusted = await whiteBalance(color);
  assert.notDeepEqual(adjusted, before);
  assert.deepEqual(await whiteBalance(mono), monoBefore);

  await restorePaste(result.token, 'undo');
  assert.deepEqual(await whiteBalance(color), before);
  await restorePaste(result.token, 'redo');
  assert.deepEqual(await whiteBalance(color), adjusted);
}));

test('batch paste persists selected values and complete Kodak look, preserves other edits, undo/redo and virtual copies', {timeout:120000}, async () => fixture(async ({images,dir}) => {
  const lookPath=join(root,'app/looks/t3mujinpack/t3mujinpack - Color Negative_Kodak Gold 200.dtstyle');
  const source=await open(images[0]);
  applyClip(source,{values:{exposure:1},look:{name:'Kodak Gold 200',path:lookPath,amount:65}}); await source.close();
  // Session's opening history predates the applied look; read the live stack.
  const nativeLook=(await request({cmd:'history'})).items.find(h=>h.label==='look: Kodak Gold 200');assert(nativeLook);
  const styleParams=(await request({cmd:'module_state',op:nativeLook.op,priority:nativeLook.priority})).was.params;
  const pixels=async name=>{const rgba=join(dir,name+'.rgba');await request({cmd:'render',width:64,height:64,rgba});return readFileSync(rgba);};
  const copy=(await request({cmd:'copy',imgid:images[1].imgid})).image;
  const targets=[images[1],images[2],{imgid:copy.imgid,path:images[1].path}];
  const untouched=readFileSync(images[3].path+'.xmp','utf8');
  const before=[];
  let beforePixels;
  for(const i of targets) { const s=await open(i); before.push({exposure:s.values.exposure,vibrance:s.values.vibrance}); if(!beforePixels)beforePixels=await pixels('before');await s.close(); }
  let renders=0;
  sent.hook=cmd=>{if(cmd==='render')renders++;};
  const progress=[];
  const result=await runPaste(targets,{values:{exposure:1},look:{name:'Kodak Gold 200',path:lookPath,amount:65}},(n,total)=>progress.push([n,total]),()=>{});
  assert.equal(result.error,null); assert(result.token>0);
  assert.deepEqual(progress.at(-1),[3,3]);
  sent.hook=null;
  assert.equal(renders,0,'background paste never renders');
  let pastedPixels;
  for(const [n,i] of targets.entries()) {
    const s=await open(i); assert.equal(s.values.exposure,1); assert.equal(s.values.vibrance,before[n].vibrance);
    assert.equal(s.look,'Kodak Gold 200'); assert.equal(s.lookAmount,65);
    const h=s.history.find(h=>h.label==='look: Kodak Gold 200');assert(h);
    assert.equal((await request({cmd:'module_state',op:h.op,priority:h.priority})).was.params,styleParams,'complete native curve parameters travel with the look');
    if(!pastedPixels)pastedPixels=await pixels('pasted');
    assert(readFileSync(i.path+'.xmp','utf8').includes('look: Kodak Gold 200'));
    await s.close();
  }
  assert.equal(readFileSync(images[3].path+'.xmp','utf8'),untouched);
  assert.notDeepEqual(pastedPixels,beforePixels,'the pasted edit changes rendered pixels');
  const undo=await restorePaste(result.token,'undo'); assert(undo.every(i=>!i.error));
  for(const [n,i] of targets.entries()) { const s=await open(i); assert.equal(s.values.exposure,before[n].exposure); assert.equal(s.look,null); await s.close(); }
  await open(targets[0]);assert.deepEqual(await pixels('undone'),beforePixels,'undo restores rendered pixels');
  assert((await restorePaste(result.token,'redo')).every(i=>!i.error));
  await open(targets[0]);assert.deepEqual(await pixels('redone'),pastedPixels,'redo restores rendered pixels');
  for(const i of targets) { const s=await open(i); assert.equal(s.values.exposure,1); assert.equal(s.look,'Kodak Gold 200'); assert.equal(s.lookAmount,65); await s.close(); }
  await batch('release',result.token);
  await assert.rejects(batch('undo',result.token),/no longer available/);
  await stopEngine(); startEngine(join(root,'build/bin/darktable-engine'),join(images[0].path,'..','runtime'));
  for(const i of targets) { const s=await open(i); assert.equal(s.values.exposure,1); assert.equal(s.look,'Kodak Gold 200'); await s.close(); }
}));

test('batch validates all targets, rolls back a missing look, and refuses stale undo without changing another photo', {timeout:120000}, async () => fixture(async ({images}) => {
  await assert.rejects(batch('begin',0,[images[1].imgid,99999999]),/missing/);
  await assert.rejects(batch('begin',0,[images[1].imgid,images[1].imgid]),/duplicate/);
  const failed=await runPaste([images[1],images[2]],{values:{exposure:2},look:{name:'missing',path:'/does/not/exist',amount:100}},()=>{},()=>{});
  assert.equal(failed.token,null); assert.match(failed.error,/rolled back/);
  for(const [n,i] of images.slice(1,3).entries()) {const s=await open(i);assert.equal(s.values.exposure,(n+1)*.2); await s.close();}
  const result=await runPaste([images[1],images[2]],{values:{exposure:1}},()=>{},()=>{});
  assert.equal(result.error,null);
  const s=await open(images[2]); s.setMany([['exposure',2]]); await s.close();
  await assert.rejects(restorePaste(result.token,'undo'),/changed since/);
  const other=await open(images[1]); assert.equal(other.values.exposure,1); await other.close();
  await batch('release',result.token);
}));

test('batch mask replacement and undo preserve local edits and crop omitted from Copy', {timeout:120000}, async () => fixture(async ({images}) => {
  const s=await open(images[1]);
  s.addMask('old',[{type:'ellipse',x:.5,y:.5,rx:.2,ry:.2,angle:0,feather:.2}]);
  s.setLocal('old','exposure',.7); s.setMany([['crop_l',.1]]); await s.close();
  const before=await open(images[1]); const masks=structuredClone(before.masks), crop=before.values.crop_l; await before.close();
  const result=await runPaste([images[1],images[2]],{values:{exposure:1},masks:[]},()=>{},()=>{});
  assert.equal(result.error,null);
  const pasted=await open(images[1]); assert.equal(pasted.masks.length,0); assert.equal(pasted.values.crop_l,crop);await pasted.close();
  assert((await restorePaste(result.token,'undo')).every(i=>!i.error));
  const restored=await open(images[1]); assert.deepEqual(restored.masks,masks); assert.equal(restored.values.crop_l,crop);await restored.close();
  await batch('release',result.token);
}));

test('sidecar write failure reports failed recovery and retains snapshots for a retry', {timeout:120000}, async () => fixture(async ({images}) => {
  const path=images[2].path+'.xmp', backup=path+'.bak';
  renameSync(path,backup); mkdirSync(path);
  const result=await runPaste([images[1],images[2]],{values:{exposure:1}},()=>{},()=>{});
  assert.equal(result.recovery,true); assert(result.token>0); assert.match(result.error,/recovery failed/);
  rmSync(path,{recursive:true}); renameSync(backup,path);
  assert((await restorePaste(result.token,'abort')).every(i=>!i.error));
  for(const [n,i] of images.slice(1,3).entries()) {const s=await open(i);assert.equal(s.values.exposure,(n+1)*.2);await s.close();}
  await batch('release',result.token);
}));

test('new photos establish defaults before snapshot, preserving unticked preset edits through undo/redo', {timeout:120000}, async () => fixture(async ({dir,images}) => {
  const { preparePastePhoto }=await import('../app/src/pasteDefaults.ts');
  const path=join(dir,'fresh.jpg');copyFileSync(images[0].path,path);
  const fresh={path,imgid:(await requestTagged({cmd:'import',files:[path]})).images[0].imgid};
  const defaults={profile:0,compensation:0,auto:false,preset:{values:{vibrance:17,lens_profile:1,lens_ca:1,hp_enable:1},nonRaw:true}};
  let opens=0;sent.hook=cmd=>{if(cmd==='open_image')opens++;};
  const progress=[];
  const result=await runPaste([fresh,images[1]],{values:{exposure:1}},(n,total)=>progress.push([n,total]),()=>{},s=>preparePastePhoto(s,defaults));
  sent.hook=null;
  assert.equal(result.error,null);
  assert.equal(opens,2,'each target is opened once, defaults and paste together');
  assert.deepEqual(progress,[[0,2],[1,2],[2,2]],'one pass of progress');
  const pasted=await open(fresh);assert.equal(pasted.values.vibrance,17);assert.equal(pasted.values.exposure,1);
  assert.notEqual(pasted.values.lens_profile,1,'a JPEG keeps the camera\'s lens corrections');
  assert.notEqual(pasted.values.hp_enable,1,'a JPEG gets no raw-only settings');await pasted.close();
  assert((await restorePaste(result.token,'undo')).every(i=>!i.error));
  const undone=await open(fresh);assert.equal(undone.values.vibrance,17);assert.equal(undone.values.exposure,0);await undone.close();
  assert((await restorePaste(result.token,'redo')).every(i=>!i.error));
  const other=await open(images[1]);assert.equal(other.values.vibrance,5,'existing photo keeps its own edit');await other.close();
  await batch('release',result.token);
}));

test('a new JPEG gets the new-photos preset only when Also apply to JPEGs is on', {timeout:120000}, async () => fixture(async ({dir,images}) => {
  const { preparePastePhoto }=await import('../app/src/pasteDefaults.ts');
  const path=join(dir,'plain.jpg');copyFileSync(images[0].path,path);
  const fresh={path,imgid:(await requestTagged({cmd:'import',files:[path]})).images[0].imgid};
  const defaults={profile:0,compensation:0,auto:false,preset:{values:{vibrance:17,lens_profile:1}}};
  const result=await runPaste([fresh],{values:{exposure:1}},()=>{},()=>{},s=>preparePastePhoto(s,defaults));
  assert.equal(result.error,null);
  const pasted=await open(fresh);assert.equal(pasted.values.exposure,1);
  assert.notEqual(pasted.values.vibrance,17,'the preset is for raws');assert.notEqual(pasted.values.lens_profile,1);await pasted.close();
  await batch('release',result.token);
}));

// The first session of a never-processed JPEG once scaled its input without
// gamma correction, so undo could not match the frame the viewer had shown.
test('a fresh photo renders the same in its first session as after paste and undo', {timeout:120000}, async () => fixture(async ({dir}) => {
  const { preparePastePhoto }=await import('../app/src/pasteDefaults.ts');
  const path=join(dir,'first.jpg');copyFileSync(join(root,'app/sample/stairs-to-mountain.jpg'),path);
  const fresh={path,imgid:(await requestTagged({cmd:'import',files:[path]})).images[0].imgid};
  const pixels=async name=>{const rgba=join(dir,name+'.rgba');await request({cmd:'render',width:96,height:96,rgba});return readFileSync(rgba);};
  let s=await open(fresh);assert.equal(s.wasEdited,false);s.setMany([['tm_mode',1]]);await s.settled();
  const first=await pixels('first');await s.close();
  const lookPath=join(root,'app/looks/t3mujinpack/t3mujinpack - Color Negative_Kodak Gold 200.dtstyle');
  const result=await runPaste([fresh],{values:{exposure:1},look:{name:'Kodak Gold 200',path:lookPath,amount:35}},()=>{},()=>{},
    x=>preparePastePhoto(x,{profile:0,compensation:0,auto:false,preset:null}));
  assert.equal(result.error,null);
  assert((await restorePaste(result.token,'undo')).every(i=>!i.error));
  s=await open(fresh);assert.deepEqual(await pixels('undone'),first,'undo restores the first session\'s frame');await s.close();
  await batch('release',result.token);
}));

test('negative paste converts every target, disables legacy tone modules, and undo restores those modules', {timeout:120000}, async () => fixture(async ({images}) => {
  const {NEG_CHOICES}=await import('../app/src/manifest.ts');
  for(const i of images.slice(1,3)) {
    await open(i);await request({cmd:'set',op:'basecurve',enabled:true});await request({cmd:'save'});
  }
  const result=await runPaste(images.slice(1,3),{values:{...NEG_CHOICES,neg_on:1}},()=>{},()=>{});
  assert.equal(result.error,null);
  for(const i of images.slice(1,3)) {
    const s=await open(i);assert.equal(s.values.neg_on,1);
    assert(!s.history.some(h=>h.op==='basecurve'&&h.enabled));await s.close();
  }
  assert((await restorePaste(result.token,'undo')).every(i=>!i.error));
  for(const i of images.slice(1,3)) {const s=await open(i);assert.equal(s.values.neg_on,0);assert(s.history.some(h=>h.op==='basecurve'&&h.enabled));await s.close();}
  await batch('release',result.token);
}));

test('Auto on Paste balances each pasted negative on its crop and leaves an uncropped one alone', {timeout:240000}, async () => fixture(async ({images}) => {
  const {NEG_CHOICES}=await import('../app/src/manifest.ts');
  const groups=new Set(['negative','crop','auto-wb-on-paste']);
  const source={...NEG_CHOICES,neg_on:1,neg_temp:90,neg_tint:-40,crop_l:.1,crop_t:.1,crop_r:.9,crop_b:.9};
  const clip=makeClip(groups,source,undefined,[]);
  assert.equal(clip.autoWB,true);
  assert(!('neg_temp' in clip.values)&&!('neg_tint' in clip.values),'the source balance is measured, not copied');
  const result=await runPaste(images.slice(1,3),clip,()=>{},()=>{});
  assert.equal(result.error,null);
  assert.equal(result.unbalanced,0);
  for(const i of images.slice(1,3)) {
    const s=await open(i);
    assert.equal(s.values.neg_on,1);
    assert(s.values.neg_temp!==0||s.values.neg_tint!==0,'neg_temp/neg_tint were measured');
    assert.notEqual(s.values.neg_temp,90);
    await s.close();
  }
  const bare=makeClip(new Set(['negative','auto-wb-on-paste']),source,undefined,[]);
  const second=await runPaste([images[3]],bare,()=>{},()=>{});
  assert.equal(second.error,null);
  assert.equal(second.unbalanced,1);
  const s=await open(images[3]);
  assert.equal(s.values.neg_on,1);assert.equal(s.values.neg_temp,0);assert.equal(s.values.neg_tint,0);
  await s.close();
  await batch('release',result.token);await batch('release',second.token);
}));

test('reloading after batch undo retains native module states from earlier editing steps', {timeout:120000}, async () => fixture(async ({images}) => {
  await open(images[1]);await request({cmd:'set',op:'basecurve',enabled:true});await request({cmd:'save'});
  const original=await open(images[1]);
  const h=original.history.find(h=>h.op==='basecurve'&&h.enabled);assert(h);
  original.setModuleState(h,{enabled:false});await original.close();
  const result=await runPaste(images.slice(1,3),{values:{exposure:1}},()=>{},()=>{});assert.equal(result.error,null);
  const pasted=await open(images[1]);pasted.inheritUndo(original);await pasted.close();
  assert((await restorePaste(result.token,'undo')).every(i=>!i.error));
  const reopened=await open(images[1]);reopened.inheritUndo(pasted);
  reopened.setModuleState(h,{restore:'opened'});await reopened.close();
  const restored=await open(images[1]);assert(restored.history.some(h=>h.op==='basecurve'&&h.enabled));await restored.close();
  await batch('release',result.token);
}));

test('AI recipes survive mask persistence, rename and duplication, and legacy masks block before edits', {timeout:120000}, async () => fixture(async ({images,dir}) => {
  const s=await open(images[0]);
  const paths=[{hole:false,points:[[.2,.2,.2,.2,.2,.2],[.8,.2,.8,.2,.8,.2],[.5,.8,.5,.8,.5,.8]]}];
  const ai={kind:'object',points:[[.5,.4,1]],box:[.2,.2,.8,.8],inset:true,backdrop:true};
  s.addMask('renamable',[{type:'object',paths,ai}]);s.setLocal('renamable','l_exposure',.5);await s.close();
  const reopened=await open(images[0]);
  const pixels=async name=>{const rgba=join(dir,name+'.rgba');await request({cmd:'render',width:64,height:64,rgba});return readFileSync(rgba);};
  const withRecipe=await pixels('with-recipe');
  reopened.setShapes('renamable',[{type:'object',paths}]);await reopened.settled();
  assert.deepEqual(await pixels('without-recipe'),withRecipe,'metadata groups do not change rendered pixels');
  reopened.setShapes('renamable',[{type:'object',paths,ai}]);await reopened.settled();
  const recipe=reopened.masks.find(m=>m.name==='renamable').shapes[0].ai;
  assert.equal(recipe.kind,'object');assert.equal(recipe.inset,true);
  assert.ok(Math.abs(recipe.points[0][0]-.5)<1e-5);
  reopened.setMany([['crop_l',.1]]);await reopened.close();
  const cropped=await open(images[0]);
  const moved=cropped.masks.find(m=>m.name==='renamable').shapes[0].ai;
  assert.ok(Math.abs(moved.points[0][0]-(.5-.1)/.9)<.002,'object prompt follows crop');
  cropped.setMany([['crop_l',0]]);await cropped.close();
  const uncropped=await open(images[0]);
  assert.ok(Math.abs(uncropped.masks[0].shapes[0].ai.points[0][0]-.5)<.002,'prompt returns after uncrop');
  await uncropped.close();
  const toRename=await open(images[0]);
  toRename.renameMask('renamable','renamed');
  toRename.duplicateMask('renamed','duplicate');
  toRename.setShapes('duplicate',[{type:'object',paths,ai:{...ai,points:[[.3,.6,1]]}}]);
  toRename.setLocal('duplicate','l_exposure',.4);
  await toRename.close();
  const renamed=await open(images[0]);
  assert.equal(renamed.masks.find(m=>m.name==='renamed').shapes[0].ai.kind,'object');
  assert.equal(renamed.masks.find(m=>m.name==='duplicate').shapes[0].ai.kind,'object');
  assert.ok(Math.abs(renamed.masks.find(m=>m.name==='duplicate').shapes[0].ai.points[0][0]-.3)<1e-5);
  assert.ok(Math.abs(renamed.masks.find(m=>m.name==='renamed').shapes[0].ai.points[0][0]-.5)<1e-5);
  await renamed.close();
  const legacy={values:{exposure:9},masks:[{name:'old sky',invert:false,values:{},shapes:[{type:'object',paths}]}]};
  await assert.rejects(runPaste([images[1]],legacy,()=>{},()=>{}),/recreate it on the source/);
  const untouched=await open(images[1]);assert.equal(untouched.values.exposure,.2);await untouched.close();
  await stopEngine();startEngine(join(root,'build/bin/darktable-engine'),join(dir,'restart-runtime'));
  const fromXmp=await Session.open(images[0].path,null,view,()=>{},()=>{},true);
  assert.equal(fromXmp.masks.find(m=>m.name==='duplicate').shapes[0].ai.kind,'object');
  await fromXmp.close();
}));


test('Select Object paste reruns inference per destination, preserves manual components, undo/redo and failure rollback',
  {timeout:180000, skip:!existsSync(join(root,'build/ai-models/mask-object-sam21-small/config.json'))}, async () => fixture(async ({images}) => {
  const s=await open(images[0]);
  const paths=[{hole:false,points:[[.1,.1,.1,.1,.1,.1],[.2,.1,.2,.1,.2,.1],[.15,.2,.15,.2,.15,.2]]}];
  const manual={type:'ellipse',x:.3,y:.3,rx:.1,ry:.1,angle:0,feather:.1};
  s.addMask('Object',[{type:'object',paths,ai:{kind:'object',points:[[.5,.5,1]],inset:true,backdrop:false}},manual]);
  s.setLocal('Object','l_exposure',.6);await s.close();
  const source=await open(images[0]);const masks=structuredClone(source.masks);await source.close();
  let calls=0; sent.hook=cmd=>{if(cmd==='ai_object')calls++;};
  const before=calls;
  const result=await runPaste(images.slice(1,3),{values:{exposure:.9},masks},()=>{},()=>{});
  assert.equal(result.error,null);
  assert.equal(calls-before,2);
  for(const image of images.slice(1,3)) {
    const pasted=await open(image);const mask=pasted.masks.find(m=>m.name==='Object');
    assert.equal(mask.shapes[0].ai.kind,'object');assert.notDeepEqual(mask.shapes[0].paths,paths);
    assert.equal(mask.shapes[1].type,'ellipse');assert.ok(Math.abs(mask.values.l_exposure-.6)<1e-5);
    await pasted.close();
  }
  const count=calls;
  await restorePaste(result.token,'undo');await restorePaste(result.token,'redo');
  assert.equal(calls,count);
  await batch('release',result.token);
  let attempts=0;sent.hook=cmd=>{if(cmd==='ai_object'&&++attempts===2)throw Error('injected second destination inference failure');};
  const failed=await runPaste(images.slice(1,3),{values:{exposure:4},masks},()=>{},()=>{});
  assert.match(failed.error,/rolled back/);
  assert.equal(attempts,2);sent.hook=null;
  for(const image of images.slice(1,3)) {const restored=await open(image);assert.equal(restored.values.exposure,.9);assert.equal(restored.masks[0].shapes[0].ai.kind,'object');await restored.close();}
},true));

test('tone and look paste undo/redo preserves existing AI masks', {timeout:120000}, async () => fixture(async ({images,dir}) => {
  const paths=[{hole:false,points:[[.2,.2,.2,.2,.2,.2],[.8,.2,.8,.2,.8,.2],[.5,.8,.5,.8,.5,.8]]}];
  for(const image of images.slice(1,3)) {
    const s=await open(image);s.setMany([['exposure',0]]);
    s.addMask('Object',[{type:'object',paths,ai:{kind:'object',points:[[.5,.4,1]],inset:true,backdrop:true}}]);
    s.setLocal('Object','l_exposure',.1);await s.close();
  }
  const result=await runPaste(images.slice(1,3),{values:{exposure:1},look:{name:'Kodak Gold 200',path:join(root,'app/looks/t3mujinpack/t3mujinpack - Color Negative_Kodak Gold 200.dtstyle'),amount:35}},()=>{},()=>{});
  assert.equal(result.error,null);
  let s=await open(images[1]);assert.equal(s.values.exposure,1);await s.close();
  await restorePaste(result.token,'undo');
  s=await open(images[1]);assert.equal(s.values.exposure,0);
  const {BUILTIN_PRESETS}=await import('../app/src/Presets.tsx');
  for(const p of BUILTIN_PRESETS.filter(p=>!p.rawOnly))await s.preview(32,p.values);
  await s.preview(32,{},join(root,'app/looks/t3mujinpack/t3mujinpack - Color Negative_Kodak Gold 200.dtstyle'));
  await s.preview(32,{},null);
  await assert.rejects(request({cmd:'preview',size:32,rgba:join(dir,'failed-preview.rgba'),edits:[{op:'channelmixerrgb',instance:'failed preview',enabled:true,params:{invalid_field:1}}]}),/has no field/);
  await s.close();
  await restorePaste(result.token,'redo');
  s=await open(images[1]);assert.equal(s.values.exposure,1);assert.equal(s.masks[0].shapes[0].ai.kind,'object');await s.close();
  await batch('release',result.token);
}));

// Copy Settings' Advanced modules: a named second exposure and velvia go to
// each target with their whole state; pasting again replaces them rather
// than stacking new instances (darktable's paste picks the same name)
test('paste carries Advanced instances Simple cannot show, once', {timeout:120000}, async () => fixture(async ({images}) => {
  const source=await open(images[0]);
  const p1=(await request({cmd:'instance',action:'new',op:'exposure',priority:0})).priority;
  await request({cmd:'instance',action:'rename',op:'exposure',priority:p1,name:'lift'});
  await request({cmd:'set',op:'exposure',priority:p1,params:{exposure:-0.25}});
  await request({cmd:'set',op:'velvia',priority:0,params:{strength:40},enabled:true});
  const copies=await source.copyAdvanced(); await source.close();
  assert.deepEqual(copies.map(c=>`${c.op}:${c.name}`).sort(),['exposure:lift','velvia:']);
  const read=async(i)=>{
    const s=await open(i);
    const list=(await request({cmd:'instances'})).instances;
    const lift=list.filter(x=>x.op==='exposure'&&x.name==='lift');
    const got=lift.length===1?(await request({cmd:'get',modules:{[`exposure@${lift[0].priority}`]:['exposure'],'velvia@0':['strength']}})).modules:null;
    await s.close();
    return {lifts:lift.length,exposure:got?.[`exposure@${lift[0].priority}`].params.exposure,velvia:got?.['velvia@0']};
  };
  for (let round=0; round<2; round++) {
    const r=await runPaste(images.slice(1,3),{values:{},advanced:copies},()=>{},()=>{});
    assert.equal(r.error,null);
    for (const i of images.slice(1,3)) {
      const got=await read(i);
      assert.equal(got.lifts,1,`round ${round}: exposure "lift" instances`);
      assert.ok(Math.abs(got.exposure+0.25)<1e-6,`round ${round}: lift exposure ${got.exposure}`);
      assert.equal(got.velvia.enabled,true); assert.ok(Math.abs(got.velvia.params.strength-40)<1e-6);
    }
  }
}));

test('an Advanced instance is pasted onto a photo whose mask has the module\'s last instance', {timeout:240000}, async () => fixture(async ({images}) => {
  const ellipse=[{type:'ellipse',x:.5,y:.5,rx:.2,ry:.2,angle:0,feather:.2}];
  const exposures=async()=>(await request({cmd:'instances'})).instances.filter(x=>x.op==='exposure');
  for (const name of ['lift','']) for (const withMasks of [false,true]) {
    const label=`${name||'unnamed'}, masks ${withMasks?'pasted':'kept'}`;
    const [src,dst]=withMasks?[images[0],images[1]]:[images[2],images[3]];
    let s=await open(src);
    for (const x of await exposures()) if (x.owner===null&&x.priority>0) await request({cmd:'instance',action:'delete',op:'exposure',priority:x.priority});
    const p=(await request({cmd:'instance',action:'new',op:'exposure',priority:0})).priority;
    if (name) await request({cmd:'instance',action:'rename',op:'exposure',priority:p,name});
    await request({cmd:'set',op:'exposure',priority:p,params:{exposure:-0.25}});
    const advanced=(await s.copyAdvanced()).filter(c=>c.op==='exposure'&&!c.fields);
    assert.equal(advanced.length,1,label);
    await s.close();
    s=await open(dst);
    if (!s.masks.some(m=>m.name==='spot')) { s.addMask('spot',ellipse); s.setLocal('spot','l_exposure',.7); }
    await s.settled();
    const before=await exposures(); await s.close();
    assert.ok(before.some(x=>x.owner==='mask'),label);
    const own=before.filter(x=>x.owner===null).length;
    const masks=withMasks?[{name:'copied',invert:false,shapes:ellipse,values:{l_exposure:.4}}]:undefined;
    const tokens=[];
    for (let round=0; round<2; round++) {
      const r=await runPaste([dst],{values:{},masks,advanced},()=>{},()=>{});
      assert.equal(r.error,null,`${label}, round ${round}`);
      tokens.push(r.token);
      s=await open(dst);
      const list=await exposures(), mine=list.filter(x=>x.owner===null);
      assert.equal(mine.length,own+1,`${label}, round ${round}: instances`);
      const got=(await request({cmd:'get',modules:{[`exposure@${mine.at(-1).priority}`]:['exposure']}})).modules;
      assert.ok(Math.abs(Object.values(got)[0].params.exposure+0.25)<1e-6,label);
      const mask=s.masks.find(m=>m.name===(withMasks?'copied':'spot'));
      assert.ok(Math.abs(mask.values.l_exposure-(withMasks?.4:.7))<1e-3,`${label}: the mask keeps its own exposure`);
      await s.close();
    }
    for (const token of tokens.reverse()) assert.ok((await restorePaste(token,'undo')).every(i=>!i.error),label);
    s=await open(dst);
    assert.equal((await exposures()).filter(x=>x.owner===null).length,own,`${label}: undone`);
    await s.close();
  }
}));

test('batch reset closes the active photo in the engine before discarding history, and supports undo/redo', {timeout:120000}, async () => fixture(async ({images}) => {
  const targets = [images[1], images[2]];
  // Edit both targets, leaving the second one open in the engine (as after editing
  // two photos and switching to Grid mode).
  for (const i of targets) {
    const s = await open(i);
    s.setMany([['exposure', 1.25]]);
    await s.close();
  }
  // Session.close() only flushes saves; without closeImage(), discarding the open
  // photo fails and rolls back the whole batch.
  const options = (drop_metadata) => async () => ({ automatic: { rights: '', creator: '', keywords: [] }, drop_metadata });
  const withoutClose = await runReset(targets, () => {}, () => {}, options(false));
  assert.equal(withoutClose.token, null);
  assert.match(withoutClose.error, /close the photo first/);
  assert.match(withoutClose.error, /batch rolled back/);
  for (const i of targets) assert.equal((await commands.meta(i.imgid)).image.edited, true);

  // Closing the engine session (as pauseForPaste does) lets all targets reset cleanly,
  // and calling closeImage() again when nothing is open is a no-op.
  await commands.closeImage();
  await commands.closeImage();
  const saved = [];
  const reset = await runReset(targets, () => {}, (u) => saved.push(u), options(false));
  assert.equal(reset.error, null);
  assert(reset.token > 0);
  assert.deepEqual(saved, targets.map((i) => ({ imgid: i.imgid, edited: false, error: null, keywords: [] })));
  for (const i of targets) assert.equal((await commands.meta(i.imgid)).image.edited, false);

  const undone = await restorePaste(reset.token, 'undo');
  assert(undone.every((u) => !u.error));
  for (const i of targets) assert.equal((await commands.meta(i.imgid)).image.edited, true);

  const redone = await restorePaste(reset.token, 'redo');
  assert(redone.every((u) => !u.error));
  for (const i of targets) assert.equal((await commands.meta(i.imgid)).image.edited, false);

  await batch('undo', reset.token);
  await batch('release', reset.token);

  // With the sidecar deleted too, the rating goes and undo brings it back.
  const rated = targets[0];
  await commands.metaSet(rated.imgid, { rating: 4 });
  const dropped = await runReset([rated], () => {}, () => {}, options(true));
  assert.equal(dropped.error, null);
  assert.equal(dropped.kept, 0);
  assert.equal((await commands.meta(rated.imgid)).image.rating, 0);
  assert(!existsSync(rated.path + '.xmp'));
  await restorePaste(dropped.token, 'undo');
  const back = (await commands.meta(rated.imgid)).image;
  assert.deepEqual([back.rating, back.edited], [4, true]);
  assert(existsSync(rated.path + '.xmp'));
  await batch('release', dropped.token);
}));

// custom colors are read with the pipe alone, which a paste onto an edited photo goes without
test('an empty list of custom colors clears those of an edited photo', {timeout:120000}, async () => fixture(async ({images}) => {
  const color={id:1,ucsHue:0.6,fulcrum:0.18,hue:0,saturation:40,lightness:20,uniformity:0,hidden:false,range:null};
  const s=await open(images[1]);s.setCustomHsl([color]);await s.close();
  const had=await open(images[1]);assert.equal(had.customHsl.length,1);await had.close();
  const asked=[];sent.hook=(cmd,args)=>{if(cmd==='open_image')asked.push(args.editOnly);};
  const result=await runPaste([images[1],images[2]],{values:{exposure:1},customHsl:[]},()=>{},()=>{});
  sent.hook=null;
  assert.equal(result.error,null);
  assert.equal(asked.at(-1),'any','a photo without custom colors is still opened for its edit alone');
  const cleared=await open(images[1]);assert.equal(cleared.values.exposure,1);assert.deepEqual(cleared.customHsl,[]);await cleared.close();
  await batch('release',result.token);
}));

// #177: making the Uniformity instance cleared the mask of the color's other one
test('a pasted custom color with Uniformity keeps its range', {timeout:120000}, async () => fixture(async ({images}) => {
  const range=hue=>({type:'color',hue,width:0.05,feather:0.04,chroma:0.05});
  const color=(id,hue,uniformity)=>({id,ucsHue:hue,fulcrum:0.18,hue:20,saturation:30,lightness:10,uniformity,hidden:false,range:range(hue)});
  const colors=[color(1,0.63,50),color(2,0.07,0),color(3,0.11,30)];
  const masked=async(i,scope,ops)=>{
    const s=await open(i);
    const {instances}=await request({cmd:'instances'});
    const own=instances.filter(m=>['colorbalancergb','colorharmonizer'].includes(m.op)&&scope(m.name));
    assert.equal(own.length,ops);
    for(const m of own)assert.equal(m.masked,true,`${m.op} ${m.name} has no mask`);
    await s.close();
  };
  const result=await runPaste([images[1]],{values:{exposure:1},customHsl:colors},()=>{},()=>{});
  assert.equal(result.error,null);
  await masked(images[1],n=>n.startsWith('immage hsl '),5);
  await batch('release',result.token);
  // and in a mask of its own
  const shape={type:'ellipse',x:0.5,y:0.5,rx:0.2,ry:0.2,rotation:0,feather:0.1};
  const s=await open(images[2]);
  await request({cmd:'mask',name:'Sky',shapes:[shape]});
  await request({cmd:'hsl_custom',mask:'Sky',colors});
  const {instances}=await request({cmd:'instances'});
  const own=instances.filter(m=>/#hsl\d+$/.test(m.name));
  assert.equal(own.length,5);
  for(const m of own)assert.equal(m.masked,true,`${m.op} ${m.name} has no mask`);
  await s.close();
}));

test('a film simulation pasted onto a converted negative turns the conversion off', {timeout:120000}, async () => fixture(async ({images}) => {
  const s=await open(images[1]);s.setMany([['neg_on',1]]);await s.close();
  const result=await runPaste([images[1]],{values:{sf_on:1}},()=>{},()=>{});
  assert.equal(result.error,null);
  const film=await open(images[1]);assert.deepEqual([film.values.sf_on,film.values.neg_on],[1,0]);await film.close();
  await batch('release',result.token);
  const back=await runPaste([images[1]],{values:{neg_on:1}},()=>{},()=>{});
  assert.equal(back.error,null);
  const negative=await open(images[1]);assert.deepEqual([negative.values.sf_on,negative.values.neg_on],[0,1]);await negative.close();
  await batch('release',back.token);
}));

// A photo already edited is pasted onto without its raw decoded or a pipe
// (runPaste's editOnlyMode, session.c _open_edit_only). Its saved edit must
// be the one a full open saves: two copies edited alike, one pasted onto
// through each open, in an engine that has decoded neither ("any", the
// library's record) or both ("decoded", the record a decode leaves).
// IMMAGE_TEST_RAW names raws (colon-separated) to check besides the sample
// JPEG, as their defaults read what only a decode provides
const editOnlyPhotos = [join(root,'app/sample/stairs-to-mountain.jpg'), ...(process.env.IMMAGE_TEST_RAW?.split(':').filter(Boolean) ?? [])];
for (const photo of editOnlyPhotos)
test(`an edited ${photo.split('.').pop()} is pasted onto without its raw or pipe, saving what a full open saves`, {timeout:300000}, async () => {
  const { editOnlyMode }=await import('../app/src/batchPaste.ts');
  const dir=mkdtempSync(join(tmpdir(),'immage-editonly-')), home=join(dir,'runtime'), ext=photo.split('.').pop();
  const strip=x=>x.replace(/(xmp:\w*Date\w*|darktable:\w+_timestamp|xmpMM:DerivedFrom)="[^"]*"/g,'').replace(/[a-z]+\d\.\w+/g,'F');
  const any={values:{exposure:0.8,contrast:14,vibrance:-12,tc_shadows:9}};
  const decoded={values:{...any.values,temp:5600,tint:6,lens_profile:1,crop_l:0.05,crop_r:0.9}};
  assert.equal(editOnlyMode(any),'any');
  assert.equal(editOnlyMode(decoded),'decoded');
  assert.equal(editOnlyMode({...any,masks:[]}),null,'masks are mapped through the pipe');
  assert.equal(editOnlyMode({...decoded,autoWB:true}),null,'auto white balance measures a preview');
  const cases=[['any',any],['decoded',decoded]];
  const files=cases.flatMap((_,k)=>['full','edit'].map(w=>{const p=join(dir,`${w}${k}.${ext}`);copyFileSync(photo,p);return p;}));
  try {
    startEngine(join(root,'build/bin/darktable-engine'),home,null);
    const imported=async()=>(await requestTagged({cmd:'import',files})).images.map((i,k)=>({path:files[k],imgid:i.imgid}));
    for (const t of await imported()) { const s=await open(t); s.endBaseline(); s.setMany([['exposure',0.3],['shadows',11]]); await s.close(); }
    await stopEngine();
    // the library is in memory (main.c): a new engine imports the edits from the sidecars
    startEngine(join(root,'build/bin/darktable-engine'),home,null);
    const targets=await imported();
    for (const [k,[mode,clip]] of cases.entries()) {
      const [full,edit]=targets.slice(2*k,2*k+2);
      if (mode==='decoded') await (await open(edit)).close();
      const asked=[];sent.hook=(cmd,args)=>{if(cmd==='open_image')asked.push(args.editOnly);};
      const pasted=await runPaste([edit],clip,()=>{},()=>{});
      sent.hook=null;
      assert.equal(pasted.error,null);assert.deepEqual(asked,[mode]);
      const s=await Session.open(full.path,full.imgid,view,()=>{},()=>{},true);
      assert.equal(s.pipeless,false);applyClip(s,clip,true);await s.close();
      const xmp=f=>strip(readFileSync(`${f.path}.xmp`,'utf8'));
      assert.equal(xmp(edit),xmp(full),`${mode}: the pipeless paste saved another edit`);
      await batch('release',pasted.token);
    }
    // and the engine took it so: a pipeless session serves params alone
    const s=await Session.open(targets[0].path,targets[0].imgid,view,()=>{},()=>{},true,'any');
    assert.equal(s.pipeless,true);
    await assert.rejects(request({cmd:'render',width:32,height:32,rgba:join(dir,'x.rgba')}),/needs the photo opened with its pipe/);
    await s.close();
    // a paste leaves its last target open: Reset Photos closes it first
    await commands.closeImage();
  } finally { sent.hook=null; await stopEngine(); rmSync(dir,{recursive:true,force:true}); }
});

// Pasting a tone mapper onto photos already edited with another one switches
// the other off (module_state), which an edit-only open must serve
const toneRaw = process.env.IMMAGE_TEST_RAW?.split(':').filter(Boolean)[0];
test('an edit-only paste of AgX switches off the filmic an edited raw uses', {timeout:300000, skip: !toneRaw && 'set IMMAGE_TEST_RAW'}, async () => {
  const dir=mkdtempSync(join(tmpdir(),'immage-editonly-tm-')), home=join(dir,'runtime');
  const path=join(dir,'filmic.'+toneRaw.split('.').pop());copyFileSync(toneRaw,path);
  const engine=join(root,'build/bin/darktable-engine');
  try {
    startEngine(engine,home,null);
    const imported=async()=>({path,imgid:(await requestTagged({cmd:'import',files:[path]})).images[0].imgid});
    let s=await open(await imported());
    s.endBaseline(); s.setModuleState({op:'filmicrgb',priority:0},{enabled:true}); await s.close();
    s=await open(await imported());
    assert(s.activeToneMappers().some(t=>t.op==='filmicrgb'),'the raw starts with filmic on');await s.close();
    await stopEngine();
    startEngine(engine,home,null);
    const target=await imported();
    const asked=[];sent.hook=(cmd,args)=>{if(cmd==='open_image')asked.push(args.editOnly);};
    const pasted=await runPaste([target],{values:{tm_mode:TM_AGX}},()=>{},()=>{}).finally(()=>{sent.hook=null;});
    assert.equal(pasted.error,null);assert.deepEqual(asked,['any']);
    s=await open(target);
    assert.deepEqual(s.activeToneMappers().map(t=>t.op),['agx']);await s.close();
    await batch('release',pasted.token);
  } finally { sent.hook=null; await stopEngine(); rmSync(dir,{recursive:true,force:true}); }
});

// a record an earlier decode left is trusted only while the file is the one
// decoded: one saved over since has its EXIF read again but keeps the old
// decode's black levels and coefficients, so it is opened in full
test('a photo changed on disk since its decode is opened with its pipe', {timeout:120000}, async () => fixture(async ({images}) => {
  const [, target] = images;
  await (await open(target)).close();
  let s = await Session.open(target.path, target.imgid, view, () => {}, () => {}, true, 'decoded');
  assert.equal(s.pipeless, true, 'decoded and unchanged: edit only');await s.close();
  const later = new Date(Date.now() + 5000);
  utimesSync(target.path, later, later);
  s = await Session.open(target.path, target.imgid, view, () => {}, () => {}, true, 'decoded');
  assert.equal(s.pipeless, false, 'saved over since: opened in full');await s.close();
}));
