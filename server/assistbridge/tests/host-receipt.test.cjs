'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createReceiptChannel, signReceipt, signAck } = require('../src/host-receipt');
const { createHostSender } = require('../src/host-sender');

const KEY = Buffer.alloc(32, 7);
const SESSION = 'session-1';
const GENERATION = 1;

class FakeTransport {
    constructor() { this.handlers = new Map(); this.sent = []; this.closed = null; }
    on(type, handler) { this.handlers.set(type, handler); return () => this.handlers.delete(type); }
    onClose(handler) { this.closed = handler; }
    async send(type, payload) { this.sent.push({ type, payload }); }
    async dispatch(type, payload) {
        const handler = this.handlers.get(type);
        if (!handler) throw new Error(`no handler ${type}`);
        return handler(payload);
    }
    async close() { if (this.closed) await this.closed(); }
}

function build(overrides = {}) {
    let now = 1000;
    const ops = [];
    const transport = new FakeTransport();
    const channel = createReceiptChannel({
        clock: () => now,
        key: KEY,
        sessionId: SESSION,
        generation: GENERATION,
        ttlMs: 1000,
        sendAck: async () => {},
        ...overrides.channel,
    });
    const sender = createHostSender({
        clock: () => now,
        transport,
        injectInput: async (op) => {
            ops.push(op);
            if (overrides.inject) return overrides.inject(op);
            return { executed: op.kind === 'release' ? true : true, executedAtMs: now, resultCode: 'OK' };
        },
        sharedSecret: KEY,
        sessionId: SESSION,
        generation: GENERATION,
        ...overrides.sender,
    });
    sender.install();
    return {
        channel,
        sender,
        transport,
        ops,
        sent: transport.sent,
        advance: (ms) => { now += ms; },
        now: () => now,
    };
}

async function pump(channel, transport, { ack = true, receipt = true } = {}) {
    for (const message of transport.sent) {
        if (message.type === 'qfHostAck' && ack) await channel.handleAck(message.payload);
        if (message.type === 'qfHostReceipt' && receipt) await channel.handleReceipt(message.payload);
    }
}

test('installed sender executes once and a verified receipt plus independent ACK confirms', async () => {
    const h = build();
    const issued = h.channel.issue({ opId: 'op-1', kind: 'click', payload: { x: 10 } });
    assert.equal(issued.ok, true);
    await h.transport.dispatch('qfHostOp', issued.request);
    await pump(h.channel, h.transport);
    const result = await issued.result;
    assert.equal(result.status, 'EXECUTED');
    assert.equal(result.executed, true);
    assert.equal(result.ackState, 'acked');
    assert.equal(h.ops.length, 1);
    assert.equal(h.transport.sent.some((m) => m.type === 'qfHostAck'), true);
});

test('stock host without the sender never becomes success: no receipt means UNCONFIRMED', async () => {
    const h = build();
    const issued = h.channel.issue({ opId: 'op-1', kind: 'click' });
    h.advance(1500);
    h.channel.tick();
    const result = await issued.result;
    assert.equal(result.status, 'UNCONFIRMED');
    assert.equal(result.executed, false);
    assert.equal(h.transport.sent.length, 0);
});

test('receipt without independent ACK is executed-unacked, never confirmed', async () => {
    const h = build();
    const issued = h.channel.issue({ opId: 'op-1', kind: 'click' });
    await h.transport.dispatch('qfHostOp', issued.request);
    await pump(h.channel, h.transport, { ack: false });
    const result = await issued.result;
    assert.equal(result.status, 'EXECUTED_UNACKED');
    assert.equal(result.executed, false);
    assert.equal(result.ackState, 'waiting');
});

test('ACK alone is delivery evidence only and still times out without a receipt', async () => {
    const h = build();
    const issued = h.channel.issue({ opId: 'op-1', kind: 'key' });
    await h.transport.dispatch('qfHostOp', issued.request);
    await pump(h.channel, h.transport, { receipt: false });
    assert.equal(h.channel.get('op-1').status, 'PENDING');
    h.advance(1200);
    h.channel.tick();
    assert.equal((await issued.result).status, 'UNCONFIRMED');
});

test('forged, replayed and wrongly bound receipts are rejected', async () => {
    const h = build();
    const issued = h.channel.issue({ opId: 'op-1', kind: 'click' });
    const base = { opId: 'op-1', sessionId: SESSION, generation: GENERATION, nonce: issued.request.nonce, executed: true, executedAtMs: 1001, resultCode: 'OK' };
    const good = { ...base, hmac: signReceipt(KEY, base) };
    assert.equal((await h.channel.handleReceipt({ ...good, executed: false })).reason, 'bad-signature');
    const otherNonce = { ...base, nonce: 'a'.repeat(32) };
    assert.equal((await h.channel.handleReceipt({ ...otherNonce, hmac: signReceipt(KEY, otherNonce) })).reason, 'nonce-mismatch');
    assert.equal((await h.channel.handleReceipt({ ...good, generation: 9 })).reason, 'wrong-generation');
    assert.equal((await h.channel.handleReceipt({ ...good, sessionId: 'other' })).reason, 'wrong-session');
    const ack = { opId: 'op-1', sessionId: SESSION, generation: GENERATION, nonce: issued.request.nonce, ackedAtMs: 1001 };
    assert.equal((await h.channel.handleAck({ ...ack, hmac: signAck(KEY, ack) })).accepted, true);
    assert.equal((await h.channel.handleReceipt(good)).accepted, true);
});

test('duplicate operations are replayed from cache and never injected twice', async () => {
    const h = build();
    const issued = h.channel.issue({ opId: 'op-1', kind: 'click' });
    await h.transport.dispatch('qfHostOp', issued.request);
    await h.transport.dispatch('qfHostOp', issued.request);
    assert.equal(h.ops.length, 1);
    const receipts = h.transport.sent.filter((m) => m.type === 'qfHostReceipt');
    assert.equal(receipts.length, 2);
    assert.equal(receipts[1].payload.hmac, receipts[0].payload.hmac);
});

test('expired operations are refused without injection; a throwing inject is a failed receipt', async () => {
    const h = build();
    const expired = h.channel.issue({ opId: 'op-exp', kind: 'click', expiresAtMs: 1050 });
    h.advance(100);
    await h.transport.dispatch('qfHostOp', expired.request);
    await pump(h.channel, h.transport);
    assert.equal(h.ops.length, 0);
    assert.equal((await expired.result).status, 'FAILED');
    assert.equal(h.channel.get('op-exp').resultCode, 'ACTION_EXPIRED');

    const throwing = build({ inject: () => { throw new Error('host busy'); } });
    const issued = throwing.channel.issue({ opId: 'op-2', kind: 'click' });
    await throwing.transport.dispatch('qfHostOp', issued.request);
    await pump(throwing.channel, throwing.transport);
    assert.equal((await issued.result).status, 'FAILED');
    assert.equal(throwing.channel.get('op-2').resultCode, 'INJECT_THREW');
});

test('a boolean host result is not execution evidence', async () => {
    const h = build({ inject: () => true });
    const issued = h.channel.issue({ opId: 'op-1', kind: 'click' });
    await h.transport.dispatch('qfHostOp', issued.request);
    await pump(h.channel, h.transport);
    assert.equal((await issued.result).status, 'FAILED');
    assert.equal(h.channel.get('op-1').resultCode, 'NO_EXECUTION_EVIDENCE');
});

test('late receipts are recorded but cannot flip an expired operation to success', async () => {
    const h = build();
    const issued = h.channel.issue({ opId: 'op-1', kind: 'click' });
    await h.transport.dispatch('qfHostOp', issued.request);
    h.advance(4000);
    h.channel.tick();
    const sent = h.transport.sent.find((m) => m.type === 'qfHostReceipt').payload;
    const delivery = await h.channel.handleReceipt(sent);
    assert.equal(delivery.accepted, false);
    assert.equal(delivery.reason, 'late-receipt');
    assert.equal(h.channel.get('op-1').status, 'UNCONFIRMED');
});

test('disconnect releases pressed keys by issuing key-up commands, physical state unverified', async () => {
    const h = build();
    const down = h.channel.issue({ opId: 'down-1', kind: 'key', payload: { key: 'A', action: 'down' } });
    await h.transport.dispatch('qfHostOp', down.request);
    await pump(h.channel, h.transport);
    assert.deepEqual(h.sender.state().pressed, ['key:A']);
    await h.transport.close();
    const release = h.sender.state().lastRelease;
    assert.deepEqual(release.released, ['key:A']);
    assert.equal(release.physicalReleaseVerified, false);
    const ups = h.ops.filter((op) => op.kind === 'key' && op.payload.action === 'up');
    assert.equal(ups.length, 1);
});

test('release requests are safety-priority commands, still requiring verified receipts to count', () => {
    const h = build();
    const releases = h.channel.releaseAll(['A', 'mouse-left', '', 'B']);
    assert.equal(releases.length, 3);
    assert.equal(releases.every((r) => r.request && r.request.priority === 'safety'), true);
    assert.equal(releases.every((r) => r.request.nonce.length === 32), true);
});

test('settled operations are pruned so a long session never exhausts the pending cap', async () => {
    const h = build();
    for (let i = 0; i < 4; i += 1) {
        const issued = h.channel.issue({ opId: `prune-${i}`, kind: 'click' });
        await h.transport.dispatch('qfHostOp', issued.request);
        await pump(h.channel, h.transport);
        assert.equal((await issued.result).status, 'EXECUTED');
    }
    assert.equal(h.channel.stats().pending, 4);
    h.advance(61000);
    h.channel.tick();
    assert.equal(h.channel.stats().pending, 0);
});
