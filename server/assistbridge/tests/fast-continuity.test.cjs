'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { setTimeout: delay, setImmediate: turn } = require('node:timers/promises');
const { KvmSession } = require('../src/kvm');
const { createFastSession, judgeReceipt } = require('../src/fast-session');
const { ensurePlane, handleAiSession, reviewFastAuthority } = require('../src/ai-fast-routes');
const { claimFromProState, mintTicket } = require('../src/fast-lane-gate');

const SECRET = 'continuity-local-fixture-secret';
const identity = { account:'acct', deviceId:'dev', keyId:'key' };
const ok = (op) => ({ host:true, accepted:true, status:'executed', opId:op.opId });
const click = (opId) => ({ opId, kind:'click', x:1, y:1, screenW:128, screenH:128 });

function feed(kvm, h=128, y=0) {
    const sof = Buffer.alloc(19);
    sof.writeUInt16BE(0xffc0,0); sof.writeUInt16BE(17,2); sof[4]=8;
    sof.writeUInt16BE(h,5); sof.writeUInt16BE(128,7); sof[9]=3;
    const jpeg = Buffer.concat([Buffer.from([255,216]),sof,Buffer.from([255,217])]);
    const frame = Buffer.alloc(8+jpeg.length);
    frame.writeUInt16BE(3,0); frame.writeUInt16BE(frame.length,2); frame.writeUInt16BE(y,6);
    jpeg.copy(frame,8);
    kvm._feedBinary(frame);
}

function fixture(t, plan = { permanent:true }) {
    const kvm = new KvmSession({ nodeid:'node//FIXTURE0000000000' });
    kvm.screenW = kvm.screenH = 128;
    kvm.setSessionGeneration(1);
    const sess = { id:'session', tokenId:'tok', state:'live', nodeId:'node', generation:1, kvm };
    const claim = claimFromProState(plan, Date.now(), { ...identity, ttlMs:120000 });
    const token = mintTicket(claim,SECRET);
    const refreshes = [];
    const touches = [];
    const bridge = {
        cfg:{ entitlementSecret:SECRET, fastBackpressureResetMs:50 },
        session:sess,
        tokens:{ findById:() => ({ boundNodeId:'node' }) },
        fastAuthority:(binding) => binding.keyId === 'key' && binding.account === 'acct' && binding.deviceId === 'dev',
        hostReceiptFor:ok,
        fastSendInput:() => ({ ok:true }),
        _touch:(s,kind) => touches.push([s,kind]),
        _requestSharedRefresh:(_s,reason) => refreshes.push(reason),
        _auth:() => ({ ok:true, rec:{ id:'tok' } }),
        _getSession:() => sess,
        _json:(res,status,body) => Object.assign(res,{ status, body }),
        _readBody:async (req) => req.body,
    };
    t.after(() => {
        if (sess.fastStreamEnd) sess.fastStreamEnd('USER_DISCONNECT');
        clearInterval(sess.fastAuthorityTimer);
    });
    const request = async (method, route, body={}, ticket=token, block=false, refs=false) => {
        const req=Object.assign(new EventEmitter(),{ method, headers:{ 'x-qfr-entitlement':ticket }, body });
        if (refs) req.headers['x-qfr-frame-format']='rect-refs-v1';
        const res=Object.assign(new EventEmitter(),{ lines:[], block, ended:false });
        res.writeHead = (status,headers) => { res.status=status; res.headers=headers; };
        res.write = (line) => { res.lines.push(JSON.parse(line)); return !res.block; };
        res.end = () => { res.ended=true; };
        res.destroy = () => { res.destroyed=true; res.emit('destroyed'); };
        await handleAiSession(bridge,req,res,sess.id,new URL('http://local/session/session/fast/'+route));
        return res;
    };
    return { sess, bridge, kvm, request, token, claim, refreshes, touches,
        open: (ticket=token) => request('POST','open',{ channel:'video' },ticket) };
}

test('first subscription reuses the precise KVM baseline once, without an extra refresh', async (t) => {
    const { kvm, sess, open, request, refreshes } = fixture(t);
    feed(kvm);
    const arrivedAt=kvm.lastTileAt;
    assert.equal((await open()).status,200);
    const stream=await request('GET','stream');
    assert.equal(stream.lines.length,1);
    assert.equal(stream.lines[0].frame.at,arrivedAt);
    assert.deepEqual(refreshes,[]);
    feed(kvm,32,32);
    assert.equal(stream.lines.length,2);
    assert.equal(stream.lines[1].frame.gap,false);
    assert.equal(stream.lines[1].frame.rects.length,2);
    assert.equal(stream.headers['X-QFR-Frame-Format'],undefined);
    assert.ok(stream.lines[1].frame.rects.every(r=>typeof r.jpegBase64==='string'));
    assert.equal(ensurePlane(sess).latest().frame.seq,2);
});

test('structural gaps and cross-generation snapshots cannot seed; age and health are diagnostics', (t) => {
    for (const reason of ['dirty','stale','degraded','wrong-generation']) {
        const { kvm, sess }=fixture(t);
        feed(kvm);
        if (reason==='dirty') feed(kvm,32,64);
        if (reason==='stale') kvm._lastFullFrameMono -= 6000;
        if (reason==='degraded') kvm.consecutiveRefreshFailures=1;
        if (reason==='wrong-generation') sess.generation=2;
        assert.equal(ensurePlane(sess).latest().ok,reason==='stale'||reason==='degraded',reason);
    }
});

test('500ms refresh retry preserves a partially assembled first image', async (t) => {
    const { kvm, bridge, open, request }=fixture(t);
    let retry;
    const retried=new Promise((resolve) => { retry=resolve; });
    bridge._requestSharedRefresh=(_s,reason) => { if (reason==='fast-first-frame') retry(); };
    await open();
    const stream=await request('GET','stream');
    feed(kvm,64,0);
    let timeout;
    const expired = new Promise((_,reject) => { timeout=setTimeout(()=>reject(new Error('missing refresh retry')),2500); });
    try { await Promise.race([retried, expired]); }
    finally { clearTimeout(timeout); }
    feed(kvm,64,64);
    assert.equal(stream.lines.filter(line=>line.type==='frame').length,1);
    assert.equal(stream.lines.at(-1).frame.rects.length,2);
});

test('state writes have the frame backpressure deadline and old drains cannot unblock a replacement stream', async (t) => {
    const { sess, request, open, token, kvm }=fixture(t);
    await open();
    const stream=await request('GET','stream',{},token,true);
    sess.framePlane.requestKeyframe();
    const limit = new AbortController();
    const timeout=setTimeout(()=>limit.abort(),2500);
    try { await once(stream,'destroyed',{ signal:limit.signal }); }
    finally { clearTimeout(timeout); }
    assert.equal(stream.lines[0].type,'state');
    assert.equal(stream.listenerCount('drain'),0);
    assert.equal(sess.fastLaneResumable,true);
    const next=await request('GET','stream',{},token,true);
    feed(kvm);
    assert.equal(sess.fastStreamBlocked,true);
    stream.emit('drain');
    assert.equal(sess.fastStreamBlocked,true);
    next.block=false;
    next.emit('drain');
    assert.equal(sess.fastStreamBlocked,false);
    assert.equal(next.lines.length,1);
});

test('real admission-ticket expiry on a pinned lane keeps exact live authority, but never admits a new lane', async (t) => {
    let clock = Date.now();
    t.mock.method(Date, 'now', () => clock);
    const { bridge, sess, open, request, claim, touches } = fixture(t);
    const other=fixture(t);
    const limited=fixture(t,{ proUntil:clock+120000 });
    assert.equal((await open()).status,200);
    await limited.open();
    clock += 120001;
    reviewFastAuthority(bridge,sess);
    assert.equal(sess.fastOpened,true);
    assert.equal((await request('POST','input',click('first'))).status,200);
    assert.equal((await request('POST','batch',{ actions:[click('two'),click('three')] })).status,200);
    assert.equal(touches.length,3);
    assert.ok(touches.every(([session,kind])=>session===sess && kind==='effective-input'));
    assert.equal((await other.open()).status,403);
    const changed=mintTicket({ ...claim, keyId:'other' },SECRET);
    assert.equal((await request('POST','input',click('four'),changed)).status,403);
    assert.equal(sess.fastOpened,true);
    reviewFastAuthority(limited.bridge,limited.sess);
    assert.equal(limited.sess.fastOpened,false,'actual Pro expiry ends access');
    await request('POST','close');
    assert.equal(sess.fastOpened,false);
    assert.equal((await request('POST','input',click('five'))).status,403);
    assert.equal((await open()).status,403);
    assert.equal(touches.length,3);
});

test('revocation still ends a previously opened lane after its own ticket expired', async (t) => {
    let clock = Date.now();
    t.mock.method(Date, 'now', () => clock);
    const { bridge, sess, open, request, touches }=fixture(t);
    await open();
    clock+=120001;
    bridge.fastAuthority=()=>false;
    reviewFastAuthority(bridge,sess);
    assert.equal(sess.fastOpened,false);
    assert.equal((await request('POST','input',click('no'))).status,403);
    assert.equal(touches.length,0);
});

test('failed transport, synthetic rejection and mismatched opId are never a host ACK or effective input', async (t) => {
    const { bridge, open, request, touches }=fixture(t);
    await open();
    for (const [i, outcome] of [false,{ ok:false }].entries()) {
        bridge.fastSendInput=()=>outcome;
        const result=await request('POST','input',click('fail'+i));
        assert.equal(result.status,409);
        assert.equal(result.body.hostAck,false);
    }
    assert.equal(touches.length,0);
    assert.equal(judgeReceipt({ host:false, local:true, opId:'op', status:'rejected' },'op').hostAck,false);
    assert.equal(judgeReceipt({ host:true, opId:'other', status:'rejected' },'op').hostAck,false);
    assert.equal(judgeReceipt({ host:true, opId:'op', status:'rejected' },'op').hostAck,true);
});

test('queued stale clicks, aborted requests and batches past their original timeout never reach the host', async () => {
    const sent=[];
    let finish;
    const session=createFastSession({ claim:claimFromProState({ permanent:true },Date.now()), queueWaitMs:5,
        sendInput:op=>sent.push(op.opId), hostReceipt:op=>new Promise(resolve=>{ finish=()=>resolve(ok(op)); }) });
    session.open();
    const first=session.runOp(click('a'));
    const stale=session.runOp(click('b'));
    const controller=new AbortController();
    const aborted=session.runOp(click('c'),false,{ signal:controller.signal });
    const batch=session.batch([click('d')],{ timeoutMs:5 });
    controller.abort();
    await delay(15);
    finish();
    assert.equal((await first).ok,true);
    assert.equal((await stale).code,'EXPIRED_ACTION');
    assert.equal((await aborted).code,'CANCELLED');
    assert.equal((await batch).code,'TIMEOUT');
    assert.deepEqual(sent,['a']);
});

test('disconnect then immediate reopen cannot replay queued work or accept prior-generation results', async () => {
    const sent=[];
    let finish;
    const session=createFastSession({ claim:claimFromProState({ permanent:true },Date.now()),
        sendInput:op=>sent.push(op.opId), hostReceipt:op=>new Promise(resolve=>{ finish=()=>resolve(ok(op)); }) });
    session.open();
    const first=session.runOp(click('a'));
    const next=session.runOp(click('b'));
    await turn();
    session.disconnect();
    session.open();
    finish();
    assert.equal((await first).ok,false);
    assert.equal((await next).code,'USER_DISCONNECT');
    assert.deepEqual(sent,['a']);
});

test('opt-in input and batch responses retain receipt and frame sequence without duplicate image bytes', async t => {
    const { kvm, request, open }=fixture(t);
    feed(kvm);
    await open();
    const full=await request('POST','input',click('full'));
    assert.equal(full.body.frame.rects.length,1);
    const small=await request('POST','input',{ ...click('small'), includeFrame:false });
    assert.equal(small.body.frame.seq,full.body.frame.seq);
    assert.equal(small.body.hostReceipt,true);
    const batch=await request('POST','batch',{ actions:[click('first'),click('second')], includeFrame:false });
    assert.equal(batch.body.hostReceipt,true);
    assert.equal(batch.body.actions.length,2);
    for (const result of [small.body,batch.body,...batch.body.actions]) {
        assert.equal(result.frame.seq,full.body.frame.seq);
        assert.equal(result.frame.metadataOnly,true);
        assert.equal('jpeg' in result.frame,false);
        assert.equal('rects' in result.frame,false);
    }
    const metrics=await request('GET','metrics');
    assert.equal(metrics.body.input.queueMs.samples,2);
});

test('cmd7 invalidates a seeded picture before any replacement tile arrives', t => {
    const {bridge,sess,kvm}=fixture(t);
    feed(kvm);
    const plane=ensurePlane(sess,bridge);
    const first=plane.latest();
    assert.equal(first.ok,true);
    kvm.initSent=true;
    kvm._feedBinary(Buffer.from([0,7,0,8,0,128,0,224]));
    assert.equal(plane.latest().ok,false);
    assert.equal(plane.bySeq(first.frame.seq).ok,false);
    assert.deepEqual(plane.screen(),{w:128,h:224});
});

test('expired open retry is refused but does not evict the authorized stream', async t => {
    let clock=Date.now();
    t.mock.method(Date,'now',()=>clock);
    const {sess,open,request}=fixture(t);
    await open();
    clock+=120001;
    assert.equal((await open()).status,403);
    assert.equal(sess.fastOpened,true);
    assert.equal((await request('POST','input',click('still-live'))).status,200);
});

test('uncertain press is released once, a known unsent press is never released', async () => {
    const releases=[];
    const session=createFastSession({claim:claimFromProState({permanent:true},Date.now()),
        sendInput:op=>({ok:false,reason:'send-failed',uncertain:op.opId!=='not-sent'}),
        hostReceipt:()=>null,releaseInput:op=>releases.push(op)});
    session.open();
    for(const op of [{opId:'a',kind:'key-down',code:65},{opId:'not-sent',kind:'key-down',code:66},
        {...click('b'),kind:'down'}]) {
        assert.equal((await session.runOp(op)).hostAck,false);
    }
    session.disconnect();
    assert.deepEqual(releases.map(op=>[op.kind,op.code]),[['key-up',65],['up',undefined]]);
});

test('an expired release batch cleans up held inputs without sending its other actions', async () => {
    const releases=[], sent=[];
    const session=createFastSession({claim:claimFromProState({permanent:true},Date.now()),
        sendInput:op=>sent.push(op.opId),hostReceipt:ok,releaseInput:op=>releases.push(op.kind)});
    session.open();
    await session.runOp({opId:'key',kind:'key-down',code:65});
    await session.runOp({...click('mouse'),kind:'down'});
    const result=await session.batch([click('discard'),{opId:'key-up',kind:'key-up',code:65},
        {...click('mouse-up'),kind:'up'}],{signal:AbortSignal.abort()});
    assert.equal(result.code,'CANCELLED');
    session.disconnect();
    assert.deepEqual(releases,['key-up','up']);
    assert.deepEqual(sent,['key','mouse']);
});

test('opt-in references use only the last accepted write, never skipped intervals or a previous stream',async t=>{
    const {sess,request,open,token,kvm}=fixture(t);
    feed(kvm);
    await open();
    const first=await request('GET','stream',{},token,true,true);
    assert.equal(first.headers['X-QFR-Frame-Format'],'rect-refs-v1');
    assert.equal(first.lines[0].baseSeq,undefined);
    feed(kvm,32,32);feed(kvm,32,64);
    assert.equal(first.lines.length,1);
    first.block=false;
    first.emit('drain');
    const current=first.lines.at(-1);
    assert.equal(current.baseSeq,first.lines[0].frame.seq);
    assert.ok(current.frame.seq>current.baseSeq+1);
    assert.equal(current.frame.rects[0],0);
    assert.equal(current.frame.rects.length,3);
    assert.ok(current.frame.rects.slice(1).every(r=>typeof r.jpegBase64==='string'));
    sess.fastStreamEnd('WRITE_FAILED');
    const next=await request('GET','stream',{},token,false,true);
    assert.equal(next.status,200);
    assert.equal(next.lines.length,0,'reconnecting requires a new KVM baseline');
    feed(kvm);
    assert.equal(next.lines.length,1);
    assert.equal(next.lines[0].baseSeq,undefined);
    assert.ok(next.lines[0].frame.rects.every(r=>typeof r.jpegBase64==='string'));
    feed(kvm,32,96);
    assert.equal(next.lines.at(-1).baseSeq,next.lines[0].frame.seq);
    feed(kvm);
    assert.equal(next.lines.at(-1).baseSeq,undefined);
    assert.equal(typeof next.lines.at(-1).frame.rects[0].jpegBase64,'string');
});

test('fast close is final even if the client closed the stream socket first', async (t) => {
    const {sess,open,request,touches}=fixture(t);
    await open();
    await request('GET','stream');
    sess.fastStreamEnd('CLIENT_CLOSE');
    assert.equal(sess.fastLaneResumable,true);
    const closed=await request('POST','close');
    assert.equal(closed.status,200);
    assert.equal(sess.fastLaneResumable,false);
    assert.equal((await request('POST','input',click('after-stop'))).status,409);
    assert.equal(touches.length,0);
});

test('fast close while the publisher is unavailable cancels its pending retry', async (t) => {
    const {sess,bridge,open,request,touches}=fixture(t);
    await open();
    const authority=bridge.fastAuthority;
    bridge.fastAuthority=()=>{throw Error('publisher unavailable');};
    bridge.cfg.fastAuthorityGraceMs=0;
    sess.fastAuthorityGoodMono=null;
    reviewFastAuthority(bridge,sess);
    assert.ok(sess.fastAuthorityRetry);
    assert.equal((await request('POST','close')).status,200);
    bridge.fastAuthority=authority;
    assert.equal((await request('POST','input',click('after-close'))).status,409);
    assert.equal(touches.length,0);
});

test('an app switch must not release a deliberate input pause', async (t) => {
    const {sess,open,request,touches}=fixture(t);
    await open();
    await request('GET','stream');
    assert.equal((await request('POST','pause')).body.paused,true);
    sess.fastStreamEnd('CLIENT_CLOSE');
    const blocked=await request('POST','input',click('after-pause'));
    assert.equal(blocked.body.code,'USER_TAKEOVER');
    assert.equal(touches.length,0);
});
