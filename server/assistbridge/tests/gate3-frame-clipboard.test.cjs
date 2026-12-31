'use strict';
// Gate3: Linux agent cmd87 no-reply handling + MC control clipboard channel.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { KvmSession } = require('../src/kvm');

const NODE = 'node//gate3-test-node';

function fakeCtrl(k, replies) {
    const sent = [];
    k.ctrl = {
        closed: false,
        sendText(raw) {
            const msg = JSON.parse(raw);
            sent.push(msg);
            const reply = replies[msg.type];
            if (reply) {
                setImmediate(() => {
                    for (const w of [...k.ctrlWaiters]) {
                        if (w.pred(reply)) w.res(reply);
                    }
                });
            }
            return { status: 'SENT_ACCEPTED' };
        },
    };
    return sent;
}

test('cmd87 no-reply after full ladder with live tiles assumes unlocked; late lock reply overrides', () => {
    const k = new KvmSession({ nodeid: NODE });
    const writes = [];
    k.relay = { closed: false, sendBinary(buf) { writes.push(Buffer.from(buf)); return { status: 'SENT_ACCEPTED' }; } };
    k.tileSeq = 2;
    k.inputLocked = null;
    k._pollInputPermission(k.relay, 4);
    assert.equal(k.inputLocked, false);
    assert.equal(writes.length, 1);
    assert.deepEqual([...writes[0]], [0, 87, 0, 5, 2]);
    // A late genuine lock reply still wins over the assumption.
    k._feedBinary(Buffer.from([0, 87, 0, 5, 1]));
    assert.equal(k.inputLocked, true);
});

test('cmd87 no-reply without any tile does not assume unlocked', () => {
    const k = new KvmSession({ nodeid: NODE });
    k.relay = { closed: false, sendBinary() { return { status: 'SENT_ACCEPTED' }; } };
    k.tileSeq = 0;
    k.inputLocked = null;
    k._pollInputPermission(k.relay, 4);
    assert.equal(k.inputLocked, null);
    clearTimeout(k._inputPermissionTimer);
    k._inputPermissionTimer = null;
});

test('setClipboard sends MC setclip with data field and requires agent success', async () => {
    const k = new KvmSession({ nodeid: NODE });
    const sent = fakeCtrl(k, {
        setclip: { action: 'msg', type: 'setclip', success: true, nodeid: NODE },
    });
    assert.equal(await k.setClipboard('hello-clip'), true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].action, 'msg');
    assert.equal(sent[0].type, 'setclip');
    assert.equal(sent[0].nodeid, NODE);
    assert.equal(sent[0].data, 'hello-clip');
    assert.equal(k.ctrlWaiters.length, 0);
});

test('getClipboard returns agent data and ignores other-node replies', async () => {
    const k = new KvmSession({ nodeid: NODE });
    const sent = [];
    k.ctrl = {
        closed: false,
        sendText(raw) {
            sent.push(JSON.parse(raw));
            setImmediate(() => {
                for (const w of [...k.ctrlWaiters]) {
                    if (w.pred({ action: 'msg', type: 'getclip', data: 'wrong', nodeid: 'node//other' })) {
                        w.res({ action: 'msg', type: 'getclip', data: 'wrong', nodeid: 'node//other' });
                    }
                }
                for (const w of [...k.ctrlWaiters]) {
                    const reply = { action: 'msg', type: 'getclip', data: 'host-text', nodeid: NODE };
                    if (w.pred(reply)) w.res(reply);
                }
            });
            return { status: 'SENT_ACCEPTED' };
        },
    };
    assert.equal(await k.getClipboard(), 'host-text');
    assert.equal(sent[0].type, 'getclip');
    assert.equal(sent[0].nodeid, NODE);
    assert.equal(k.ctrlWaiters.length, 0);
});

test('clipboard requests are serialized because replies do not echo sessionid', async () => {
    const k = new KvmSession({ nodeid: NODE });
    const sent = [];
    const pendingReplies = [];
    k.ctrl = {
        closed: false,
        sendText(raw) {
            const msg = JSON.parse(raw);
            sent.push(msg);
            pendingReplies.push(msg.type === 'setclip'
                ? { action: 'msg', type: 'setclip', success: true, nodeid: NODE }
                : { action: 'msg', type: 'getclip', data: 'after-set', nodeid: NODE });
            return { status: 'SENT_ACCEPTED' };
        },
    };
    const first = k.setClipboard('after-set');
    const second = k.getClipboard();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sent.map(m => m.type), ['setclip']);
    for (const w of [...k.ctrlWaiters]) if (w.pred(pendingReplies[0])) w.res(pendingReplies[0]);
    assert.equal(await first, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(sent.map(m => m.type), ['setclip', 'getclip']);
    for (const w of [...k.ctrlWaiters]) if (w.pred(pendingReplies[1])) w.res(pendingReplies[1]);
    assert.equal(await second, 'after-set');
    assert.equal(k.ctrlWaiters.length, 0);
});

test('clipboard on a closed control channel rejects instead of claiming success', async () => {
    const k = new KvmSession({ nodeid: NODE });
    k.ctrl = null;
    await assert.rejects(k.setClipboard('x'), /control channel closed/);
    await assert.rejects(k.getClipboard(), /control channel closed/);
});
