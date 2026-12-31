'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');
const {fixture}=require('./control-fixture.cjs');
test('legacy health flags and failed refresh diagnostics cannot close or veto a writable authorized session',async t=>{
 const {b,k,s,writes,request}=await fixture(t);b.cfg.strictInputHealth=true;
 k.rttDeathEnabled=true;k.rttMisses=4;k.consecutiveRefreshFailures=3;k._lastFullFrameMono-=3600000;
 const health=b._unifiedHealthAdapter(s);
 assert.equal(health.closeRequired,false,'telemetry cannot close a writable session');
 assert.equal(health.inputAvailable,true);assert.equal(b._inputGateCheck(s,s.inputEpoch,k).ok,true);
 const before=writes.length;
 const input=await b.fastSendInput({tier:'snapshot',opId:'diagnostic-only',kind:'key',code:65});
 assert.equal(input.ok,true,JSON.stringify(input));assert.ok(writes.length>before);
 assert.equal((await request('lease',{reason:'diagnostics',taskId:'health-display-only'})).code,200);
 assert.equal((await request('snapshot')).code,200);
 k.inputLocked=true;assert.equal(b._inputGateCheck(s,s.inputEpoch,k).reason,'input-locked');
 k.inputLocked=false;b.cfg.controlEnabled=false;assert.equal(b._inputGateCheck(s,s.inputEpoch,k).reason,'authorization-failed');
});
test('an RTT diagnostic timeout cannot itself close the transport, while a real closed socket still rejects input',async t=>{
 const {b,k,s}=await fixture(t);k.rttDeathEnabled=true;k.rttMisses=4;k._updateRttHealth();
 assert.equal(k.closed,false,'missing echo is not socket closure');
 assert.equal(b._unifiedHealthAdapter(s).closeRequired,false);
 k.ctrl.socket.destroyed=true;assert.equal(b._inputGateCheck(s,s.inputEpoch,k).ok,false);
});
