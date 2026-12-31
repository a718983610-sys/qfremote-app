'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createSnapshotComposer}=require('../src/snapshot-composite');const {solidJpeg,realCodec}=require('./helpers.cjs');
const rect=color=>({x:0,y:0,w:32,h:32,jpegBase64:solidJpeg(32,32,color).toString('base64')});
const frame=(seq,r)=>({seq,width:32,height:32,complete:true,rects:[r]});
test('composed snapshot decode cache is bounded, validates cached dimensions and is released at session end',()=>{
 let decodes=0;const c=createSnapshotComposer({maxDecodedBytes:24000,codec:{...realCodec,decode:(...args)=>{decodes++;return realCodec.decode(...args);}}});
 const r=rect([20,30,40]);c.compose(frame(1,r));c.compose(frame(2,r));assert.equal(decodes,1);
 assert.throws(()=>c.compose(frame(3,{...r,w:16})),/decode mismatch/);
 for(let i=4;i<40;i++)c.compose(frame(i,rect([i*5,30,100])));
 assert.ok(c.stats().decodedBytes<=24000);assert.ok(c.stats().decodedTiles<8);
 c.dispose();assert.equal(c.stats().decodedBytes,0);assert.throws(()=>c.compose(frame(40,r)),/closed/);
});
test('missing codec and corrupt JPEG refuse a new snapshot instead of returning old pixels as current',()=>{
 const r=rect([20,30,40]);
 assert.throws(()=>createSnapshotComposer().compose(frame(1,r)),{code:'SNAPSHOT_CODEC_UNAVAILABLE'});
 const c=createSnapshotComposer({codec:realCodec});c.compose(frame(1,r));
 assert.throws(()=>c.compose(frame(2,{...r,jpegBase64:'bm90IGEgSlBFRw=='})));
});
