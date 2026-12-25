'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBatchRuntime } = require('../src/batch-runtime');

function confirmed(at) {
    return { status: 'executed', executedAtMs: at, resultCode: 'OK', receipt: { verified: true, executed: true, ackState: 'acked' } };
}

function setup({ execute, current = { frameSeq: 5, capturedAt: 1000, complete: true, stale: false, dirtyRects: [] } } = {}) {
    let now = 1000;
    let frame = { ...current };
    const calls = { executed: [], released: [], waiters: [] };
    const frameSource = {
        latest: () => frame,
        waitAfter(after, ms) {
            return new Promise((resolve) => {
                calls.waiters.push({ after, ms, resolve, set: (next) => { frame = { ...next }; } });
            });
        },
    };
    const runtime = createBatchRuntime({
        clock: () => now,
        execute: async (action, context) => {
            calls.executed.push({ action, context });
            return execute ? execute(action, context) : confirmed(now);
        },
        frameSource,
        release: (payload) => calls.released.push(payload),
        frameAfterWaitMs: 0,
    });
    return {
        runtime,
        calls,
        base: {
            batchId: 'batch-1',
            generation: 1,
            mode: 'fast',
            tier: 'pro',
            entitlementCurrent: true,
            timeoutMs: 2000,
            onError: 'stop',
            actions: [{ opId: 'a1', kind: 'click' }, { opId: 'a2', kind: 'key' }],
        },
        setNow: (v) => { now = v; },
        setFrame: (v) => { frame = { ...frame, ...v }; },
    };
}

test('all verified and acknowledged receipts confirm, with a newer current frame sequence', async () => {
    const h = setup({
        execute: async () => {
            h.setFrame({ frameSeq: 8, capturedAt: 1100 });
            return confirmed(1100);
        },
    });
    const result = await h.runtime.run(h.base);
    assert.equal(result.outcome, 'confirmed');
    assert.equal(result.ok, true);
    assert.equal(result.actions.every((a) => a.status === 'EXECUTED'), true);
    assert.equal(result.frameSeqAfter, 8);
});

test('sent commands and executed-without-receipt never confirm', async () => {
    const h = setup({ execute: async () => ({ status: 'sent' }) });
    const result = await h.runtime.run({ ...h.base, onError: 'continue' });
    assert.equal(result.outcome, 'unconfirmed');
    assert.equal(result.ok, false);
    assert.deepEqual(result.actions.map((a) => a.status), ['SENT_UNCONFIRMED', 'SENT_UNCONFIRMED']);

    const h2 = setup({ execute: async () => ({ status: 'executed', receipt: { verified: true, executed: true } }) });
    assert.equal((await h2.runtime.run({ ...h2.base, onError: 'continue' })).outcome, 'unconfirmed');
    const h3 = setup({ execute: async () => ({ status: 'executed', receipt: { verified: true, executed: true, ackState: 'waiting' } }) });
    assert.equal((await h3.runtime.run({ ...h3.base, onError: 'continue' })).outcome, 'unconfirmed');
});

test('onError stop refuses the rest; continue keeps going and reports partial', async () => {
    let count = 0;
    const stopping = setup({ execute: async () => { count += 1; return { status: 'refused', resultCode: 'HOST_REFUSED' }; } });
    const stopped = await stopping.runtime.run(stopping.base);
    assert.equal(count, 1);
    assert.deepEqual(stopped.actions.map((a) => a.status), ['REFUSED', 'SKIPPED']);
    assert.equal(stopped.outcome, 'failed');

    let seen = 0;
    const continuing = setup({
        execute: async () => {
            seen += 1;
            return seen === 1 ? { status: 'refused' } : confirmed(1000);
        },
    });
    const partial = await continuing.runtime.run({ ...continuing.base, onError: 'continue' });
    assert.equal(seen, 2);
    assert.equal(partial.outcome, 'partial');
    assert.deepEqual(partial.actions.map((a) => a.status), ['REFUSED', 'EXECUTED']);
});

test('batch waits for the explicit frame precondition before the first action', async () => {
    const h = setup();
    const running = h.runtime.run({ ...h.base, precondition: { frameSeqAtLeast: 6, timeoutMs: 1000 } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.calls.executed.length, 0);
    assert.equal(h.calls.waiters.length, 1);
    h.calls.waiters[0].set({ frameSeq: 6, capturedAt: 1000, complete: true, stale: false, dirtyRects: [] });
    h.calls.waiters[0].resolve({ frameSeq: 6, capturedAt: 1000, complete: true, stale: false, dirtyRects: [] });
    const result = await running;
    assert.equal(result.outcome, 'confirmed');
    assert.equal(h.calls.executed.length, 2);
});

test('a precondition that never becomes true times out without executing anything', async () => {
    let t = 1000;
    const runtime = createBatchRuntime({
        clock: () => t,
        execute: async () => { throw new Error('must not execute'); },
        frameSource: {
            latest: () => ({ frameSeq: 5, capturedAt: 1000, complete: true, stale: false, dirtyRects: [] }),
            waitAfter: () => { t += 30; return Promise.resolve(null); },
        },
        release: () => {},
        frameAfterWaitMs: 0,
    });
    const result = await runtime.run({
        batchId: 'precondition-1',
        generation: 1,
        mode: 'fast',
        tier: 'pro',
        entitlementCurrent: true,
        timeoutMs: 2000,
        actions: [{ opId: 'a1', kind: 'click' }],
        precondition: { frameSeqAtLeast: 9, timeoutMs: 120 },
    });
    assert.equal(result.outcome, 'precondition-timeout');
    assert.equal(result.actions.length, 0);
});

test('cancellation stops the remainder, marks the in-flight result and requests release', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const h = setup({
        execute: async (action) => {
            if (action.opId === 'a1') { await gate; return confirmed(1100); }
            return confirmed(1100);
        },
    });
    const running = h.runtime.run(h.base);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.runtime.cancel('batch-1', 'owner-takeover'), true);
    release();
    const result = await running;
    assert.equal(result.outcome, 'cancelled');
    assert.equal(result.cancelled, true);
    assert.deepEqual(result.actions.map((a) => a.status), ['EXECUTED', 'SKIPPED']);
    assert.equal(h.calls.released.length, 1);
    assert.equal(h.calls.executed.length, 1);
});

test('overall deadline marks unstarted actions TIMEOUT and reports timeout, not success', async () => {
    const h = setup({
        execute: async () => { h.setNow(1200); return confirmed(1100); },
    });
    const result = await h.runtime.run({ ...h.base, timeoutMs: 100 });
    assert.equal(result.outcome, 'timeout');
    assert.deepEqual(result.actions.map((a) => a.status), ['EXECUTED', 'TIMEOUT']);
    assert.equal(result.ok, false);
});

test('expired actions are refused before execution and cannot confirm a batch', async () => {
    const h = setup();
    const actions = [{ opId: 'a1', kind: 'click', expiresAtMs: 900 }, { opId: 'a2', kind: 'key' }];
    const result = await h.runtime.run({ ...h.base, actions, onError: 'continue' });
    assert.deepEqual(result.actions.map((a) => a.status), ['EXPIRED', 'EXECUTED']);
    assert.equal(result.outcome, 'partial');
    assert.equal(h.calls.executed.length, 1);
});

test('frameSeqAfter is withheld for stale, older, or missing frames', async () => {
    const h = setup({
        execute: async () => { h.setFrame({ frameSeq: 9, stale: true }); return confirmed(1100); },
    });
    const result = await h.runtime.run(h.base);
    assert.equal(result.outcome, 'confirmed');
    assert.equal(result.frameSeqAfter, null);
});

test('ordinary fast and expired entitlements are denied before any action', async () => {
    const h = setup();
    const ordinary = await h.runtime.run({ ...h.base, tier: 'ordinary' });
    assert.equal(ordinary.code, 'ENTITLEMENT_REQUIRED');
    assert.equal(ordinary.ok, false);
    const expired = await h.runtime.run({ ...h.base, tier: 'expired', entitlementCurrent: false });
    assert.equal(expired.code, 'ENTITLEMENT_REQUIRED');
    assert.equal(h.calls.executed.length, 0);
});

test('the whole batch is validated before the first action', async () => {
    const h = setup();
    const duplicate = await h.runtime.run({ ...h.base, actions: [{ opId: 'a1', kind: 'click' }, { opId: 'a1', kind: 'key' }] });
    assert.equal(duplicate.code, 'INVALID_BATCH');
    assert.equal(h.calls.executed.length, 0);
    const tooMany = await h.runtime.run({ ...h.base, actions: Array.from({ length: 41 }, (_, i) => ({ opId: `a${i}`, kind: 'click' })) });
    assert.equal(tooMany.code, 'INVALID_BATCH');
});

test('a second run of the same active batch is refused, and completes once', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const h = setup({ execute: async () => { await gate; return confirmed(1000); } });
    const running = h.runtime.run(h.base);
    await new Promise((resolve) => setImmediate(resolve));
    const second = await h.runtime.run(h.base);
    assert.equal(second.code, 'BATCH_ALREADY_ACTIVE');
    release();
    await running;
    assert.equal(h.runtime.state().completed, 1);
    assert.equal(h.runtime.state().active.length, 0);
});
