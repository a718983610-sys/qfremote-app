'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Bridge } = require('../src/bridge.js');
const { decideFastLane, claimFromProState, mintTicket, verifyTicket } = require('../src/fast-lane-gate.js');
const { createFastSession } = require('../src/fast-session.js');
const { handleHostOp } = require('../host/qf-host-receipt.js');

const SECRET = 'test-secret-not-production';
const NOW = 1_700_000_000_000;

function httpOf(checked) {
    if (checked.ok) return 200;
    return checked.code === 'ENTITLEMENT_UNAVAILABLE' ? 503 : 403;
}

function click(opId) {
    return { opId, kind: 'click', x: 1, y: 1, space: 'screen', screenW: 100, screenH: 100 };
}

test('ordinary, expired, revoked, and forged tickets are not a fast open', () => {
    const routes = fs.readFileSync(path.join(__dirname, '../src/ai-fast-routes.js'), 'utf8');
    assert.match(routes, /checked\.code === 'ENTITLEMENT_UNAVAILABLE' \? 503 : 403/);

    const probes = [
        ['no-ticket', undefined, SECRET, 'FAST_LANE_PRO_REQUIRED', 403],
        ['header-x-pro', 'x-pro', SECRET, 'FAST_LANE_PRO_REQUIRED', 403],
        ['body-proActive', 'proActive:true', SECRET, 'FAST_LANE_PRO_REQUIRED', 403],
        ['old-string', 'tok_old_plain', SECRET, 'FAST_LANE_PRO_REQUIRED', 403],
        ['missing-secret', 'any-ticket', '', 'ENTITLEMENT_UNAVAILABLE', 503],
        ['short-secret', 'any-ticket', 'short-secret', 'ENTITLEMENT_UNAVAILABLE', 503],
    ];
    for (const [name, ticket, secret, code, status] of probes) {
        const checked = verifyTicket(ticket, secret, NOW);
        assert.equal(checked.ok, false, name);
        assert.equal(checked.code, code, name);
        assert.equal(checked.fast, undefined, name);
        assert.equal(httpOf(checked), status, name);
    }

    const ordinary = decideFastLane({ source: 'license', proActive: true, permanent: false, proUntil: null }, NOW);
    assert.equal(ordinary.allow, false);
    assert.equal(ordinary.fast, false);
    assert.equal(ordinary.code, 'FAST_LANE_PRO_REQUIRED');
    const headerClaim = decideFastLane({ proActive: true, source: 'header' }, NOW);
    assert.equal(headerClaim.code, 'FAST_LANE_PRO_REQUIRED');
    assert.equal(headerClaim.fast, false);

    const expired = verifyTicket(mintTicket(claimFromProState({ proUntil: NOW - 1 }, NOW, { ttlMs: 60000 }), SECRET), SECRET, NOW);
    assert.equal(expired.ok, false);
    assert.equal(expired.code, 'FAST_LANE_PRO_REQUIRED');
    assert.equal(httpOf(expired), 403);

    const revoked = verifyTicket(mintTicket(claimFromProState({ permanent: true, revoked: true }, NOW), SECRET), SECRET, NOW);
    assert.equal(revoked.ok, false);
    assert.equal(revoked.code, 'FAST_LANE_REVOKED');
    assert.equal(httpOf(revoked), 403);

    const live = mintTicket(claimFromProState({ permanent: true }, NOW, { account: 'fixture', deviceId: 'dev-1' }), SECRET);
    const forged = live.slice(0, -1) + (live.endsWith('a') ? 'b' : 'a');
    const badSig = verifyTicket(forged, SECRET, NOW);
    assert.equal(badSig.ok, false);
    assert.equal(badSig.code, 'FAST_LANE_PRO_REQUIRED');
    assert.equal(httpOf(badSig), 403);
});

test('a valid Pro ticket can open fast, but snapshot transport and a missing host receipt are not success', async () => {
    const claim = claimFromProState({ permanent: true }, NOW, { account: 'fixture', deviceId: 'dev-1' });
    const checked = verifyTicket(mintTicket(claim, SECRET), SECRET, NOW);
    assert.equal(checked.ok, true);
    assert.equal(httpOf(checked), 200);

    const fast = createFastSession({
        claim: checked.claim,
        now: () => NOW,
        deviceId: 'dev-1',
        sessionId: 's',
        hostReceipt: () => null,
        sendInput: async () => ({ ok: true, status: 'SENT_UNCONFIRMED' }),
    });
    const frames = fast.open();
    assert.equal(frames.fast, true);
    assert.equal(frames.video, false);
    assert.equal(frames.continuousFrames,true);
    assert.equal(frames.code, 'pro');
    fast.setTransport('snapshot');
    const compat = createFastSession({
        claim: checked.claim,
        now: () => NOW,
        transport: 'snapshot',
        hostReceipt: () => null,
        sendInput: async () => ({ ok: true, status: 'SENT_ACCEPTED' }),
    });
    const opened = compat.open();
    assert.equal(opened.ok, true);
    assert.equal(opened.fast, true);
    assert.equal(opened.video, false);
    assert.equal(opened.code, 'SNAPSHOT_NOT_VIDEO');
    const started = Date.now();
    const missed = await compat.runOp(click('pro-miss'));
    assert.ok(Date.now() - started < 50);
    assert.equal(missed.ok, false);
    assert.equal(missed.code, 'RECEIPT_NOT_HOST');
    assert.notEqual(missed.receiptStatus, 'executed');

    const fake = handleHostOp({ type: 'qfHostOp', opId: 'fake' }, () => ({ ok: true, status: 'SENT_ACCEPTED' }));
    assert.equal(fake.receipt.status, 'rejected');
    assert.equal(fake.receipt.accepted, false);
});

test('ordinary snapshot does not arm the 200ms host wait, and fast without a receipt is timeout', async () => {
    const ordinary = createFastSession({
        tier: 'snapshot',
        hostReceipt: () => null,
        sendInput: async () => ({ ok: true, status: 'SENT_UNCONFIRMED' }),
    });
    const opened = ordinary.open();
    assert.equal(opened.fast, false);
    assert.equal(opened.code, 'SNAPSHOT_NOT_VIDEO');
    const t0 = Date.now();
    const result = await ordinary.runOp(click('ord-1'));
    assert.ok(Date.now() - t0 < 50);
    assert.equal(result.ok, false);
    assert.equal(result.fast, false);
    assert.equal(result.code, 'RECEIPT_NOT_HOST');

    const bridge = new Bridge({
        tokensPath: '/tmp/qfr-device-fast-unused-tokens.json',
        auditDir: '/tmp/qfr-device-fast-unused-audit',
        outboxPath: '/tmp/qfr-device-fast-unused-outbox.json',
        acksPath: '/tmp/qfr-device-fast-unused-acks.json',
        sockPath: '/tmp/qfr-device-fast-unused.sock',
        tcpPort: 0,
    });
    bridge._hostReceiptDeadlineMs = 40;
    const snap = bridge.hostReceiptFor({ opId: 'snap-1', tier: 'snapshot' });
    assert.equal(bridge._hostReceipts.get('snap-1').timer, null);
    const snapStart = Date.now();
    bridge._finishHostReceipt('snap-1', null);
    assert.equal(await snap, null);
    assert.ok(Date.now() - snapStart < 50);

    const fastStart = Date.now();
    const pending = bridge.hostReceiptFor({ opId: 'fast-1', tier: 'fast' });
    assert.ok(bridge._hostReceipts.get('fast-1').timer);
    const early = await Promise.race([
        pending.then(() => 'settled'),
        new Promise((resolve) => setTimeout(() => resolve('waiting'), 15)),
    ]);
    assert.equal(early, 'waiting');
    const timed = await pending;
    assert.equal(timed.status, 'timeout');
    assert.equal(timed.accepted, false);
    assert.ok(Date.now() - fastStart >= 35);
    assert.notEqual(timed.status, 'executed');
});
