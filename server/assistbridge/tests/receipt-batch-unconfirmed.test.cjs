'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const {setTimeout:delay}=require('node:timers/promises');
const {createFastSession}=require('../src/fast-session');
const {fixture,NODE}=require('./control-fixture.cjs');const {Readable}=require('node:stream');
const {mintTicket,claimFromProState}=require('../src/fast-lane-gate');
const claim={source:'license',permanent:true};
const actions=[{opId:'batch-a',kind:'key',code:65},{opId:'batch-b',kind:'key',code:66},{opId:'batch-c',kind:'key',code:67}];
test('an accepted batch without host execution evidence cannot report aggregate hostReceipt or effectVerified',async()=>{
 const sent=[],session=createFastSession({claim,deviceId:'fixture-device',sessionId:'fixture-session',
  sendInput:op=>{sent.push(op.opId);return {ok:true,status:'SENT_UNCONFIRMED'};},hostReceipt:async()=>null});
 session.open();try{
  const result=await session.batch(actions);
  assert.equal(result.ok,true);assert.deepEqual(sent,actions.map(a=>a.opId));
  assert.equal(result.hostReceipt,false,'accepted transport is not batch execution evidence');
  assert.equal(result.hostAck,false);assert.equal(result.effectVerified,false);assert.equal(result.code,'SENT_UNCONFIRMED');
 }finally{session.disconnect();}
});
test('missing numbered receipts do not hold later ordered batch writes behind an observation promise',async()=>{
 const sent=[],waiters=[];let release=false;
 const session=createFastSession({claim,deviceId:'fixture-device',sessionId:'fixture-session',
  sendInput:op=>{sent.push(op.opId);return {ok:true,status:'SENT_UNCONFIRMED'};},
  hostReceipt:()=>release?Promise.resolve(null):new Promise(done=>waiters.push(done))});
 session.open();try{
  const pending=session.batch(actions);await delay(25);const beforeEvidence=sent.length;
  release=true;for(const done of waiters)done(null);const result=await pending;
  assert.equal(beforeEvidence,actions.length,'the receipt observer cannot serialize actual dispatch');
  assert.equal(result.hostReceipt,false);assert.equal(result.hostAck,false);assert.equal(result.code,'SENT_UNCONFIRMED');
 }finally{release=true;for(const done of waiters)done(null);session.disconnect();}
});
test('a known independent host rejection still stops later batch actions',async()=>{
 const sent=[],session=createFastSession({claim,deviceId:'fixture-device',sessionId:'fixture-session',
  sendInput:op=>{sent.push(op.opId);return {ok:true,status:'SENT_UNCONFIRMED'};},
  hostReceipt:async op=>({opId:op.opId,status:'rejected',host:true,accepted:false})});
 session.open();try{
  const result=await session.batch(actions);assert.equal(result.ok,false);assert.equal(result.code,'HOST_REJECTED');
  assert.equal(result.hostReceipt,false);assert.deepEqual(sent,['batch-a']);
 }finally{session.disconnect();}
});
test('the authenticated HTTP batch endpoint returns 202 and never labels numbered transport accepts executed',async t=>{
 const {b,token}=await fixture(t,{open:false});
 const call=async(path,body,headers={})=>{
  const req=Readable.from([Buffer.from(JSON.stringify(body))]);req.method='POST';req.url=path;req.headers={authorization:'Bearer '+token.plaintext,...headers};
  const res={writeHead(status){this.status=status;},end(raw){this.body=JSON.parse(raw);}};await b._handle(req,res);return res;
 };
 assert.equal((await call('/session/open',{nodeId:NODE})).status,200);
 b.cfg.entitlementSecret='fixture-batch-pro-secret';b.fastAuthority=()=>true;
 const ticket=mintTicket(claimFromProState({permanent:true},Date.now(),{account:'fixture-account',deviceId:'fixture-pc',keyId:'fixture-key'}),b.cfg.entitlementSecret);
 const headers={'x-qfr-entitlement':ticket},path='/session/'+b.session.id;
 assert.equal((await call(path+'/fast/open',{channel:'video'},headers)).status,200);
 b.session.numberedInput=true;let sent=0;b.session.kvm.requestHostOp=async()=>{sent++;return true;};
 const result=await call(path+'/fast/batch',{actions},headers);
 assert.equal(result.status,202,JSON.stringify(result.body));assert.equal(sent,3);
 assert.equal(result.body.hostReceipt,false);assert.equal(result.body.hostAck,false);assert.equal(result.body.effectVerified,false);
 assert.equal(result.body.code,'SENT_UNCONFIRMED');
});
