'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { snapshotResponse } = require('../src/frame-assembler');
const jpeg = fs.readFileSync(path.join(__dirname, '../../../qa/n2-isolated/sample.jpg'));
function read(changes = {}, query = {}) {
    return snapshotResponse({
        jpeg, sessionGeneration: 2, frameComplete: true, frameFresh: true, stale: false,
        width: 64, height: 64, ...changes,
    }, query);
}
function unknown(changes) {
    const { headers } = read(changes, { q: 90 });
    assert.equal(headers['X-Bridge-Frame-Quality'], 'unknown');
    assert.equal(headers['X-Bridge-Frame-Parameters'], 'unavailable');
    for (const k of ['Encoded-Width', 'Encoded-Height', 'Jpeg-Dqt-DC', 'Jpeg-Dqt-Sha256']) {
        assert.equal(headers['X-Bridge-' + k], undefined);
    }
}
test('snapshot reports only JPEG frame header observations, never a nominal or requested quality', () => {
    const out = read({}, { maxw: 480, q: 90 });
    const h = out.headers;
    assert.equal(out.status, 'complete');
    assert.equal(out.jpeg, jpeg);
    assert.equal(h['X-Bridge-Frame-Parameters'], 'jpeg-sof0-dqt');
    assert.equal(h['X-Bridge-Encoded-Width'], '64');
    assert.equal(h['X-Bridge-Encoded-Height'], '64');
    assert.equal(h['X-Bridge-Jpeg-Dqt-DC'], '0:8,1:9');
    assert.match(h['X-Bridge-Jpeg-Dqt-Sha256'], /^[a-f0-9]{64}$/);
    assert.equal(h['X-Bridge-Requested-Q'], '90');
    assert.equal(h['X-Bridge-Frame-Quality'], 'unknown');
    assert.equal(h['X-Bridge-Session-Generation'], '2');
    assert.equal(read({}, { q: 30 }).headers['X-Bridge-Jpeg-Dqt-Sha256'], h['X-Bridge-Jpeg-Dqt-Sha256']);
});
test('DQT is read from the frame itself; no previous observation survives a table change', () => {
    const next = Buffer.from(jpeg);
    next[next.indexOf(Buffer.from([0xff, 0xdb])) + 5] = 12;
    const altered = read({ jpeg: next }).headers;
    assert.equal(altered['X-Bridge-Jpeg-Dqt-DC'], '0:12,1:9');
    assert.notEqual(altered['X-Bridge-Jpeg-Dqt-Sha256'], read().headers['X-Bridge-Jpeg-Dqt-Sha256']);
});
test('no live parameter claim for missing, stale, partial, unbound or wrong-sized frames', () => {
    for (const changes of [{ jpeg: null }, { frameFresh: false }, { stale: true }, { frameComplete: false },
        { sessionGeneration: null }, { sessionGeneration: 0 }, { width: 63 }, { height: 65 }]) unknown(changes);
});
test('incomplete, oversized and unsupported markers leave the existing response usable', () => {
    for (let length = 0; length < jpeg.length; length++) unknown({ jpeg: jpeg.subarray(0, length) });
    for (const [marker, offset, value] of [
        [0xdb, 3, 1], [0xdb, 4, 4], [0xdb, 5, 0], [0xc0, 1, 0xc2], [0xc0, 12, 3], [0xda, 4, 0],
    ]) {
        const altered = Buffer.from(jpeg);
        altered[altered.indexOf(Buffer.from([0xff, marker])) + offset] = value;
        unknown({ jpeg: altered });
    }
    const large = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, 0xff, 0xff]), Buffer.alloc(65533), jpeg.subarray(2)]);
    unknown({ jpeg: large });
});
test('existing snapshot route carries header readings only for its current generation, without refresh', async () => {
    const { Bridge } = require('../src/bridge');
    const snap = { jpeg, width: 64, height: 64, frameFresh: true, stale: false, frameComplete: true, sessionGeneration: 2 };
    const session = { id: 'fixture', generation: 2, state: 'live', counters: { snapshot: 0 }, kvm: { snapshot: () => snap } };
    const bridge = Object.assign(Object.create(Bridge.prototype), {
        session, snapshotChain: Promise.resolve(), cfg: { snapshotRatePerSec: 1000 }, lastSnapshotAt: 0,
        _getSession: () => session, _isDisabled: () => false, _unifiedHealthAdapter: () => ({}),
        _auth: () => ({ ok: true, rec: { role: 'view', sessionId: session.id } }),
        _touch() {}, audit: { append() {} },
        _err(res, code) { res.writeHead(code, {}); },
    });
    async function fetchFixture(query) {
        const res = { writeHead(status, headers) { Object.assign(this, { status, headers }); }, end(bytes) { this.bytes = bytes; } };
        await bridge._routeSnapshot({}, res, session.id, new URL('http://fixture.invalid/?' + query));
        return res;
    }
    const fresh = await fetchFixture('q=85');
    assert.equal(fresh.status, 200);
    assert.equal(fresh.bytes, jpeg);
    assert.equal(fresh.headers['X-Bridge-Frame-Parameters'], 'jpeg-sof0-dqt');
    assert.equal(fresh.headers['X-Bridge-Frame-Quality'], 'unknown');
    const cached = await fetchFixture('hash=' + fresh.headers['X-Bridge-Frame-Sha256']);
    assert.equal(cached.status, 304);
    assert.equal(cached.bytes, undefined);
    assert.equal(cached.headers['X-Bridge-Jpeg-Dqt-DC'], '0:8,1:9');
    snap.sessionGeneration = 1;
    const old = await fetchFixture('q=85');
    assert.equal(old.status, 409);
    assert.equal(old.headers['X-Bridge-Frame-Parameters'], undefined);
    assert.equal(old.bytes, undefined);
});
