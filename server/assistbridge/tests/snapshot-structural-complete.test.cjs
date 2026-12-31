'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {KvmSession}=require('../src/kvm');const {solidJpeg}=require('./helpers.cjs');
test('a complete full-screen JPEG is complete immediately, including while the host is painting',()=>{
 const k=new KvmSession({nodeid:'node//SNAPSHOT-FIXTURE'});k.screenW=k.screenH=32;
 const jpeg=solidJpeg(32,32,[20,60,100]),p=Buffer.alloc(8+jpeg.length);
 p.writeUInt16BE(3);p.writeUInt16BE(p.length,2);jpeg.copy(p,8);k._feedBinary(p);
 const frame=k.snapshot();
 assert.equal(frame.frameComplete,true,'picture completeness must not wait for 1.5 seconds of host silence');
 assert.deepEqual(frame.jpeg,jpeg);assert.equal(frame.frameFresh,true);
});
