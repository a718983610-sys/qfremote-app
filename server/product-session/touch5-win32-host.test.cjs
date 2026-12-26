'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign, createHash, randomUUID } = require('node:crypto');
const { createWin32TouchHost } = require('./touch5-win32-host.cjs');

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const jwk = publicKey.export({ format: 'jwk' });
const hostKey = createHash('sha256').update(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])).digest('hex');
const binding = { account: 'A', device: 'D', session: 'S', revision: 'R', hostKey };

test('win32 host adapter routes relative touchpad actions to the performer and signs only real applied receipts', async () => {
    const seen = [];
    const host = createWin32TouchHost({
        binding, receiptPublicKey: publicKey,
        signReceipt: (bytes) => sign('sha256', bytes, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
        isAllowed: () => true,
        performer: { perform: async (action, data, signal) => { seen.push([action, data]); if (signal?.aborted) return null; return { applied: true, focus: 'editable' }; }, close() {} },
    });
    assert.ok(host);
    for (const [action, payload] of [
        ['move', { dx: 4, dy: -3 }], ['down', {}], ['up', {}], ['click', {}],
        ['dclick', {}], ['rclick', {}], ['wheel', { delta: -24, dx: 12 }],
    ]) {
        const op = { ...binding, id: randomUUID(), action, deadline: Date.now() + 3000 };
        const r = await host.execute(binding, op, payload, new AbortController().signal);
        assert.ok(r, action + ' should be signed executed receipt');
        assert.equal(r.status, 'applied');
        assert.equal(host.verify(binding, op, r, r, payload), true, action + ' receipt verifies');
    }
    assert.deepEqual(seen.map((s) => s[0]), ['move', 'down', 'up', 'click', 'dclick', 'rclick', 'wheel']);
    const copyOp = { ...binding, id: randomUUID(), action: 'copy', deadline: Date.now() + 3000 };
    assert.equal(await host.execute(binding, copyOp, {}, new AbortController().signal), null);
    assert.equal(seen.length, 7);
});

test('win32 host refuses a failed injection (no applied receipt from transport success alone)', async () => {
    const host = createWin32TouchHost({
        binding, receiptPublicKey: publicKey,
        signReceipt: (bytes) => sign('sha256', bytes, { key: privateKey, dsaEncoding: 'ieee-p1363' }),
        isAllowed: () => true,
        performer: { perform: async () => ({ applied: false, focus: 'other' }), close() {} },
    });
    const op = { ...binding, id: randomUUID(), action: 'click', deadline: Date.now() + 3000 };
    assert.equal(await host.execute(binding, op, {}, new AbortController().signal), null);
});
