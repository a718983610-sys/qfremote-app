'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { KvmSession } = require('../src/kvm');
const { createFastSession } = require('../src/fast-session');
const { fixture, NODE, tile, accepted } = require('./control-fixture.cjs');

test('eight synchronous HTTP inputs on a static desktop need no visual feedback or leaked timers', async t => {
    const { s, k, request } = await fixture(t);
    // Prequalify telemetry here to isolate wait overhead on either version.
    s.transportHealth = 'HEALTHY';
    k._lastTileMono -= 2000;
    const actions = [
        ['mouse', { x: 10, y: 10 }], ['key', { vk: 65 }],
        ['drag', { from: { x: 10, y: 10 }, to: { x: 12, y: 16 } }],
        ['batch', { actions: [{ kind: 'tap', vk: 66 }] }],
    ];
    const started = performance.now();
    for (const [name, body] of actions.concat(actions)) {
        const r = await request(name, body);
        assert.equal(r.code, 200, JSON.stringify(r.body));
        assert.equal(r.body.outcome, 'SENT_UNCONFIRMED');
        assert.equal(r.body.changed, false);
    }
    const elapsed = performance.now() - started;
    t.diagnostic('8 route calls, synthetic socket, no visual feedback: ' + elapsed.toFixed(1) + ' ms');
    assert.ok(elapsed < 800);
    assert.equal(k.changeWaiters.length, 0);
    const observed = await request('key', { vk: 65, waitMs: 15 });
    assert.equal(observed.body.changed, false);
    assert.equal(k.changeWaiters.length, 0);
});

test('open reuses only the fresh same-session full frame and telemetry remains truthful', async t => {
    const { b, s, k, writes, opened, request } = await fixture(t);
    assert.equal(opened.transportHealth, 'UNKNOWN');
    assert.equal(opened.inputAvailable, true);
    assert.equal(opened.frameComplete, true);
    assert.equal(k.rttQualification, 'UNVERIFIED');
    assert.equal(writes.length, 0);
    const frame = await request('snapshot');
    assert.equal(frame.code, 200);
    assert.deepEqual(frame.body, tile().subarray(8));
    assert.equal(writes.length, 0);
    k._feedBinary(tile(32));
    assert.equal(k.snapshot({ quietMs: 0 }).frameComplete, false);
    await k.settleInitialFrame({ acceptInitialKeyframe: true, initialQuietMs: 0, settleQuietMs: 0 });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].readUInt16BE(0), 6);
    assert.equal(b._inputGateCheck(s, s.inputEpoch, k).ok, true);
});

test('unverified RTT and a stale desktop do not kill authenticated input or lease renewal', async t => {
    const { b, s, k, request } = await fixture(t);
    k.rttMisses = 4;
    k._lastFullFrameMono -= 40000;
    k.consecutiveRefreshFailures = 2;
    const health = b._unifiedHealthAdapter(s);
    assert.equal(health.transportHealth, 'SUSPECT');
    assert.equal(health.desktopHealth, 'DEGRADED');
    assert.equal(health.closeRequired, false);
    assert.equal(health.inputAvailable, true);
    const lease = await request('lease', { reason: 'diagnostics', taskId: 'fixture' });
    assert.equal(lease.code, 200);
    const gate = () => b._inputGateCheck(s, s.inputEpoch, k);
    assert.equal(gate().ok, true);
    b.cfg.strictInputHealth = true;
    assert.equal(gate().ok, true, 'legacy health config does not restore a system veto');
    b.cfg.strictInputHealth = false;
    k.inputLocked = true;
    assert.equal(gate().reason, 'input-locked');
    k.inputLocked = false;
    k.ctrl.socket.destroyed = true;
    assert.equal(gate().ok, false);
    k.ctrl.socket.destroyed = false;
    k.ctrlClosed = true;
    assert.equal(gate().ok, false);
    k.ctrlClosed = false;
    s.lease.expiresAtMono = 1;
    assert.equal(gate().ok, false);
    assert.equal((await request('lease', { reason: 'diagnostics', taskId: 'fixture' })).code, 409);
    s.lease = null;
    b.tokens.revoke(s.tokenId);
    assert.equal(gate().reason, 'authorization-failed');
    b._tick();
    assert.equal(b.session, null);
});

test('snapshot input touches idle only after a successful write, sends key-up and never replays', async t => {
    const { b, s, k, writes } = await fixture(t);
    const action = kind => b.fastSendInput({ tier: 'snapshot', opId: 'test-' + kind, kind, code: 65, x: 3, y: 4 });
    s.lastEffectiveActivityMono -= 30000;
    const then = s.lastEffectiveActivityMono;
    const move = await action('move');
    assert.equal(move.status, 'SENT_UNCONFIRMED');
    assert.equal(writes.length, 1);
    assert.equal(k.input.pendingMove, null);
    assert.ok(s.lastEffectiveActivityMono > then);
    const key = await action('key');
    assert.equal(key.status, 'SENT_UNCONFIRMED');
    assert.deepEqual(writes.slice(1).map(buf => Array.from(buf.subarray(4))), [[0,65],[1,65]]);
    s.lastEffectiveActivityMono -= 30000;
    const last = s.lastEffectiveActivityMono;
    let attempts = 0;
    k.relay.sendBinary = () => { attempts++; return { status: 'BACKPRESSURED' }; };
    const failed = await action('click');
    assert.equal(failed.ok, false);
    assert.equal(failed.uncertain, true);
    assert.equal(attempts, 1);
    assert.equal(s.lastEffectiveActivityMono, last);
    k.input.beforeFlush = () => false;
    assert.equal((await action('move')).ok, false);
    assert.equal(attempts, 1);
    assert.equal(s.lastEffectiveActivityMono, last);
});

test('a same-session key shares the fast queue and explicit takeover still cancels input', async t => {
    const { s, request, writes } = await fixture(t);
    const fast = createFastSession({ tier: 'snapshot' });
    fast.open();
    s.fastSession = fast;
    s.fastOpened = true;
    let release;
    const barrier = fast.runCompanion(() => new Promise(resolve => { release = resolve; }));
    const queued = request('key', { vk: 67 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes.length, 0);
    release();
    await barrier;
    assert.equal((await queued).code, 200);
    assert.equal((await request('key', { vk: 68 })).code, 200);
    fast.userTakeover();
    assert.equal((await request('key', { vk: 69 })).code, 409);
    assert.equal(writes.length, 4);
});

test('video rate changes serialize, coalesce, reset to ordinary, and do not claim host FPS', async () => {
    const k = new KvmSession({ nodeid: NODE });
    const intervals = [];
    let finish;
    k.paired = true;
    k.relay = { sendBinary(buf) {
        assert.equal(buf.readUInt16BE(0), 5);
        intervals.push(buf.readUInt16BE(8));
        return new Promise(resolve => { finish = resolve; });
    } };
    const high = k.setVideoRate(60);
    const medium = k.setVideoRate(30);
    const normal = k.setVideoRate(10);
    assert.equal((await medium).status, 'SUPERSEDED');
    assert.deepEqual(intervals, [17]);
    finish(accepted());
    assert.deepEqual(await high, { ok: true, targetFps: 60, intervalMs: 17, status: 'SENT_ACCEPTED' });
    assert.deepEqual(intervals, [17,100]);
    finish(accepted());
    assert.equal((await normal).ok, true);
    assert.equal((await k.setVideoRate(10)).status, 'UNCHANGED');
    assert.equal((await k.setVideoRate(61)).ok, false);
    const final = k.setVideoRate(60);
    k.closed = true;
    finish(accepted());
    assert.equal((await final).ok, false);
});

test('HTTP /ai/op returns 202 for legacy transport acceptance and never reports a fabricated ACK', async t=>{
    const {request,b,writes}=await fixture(t);
    const before=writes.length;
    const body={opId:'legacy-test',kind:'key',code:66};
    const sent=await request('ai/op',body);
    assert.equal(sent.code,202,JSON.stringify(sent.body));
    assert.equal(sent.body.hostReceipt,false);
    assert.equal(sent.body.hostAck,false);
    assert.equal(sent.body.code,'SENT_UNCONFIRMED');
    assert.equal(b._hostReceipts.size,0);
    assert.equal((await request('ai/op',body)).code,409);
    assert.equal(writes.length,before+2);
});

async function proFixture(t) {
    const {request,b,s,k}=await fixture(t);
    const {claimFromProState,mintTicket}=require('../src/fast-lane-gate');
    b.cfg.entitlementSecret='local-pro-receipt-fixture';
    b.fastAuthority=()=>true;
    const claim=claimFromProState({permanent:true},Date.now(),{account:'qa',deviceId:'device',keyId:'receipt-only'});
    const headers={'x-qfr-entitlement':mintTicket(claim,b.cfg.entitlementSecret)};
    const open=await request('fast/open',{channel:'video'},headers);
    assert.equal(open.code,200,JSON.stringify(open.body));
    const sent=[];
    k.relay.sendText=async raw=>{ sent.push(JSON.parse(raw)); return accepted(); };
    const send=(opId,kind='key')=>request('fast/input',{opId,kind,code:65},{...headers,prefer:'respond-async'});
    const receipt=opId=>request('fast/receipt?opId='+opId,undefined,headers);
    const sign=require('./simulated-receipt-verifier.cjs').installSimulatedReceiptVerifier(b);
    const ack=(n,status='executed')=>b.noteHostReceipt(sign({opId:sent[n].opId,status,qfHostReceipt:true,host:true,accepted:status==='executed'}));
    return {request,b,s,k,headers,sent,send,receipt,ack};
}

test('Pro asynchronous HTTP writes stay ordered, ACKs may arrive in reverse and never replay',async t=>{
    const {b,send,sent,ack,receipt}=await proFixture(t);
    const inputs=await Promise.all([send('d','key-down'),send('u','key-up')]);
    assert.deepEqual(inputs.map(r=>r.code),[202,202]);
    assert.equal(inputs[0].body.hostAck,false);
    assert.equal((await receipt('d')).code,202);
    assert.equal((await receipt('unknown')).code,404);
    assert.deepEqual(sent.map(s=>s.kind),['key-down','key-up']);
    assert.equal((await send('d')).code,409);
    assert.equal(sent.length,2);
    assert.equal(ack(1).ok,true);
    assert.equal(ack(0,'rejected').ok,true);
    assert.equal(ack(0).ok,false);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal((await receipt('d')).body.code,'HOST_REJECTED');
    const executed=(await receipt('u')).body;
    assert.equal(executed.hostReceipt,true);
    assert.equal(executed.opId,'u');
    assert.equal(b._hostReceipts.size,0);
});

test('missing asynchronous ACK leaves the outstanding press under user control and keeps the session usable',async t=>{
    const {b,s,send,receipt,ack}=await proFixture(t);
    b._hostReceiptDeadlineMs=60;
    assert.equal((await send('down','key-down')).code,202);
    assert.equal(s.fastSession.held.size(),1);
    await new Promise(resolve=>setTimeout(resolve,90));
    assert.equal((await receipt('down')).body.code,'TIMEOUT');
    assert.equal(s.fastSession.held.size(),1);
    assert.equal(ack(0).ok,false);
    assert.equal((await send('again')).code,202);
    assert.equal(ack(1).ok,true);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal((await receipt('again')).body.hostReceipt,true);
});

test('lost input permission query is retried read-only and a lock reply or close disarms the timer',async t=>{
    const {k,writes}=await fixture(t);
    const n=writes.length;
    k.inputLocked=null;
    k._pollInputPermission(k.relay);
    await new Promise(resolve=>setTimeout(resolve,300));
    assert.ok(writes.length>=n+2);
    for(const q of writes.slice(n)) assert.deepEqual([...q],[0,87,0,5,2]);
    k._feedBinary(Buffer.from([0,87,0,5,1]));
    assert.equal(k.inputLocked,true);
    assert.equal(k._inputPermissionTimer,null);
    k.inputLocked=null;
    k._pollInputPermission(k.relay);
    await KvmSession.prototype.close.call(k);
    assert.equal(k._inputPermissionTimer,null);
});
