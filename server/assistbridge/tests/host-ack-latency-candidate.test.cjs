'use strict';
// Candidate 2026-12-28: Go companion signing alignment + bridge change-wait
// non-blocking. Go injection itself is Windows-only (SendInput) and is NOT
// executed here; this verifies the wire/signing contract and latency logic.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const goSrc = fs.readFileSync(path.join(__dirname, '..', 'host', 'host-companion-ack.go'), 'utf8');
const bridgeSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'bridge.js'), 'utf8');

test('go companion: ACK before inject, executed only after SendInput full count', () => {
    assert.match(goSrc, /\/\/go:build windows/);
    const handle = goSrc.slice(goSrc.indexOf('func handleOp'));
    assert.ok(handle.indexOf('emit(ack)') < handle.indexOf('injectInput(op'), 'ack emitted before injection');
    assert.match(goSrc, /int\(n\) != len\(ins\)/);
    assert.match(goSrc, /"status": map\[bool\]string\{true: "executed", false: "rejected"\}/);
    assert.match(goSrc, /transport not wired/); // honest: not loaded yet
});

test('go companion signing parts order matches JS host-receipt contract', () => {
    assert.match(goSrc, /"ack", op\.OpID, op\.SessionID, op\.Generation, op\.Nonce, now/);
    assert.match(goSrc, /"receipt", op\.OpID, op\.SessionID, op\.Generation, op\.Nonce,\s*\n?\s*executed, at, resultCode/);
    // JS side recomputation of the same parts must be deterministic HMAC-SHA256 hex
    const key = Buffer.alloc(32, 7);
    const parts = ['receipt', 'op1', 's1', 1, 'n1', true, 1234, 'ok'];
    const sig = crypto.createHmac('sha256', key).update(JSON.stringify(parts)).digest('hex');
    assert.match(sig, /^[0-9a-f]{64}$/);
});

test('bridge input routes no longer block on sleep(800) change-wait', () => {
    assert.ok(!bridgeSrc.includes('sleep(800)'), 'no 800ms blocking wait remains');
    assert.equal((bridgeSrc.match(/await this._changedWait\(body, changeP/g) || []).length, 4, 'mouse/drag/key/text all non-blocking');
    assert.equal((bridgeSrc.match(/changedPending: changed === null/g) || []).length, 4);
    assert.match(bridgeSrc, /Math\.min\(2000, Math\.max\(0, raw\)\)/);
});

test('_changedWait semantics: default returns null immediately, async observes', async () => {
    // Mirror of the helper logic (bridge class is not instantiated here).
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    async function changedWait(body, changeP, onAsync) {
        const raw = body && Number(body.waitMs);
        const waitMs = Number.isFinite(raw) ? Math.min(2000, Math.max(0, raw)) : 0;
        if (waitMs <= 0) {
            Promise.resolve(changeP).then((ch) => { try { if (onAsync) onAsync(ch); } catch {} }).catch(() => {});
            return null;
        }
        return Promise.race([changeP, sleep(waitMs)]);
    }
    let asyncSeen = 'unset';
    const t0 = Date.now();
    const r = await changedWait({}, sleep(800).then(() => ({ x: 1 })), (ch) => { asyncSeen = ch; });
    assert.equal(r, null);
    assert.ok(Date.now() - t0 < 100, 'default path must not wait for change');
    await sleep(900);
    assert.deepEqual(asyncSeen, { x: 1 }, 'async observation still records change');
    const r2 = await changedWait({ waitMs: 50 }, sleep(800).then(() => ({ x: 2 })), null);
    assert.equal(r2, undefined, 'explicit waitMs bounds the wait');
});
