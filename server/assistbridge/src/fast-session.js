'use strict';

const { decideFastLane } = require('./fast-lane-gate');
const { mapPointer } = require('./frame-assembler');

function receiptCode(status) {
    if (status === 'timeout') return 'TIMEOUT';
    if (status === 'takeover') return 'USER_TAKEOVER';
    if (status === 'interrupted') return 'USER_DISCONNECT';
    if (status === 'rejected') return 'HOST_REJECTED';
    return 'RECEIPT_NOT_HOST';
}

function judgeReceipt(receipt, opId) {
    const allowed = ['executed', 'rejected', 'timeout', 'takeover', 'interrupted'];
    if (!receipt || typeof receipt !== 'object' || !allowed.includes(receipt.status)) {
        return { ok: false, code: 'RECEIPT_NOT_HOST', receiptStatus: 'invalid', hostAck: false, effectVerified: false };
    }
    if (receipt.status !== 'executed') {
        return {
            ok: false, code: receiptCode(receipt.status), receiptStatus: receipt.status,
            hostAck: receipt.status === 'rejected', effectVerified: false,
            transport: 'SENT_UNCONFIRMED', retryable: false,
        };
    }
    if (receipt.host !== true || receipt.accepted !== true || receipt.opId !== opId) {
        return { ok: false, code: 'RECEIPT_NOT_HOST', receiptStatus: 'invalid', hostAck: false, effectVerified: false };
    }
    return { ok: true, code: 'executed', receiptStatus: 'executed', hostAck: true, effectVerified: true };
}

function createHeldKeys() {
    const down = new Set();
    return {
        down(code) { if (code) down.add(String(code)); },
        up(code) { down.delete(String(code)); },
        releaseAll() { const keys = [...down]; down.clear(); return keys; },
        size() { return down.size; },
    };
}

function createFastSession({ claim, now = () => Date.now(), deviceId, sessionId, hostReceipt, sendInput, releaseInput, liveAuthority, operationId, plane, transport, tier = 'fast' } = {}) {
    const held = createHeldKeys();
    const listeners = [];
    let opened = false;
    let paused = false;
    let stopped = false;
    let current = claim || null;
    const seenOps = new Set();
    // 2026-12-26 field fix: rapid AI calls used to get 409 INPUT_BUSY whenever
    // the previous op was still waiting for its host receipt. Serialize the
    // work per session instead: the caller waits briefly and every op keeps
    // its one-at-a-time host ordering. A large backlog is still refused.
    let queueTail=Promise.resolve();
    let pendingWork=0;
    const MAX_PENDING_WORK=128;
    function enqueueWork(work){
        if (pendingWork>=MAX_PENDING_WORK) return Promise.resolve(closed('INPUT_BUSY'));
        pendingWork++;
        const run=queueTail.then(work,work);
        queueTail=run.then(()=>{},()=>{});
        return run.finally(()=>{ pendingWork--; });
    }
    let heldPointer=null;
    let lane = transport === 'snapshot' ? 'snapshot' : 'frames';
    function gate() {
        if (tier === 'fast' && typeof liveAuthority === 'function' && liveAuthority() !== true)
            return {allow:false,code:'FAST_LANE_REVOKED',fast:false,fallback:'snapshot'};
        if (tier !== 'fast') return { allow: true, code: 'snapshot', mode: 'snapshot', fast: false, fallback: 'snapshot' };
        if (current && Number.isFinite(current.exp) && now() >= current.exp) {
            // The entitlement ticket is a short-lived transport credential
            // (default 120 s). An ALREADY OPEN lane bound to this exact pinned
            // identity may keep running while the live signed authority still
            // allows it — otherwise every viewer was cut off at two minutes
            // with FAST_LANE_REVOKED, which is the field "stream ends ~120 s"
            // defect. New requests still need a fresh ticket, and a revoked or
            // expired entitlement fails liveAuthority, so this is not a bypass.
            if (typeof liveAuthority === 'function' && liveAuthority() === true) {
                return { allow: true, code: 'pro-grace', mode: 'pinned-authority-grace', fast: true, fallback: null };
            }
            return {allow:false,code:"ENTITLEMENT_EXPIRED",fast:false,fallback:"snapshot"};
        }
        return decideFastLane(current, now());
    }
    function closed(code, extra) {
        return { ok: false, code, fast: false, fallback: 'snapshot', hostReceipt: false, video: false, effectVerified: false, ...extra };
    }
    function lift(keys) {
        const release = typeof releaseInput === 'function' ? releaseInput : sendInput;
        if (typeof release !== 'function') return;
        for (const code of keys) {
            try {
                const sent = release({ kind: 'key-up', code, opId: 'release-' + code, reason: 'release' });
                if (sent && typeof sent.then === 'function') sent.catch(() => {});
            } catch (e) { /* release is best-effort; the held set is already clear */ }
        }
    }
    function liftPointer(point=heldPointer) {
        heldPointer=null;
        const release=typeof releaseInput==='function'?releaseInput:sendInput;
        if (!point || typeof release!=='function') return false;
        try {
            const sent=release({kind:'up',x:point.x,y:point.y,opId:'release-pointer',reason:'release'});
            if (sent && typeof sent.then==='function') sent.catch(()=>{});
        } catch {}
        return true;
    }
    function open() {
        const d = gate();
        if (!d.allow) return { ...d, opened: false, hostReceipt: false, video: false };
        opened = true;
        stopped = false;
        if (tier !== 'fast') return { ok: true, fast: false, opened: true, mode: 'snapshot', video: false, compatibility: true, code: 'SNAPSHOT_NOT_VIDEO' };
        const compatibility = lane === 'snapshot';
        return {
            ok: true, fast: true, opened: true, mode: d.mode, fallback: null,
            video: false, continuousFrames: !compatibility, compatibility, code: compatibility ? 'SNAPSHOT_NOT_VIDEO' : 'pro',
        };
    }
    function setTransport(next) {
        lane = next === 'snapshot' ? 'snapshot' : 'frames';
        return lane;
    }
    function transportMode() { return lane; }
    function subscribe(listener) {
        if (tier !== 'fast') return { ok: false, code: 'FAST_LANE_PRO_REQUIRED', fallback: 'snapshot', subscribed: false, fast: false };
        const d = gate();
        if (!opened || !d.allow) return { ...d, ok: false, subscribed: false };
        if (typeof listener === 'function') listeners.push(listener);
        return { ok: true, subscribed: true, fast: true, video: false, unsubscribe:()=>{const i=listeners.indexOf(listener);if(i>=0)listeners.splice(i,1);} };
    }
    function pushFrame(frame) {
        const d = gate();
        if (!d.allow) { review(current); return {ok:false, code:d.code, delivered:0}; }
        if (!opened || stopped || paused || lane === "snapshot") return {ok:false, delivered:0};
        for (const listener of listeners) { try { listener(frame); } catch {} }
        return { ok: true, delivered: listeners.length };
    }
    async function performOp(op, auto) {
        const d = gate();
        if (!d.allow) review(current);
        if (!opened || stopped || !d.allow) return closed(stopped ? 'USER_DISCONNECT' : (d.code || 'FAST_CLOSED'), { released: !d.allow });
        if (op && op.expired === true) return closed('EXPIRED_ACTION', { replayed: false });
        const opId = op && op.opId ? String(op.opId) : '';
        if (paused) return closed('USER_TAKEOVER', {receiptStatus:'takeover'});
        if (!opId) return closed('BAD_OP');
        if (seenOps.has(opId)) return closed('DUPLICATE_OP', {opId, replayed:false});
        if (seenOps.size >= 100000) return closed('OP_BUDGET');
        seenOps.add(opId);
        let point = null;
        if (op && Number.isFinite(op.x) && Number.isFinite(op.y)) {
            point = mapPointer({
                x: op.x, y: op.y, space: op.space, clientW: op.clientW, clientH: op.clientH,
                screenW: op.screenW, screenH: op.screenH, display: op.display,
            });
            if (!point.ok) return closed(point.code);
        }
        const hostOpId=typeof operationId === "function" ? operationId(opId) : opId;
        const sentOp = { ...op, opId:hostOpId, x: point ? point.x : op.x, y: point ? point.y : op.y, tier };
        const before = plane ? plane.latest() : null;
        let receiptPromise = null;
        if (typeof hostReceipt === 'function') {
            try { receiptPromise = Promise.resolve(hostReceipt({ opId:hostOpId, kind: op.kind, x: sentOp.x, y: sentOp.y, tier })); }
            catch (e) { receiptPromise = Promise.resolve(null); }
        }
        if (typeof sendInput === 'function') {
            try { await sendInput(sentOp); }
            catch (e) {
                const failedSend = receiptPromise ? await receiptPromise : null;
                const judgedSend = judgeReceipt(failedSend, hostOpId);
                if (!judgedSend.ok && judgedSend.receiptStatus !== 'invalid') {
                    if (op.kind === 'key-down') lift([op.code]);
                    if (op.kind === 'down') liftPointer(sentOp);
                    return closed(judgedSend.code, { opId, receiptStatus: judgedSend.receiptStatus, hostAck: judgedSend.hostAck === true, transport: 'SENT_UNCONFIRMED' });
                }
                return closed('RECEIPT_NOT_HOST', { opId, detail: 'send-failed', receiptStatus: 'invalid' });
            }
        }
        const receipt = receiptPromise ? await receiptPromise : null;
        const judged = judgeReceipt(receipt, hostOpId);
        if (!judged.ok) {
            if (op.kind === 'key-down') lift([op.code]);
            if (op.kind === 'down') liftPointer(sentOp);
            return closed(judged.code, {
                opId, receiptStatus: judged.receiptStatus, hostAck: judged.hostAck === true,
                ...(judged.receiptStatus === 'invalid' ? {} : { transport: 'SENT_UNCONFIRMED' }),
            });
        }
        if (!gate().allow || stopped || paused || !opened) {
            if (op.kind === "key-down") lift([op.code]);
            if (op.kind === "down") liftPointer(sentOp);
            review(current);
            return closed(paused ? "USER_TAKEOVER" : "SESSION_INVALID", {opId});
        }
        if (op.kind === "key-down") held.down(op.code);
        if (op.kind === 'key-up') held.up(op.code);
        if (op.kind === 'down') heldPointer={x:sentOp.x,y:sentOp.y};
        if (op.kind === 'up') heldPointer=null;
        if (op.kind === 'move' && heldPointer) heldPointer={x:sentOp.x,y:sentOp.y};
        const after = plane ? plane.latest() : null;
        const frameChanged = !!(before && before.frame && after && after.frame && after.frame.seq !== before.frame.seq);
        return { ok: true, opId, hostReceipt: true, receiptStatus: 'executed', frameChanged, frame: after && after.ok ? after.frame : null, fast: tier === 'fast' };
    }
    async function runOp(op,auto) {
        return enqueueWork(()=>performOp(op,auto));
    }
    async function executeBatch(actions, { timeoutMs = 1000, signal, auto = false } = {}) {
        if (tier !== 'fast') return { ok: false, code: 'FAST_LANE_PRO_REQUIRED', fallback: 'snapshot', fast: false, hostReceipt: false };
        const done = [];
        const started = require("node:perf_hooks").performance.now();
        const elapsed=()=>require("node:perf_hooks").performance.now()-started;
        for (const action of actions || []) {
            if (signal && signal.aborted) return { ok: false, code: 'CANCELLED', actions: done, hostReceipt: false, fast: true };
            if (elapsed() >= timeoutMs) return { ok: false, code: 'TIMEOUT', actions: done, hostReceipt: false, fast: true };
            if (action && action.preSeq != null && plane) {
                const cur = plane.latest();
                if (!cur.ok || !cur.frame || cur.frame.seq !== action.preSeq) {
                    return { ok: false, code: 'PRECONDITION_FAILED', actions: done, hostReceipt: false, fast: true };
                }
            }
            const result = await performOp(action, auto || action.auto === true);
            done.push(result);
            if (elapsed()>=timeoutMs || (signal && signal.aborted)) {
                const releasedKeys=held.releaseAll();lift(releasedKeys);liftPointer();
                return {ok:false,code:signal?.aborted?"CANCELLED":"TIMEOUT",actions:done,stopped:true,hostReceipt:false,fast:true,releasedKeys};
            }
            if (!result.ok) return { ok: false, code: result.code, actions: done, stopped: true, hostReceipt: false, fast: true };
        }
        const frame = plane ? plane.latest() : null;
        return { ok: true, actions: done, frame: frame && frame.ok ? frame.frame : null, hostReceipt: true, fast: true };
    }
    async function batch(actions,options) {
        if (!Array.isArray(actions) || !actions.length || actions.length>100 || actions.some(a=>!a||typeof a!=="object")) return closed('BAD_BATCH');
        if (options?.timeoutMs!==undefined && (!Number.isFinite(options.timeoutMs)||options.timeoutMs<=0||options.timeoutMs>30000)) return closed("BAD_TIMEOUT");
        return enqueueWork(()=>executeBatch(actions,options));
    }
    function userTakeover() {
        paused = true;
        const releasedKeys = held.releaseAll();
        lift(releasedKeys);
        const releasedPointer=liftPointer();
        return { ok: true, releasedKeys,releasedPointer, code: 'USER_TAKEOVER', paused: true, fast: opened };
    }
    function disconnect() {
        const releasedKeys = held.releaseAll();
        lift(releasedKeys);
        const releasedPointer=liftPointer();
        stopped = true;
        opened = false;
        paused = false;
        listeners.length = 0;
        return { ok: true, code: 'USER_DISCONNECT', releasedKeys,releasedPointer, replayed: 0, fast: false, fallback: 'snapshot' };
    }
    function review(next) {
        current = next;
        const d = gate();
        if (!d.allow) {
            const releasedKeys = held.releaseAll();
            lift(releasedKeys);
            liftPointer();
            opened = false;
            listeners.length = 0;
            return { ...d, ok: false, releasedKeys, fast: false };
        }
        return { ok: true, fast: tier === 'fast', mode: d.mode };
    }
    function reconnect({ deviceId: nextDevice, sessionId: nextSession } = {}) {
        if (stopped) return { ok: false, code: 'USER_DISCONNECT', replayed: 0, handshake: false, fast: false };
        if (nextDevice !== deviceId) return { ok: false, code: 'WRONG_DEVICE', handshake: false, replayed: 0 };
        if (nextSession !== sessionId) return { ok: false, code: 'SESSION_INVALID', handshake: false, replayed: 0 };
        const d = gate();
        if (!d.allow) return { ...d, handshake: false, replayed: 0 };
        return { ok: true, reused: true, handshake: false, replayed: 0, deviceId, fast: tier === 'fast' };
    }
    function recheck() { return review(current); }
    return { open, subscribe, pushFrame, recheck, runOp, batch, userTakeover, disconnect, review, reconnect, held, setTransport, transportMode };
}

module.exports = { createFastSession, createHeldKeys, judgeReceipt, receiptCode };
