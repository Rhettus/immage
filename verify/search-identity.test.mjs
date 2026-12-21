// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
const require=createRequire(new URL('../app/package.json',import.meta.url));
const {transformSync}=await import(require.resolve('rolldown/experimental'));
const file=new URL('../app/src/searchIdentity.ts',import.meta.url);
const {searchIdentity,remoteFieldsKnown,preserveSearchEntries,preferSearchEntry,searchEntries}=await import('data:text/javascript,'+encodeURIComponent(transformSync(file.pathname,readFileSync(file,'utf8')).code));
test('merge exact mapped primary paths while retaining copies and unmapped assets',()=>{
 const local={path:'/photos/a.jpg',copy:false,localIndex:{variantId:'1'}};
 const remote={remote:{assetId:'a',localPath:'/photos/a.jpg'}};
 assert.equal(searchIdentity('local',local),searchIdentity('immich',remote));
 assert.notEqual(searchIdentity('local',{...local,copy:true}),searchIdentity('immich',remote));
 assert.notEqual(searchIdentity('local',local),searchIdentity('immich',{remote:{assetId:'b',localPath:null}}));
 assert.notEqual(searchIdentity('local',local),searchIdentity('immich',{remote:{assetId:'a',localPath:'/photos2/a.jpg'}}));
 assert.notEqual(searchIdentity('local',local),searchIdentity('immich',{remote:{assetId:'a',localPath:'/photos/../photos/a.jpg'}}));
 assert.equal(searchIdentity('local',{path:'/photos/a.jpg'}),null);
 assert.equal(searchIdentity('local',{path:'/photos/a.jpg',copy:false,morfphotoPreview:true}),searchIdentity('immich',remote));
 assert.equal(searchIdentity('local',{path:'/photos/a.jpg',copy:true,morfphotoPreview:true}),null);
});
test('unknown remote placeholder fields cannot satisfy selected filters',()=>{
 const f={rejected:'all',edited:'all',labels:0,unlabeled:false,bodies:[],keywords:[]};
 assert.equal(remoteFieldsKnown(f),true);
 for(const patch of [{rejected:'hide'},{rejected:'only'},{edited:'unedited'},{edited:'edited'},{labels:1},{unlabeled:true},{bodies:['body']},{keywords:['tag']}])assert.equal(remoteFieldsKnown({...f,...patch}),false);
});

test('source pagination preserves opened remote handles and metadata edited in existing cells',()=>{
 const incoming={imgid:-1,rating:0,path:'immich:a.jpg',remote:{assetId:'remote-a',localPath:null}};
 const opened={...incoming,imgid:42,rating:4,path:'/photos/a.jpg',remote:{...incoming.remote,localPath:'/photos/a.jpg'}};
 const local={imgid:99,rating:2,path:'/photos/local.jpg',localIndex:{variantId:'local-a'}};
 const edited={...local,rating:5};
 const merged=preserveSearchEntries([incoming,local],[opened,edited]);
 assert.equal(merged[0],opened);assert.equal(merged[1],edited);
 assert.equal(preserveSearchEntries([incoming],[])[0],incoming,'new query does not reuse old cells');
 assert.equal(preserveSearchEntries([local],[opened])[0],local,'local index hit replaces deduplicated remote representation');
});

const combinedFile=new URL('../app/src/combinedSearch.ts',import.meta.url);
const {createCombinedSearchCoordinator}=await import('data:text/javascript,'+encodeURIComponent(transformSync(combinedFile.pathname,readFileSync(combinedFile,'utf8')).code));
const both=async(local,immich)=>{
 const c=createCombinedSearchCoordinator({sources:{local:async()=>({items:local,next:null}),immich:async()=>({items:immich,next:null})},
  verifiedIdentity:searchIdentity,prefer:preferSearchEntry});
 await c.search('x');return c.getState().results;
};
const indexed={imgid:7,path:'/photos/a.jpg',copy:false,indexOnly:true};
test('a photo of the Library Index and of Immich is one result, Immich\'s, with its drive there or away',async()=>{
 const here={imgid:-1,remote:{assetId:'a',localPath:'/photos/a.jpg',mappedPath:'/photos/a.jpg'}};
 const away={imgid:-2,remote:{assetId:'a',localPath:null,mappedPath:'/photos/a.jpg'}};
 const linked={imgid:-3,remote:{assetId:'a',localPath:'/mnt/disk/a.jpg',mappedPath:'/photos/a.jpg'}};
 for(const remote of [here,away,linked]){
  const rows=await both([indexed],[remote]);
  assert.equal(rows.length,1);assert.equal(rows[0].item,remote);assert.equal(rows[0].replaced,indexed);
  assert.deepEqual(rows[0].sources,['local','immich']);
 }
});
test('index results without an Immich match stay, and a photo Immage has read keeps its own result',async()=>{
 const other={imgid:-1,remote:{assetId:'b',localPath:null,mappedPath:'/photos/b.jpg'}};
 const unmapped={imgid:-2,remote:{assetId:'a',localPath:null}};
 assert.equal((await both([indexed],[other,unmapped])).length,3);
 const read={imgid:3,path:'/photos/a.jpg',copy:false,localIndex:{variantId:'1'}};
 const rows=await both([read],[{imgid:-1,remote:{assetId:'a',localPath:'/photos/a.jpg',mappedPath:'/photos/a.jpg'}}]);
 assert.equal(rows.length,1);assert.equal(rows[0].item,read);assert.equal(rows[0].replaced,undefined);
});
test('a late Immich page does not replace a cell in use',()=>{
 const remote={imgid:-1,remote:{assetId:'a',localPath:null}},row=[{item:remote,replaced:indexed}];
 assert.equal(searchEntries(row,[indexed],()=>false)[0],remote);
 assert.equal(searchEntries(row,[],()=>true)[0],remote);
 assert.equal(searchEntries(row,[indexed],i=>i.imgid===7)[0],indexed,'open or selected');
 const rated={...indexed,rating:5};
 assert.equal(searchEntries(row,[rated],()=>false)[0],rated,'marked');
});
