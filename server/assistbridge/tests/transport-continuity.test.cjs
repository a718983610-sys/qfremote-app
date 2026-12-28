'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { WS } = require('../src/ws-client');

function open(head, opts = {}) {
    const frames = [];
    const socket = Object.assign(new EventEmitter(), {
        setNoDelay(v) { this.immediate = v; },
        write(d, cb) { frames.push(d); if (cb) cb(); },
        destroy() { this.destroyed = true; this.emit('close'); },
        end() { this.destroy(); },
    });
    const ws = new WS(socket, head, { pingEnabled: false, ...opts });
    return { ws, socket, frames };
}

test('the heartbeat survives unsigned timestamp and counter wrap, one deadline per probe', t => {
    const { ws, socket, frames } = open();
    t.after(() => ws.terminate());
    t.mock.method(Date, 'now', () => 0x1fedcba98);
    ws._pingSeq = 0xffffffff;
    ws._sendPing();
    const timer = ws._pongTimer;
    ws._sendPing();
    assert.equal(ws._pongTimer, timer);
    assert.equal(socket.immediate, true);
    assert.equal(frames.length, 1);
    const wire = frames[0];
    const payload = Buffer.from(wire.subarray(6));
    for (let i = 0; i < 8; i++) payload[i] ^= wire[2 + (i & 3)];
    assert.equal(payload.readUInt32BE(0), 0);
    assert.equal(payload.readUInt32BE(4), 0xfedcba98);
    socket.emit('data', Buffer.concat([Buffer.from([0x8a, 8]), payload]));
    assert.equal(ws.getStats().pingPending, false);
    assert.equal(ws._pongTimer, null);
});

test('pair and size delivered with the upgrade are preserved in order exactly once', () => {
    const { ws, socket } = open(Buffer.from([0x81, 1, 99, 0x82]));
    socket.emit('data', Buffer.from([2, 7, 8]));
    const seen = [];
    ws.onmessage = (d, binary) => seen.push(binary ? [...d] : d);
    ws.onmessage = () => assert.fail('duplicate');
    assert.deepEqual(seen, ['c', [7, 8]]);
    assert.equal(ws._earlyBytes, 0);
    ws.terminate();
});

test('split jumbo WS frames preserve data across following packets and interleaved ping', () => {
    const { ws, socket, frames } = open();
    const seen = [];
    ws.onmessage = d => seen.push(d);
    const payload = Buffer.alloc(1024 * 1024, 93);
    const header = Buffer.alloc(10);
    header[0] = 0x02; header[1] = 127; header.writeBigUInt64BE(BigInt(payload.length), 2);
    const input = Buffer.concat([header, payload, Buffer.from([0x89, 1, 55, 0x80, 1, 94, 0x82, 1, 95])]);
    for (let i = 0; i < input.length; i += 513) socket.emit('data', input.subarray(i, i + 513));
    assert.equal(seen.length, 2);
    assert.deepEqual(seen[0], Buffer.concat([payload, Buffer.from([94])]));
    assert.deepEqual(seen[1], Buffer.from([95]));
    assert.equal(frames[0][0], 0x8a);
    assert.equal(ws._partial, null);
    assert.equal(ws.buf.length, 0);
    assert.equal(ws.fragBytes, 0);
    ws.terminate();
});

test('fragment limits span the whole message, close frees partial state', () => {
    const { ws, socket } = open(Buffer.from([2, 1, 1]));
    const header = Buffer.alloc(10);
    header[0] = 0x80; header[1] = 127; header.writeBigUInt64BE(64n * 1024n * 1024n, 2);
    socket.emit('data', header);
    assert.equal(ws.closed, true);
    assert.equal(ws.fragChunks.length, 0);
    assert.equal(ws.buf.length, 0);
});
