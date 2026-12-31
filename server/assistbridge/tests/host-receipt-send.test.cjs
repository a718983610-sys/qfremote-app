'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { KvmSession } = require('../src/kvm.js');
const { Bridge } = require('../src/bridge.js');
const {
    handleHostOp, onHostFrame, tryInstall,
} = require('../host/qf-host-receipt.js');

const NODE = 'node//hostreceipt01';

function op(opId) {
    return JSON.stringify({ type: 'qfHostOp', opId, kind: 'click', x: 4, y: 5 });
}

test('host sender does not treat transport accept as executed', () => {
    const none = tryInstall(null, () => ({ executed: true }));
    assert.equal(none.installed, false);
    const calls = [];
    const mesh = {
        SendCommand(msg) { calls.push(msg); },
    };
    const installed = tryInstall(mesh, () => ({ ok: true, status: 'SENT_ACCEPTED', transport: 'SENT_ACCEPTED' }));
    assert.equal(installed.installed, true);
    assert.equal(installed.hooked, false);
    assert.equal(calls.length, 0);
    const rejected = installed.deliver(op('no-exec'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'msg');
    assert.equal(calls[0].type, 'console');
    const body = JSON.parse(calls[0].value);
    assert.equal(body.qfHostReceipt, true);
    assert.equal(body.opId, 'no-exec');
    assert.equal(body.status, 'rejected');
    assert.equal(body.accepted, false);
    assert.notEqual(body.status, 'executed');
    assert.equal(rejected.sent, true);

    const threw = handleHostOp({ type: 'qfHostOp', opId: 'threw' }, () => { throw new Error('os'); });
    assert.equal(threw.receipt.status, 'rejected');
    const missing = handleHostOp({ type: 'qfHostOp', opId: 'miss' }, null);
    assert.equal(missing.receipt.status, 'rejected');
    assert.equal(onHostFrame('SENT_ACCEPTED', () => ({ executed: true }), mesh), null);
    assert.equal(onHostFrame(JSON.stringify({ ok: true, host: true }), () => ({ executed: true }), mesh), null);
});

test('simulated injector emits cmd 17, but unsigned cmd 17 and console claims stay unconfirmed at the bridge', async () => {
    const calls = [];
    const mesh = { sendBinary(buf) { calls.push(buf); } };
    const installed = tryInstall(mesh, () => ({ executed: true }));
    const out = installed.deliver(op('did'));
    assert.equal(out.receipt.status, 'executed');
    assert.equal(out.receipt.host, true);
    assert.equal(out.receipt.accepted, true);
    assert.equal(calls.length, 1);

    const kvm = new KvmSession({ nodeid: NODE });
    const seen = [];
    kvm.onAgentText = (text) => seen.push(text);
    kvm._feedBinary(out.cmd17);
    assert.equal(seen.length, 1);
    assert.equal(JSON.parse(seen[0]).status, 'executed');

    const bridge = new Bridge({
        tokensPath: '/tmp/qfr-host-receipt-unused-tokens.json',
        auditDir: '/tmp/qfr-host-receipt-unused-audit',
        outboxPath: '/tmp/qfr-host-receipt-unused-outbox.json',
        acksPath: '/tmp/qfr-host-receipt-unused-acks.json',
        sockPath: '/tmp/qfr-host-receipt-unused.sock',
        tcpPort: 0,
    });
    bridge._hostReceiptDeadlineMs = 40;
    kvm.onAgentText = (text) => bridge.noteHostReceipt(text);
    bridge._markHostOpSent('did');
    const pending = bridge.hostReceiptFor({ opId: 'did', tier: 'fast' });
    kvm._feedBinary(calls[0]);
    assert.equal((await pending).status, 'timeout');

    const echo = bridge.hostReceiptFor({ opId: 'echo-1', tier: 'fast' });
    bridge._markHostOpSent('echo-1');
    kvm._onRelay(op('echo-1'), false);
    kvm._onRelay(JSON.stringify({ ok: true }), false);
    kvm._onRelay(JSON.stringify({ type: 'console', msg: JSON.stringify({ ok: true, host: true }) }), false);
    const early = await Promise.race([
        echo.then(() => 'settled'),
        new Promise((resolve) => setTimeout(() => resolve('waiting'), 15)),
    ]);
    assert.equal(early, 'waiting');

    const viaConsole = bridge.hostReceiptFor({ opId: 'con-1', tier: 'fast' });
    bridge._markHostOpSent('con-1');
    const consoleOut = handleHostOp({ type: 'qfHostOp', opId: 'con-1' }, () => ({ executed: true }));
    kvm._onRelay(consoleOut.consoleText, false);
    assert.equal((await viaConsole).status, 'timeout');
    assert.equal((await echo).status, 'timeout');
});
