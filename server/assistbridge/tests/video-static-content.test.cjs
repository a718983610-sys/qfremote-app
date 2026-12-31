'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {KvmSession}=require('../src/kvm');
const {ensurePlane}=require('../src/ai-fast-routes');
const {solidJpeg}=require('./helpers.cjs');
function tile(bytes){const wire=Buffer.alloc(8+bytes.length);wire.writeUInt16BE(3);wire.writeUInt16BE(wire.length,2);bytes.copy(wire,8);return wire;}
test('identical static images keep the transport alive without pretending to deliver new pictures',()=>{
 const kvm=new KvmSession({nodeid:'node//STATIC-FIXTURE'});kvm.screenW=kvm.screenH=32;
 const frames=[],sess={kvm,generation:1,fastSession:{pushFrame(f){frames.push(f);return{ok:true};}}};
 const plane=ensurePlane(sess,{}),a=tile(solidJpeg(32,32,[30,40,50])),b=tile(solidJpeg(32,32,[210,120,70]));
 kvm._feedBinary(a);assert.equal(frames.length,1);
 for(let i=0;i<120;i++)kvm._feedBinary(a);
 assert.equal(frames.length,1,'static duplicate frames must not inflate picture FPS or socket work');
 assert.equal(plane.latest().ok,true,'static suppression is not a freshness or permission veto');
 kvm._feedBinary(b);assert.equal(frames.length,2);assert.ok(frames[1].seq>frames[0].seq);
});
