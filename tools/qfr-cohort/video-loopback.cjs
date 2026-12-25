'use strict';

// Local loopback harness (NOT a real device, NOT field evidence).
//
// Wires the isolated service, a host sender and an in-process transport into one
// run so the full contract can be exercised without any network, account or real
// machine: tile -> composite -> stream -> batch -> qfHostOp -> injectInput ->
// qfHostAck + qfHostReceipt -> batch result -> disconnect release. Every report
// carries real_device:false and physical_release_verified:false.

const { createVideoService } = require('../../server/assistbridge/src/video-service');
const { createHostSender } = require('../../server/assistbridge/src/host-sender');
const { solidJpeg } = require('../../server/assistbridge/tests/helpers.cjs');

function createLoopback({ width = 64, height = 48, clock = () => 1000 } = {}) {
    const key = Buffer.alloc(32, 9);
    const sessionId = 'loopback-session';
    const generation = 1;
    const audit = { injected: [], sentAcks: [], receipts: [] };
    let service = null;

    const transport = {
        handlers: new Map(),
        on(type, handler) { this.handlers.set(type, handler); return () => this.handlers.delete(type); },
        async send(type, payload) {
            if (type === 'qfHostAck') {
                audit.sentAcks.push(payload);
                await service.onHostAck(sessionId, payload);
            } else if (type === 'qfHostReceipt') {
                audit.receipts.push(payload);
                await service.onHostReceipt(sessionId, payload);
            }
        },
        async deliver(request) {
            const handler = this.handlers.get('qfHostOp');
            if (!handler) throw new Error('host sender not installed');
            return handler(request);
        },
    };

    service = createVideoService({
        clock,
        authorize: () => ({ ok: true, tier: 'pro', entitlementCurrent: true }),
        codec: {
            decode: (bytes) => require('jpeg-js').decode(bytes, { useTArray: true, formatAsRGBA: true }),
            encode: (frame, quality) => require('jpeg-js').encode(frame, quality),
        },
        sendHostOp: async (session, request) => { await transport.deliver(request); },
        receiptKey: () => key,
        requestKeyframe: () => {},
        releaseInput: () => ({ cleanup: 'loopback' }),
        config: { enabled: true, staleMs: 5000, abortMs: 10000, revalidateMs: 0, receiptTtlMs: 1000, frameAfterWaitMs: 0 },
        onEvent: (event) => {
            if (event.kind === 'host-op-issued' || event.kind === 'host-op-sent' || event.kind === 'host-op-result') {
                audit[event.kind] = audit[event.kind] || [];
                audit[event.kind].push({ opId: event.opId, wallMs: Date.now() });
            }
        },
    });

    const sender = createHostSender({
        clock,
        transport,
        sharedSecret: key,
        sessionId,
        generation,
        injectInput: async (op) => {
            audit.injected.push(op);
            return { executed: true, executedAtMs: clock(), resultCode: 'OK' };
        },
    });
    sender.install();

    return { service, sender, transport, audit, sessionId, generation, width, height, key };
}

async function runLoopback({ width = 64, height = 48, actions = 5 } = {}) {
    let now = 1000;
    const clock = () => now;
    const h = createLoopback({ width, height, clock });
    const startedAt = now;
    const startedWallMs = Date.now();
    const keepAlive = setInterval(() => {}, 250);
    const phases = {};
    const opened = h.service.open({ sessionId: h.sessionId, deviceId: 'loopback-device', generation: h.generation, token: 'loopback-token', mode: 'stream' });
    phases.openMs = Date.now() - startedWallMs;
    const keyframe = { x: 0, y: 0, w: width, h: height, seq: 0, jpeg: solidJpeg(width, height, [90, 90, 90]) };
    h.service.onTile(h.sessionId, keyframe);
    now += 5;
    h.service.onTile(h.sessionId, { x: 4, y: 4, w: width, h: height, seq: 1, jpeg: solidJpeg(8, 8, [220, 30, 30]) });
    const firstFrame = h.service.hub.latest(h.sessionId, 0);
    phases.tilesMs = Date.now() - startedWallMs;

    const batchActions = [];
    for (let i = 0; i < actions; i += 1) {
        batchActions.push({ opId: `loop-${i}`, kind: i === 0 ? 'key' : 'click', payload: i === 0 ? { key: 'A', action: 'down' } : { x: 4 + i, y: 6 } });
    }
    const batch = await h.service.runBatch(h.sessionId, {
        batchId: 'loopback-batch',
        generation: h.generation,
        mode: 'fast',
        tier: 'pro',
        entitlementCurrent: true,
        timeoutMs: 5000,
        onError: 'stop',
        actions: batchActions,
    });
    phases.batchMs = Date.now() - startedWallMs;
    now += 5;
    h.service.hub.close(h.sessionId, 'loopback-disconnect');
    h.service.tick();
    await new Promise((resolve) => setTimeout(resolve, 40));
    phases.disconnectMs = Date.now() - startedWallMs;
    clearInterval(keepAlive);
    const released = h.audit.injected.filter((op) => op.kind === 'release' || (op.kind === 'key' && op.payload && op.payload.action === 'up'));

    return {
        label: 'LOCAL_LOOPBACK_NOT_FIELD_EVIDENCE',
        real_device: false,
        opened: { ok: opened.ok, mode: opened.mode, downgraded: opened.downgraded },
        firstFrame: firstFrame ? { width: firstFrame.width, height: firstFrame.height, frameSeq: firstFrame.frameSeq, codec: firstFrame.codec } : null,
        batch: {
            outcome: batch.outcome,
            confirmed: batch.confirmed,
            statuses: batch.actions.map((a) => a.status),
            frameSeqAfter: batch.frameSeqAfter,
        },
        receipts: {
            acked: h.audit.sentAcks.length,
            received: h.audit.receipts.length,
            executed: batch.actions.filter((a) => a.status === 'EXECUTED').length,
        },
        disconnect: {
            releaseCommands: released.length,
            physical_release_verified: false,
        },
        phases,
        elapsed_fake_ms: now - startedAt,
        note: 'in-process loopback with synthetic JPEG tiles; not a real host, account, device or timing sample',
    };
}

module.exports = { runLoopback, createLoopback };

if (require.main === module) {
    runLoopback().then((report) => {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    }).catch((error) => {
        process.stderr.write(`${error && error.stack}\n`);
        process.exitCode = 1;
    });
}
