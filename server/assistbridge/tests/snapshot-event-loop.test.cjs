'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {setImmediate:turn}=require('node:timers/promises');
const {fixture}=require('./control-fixture.cjs');const {solidJpeg}=require('./helpers.cjs');
function packet(jpeg,x=0,y=0){const b=Buffer.alloc(8+jpeg.length);b.writeUInt16BE(3);b.writeUInt16BE(b.length,2);b.writeUInt16BE(x,4);b.writeUInt16BE(y,6);jpeg.copy(b,8);return b;}
test('valid large delta snapshots compose without monopolizing the authorized input event loop',async t=>{
 // Real codec work, completed before input-order timing starts; no host OS.
 const full=solidJpeg(1280,720,[50,80,110]),patch=solidJpeg(32,32,[190,120,50]);
 const {b,k,request}=await fixture(t);k.screenW=1280;k.screenH=720;
 k._feedBinary(packet(full));k._feedBinary(packet(patch,48,48));
 b._requestSharedRefresh=async()=>({ok:false,cause:'fixture-full-refresh-unavailable'});
 let snapshotFinished=false;
 const started=performance.now(),snapshot=request('snapshot').then(result=>{snapshotFinished=true;return result;});
 await turn();const pendingAtInput=!snapshotFinished,sendAt=performance.now();
 const input=await request('key',{vk:65});const inputMs=performance.now()-sendAt;
 const stillComposing=!snapshotFinished,result=await snapshot;
 t.diagnostic(JSON.stringify({actualHost:false,validJpeg:true,inputMs,snapshotMs:performance.now()-started,pendingAtInput,stillComposing}));
 assert.equal(input.code,200,JSON.stringify(input.body));assert.equal(result.code,200,JSON.stringify(result.body));
 assert.equal(pendingAtInput,true,'snapshot composition must yield the control event loop');
 assert.equal(stillComposing,true,'input must finish before the large snapshot encoder');
});
