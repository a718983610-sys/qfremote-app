'use strict';
// Gate-3 isolated host-receipt chain: input injection -> host-side signed
// receipt carrying the read-back of the parameters actually encoded ->
// server-side verification -> negatives (forged / replay / expired /
// wrong-device) -> receipts never gate subsequent input.
// The session key is generated per run and never persisted.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createReceiptChannel, signReceipt } = require('../src/host-receipt');
const { createHostSender } = require('../src/host-sender');

const DEVICE = 'device-gate3-a';
const OTHER_DEVICE = 'device-gate3-b';

// Simulated native encoder: turns a logical op into the parameters a real
// host would hand to the OS (Win32-style flags), and reads them back.
function nativeEncode(op) {
    const p = op.payload || {};
    if (op.kind === 'mouse') return { kind: 'mouse', action: p.action, x: p.x, y: p.y, button: p.button ?? 0, flags: p.action === 'down' ? 0x0002 : 0x0004 };
    if (op.kind === 'key') return { kind: 'key', vk: p.vk, scan: p.scan, flags: p.action === 'up' ? 0x0002 : 0 };
    if (op.kind === 'wheel') return { kind: 'wheel', delta: p.delta, flags: 0x0800 };
    return { kind: op.kind, flags: 0 };
}

function build() {
    const key = crypto.randomBytes(32);
    let now = 1_000_000;
    const injected = [];
    const sent = [];
    const handlers = new Map();
    const transport = {
        on: (type, fn) => { handlers.set(type, fn); return () => handlers.delete(type); },
        onClose: () => {},
        send: async (type, payload) => { sent.push({ type, payload }); },
    };
    const channel = createReceiptChannel({
        clock: () => now, key, sessionId: 'sess-gate3', generation: 3,
        deviceId: DEVICE, requireEncodedParams: true, ttlMs: 5000,
    });
    const sender = createHostSender({
        clock: () => now, transport, sharedSecret: key,
        sessionId: 'sess-gate3', generation: 3, deviceId: DEVICE,
        injectInput: async (op) => {
            const encoded = nativeEncode(op);
            injected.push({ opId: op.opId, encoded });
            return { executed: true, executedAtMs: now, resultCode: 'OK', encoded };
        },
    });
    sender.install();
    return {
        key, channel, sender, injected, sent,
        advance: (ms) => { now += ms; },
        now: () => now,
        dispatch: (op) => handlers.get('qfHostOp')(op),
        async deliver() {
            const out = [];
            for (const m of sent.splice(0)) {
                out.push(m.type === 'qfHostAck'
                    ? await channel.handleAck(m.payload)
                    : await channel.handleReceipt(m.payload));
            }
            return out;
        },
    };
}

const OPS = [
    { opId: 'g3-mouse', kind: 'mouse', payload: { action: 'down', x: 640, y: 360, button: 0 } },
    { opId: 'g3-key', kind: 'key', payload: { action: 'down', vk: 65, scan: 30 } },
    { opId: 'g3-wheel', kind: 'wheel', payload: { delta: -120 } },
];

test('full chain: injection -> signed receipt with encoded read-back -> verified EXECUTED; receipts do not gate input', async () => {
    const h = build();
    const issued = OPS.map((op) => h.channel.issue({ ...op, expectedEncoded: nativeEncode(op) }));
    for (const i of issued) assert.equal(i.ok, true);
    // Withhold every ACK/receipt: all three inputs must still inject.
    for (const i of issued) await h.dispatch(i.request);
    assert.equal(h.injected.length, 3, 'input must not wait for receipts');
    assert.equal(h.channel.get('g3-mouse').status, 'PENDING');
    await h.deliver();
    for (const [idx, i] of issued.entries()) {
        const result = await i.result;
        assert.equal(result.status, 'EXECUTED');
        assert.equal(result.executed, true);
        assert.equal(result.ackState, 'acked');
        assert.equal(result.receipt.deviceId, DEVICE);
        assert.deepEqual(result.receipt.encoded, nativeEncode(OPS[idx]));
        assert.deepEqual(h.channel.get(OPS[idx].opId).encoded, nativeEncode(OPS[idx]));
    }
});

test('forged receipts are rejected: tampered encoded params, wrong key, missing/mismatched read-back', async () => {
    const h = build();
    const op = OPS[0];
    const issued = h.channel.issue({ ...op, expectedEncoded: nativeEncode(op) });
    await h.dispatch(issued.request);
    const receipt = h.sent.find((m) => m.type === 'qfHostReceipt').payload;
    // Tamper with the encoded coordinate after signing.
    const tampered = { ...receipt, encoded: { ...receipt.encoded, x: 641 } };
    assert.equal((await h.channel.handleReceipt(tampered)).reason, 'bad-signature');
    // Re-sign with an attacker key.
    const { hmac, ...unsigned } = receipt;
    const forged = { ...unsigned, hmac: signReceipt(crypto.randomBytes(32), unsigned) };
    assert.equal((await h.channel.handleReceipt(forged)).reason, 'bad-signature');
    // Correctly signed but no encoded read-back (required on this channel).
    const noEncoded = { ...unsigned };
    delete noEncoded.encoded;
    noEncoded.hmac = signReceipt(h.key, noEncoded);
    assert.equal((await h.channel.handleReceipt(noEncoded)).reason, 'missing-encoded-params');
    // Correctly signed, read-back differs from what was issued.
    const mismatched = { ...unsigned, encoded: { ...receipt.encoded, x: 999 } };
    mismatched.hmac = signReceipt(h.key, mismatched);
    assert.equal((await h.channel.handleReceipt(mismatched)).reason, 'encoded-mismatch');
    // None of the forgeries settled the op; the genuine chain still works
    // and a following input is not blocked by the rejected receipts.
    assert.equal(h.channel.get(op.opId).status, 'PENDING');
    await h.deliver();
    assert.equal((await issued.result).status, 'EXECUTED');
    const next = h.channel.issue({ ...OPS[1], expectedEncoded: nativeEncode(OPS[1]) });
    await h.dispatch(next.request);
    assert.equal(h.injected.length, 2);
    await h.deliver();
    assert.equal((await next.result).status, 'EXECUTED');
});

test('replay: duplicate op never re-injects, duplicate receipt idempotent, receipt replayed elsewhere rejected', async () => {
    const h = build();
    const op = OPS[1];
    const issued = h.channel.issue({ ...op, expectedEncoded: nativeEncode(op) });
    await h.dispatch(issued.request);
    const dup = await h.dispatch(issued.request);
    assert.equal(dup.duplicate, true);
    assert.equal(h.injected.length, 1, 'replayed op must not inject twice');
    const receipt = h.sent.find((m) => m.type === 'qfHostReceipt').payload;
    await h.deliver();
    assert.equal((await issued.result).status, 'EXECUTED');
    const again = await h.channel.handleReceipt(receipt);
    assert.equal(again.duplicate, true);
    // Same receipt replayed into a fresh session channel: rejected.
    const other = createReceiptChannel({
        clock: h.now, key: h.key, sessionId: 'sess-other', generation: 3,
        deviceId: DEVICE, requireEncodedParams: true,
    });
    assert.equal((await other.handleReceipt(receipt)).reason, 'wrong-session');
    // Old receipt presented for a new op (nonce binding): rejected.
    const next = h.channel.issue({ opId: 'g3-next', kind: 'key', payload: OPS[1].payload, expectedEncoded: nativeEncode(OPS[1]) });
    const crossOp = { ...receipt, opId: 'g3-next' };
    crossOp.hmac = signReceipt(h.key, crossOp);
    assert.equal((await h.channel.handleReceipt(crossOp)).reason, 'nonce-mismatch');
    assert.equal(next.ok, true);
});

test('expired: stale op is not injected; late receipt cannot confirm', async () => {
    const h = build();
    const op = OPS[2];
    const issued = h.channel.issue({ ...op, expectedEncoded: nativeEncode(op), expiresAtMs: h.now() + 100 });
    h.advance(200); // op now stale before it reaches the host
    const res = await h.dispatch(issued.request);
    assert.equal(res.expired, true);
    assert.equal(h.injected.length, 0, 'expired op must never inject');
    const receipt = h.sent.find((m) => m.type === 'qfHostReceipt').payload;
    assert.equal(receipt.executed, false);
    assert.equal(receipt.resultCode, 'ACTION_EXPIRED');
    // A receipt arriving after the channel deadline is late, not success.
    const h2 = build();
    const i2 = h2.channel.issue({ ...OPS[0], expectedEncoded: nativeEncode(OPS[0]) });
    await h2.dispatch(i2.request);
    h2.advance(6000);
    h2.channel.tick();
    assert.equal((await i2.result).status, 'UNCONFIRMED');
    const late = h2.sent.find((m) => m.type === 'qfHostReceipt').payload;
    assert.equal((await h2.channel.handleReceipt(late)).reason, 'late-receipt');
    assert.equal(h2.channel.get(OPS[0].opId).status, 'UNCONFIRMED');
});

test('wrong device: sender refuses foreign-device ops; foreign-device receipt/ACK rejected', async () => {
    const h = build();
    const op = OPS[0];
    const issued = h.channel.issue({ ...op, expectedEncoded: nativeEncode(op) });
    const foreign = await h.dispatch({ ...issued.request, deviceId: OTHER_DEVICE });
    assert.equal(foreign.reason, 'wrong-device');
    assert.equal(h.injected.length, 0);
    await h.dispatch(issued.request);
    const receipt = h.sent.find((m) => m.type === 'qfHostReceipt').payload;
    const ack = h.sent.find((m) => m.type === 'qfHostAck').payload;
    const foreignReceipt = { ...receipt, deviceId: OTHER_DEVICE };
    foreignReceipt.hmac = signReceipt(h.key, foreignReceipt);
    assert.equal((await h.channel.handleReceipt(foreignReceipt)).reason, 'wrong-device');
    assert.equal((await h.channel.handleAck({ ...ack, deviceId: OTHER_DEVICE })).reason, 'wrong-device');
    assert.equal(h.channel.get(op.opId).status, 'PENDING');
    await h.deliver();
    assert.equal((await issued.result).status, 'EXECUTED');
});
