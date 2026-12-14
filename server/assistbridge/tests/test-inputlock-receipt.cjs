'use strict';
// Host input-lock receipt tests (cmd 87, live-proven 2026-12-14).
// Fake relay only; no network. Exit 0 = all PASS.
const assert = require('node:assert');
const { KvmSession, makeEnc } = require('../src/kvm');
const { Bridge } = require('../src/bridge');

const NODE = 'node//' + 'A'.repeat(64);
let passed = 0;
function check(name, fn) { return Promise.resolve().then(fn).then(() => { passed++; console.log('PASS', name); }); }

// Fake agent: holds lock state, answers cmd 87 query/set with 5-byte reply
// unless behaviour overrides say otherwise.
function makeSession(opts = {}) {
    const receipts = [];
    const kvm = new KvmSession({ nodeid: NODE, creds: {}, inputLockTimeoutMs: opts.timeoutMs ?? 300,
        onInputLockReceipt: (r) => receipts.push(r), recoverInputLock: !!opts.recover,
        onInputLockIntent: opts.onIntent || null, onInputLockDiscard: opts.onDiscard || null });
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

    await check('intent persisted before lock frame; intent failure sends nothing', async () => {
        const order = [];
        const a = makeSession({ onIntent: () => order.push('intent') });
        const orig = a.kvm.relay.sendBinary.bind(a.kvm.relay);
        a.kvm.relay.sendBinary = (buf) => { if (buf[4] === 0x01) order.push('lock-frame'); return orig(buf); };
        const r = await a.kvm.inputLockSet(true);
        assert.strictEqual(r.outcome, 'effective'); assert.deepStrictEqual(order, ['intent', 'lock-frame']);
        const b = makeSession({ onIntent: () => { throw new Error('disk'); } });
        const r2 = await b.kvm.inputLockSet(true);
        assert.strictEqual(r2.outcome, 'error'); assert.strictEqual(r2.detail, 'intent-persist-failed');
        assert.ok(!b.agent.sent.some((f) => f[4] === 0x01)); assert.strictEqual(b.agent.locked, false);
    });
    await check('already-locked by other: not owned, close does not unlock', async () => {
        const { kvm, agent } = makeSession({ initialLocked: true });
        const r = await kvm.inputLockSet(true);
        assert.strictEqual(r.alreadyInState, true); assert.strictEqual(kvm._inputLockOwned, false);
        await kvm.close();
        assert.strictEqual(agent.locked, true);
        assert.ok(!agent.sent.some((f) => f[4] === 0x00));
    });
    await check('late reply after timeout: FIFO attribution broken, next op unknown, zero frames', async () => {
        const discards = [];
        const { kvm, agent } = makeSession({ mode: 'set-silent', timeoutMs: 80, onDiscard: (d) => discards.push(d) });
        const r = await kvm.inputLockSet(true); // set applied by agent, reply dropped
        assert.strictEqual(r.outcome, 'timeout'); assert.strictEqual(agent.locked, true);
        assert.strictEqual(r.needsManual, true);
        agent.mode = 'normal';
        const frames = agent.sent.length;
        const p = kvm.inputLockSet(false);
        setTimeout(() => kvm._onRelay(Buffer.from([0, 87, 0, 5, 1]), true), 10); // late reply
        const r2 = await p;
        // FIFO order can only guess attribution after a lost reply:
        // unknown, never effective, confirmed untouched, nothing sent.
        assert.strictEqual(r2.outcome, 'unknown'); assert.strictEqual(r2.locked, null);
        assert.strictEqual(r2.state, 'unknown'); assert.strictEqual(r2.needsManual, true);
        assert.strictEqual(agent.sent.length, frames); assert.strictEqual(agent.locked, true);
        assert.strictEqual(kvm._inputLockConfirmed, false);
        await new Promise((r) => setTimeout(r, 30)); // late reply lands after unknown receipt
        assert.ok(discards.length >= 1); assert.strictEqual(kvm._inputLockConfirmed, false);
    });
    await check('control gate: disabled/cooling/control-off refuse like mouse/key', () => {
        const b = Object.create(Bridge.prototype);
        b.cfg = { controlEnabled: false, disabledPath: '/nonexistent-xyz' }; b.coolingUntil = 0;
        assert.strictEqual(b._inputLockGate({}, { state: 'live' }).error, 'control-disabled');
        b.cfg.controlEnabled = true; b.coolingUntil = Date.now() + 60000;
        assert.strictEqual(b._inputLockGate({}, { state: 'live' }).error, 'cooling');
        b.coolingUntil = 0;
        assert.strictEqual(b._inputLockGate({}, { state: 'live' }), null);
        assert.strictEqual(b._inputLockGate({}, { state: 'opening' }).error, 'session-not-live');
    });

    // ---- round 2 (d61efd6 still not merged: three blockers) ----
    await check('timeout: state unknown, confirmed preserved, late discarded reply changes nothing', async () => {
        const discards = [];
        const { kvm, agent } = makeSession({ mode: 'set-silent', timeoutMs: 80, onDiscard: (d) => discards.push(d) });
        const r = await kvm.inputLockSet(true); // agent applied lock, reply lost
        assert.strictEqual(r.outcome, 'timeout');
        assert.strictEqual(r.locked, null); assert.strictEqual(r.state, 'unknown');
        assert.strictEqual(r.confirmedLocked, false); // baseline confirmed, untouched
        assert.strictEqual(kvm.inputLocked, null); assert.strictEqual(kvm.inputLockState, 'unknown');
        assert.strictEqual(kvm._inputLockConfirmed, false);
        // late reply arrives: discarded, must not flip confirmed/unknown state
        kvm._onRelay(Buffer.from([0, 87, 0, 5, 1]), true);
        assert.strictEqual(discards.length, 1);
        assert.strictEqual(kvm.inputLocked, null); assert.strictEqual(kvm._inputLockConfirmed, false);
        assert.strictEqual(kvm.inputLockState, 'unknown');
        // unsolicited reply likewise changes nothing
        kvm._onRelay(Buffer.from([0, 87, 0, 5, 1]), true);
        assert.strictEqual(discards.length, 2); assert.strictEqual(kvm._inputLockConfirmed, false);
        assert.strictEqual(agent.locked, true);
    });
    await check('authorize revoked while queued: zero frames for queued op', async () => {
        const { kvm, agent } = makeSession({ mode: 'set-silent', timeoutMs: 90 });
        let allowed = true;
        const p1 = kvm.inputLockSet(true); // occupies chain ~90ms, times out
        const sentBefore = agent.sent.length;
        const p2 = kvm.inputLockSet(false, { authorize: () => allowed ? { ok: true } : { ok: false, reason: 'lease-expired' } });
        setTimeout(() => { allowed = false; }, 20); // revoked while p2 queued
        const r1 = await p1; assert.strictEqual(r1.outcome, 'timeout');
        const framesAfterP1 = agent.sent.length;
        const r2 = await p2;
        assert.strictEqual(r2.outcome, 'error'); assert.strictEqual(r2.detail, 'authorization-revoked:lease-expired');
        assert.strictEqual(agent.sent.length, framesAfterP1); // p2 sent nothing at all
        assert.ok(sentBefore >= 0);
    });
    await check('authorize revoked before set frame: baseline only, no set frame', async () => {
        const { kvm, agent } = makeSession();
        let calls = 0;
        const r = await kvm.inputLockSet(true, { authorize: () => (++calls === 1 ? { ok: true } : { ok: false, reason: 'generation-changed' }) });
        assert.strictEqual(r.outcome, 'error'); assert.strictEqual(r.detail, 'authorization-revoked:generation-changed');
        assert.ok(!agent.sent.some((f) => f[4] === 0x01)); assert.strictEqual(agent.locked, false);
    });
    const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
    const NODE_B = 'node//' + 'B'.repeat(64);
    function makeBridge(statePath) {
        const b = Object.create(Bridge.prototype);
        b.cfg = { inputLockStatePath: statePath, controlEnabled: true, disabledPath: '/nonexistent-xyz' };
        b.coolingUntil = 0; b.audit = { append() {} }; b.session = null;
        b.tokens = { isRecordStillValid: () => true }; // live-token stub; round-4 tests use the real store
        return b;
    }
    await check('multi-device records coexist; clearing one keeps the other; restart reads back', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilock-'));
        const statePath = path.join(dir, 'state.json');
        const b = makeBridge(statePath);
        b._onInputLockIntent(NODE, 's1', 'tok1', { seq: 1, reason: 'api', at: 1 });
        b._onInputLockIntent(NODE_B, 's2', 'tok2', { seq: 1, reason: 'api', at: 2 });
        assert.strictEqual(b._readInputLockState(NODE).tokenId, 'tok1');
        assert.strictEqual(b._readInputLockState(NODE_B).tokenId, 'tok2'); // not overwritten
        b._onInputLockReceipt(NODE, 's1', { target: false, outcome: 'effective', locked: false, reason: 'api', at: 3, latencyMs: 1 });
        assert.strictEqual(b._readInputLockState(NODE), null);
        assert.strictEqual(b._readInputLockState(NODE_B).tokenId, 'tok2'); // other device intact
        // crash-restart: fresh instance, same file
        const b2 = makeBridge(statePath);
        assert.strictEqual(b2._readInputLockState(NODE_B).intent, true); assert.strictEqual(b2._isConfirmedLockRecord(b2._readInputLockState(NODE_B)), false); // intent != ownership
        assert.strictEqual(b2._readInputLockState(NODE_B).sessionId, 's2');
        fs.rmSync(dir, { recursive: true, force: true });
    });
    await check('legacy single-record file still readable', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilock-'));
        const statePath = path.join(dir, 'state.json');
        fs.writeFileSync(statePath, JSON.stringify({ nodeId: NODE, locked: true, sessionId: 's0', tokenId: 'tok0', at: 1 }));
        const b = makeBridge(statePath);
        assert.strictEqual(b._readInputLockState(NODE).tokenId, 'tok0');
        b._onInputLockIntent(NODE_B, 's2', 'tok2', { seq: 1, reason: 'api', at: 2 });
        assert.strictEqual(b._readInputLockState(NODE).tokenId, 'tok0'); // legacy preserved on write
        assert.strictEqual(b._readInputLockState(NODE_B).tokenId, 'tok2');
        fs.rmSync(dir, { recursive: true, force: true });
    });
    await check('safety unlock binding: missing/mismatch/unproven refused, no device contact', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilock-'));
        const statePath = path.join(dir, 'state.json');
        const b = makeBridge(statePath);
        let factoryCalls = 0, liveCalls = 0;
        b.kvmFactory = () => { factoryCalls++; throw new Error('must not contact device'); };
        b.session = { state: 'live', nodeId: NODE, kvm: { inputLockSet: async () => { liveCalls++; } } };
        const asst = { ok: true, rec: { id: 'tok1', role: 'assistant' } };
        b._auth = () => asst;
        const call = async (body) => {
            b._readBody = async () => body;
            const res = { code: null, body: null };
            await b._routeInputLockUnlock({}, res);
            return res;
        };
        b._json = (res, code, obj) => { res.code = code; res.body = obj; };
        // 1) no record at all
        let res = await call({ nodeId: NODE });
        assert.strictEqual(res.code, 403); assert.strictEqual(res.body.error, 'no-recovery-record-for-node');
        res = await call({});
        assert.strictEqual(res.code, 404); assert.strictEqual(res.body.error, 'no-recovery-record');
        // 2) record for B, target A = mismatch (confirmed record)
        b._onInputLockIntent(NODE_B, 's2', 'tok1', { seq: 1, reason: 'api', at: 1 });
        b._onInputLockReceipt(NODE_B, 's2', { target: true, outcome: 'effective', locked: true, reason: 'api', at: 2, latencyMs: 1 });
        res = await call({ nodeId: NODE });
        assert.strictEqual(res.code, 403); assert.strictEqual(res.body.error, 'no-recovery-record-for-node');
        // 3) record token differs from caller
        b._auth = () => ({ ok: true, rec: { id: 'tokX', role: 'assistant' } });
        res = await call({ nodeId: NODE_B });
        assert.strictEqual(res.code, 403); assert.strictEqual(res.body.error, 'lock-owned-by-other-token');
        // 4) record without tokenId: ownership unproven for assistant
        const records = b._readInputLockRecords(); delete records[NODE_B].tokenId; b._writeInputLockRecords(records);
        b._auth = () => asst;
        res = await call({ nodeId: NODE_B });
        assert.strictEqual(res.code, 403); assert.strictEqual(res.body.error, 'lock-ownership-unproven');
        // binding helper: owner may use unproven record, matching token ok
        assert.strictEqual(b._safetyUnlockBinding({ nodeId: NODE_B }, { rec: { id: 'x', role: 'owner' } }).ok, true);
        assert.strictEqual(factoryCalls, 0); assert.strictEqual(liveCalls, 0); // zero device contact
        fs.rmSync(dir, { recursive: true, force: true });
    });

    // ---- round 3 (93e1964 still not merged) ----
    await check('init reply never resolves op waiter; op reply never consumed as init', async () => {
        const { kvm, agent } = makeSession({ initialLocked: true, mode: 'silent' }); // manual replies only
        kvm._expectInputLockInitReply(); // init query in flight
        let done = false;
        const p = kvm.inputLockSet(false, { requireOwnership: true, ownershipProven: true }).then((r) => { done = true; return r; });
        await new Promise((r) => setTimeout(r, 20));
        assert.deepStrictEqual(agent.sent.map((f) => f[4]), [0x02]); // baseline query only
        kvm._onRelay(Buffer.from([0, 87, 0, 5, 1]), true); // INIT reply
        await new Promise((r) => setTimeout(r, 20));
        assert.strictEqual(done, false); // waiter NOT resolved by init reply
        assert.deepStrictEqual(agent.sent.map((f) => f[4]), [0x02]); // no set frame yet
        assert.strictEqual(kvm._inputLockInitQueryPending, false);
        kvm._onRelay(Buffer.from([0, 87, 0, 5, 1]), true); // baseline reply
        await new Promise((r) => setTimeout(r, 20));
        assert.deepStrictEqual(agent.sent.map((f) => f[4]), [0x02, 0x00]); // set frame now
        kvm._onRelay(Buffer.from([0, 87, 0, 5, 0]), true); // set reply
        const r = await p;
        assert.strictEqual(r.outcome, 'effective'); assert.strictEqual(r.baseline, true);
        assert.strictEqual(r.locked, false);
        assert.strictEqual(kvm._inputLockExpectations.length, 0);
    });
    await check('intent-only record: safety unlock refused, confirmed ownership not overwritten', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilock-'));
        const b = makeBridge(path.join(dir, 'state.json'));
        let factoryCalls = 0;
        b.kvmFactory = () => { factoryCalls++; throw new Error('must not contact'); };
        b._auth = () => ({ ok: true, rec: { id: 'tok1', role: 'assistant' } });
        b._json = (res, code, obj) => { res.code = code; res.body = obj; };
        b._readBody = async () => ({ nodeId: NODE });
        b._onInputLockIntent(NODE, 's1', 'tok1', { seq: 1, reason: 'api', at: 1 });
        const res = { code: null, body: null };
        await b._routeInputLockUnlock({}, res);
        assert.strictEqual(res.code, 403); assert.strictEqual(res.body.error, 'lock-intent-unconfirmed');
        assert.strictEqual(factoryCalls, 0);
        // confirmed record survives a later intent from another session
        b._onInputLockReceipt(NODE, 's1', { target: true, outcome: 'effective', locked: true, reason: 'api', at: 2, latencyMs: 1 });
        b._onInputLockIntent(NODE, 'sX', 'tokX', { seq: 2, reason: 'api', at: 3 });
        const rec = b._readInputLockState(NODE);
        assert.strictEqual(b._isConfirmedLockRecord(rec), true);
        assert.strictEqual(rec.sessionId, 's1'); assert.strictEqual(rec.tokenId, 'tok1');
        fs.rmSync(dir, { recursive: true, force: true });
    });
    await check('fresh safety unlock: record changed during connect -> abort, zero op frames', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilock-'));
        const b = makeBridge(path.join(dir, 'state.json'));
        const secretPath = path.join(dir, 'secret.json');
        fs.writeFileSync(secretPath, JSON.stringify({ user: 'u', pass: 'x' }));
        b.cfg.secretStorePath = secretPath; b.cfg.unicodeLE = false;
        b._onInputLockIntent(NODE, 's1', 'tok1', { seq: 1, reason: 'api', at: 1 });
        b._onInputLockReceipt(NODE, 's1', { target: true, outcome: 'effective', locked: true, reason: 'api', at: 2, latencyMs: 1 });
        let opCalls = 0;
        b.kvmFactory = () => ({
            async connect() { // record tampered/removed while connecting
                const records = b._readInputLockRecords(); delete records[NODE]; b._writeInputLockRecords(records);
            },
            async inputLockSet() { opCalls++; return { outcome: 'effective' }; },
            async close() {},
        });
        b._auth = () => ({ ok: true, rec: { id: 'tok1', role: 'assistant' } });
        b._json = (res, code, obj) => { res.code = code; res.body = obj; };
        b._readBody = async () => ({ nodeId: NODE });
        const res = { code: null, body: null };
        await b._routeInputLockUnlock({}, res);
        assert.strictEqual(res.code, 403); assert.strictEqual(opCalls, 0); // zero op frames
        fs.rmSync(dir, { recursive: true, force: true });
    });
    await check('fresh safety unlock: record intact after connect -> authorize rechecked in op', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilock-'));
        const b = makeBridge(path.join(dir, 'state.json'));
        const secretPath = path.join(dir, 'secret.json');
        fs.writeFileSync(secretPath, JSON.stringify({ user: 'u', pass: 'x' }));
        b.cfg.secretStorePath = secretPath; b.cfg.unicodeLE = false;
        b._onInputLockIntent(NODE, 's1', 'tok1', { seq: 1, reason: 'api', at: 1 });
        b._onInputLockReceipt(NODE, 's1', { target: true, outcome: 'effective', locked: true, reason: 'api', at: 2, latencyMs: 1 });
        let authResult = null;
        b.kvmFactory = () => ({
            async connect() {},
            async inputLockSet(locked, opts) { authResult = opts.authorize(); return { outcome: 'effective', locked: false }; },
            async close() {},
        });
        b._auth = () => ({ ok: true, rec: { id: 'tok1', role: 'assistant' } });
        b._json = (res, code, obj) => { res.code = code; res.body = obj; };
        b._readBody = async () => ({ nodeId: NODE });
        const res = { code: null, body: null };
        await b._routeInputLockUnlock({}, res);
        assert.strictEqual(res.code, 200); assert.deepStrictEqual(authResult, { ok: true });
        fs.rmSync(dir, { recursive: true, force: true });
    });

    // ---- round 4 (8d87a01 still not merged) ----
    await check('token revoked/expired after auth: authorize recheck stops frame, zero frames', async () => {
        const { TokenStore } = require('../src/tokens');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilock-'));
        const tokPath = path.join(dir, 'tokens.json');
        const store = new TokenStore(tokPath);
        const { record, plaintext } = TokenStore.generate('assistant');
        store.add(record);
        const b = makeBridge(path.join(dir, 'state.json'));
        b.tokens = store;
        const a = { ok: true, rec: store.verify(plaintext) };
        assert.ok(a.rec);
        const sess = { generation: 1, cancelled: false, tokenId: record.id, lease: null, state: 'live' };
        b.session = sess;
        const authorize = b._inputLockAuthorize(sess, a);
        assert.deepStrictEqual(authorize(), { ok: true });
        // revocation applied by ANOTHER store instance (operator/other process)
        new TokenStore(tokPath).revoke(record.id);
        assert.deepStrictEqual(authorize(), { ok: false, reason: 'token-revoked-or-expired' });
        // queued op with that authorize sends zero frames
        const { kvm, agent } = makeSession();
        const r = await kvm.inputLockSet(true, { authorize });
        assert.strictEqual(r.outcome, 'error');
        assert.strictEqual(r.detail, 'authorization-revoked:token-revoked-or-expired');
        assert.strictEqual(agent.sent.length, 0);
        // expiry: record valid at auth, expiresAt moved into the past on disk
        const g2 = TokenStore.generate('assistant');
        store.add({ ...g2.record, expiresAt: Date.now() + 60000 });
        const a2 = { ok: true, rec: store.verify(g2.plaintext) };
        const sess2 = { ...sess, tokenId: g2.record.id }; b.session = sess2;
        const auth2 = b._inputLockAuthorize(sess2, a2);
        assert.deepStrictEqual(auth2(), { ok: true });
        const doc = JSON.parse(fs.readFileSync(tokPath, 'utf8'));
        doc.records.find((x) => x.id === g2.record.id).expiresAt = Date.now() - 1000;
        fs.writeFileSync(tokPath, JSON.stringify(doc));
        assert.deepStrictEqual(auth2(), { ok: false, reason: 'token-revoked-or-expired' });
        assert.strictEqual(store.verify(g2.plaintext), null); // verify also rejects expired after reload
        fs.rmSync(dir, { recursive: true, force: true });
    });
    await check('baseline reply lost then late: next op unknown, confirmed not updated', async () => {
        const { kvm, agent } = makeSession({ mode: 'silent', timeoutMs: 80 });
        const r = await kvm.inputLockSet(true);
        assert.strictEqual(r.outcome, 'timeout'); assert.strictEqual(r.detail, 'baseline-query-timeout');
        agent.mode = 'normal';
        kvm._onRelay(Buffer.from([0, 87, 0, 5, 0]), true); // late baseline reply
        assert.strictEqual(kvm._inputLockConfirmed, null); // never attributed
        const frames = agent.sent.length;
        const r2 = await kvm.inputLockSet(true);
        assert.strictEqual(r2.outcome, 'unknown'); assert.strictEqual(r2.needsManual, true);
        assert.strictEqual(agent.sent.length, frames); assert.strictEqual(agent.locked, false);
    });
    await check('init reply lost: attribution broken, late init discarded, op unknown', async () => {
        const { kvm, agent } = makeSession({ mode: 'silent', timeoutMs: 80 });
        kvm._expectInputLockInitReply();
        await new Promise((r) => setTimeout(r, 120));
        assert.strictEqual(kvm._inputLockAttributionBroken, true);
        kvm._onRelay(Buffer.from([0, 87, 0, 5, 1]), true); // late init reply
        assert.strictEqual(kvm._inputLockConfirmed, null);
        const r = await kvm.inputLockSet(false, { requireOwnership: true, ownershipProven: true });
        assert.strictEqual(r.outcome, 'unknown'); assert.strictEqual(agent.sent.length, 0);
    });
    await check('close with unconfirmed lock (mayOwn): no unlock frame, manual receipt, external-safe', async () => {
        const { kvm, agent, receipts } = makeSession({ mode: 'set-silent', timeoutMs: 80 });
        const r = await kvm.inputLockSet(true); // host locked, reply lost: ownership unproven
        assert.strictEqual(r.outcome, 'timeout'); assert.strictEqual(agent.locked, true);
        const frames = agent.sent.length;
        await kvm.close();
        assert.strictEqual(agent.sent.length, frames); // blind cleanup would risk an external lock
        assert.strictEqual(agent.locked, true);
        const manual = receipts.find((x) => x.reason === 'session-close-unconfirmed');
        assert.ok(manual); assert.strictEqual(manual.outcome, 'unknown'); assert.strictEqual(manual.needsManual, true);
    });
    await check('unlock external lock without proven ownership: refused, zero set frames', async () => {
        const { kvm, agent } = makeSession({ initialLocked: true });
        const r = await kvm.inputLockSet(false, { requireOwnership: true, ownershipProven: false });
        assert.strictEqual(r.outcome, 'error'); assert.strictEqual(r.detail, 'lock-ownership-unproven');
        assert.strictEqual(r.needsManual, true);
        assert.ok(!agent.sent.some((f) => f[4] === 0x00)); assert.strictEqual(agent.locked, true);
    });
    await check('unknown/timeout receipt retains persisted record for manual recovery', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilock-'));
        const b = makeBridge(path.join(dir, 'state.json'));
        const audits = []; b.audit = { append: (ev) => audits.push(ev) };
        b._onInputLockIntent(NODE, 's1', 'tok1', { seq: 1, reason: 'api', at: 1 });
        b._onInputLockReceipt(NODE, 's1', { target: true, outcome: 'timeout', locked: null, reason: 'api', at: 2, latencyMs: 1, needsManual: true, detail: 'set-reply-timeout' });
        assert.ok(b._readInputLockState(NODE)); // intent record retained, not cleared
        b._onInputLockReceipt(NODE, 's1', { target: false, outcome: 'unknown', locked: null, reason: 'session-close-unconfirmed', at: 3, latencyMs: 0, needsManual: true });
        assert.ok(b._readInputLockState(NODE)); // still retained
        assert.ok(audits.includes('input-lock-needs-manual'));
        fs.rmSync(dir, { recursive: true, force: true });
    });
    console.log(`ALL PASS (${passed})`);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
