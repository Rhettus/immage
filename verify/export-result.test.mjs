// SPDX-License-Identifier: GPL-3.0-or-later
// What a finished export says (exportResult.ts): the folder the files are
// really in, not the one the dialog was set to.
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
const { exportSummary, writtenFolders } = await import('../app/src/exportResult.ts');
const reply=(o)=>({written:[],skipped:[],failed:[],dir:null,cancelled:false,uploaded:null,duplicates:null,album:null,...o});

test('one folder is named: a subfolder beside the original is not "the original folders"', () => {
  assert.equal(exportSummary(reply({written:['/p/Trip/Export/a.jpg','/p/Trip/Export/b.jpg']}),2,''),'Exported 2 of 2 to /p/Trip/Export');
});
test('a date pattern under a chosen folder names the folder written, not the chosen one', () => {
  assert.equal(exportSummary(reply({written:['/out/2024/05/a.jpg'],dir:'/out'}),1,''),'Exported 1 of 1 to /out/2024/05');
});
test('several folders are counted', () => {
  assert.equal(exportSummary(reply({written:['/p/a/x.jpg','/p/b/y.jpg','/p/b/z.jpg']}),3,''),'Exported 3 of 3 to 2 folders');
});
test('nothing written names no folder', () => {
  assert.equal(exportSummary(reply({skipped:['/p/a.jpg']}),1,''),'Exported 0 of 1, skipped 1 already there');
});
test('a stopped export and a failure', () => {
  assert.equal(exportSummary(reply({written:['/p/a.jpg'],cancelled:true}),3,''),'Export stopped after 1 of 3, in /p');
  assert.equal(exportSummary(reply({written:['/p/a.jpg'],failed:[{imgid:2,error:'disk full'}]}),2,''),'Exported 1 of 2 to /p, 1 failed: disk full');
});
test('an upload names the album', () => {
  assert.equal(exportSummary(reply({uploaded:2,duplicates:1}),3,'Family'),'Uploaded 2 of 3 to Family, 1 already in Immich (added to the album)');
  assert.equal(exportSummary(reply({uploaded:0,cancelled:true}),3,'Family'),'Upload to Family stopped after 0 of 3');
});
test('Windows paths and drive roots', () => {
  assert.deepEqual(writtenFolders(['C:\\Photos\\Export\\a.jpg','C:\\b.jpg','/c.jpg']),['C:\\Photos\\Export','C:\\','/']);
});
