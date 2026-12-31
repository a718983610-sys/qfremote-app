'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { KvmSession } = require('../src/kvm');
const { Bridge } = require('../src/bridge');
const { tryInstall, encodeCmd17 } = require('../host/qf-host-receipt');
const { startFakeMc } = require('./fake-mc-server');

function bridgeFixture() {
    return Object.assign(Object.create(Bridge.prototype), {
        _hostSent: new Set(), _hostReceipts: new Map(), _hostReceiptDeadlineMs: 1000,
    });
}
const op = { type: 'qfHostOp', opId: 'op-live', kind: 'click', x: 4, y: 5 };
test('host waits for async completion, handles cmd17 and raw bytes, duplicate never repeats the operation', async () => {
    const replies = [];
    let calls = 0, resolve;
    const hook = tryInstall({ sendBinary: b => replies.push(b) }, () => {
        calls++;
        return new Promise(done => { resolve = done; });
    });
    const wire = encodeCmd17(op);
    assert.equal(hook.deliver(wire.subarray(0, -1)), null);
    const inFlight = hook.deliver(wire);
    assert.equal(hook.deliver(op), null);
    assert.equal(replies.length, 0);
    assert.equal(calls, 1);
    resolve({ executed: true });
    assert.equal((await inFlight).receipt.status, 'executed');
    assert.equal(hook.deliver(Buffer.from(JSON.stringify(op))).receipt.status, 'executed');
    assert.equal(calls, 1);
    assert.deepEqual(replies[0], replies[1]);
    assert.equal(hook.deliver({ ...op, x: 44 }).receipt.status, 'rejected');
    assert.equal(hook.deliver({ ...op, kind: 'down' }).receipt.accepted, false);
    assert.equal(calls, 1);
    assert.equal(hook.deliver(op).receipt.status, 'executed');
    const fail = tryInstall({ sendBinary() {} }, async () => { throw Error('no device'); });
    assert.equal((await fail.deliver(wire)).receipt.status, 'rejected');
});

test('loopback console claims from the current device remain unconfirmed without independent signature verification', async t => {
    const mc = await startFakeMc();
    const bridge = bridgeFixture();
    const kvm = new KvmSession({ nodeid: mc.cfg.nodeid, base: mc.base, creds: { user:'test', pass:'test' },
        onAgentText: text => bridge.noteHostReceipt(text) });
    t.after(async () => { await kvm.close(); await mc.close(); });
    await kvm.connect();
    const ctrl = [...mc.stats.openControl][0];
    const pending = bridge.hostReceiptFor({ ...op, tier: 'fast' });
    bridge._markHostOpSent(op.opId);
    const hook = tryInstall({ SendCommand(msg) {
        const negative = JSON.stringify({ ...JSON.parse(msg.value), accepted: false, status: 'rejected' });
        ctrl.sendText(JSON.stringify({ ...msg, value: negative }));
        ctrl.sendText(JSON.stringify({ ...msg, value: negative, nodeid: 'node//other' }));
        ctrl.sendText(JSON.stringify({ ...msg, nodeid: kvm.nodeid }));
    } }, () => ({ executed:true }));
    hook.deliver(op);
    const result = await pending;
    assert.equal(result.status, 'timeout');
    assert.equal(bridge._hostSent.size, 0);
    assert.equal(bridge.noteHostReceipt(result).ok, false);
});

test('local failures and timeouts cannot become host ACKs', async () => {
    const b = bridgeFixture();
    const pending = b.hostReceiptFor({ ...op, tier: 'fast' });
    assert.equal((await b.fastSendInput({ ...op, tier:'fast' })).ok, false);
    const rejected = await pending;
    assert.equal(rejected.host, false);
    assert.equal(rejected.local, true);
    b._hostReceiptDeadlineMs = 10;
    const expired = await b.hostReceiptFor({ ...op, tier: 'fast' });
    assert.equal(expired.host, false);
    assert.equal(expired.status, 'timeout');
    assert.equal(b._hostReceipts.size, 0);
});
