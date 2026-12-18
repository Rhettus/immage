// SPDX-License-Identifier: GPL-3.0-or-later
// Reordering My Presets: movePreset and the serialised save queue.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withNodeLocales } from './vite-locales.mjs';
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
    const path=fileURLToPath(url), source=withNodeLocales(url,readFileSync(path,'utf8'));
    const out=transformSync(path,source,{jsx:{runtime:'automatic'}});
    if(out.errors?.length)throw Error(JSON.stringify(out.errors));
    return {format:'module',source:out.code,shortCircuit:true};
  },
});
const { movePreset, serialQueue } = await import('../app/src/exportSettings.ts');

const mk=()=>['a','b','c','d'].map((id)=>({id,name:id,settings:{quality:80}}));
const ids=(l)=>l.map((p)=>p.id).join('');

test('movePreset moves to first and last', () => {
  assert.equal(ids(movePreset(mk(),'c',0)),'cabd');
  assert.equal(ids(movePreset(mk(),'a',3)),'bcda');
});
test('movePreset moves one place either way', () => {
  assert.equal(ids(movePreset(mk(),'b',2)),'acbd');
  assert.equal(ids(movePreset(mk(),'c',1)),'acbd');
});
test('movePreset clamps the index', () => {
  assert.equal(ids(movePreset(mk(),'b',99)),'acdb');
  assert.equal(ids(movePreset(mk(),'c',-5)),'cabd');
});
test('movePreset returns the same array for the same place or an unknown id', () => {
  const l=mk();
  assert.equal(movePreset(l,'b',1),l);
  assert.equal(movePreset(l,'a',-1),l);
  assert.equal(movePreset(l,'d',50),l);
  assert.equal(movePreset(l,'zz',0),l);
});
test('movePreset does not mutate and keeps settings untouched', () => {
  const l=mk(), before=JSON.stringify(l);
  const out=movePreset(l,'d',0);
  assert.equal(JSON.stringify(l),before);
  assert.notEqual(out,l);
  for(const p of out)assert.equal(p,l.find((q)=>q.id===p.id));
});

test('saves run one at a time, in call order', async () => {
  const q=serialQueue(), log=[]; let running=0, peak=0;
  const job=(n,ms)=>()=>new Promise((res)=>{
    running++; peak=Math.max(peak,running); log.push(`start${n}`);
    setTimeout(()=>{ running--; log.push(`end${n}`); res(n); },ms);
  });
  const r=await Promise.all([q(job(1,20)),q(job(2,1)),q(job(3,5))]);
  assert.deepEqual(r,[1,2,3]);
  assert.equal(peak,1);
  assert.deepEqual(log,['start1','end1','start2','end2','start3','end3']);
});
test('a failed save rejects to its caller and does not block later ones', async () => {
  const q=serialQueue(), ran=[];
  const bad=q(async()=>{ ran.push('bad'); throw new Error('disk full'); });
  const good=q(async()=>{ ran.push('good'); return 'ok'; });
  await assert.rejects(bad,/disk full/);
  assert.equal(await good,'ok');
  assert.equal(await q(async()=>'later'),'later');
  assert.deepEqual(ran,['bad','good']);
});
