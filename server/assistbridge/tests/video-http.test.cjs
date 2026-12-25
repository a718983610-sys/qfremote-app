'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createVideoService } = require('../src/video-service');
const { createVideoHttpAdapter } = require('../src/video-http');
const { signReceipt, signAck } = require('../src/host-receipt');
const { solidJpeg, realCodec } = require('./helpers.cjs');

const KEY = Buffer.alloc(32, 5);

function request(base, method, path, { token, body } = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(path, base);
        const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
        const req = http.request({
            hostname: url.hostname,
            port: url.port,
            path: url.pathname + url.search,
            method,
            headers: {
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
            },
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = text.length ? JSON.parse(text) : null; } catch { /* stream data */ }
                resolve({ status: res.statusCode, headers: res.headers, text, json });
            });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

function openStream(base, token, sessionId, mode) {
    return request(base, 'POST', '/session', { token, body: { sessionId, deviceId: 'device-1', generation: 1, mode } });
}

function readStream(base, path, token, { until = 1, timeoutMs = 2000 } = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(path, base);
        const req = http.get({ hostname: url.hostname, port: url.port, path: url.pathname + url.search, headers: { Authorization: `Bearer ${token}` } });
        let text = '';
        const timer = setTimeout(() => { req.destroy(); reject(new Error('stream read timeout')); }, timeoutMs);
        req.on('response', (res) => {
            res.on('data', (chunk) => {
                text += chunk.toString('utf8');
                if ((text.match(/\n/g) || []).length >= until) {
                    clearTimeout(timer);
                    resolve({ status: res.statusCode, headers: res.headers, text, destroy: () => req.destroy(), response: res });
                }
            });
            res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode, headers: res.headers, text, ended: true }); });
        });
        req.on('error', (error) => { clearTimeout(timer); reject(error); });
    });
}

test('HTTP surface: fail-closed auth, snapshot downgrade, frame wait, run/frame streaming and batch', async (t) => {
    let now = 10000;
    const calls = { keyframes: [] };
    const service = createVideoService({
        clock: () => now,
        authorize: ({ token }) => token === 'tok-pro' ? { ok: true, tier: 'pro', entitlementCurrent: true }
            : token === 'tok-ord' ? { ok: true, tier: 'ordinary', entitlementCurrent: true }
                : { ok: false, code: 'TOKEN_UNBOUND' },
        codec: realCodec,
        receiptKey: () => KEY,
        sendHostOp: async (session, request) => {
            const ack = { opId: request.opId, sessionId: session.sessionId, generation: session.generation, nonce: request.nonce, ackedAtMs: now };
            await service.onHostAck(session.sessionId, { ...ack, hmac: signAck(KEY, ack) });
            const receipt = { opId: request.opId, sessionId: session.sessionId, generation: session.generation, nonce: request.nonce, executed: true, executedAtMs: now, resultCode: 'OK' };
            await service.onHostReceipt(session.sessionId, { ...receipt, hmac: signReceipt(KEY, receipt) });
        },
        requestKeyframe: (request) => calls.keyframes.push(request),
        releaseInput: () => {},
        config: { enabled: true, staleMs: 5000, abortMs: 10000, revalidateMs: 0 },
    });
    const adapter = createVideoHttpAdapter({ service, ticker: false, heartbeatMs: 2000, clock: () => now });
    const server = http.createServer((req, res) => { adapter.handle(req, res); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    t.after(() => { adapter.close(); server.close(); });

    assert.equal((await openStream(base, null, 's1', 'stream')).status, 401);
    const pro = await openStream(base, 'tok-pro', 's1', 'stream');
    assert.equal(pro.status, 200);
    assert.equal(pro.json.mode, 'stream');

    const timeout = await request(base, 'GET', '/session/s1/frame?afterSeq=0&waitMs=80', { token: 'tok-pro' });
    assert.equal(timeout.status, 200);
    assert.equal(timeout.json.timeout, true);
    assert.equal(timeout.json.code, 'FRAME_WAIT_TIMEOUT');

    service.onTile('s1', { x: 0, y: 0, w: 32, h: 32, seq: 0, jpeg: solidJpeg(32, 32, [30, 200, 30]) });
    const frame = await request(base, 'GET', '/session/s1/frame?afterSeq=0&waitMs=100', { token: 'tok-pro' });
    assert.equal(frame.status, 200);
    assert.equal(frame.json.frameSeq, 1);
    assert.equal(frame.json.codec, 'jpeg');
    assert.equal(frame.headers['x-bridge-frame-complete'], 'true');
    assert.ok(frame.json.data.length > 20);

    const stream = await readStream(base, '/session/s1/stream?format=ndjson', 'tok-pro', { until: 1 });
    assert.equal(stream.status, 200);
    const firstLine = JSON.parse(stream.text.split('\n')[0]);
    assert.equal(firstLine.event, 'frame');
    assert.equal(firstLine.frameSeq, 1);
    stream.destroy();

    const ordinary = await openStream(base, 'tok-ord', 's2', 'fast');
    assert.equal(ordinary.status, 200);
    assert.equal(ordinary.json.mode, 'snapshot');
    const refusedStream = await request(base, 'GET', '/session/s2/stream', { token: 'tok-ord' });
    assert.equal(refusedStream.status, 409);
    assert.equal(refusedStream.json.code, 'SNAPSHOT_ONLY');
    appSnapshot(service);
    const snapshot = await request(base, 'GET', '/session/s2/frame', { token: 'tok-ord' });
    assert.equal(snapshot.status, 200);
    assert.equal(snapshot.json.snapshot, true);

    const keyframe = await request(base, 'POST', '/session/s1/keyframe', { token: 'tok-pro' });
    assert.equal(keyframe.status, 202);
    assert.equal(calls.keyframes.at(-1).sessionId, 's1');

    const batch = await request(base, 'POST', '/session/s1/batch', {
        token: 'tok-pro',
        body: { batchId: 'b1', generation: 1, mode: 'fast', tier: 'pro', entitlementCurrent: true, actions: [{ opId: 'a1', kind: 'click' }] },
    });
    assert.equal(batch.status, 200);
    assert.equal(batch.json.outcome, 'confirmed');

    const unauthorized = await request(base, 'GET', '/session/s1/frame', { token: 'wrong' });
    assert.equal(unauthorized.status, 401);
    const missing = await request(base, 'GET', '/session/nope/frame', { token: 'tok-pro' });
    assert.equal(missing.status, 404);
});

function appSnapshot(service) {
    service.onTile('s2', { x: 0, y: 0, w: 32, h: 32, seq: 0, jpeg: solidJpeg(32, 32, [5, 5, 200]) });
}
