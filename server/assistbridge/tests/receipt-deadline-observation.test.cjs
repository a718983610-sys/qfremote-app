'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createReceiptChannel}=require('../src/host-receipt');const {createHostSender}=require('../src/host-sender');
test('receipt observation expiry cannot block an otherwise authorized input',async()=>{
 let clock=1000,count=0;const key=Buffer.alloc(32,5),scope={sessionId:'fixture-deadline',generation:1};
 const c=createReceiptChannel({...scope,key,protocolVersion:2,clock:()=>clock,ttlMs:100});
 const op=c.issue({opId:'late-transport',kind:'mouse',payload:{x:3,y:4}});clock+=200;c.tick();
 const sender=createHostSender({...scope,sharedSecret:key,clock:()=>clock,transport:{on(){},send(){}},
  injectInput:()=>{count++;return{executed:true,executedAtMs:clock,resultCode:'OS_INSERTED'};}});
 const reply=await sender.handleOp(op.request);assert.equal(count,1,'proof deadline must not become an input admission deadline');
 assert.equal(reply.executed,true);assert.equal((await op.result).executed,false,'expired observation stays honestly unconfirmed');
 assert.equal((await c.handleReceipt(reply.receipt)).accepted,false,'late proof cannot rewrite the timed out result');c.disconnect();
});
