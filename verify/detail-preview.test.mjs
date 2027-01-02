// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDetailControl } from '../app/src/detailPreview.ts';
const pixels=(...values)=>new Uint8ClampedArray(values);

test('detail eligibility excludes Exposure and other tone controls',()=>{
  for(const id of ['texture','clarity','dehaze','sharp_amount','detail_texture_gain_fine','l_detail_clarity_halo_control','l_sharpness','l_usm','usm_amount','usm_threshold','l_noise','l_dehaze','nr_luminance','grain_size'])assert.equal(isDetailControl(id),true,id);
  for(const id of ['contrast','l_contrast','exposure','highlights','shadows','temp','saturation','l_exposure'])assert.equal(isDetailControl(id),false,id);
});

// Exercise native preview scheduling and detail-control lifecycle without an engine.
const require=createRequire(new URL('../app/package.json',import.meta.url));
const reactPath=require.resolve('react');
const {transformSync}=await import(require.resolve('rolldown/experimental'));
registerHooks({
  resolve(spec,ctx,next){
    if(spec==='@tauri-apps/api/core')return {url:'data:text/javascript,export async function invoke(){return {};}',shortCircuit:true};
    if(spec==='react')return next(reactPath,ctx);
    if(spec.startsWith('./')||spec.startsWith('../'))for(const ext of ['.ts','.tsx']){
      const url=new URL(spec+ext,ctx.parentURL);if(existsSync(url))return next(url.href,ctx);
    }
    return next(spec,ctx);
  },
  load(url,ctx,next){
    if(!url.startsWith('file:')||!/\.tsx?$/.test(url))return next(url,ctx);
    const path=fileURLToPath(url),out=transformSync(path,readFileSync(path,'utf8'),{jsx:{runtime:'automatic'}});
    if(out.errors?.length)throw Error(JSON.stringify(out.errors));
    return {format:'module',source:out.code,shortCircuit:true};
  },
});
globalThis.localStorage={getItem:()=>null,setItem:()=>{}};
globalThis.window=globalThis;
let nextFrame=0;
const animationFrames=new Map();
globalThis.requestAnimationFrame=callback=>{const id=++nextFrame;animationFrames.set(id,callback);return id;};
globalThis.cancelAnimationFrame=id=>animationFrames.delete(id);
test.afterEach(()=>{assert.equal(animationFrames.size,0,'test left a queued preview');});
const {Session}=await import('../app/src/session.ts');
const {neutralLocal}=await import('../app/src/masks.ts');
const full={width:1,height:1,scale:1,x:0,y:0};
test('History preserves unchanged Advanced fields after a mapped profile rewrite', () => {
  const s = new Session(() => full, () => {}, error => { throw Error(error); });
  const before = { op: 'agx', priority: 0, enabled: true, defaults: {},
    params: { red_inset: 0.1, red_rotation: 0 } };
  const after = { ...before, params: { ...before.params, red_inset: 0.5208 } };
  const other = { ...before, priority: 1 };
  s.advanced = new Map([['agx#0', before], ['agx#1', other]]);
  const writes = [];
  s.setAdvanced = (...args) => writes.push(args);
  s.restoreAdvanced(new Map([['agx#0', after], ['agx#1', other]]), new Set(['agx']), true);
  assert.deepEqual(writes, [['agx', 0, after.params, true]]);
  writes.length = 0;
  s.restoreAdvanced(new Map([['agx#0', after]]), new Set(), true);
  assert.deepEqual(writes, [['agx', 0, { red_inset: 0.5208 }, true]]);
  writes.length = 0;
  s.restoreAdvanced(new Map([['agx#0', before]]), new Set(['agx']), false);
  assert.deepEqual(writes, []);
});

for (const change of ['pan','resize','release']) test(`ordinary in-flight preview is discarded after ${change}`,async()=>{
  let view={...full,draft:true},finish,started;
  const ready=new Promise(resolve=>{started=resolve;});
  const shown=[],errors=[];
  const s=new Session(()=>({...view}),f=>shown.push(f),e=>errors.push(e));
  let renders=0;
  s.renderView=async requested=>{
    if(++renders===1){started();await new Promise(resolve=>{finish=resolve;});}
    return {width:1,height:1,fullWidth:1,fullHeight:1,x:0,y:0,view:requested,
      pixels:pixels(10,20,30,255),ms:1,hash:BigInt(renders)};
  };
  s.requestRender();await ready;
  view=change==='pan'?{...view,x:1}:change==='resize'?{...view,width:2}:{...view,draft:false};
  s.requestRender();finish();
  for(let i=0;i<100&&!s.idle;i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.deepEqual(errors,[]);assert.equal(s.idle,true);
  assert.equal(shown.length,1);assert.deepEqual(shown[0].view,view);
});
function session(){
  const shown=[],active=[];let pumping=0;
  const s=new Session(()=>({...full,draft:true}),f=>shown.push(f),e=>{throw Error(e);});
  s.pump=async()=>{pumping++;};s.values={texture:0,exposure:0};
  s.onDetailControl=id=>active.push(id);
  return {s,shown,active,pumping:()=>pumping};
}
test('loupe is ineligible for ordinary sliders even when they share a module',()=>{
  const {s}=session();s.detailView=()=>full;
  s.set('saturation',20);assert.equal(s.draftView({...full,draft:true},['colorbalancergb']).detail,undefined);
  for(const id of ['contrast','l_contrast']) {
    s.set(id,20);
    assert.equal(s.activeDetailControl,null);
    assert.equal(s.draftView({...full,draft:true},['colorbalancergb']).detail,undefined);
  }
});

test('detail drags start in the loupe without full-size probe frames',()=>{
  const {s}=session();
  s.detailView=()=>({width:480,height:480,scale:0.4,x:120,y:60});
  s.set('texture',20);
  for(let i=0;i<3;i++) {
    const view=s.draftView({width:1200,height:900,draft:true},['diffuse']);
    assert.deepEqual(view,{width:480,height:480,scale:0.4,x:120,y:60,draft:true,detail:true,loupe:true});
    s.draftTimed({view,ms:300},1);
  }
  const release={width:2400,height:1800};
  assert.equal(s.draftView(release,[]),release);
});

test('grain uses native loupe feedback',()=>{
  const {s}=session();s.values.grain_amount=0;s.values.grain_size=25;
  s.detailView=()=>({width:480,height:480,scale:0.4,x:0,y:0});
  for(const id of ['grain_amount','grain_size']) {
    assert.equal(isDetailControl(id),true);
    s.set(id,40);
    assert.equal(s.activeDetailControl,id);
    assert.equal(s.draftView({...full,draft:true},['grain']).loupe,true);
  }
});

test('disabling the loupe keeps detail and grain at full visible resolution',()=>{
  const {s}=session();s.detailView=()=>null;
  const exact={width:2400,height:1800,scale:0.8,x:120,y:60};
  s.exactView=()=>exact;
  for(const [id,op] of [['texture','diffuse'],['sharp_amount','sharpen'],
    ['nr_luminance','denoiseprofile'],['nr_color','denoiseprofile'],['nr_detail','denoiseprofile'],
    ['l_nr_color','denoiseprofile'],['grain_amount','grain']]) {
    s.values[id]=0;s.set(id,10);
    for(let i=0;i<3;i++) {
      const view=s.draftView({width:1200,height:900,draft:true},[op]);
      assert.deepEqual(view,{...exact,draft:true,detail:true},id);
      s.draftTimed({view,ms:300},1);
    }
  }
  s.set('exposure',1);
  const ordinary={width:1200,height:900,draft:true};
  assert.equal(s.draftView(ordinary,['exposure']),ordinary);
  assert.equal(s.draftView(exact,[]),exact,'release uses the ordinary exact view');
});

for (const mode of ['idle', 'disabled', 'moved']) test(`persistent loupe request: ${mode}`, async()=>{
  let view=mode==='disabled'?null:{...full};
  const shown=[],errors=[],rendered=[];
  const s=new Session(()=>full,f=>shown.push(f),e=>errors.push(e));
  s.detailView=()=>view;
  s.idleRender=async(requested,every,use)=>{
    rendered.push(requested);
    assert.equal(every,true);
    if(mode==='moved')view={...full,x:10};
    use({view:requested});
  };
  s.requestLoupe();
  for(let i=0;i<100&&!s.idle;i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.deepEqual(errors,[]);
  assert.equal(s.idle,true);
  assert.equal(rendered.length,mode==='disabled'?0:1);
  assert.equal(shown.length,mode==='idle'?1:0);
  if(mode==='idle')assert.deepEqual(shown[0].view,{...full,detail:true,loupe:true});
});

test('module preferences refresh unused tools and preserve global and masked edits', () => {
  const storage = globalThis.localStorage;
  globalThis.localStorage = { getItem: key => key.endsWith('.mode') ? 'custom'
    : (key.endsWith('.choices') || key.endsWith('.choices.masks')) ? '{"clarity":1,"texture":1}' : null };
  try {
    const { s } = session();
    s.values = { mod_clarity: 0, mod_texture: 0, clarity: 0, texture: 0 };
    s.neutral = { clarity: 0, texture: 0 };
    s.foreign = new Set();
    s.masks = [{ name: 'edited', values: { ...neutralLocal(), mod_texture: 0, l_texture: 20 } },
      { name: 'unused', values: { ...neutralLocal(), mod_texture: 0, l_texture: 0 } }];
    s.set = (id, value) => { s.values[id] = value; };
    let updates = 0; s.onModules = () => updates++;
    s.refreshModuleChoices();
    assert.equal(s.values.mod_clarity, 1); assert.equal(s.values.mod_texture, 1);
    assert.equal(updates, 1);
    assert.equal(s.masks[0].values.mod_texture, 0, 'edited mask keeps its module');
    assert.equal(s.masks[0].values.l_texture, 20);
    assert.equal(s.masks[1].values.mod_texture, 1, 'unused mask follows its preference');
    s.values = { mod_clarity: 0, mod_texture: 0, clarity: 20, texture: 0 };
    s.refreshModuleChoices();
    assert.equal(s.values.mod_clarity, 0); assert.equal(s.values.clarity, 20);
    assert.equal(s.values.mod_texture, 1, 'mask edits do not block unused global tools');
  } finally { globalThis.localStorage = storage; }
});

test('idle edits batch on animation frames; in-flight edits resume with latest values without another callback',async()=>{
  const shown=[],edits=[],errors=[];
  let finish,started;
  const ready=new Promise(resolve=>{started=resolve;});
  const s=new Session(()=>({...full,draft:true}),f=>shown.push(f),e=>errors.push(e));
  s.values={exposure:0};
  s.scheduleSave=()=>{};
  s.moduleEdit=op=>({op,params:{exposure:s.values.exposure}});
  s.renderView=async(view,_kind,_cycle,_base,_have,changes)=>{
    edits.push(structuredClone(changes));
    if(edits.length===1){started();await new Promise(resolve=>{finish=resolve;});}
    return {width:1,height:1,fullWidth:1,fullHeight:1,x:0,y:0,view,
      pixels:pixels(10,20,30,255),ms:1,hash:BigInt(edits.length)};
  };
  s.set('exposure',1,true);
  s.set('exposure',2,true);
  assert.equal(edits.length,0,'idle edits wait for the frame');
  assert.equal(animationFrames.size,1,'idle input burst shares a callback');
  const callback=[...animationFrames.values()][0];
  callback();await ready;
  s.set('exposure',3,true);
  s.set('exposure',4,true);
  assert.equal(edits.length,1,'no concurrent render');
  assert.equal(animationFrames.size,0,'the active render itself coalesces edits');
  finish();
  for(let i=0;i<100&&!s.idle;i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.deepEqual(errors,[]);
  assert.equal(s.idle,true);
  assert.equal(edits.length,2,'latest edits rendered without advancing animation clock');
  assert.equal(edits[0][0].params.exposure,2);
  assert.equal(edits[1][0].params.exposure,4);
  assert.equal(shown.length,2,'continuous dragging continues presenting frames');
});

const singlePixel = (view, hash=1n) => ({
  width:1, height:1, fullWidth:1, fullHeight:1, x:0, y:0,
  pixels:pixels(10,20,30,255), ms:1, view, hash,
});

test('Advanced primary drags deliver a frame before readback and keep the latest write', async () => {
  const seen=[], writes=[], read=[], errors=[];
  const first=Promise.withResolvers();
  const s=new Session(()=>({...full,draft:true}),f=>seen.push(f.hash),e=>errors.push(e));
  s.scheduleSave=()=>{};
  s.reread=async op=>read.push([op,seen.length]);
  s.renderView=async(view,kind,cycle,every,have,edits)=>{
    assert.equal(kind,'edit');
    assert.equal(edits.length,1);
    const edit=edits[0];
    assert.equal(edit.priority,0);
    writes.push(edit.params.exposure);
    if(writes.length===1)await first.promise;
    return singlePixel(view,BigInt(writes.length));
  };
  s.setFields('exposure',0,{exposure:1},true);
  s.flushEdits();
  s.setFields('exposure',0,{exposure:2},true);
  s.setFields('exposure',0,{exposure:3},true);
  assert.deepEqual(writes,[1]);
  first.resolve();
  await s.settled();
  assert.deepEqual(errors,[]);
  assert.deepEqual(writes,[1,3]);
  assert.deepEqual(seen,[1n,2n]);
  assert.deepEqual(read,[['exposure',2]]);
  s.abandon();
});

for(const action of ['reset','advanced','pan'])test('a same-scale background copy during '+action,async()=>{
  const gate=Promise.withResolvers(),errors=[];
  const s=new Session(()=>full,()=>{},e=>errors.push(e));
  s.onCpu=()=>false;
  s.renderView=async v=>{await gate.promise;return singlePixel(v);};
  s.requestCopy(1,{w:1,h:1});
  assert.equal(s.baseRendering,true);
  if(action==='reset')s.resetAdvanced('exposure',0);
  if(action==='advanced')s.setFields('exposure',0,{exposure:1},true);
  if(action==='pan')s.requestRender();
  assert.equal(s.baseRendering,action==='pan');
  s.abandon();
  gate.resolve();
  await new Promise(setImmediate);
  assert.deepEqual(errors,[]);
});

test('pad release waits for visible pixels but not the following base render',async()=>{
  const main=Promise.withResolvers(),base=Promise.withResolvers(),errors=[];
  const s=new Session(()=>full,()=>s.requestThumb(),e=>errors.push(e));
  s.renderView=async(v,kind)=>{
    await (kind==='base'?base:main).promise;
    return singlePixel(v);
  };
  s.requestRender();
  let ready=false, idle=false;
  const shown=s.settled(true).then(()=>{ready=true;});
  const all=s.settled().then(()=>{idle=true;});
  await new Promise(setImmediate);
  assert.equal(ready,false);
  main.resolve();
  await shown;
  assert.equal(s.baseRendering,true);
  assert.equal(idle,false);
  base.resolve();
  await all;
  assert.deepEqual(errors,[]);
});

test('close with no retained frame needs no view, and abandon wakes a waiter',async()=>{
  const gate=Promise.withResolvers();
  const s=new Session(()=>full,()=>{},assert.fail);
  let runs=0;
  s.renderView=async v=>{runs++;return singlePixel(v);};
  await s.close();
  assert.equal(runs,0);
  const next=new Session(()=>full,()=>{},assert.fail);
  next.renderView=async v=>{await gate.promise;return singlePixel(v);};
  next.requestRender();
  const waiting=next.settled();
  next.abandon();
  await waiting;
  gate.resolve();
});

test('draft warm-up only runs for a quiet view and requests no pixel delivery',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const s=new Session(()=>full,()=>{},assert.fail);
  const runs=[];
  s.draftSize=()=>({...full,draft:true});
  s.renderView=async(v,kind,cycle,every,have,edits,warmup)=>{
    runs.push([v.draft,warmup||undefined]);return singlePixel(v);
  };
  s.warmDrafts();
  s.requestRender();
  await s.settled();
  t.mock.timers.tick(500);
  assert.deepEqual(runs,[[undefined,undefined]]);
  s.warmDrafts();
  s.warmDrafts();
  t.mock.timers.tick(500);
  await s.settled();
  assert.deepEqual(runs,[[undefined,undefined],[true,true]]);
  s.abandon();
});

test('an edit received while restoring Before runs before settlement', async () => {
  const gate=Promise.withResolvers(), started=Promise.withResolvers(), writes=[];
  const s=new Session(()=>full,()=>{},assert.fail);
  s.scheduleSave=()=>{};
  s.moduleEdit=op=>({op,params:{exposure:s.values.exposure}});
  s.engineBefore=true;
  s.pumpTyped=async name=>{
    assert.equal(name,'before_view');
    started.resolve();
    await gate.promise;
  };
  s.renderView=async (v,_kind,_cycle,_base,_have,edits)=>{
    writes.push(...edits);
    return singlePixel(v);
  };
  s.requestRender();
  await started.promise;
  s.set('exposure',1.75);
  const waiting=s.settled();
  gate.resolve();
  await waiting;
  assert.equal(s.engineBefore,false);
  assert.equal(writes.length,1);
  assert.equal(writes[0].params.exposure,1.75);
  s.abandon();
});

// a RAW's opening: the Look pad's pictures, then the first sharp frame
const opening=(more={})=>{
  const s=new Session(()=>({width:800,height:600}),()=>{},assert.fail), log=[];
  s.pumpTyped=async(name)=>{log.push(name);};
  s.mappedEdit=op=>({op});
  s.markUnsaved=()=>{};
  s.renderView=async v=>{log.push('sharp');return singlePixel(v);};
  Object.assign(s,{baseline:true,padTurn:'due',padFirst:()=>true,...more});
  return {s,log};
};
test('a pad on show goes before the first sharp frame, with the settings in the engine',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {s,log}=opening();
  s.padFilling=()=>true;
  s.dirty.add('agx'); s.requestRender();
  for(let i=0;i<20;i++)await Promise.resolve();
  assert.deepEqual(log,['set_params']);
  assert.equal(s.padsTurn,true);
  assert.equal(s.idle,false,'nothing else may start');
  s.requestThumb(); s.requestRender();
  for(let i=0;i<20;i++)await Promise.resolve();
  assert.deepEqual(log,['set_params'],'another frame of the fitted view does not cut in');
  // the camera JPEG's crop comes late: in, and the pad keeps its turn
  s.dirty.add('exposure'); s.flushEdits();
  for(let i=0;i<20;i++)await Promise.resolve();
  assert.deepEqual(log,['set_params','set_params']);
  assert.equal(s.padsTurn,true);
  s.needThumb=false;
  s.endPadTurn(); await s.settled();
  assert.deepEqual(log,['set_params','set_params','sharp']);
  s.abandon();
});
test('the first sharp frame does not wait for a pad that asks nothing, hangs, or is cut short by an edit',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const begin=async(more)=>{const o=opening(more);o.s.requestRender();for(let i=0;i<20;i++)await Promise.resolve();return o;};
  const none=await begin();
  assert.equal(none.s.padsTurn,true);
  t.mock.timers.tick(800); await none.s.settled();
  assert.deepEqual(none.log,['sharp']);
  const hung=await begin({padFilling:()=>true});
  t.mock.timers.tick(4999); assert.deepEqual(hung.log,[]);
  t.mock.timers.tick(1); await hung.s.settled();
  assert.deepEqual(hung.log,['sharp']);
  const edited=await begin({padFilling:()=>true,baseline:false});
  edited.s.dirty.add('exposure'); edited.s.flushEdits(); await edited.s.settled();
  assert.deepEqual(edited.log,['sharp'],'the edit goes with the frame at once');
  const hidden=await begin({padFirst:()=>false}); await hidden.s.settled();
  assert.deepEqual(hidden.log,['sharp']);
  for(const o of [none,hung,edited,hidden])o.s.abandon();
});
test('a zoom or pan ends the pad\'s turn, or keeps it from starting',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const zoomed={width:800,height:600,scale:1,x:900,y:700};
  const turn=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
  const {s,log}=opening({padFilling:()=>true});
  s.requestRender(); await turn();
  assert.equal(s.padsTurn,true);
  s.size=()=>zoomed; s.requestRender(); await s.settled();
  assert.deepEqual(log,['sharp']);
  assert.equal(s.padsTurn,false);
  s.abandon();
  const early=opening({padFilling:()=>true});
  early.s.size=()=>zoomed;
  early.s.requestRender(); await early.s.settled();
  assert.deepEqual(early.log,['sharp']);
  early.s.abandon();
  // while the opening's settings go in: the turn must not start after all
  const during=opening({padFilling:()=>true}), gate=Promise.withResolvers();
  during.s.pumpTyped=async name=>{during.log.push(name);await gate.promise;};
  during.s.dirty.add('agx'); during.s.requestRender(); await turn();
  during.s.endPadTurn(); during.s.requestRender(); gate.resolve();
  await during.s.settled();
  assert.deepEqual(during.log,['set_params','sharp']);
  during.s.abandon();
});
test('a zoom asked for before the first frame is made once its size is known',()=>{
  const app=readFileSync(new URL('../app/src/App.tsx',import.meta.url),'utf8');
  const start=app.indexOf('  const zoomAskedEarly = '), end=app.indexOf('\n  };',start);
  assert.ok(start>0&&end>start);
  const {code}=transformSync('zoom.ts',app.slice(start,end+5));
  const calls=[], env={zoomRef:{current:1},full:{current:null},viewZ:{current:0},center:{current:null},fitScale:()=>0.25,animateTo:z=>calls.push([z,env.zoomRef.current])};
  const early=new Function('env',`with(env){${code}; return zoomAskedEarly;}`)(env);
  const s={endPadTurn:()=>calls.push('end')};
  early(s);
  assert.deepEqual([calls,env.zoomRef.current],[['end'],1]);
  env.full.current={w:10,h:10}; early(s);
  assert.deepEqual(calls,['end',[1,'fit']],'eased from the fitted view');
  assert.deepEqual([env.viewZ.current,env.center.current],[0.25,{x:0.5,y:0.5}],'also after a quick frame, which leaves none');
  env.zoomRef.current='fit'; early(s);
  assert.equal(calls.length,2);
});
// App.tsx's own code for a zoom during an opening, run with stand-ins for the page
const zooming=()=>{
  const app=readFileSync(new URL('../app/src/App.tsx',import.meta.url),'utf8');
  const cut=(from,to)=>{const i=app.indexOf(from),j=app.indexOf(to,i);assert.ok(i>0&&j>i,from);return app.slice(i,j+to.length);};
  const log=[],ref=v=>({current:v}),token={};
  const session=()=>({endPadTurn:()=>log.push('end'),requestRender:()=>log.push('render')});
  const env={zoomRef:ref('fit'),full:ref(null),viewZ:ref(0),center:ref(null),printViewRef:ref(false),setZoomState(){},
    anim:ref({raf:null,end:null,asked:null,zoom:'fit'}),session:ref(session()),performance,fitScale:()=>0.25,
    scaleFor:z=>z==='fit'?0.25:z,centeredZoom:z=>z==='fit',clampViewCenter:c=>c,anchoredCenter:()=>null,
    currentView:()=>({zoom:env.anim.current.zoom}),requestAnimationFrame:()=>7,token,frameOwner:ref(token),firstPainted:ref(null),
    openingSharp:ref(token),gridRef:ref(false),layout:{right:true},loadClosedSections:()=>new Set(),
    loadEditMode:()=>'simple',loadBasicView:()=>'look',
    loadAutoToneNew:()=>false,loadNewPhotosProfile:()=>0,PROFILE_MATCH:1,
    drawFrame:()=>{env.full.current={w:10,h:10};},loader:ref(null),editedPreviews:{release(){}},onFirstFrame:undefined,fresh:undefined};
  const first=cut('(f) => {\n        if (frameOwner.current !== token) return;\n        drawFrame(f);','ready?.();\n      }');
  const pad=cut('(edited) => openingSharp.current === token','!== PROFILE_MATCH))');
  const {code}=transformSync('open.ts',cut('  const animateTo = ','\n  };')+cut('  const zoomAskedEarly = ','\n  };')
    +`\nconst firstFrame=${first};const padFirst=${pad};`);
  return {env,log,session,app,...new Function('env',`with(env){${code}; return {animateTo,zoomAskedEarly,firstFrame,padFirst};}`)(env)};
};
test('the first sharp frame waits only for a Look pad that is on show',()=>{
  const shown=(more)=>{const z=zooming(); Object.assign(z.env,more); return z.padFirst(true);};
  assert.equal(shown({}),true);
  assert.equal(shown({loadBasicView:()=>'sliders'}),false,"Basic's Sliders tab, the default");
  assert.equal(shown({loadEditMode:()=>'advanced'}),false,'Advanced mode');
  assert.equal(shown({loadClosedSections:()=>new Set(['basic/Look'])}),false,'its section folded');
  assert.equal(shown({layout:{right:false}}),false,'the side panel hidden');
});
test('a zoom before the first frame ends the pad\'s turn, and that frame makes it',()=>{
  const {env,log,session,app,animateTo,firstFrame,padFirst}=zooming();
  assert.equal(padFirst(true),true);
  env.fresh=env.session.current;
  animateTo(1);
  assert.deepEqual(log,['end','render']);
  assert.equal(padFirst(true),false,'a photo that opens after the zoom was asked for');
  firstFrame({});
  assert.deepEqual([env.anim.current.zoom,env.anim.current.raf,env.anim.current.asked],[1,7,{zoom:1}],'eased to 100%');
  // only the first frame does it
  env.anim.current={raf:null,end:null,asked:null,zoom:'fit'}; env.zoomRef.current=1; firstFrame({});
  assert.equal(env.anim.current.raf,null);
  // a frame in before the page has taken the session on leaves it to that
  const early=zooming();
  early.env.fresh=session(); early.env.zoomRef.current=1; early.firstFrame({});
  assert.equal(early.env.anim.current.raf,null);
  assert.match(app,/\n      session\.current = s;\n      zoomAskedEarly\(s\);/);
});
test('the opening\'s settings leave no drag rule behind, and AI Denoise among them means no pad\'s turn',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {s}=opening({padFilling:()=>true,aheadReduced:false});
  s.requestRender(); for(let i=0;i<20;i++)await Promise.resolve();
  assert.equal(s.padsTurn,true);
  assert.equal(s.aheadReduced,null);
  s.abandon();
  const denoised=opening({padFilling:()=>true});
  denoised.s.values.aidn_on=1;
  denoised.s.requestRender(); await denoised.s.settled();
  assert.deepEqual(denoised.log,['sharp']);
  denoised.s.abandon();
});
test('a quick frame of a view since left is not shown',async()=>{
  let view={width:800,height:600}; const shown=[];
  const s=new Session(()=>view,f=>shown.push(f.view),assert.fail);
  s.raw=true; s.values.capture=1; s.rawRerun=true;
  s.renderView=async v=>{if(v.draft)view={width:800,height:600,scale:1,x:9,y:9};return singlePixel(v);};
  s.requestRender(); await s.settled();
  assert.deepEqual(shown.map(v=>!!v.draft),[false]);
  s.abandon();
});
test('a zoom made as the quick frame is shown does not wait for the fitted sharp one',async()=>{
  const log=[]; let view={width:800,height:600};
  const s=new Session(()=>view,f=>{if(f.view.draft)view={width:800,height:600,scale:1,x:9,y:9};},assert.fail);
  s.raw=true; s.values.capture=1; s.rawRerun=true;
  s.renderView=async v=>{log.push(v.draft?'quick':v.scale?'zoomed':'fitted');return singlePixel(v);};
  s.requestRender(); await s.settled();
  assert.deepEqual(log,['quick','zoomed']);
  s.abandon();
});
test('leaving a photo stops its settled frame, and asks for no other; an edit does not stop it',async()=>{
  const {commands}=await import('../app/src/commands.ts');
  const was=commands.cancelRender, gate=Promise.withResolvers();
  let runs=0,stops=0;
  commands.cancelRender=async()=>{stops++;gate.reject('canceled');};
  try{
    const s=new Session(()=>full,()=>{},assert.fail);
    s.renderView=async()=>{runs++;await gate.promise;};
    s.requestRender();
    s.needRender=true; await s.pump();
    assert.equal(stops,0);
    s.hold(); s.stopSharp(); s.stopSharp();
    await s.settled();
    assert.deepEqual([runs,stops],[1,1]);
    s.abandon();
  }finally{commands.cancelRender=was;}
});
test('leaving a photo during the pad\'s turn or its quick frame asks for no sharp frame, and one that stays gets it',async()=>{
  const px=v=>({width:1,height:1,fullWidth:1,fullHeight:1,x:0,y:0,view:v,pixels:pixels(1,2,3,255),ms:1,hash:1n});
  const make=(over)=>{
    const log=[],s=new Session(()=>({width:1,height:1}),()=>{},assert.fail);
    s.pumpTyped=async n=>{log.push(n);};
    s.renderView=async v=>{log.push(v.draft?'quick':'sharp');if(v.draft)await s.gate;return px(v);};
    Object.assign(s,{baseline:false},over);
    return {s,log};
  };
  {
    const {s,log}=make({padTurn:'due',padFirst:()=>true});
    s.padFilling=()=>true;
    s.requestRender();
    for(let n=0;n<50&&!s.padsTurn;n++)await new Promise(r=>setTimeout(r,2));
    assert.ok(s.padsTurn);
    s.hold(); s.stopSharp();
    const t=performance.now(); await s.settled();
    assert.ok(performance.now()-t<500,'the next photo does not wait for the turn to run out');
    assert.ok(!log.includes('sharp'));
    s.release(); s.requestRender(); await s.settled();
    assert.equal(log.at(-1),'sharp','the photo that stays open is drawn');
    s.abandon();
  }
  {
    const gate=Promise.withResolvers(),{s,log}=make({raw:true,rawRerun:true,gate:gate.promise});
    s.values.capture=1;
    s.requestRender();
    for(let n=0;n<50&&!log.length;n++)await new Promise(r=>setTimeout(r,2));
    s.hold(); s.stopSharp(); gate.resolve(); await s.settled();
    assert.deepEqual(log,['quick']);
    s.abandon();
  }
});
test('with Capture Sharpening, RAW steps faster than the quick frame still show',async()=>{
  // arrow keys on a Hot Pixels slider: each step waits for the engine, and
  // the quick frames drawn meanwhile are shown rather than dropped (PR 203)
  const frames=[],runs=[];
  const s=new Session(()=>({width:1,height:1}),f=>frames.push(f),e=>{throw Error(e);});
  s.raw=true;s.values.capture=1;
  s.scheduleSave=()=>{};
  s.mappedEdit=op=>({op,params:{}});
  s.renderView=async(v,_kind,_cycle,_every,_have,_edits,_warmup,_cancelable,quick)=>{
    runs.push(quick?'quick':v.draft?'draft':'sharp');
    await new Promise(r=>setTimeout(r,quick?15:80));
    return singlePixel(v);
  };
  let step=0;
  const keys=setInterval(()=>s.set('hp_strength',++step),4);
  await new Promise(r=>setTimeout(r,200));
  clearInterval(keys);
  const during=frames.length;
  await s.settled();
  assert.ok(during>=3,`${during} frames while the steps came: ${runs}`);
  assert.equal(runs.at(-1),'sharp');
  s.abandon();
});

// which drags ask the engine for its reduced raw (session.ts, REDUCED_DRAG)
const reducedRuns=()=>{
  const runs=[];
  const s=new Session(()=>({width:1350,height:900,draft:true}),()=>{},e=>{throw Error(e);});
  s.raw=true;s.scheduleSave=()=>{};s.mappedEdit=op=>({op,params:{}});
  s.pumpTyped=async()=>({});s.reread=async()=>{};
  s.renderView=async(v,_kind,_cycle,_every,_have,_edits,_warmup,_cancelable,quick,reduced)=>{
    runs.push({draft:!!v.draft,quick:!!quick,reduced:!!reduced});return singlePixel(v);
  };
  return {s,runs};
};
test('early-stage drags ask for the reduced raw, others and Hot Pixels do not',async()=>{
  for(const [op,want] of [['demosaic',true],['temperature',true],['exposure',false],['hotpixels',false],['rawdenoise',false]]){
    const {s,runs}=reducedRuns();
    s.dirty.add(op);s.needRender=true;s.flushEdits();
    await s.settled();
    assert.deepEqual(runs.map(r=>r.reduced),[want],op);
    s.abandon();
  }
});
test('an Advanced card drag of an early-stage module asks for the reduced raw',async()=>{
  for(const [op,params,want] of [['highlights',{clip:0.9},true],['exposure',{exposure:1},false]]){
    const {s,runs}=reducedRuns();
    s.setAdvanced(op,0,params,true,true);s.flushEdits();
    await s.settled();
    assert.deepEqual(runs.map(r=>r.reduced),[want],op);
    s.abandon();
  }
});
test('a quick frame is not shown while a turn waits',async()=>{
  // the turn moves what overlays, masks and spots are drawn in
  const frames=[],runs=[];
  const s=new Session(()=>({width:1,height:1}),f=>frames.push(f),e=>{throw Error(e);});
  s.raw=true;s.values.capture=1;
  s.scheduleSave=()=>{};s.mappedEdit=op=>({op,params:{}});s.pumpTyped=async()=>({});
  s.renderView=async(v,_kind,_cycle,_every,_have,_edits,_warmup,_cancelable,quick)=>{
    runs.push(quick?'quick':'sharp');
    if(quick&&runs.length===1){s.dirty.add('flip');s.needRender=true;}
    return singlePixel(v);
  };
  s.dirty.add('hotpixels');s.needRender=true;s.flushEdits();
  await s.settled();
  assert.equal(runs[0],'quick');
  assert.equal(frames.length,runs.length-1,`${runs}: the first quick frame was not shown`);
  s.abandon();
});
test('the reduced-raw request is for one render only',async()=>{
  const {s,runs}=reducedRuns();
  s.setAdvanced('lowlight',0,{blueness:10},true,true);s.flushEdits();
  await s.settled();
  s.dirty.add('temperature');s.needRender=true;s.flushEdits();
  await s.settled();
  assert.deepEqual(runs.map(r=>r.reduced),[false,true]);
  s.abandon();
});

// Capture Sharpening's quick frame and stoppable sharp frame (session.ts, pump)
const quickSession=(size=()=>({width:1,height:1}))=>{
  const frames=[],runs=[];
  const s=new Session(size,f=>frames.push(f),e=>{throw Error(e);});
  s.raw=true;s.values.capture=1;
  s.scheduleSave=()=>{};s.mappedEdit=op=>({op,params:{}});s.pumpTyped=async()=>({});
  return {s,frames,runs};
};
test('a declined quick frame goes straight to the sharp one',async()=>{
  // a RAW under 6144 px: the engine has no reduced raw
  const {s,frames,runs}=quickSession();
  s.renderView=async(v,_k,_c,_e,_h,_ed,_w,_can,quick)=>{runs.push(quick?'quick':'sharp');if(quick)throw 'no reduced raw';return singlePixel(v);};
  s.dirty.add('temperature');s.needRender=true;s.flushEdits();
  await s.settled();
  assert.deepEqual(runs,['quick','sharp']);assert.equal(frames.length,1);
  s.abandon();
});
test('a newer edit stops the sharp frame, and the next edit shows a quick frame first',async()=>{
  const {s,runs}=quickSession();let cancels=0,gate;
  const {commands}=await import('../app/src/commands.ts');
  const was=commands.cancelRender;
  commands.cancelRender=async()=>{cancels++;gate.reject('canceled');};
  s.renderView=async(v,_k,_c,_e,_h,_ed,_w,cancelable,quick)=>{
    runs.push(quick?'quick':cancelable?'sharp*':'sharp');
    // a slider step while the sharp frame renders; after the stop, an
    // Exposure step, which is no RAW edit, still reruns demosaic
    if(!quick&&cancelable&&runs.length===2){gate=Promise.withResolvers();s.set('exposure',0.5);return gate.promise;}
    return singlePixel(v);
  };
  s.dirty.add('temperature');s.needRender=true;s.flushEdits();
  await s.settled();
  commands.cancelRender=was;
  assert.equal(cancels,1);assert.deepEqual(runs,['quick','sharp*','quick','sharp*']);
  s.abandon();
});
test('no quick frame without Capture Sharpening, zoomed, for a non-raw or in Before',async()=>{
  for(const [what,setup] of [['capture off',s=>{s.values.capture=0;}],['zoomed',null],['not a raw',s=>{s.raw=false;}]]){
    const {s,runs}=quickSession(what==='zoomed'?()=>({width:1,height:1,scale:1,x:0,y:0}):undefined);
    setup?.(s);
    s.renderView=async(v,_k,_c,_e,_h,_ed,_w,_can,quick)=>{runs.push(quick?'quick':'sharp');return singlePixel(v);};
    s.dirty.add('temperature');s.needRender=true;s.flushEdits();
    await s.settled();
    assert.deepEqual(runs,['sharp'],what);
    s.abandon();
  }
});
test('a quick frame is not shown while a reframing waits or after the view changed',async()=>{
  for(const what of ['crop','view']){
    let size={width:1,height:1};
    const {s,frames,runs}=quickSession(()=>size);
    // a reframing reads masks and spots again before its render
    s.loadMasks=async()=>{};s.readSpots=()=>{};
    s.renderView=async(v,_k,_c,_e,_h,_ed,_w,_can,quick)=>{
      runs.push(quick?'quick':'sharp');
      if(quick&&runs.length===1){if(what==='crop')s.dirty.add('crop');else size={width:2,height:1};s.needRender=true;}
      return singlePixel(v);
    };
    s.dirty.add('temperature');s.needRender=true;s.flushEdits();
    await s.settled();
    assert.equal(runs[0],'quick',what);
    assert.equal(frames.length,runs.length-1,`${what}: ${runs}`);
    if(what==='view')assert.ok(frames.every(f=>f.view.width===2),'a frame for the old view was shown');
    s.abandon();
  }
});
test('a quick frame with an edit waiting goes on to that edit, not to its own sharp frame',async()=>{
  const {s,frames,runs}=quickSession();
  s.renderView=async(v,_k,_c,_e,_h,edits,_w,_can,quick)=>{
    runs.push(`${quick?'quick':'sharp'}:${edits.length}`);
    if(quick&&runs.length===1)s.set('hp_strength',7);
    return singlePixel(v);
  };
  s.dirty.add('temperature');s.needRender=true;s.flushEdits();
  await s.settled();
  // the edits go with the quick frame, not again with the sharp one
  assert.deepEqual(runs,['quick:1','quick:1','sharp:0']);
  assert.equal(frames.length,3);
  s.abandon();
});
test('a turn or reframing written ahead of its render gets a quick frame, and its drag the reduced raw',async()=>{
  const {s,runs}=quickSession();
  s.loadMasks=async()=>{};s.readSpots=()=>{};
  s.renderView=async(v,_k,_c,_e,_h,_ed,_w,_can,quick)=>{runs.push(quick?'quick':'sharp');return singlePixel(v);};
  s.dirty.add('crop');s.needRender=true;s.flushEdits();
  await s.settled();
  assert.deepEqual(runs,['quick','sharp']);
  s.abandon();
  for(const [ops,want] of [[['crop'],true],[['crop','exposure'],false]]){
    const {s,runs}=reducedRuns();
    s.loadMasks=async()=>{};s.readSpots=()=>{};
    for(const op of ops)s.dirty.add(op);
    s.needRender=true;s.flushEdits();
    await s.settled();
    assert.equal(runs.at(-1).reduced,want,ops.join('+'));
    s.abandon();
  }
});
test('once a sharp frame shows a RAW edit, a newer edit does not stop a later one',async()=>{
  const {s,runs}=quickSession();
  // every settled frame can be stopped for leaving the photo (`leaving`), only
  // these for a newer edit
  s.renderView=async(v,_k,_c,_e,_h,_ed,_w,_can,quick)=>{runs.push(quick?'quick':s.sharp?.leaving===false?'sharp*':'sharp');return singlePixel(v);};
  s.dirty.add('temperature');s.needRender=true;s.flushEdits();
  await s.settled();
  s.set('exposure',0.5);
  await s.settled();
  assert.deepEqual(runs,['quick','sharp*','sharp']);
  s.abandon();
});
test('mask preview sends set_params without rendering hidden frames, then renders on release',async()=>{
  const sent=[],renders=[];
  const s=new Session(()=>({width:100,height:100}),()=>{},e=>{throw Error(e);});
  s.scheduleSave=()=>{};s.mappedEdit=op=>({op,params:{'blend.details':0.4}});
  s.pumpTyped=async(cmd,call)=>{
    if(cmd==='set_params'){sent.push(cmd);return {};}
    return call();
  };
  s.renderView=async(v)=>{renders.push(v);return singlePixel(v);};
  s.setMaskPreview(true);
  s.dirty.add('diffuse#sharpen');s.needRender=true;s.flushEdits();
  await s.settled(true);
  assert.equal(sent.length,1);
  assert.equal(renders.length,0);
  s.setMaskPreview(false);
  await s.settled();
  assert.equal(renders.length,1);
  s.abandon();
});
