// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require=createRequire(new URL('../app/package.json',import.meta.url));
const {transformSync}=await import(require.resolve('rolldown/experimental'));
const data=source=>'data:text/javascript,'+encodeURIComponent(source);
registerHooks({
  resolve(spec,ctx,next) {
    if(spec==='@tauri-apps/api/core')return {url:data('export const invoke=(...args)=>globalThis.aiInvoke(...args)'),shortCircuit:true};
    if(ctx.parentURL?.endsWith('/batchPaste.ts')&&spec==='./session')return {url:data('export class Session {}; export const instanceKey=()=>{}, mapOpOf=()=>{};'),shortCircuit:true};
    if(ctx.parentURL?.endsWith('/batchPaste.ts')&&spec==='./pasteDefaults')return {url:data('export const filterValuesForPhoto=v=>v; export const withModuleChoices=v=>v;'),shortCircuit:true};
    if (spec === './i18n') {
      // English, with {name} filled in and _one/_other by `n`, as i18nCore does
      return { url: data(`const en=${readFileSync(new URL('../app/src/locales/en.json',import.meta.url),'utf8')};
        export const t=(key,v={})=>{const k=typeof v.n==='number'?key+(v.n===1?'_one':'_other'):key;
          return (en[k]??en[key]??key).replace(/\\{(\\w+)\\}/g,(m,x)=>x in v?String(v[x]):m);};
        export const formatNumber=String; export const formatList=a=>new Intl.ListFormat('en').format(a);`), shortCircuit: true };
    }
    if (ctx.parentURL?.endsWith('/batchPaste.ts') && spec === './library') {
      return { url: data('export const usableLensLabel = () => { throw Error("Lens metadata is unavailable in this fixture"); }; export const metadataFieldId = field => ["rating", "labels", "location", "keywords"].includes(field) ? field : null; export const metadataFieldIncomplete = (image, ...fields) => !!image.metadata_incomplete_fields?.some(field => fields.includes(field)) || (image.metadata_incomplete === true && !image.metadata_incomplete_fields?.length);'), shortCircuit: true };
    }
    if(spec==='./manifest')return {url:data('export const CONVERSIONS=[], PROFILE_MATCH = 20, LOCAL_CONTROLS=[], TONE_MAPPER_ALL_OPS=new Set(), TM_SIGMOID=0, TM_AGX=1, modules=[], mapOf=new Map(), routeForNegative=v=>v;'),shortCircuit:true};
    if(spec.startsWith('.')&&!/\.[jt]sx?$/.test(spec))for(const ext of ['.ts','.tsx']) {
      const u=new URL(spec+ext,ctx.parentURL);if(existsSync(fileURLToPath(u)))return next(u.href,ctx);
    }
    return next(spec,ctx);
  },
  load(url,ctx,next) {
    if(!url.startsWith('file:')||!url.endsWith('.ts'))return next(url,ctx);
    return {format:'module',source:transformSync(fileURLToPath(url),readFileSync(fileURLToPath(url),'utf8')).code,shortCircuit:true};
  }
});
const {recalculateAiMasks,validateAiPaste}=await import('../app/src/batchPaste.ts');
const {masksSkippedText}=await import('../app/src/pasteMessages.ts');
const paths=[{hole:false,points:[[0,0,0,0,0,0],[1,0,1,0,1,0],[0,1,0,1,0,1]]}];
const make=shape=>({values:{exposure:1},masks:[{name:'renamed',invert:true,opacity:35,hidden:true,refine:{feather:22,blur:2,detail:.1,contrast:.2},values:{l_exposure:.5},shapes:[shape,{type:'gradient',x:.2,y:.3,angle:40,width:.5}]}]});

test('semantic and depth components select their own models and retain mask settings',async()=>{
  for(const kind of ['subject','sky','people','water','vegetation','mountains','ground','architecture','artificial_ground','depth']) {
    const calls=[];globalThis.aiInvoke=async(cmd,args)=>{calls.push({cmd,args});return cmd==='ai_mask'?paths:undefined;};
    const clip=make({type:'object',paths:[],mode:'subtract',feather:.03,...(kind==='depth'?{depth:[.2,.7]}:{ai:{kind,inset:false,backdrop:false}})});
    const result=await recalculateAiMasks(clip);
    const model=kind==='depth'?'mask-depth-da2-small':kind==='subject'?'mask-subject-birefnet-lite':'mask-scene-segformer-b2';
    assert.equal(calls[0].args.id,model);assert.equal(calls[1].cmd,'ai_mask');assert.equal(calls[1].args.kind,kind);
    if(kind==='depth')assert.deepEqual(calls[1].args.range,[.2,.7]);
    assert.equal(calls[1].args.pixels,kind==='depth'?null:true,'pixels for every kind but depth');
    const expected=structuredClone(clip);expected.masks[0].shapes[0].paths=paths;assert.deepEqual(result,expected);
    assert.deepEqual(clip.masks[0].shapes[0].paths,[],'clipboard remains immutable');
  }
});
test('object prompts replay and backdrop is regenerated while its off setting survives',async()=>{
  const calls=[];const backdrop={range:[.1,.2,.3,.4],paths,plain:paths};
  globalThis.aiInvoke=async(cmd,args)=>{calls.push({cmd,args});return cmd==='ai_object'?{paths,backdrop}:undefined;};
  const ai={kind:'object',points:[[.3,.4,1],[.8,.6,0]],box:[.2,.1,.9,.8],inset:true,backdrop:true};
  const clip=make({type:'object',paths:[],ai,backdrop:{range:[0,0,0,0],paths:[],off:true}});
  const result=await recalculateAiMasks(clip);
  assert.deepEqual(calls[1],{cmd:'ai_object',args:{points:ai.points,box:ai.box,inset:true,backdrop:true,pixels:true}});
  assert.deepEqual(result.masks[0].shapes[0].backdrop,{...backdrop,off:true});
});
test('a backdrop found on the target keeps its stored pixels beside it, and the source\'s off setting',async()=>{
  const pixels={entry:'mask-new.png',width:64,height:48,bpc:8,producer:'sam'};
  const backdrop={range:[.1,.2,.3,.4],paths,plain:paths};
  globalThis.aiInvoke=async cmd=>cmd==='ai_object'?{paths,backdrop,pixels}:undefined;
  const ai={kind:'object',points:[[.5,.5,1]],inset:true,backdrop:true};
  const clip=make({type:'object',paths:[],ai,pixels:{entry:'mask-src.png',width:64,height:48,bpc:8,producer:'sam'},feather:0,
                   backdrop:{range:[0,0,0,0],paths:[],off:true}});
  const shape=(await recalculateAiMasks(clip)).masks[0].shapes[0];
  assert.deepEqual(shape.pixels,pixels);assert.equal(shape.feather,0);
  assert.deepEqual(shape.backdrop,{...backdrop,off:true});
});
test('pasted AI masks take the target\'s own stored pixels, with no feather',async()=>{
  const pixels={entry:'mask-new.png',width:64,height:48,bpc:8,producer:'sam'};
  const old={entry:'mask-src.png',width:64,height:48,bpc:8,producer:'sam'};
  for(const [cmd,ai] of [['ai_object',{kind:'object',points:[[.3,.4,1]],inset:true,backdrop:false}],['ai_mask',{kind:'sky',inset:true,backdrop:false}]]) {
    const calls=[];globalThis.aiInvoke=async(c,args)=>{calls.push({cmd:c,args});return c===cmd?{paths,backdrop:null,pixels}:undefined;};
    const clip=make({type:'object',paths:[],ai,pixels:old,feather:0,missing:true});
    const shape=(await recalculateAiMasks(clip)).masks[0].shapes[0];
    assert.equal(calls[1].args.pixels,true);
    assert.deepEqual(shape.pixels,pixels,'the target\'s entry, not the source\'s');
    assert.equal(shape.feather,0);assert.equal('missing' in shape,false);assert.deepEqual(shape.paths,paths);
  }
  // a copied pixel mask (pixels: null, as Copy Settings leaves it) keeps its feather on the target
  globalThis.aiInvoke=async c=>c==='ai_mask'?{paths,backdrop:null,pixels}:undefined;
  const kept=(await recalculateAiMasks(make({type:'object',paths:[],ai:{kind:'sky',inset:true,backdrop:false},pixels:null,feather:.02}))).masks[0].shapes[0];
  assert.deepEqual(kept.pixels,pixels);assert.equal(kept.feather,.02);
  // a traced source's feather is a path border: a pixel reply starts at 0
  const fresh=(await recalculateAiMasks(make({type:'object',paths:[],ai:{kind:'sky',inset:true,backdrop:false},feather:.03}))).masks[0].shapes[0];
  assert.equal(fresh.feather,0);
  // a reply without pixels (a backdrop, or no sidecar write) is traced paths with the default feather
  globalThis.aiInvoke=async c=>c==='ai_mask'?{paths,backdrop:null,pixels:null}:undefined;
  const traced=(await recalculateAiMasks(make({type:'object',paths:[],ai:{kind:'sky',inset:true,backdrop:false},pixels:old,feather:0}))).masks[0].shapes[0];
  assert.equal('pixels' in traced,false);assert.equal('feather' in traced,false);
});
test('legacy rejection, no-op clips, empty selections and inference errors',async()=>{
  assert.throws(()=>validateAiPaste(make({type:'object',paths})),/recreate it on the source/);
  globalThis.aiInvoke=()=>{throw Error('unexpected inference');};
  assert.deepEqual(await recalculateAiMasks({values:{},masks:[]}),{values:{},masks:[]});
  const clip=make({type:'object',paths,ai:{kind:'sky',inset:true,backdrop:false}});
  globalThis.aiInvoke=async cmd=>cmd==='ai_mask'||cmd==='ai_object'?[]:undefined;
  // an empty area is left out (below); an empty selected object fails
  await assert.rejects(recalculateAiMasks(make({type:'object',paths,ai:{kind:'object',points:[[.5,.5,1]],inset:false,backdrop:false}})),/renamed.*nothing found/);
  globalThis.aiInvoke=async cmd=>{if(cmd==='ai_mask')throw Error('inference failed');};
  await assert.rejects(recalculateAiMasks(clip),/renamed.*inference failed/);
});
test('a face mask takes its parts to every face of the target and never downloads its model',async()=>{
  const pixels={entry:'mask-face.png',width:64,height:48,bpc:8,producer:'mask-face-parsing'};
  const ai={kind:'face',parts:['skin','lips'],points:[[.4,.3,1]],inset:true,backdrop:false};
  const calls=[];globalThis.aiInvoke=async(cmd,args)=>{calls.push({cmd,args});
    return cmd==='ai_model_status'?{installed:true,bytes:1,download_bytes:0}:cmd==='ai_face'?{paths,backdrop:null,pixels}:undefined;};
  const shape=(await recalculateAiMasks(make({type:'object',paths:[],ai,pixels:null,feather:0}))).masks[0].shapes[0];
  assert.deepEqual(calls.map(c=>c.cmd),['ai_model_status','ai_face']);
  assert.deepEqual(calls[1].args,{parts:['skin','lips'],points:null,inset:true,pixels:true},'all faces of the target');
  assert.equal(shape.ai.points,undefined,'the source\'s picked faces are not the target\'s');
  assert.deepEqual(shape.ai.parts,['skin','lips']);assert.deepEqual(shape.pixels,pixels);
  calls.length=0;globalThis.aiInvoke=async(cmd,args)=>{calls.push({cmd,args});return cmd==='ai_model_status'?{installed:false,bytes:0,download_bytes:1}:undefined;};
  await assert.rejects(recalculateAiMasks(make({type:'object',paths:[],ai})),/face masks need their model/);
  assert.deepEqual(calls.map(c=>c.cmd),['ai_model_status'],'no ai_model_ensure, no ai_face');
});
test('a click picks the nearest face whose enlarged box holds it, as the engine does',async()=>{
  const {faceAt,faceCenter}=await import('../app/src/masks.ts');
  const faces=[[.1,.2,.2,.3],[.35,.2,.2,.3],[.8,.7,.05,.05]];
  faces.forEach((f,k)=>assert.equal(faceAt(faces,...faceCenter(f),1.5),k,'its own center'));
  assert.equal(faceAt(faces,.32,.35,1.5),0,'between two, the nearer');
  assert.equal(faceAt(faces,.34,.35,1.5),1,'between two, the nearer');
  assert.equal(faceAt(faces,.86,.72,1.5),2,'just outside the box');
  assert.equal(faceAt(faces,.6,.9,1.5),-1,'off every face');
  assert.equal(faceAt([],.5,.5,1.5),-1);
});
// a one-click area the photo lacks: its mask is left out of that photo and
// named, instead of failing the paste (#184's review)
test('an area the photo lacks is left out, and its mask when no other area adds to it',async()=>{
  const found=new Set(['sky']);
  globalThis.aiInvoke=async(cmd,args)=>cmd==='ai_mask'?(found.has(args.kind)?paths:[]):undefined;
  const area=(kind,mode)=>({type:'object',paths:[],ai:{kind,inset:false,backdrop:false},...(mode&&{mode})});
  const brush={type:'brush',points:[[0.2,0.8]],size:0.05,hardness:1,density:1};
  const mask=(name,shapes)=>({name,invert:false,values:{},shapes});
  const clip={values:{},masks:[
    mask('water only',[area('water')]),
    mask('dark water',[area('water'),{type:'luminance',lo:null,hi:-3,feather:1}]),
    mask('water and a dab',[area('water'),brush]),
    mask('sky and water',[area('sky'),area('water')]),
    mask('sky less water',[area('sky'),area('water','subtract')]),
  ]};
  const skipped=[];
  const result=await recalculateAiMasks(clip,skipped);
  assert.deepEqual(result.masks.map(m=>m.name),['sky and water','sky less water']);
  assert.deepEqual(skipped,['water only','dark water','water and a dab']);
  assert.deepEqual(result.masks[0].shapes.map(s=>s.ai.kind),['sky']);
  assert.deepEqual(result.masks[1].shapes.map(s=>[s.ai.kind,s.mode]),[['sky',undefined]]);
});
test('a plain Sky mask on a photo without sky is skipped like a matched one; a selected object still fails',async()=>{
  globalThis.aiInvoke=async(cmd)=>cmd==='ai_mask'||cmd==='ai_object'?[]:undefined;
  const skipped=[];
  const r=await recalculateAiMasks({values:{},masks:[{name:'Sky',invert:false,values:{},shapes:[{type:'object',paths:[],ai:{kind:'sky',inset:false,backdrop:false}}]}]},skipped);
  assert.deepEqual(r.masks,[]);
  assert.deepEqual(skipped,['Sky']);
  await assert.rejects(recalculateAiMasks({values:{},masks:[{name:'Cup',invert:false,values:{},shapes:[{type:'object',paths:[],ai:{kind:'object',points:[[0.5,0.5,1]],inset:false,backdrop:false}}]}]}),/nothing found/);
});
test('the paste names the masks left out and the first photos',()=>{
  assert.equal(masksSkippedText([]),'');
  const one=masksSkippedText([{path:'/a/b/one.jpg',masks:['Sky']}]);
  assert.match(one,/Sky/); assert.match(one,/one\.jpg/); assert.match(one,/1 photo without/);
  const many=masksSkippedText(Array.from({length:7},(_,i)=>({path:`/p/${i}.jpg`,masks:['Sky','Water']})));
  assert.match(many,/7 photos/); assert.match(many,/Sky and Water/); assert.match(many,/4\.jpg…$/); assert.doesNotMatch(many,/5\.jpg/);
});

// the second review of #184: a missing area counts as covering nothing, so a
// mask is what it was there. checked against maskAt at points over the photo
test('a mask that excludes a missing area covers what it covered, the whole photo where nothing is left', async () => {
  const { maskAt } = await import('../app/src/masks.ts');
  globalThis.aiInvoke = async (cmd, args) => cmd === 'ai_mask' ? (args.kind === 'subject' ? paths : []) : undefined;
  const area = (kind, mode) => ({ type: 'object', paths: [], ai: { kind, inset: false, backdrop: false }, ...(mode && { mode }) });
  const dab = (mode) => ({ type: 'brush', points: [[0.3, 0.7]], size: 0.1, hardness: 1, density: 1, ...(mode && { mode }) });
  const disc = { type: 'ellipse', x: 0.7, y: 0.4, rx: 0.15, ry: 0.15, angle: 0, feather: 0 };
  const mask = (name, shapes, invert = false) => ({ name, invert, values: {}, shapes });
  const clip = { values: {}, masks: [
    mask('all but sky, plus a disc', [area('sky', 'subtract'), disc]),
    mask('all but sky, less a dab', [area('sky', 'subtract'), dab('subtract')]),
    mask('inverted sky', [area('sky')], true),
    mask('inverted sky and a dab', [area('sky'), dab()], true),
    mask('subject less sky', [area('subject'), area('sky', 'subtract')]),
    mask('inverted sky, dark tones', [area('sky'), { type: 'luminance', lo: null, hi: -3, feather: 1 }], true),
  ] };
  const skipped = [];
  const result = await recalculateAiMasks(clip, skipped);
  assert.deepEqual(skipped, ['inverted sky, dark tones'], 'only the one an engine mask cannot keep');
  // the source's masks as this photo has them: no sky, the subject found
  const before = structuredClone(clip.masks).map((m) => ({ ...m, shapes: m.shapes.map((s) => s.type === 'object' && s.ai.kind === 'subject' ? { ...s, paths } : s) }));
  for (const m of result.masks) {
    const was = before.find((b) => b.name === m.name);
    for (let j = 0.05; j < 1; j += 0.1) for (let i = 0.05; i < 1; i += 0.1)
      assert.ok(Math.abs(maskAt(m, i, j, 300, 200, null) - maskAt(was, i, j, 300, 200, null)) < 1e-6, `${m.name} at ${i.toFixed(2)},${j.toFixed(2)}`);
  }
  assert.equal(result.masks.find((m) => m.name === 'all but sky, plus a disc').shapes.length, 1, 'the whole photo, not the disc alone');
  assert.equal(result.masks.find((m) => m.name === 'inverted sky').invert, false);
});
