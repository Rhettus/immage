// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(new URL('../app/package.json',import.meta.url));
const {transformSync}=await import(require.resolve('rolldown/experimental'));
const source=readFileSync(new URL('../app/src/App.tsx',import.meta.url),'utf8');
const start=source.indexOf('  const prepareCropView =');
const end=source.indexOf('  const enterCrop =',start);
assert.ok(start>=0&&end>start);
const {code}=transformSync('crop.ts',source.slice(start,end));
const create=new Function('env',`with(env) { ${code}; return prepareCropView; }`);
const ref=current=>({current});
test('crop transition removes previous pixels and stops zoom before the replacement arrives',()=>{
  const cleared=[], canceled=[];
  const env={
    resetCanvases(){env.canvasesReset=true;},resetHistogram(){env.histogramReset=true;},
    loupeDisplays:ref(new Map()),
    pixelWorker:ref({dispose(){env.workerDisposed=true;}}),
    sharpMeta:ref({}),baseMeta:ref({}),loupeMeta:ref({}),overviewHash:ref('old'),
    setCropReady(ready){env.cropReady=ready;},
    placementRef:ref({fullWidth:800,fullHeight:600}),
    anim:ref({raf:42,end:{x:0.2},asked:{scale:1}}),
    cancelAnimationFrame(id){canceled.push(id);},
    zoomRef:ref(1),setZoomState(z){env.zoom=z;},center:ref({x:0.2,y:0.7}),
  };
  for(const name of ['canvas','baseCanvas','clipSharp','clipBase','loupeCanvas']) {
    env[name]=ref({width:800,height:600,getContext(){return {
      clearRect(...args){cleared.push([name,...args]);},
    };}});
  }
  create(env)();
  assert.equal(env.canvasesReset,true);assert.equal(env.histogramReset,true);
  assert.equal(env.workerDisposed,true);
  assert.equal(env.pixelWorker.current,null);
  assert.equal(cleared.length,5);
  for(const [, ...rect] of cleared) assert.deepEqual(rect,[0,0,800,600]);
  for(const name of ['sharpMeta','baseMeta','overviewHash']) assert.equal(env[name].current,null);
  assert.equal(env.cropReady,false);
  assert.equal(env.placementRef.current,null);
  assert.deepEqual(canceled,[42]);
  assert.deepEqual(env.anim.current,{raf:null,end:null,asked:null});
  assert.equal(env.zoomRef.current,'fit');
  assert.equal(env.zoom,'fit');
  assert.deepEqual(env.center.current,{x:0.5,y:0.5});
});

test('entering crop republishes unchanged placement when the replacement frame arrives',()=>{
  const start=source.indexOf('  const updatePlacement =');
  const end=source.indexOf('  const paintFrame =',start);
  assert.ok(start>=0&&end>start);
  const {code}=transformSync('placement.ts',source.slice(start,end));
  const makePlacement=new Function('env',`with(env) { ${code}; return updatePlacement; }`);
  const placement={fullWidth:800,fullHeight:600,scale:1,x:0,y:0,width:800,height:600};
  let updates=0;
  const env={
    resetCanvases(){},resetHistogram(){},pixelWorker:ref(null),loupeDisplays:ref(new Map()),
    sharpMeta:ref({}),baseMeta:ref(null),loupeMeta:ref(null),overviewHash:ref(null),
    setCropReady(){},anim:ref({raf:null,end:null,asked:null}),
    zoomRef:ref('fit'),setZoomState(){},center:ref({x:0.5,y:0.5}),
    placementRef:ref(placement),full:ref({w:800,h:600}),viewZ:ref(1),
    viewport(){return {w:800,h:600};},setPlacement(p){updates++;assert.deepEqual(p,placement);},
  };
  for(const name of ['canvas','baseCanvas','clipSharp','clipBase','loupeCanvas']) env[name]=ref(null);
  const updatePlacement=makePlacement(env);
  updatePlacement();
  assert.equal(updates,0,'ordinary unchanged frames still skip placement updates');
  create(env)();
  env.sharpMeta.current={}; // the uncropped replacement frame has arrived
  updatePlacement();
  assert.equal(updates,1,'the replacement restores the crop overlay even with identical geometry');
  updatePlacement();
  assert.equal(updates,1,'subsequent identical frames remain deduplicated');
});


test('entering crop preserves displayed orientation before resetting placement', () => {
  const start = source.indexOf('  const enterCrop =');
  const end = source.indexOf('  const leaveCrop =', start);
  assert.ok(start >= 0 && end > start);
  const {code} = transformSync('enter-crop.ts', source.slice(start, end));
  const enter = new Function('env', `with(env) { ${code}; return enterCrop; }`);
  for (const [width, height] of [[600, 900], [900, 600], [600, 600]]) {
    for (const cropped of [false, true]) {
      const env = {
        session: ref({values: cropped ? {crop_l: 0.1, crop_t: 0.1, crop_r: 0.9, crop_b: 0.9,
          crop_rd: 3, crop_rn: 2} : {}, bypass() {}}),
        gridRef: ref(false), croppingRef: ref(false), cropRequestRef: ref(0),
        placementRef: ref({fullWidth: width, fullHeight: height}),
        cropCustoms: [], ASPECTS: [{id: '3:2', ratio: [3, 2]}],
        ensureRightOpen() {}, setBaMode() {}, setCompare() {},
        prepareCropView() { env.placementRef.current = null; },
        setCropRect() {}, setCropOwn() {}, setCropEntry() {}, setCropAspect() {},
        setCropPortrait(value) { env.portrait = value; }, setCropping() {},
      };
      enter(env)();
      assert.equal(env.portrait, height > width);
      assert.equal(env.placementRef.current, null);
    }
  }
});

test('entering crop from Grid opens the target photo, skips videos, and cancels stale async opens', async () => {
  const start = source.indexOf('  const enterCrop =');
  const end = source.indexOf('  const leaveCrop =', start);
  assert.ok(start >= 0 && end > start);
  const {code} = transformSync('enter-crop-grid.ts', source.slice(start, end));
  const enter = new Function('env', `with(env) { ${code}; return enterCrop; }`);

  const makeEnv = (overrides = {}) => {
    const calls = [];
    const env = {
      session: ref({values: {}, context: {orientation: 0, sensorWidth: 6000, sensorHeight: 4000}, bypass(m, on) { calls.push(['bypass', m, on]); }}),
      gridRef: ref(true), croppingRef: ref(false), cropRequestRef: ref(0),
      statsOpenRef: ref(false), previewRef: ref(false), openGen: ref(1),
      inspectedRef: ref({imgid: 1, kind: 'RAW'}),
      shownRef: ref([{imgid: 1, kind: 'RAW'}, {imgid: 2, kind: 'RAW'}]),
      selectionRef: ref(new Set([1])), pickAnchor: ref(1),
      placementRef: ref(null),
      cropCustoms: [], ASPECTS: [],
      isVideo: item => item.kind === 'VIDEO',
      photoOnly: item => item.kind !== 'VIDEO',
      isOpen: item => item.imgid === 1,
      photoToOpenOnLeaveGrid(_grid, _shown, sel, _anchor, isOpenFn) {
        const id = [...sel][0];
        const item = env.shownRef.current.find(x => x.imgid === id) ?? null;
        return item && !isOpenFn(item) ? item : null;
      },
      setGrid(on) { env.gridRef.current = on; calls.push(['setGrid', on]); },
      ensureRightOpen() { calls.push(['ensureRightOpen']); },
      setBaMode() {}, setCompare() {},
      prepareCropView() { env.placementRef.current = null; },
      setCropRect() {}, setCropOwn() {}, setCropEntry() {}, setCropAspect() {},
      setCropPortrait(v) { env.portrait = v; },
      setCropping(v) { env.cropping = v; },
      openEntry: async () => true,
      calls,
      ...overrides,
    };
    return env;
  };

  // 1. Selected photo is already open: leaves Grid and enters Crop immediately.
  const sameEnv = makeEnv();
  enter(sameEnv)();
  assert.equal(sameEnv.gridRef.current, false);
  assert.equal(sameEnv.croppingRef.current, true);
  assert.equal(sameEnv.cropping, true);
  assert.deepEqual(sameEnv.calls.slice(0, 2), [['setGrid', false], ['ensureRightOpen']]);
  assert.ok(sameEnv.calls.some(([c, m, on]) => c === 'bypass' && m === 'crop' && on === true));

  // 2. Selected item is a video: stays in Grid and does nothing.
  const videoEnv = makeEnv({
    inspectedRef: ref({imgid: 3, kind: 'VIDEO'}),
    shownRef: ref([{imgid: 1, kind: 'RAW'}, {imgid: 3, kind: 'VIDEO'}]),
    selectionRef: ref(new Set([3])), pickAnchor: ref(3),
  });
  enter(videoEnv)();
  assert.equal(videoEnv.gridRef.current, true);
  assert.equal(videoEnv.croppingRef.current, false);
  assert.deepEqual(videoEnv.calls, []);

  // 3. Different photo selected: leaves Grid, awaits openEntry, and enters Crop on the new portrait session.
  let resolveOpen;
  const diffEnv = makeEnv({
    inspectedRef: ref({imgid: 2, kind: 'RAW'}),
    selectionRef: ref(new Set([2])), pickAnchor: ref(2),
    openEntry(target) {
      diffEnv.openGen.current++;
      return new Promise(r => { resolveOpen = r; });
    },
  });
  enter(diffEnv)();
  assert.equal(diffEnv.gridRef.current, false, 'leaves Grid immediately');
  assert.equal(diffEnv.croppingRef.current, false, 'waits for target photo to open');
  diffEnv.session.current = {
    values: {},
    context: {orientation: 0, sensorWidth: 4000, sensorHeight: 6000},
    bypass(m, on) { diffEnv.calls.push(['bypass', m, on]); },
  };
  resolveOpen(true);
  await new Promise(r => setImmediate(r));
  assert.equal(diffEnv.croppingRef.current, true);
  assert.equal(diffEnv.portrait, true, 'uses new portrait session context when placement is not ready yet');

  // 4. Grid reopened while openEntry is in flight: cancels entering Crop.
  let resolveCancelled;
  const raceEnv = makeEnv({
    inspectedRef: ref({imgid: 2, kind: 'RAW'}),
    selectionRef: ref(new Set([2])), pickAnchor: ref(2),
    openEntry() {
      raceEnv.openGen.current++;
      return new Promise(r => { resolveCancelled = r; });
    },
  });
  enter(raceEnv)();
  raceEnv.setGrid(true);
  raceEnv.cropRequestRef.current++;
  resolveCancelled(true);
  await new Promise(r => setImmediate(r));
  assert.equal(raceEnv.croppingRef.current, false);
  assert.equal(raceEnv.gridRef.current, true);
});
