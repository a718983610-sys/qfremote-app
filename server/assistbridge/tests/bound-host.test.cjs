'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {KvmSession}=require('../src/kvm.js');
const {createSender,createVerifier,handleHostOp}=require('../host/qf-host-receipt.js');
const binding={account:'test',deviceId:'sensor1',session:'session1',revision:'v1'};
const key=randomBytes(32);
const action={opId:'operation-1',kind:'click',x:0.5,y:0.3};
const success={executed:true,expected:3,inserted:3};
test('only one transport and no fallback on an ambiguous send',async()=>{
  let sent=0;
  const kvm=new KvmSession({nodeid:'node//testhost123'});
  kvm.relay={sendText(){sent++;},sendBinary(){sent++;}};
  await kvm.requestHostOp(action);
  a.equal(sent,1);
});
test('unsigned request never reaches the OS',()=>{
  let calls=0;
  const out=handleHostOp({type:'qfHostOp',...action},()=>{calls++;return success;});
  a.equal(calls,0);
  a.equal(out.receipt.accepted,false);
});
test('a host error, partial insert, or delivery acknowledgement burns the id before callback',async()=>{
  for(const result of [null,{executed:true},{executed:true,inserted:1,expected:2},
    {executed:true,partial:true,expected:2,inserted:2},{ok:true,status:'SENT_ACCEPTED'}]){
    let calls=0;
    const host=createSender({key,binding,allowed:()=>true,injectInput:async()=>{
      calls++; if(!result)throw Error();return result;
    }});
    const verifier=createVerifier({key,binding,allowed:()=>true});
    const req=verifier.issue(action);
    const [one,two]=await Promise.all([host(req),host(req)]);
    a.equal(one,null);a.equal(two,null);a.equal(calls,1);
    a.equal(await host(req),null);
    a.equal(calls,1);
    a.equal(verifier.issue(action),null);
  }
});
test('host proof covers the session, exact action, counts and the single challenge',async()=>{
  const host=createSender({key,binding,allowed:()=>true,injectInput:async()=>success});
  const verify=createVerifier({key,binding,allowed:()=>true});
  const req=verify.issue(action);
  a.equal(await host({...req,action:{...action,x:0}}),null);
  const proof=await host(req);
  a.equal(verify.consume({...proof,session:'other'}),false);
  a.equal(verify.consume({...proof,inserted:2}),false);
  a.equal(verify.consume({...proof,tag:'00'.repeat(32)}),false);
  a.equal(verify.consume(proof),true);
  a.equal(verify.consume(proof),false);
});
test('revocation during signing and after signing closes the operation',async()=>{
  let valid=true;
  const allowed=()=>valid;
  const host=createSender({key,binding,allowed,injectInput:async()=>success,
    sign:async(bytes,mac)=>{const tag=mac(bytes); valid=false; return tag;}});
  const verifier=createVerifier({key,binding,allowed});
  const req=verifier.issue(action);
  a.equal(await host(req),null);
  valid=true;
  a.equal(await host(req),null);
  const other=verifier.issue({...action,opId:'operation-2'});
  const proof=await createSender({key,binding,allowed,injectInput:async()=>success})(other);
  valid=false;
  a.equal(verifier.consume(proof),false);
  valid=true;
  a.equal(verifier.consume(proof),false);
});
