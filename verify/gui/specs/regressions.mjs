// SPDX-License-Identifier: GPL-3.0-or-later
import { openFind } from './find.mjs';
import assert from 'node:assert/strict';
import { click,reveal,inspect,openTool } from '../support/controls.mjs';
import { openFirstPresetGroup,panel,textButton,Blocked,openMaskGroup } from '../support/scenario.mjs';
import { until,pause } from '../support/webdriver.mjs';
import { settledPhoto } from './smoke.mjs';
import { readSetting } from '../support/settings.mjs';
import * as read from '../support/observations.mjs';

export async function histogramEndpoints(t){
 if(t.fixture.name!=='endpoints')throw new Blocked('Requires --fixture endpoints');
 // the tone mapper puts the white half near 86%: Exposure at its top clips it
 // to the histogram's last column, and the black half stays in the first
 await panel(t,'basic');const before=await settledPhoto(t),ev=await reveal(t,'[data-control-id="exposure"] input[type=range]');
 await t.driver.point(ev.x,ev.y);await t.driver.keys('\uE010');await until(()=>t.driver.observe(s=>document.querySelector(s)?.value==document.querySelector(s)?.max,'[data-control-id="exposure"] input[type=range]'),'Exposure at its top');await settledPhoto(t);
 const pixels=await until(()=>t.driver.observe(()=>{
  const c=document.querySelector('.hist-area canvas');if(!c?.width)return null;
  const ctx=c.getContext('2d'),d=ctx.getImageData(0,0,c.width,c.height).data;
  const count=x=>{let n=0;for(let y=0;y<c.height-2;y++){const k=(y*c.width+x)*4;if(d[k+3]>0&&Math.max(d[k],d[k+1],d[k+2])>80)n++;}return n;};
  return{width:c.width,height:c.height,left:count(0),right:count(c.width-1)};
 }),'histogram pixels');
 assert(pixels.left>3&&pixels.right>3,'both endpoint peak columns are visible');t.measure({name:'de6adf7',...pixels});await t.evidence('endpoint-peaks');
}
export async function previewAlignment(t){
 const env=await t.driver.observe(()=>({scale:devicePixelRatio}));
 if(env.scale===1)throw new Blocked('Requires a preconfigured scaled desktop; runner cannot change compositor scale');
 await panel(t,'basic');const selector='[data-control-id="exposure"] input[type=range]';
 const bounds=()=>{
  const c=document.querySelector('canvas.layer.sharp'),draft=document.querySelector('canvas.layer.draft');
  const b=e=>{if(!e)return null;const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height};};return{sharp:b(c),draft:b(draft)};
 };
 const s=await reveal(t,selector);
 const baseline=await settledPhoto(t);
 const before=await t.driver.observe(bounds);
 await t.driver.drag({x:s.x,y:s.y},{x:s.x+s.bounds.width*.1,y:s.y});
 await settledPhoto(t, photo => photo.hash !== baseline.hash);
 const after=await t.driver.observe(bounds);
 t.measure({name:'630672c',before,after,scale:env.scale});
 for(const k of ['x','y','width','height'])
  assert(Math.abs(after.sharp[k]-before.sharp[k])<1,`scaled preview ${k} aligned (${before.sharp[k]} → ${after.sharp[k]})`);
 await t.evidence('scaled-preview-final');
}
export async function loupeGrid(t){
 await click(t,'button[data-tour="prefs"]');await textButton(t,'.prefs-tabs','Performance');await click(t,'[data-pref-fold="performance-advanced"]');
 const toggle='[data-pref-label="Detail loupe"] input[type=checkbox]';if(!(await reveal(t,toggle)).checked)await click(t,toggle);
 await textButton(t,'.prefs-foot','Done');await panel(t,'detail');await requireLoupe(t);
 await click(t,'.library-toggle');
 const count=()=>t.driver.observe(()=>Number(document.documentElement.dataset.loupeFrames??0));
 // Observe an idle interval so a pending preview can drain before comparing.
 await pause(1000);const before=await count();assert(before>0,'loupe must render before grid assertion');await pause(1500);const after=await count();
 assert.equal(after,before,'grid must not deliver more loupe frames after draining');await t.evidence('loupe-grid-paused');
 await click(t,'.library-toggle');
}
export async function maskLoupe(t){
 await click(t,'button[data-tour="prefs"]');await textButton(t,'.prefs-tabs','Performance');await click(t,'[data-pref-fold="performance-advanced"]');
 const toggle='[data-pref-label="Detail loupe"] input[type=checkbox]';if(!(await reveal(t,toggle)).checked)await click(t,toggle);
 await textButton(t,'.prefs-foot','Done');
 await openTool(t,'masks');await click(t,'.create-mask');await textButton(t,'.shape-menu-list','Brush');
 const svg=await reveal(t,'svg.mask-svg');
 await t.driver.drag({x:svg.x-svg.bounds.width*.1,y:svg.y},{x:svg.x+svg.bounds.width*.1,y:svg.y});
 await until(()=>t.driver.observe(()=>document.querySelectorAll('.mask-list > li').length>0),'brush mask created');
 await openMaskGroup(t,'Presence');
 const loupe='.masks-panel [data-mask-group="Presence"] ~ * .detail-loupe';
 await until(()=>t.driver.observe(s=>{const c=document.querySelector(`${s} canvas`);return c?.width>0&&getComputedStyle(c).display!=='none';},loupe),'visible mask loupe');
 const shown=await reveal(t,`${loupe} canvas`);
 assert(shown.bounds.width>=100&&shown.bounds.height>=100,'mask loupe canvas has the main panel loupe size');
 await t.evidence('mask-loupe-shown');
 // pick a point with the brush still armed: the click must move the loupe, not paint
 const before=await settledPhoto(t);
 const count=()=>t.driver.observe(()=>Number(document.documentElement.dataset.loupeFrames??0));
 const frames=await count();
 await click(t,`${loupe} button[aria-label="Pick mask-presence loupe point"]`);
 await until(()=>t.driver.observe(s=>document.querySelector(`${s} button`)?.getAttribute('aria-pressed')==='true',loupe),'picker armed');
 const at=await reveal(t,'svg.mask-svg');await t.driver.point(at.x+at.bounds.width*.3,at.y+at.bounds.height*.3);
 await until(()=>t.driver.observe(s=>document.querySelector(`${s} button`)?.getAttribute('aria-pressed')==='false',loupe),'picker released after the click');
 await until(async()=>await count()>frames,'loupe rendered the picked point');
 const after=await settledPhoto(t);
 assert.equal(after.hash,before.hash,'loupe pick must not paint a brush stroke');
 t.measure({name:'mask-loupe',loupe:shown.bounds,framesBefore:frames,framesAfter:await count()});await t.evidence('mask-loupe-picked');
}
async function requireLoupe(t){await until(()=>t.driver.observe(()=>{const c=document.querySelector('.detail-loupe canvas');return c?.width>0&&getComputedStyle(c).display!=='none';}),'visible loupe');}
export async function detailWithoutLoupe(t){
 await click(t,'button[data-tour="prefs"]');await textButton(t,'.prefs-tabs','Performance');await click(t,'[data-pref-fold="performance-advanced"]');
 const toggle='[data-pref-label="Detail loupe"] input[type=checkbox]';if((await reveal(t,toggle)).checked)await click(t,toggle);
 await textButton(t,'.prefs-foot','Done');
 // an earlier case in the launch can leave another tool (Masks) open
 await openTool(t,'adjust');await panel(t,'basic');
 const before=await settledPhoto(t),s=await reveal(t,':is([data-control-id="clarity"],[data-control-id^="detail_clarity_"]) input[type=range]');
 await t.driver.drag({x:s.x,y:s.y},{x:s.x+s.bounds.width*.1,y:s.y});
 const after=await settledPhoto(t,p=>p.hash!==before.hash);
 assert.equal(after.width,before.width);assert.equal(after.height,before.height);assert(!await t.driver.observe(()=>!!document.querySelector('.detail-loupe')));
 t.measure({name:'f023c4f',width:after.width,height:after.height});await t.evidence('detail-final-no-loupe');
}
// a detail slider held mid-drag at Fit shows a frame the settled Fit frame's
// size, not a viewer-sized draft that looks softer until release
async function heldDetailFrame(t,id){
 const settled=await settledPhoto(t),s=await reveal(t,`[data-control-id="${id}"] input[type=range]`);
 let held;
 try{
  await t.driver.hold({x:s.x,y:s.y},{x:s.x+s.bounds.width*.15,y:s.y});
  held=await until(async()=>{const p=await t.driver.observe(read.photo);return p?.quality==='draft'&&p.hash!==settled.hash?p:false;},`${id} draft frame while held`,30000);
  await t.evidence(`held-${id}`);
 }finally{await t.driver.release();}
 const after=await settledPhoto(t,p=>p.hash!==settled.hash);
 t.measure({name:'detail-fit-drag',control:id,held:{width:held.width,height:held.height},settled:{width:after.width,height:after.height}});
 // editing on the CPU, a detail slider dragged at Fit takes ordinary smaller
 // drafts (0.54); only the GPU still holds the sharp frame
 if((await readSetting(t,'immage.cpuEdits'))==='1'){
  assert(held.width<=after.width&&held.height<=after.height,`${id}: the held draft is no larger than the settled Fit frame`);
  assert(Math.abs(held.width/held.height-after.width/after.height)<0.01,`${id}: the held draft keeps the frame's shape`);
  return;
 }
 assert.equal(held.width,after.width,`${id}: held draft width matches the settled Fit frame`);
 assert.equal(held.height,after.height,`${id}: held draft height matches the settled Fit frame`);
}
export async function detailFitDrag(t){
 await click(t,'button[data-tour="prefs"]');await textButton(t,'.prefs-tabs','Performance');await click(t,'[data-pref-fold="performance-advanced"]');
 const toggle='[data-pref-label="Detail loupe"] input[type=checkbox]';if((await reveal(t,toggle)).checked)await click(t,toggle);
 await textButton(t,'.prefs-foot','Done');
 await openTool(t,'adjust');await panel(t,'basic');
 for(const id of ['detail_texture_gain_fine','dehaze'])await heldDetailFrame(t,id);
 await openTool(t,'masks');await click(t,'.create-mask');await textButton(t,'.shape-menu-list','Brush');
 const svg=await reveal(t,'svg.mask-svg');
 await t.driver.drag({x:svg.x-svg.bounds.width*.1,y:svg.y},{x:svg.x+svg.bounds.width*.1,y:svg.y});
 await until(()=>t.driver.observe(()=>document.querySelectorAll('.mask-list > li').length>0),'brush mask created');
 await openMaskGroup(t,'Detail');
 // a mask's Sharpening is l_usm on sharpen (the default) or l_sharpness on diffuse or sharpen
 const id=await t.driver.observe(()=>['l_usm','l_sharpness'].find(id=>document.querySelector(`[data-control-id="${id}"] input[type=range]`)));
 assert(id,'a mask sharpening control must be mounted');
 await heldDetailFrame(t,id);
}
export async function cameraBody(t){
 if(!['camera-a','camera-b','camera-missing'].includes(t.fixture.name))throw new Blocked('Requires --fixture camera-a (synthetic camera family)');
 await openFind(t);
 // the filter rows are in the Find column; Camera body opens its editor beneath its row
 const row='.find-pop #find-row-bodies';
 await until(()=>t.driver.observe(s=>!!document.querySelector(s),row),'Camera body row');
 await click(t,row);
 const names=await until(()=>t.driver.observe(()=>[...document.querySelectorAll('.find-pop .filter-ticks .name')].map(e=>e.textContent)),'body options');
 assert(names.some(s=>s.includes('BODY-A'))&&names.some(s=>s.includes('BODY-B')),'same model serials independently listed');
 assert(names.some(s=>/without|missing|none|unknown|not recorded/i.test(s)),'missing serial category listed');
 for(const name of names){await textButton(t,'.find-pop .filter-ticks',name);await t.evidence(`body-${names.indexOf(name)}`);await textButton(t,'.find-pop .filter-ticks',name);}
 await t.driver.keys('\uE00C');
}
export async function rejectedDeletion(t){
 if(!t.fixture.generated)throw new Blocked('Requires disposable generated library fixture');
 // These shortcuts are scoped to the app's webview, not global keyboard input.
 await t.driver.keys('x');
 await until(()=>t.driver.observe(()=>!!document.querySelector('.thumb.active.rejected')),'fixture rejected');
 await t.evidence('rejected');
 // Current production deletion uses Tauri's native ask() confirmation. Abort
 // before opening it: operating that native dialog violates the app-only boundary.
 throw new Blocked('Deletion regression needs an app-contained confirmation; current Tauri native ask() is outside automation authorization');
}
export async function folderRace(t){
 // Requires a controllably slow isolated filesystem; never fake the GUI state.
 if(!t.fixture.slowFolders)throw new Blocked('Requires controlled slow-folder fixture; no real/user folders may be used');
 const ids=['slow-unrelated','fast-target'];
 for(const id of ids)await click(t,`[data-folder-name="${id}"]`);
 await until(()=>t.driver.observe(()=>document.querySelector('.folder.current')?.textContent.includes('fast-target')),'target folder appears before unrelated load');
 await pause(2000);assert(await t.driver.observe(()=>document.querySelector('.folder.current')?.textContent.includes('fast-target')),'stale folder response cannot replace target');await t.evidence('folder-race');
}

// Hovering a Grain swatch previews on the engine's preview pipe. The preview must be
// rendered at the size the photo is shown, not a 1600-pixel image stretched over it.
export async function grainHover(t){
 // collapse the library panel and the filmstrip with their toolbar buttons, so the photo is large
 // the toolbar slides while a panel closes: wait until it stops before the next click,
 // or the click lands on its neighbour (Library)
 const still=async sel=>{let last;await until(async()=>{const b=await t.driver.observe(x=>JSON.stringify(document.querySelector(x)?.getBoundingClientRect()),sel);const ok=b===last;last=b;return ok&&b;},`${sel} stopped moving`);};
 for(const title of ['left','strip']){
  const sel=`button.tool[data-panel-toggle="${title}"]`;await still(sel);
  if(await t.driver.observe(x=>document.querySelector(x)?.classList.contains('on'),sel)){await click(t,sel);await until(()=>t.driver.observe(x=>!document.querySelector(x)?.classList.contains('on'),sel),`${title} collapsed`);}
 }
 await still('button.tool.library-toggle');
 assert(!await t.driver.observe(()=>document.querySelector('button.tool.library-toggle')?.classList.contains('on')),'grid view must be off');
 assert(await t.driver.observe(()=>document.querySelector('.strip-slot')?.classList.contains('closed')),'filmstrip must be collapsed');
 await settledPhoto(t);
 await panel(t,'effects');
 const swatch='[data-panel-id="effects"] section[data-section-id="Grain"] .presets button[aria-label="Heavy"]';
 const s=await reveal(t,swatch);
 await t.driver.move(s.x,s.y);
 const shown=await until(()=>t.driver.observe(()=>{
  const c=document.querySelector('canvas.hover-preview');if(!c||c.classList.contains('off')||!c.width)return null;
  const r=c.getBoundingClientRect();return{width:c.width,height:c.height,cssWidth:r.width,cssHeight:r.height,dpr:devicePixelRatio};
 }),'grain hover preview shown');
 // device pixels the image occupies; the render is capped at 3200 on the long edge
 const wanted=Math.min(3200,Math.round(Math.max(shown.cssWidth,shown.cssHeight)*shown.dpr)),got=Math.max(shown.width,shown.height);
 t.measure({name:'grain-hover',...shown,wanted,got});await t.evidence('grain-hover');
 assert(got>=wanted*.95||wanted<=1600,`hover render ${got}px must match the shown size ${wanted}px`);
}

export async function presetsHoverRelease(t){
 // a tile that disappears under the pointer (its group shut) must not leave its preview stuck
 // on the image or block the next tile's preview
 await settledPhoto(t);await openTool(t,'presets');await openFirstPresetGroup(t);
 const tiles=await t.driver.observe(()=>[...document.querySelectorAll('.preset-group .tile')].slice(0,2).map(e=>e.title));
 if(tiles.length<2)throw new Blocked('Requires two preset tiles in an expanded group');
 const on=()=>t.driver.observe(()=>{const c=document.querySelector('canvas.hover-preview');return!!c&&!c.classList.contains('off')&&c.width>0;});
 const tile=n=>`.preset-group .tile[title=${JSON.stringify(n)}]`;
 const a=await reveal(t,tile(tiles[0]));await t.driver.move(a.x,a.y);
 await until(on,'hover preview shown for the first tile');await t.evidence('presets-hover-a');
 // shut the group the tile is in, with the pointer ending on its title
 // the group holding the first tile, by its heading, to open that same group again
 const group=await t.driver.observe(n=>[...document.querySelectorAll('.preset-group')].findIndex(g=>[...g.querySelectorAll('.tile')].some(e=>e.title===n))+1,tiles[0]);
 const heading=`.preset-group:nth-child(${group} of .preset-group) .group-heading > button`;
 const title=await reveal(t,heading);
 await click(t,heading);
 await until(async()=>!await on(),'hover preview cleared when the group shuts');
 await click(t,heading);
 const b=await reveal(t,tile(tiles[1]));await t.driver.move(b.x,b.y);
 await until(on,'hover preview shown for the second tile');await t.evidence('presets-hover-b');
 // off the tiles entirely
 await t.driver.move(title.x,title.y);
 await until(async()=>!await on(),'hover preview cleared off the tiles');
}
