'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {randomBytes}=require('node:crypto');
const {createReceiptChannel}=require('../src/host-receipt');const {createHostSender}=require('../src/host-sender');
test('V2 execution evidence binds sequence and payload and is produced only after the injector completes',async()=>{
 const key=randomBytes(32),events=[],scope={sessionId:'simulated-session',generation:3};let inject=0,release;
 const c=createReceiptChannel({...scope,key,protocolVersion:2});
 const a=c.issue({opId:'a',kind:'key',payload:{key:'A',action:'down'}});
 const b=c.issue({opId:'b',kind:'mouse',payload:{x:20,y:30}});
 assert.equal(a.request.sequence,1);assert.equal(b.request.sequence,2);
 const sender=createHostSender({...scope,sharedSecret:key,transport:{on(){return()=>{};},async send(kind,value){events.push({kind,value});
   if(kind==='qfHostAck')await c.handleAck(value);else if(kind==='qfHostReceipt')await c.handleReceipt(value);}},
   injectInput:async op=>{if(!op.synthetic){inject++;await new Promise(done=>release=done);}return {executed:true,executedAtMs:Date.now(),resultCode:'OS_INSERTED'};}});
 const pending=sender.handleOp(a.request);await new Promise(setImmediate);
 assert.equal(c.get('a').status,'PENDING');assert.equal(events.filter(e=>e.kind==='qfHostReceipt').length,0);
 release();await pending;const evidence=await a.result;assert.equal(evidence.executed,true);
 assert.equal(evidence.receipt.sequence,1);assert.equal(evidence.receipt.payloadDigest,a.request.payloadDigest);
 assert.equal(evidence.receipt.resultCode,'OS_INSERTED');
 assert.equal((await sender.handleOp(a.request)).duplicate,true);assert.equal(inject,1);
 assert.equal((await sender.handleOp({...a.request,payload:{key:'B'}})).accepted,false);
 c.disconnect();sender.uninstall();await sender.releasePressed();
});
test('missing execution evidence and a receipt timeout do not prevent later input dispatch',async()=>{
 const key=randomBytes(32),scope={sessionId:'simulated-no-ack',generation:1};let count=0;
 const c=createReceiptChannel({...scope,key,protocolVersion:2,ttlMs:100});
 const sender=createHostSender({...scope,sharedSecret:key,transport:{on(){return()=>{};},async send(){}},
  injectInput:()=>{count++;return {executed:false,resultCode:'UNCONFIRMED'};}});
 const a=c.issue({opId:'lost',kind:'mouse',payload:{x:1,y:2}});await sender.handleOp(a.request);
 const b=c.issue({opId:'next',kind:'mouse',payload:{x:2,y:3}});await sender.handleOp(b.request);
 assert.equal(count,2);await new Promise(resolve=>setTimeout(resolve,120));c.tick();
 assert.equal((await a.result).executed,false);assert.equal((await b.result).executed,false);c.disconnect();sender.uninstall();
});
