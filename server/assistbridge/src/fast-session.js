'use strict';

const { performance } = require('node:perf_hooks');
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
            hostAck: receipt.status === 'rejected' && receipt.host === true && receipt.opId === opId && receipt.local !== true,
            effectVerified: false,
            transport: 'SENT_UNCONFIRMED', retryable: false,
        };
    }
    if (receipt.host !== true || receipt.local === true || receipt.accepted !== true || receipt.opId !== opId) {
        return { ok: false, code: 'RECEIPT_NOT_HOST', receiptStatus: 'invalid', hostAck: false, effectVerified: false };
    }
    return { ok: true, code: 'executed', receiptStatus: 'executed', hostAck: true, effectVerified: true,
        ...(receipt.verified===true?{execution:{sessionId:receipt.sessionId,generation:receipt.generation,sequence:receipt.sequence,
            executedAtMs:receipt.executedAtMs,resultCode:receipt.resultCode}}:{}) };
}

function createHeldKeys() {
    const down = new Set();
    return {
        down(code) { if (code) down.add(String(code)); },
        up(code) { down.delete(String(code)); },
        has(code) { return down.has(String(code)); },
        releaseAll() { const keys = [...down]; down.clear(); return keys; },
        size() { return down.size; },
    };
}

function createFastSession({ claim, now = () => Date.now(), deviceId, sessionId, hostReceipt, sendInput, releaseInput, liveAuthority, continuePinned, queueWaitMs, onExecuted, operationId, plane, transport, acceptTransportOnly = false, tier = 'fast' } = {}) {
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
    // A caller may explicitly bound a queued operation. Receipt observation
    // budgets are not input expiry settings; default to no time-based veto.
    const maxWait = Number.isFinite(queueWaitMs) && queueWaitMs > 0 ? queueWaitMs : Infinity;
    let inputEpoch = 0;
    function enqueueWork(work) {
        if (pendingWork>=MAX_PENDING_WORK) return Promise.resolve(closed('INPUT_BUSY'));
        pendingWork++;
        // An old queue must not resume on a new socket or after a re-open.
        const epoch = inputEpoch;
        const start = () => epoch === inputEpoch ? work() :
            closed(paused ? 'USER_TAKEOVER' : 'USER_DISCONNECT', { replayed:false });
        const run = queueTail.then(start, start);
        queueTail=run.then(()=>{},()=>{});
        return run.finally(()=>{ pendingWork--; });
    }
    let heldPointer=null;
    let lane = transport === 'snapshot' ? 'snapshot' : 'frames';
    function gate() {
        if (tier !== 'fast') return { allow: true, code: 'snapshot', mode: 'snapshot', fast: false, fallback: 'snapshot' };
        const at = now();
        if (current && Number.isFinite(current.exp) && at >= current.exp) {
            if (typeof continuePinned !== 'function' || continuePinned(current) !== true)
                return {allow:false,code:'ENTITLEMENT_EXPIRED',fast:false,fallback:'snapshot'};
        } else if (typeof liveAuthority === 'function' && liveAuthority() !== true) {
            return {allow:false,code:'FAST_LANE_REVOKED',fast:false,fallback:'snapshot'};
        }
        return decideFastLane(current, at);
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
        pointerSequence=null;
        const release=typeof releaseInput==='function'?releaseInput:sendInput;
        if (!point || typeof release!=='function') return false;
        try {
            const sent=release({kind:'up',x:point.x,y:point.y,opId:'release-pointer',reason:'release'});
            if (sent && typeof sent.then==='function') sent.catch(()=>{});
        } catch {}
        return true;
    }
    function cancelReleases(actions) {
        for (const op of actions) {
            if (op?.kind === 'key-up' && held.has(op.code)) {
                held.up(op.code);
                lift([op.code]);
            }
            if (op?.kind === 'up') liftPointer();
        }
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
    function responseFrame(view, includeFrame) {
        if (!view?.ok || !view.frame) return null;
        if (includeFrame !== false) return view.frame;
        // A controller already receiving frames can request a sequence
        // reference instead of serializing the image a second time.
        const { seq, at, width, height } = view.frame;
        return { seq, at, width, height, metadataOnly:true };
    }
    // A fast client may ask for transport progress only. Keep wire writes
    // ordered, then collect host replies off the write queue. Never use
    // transport success as evidence of execution, or replay a timed-out op.
    const recent = new Map();
    const downSequence = new Map();
    let pointerSequence = null;
    function receiptFor(opId) {
        const entry = recent.get(opId);
        return entry && now() - entry.at < 60000 ? { ...entry.value } : null;
    }
    function followReceipt(op, hostOpId, promise, epoch) {
        const opId = String(op.opId);
        const value = {ok:true, opId, code:'SENT_UNCONFIRMED', transport:'SENT_UNCONFIRMED',
            pending:true, receiptStatus:'pending', hostReceipt:false, hostAck:false,
            effectVerified:false, replayed:false, fast:true};
        const entry = { at:now(), value };
        if (recent.size >= 1024) recent.delete(recent.keys().next().value);
        recent.set(opId, entry);
        promise.then(receipt => {
            if (epoch !== inputEpoch || !opened || stopped || paused) {
                entry.value = closed('SESSION_INVALID', { opId, pending:false, replayed:false });
                return;
            }
            const judged = judgeReceipt(receipt, hostOpId);
            entry.value = { ...judged, opId, fast:true, pending:false, hostReceipt:judged.ok, replayed:false };
            if (!judged.ok && judged.hostAck === true) {
                // Only release a down that is still outstanding. A delayed
                // timeout must never lift the next press of the same key.
                if (op.kind === 'key-down' && downSequence.get(String(op.code)) === hostOpId && held.has(op.code)) {
                    held.up(op.code);
                    downSequence.delete(String(op.code));
                    lift([op.code]);
                }
                if (op.kind === 'down' && pointerSequence === hostOpId) liftPointer();
            }
        }).catch(() => { entry.value = closed('RECEIPT_NOT_HOST',{opId,pending:false}); });
        return value;
    }
    async function performOp(op, auto, timings, includeFrame, deferReceipt) {
        const epoch = inputEpoch;
        const d = gate();
        if (!d.allow) review(current);
        if (!opened || stopped || !d.allow) return closed(stopped ? 'USER_DISCONNECT' : (d.code || 'FAST_CLOSED'), { released: !d.allow });
        if (op && op.expired === true) {
            cancelReleases([op]);
            return closed('EXPIRED_ACTION', { replayed: false });
        }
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
        let unconfirmed = false;
        let receiptPromise = null;
        if (typeof hostReceipt === 'function') {
            const started = performance.now();
            try { receiptPromise = Promise.resolve(hostReceipt({ opId:hostOpId, kind: op.kind, x: sentOp.x, y: sentOp.y, tier })).catch(() => null); }
            catch (e) { receiptPromise = Promise.resolve(null); }
            if (timings) receiptPromise = receiptPromise.finally(() => { timings.hostReceiptWaitMs = performance.now() - started; });
        }
        if (typeof sendInput === 'function') {
            let sent;
            const started = performance.now();
            try { sent = await sendInput(sentOp); }
            catch { sent = false; }
            if (timings) timings.sendMs = performance.now() - started;
            // The send path can fail after the waiter was installed. Never
            // consume an early success or wait for a missing receipt then.
            unconfirmed = ((acceptTransportOnly && tier === 'snapshot') || tier === 'fast') && sent?.ok === true && sent.status === 'SENT_UNCONFIRMED';
            if (sent === false || sent?.ok === false) {
                // A write can reach the host even if its callback is lost.
                // Only send a release, never another press. A local gate
                // refusal or NOT_SENT_CLOSED has no remote effect to undo.
                const uncertain = sent === false || sent.uncertain === true ||
                    (sent.reason === 'send-failed' && sent.uncertain !== false);
                if (uncertain && op.kind === 'key-down') lift([op.code]);
                if (uncertain && op.kind === 'down') liftPointer(sentOp);
                return closed('HOST_REJECTED', { opId, detail:'send-failed',
                    reason: sent?.reason || 'send-failed', uncertain,
                    receiptStatus: 'rejected', hostAck: false });
            }
        }
        const defer = tier === 'fast' && deferReceipt && receiptPromise && unconfirmed;
        const receipt = receiptPromise && !defer ? await receiptPromise : null;
        const judged = judgeReceipt(receipt, hostOpId);
        const observationMissing = unconfirmed && judged.hostAck !== true;
        if (!judged.ok && !observationMissing) {
            if (op.kind === 'key-down') lift([op.code]);
            if (op.kind === 'down') liftPointer(sentOp);
            return closed(judged.code, {
                opId, receiptStatus: judged.receiptStatus, hostAck: judged.hostAck === true,
                ...(judged.receiptStatus === 'invalid' ? {} : { transport: 'SENT_UNCONFIRMED' }),
            });
        }
        if (epoch !== inputEpoch || !gate().allow || stopped || paused || !opened) {
            if (op.kind === "key-down") lift([op.code]);
            if (op.kind === "down") liftPointer(sentOp);
            review(current);
            return closed(paused ? "USER_TAKEOVER" : "SESSION_INVALID", {opId});
        }
        if (op.kind === 'key-down') { held.down(op.code); downSequence.set(String(op.code),hostOpId); }
        if (op.kind === 'key-up') { held.up(op.code); downSequence.delete(String(op.code)); }
        if (op.kind === 'down') { heldPointer={x:sentOp.x,y:sentOp.y}; pointerSequence=hostOpId; }
        if (op.kind === 'up') { heldPointer=null; pointerSequence=null; }
        if (op.kind === 'move' && heldPointer) heldPointer={x:sentOp.x,y:sentOp.y};
        if (defer) return followReceipt(op, hostOpId, receiptPromise, epoch);
        if (observationMissing) {
            // Legacy KVM has no numbered ACK. Track held keys for disconnect
            // even when we only have transport acceptance.
            const value={ok:true, opId, transport:'SENT_UNCONFIRMED', code:'SENT_UNCONFIRMED',
                hostReceipt:false, hostAck:false, receiptStatus:receipt?.status||'unconfirmed',
                effectVerified:false, replayed:false, fast:tier==='fast'};
            if(recent.size>=1024)recent.delete(recent.keys().next().value);
            recent.set(opId,{at:now(),value});
            return value;
        }
        if (typeof onExecuted === 'function') onExecuted();
        const after = plane ? plane.latest() : null;
        const frameChanged = !!(before && before.frame && after && after.frame && after.frame.seq !== before.frame.seq);
        return { ok: true, opId, hostReceipt: true, receiptStatus: 'executed', frameChanged, frame: responseFrame(after, includeFrame), fast: tier === 'fast' };
    }
    function runCompanion(work) {
        const started = performance.now();
        return enqueueWork(() => {
            if (!opened || paused || stopped || !gate().allow) return closed('SESSION_INVALID');
            if (performance.now() - started >= maxWait) return closed('EXPIRED_ACTION', {replayed:false});
            return work();
        });
    }
    async function runOp(op, auto, { signal, timings, includeFrame, deferReceipt = false } = {}) {
        const queuedAt = performance.now();
        return enqueueWork(() => {
            // Time waiting for a previous host ACK is part of input latency.
            // Never inject a backlog of stale clicks after the link recovers.
            const queueMs = performance.now() - queuedAt;
            if (timings) timings.queueMs = queueMs;
            if (signal?.aborted || queueMs >= maxWait) {
                // Expiring an up must not strand a previously accepted down.
                cancelReleases([op]);
                return closed(signal?.aborted ? 'CANCELLED' : 'EXPIRED_ACTION', { replayed:false });
            }
            return performOp(op,auto,timings,includeFrame,deferReceipt);
        });
    }
    function observedBatchActions(done) {
        return done.map(action=>{
            const later=receiptFor(action.opId);
            if(later?.hostAck===true)return {...action,...later};
            return later?{...action,pending:later.pending===true,receiptStatus:later.receiptStatus||action.receiptStatus}:action;
        });
    }
    async function executeBatch(actions, { timeoutMs = 1000, signal, auto = false, includeFrame } = {}, started) {
        if (tier !== 'fast') return { ok: false, code: 'FAST_LANE_PRO_REQUIRED', fallback: 'snapshot', fast: false, hostReceipt: false };
        const done = [];
        const elapsed=()=>performance.now()-started;
        for (const action of actions || []) {
            const observed=observedBatchActions(done);
            const rejected=observed.find(result=>result.hostAck===true&&result.ok===false);
            if(rejected){
                cancelReleases(actions.slice(done.length));
                return {ok:false,code:rejected.code,actions:observed,hostReceipt:false,hostAck:false,effectVerified:false,stopped:true,fast:true};
            }
            if (signal?.aborted || elapsed() >= timeoutMs || (!done.length && elapsed() >= maxWait)) {
                cancelReleases(actions.slice(done.length));
                return { ok: false, code: signal?.aborted ? 'CANCELLED' : 'TIMEOUT', actions: done, hostReceipt: false, fast: true };
            }
            if (action && action.preSeq != null && plane) {
                const cur = plane.latest();
                if (!cur.ok || !cur.frame || cur.frame.seq !== action.preSeq) {
                    cancelReleases(actions.slice(done.length));
                    return { ok: false, code: 'PRECONDITION_FAILED', actions: done, hostReceipt: false, fast: true };
                }
            }
            // Dispatch remains ordered, but observing a missing execution
            // receipt must not hold every later write behind that promise.
            const result = await performOp(action, auto || action.auto === true, null, includeFrame, true);
            done.push(result);
            if (elapsed()>=timeoutMs || (signal && signal.aborted)) {
                const releasedKeys=held.releaseAll();lift(releasedKeys);liftPointer();
                return {ok:false,code:signal?.aborted?"CANCELLED":"TIMEOUT",actions:done,stopped:true,hostReceipt:false,fast:true,releasedKeys};
            }
            if (!result.ok) {
                cancelReleases(actions.slice(done.length));
                return { ok: false, code: result.code, actions: done, stopped: true, hostReceipt: false, fast: true };
            }
        }
        const frame = plane ? plane.latest() : null;
        // A transport-only action is accepted, not executed. Use any actual
        // independent evidence already observed; never manufacture an
        // aggregate host receipt from successful socket writes.
        const observed=observedBatchActions(done);
        const rejected=observed.find(action=>action.hostAck===true&&action.ok===false);
        const confirmed=!rejected&&observed.every(action=>action.hostReceipt===true);
        const pending=!rejected&&observed.some(action=>action.pending===true);
        return { ok: !rejected, actions: observed, frame: responseFrame(frame, includeFrame),
            hostReceipt:confirmed,hostAck:confirmed,effectVerified:confirmed,pending,
            code:rejected?rejected.code:confirmed?'executed':'SENT_UNCONFIRMED',
            receiptStatus:rejected?'rejected':confirmed?'executed':pending?'pending':'unconfirmed',fast:true };
    }
    async function batch(actions,options) {
        if (!Array.isArray(actions) || !actions.length || actions.length>100 || actions.some(a=>!a||typeof a!=="object")) return closed('BAD_BATCH');
        if (options?.timeoutMs!==undefined && (!Number.isFinite(options.timeoutMs)||options.timeoutMs<=0||options.timeoutMs>30000)) return closed("BAD_TIMEOUT");
        const started = performance.now();
        return enqueueWork(()=>executeBatch(actions,options,started));
    }
    function userTakeover() {
        inputEpoch++;
        downSequence.clear();
        paused = true;
        const releasedKeys = held.releaseAll();
        lift(releasedKeys);
        const releasedPointer=liftPointer();
        return { ok: true, releasedKeys,releasedPointer, code: 'USER_TAKEOVER', paused: true, fast: opened };
    }
    function disconnect({ preservePause = false } = {}) {
        inputEpoch++;
        downSequence.clear();
        const releasedKeys = held.releaseAll();
        lift(releasedKeys);
        const releasedPointer=liftPointer();
        stopped = true;
        opened = false;
        if (!preservePause) paused = false;
        listeners.length = 0;
        return { ok: true, code: 'USER_DISCONNECT', releasedKeys,releasedPointer, replayed: 0, fast: false, fallback: 'snapshot' };
    }
    function review(next) {
        current = next;
        const d = gate();
        if (!d.allow) {
            if (opened) inputEpoch++;
            downSequence.clear();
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
    return { open, subscribe, pushFrame, recheck, receiptFor, runOp, runCompanion, batch, userTakeover, disconnect, review, reconnect, held, setTransport, transportMode };
}

module.exports = { createFastSession, createHeldKeys, judgeReceipt, receiptCode };
