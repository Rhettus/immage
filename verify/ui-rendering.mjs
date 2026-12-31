// SPDX-License-Identifier: GPL-3.0-or-later
// The panels and sliders in Chromium with production React: a slider's move
// draws its panel and itself alone, and a panel still follows everything it
// reads from the open photo. CHROMIUM names the browser when it is not `chromium`.
import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(new URL('../app/package.json', import.meta.url));
const { rolldown } = await import(require.resolve('rolldown'));
const app = fileURLToPath(new URL('../app/', import.meta.url));
const source = `
import ${JSON.stringify(app + 'harness/tauriShim.ts')};
import {createElement as h,useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {Slider} from ${JSON.stringify(app + 'src/Controls.tsx')};
import {PanelView} from ${JSON.stringify(app + 'src/PanelView.tsx')};
import {Session} from ${JSON.stringify(app + 'src/session.ts')};
import {Snapshot} from ${JSON.stringify(app + 'src/uiUpdates.ts')};
import {useMoodSubject} from ${JSON.stringify(app + 'src/moodSubject.tsx')};
import {settings} from ${JSON.stringify(app + 'src/settings.ts')};
import {togglePinnedModule} from ${JSON.stringify(app + 'src/hiddenModules.ts')};
import {controlById,modules,panels} from ${JSON.stringify(app + 'src/manifest.ts')};
const assert=(ok,message)=>{if(!ok)throw Error(message);};
const count=globalThis.__renders={sliders:{},panels:{}};
const total=(o)=>Object.values(o).reduce((a,b)=>a+b,0);
const reset=()=>{count.sliders={};count.panels={};};
function mount(){
 const div=document.createElement('div');document.body.append(div);
 let failed=null;const root=createRoot(div,{onUncaughtError:e=>{failed=e;}});
 return {div,draw:node=>{flushSync(()=>root.render(node));if(failed)throw failed;},end:()=>flushSync(()=>root.unmount())};
}

function sliders(){
 const {div,draw,end}=mount();
 const exposure=controlById.get('exposure');let called='';
 const slider=(value,onChange,control=exposure,values={exposure:value})=>draw(h(Slider,{control,value,neutral:0,disabled:false,values,onChange}));
 slider(0,()=>called='first');reset();
 for(let n=0;n<20;n++)slider(0,()=>called='latest');
 assert(total(count.sliders)===0,'an unchanged slider rendered for unrelated parent updates');
 div.querySelector('.slider label').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
 assert(called==='latest','memoized slider used an old callback');
 slider(1,()=>{});assert(total(count.sliders)===1,'changed slider did not render');
 settings.set('immage.sliderScroll','1');
 const wheelValues=[];slider(0,v=>wheelValues.push(v));
 for(let n=0;n<2;n++)div.querySelector('.slider').dispatchEvent(new WheelEvent('wheel',{deltaY:40,bubbles:true,cancelable:true}));
 assert(wheelValues.length===2&&Math.abs(wheelValues[1]-2*wheelValues[0])<1e-9,'wheel steps lost input before React publication: '+wheelValues);
 const sat=[...controlById.values()].find(c=>c.id.startsWith('cg_')&&typeof c.track==='function');
 const hue=sat.id.replace(/_sat$/,'_hue');
 const track=()=>div.querySelector('input[type=range]').style.getPropertyValue('--track');
 slider(10,()=>{},sat,{[hue]:0});const style=track();
 slider(10,()=>{},sat,{[hue]:120});assert(track()!==style,'dependent color track stayed stale');
 end();
}

// the panels as App draws them: every callback new at each render, the photo's
// state in a Session that changes under the same object
function panelsOf(ldr,set={}){
 const s=new Session();s.imgid=1;s.raw=!ldr;s.ldr=ldr;
 for(const [id,c] of controlById)s.values[id]=s.neutral[id]=c.neutral??0;
 Object.assign(s.values,{tm_mode:ldr?2:1},set);
 const histograms=new Snapshot(null),photos=[],instances=[],steady=()=>{};
 const lookView={size:0,aspect:1.5,show(){},resumeBase(){}};
 const {div,draw:render,end}=mount();
 const seen={called:'',subject:null};
 const shown=panels.filter(p=>!p.hidden&&p.id!=='transform'&&(!p.showIf||p.showIf(s.values)));
 function Panels({version,revision,busy}){
  const mood=useMoodSubject({session:()=>s,runAi:async()=>{},changeMany:()=>{},step:(_l,run)=>run(),syncMasks(){},status(){}},busy);
  seen.subject=mood.subject;
  return shown.map(p=>h(PanelView,{key:p.id,editMode:'simple',sessionRevision:revision,panel:p,open:true,values:{...s.values},session:s,
   disabled:false,histograms,photos,instances,pick:null,advancedEdits:0,onPeek:steady,onAdvancedEdits:steady,onToneMapperGuard:steady,onOptionPreview:steady,
   lookView:p.id==='basic'||p.id==='colorgrading'?lookView:undefined,mood:p.id==='colorgrading'?mood.subject:undefined,denoiseHidden:p.id==='detail',colorNoise:false,
   onPicked:()=>{},onAdvancedEdit:()=>{},onTurn:()=>{},onJumpAdvanced:()=>{},onToggle:()=>{},onChange:()=>{seen.called=version;},onChangeMany:()=>{},onPreview:()=>{}}));
 }
 let revision=0,busy=false;
 const draw=(version='')=>render(h(Panels,{version,revision,busy}));
 draw();draw();reset();
 return {s,div,draw,end,seen,shown,histograms,bump:()=>{revision++;},setBusy:b=>{busy=b;}};
}

function dragged(name,ldr,set){
 const v=panelsOf(ldr,set);
 for(let n=1;n<=20;n++){v.s.values.exposure=n/100;v.draw('latest');}
 const {panels:p,sliders:sl}=count;
 assert(JSON.stringify(p)==='{"basic":20}',name+': an Exposure drag of 20 moves rendered panels '+JSON.stringify(p));
 assert(JSON.stringify(sl)==='{"exposure":20}',name+': an Exposure drag of 20 moves rendered sliders '+JSON.stringify(sl));
 v.div.querySelector('[data-panel-id=basic] [data-control-id=contrast] label').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));
 assert(v.seen.called==='latest',name+': a memoized panel used an old callback');
 v.end();
}

// what a panel reads from the open photo beyond its values: each changed
// alone, with no History step, still shows
function fresh(){
 const v=panelsOf(false),{s}=v,checked=[];
 const redraws=(what,ids,change)=>{
  v.draw();reset();v.draw();assert(total(count.panels)===0,what+': the panels were not at rest');
  change();v.draw();
  for(const id of ids)assert(count.panels[id],what+' did not redraw '+id+': '+JSON.stringify(count.panels));
  checked.push(what);
 };
 const all=v.shown.map(p=>p.id);
 redraws('a default',['basic'],()=>{s.neutral.exposure=0.7;});
 redraws('a default the panel has no value for',['lens'],()=>{delete s.values.lens_method;v.draw();reset();s.neutral.lens_method=1;});
 const noted=()=>v.div.querySelectorAll('[data-panel-id=basic] .note').length;const notes=noted();
 redraws('white balance in its module',['basic'],()=>{s.wbInModule=true;});
 assert(noted()===notes+1,'the white balance note did not show');
 const curve=()=>v.div.querySelectorAll('[data-panel-id=tonecurve] .note').length;const before=curve();
 redraws('a curve Basic cannot show',['tonecurve'],()=>{s.foreign.add(modules.find(m=>m.op==='tonecurve'));});
 assert(curve()===before+1,'the curve note did not show');
 redraws('a module switch\\'s edited modules',['basic'],()=>{const own=s.adjustedModules.bind(s);s.adjustedModules=c=>c==='mod_contrast'?[0,1]:own(c);});
 redraws('a card shown in Advanced',all,()=>{s.cardsShown.add('exposure#0');});
 redraws('a pinned module',all,()=>{togglePinnedModule('basic','exposure');});
 redraws('a turned photo',['basic'],()=>{s.ctx={...s.ctx,orientation:5};});
 redraws('a History step',all,()=>v.bump());
 redraws('a busy AI model',['colorgrading'],()=>v.setBusy(true));
 redraws('an armed Mood picker',['colorgrading'],()=>flushSync(()=>v.seen.subject.onArm('pick')));
 redraws('its own control',['tonecurve'],()=>{s.values.tc_highlights=2;});
 v.end();return checked;
}

function scopes(){
 const histograms=new Snapshot(null);let parentRenders=0,scopeRenders=0;
 function Scope(){useSyncExternalStore(histograms.subscribe,histograms.get);scopeRenders++;return null;}
 function Parent(){parentRenders++;return h(Scope);}
 const {draw,end}=mount();draw(h(Parent));
 flushSync(()=>histograms.set({samples:10}));
 assert(parentRenders===1&&scopeRenders===2,'histogram rendered parent or missed consumer');
 end();
}
try{
 sliders();dragged('RAW',false);dragged('JPEG',true);dragged('film simulation',false,{sf_on:1});dragged('no tone mapper',false,{tm_mode:2});
 const redrawn=fresh();scopes();
 await fetch('/result',{method:'POST',body:JSON.stringify({sliders:'ok',drags:'one panel and one slider per move',redrawn,scopes:'ok'})});
}catch(error){await fetch('/result',{method:'POST',body:JSON.stringify({error:String(error?.stack??error)})});}`;
// each memoized component counts the renders its memo lets through: the first
// line of its body, so what is counted is what React ran
const counted = { 'PanelView.tsx': ['export const PanelWidget = memo(', 'PanelProps', 'panels', 'p.id'], 'Controls.tsx': ['export const SliderWidget = memo(', 'moduleOp?: string })', 'sliders', 'c.id'] };
function count(file, code) {
  const [head, type, kind, id] = counted[file];
  const body = code.indexOf(') {\n', code.indexOf(type, code.indexOf(head)) - 3) + 4;
  if (!code.includes(head) || body < 4) throw Error(`${file}: ${head} not found`);
  return `${code.slice(0, body)}(globalThis as any).__renders.${kind}[${id}] = ((globalThis as any).__renders.${kind}[${id}] ?? 0) + 1;\n${code.slice(body)}`;
}
const bundle = await rolldown({input:'ui-check.tsx',transform:{define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'}},moduleTypes:{'.css':'empty','.svg':'dataurl','.png':'dataurl'},
  plugins:[{name:'ui-fixture',
    resolveId(id){if(id==='ui-check.tsx')return '\0ui-check.tsx';if(id==='@immporter/api')return '\0api';if(/^react(-dom)?(\/client|\/jsx-runtime)?$/.test(id))return require.resolve(id);},
    load(id){
      if(id==='\0ui-check.tsx')return source;
      if(id==='\0api')return 'export const api = {};';
      const file=id.startsWith(app+'src/')?id.slice(app.length+4):'';
      if(file in counted)return count(file,readFileSync(id,'utf8'));
      // Vite's own: the catalogs, which the check does not need
      if(file==='i18n.ts')return readFileSync(id,'utf8').replace(/import\.meta\.glob<Dict>\([^;]*\);/,'{} as Record<string, Dict>;');
    }}],
  onwarn(warning,warn){if(warning.code!=='MODULE_LEVEL_DIRECTIVE')warn(warning);}});
const {output}=await bundle.generate({format:'es',codeSplitting:false});await bundle.close();
let resolve,reject;const report=new Promise((a,b)=>{resolve=a;reject=b;});
const server=createServer((req,res)=>{
 if(req.url==='/result'){let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{res.end('ok');const result=JSON.parse(body);if(result.error)reject(Error(result.error));else resolve(result);});return;}
 if(req.url==='/check.js'){res.setHeader('Content-Type','text/javascript');res.end(output.find(c=>c.type==='chunk'&&c.isEntry).code);return;}
 res.setHeader('Content-Type','text/html');res.end('<script type="module" src="/check.js"></script>');
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const profile=mkdtempSync(join(tmpdir(),'immage-ui-check-'));
const browser=spawn(process.env.CHROMIUM??'chromium',['--headless','--no-sandbox','--disable-dev-shm-usage','--no-first-run',`--user-data-dir=${profile}`,`http://127.0.0.1:${server.address().port}`],{stdio:['ignore','ignore','pipe'],detached:true});
let stderr='';browser.stderr.on('data',chunk=>stderr=(stderr+chunk).slice(-2000));
browser.on('error',reject);browser.on('exit',code=>reject(Error(`Browser exited ${code}: ${stderr}`)));
const timeout=setTimeout(()=>reject(Error(`UI check timed out: ${stderr}`)),30000);
try{console.log(JSON.stringify(await report,null,2));}finally{
 clearTimeout(timeout);if(browser.pid){try{process.kill(-browser.pid,'SIGTERM');}catch{}}
 server.closeAllConnections();server.close();await new Promise(done=>setTimeout(done,300));rmSync(profile,{recursive:true,force:true});
}
