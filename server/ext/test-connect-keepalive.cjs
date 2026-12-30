'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {decideKeepalive,decideHeldResume}=require('./product-session/web-keepalive-policy.cjs');
const state={deviceId:'device-A',connected:true,authAlive:true,deviceInDirectory:true,deviceOnline:false};
test('offline retry never consumes a finite attempt budget or forgets the original device',()=>{
 for(const attempts of [0,4,5,100,100000]){
  const r=decideHeldResume({...state,attempts});assert.equal(r.action,'wait-backoff');assert.equal(r.retry,true);assert.equal(r.deviceId,'device-A');assert.ok(r.delayMs<=32000);
 }
});
test('a temporarily missing directory card cannot erase a desired original device',()=>{
 const s={...state,deviceInDirectory:false,deviceOnline:true};
 const r=decideKeepalive(s,'network-recovery');assert.equal(r.action,'resume-same');assert.equal(r.deviceId,'device-A');
 assert.equal(r.controllable,false,'a directory hint cannot grant host control');
 assert.equal(decideHeldResume(s).action,'resume-same');
});
test('explicit stop still stops, and actual credential revocation cannot authorize input',()=>{
 const r=decideHeldResume({...state,userStopped:true,attempts:100});assert.equal(r.retry,false);
 assert.equal(decideKeepalive({...state,authAlive:false},'network-recovery').controllable,false);
});
