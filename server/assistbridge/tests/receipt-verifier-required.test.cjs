'use strict';
const {test}=require('node:test');const assert=require('node:assert/strict');const crypto=require('node:crypto');
const {Bridge}=require('../src/bridge');
function bridge(verifyHostReceipt){return Object.assign(Object.create(Bridge.prototype),{
 _hostSent:new Set(),_hostReceipts:new Map(),_hostReceiptDeadlineMs:20,verifyHostReceipt,
 session:{id:'fixture-proof-session',generation:2,nodeId:'node//PROOF-FIXTURE'},
});}
const body={qfHostReceipt:true,opId:'op',status:'executed',host:true,accepted:true};
test('an unsigned host claim is not independent execution evidence and never changes a missing receipt to executed',async()=>{
 const b=bridge(),pending=b.hostReceiptFor({...body,tier:'fast'});b._markHostOpSent(body.opId);
 assert.equal(b.noteHostReceipt(body).ok,false,'host:true and an opId are not signature verification');
 assert.equal((await pending).status,'timeout');
});
test('the approved verifier must attest exact session, generation, device, sequence and execution time',async()=>{
 const key=crypto.randomBytes(32),sign=value=>crypto.createHmac('sha256',key).update(JSON.stringify(value)).digest('hex');
 const verifyHostReceipt=(raw,expected)=>{
  const {proof,signature}=typeof raw==='string'?JSON.parse(raw):raw;
  if(!proof||typeof signature!=='string'||signature!==sign(proof))return null;
  return {verified:true,...proof};
 };
 const b=bridge(verifyHostReceipt),pending=b.hostReceiptFor({...body,tier:'fast'});
 const execution={sessionId:b.session.id,generation:2,nodeId:b.session.nodeId,sequence:1};b._markHostOpSent(body.opId,execution);
 const proof={...execution,opId:'op',status:'executed',accepted:true,executedAtMs:Date.now(),resultCode:'OS_INSERTED'};
 const wrong={...proof,sessionId:'another-session'};
 assert.equal(b.noteHostReceipt({...body,proof:wrong,signature:sign(wrong)}).ok,false);
 assert.equal(b.noteHostReceipt({...body,proof,signature:sign(proof)}).ok,true);
 assert.equal((await pending).status,'executed');assert.equal(b.noteHostReceipt({...body,proof,signature:sign(proof)}).ok,false);
});
