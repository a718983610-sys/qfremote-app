'use strict';
// Host input-lock receipt tests (cmd 87, live-proven 2026-12-14).
// Fake relay only; no network. Exit 0 = all PASS.
const assert = require('node:assert');
const { KvmSession, makeEnc } = require('../src/kvm');

const NODE = 'node//' + 'A'.repeat(64);
let passed = 0;
function check(name, fn) { return Promise.resolve().then(fn).then(() => { passed++; console.log('PASS', name); }); }

// Fake agent: holds lock state, answers cmd 87 query/set with 5-byte reply
// unless behaviour overrides say otherwise.
function makeSession(opts = {}) {
    const receipts = [];
    const kvm = new KvmSession({ nodeid: NODE, creds: {}, inputLockTimeoutMs: opts.timeoutMs ?? 300,
        onInputLockReceipt: (r) => receipts.push(r), recoverInputLock: !!opts.recover });
    const agent = { locked: !!opts.initialLocked, sent: [], mode: opts.mode || 'normal' };
    kvm.relay = {
        sendBinary(buf) {
            agent.sent.push(Buffer.from(buf));
            const cmd = (buf[0] << 8) + buf[1];
            if (cmd === 87) {
                const tail = buf[4];
                if (agent.mode === 'silent') return Promise.resolve({ status: 'SENT_ACCEPTED' });
                if (tail === 0x01 || tail === 0x00) {
                    if (agent.mode !== 'reject') agent.locked = tail === 0x01;
                    if (agent.mode === 'set-silent') return Promise.resolve({ status: 'SENT_ACCEPTED' });
                }
                const reply = Buffer.from([0x00, 87, 0x00, 0x05, agent.locked ? 1 : 0]);
                setTimeout(() => kvm._onRelay(reply, true), 5);
            }
            return Promise.resolve({ status: 'SENT_ACCEPTED' });
        },
        sendText() {}, close() {},
    };
    kvm.ctrl = { close() {} };
    return { kvm, agent, receipts };
}

(async () => {
    await check('enc frames', () => {
        const enc = makeEnc(false);
        assert.deepStrictEqual([...enc.inputLockSet(true)], [0, 87, 0, 5, 1]);
        assert.deepStrictEqual([...enc.inputLockSet(false)], [0, 87, 0, 5, 0]);
        assert.deepStrictEqual([...enc.inputLockQuery()], [0, 87, 0, 5, 2]);
    });
    await check('lock effective with baseline query first', async () => {
        const { kvm, agent, receipts } = makeSession();
        const r = await kvm.inputLockSet(true);
        assert.strictEqual(r.outcome, 'effective'); assert.strictEqual(r.baseline, false);
        assert.strictEqual(r.locked, true); assert.strictEqual(kvm.inputLocked, true);
        assert.strictEqual(agent.sent[0][4], 0x02); assert.strictEqual(agent.sent[1][4], 0x01);
        assert.strictEqual(receipts.length, 1);
        const r2 = await kvm.inputLockSet(false);
        assert.strictEqual(r2.outcome, 'effective'); assert.strictEqual(kvm.inputLocked, false);
    });
    await check('already in state: effective without set frame', async () => {
        const { kvm, agent } = makeSession({ initialLocked: true });
        const r = await kvm.inputLockSet(true);
        assert.strictEqual(r.outcome, 'effective'); assert.strictEqual(r.alreadyInState, true);
        assert.strictEqual(agent.sent.length, 1); assert.strictEqual(agent.sent[0][4], 0x02);
    });
    await check('rejected: reply does not flip', async () => {
        const { kvm } = makeSession({ mode: 'reject' });
        const r = await kvm.inputLockSet(true);
        assert.strictEqual(r.outcome, 'rejected'); assert.strictEqual(r.locked, false);
    });
    await check('timeout: baseline silent', async () => {
        const { kvm } = makeSession({ mode: 'silent', timeoutMs: 80 });
        const r = await kvm.inputLockSet(true);
        assert.strictEqual(r.outcome, 'timeout'); assert.strictEqual(r.detail, 'baseline-query-timeout');
    });
    await check('timeout: set reply silent', async () => {
        const { kvm } = makeSession({ mode: 'set-silent', timeoutMs: 80 });
        const r = await kvm.inputLockSet(true);
        assert.strictEqual(r.outcome, 'timeout'); assert.strictEqual(r.detail, 'set-reply-timeout');
        assert.strictEqual(r.baseline, false);
    });
    await check('serialized: concurrent ops do not cross replies', async () => {
        const { kvm } = makeSession();
        const [a, b] = await Promise.all([kvm.inputLockSet(true), kvm.inputLockSet(false)]);
        assert.strictEqual(a.outcome, 'effective'); assert.strictEqual(a.locked, true);
        assert.strictEqual(b.outcome, 'effective'); assert.strictEqual(b.locked, false);
        assert.ok(b.seq > a.seq);
    });
    await check('close force-unlocks owned lock', async () => {
        const { kvm, agent } = makeSession();
        await kvm.inputLockSet(true);
        assert.strictEqual(agent.locked, true);
        await kvm.close();
        assert.strictEqual(agent.locked, false);
        assert.strictEqual(kvm.lastInputLockReceipt.reason, 'session-close');
        assert.strictEqual(kvm.lastInputLockReceipt.outcome, 'effective');
    });
    await check('recovery: persisted lock force-unlocked on first query reply', async () => {
        const { kvm, agent, receipts } = makeSession({ initialLocked: true, recover: true });
        kvm._onRelay(Buffer.from([0, 87, 0, 5, 1]), true); // init query reply
        await new Promise((r) => setTimeout(r, 60));
        assert.strictEqual(agent.locked, false);
        assert.ok(receipts.some((r) => r.reason === 'recovery' && r.outcome === 'effective'));
    });
    await check('recovery-clear: already unlocked clears record', async () => {
        const { kvm, receipts } = makeSession({ initialLocked: false, recover: true });
        kvm._onRelay(Buffer.from([0, 87, 0, 5, 0]), true);
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(receipts.some((r) => r.reason === 'recovery-clear' && r.outcome === 'effective'));
    });
    console.log(`ALL PASS (${passed})`);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
