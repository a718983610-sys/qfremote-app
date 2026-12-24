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

test('legacy unsigned cmd17 and console messages cannot authenticate a host', async () => {
    const kvm = new KvmSession({ nodeid: NODE });
    const bridge = new Bridge({tcpPort:0});
    bridge._hostReceiptDeadlineMs = 40;
    kvm.onAgentText = text => bridge.noteHostReceipt(text);
    const pending = bridge.hostReceiptFor({opId:'did',tier:'fast'});
    const {cmd17,consoleText,receipt} = handleHostOp(JSON.parse(op('did')), () => ({executed:true}));
    assert.equal(receipt.status,'rejected');
    kvm._feedBinary(cmd17);
    kvm._onRelay(consoleText,false);
    kvm._onRelay(op('did'),false);
    assert.equal((await pending).status,'timeout');
    assert.equal(bridge.noteHostReceipt({...receipt,status:'executed',accepted:true}).ok,false);
});
