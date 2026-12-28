'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { KvmSession } = require('../src/kvm');
const { startFakeMc } = require('./fake-mc-server');

const opening = { initialQuietMs: 0, settleQuietMs: 50 };
const nodeid = 'node//faketarget';

async function fixture(t) {
    const mc = await startFakeMc({ nodeid });
    const kvm = new KvmSession({ nodeid, creds: { user: 'test', pass: 'test' }, base: mc.base });
    t.after(async () => { await kvm.close(); await mc.close(); });
    return { mc, kvm };
}

test('real loopback accepts reversed control replies and verifies refresh without waiting for desktop silence', async t => {
    const { mc, kvm } = await fixture(t);
    mc.cfg.authcookieDelayMs = 35;
    await kvm.connect();
    const relay = [...mc.stats.openRelay][0];
    // A changing desktop cannot satisfy the old 500 ms pre-refresh silence.
    const pump = setInterval(() => relay.sendBinary(Buffer.from([0, 3, 0, 9, 0, 2, 0, 3, 1])), 15);
    t.after(() => clearInterval(pump));
    const start = performance.now();
    await kvm.settleInitialFrame({ ...opening, timeoutMs: 1500 });
    assert.ok(performance.now() - start < 1000);
    assert.equal(kvm.ctrlWaiters.length, 0);
    assert.equal(kvm._refreshAttemptSeq, 1);
    assert.equal(kvm._refreshWaiters.length, 0);
    assert.ok(kvm.snapshot().lastRefreshVerifiedAt);
    assert.equal(kvm.snapshot().frameComplete, false, 'quiet snapshot contract still enforced');
    assert.equal(kvm._openingWaiters.size, 0);
});

for (const channel of ['control', 'relay']) {
    test(channel + ' loss during opening immediately cancels remaining work', async t => {
        const { mc, kvm } = await fixture(t);
        if (channel === 'control') mc.cfg.authcookieDelayMs = 1500;
        else mc.cfg.pairDelayMs = 1500;
        const set = channel === 'control' ? mc.stats.openControl : mc.stats.openRelay;
        const attempt = kvm.connect();
        const rejection = assert.rejects(attempt, /CONTROL_FAIL|RELAY_CLOSED/);
        const deadline = performance.now() + 3000;
        while (!set.size && performance.now() < deadline) await delay(5);
        assert.equal(set.size, 1);
        const start = performance.now();
        for (const conn of set) conn.socket.destroy();
        await rejection;
        assert.ok(performance.now() - start < 900);
        assert.equal(kvm.isTransportDestroyed(), true);
        assert.equal(kvm.ctrlWaiters.length, 0);
        assert.equal(kvm.rttWaiters.size, 0);
    });
}

test('a quiet agent gets exactly one refresh, and an origin strip cannot verify it', async () => {
    const kvm = new KvmSession({ nodeid });
    kvm.screenW = 100; kvm.screenH = 100;
    let sent = 0;
    const feed = h => {
        const tile = Buffer.alloc(24);
        tile.writeUInt16BE(3); tile.writeUInt16BE(tile.length, 2);
        Buffer.from([255,216,255,192,0,8,8,0,h,0,100,1,255,217]).copy(tile, 8);
        kvm._feedBinary(tile);
    };
    kvm.relay = { sendBinary: async buf => {
        assert.equal(buf.readUInt16BE(0), 6);
        sent++;
        setImmediate(() => {
            feed(25);
            assert.equal(kvm._refreshWaiters.length, 1);
            assert.equal(kvm._lastFullFrameSeq, null);
            feed(100);
        });
        return { status: 'SENT_ACCEPTED' };
    } };
    await kvm.settleInitialFrame(opening);
    assert.equal(sent, 1);
    assert.equal(kvm._lastFullFrameSeq, 1);
    assert.equal(kvm.snapshot().frameFresh, true);
});

test('abort before the first tile cancels the proactive refresh and every waiter', async () => {
    const kvm = new KvmSession({ nodeid });
    const ctrl = new AbortController();
    const attempt = kvm.settleInitialFrame({ ...opening, signal: ctrl.signal });
    ctrl.abort();
    await assert.rejects(attempt, { code: 'ABORT_ERR' });
    assert.equal(kvm._openingWaiters.size, 0);
    assert.equal(kvm._refreshWaiters.length, 0);
});
