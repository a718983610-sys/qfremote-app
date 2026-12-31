'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {KvmSession}=require('../src/kvm');
test('host cursor shape and hidden updates travel independently without inventing host coordinates or picture frames',()=>{
 const events=[],k=new KvmSession({nodeid:'node//CURSOR-FIXTURE',onCursor:e=>events.push(e)});k.setSessionGeneration(7);
 const shape=index=>Buffer.from([0,88,0,5,index]);
 k._feedBinary(shape(3));k._feedBinary(shape(3));k._feedBinary(shape(14));
 assert.equal(events.length,2,'identical shapes coalesce; real changes are delivered');
 assert.equal(events[0].shape,'pointer');assert.equal(events[0].visible,true);
 assert.equal(events[1].shape,'none');assert.equal(events[1].visible,false);
 assert.equal(events[1].hostPositionKnown,false);assert.equal(events[1].position,null);
 assert.equal(events[1].generation,7);assert.equal(k.tileSeq,0);
 k._feedBinary(Buffer.from([0,88,0,5,255]));k._feedBinary(Buffer.from([0,88,0,4]));
 assert.equal(events.length,2);
});
