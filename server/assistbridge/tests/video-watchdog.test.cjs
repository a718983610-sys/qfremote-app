'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFramePlane } = require('../src/frame-plane');
const { createFastSession } = require('../src/fast-session');
const { claimFromProState } = require('../src/fast-lane-gate');
const { KvmSession } = require('../src/kvm');

function jpeg(w,h) {
    const sof = Buffer.alloc(19);
    sof.writeUInt16BE(0xffc0,0); sof.writeUInt16BE(17,2); sof[4]=8;
    sof.writeUInt16BE(h,5); sof.writeUInt16BE(w,7); sof[9]=3;
    return Buffer.concat([Buffer.from([255,216]),sof,Buffer.from([255,217])]);
}
function tile(w,h,sourceSeq,x=0,y=0) { return {jpeg:jpeg(w,h),sourceSeq,x,y}; }

test('watchdog reports age while retaining complete pixels and accepting the next ordered delta', () => {
    let clock=100;
    const p = createFramePlane({screenW:100,screenH:100,now:()=>clock,maxAgeMs:1000});
    assert.equal(p.ingest(tile(100,100,1)).ok,true);
    clock += 1001;
    assert.equal(p.latest().ok,true);
    assert.equal(p.latest().frame.diagnostic,'FRAME_STALLED');
    assert.equal(p.latest().frame.frameFresh,false);
    assert.equal(p.ingest(tile(100,32,2)).ok,true);
    assert.equal(p.ingest(tile(100,100,3)).ok,true);
    assert.equal(p.latest().ok,true);
});
test('duplicate and missing tile sequence cannot promote an old composite', () => {
    const p = createFramePlane({screenW:100,screenH:100});
    assert.equal(p.ingest(tile(100,100,1)).ok,true);
    assert.equal(p.ingest(tile(100,32,1)).ok,false);
    assert.equal(p.ingest(tile(100,32,3)).ok,false);
    assert.equal(p.latest().ok,false);
    assert.equal(p.ingest(tile(100,100,4)).ok,true);
});
test('undersized and out-of-bounds tiles cannot be full frames', () => {
    const p = createFramePlane({screenW:100,screenH:100});
    assert.equal(p.ingest(tile(95,95,1)).ok,false);
    assert.equal(p.ingest(tile(100,100,2,1,0)).ok,false);
    assert.equal(p.latest().ok,false);
});
test('resolution change invalidates old sequence history', () => {
    const p = createFramePlane({screenW:100,screenH:100});
    const a=p.ingest(tile(100,100,1));
    p.setScreen(200,200);
    assert.equal(p.bySeq(a.frame.seq).ok,false);
});
test('keyframe request does not let a delta refresh an old base', () => {
    const p = createFramePlane({screenW:100,screenH:100});
    p.ingest(tile(100,100,1));
    p.requestKeyframe();
    assert.equal(p.ingest(tile(100,32,2)).ok,false);
    assert.equal(p.latest().ok,false);
});
test('expiring entitlement releases held input on next frame without another client request', async () => {
    let clock=100;
    const sent=[];
    const p=createFastSession({claim:claimFromProState({proUntil:200},clock),now:()=>clock,
        sendInput:o=>sent.push(o.kind),hostReceipt:o=>({host:true,accepted:true,opId:o.opId,status:'executed'})});
    p.open(); const frames=[]; p.subscribe(f=>frames.push(f));
    await p.runOp({opId:'one',kind:'key-down',code:65});
    clock=201;
    p.pushFrame({seq:1,complete:true});
    assert.equal(frames.length,0);
    assert.equal(p.held.size(),0);
    assert.deepEqual(sent,['key-down','key-up']);
});
test('user takeover blocks all remote input and releases held keys', async () => {
    const p=createFastSession({claim:claimFromProState({permanent:true},Date.now()),hostReceipt:o=>({host:true,accepted:true,opId:o.opId,status:'executed'})});
    p.open(); await p.runOp({opId:'down',kind:'key-down',code:65});
    p.userTakeover();
    assert.equal(p.held.size(),0);
    assert.equal((await p.runOp({opId:'click',kind:'click'},false)).code,'USER_TAKEOVER');
});
test('operation ID cannot execute twice', async () => {
    let sends=0;
    const p=createFastSession({claim:claimFromProState({permanent:true},Date.now()),sendInput:()=>sends++,
        hostReceipt:o=>({host:true,accepted:true,opId:o.opId,status:'executed'})});
    p.open(); await p.runOp({opId:'same',kind:'click'});
    assert.equal((await p.runOp({opId:'same',kind:'click'})).ok,false);
    assert.equal(sends,1);
});
test('host operation is sent on exactly one transport', () => {
    const k=new KvmSession({nodeid:'node//TESTNODE12345678'});
    let count=0;
    k.relay={sendText:()=>{count++},sendBinary:()=>{count++}};
    k.requestHostOp({opId:'x',kind:'click'});
    assert.equal(count,1);
});

test('bridge rejects fast input when numbered host transport is unavailable, without legacy injection', async () => {
    const {Bridge}=require('../src/bridge');
    const b=Object.create(Bridge.prototype);
    let legacy=0;
    b.session={inputEpoch:1,kvm:{input:{click:()=>{legacy++;}}}};
    b._inputGateCheck=()=>({ok:true});
    b._finishHostReceipt=()=>{};
    b._markHostOpSent=()=>{};
    const result=await b.fastSendInput({opId:'x',kind:'click',x:1,y:2,tier:'fast'});
    assert.equal(result.ok,false);
    assert.equal(legacy,0);
});
test('bridge sends only the numbered host operation, not a second legacy click', async () => {
    const {Bridge}=require('../src/bridge');
    const b=Object.create(Bridge.prototype);
    let legacy=0, numbered=0;
    b.session={inputEpoch:1,kvm:{input:{click:()=>{legacy++;}},requestHostOp:()=>{numbered++;return true;}}};
    b._inputGateCheck=()=>({ok:true});
    b._finishHostReceipt=()=>{};
    b._markHostOpSent=()=>{};
    const result=await b.fastSendInput({opId:'x',kind:'click',x:1,y:2,tier:'fast'});
    assert.equal(result.transport,'SENT_UNCONFIRMED');
    assert.deepEqual([legacy,numbered],[0,1]);
});

test('ordinary snapshot never labels a cached full JPEG current after a changed delta', () => {
    const k=new KvmSession({nodeid:'node//TESTNODE12345678'});
    k.screenW=100;k.screenH=100;
    function feed(w,h,x,y) {
        const data=jpeg(w,h), buf=Buffer.alloc(8+data.length);
        buf.writeUInt16BE(3,0);buf.writeUInt16BE(buf.length,2);buf.writeUInt16BE(x,4);buf.writeUInt16BE(y,6);data.copy(buf,8);
        k._feedBinary(buf);
    }
    feed(100,100,0,0);
    assert.equal(k.snapshot({quietMs:0}).frameComplete,true);
    feed(32,32,10,10);
    assert.equal(k.snapshot({quietMs:0}).frameComplete,false);
    assert.equal(k.snapshot({quietMs:0}).frameFresh,false);
    feed(100,100,0,0);
    assert.equal(k.snapshot({quietMs:0}).frameComplete,true);
});

test('a batch must not interleave with another request while waiting for host receipt', async () => {
    let finish; const sent=[];
    const p=createFastSession({claim:claimFromProState({permanent:true},Date.now()),sendInput:o=>sent.push(o.opId),
        hostReceipt:o=>o.opId==='a'?new Promise(r=>{finish=r}):{host:true,accepted:true,opId:o.opId,status:'executed'}});
    p.open();
    const batch=p.batch([{opId:'a',kind:'click'},{opId:'b',kind:'click'}]);
    // 2026-12-26: a concurrent request is queued instead of answered with
    // 409 INPUT_BUSY; it must still never interleave inside the running batch.
    const concurrent=p.runOp({opId:'outside',kind:'click'});
    await new Promise((resolve)=>setImmediate(resolve));
    assert.deepEqual(sent,['a']);
    finish({host:true,accepted:true,opId:'a',status:'executed'});
    assert.equal((await batch).ok,true);
    const queued=await concurrent;
    assert.equal(queued.ok,true);
    assert.deepEqual(sent,['a','b','outside']);
});

test('a numbered host receipt must explicitly identify the host', () => {
    const {Bridge}=require('../src/bridge');
    const b=Object.create(Bridge.prototype);
    b._hostReceipts=new Map(); b._earlyReceipts=new Map();
    const result=b.noteHostReceipt({qfHostReceipt:true,opId:'x',status:'executed',accepted:true});
    assert.equal(result.ok,false);
});
test('watchdog detects missing initial frame and requests keyframe recovery', () => {
    let clock=100;
    const p=createFramePlane({screenW:100,screenH:100,now:()=>clock,maxAgeMs:1000});
    clock+=1001;
    assert.equal(p.watchdog(),'FRAME_STALLED');
    assert.equal(p.latest().ok,false);
    assert.equal(p.ingest(tile(100,100,1)).ok,true);
});
test('signed authority rejects wrong tuples and tampering while observation age remains diagnostic', () => {
    const {encodeFastAuthority,checkFastAuthority}=require('../src/fast-lane-gate');
    const secret='fixture-secret-not-production';
    const row={account:'acct',deviceId:'device',keyId:'key',nodeId:'node//TESTNODE12345678',tokenId:'tok'};
    const encoded=encodeFastAuthority([row],secret,100);
    assert.equal(checkFastAuthority(encoded,secret,row,101),true);
    assert.equal(checkFastAuthority(encoded,secret,{...row,keyId:'other'},101),false);
    assert.equal(checkFastAuthority(encoded,secret,row,1101),true);
    assert.equal(checkFastAuthority(encoded+'x',secret,row,101),false);
    assert.equal(checkFastAuthority(encodeFastAuthority([],secret,200),secret,row,201),false);
});

test('batch timeout after first receipt does not report success or execute second action', async () => {
    const sent=[];
    const p=createFastSession({claim:claimFromProState({permanent:true},Date.now()),sendInput:o=>sent.push(o.opId),
        hostReceipt:o=>new Promise(r=>setTimeout(()=>r({host:true,accepted:true,opId:o.opId,status:'executed'}),20))});
    p.open();
    const result=await p.batch([{opId:'a',kind:'click'}],{timeoutMs:5});
    assert.equal(result.ok,false);
    assert.equal(result.code,'TIMEOUT');
    assert.deepEqual(sent,['a']);
});

test('disconnect releases a held pointer button as well as keys', async () => {
    const sent=[];
    const p=createFastSession({claim:claimFromProState({permanent:true},Date.now()),sendInput:o=>sent.push(o),
        hostReceipt:o=>({host:true,accepted:true,opId:o.opId,status:'executed'})});
    p.open();
    await p.runOp({opId:'down',kind:'down',x:10,y:20,screenW:100,screenH:100});
    p.disconnect();
    assert.equal(sent.at(-1).kind,'up');
    assert.equal(sent.at(-1).x,10);
});

test('client supplied display cannot expand trusted screen bounds',()=>{
    const {mapPointer}=require('../src/frame-assembler');
    assert.equal(mapPointer({x:1,y:1,space:'screen',screenW:100,screenH:100,display:{x:900,y:0,w:100,h:100}}).ok,false);
});
