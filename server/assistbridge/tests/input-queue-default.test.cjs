'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {setTimeout:delay}=require('node:timers/promises');
const {createFastSession}=require('../src/fast-session');const {claimFromProState}=require('../src/fast-lane-gate');
test('the default queue deadline does not inherit an ACK observation deadline',async()=>{
 const sent=[];let release;
 const s=createFastSession({claim:claimFromProState({permanent:true},Date.now()),sendInput:op=>sent.push(op.opId),
  hostReceipt:op=>op.opId==='first'?new Promise(done=>release=()=>done({opId:op.opId,host:true,accepted:true,status:'executed'})):
    {opId:op.opId,host:true,accepted:true,status:'executed'}});s.open();
 const first=s.runOp({opId:'first',kind:'key',code:65}),next=s.runOp({opId:'next',kind:'key',code:66});
 await delay(1230);release();await first;
 assert.equal((await next).ok,true,'normal queued input must not be silently expired by an internal receipt budget');
 assert.deepEqual(sent,['first','next']);s.disconnect();
});
