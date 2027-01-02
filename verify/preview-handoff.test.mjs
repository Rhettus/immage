// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire(new URL('../app/package.json',import.meta.url));
const {transformSync}=await import(require.resolve('rolldown/experimental'));
// Exercise the actual UI paint callback with canvas/DOM boundaries stubbed.
const source=readFileSync(new URL('../app/src/App.tsx',import.meta.url),'utf8');
const start=source.indexOf('  const paintFrame = useCallback(');
const end=source.indexOf('  // timed for the performance overlay',start);
assert.ok(start>=0&&end>start);
const {code}=transformSync('paint.ts',source.slice(start,end));
const create=new Function('env',`with(env) { ${code}; return paintFrame; }`);
const ref=current=>({current});
function fixture() {
  const calls=[];
  const env={
    perf:{time(_name,fn){return fn();}},
    useCallback:callback=>callback,
    draftShown:ref(true),dragging:ref(false),session:ref(null),
    baModeRef:ref('off'),gridRef:ref(false),croppingRef:ref(false),setCropReady(){},loupeEnabledRef:ref(false),
    loupeCanvas:ref(null),loupeMeta:ref(null),setLoupeShown(){},
    clipRef:ref({low:false,high:false}),
    canvas:ref({width:2,height:2,dataset:{},getContext(){return {putImageData(){calls.push(['cpu']);}};}}),
    invalidateClip(){},frameGenerations:{histogram:{next(){}}},
    canvasFrames:{draw(){calls.push(['cpu']);}},
    ImageData:class {},paintClip(){},full:ref(null),sharpMeta:ref(null),rotatePreview:ref(null),placed:f=>f,
    setShownView(){},placeLayers(){calls.push(['place']);},updatePlacement(){calls.push(['placement']);},
    baseStale:ref(false),overviewHash:ref(null),autoPending:ref(false),tonePending:ref(null),wbTarget:ref(null),
    sharpLater:()=>false,SHARP_AFTER_MS:4000,
    scheduleBase(delay){calls.push(['base',delay]);},scheduleCopy(delay){calls.push(['copy',delay]);},keepStatusUntil:ref(0),setStatus(){calls.push(['status']);},
  };
  const f={width:2,height:2,fullWidth:4,fullHeight:4,x:0,y:0,
    view:{width:2,height:2,scale:0.5},pixels:new Uint8ClampedArray(16),trace:{}};
  return {env,f,calls,paint:create(env)};
}
test('clipping follows the sharp layer on a draft before the final frame',()=>{
  const {env,f,paint}=fixture();
  const clips=[];
  env.clipRef.current.high=true;
  env.dragging.current=true;
  env.paintClip=(...args)=>clips.push(args);
  f.view.draft=true;
  paint(f);
  assert.deepEqual(clips,[['sharp',f]]);
});
test('release presents native pixels and completes frame bookkeeping',()=>{
  const {env,f,calls,paint}=fixture();
  paint(f);
  assert.deepEqual(calls.map(c=>c[0]),['cpu','place','placement','copy','status']);
  assert.equal(env.draftShown.current,false);assert.equal(env.sharpMeta.current,f);
});
test('settling rotate preview clears when the rendered frame lands',()=>{
  const {env,f,paint}=fixture();
  const s={warmDrafts(){}};
  env.session.current=s;
  env.rotatePreview.current={session:s,settling:false};
  paint(f);
  assert.ok(env.rotatePreview.current,'active mid-drag rotate preview stays until release');
  env.rotatePreview.current.settling=true;
  paint(f);
  assert.equal(env.rotatePreview.current,null,'settling rotate preview clears once the rendered frame paints');
});

// On the CPU a quick fitted frame is followed by its sharp one, which waits
// for a longer pause in editing.
test('a quick fitted frame puts off its sharp one',()=>{
  const delay=later=>{
    const {env,f,calls,paint}=fixture();
    env.sharpLater=()=>later;
    paint(f);
    return calls.find(c=>c[0]==='copy')[1];
  };
  assert.equal(delay(false),600);
  assert.equal(delay(true),4000);
});

// Copy bitmaps finish asynchronously; stale copies must report a discard rather
// than a displayed frame, and each accepted copy must close its draw span.
const copyStart=source.indexOf('      s.onCopy = (f) => {');
const copyEnd=source.indexOf('      s.thumbSize =',copyStart);
const copyCode=transformSync('copy.ts',source.slice(copyStart,copyEnd)).code;
const createCopy=new Function('env',`with(env) { ${copyCode}; return s.onCopy; }`);
function copyFixture() {
  const calls=[],pending=[];
  const s={},token={};
  const env={s,session:ref(s),token,frameOwner:ref(token),copyCanvas:ref({getContext(){return {drawImage(){calls.push('pixels');}};}}),
    copyGen:ref(0),copyMeta:ref(null),placed:f=>f,placeLayers(){calls.push('place');},setCopyOn(on){calls.push(on);},
    ImageData:class {},createImageBitmap(){return new Promise(resolve=>pending.push(resolve));},
    perf:{begin(){calls.push('begin');return 1;},finish(){calls.push('finish');},
      drawStart(){calls.push('draw.start');},drawEnd(){calls.push('draw.end');},discard(_trace,reason){calls.push(reason);}}};
  const f={width:1,height:1,pixels:new Uint8ClampedArray(4),trace:{}};
  return {env,calls,pending,f,copy:createCopy(env)};
}
test('copy bitmap completion draws and closes the frame lifecycle',async()=>{
  const {copy,f,pending,calls}=copyFixture();copy(f);
  pending[0]({close(){calls.push('close');}});await new Promise(setImmediate);
  assert.deepEqual(calls,['begin','finish','draw.start','pixels','place',true,'close','draw.end']);
});
test('a late copy bitmap is closed and recorded as discarded',async()=>{
  const {copy,f,pending,calls,env}=copyFixture();copy(f);env.session.current=null;
  pending[0]({close(){calls.push('close');}});await new Promise(setImmediate);
  assert.deepEqual(calls,['begin','finish','close','copy-bitmap-obsolete']);
});
test('opening a photo prevents the previous copy from repainting the cleared canvas', async () => {
  const {copy, f, pending, calls, env} = copyFixture();
  copy(f);
  env.frameOwner.current = {};
  copy(f);
  assert.equal(pending.length, 1);
  pending[0]({close() { calls.push('close'); }});
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['begin', 'finish', 'close', 'copy-bitmap-obsolete']);
});

test('slow preset hovers keep only the latest request and never publish a previous photo', async () => {
  const start=source.indexOf('  const showHover = ');
  const end=source.indexOf('\n  };',start);
  assert.ok(start>0 && end>start);
  const {code}=transformSync('hover.ts',source.slice(start,end+5));
  const draws=[],requests=[],shown=[],navigator=[];
  let timer;
  const env={
    window:{setTimeout(fn){timer=fn;},clearTimeout(){timer=null;}},
    hoverToken:ref(0),presetHoverBusy:ref(false),hoverFrom:ref(null),hoverTimer:ref(0),hoverRendering:ref(null),
    session:ref({idle:true}),viewport:()=>({w:1,h:1}),full:ref(null),viewZ:ref(null),
    track:async promise=>await promise,perf:{time(_,fn){fn();}},placeLayers(){},
    ImageData:class {constructor(pixels){this.pixels=pixels;}},
    navigatorUpdates:{submit(update){navigator.push(update);}},
    hoverCanvas:ref({getContext:()=>({putImageData(image){draws.push(image.pixels);}})}),
    setHoverShown(value){shown.push(value);},
  };
  const hover=new Function('env',`with(env){${code}; return showHover;}`)(env);
  const first=Promise.withResolvers();
  const run=(id,wait)=>{
    hover('tiles',async()=>{requests.push(id);await wait;return {width:1,height:1,pixels:id};},false);
    return timer();
  };
  const pending=[run(1,first.promise),run(2),run(3)];
  assert.deepEqual(requests,[1]);
  first.resolve();
  await Promise.all(pending);
  assert.deepEqual(requests,[1,3]);
  assert.deepEqual(draws,[3]);
  assert.deepEqual(shown,['tiles']);
  // the Navigator gets the one picture shown, until another hover replaces it
  assert.equal(navigator.length,1);
  assert.equal(navigator[0].source,env.hoverCanvas.current);
  assert.equal(navigator[0].valid(),true);
  const next=run(4);
  assert.equal(navigator[0].valid(),false);
  env.session.current={idle:true};
  await next;
  assert.deepEqual(draws,[3]);
  assert.equal(navigator.length,1);
  assert.equal(env.presetHoverBusy.current,false);
});
