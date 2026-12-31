'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {setup} = require('./control-fixture.cjs');
const {reviewFastAuthority,authorityState} = require('../../../assistbridge/src/ai-fast-routes');
const {encodeFastAuthority} = require('../../../product-session/fast-lane-gate.js');

async function connected(t, options={}) {
  const ctx = await setup(t,options);
  const {issue,call,b,routes} = ctx;
  const {key} = await issue();
  const opened = await call('/control/connect',key,null,{});
  assert.equal(opened.channel,'video');
  const id = opened.control_id;
  function publish(age, entries = routes.controls.rows()) {
    fs.writeFileSync(b.cfg.fastAuthorityFile,
      encodeFastAuthority(entries,b.cfg.entitlementSecret,Date.now()-age));
  }
  function stall() {
    const session = b.session;
    const now = session.fastClaim.exp + 500;
    // Advance the wall clock only for this synchronous review. The
    // publisher is 1.5s late and the short-lived video ticket just ended.
    const clock = t.mock.method(Date,'now',()=>now);
    try {
      publish(1500);
      assert.equal(authorityState(b,session,session.fastClaim).state,'stale');
      reviewFastAuthority(b,session);
      assert.equal(session.fastOpened,false);
    } finally { clock.mock.restore(); }
  }
  return {...ctx,key,id,publish,stall};
}

test('a delayed signed publisher and expired stream ticket recover on a new valid grant without losing the desktop',async t=>{
  const {call,key,id,b,stall,publish} = await connected(t);
  const session = b.session;
  const first = await call('/control/stream',key,id,null,true);
  assert.equal(first.status,200);
  const ended = first.body.pipeTo(new WritableStream()).catch(()=>{});
  stall();
  await ended;
  publish(0);
  const second = await call('/control/stream',key,id,null,true);
  assert.equal(second.status,200);
  const reader = second.body.getReader();
  try {
    assert.match(new TextDecoder().decode((await reader.read()).value),/"type":"frame"/);
    assert.equal(b.session,session);
    assert.equal(session.fastOpened,true);
  } finally { await reader.cancel(); }
});

test('a new numbered action can resume after publisher recovery and is sent exactly once',async t=>{
  const {call,key,id,b,stall,publish} = await connected(t,{numbered:true});
  const sent=[];
  b.session.kvm.relay.sendText=async line=>{sent.push(JSON.parse(line));return {status:'SENT_ACCEPTED'};};
  stall();
  publish(0);
  const body={kind:'key',code:66,opId:'after-stall'};
  const response=await call('/control/input',key,id,body);
  assert.equal(response.status,202);
  assert.equal((await call('/control/input',key,id,body)).status,409);
  assert.equal(sent.length,1);
  assert.notEqual(sent[0].opId,body.opId);
  const unsigned={opId:sent[0].opId,qfHostReceipt:true,host:true,status:'executed',accepted:true};
  assert.equal(b.noteHostReceipt(unsigned).ok,false);
  const sign=require('../../../assistbridge/tests/simulated-receipt-verifier.cjs').installSimulatedReceiptVerifier(b);
  assert.equal(b.noteHostReceipt(sign(unsigned)).ok,true);
  const receipt=await call('/control/receipt?opId='+body.opId,key,id);
  assert.equal(receipt.status,200);
  assert.equal(receipt.hostReceipt,true);
  assert.equal((await call('/me',key)).record.quota_used,1);
});

test('an explicit stop during publisher recovery wins over later fresh grants',async t=>{
  const {call,key,id,b,stall,publish}=await connected(t);
  stall();
  assert.equal((await call('/control/close',key,id,{})).closed,true);
  publish(0);
  assert.equal((await call('/control/stream',key,id)).code,'USER_DISCONNECT');
  assert.equal(b.session,null);
});

test('a real authority removal is terminal even if the file is later restored',async t=>{
  const {call,key,id,b,publish}=await connected(t);
  publish(0,[]);
  reviewFastAuthority(b,b.session);
  assert.equal(b.session.fastOpened,false);
  publish(0);
  const refused=await call('/control/stream',key,id,null,true);
  try { assert.equal(refused.status,409); }
  finally { await refused.body.cancel(); }
});

for (const outage of ['stale','unavailable']) {
  test('publisher '+outage+': cannot spend the final credit on a proven unsent action',async t=>{
    let age=0;
    const {call,key,id,b,stall,publish}=await connected(t,{
      numbered:true,plan:()=>({quotaLimit:1}),publisherNow:()=>Date.now()-age
    });
    const sent=[];
    b.session.kvm.relay.sendText=async line=>{sent.push(JSON.parse(line));return {status:'SENT_ACCEPTED'};};
    stall();
    age=outage==='stale'?1500:15000;
    publish(age);
    if (outage==='unavailable') {
      b.cfg.fastAuthorityGraceMs=0;
      b.session.fastAuthorityGoodMono=null;
      fs.unlinkSync(b.cfg.fastAuthorityFile);
    }
    const refused=await call('/control/input',key,id,{kind:'key',code:66,opId:'during-stall'});
    assert.equal(refused.status,503);
    assert.equal(refused.code,'ENTITLEMENT_UNAVAILABLE');
    assert.equal(refused.dispatched,false);
    assert.equal(sent.length,0);
    assert.equal((await call('/me',key)).record.quota_used,0);
    age=0;
    publish(0);
    const accepted=await call('/control/input',key,id,{kind:'key',code:67,opId:'separate-action'});
    assert.equal(accepted.status,202);
    assert.equal(sent.length,1);
    assert.equal(accepted.quota_remaining,0);
  });
}
