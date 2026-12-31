'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createFastSession}=require('../src/fast-session');const {claimFromProState}=require('../src/fast-lane-gate');
test('a missing receipt cannot lift a held key or end a drag before the user releases it',async()=>{
 const released=[],waiters=new Map();
 const s=createFastSession({claim:claimFromProState({permanent:true},Date.now()),
  sendInput:()=>({ok:true,status:'SENT_UNCONFIRMED'}),hostReceipt:op=>new Promise(done=>waiters.set(op.opId,done)),releaseInput:op=>released.push(op)});
 s.open();
 await s.runOp({opId:'key',kind:'key-down',code:65},false,{deferReceipt:true});
 const drag=await s.runOp({opId:'drag',kind:'down',x:1,y:1,screenW:32,screenH:32},false,{deferReceipt:true});
 assert.equal(drag.code,'SENT_UNCONFIRMED');
 for(const id of ['key','drag'])waiters.get(id)({opId:id,status:'timeout',host:false,local:true,accepted:false});
 await new Promise(setImmediate);
 assert.equal(s.receiptFor('key').hostReceipt,false);assert.equal(s.held.has(65),true,'receipt loss is diagnostic, not a key-up');
 assert.equal(released.length,0,'receipt loss cannot inject an unsolicited mouse-up');
 await s.runOp({opId:'up-key',kind:'key-up',code:65},false,{deferReceipt:true});
 await s.runOp({opId:'up-drag',kind:'up',x:2,y:2,screenW:32,screenH:32},false,{deferReceipt:true});
 assert.equal(s.held.size(),0);s.disconnect();
});
test('explicitly awaiting a missing host receipt still preserves a submitted held key',async()=>{
 const releases=[];const s=createFastSession({claim:claimFromProState({permanent:true},Date.now()),
  sendInput:()=>({ok:true,status:'SENT_UNCONFIRMED'}),hostReceipt:op=>({opId:op.opId,status:'timeout',host:false,local:true}),releaseInput:op=>releases.push(op)});
 s.open();const reply=await s.runOp({opId:'awaited',kind:'key-down',code:65});
 assert.equal(reply.code,'SENT_UNCONFIRMED');assert.equal(reply.hostReceipt,false);assert.equal(s.held.has(65),true);assert.equal(releases.length,0);
 s.disconnect();assert.equal(releases.length,1,'explicit disconnect still releases held input');
});
