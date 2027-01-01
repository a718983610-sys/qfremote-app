'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { verifyTicket, inspectFastAuthority, decideFastLane } = require('./fast-lane-gate');
const fs=require('node:fs');
const { createFramePlane } = require('./frame-plane');
const { createFastSession } = require('./fast-session');
const { createVideoPacer } = require('./video-pacer');
// Production ships the two channel modules inside the bridge bundle. The
// source tree keeps them in server/product-session. Never mask load errors
// from an installed module by substituting a different policy.
const channelPolicy = [
    path.join(__dirname,'product-session/channel-open.cjs'),
    path.resolve(__dirname,'../product-session/channel-open.cjs'),
    path.resolve(__dirname,'../../product-session/channel-open.cjs'),
].find(file=>fs.existsSync(file));
if (!channelPolicy) throw new Error('Missing product-session/channel-open.cjs');
const { decideFastOpen } = require(channelPolicy);

// The dual-channel policy is deliberately decided on the server from the
// verified entitlement claim. Request headers/body flags such as proActive
// are never consulted. `channel` is the new explicit user choice; legacy
// callers that already declare `transport` keep their explicit choice.
function requestedChannel(openBody) {
    if (!openBody || typeof openBody !== 'object') return { valid: true, chosen: null, legacyTransport: false };
    const raw = openBody.channel !== undefined ? openBody.channel
        : (openBody.chosen !== undefined ? openBody.chosen : null);
    if (raw !== null && raw !== undefined) {
        const value = String(raw).toLowerCase();
        if (value === 'video' || value === 'frames' || value === 'stream' || value === 'fast') return { valid: true, chosen: 'video', legacyTransport: false };
        if (value === 'snapshot' || value === 'snapshots') return { valid: true, chosen: 'snapshot', legacyTransport: false };
        return { valid: false };
    }
    if (openBody.transport === 'snapshot' || openBody.transport === 'frames') {
        return { valid: true, chosen: openBody.transport === 'frames' ? 'video' : 'snapshot', legacyTransport: true };
    }
    return { valid: true, chosen: null, legacyTransport: false };
}

function secretOf(bridge) {
    const cfg = bridge && bridge.cfg;
    const fromCfg = cfg && typeof cfg.entitlementSecret === 'string' ? cfg.entitlementSecret : '';
    if (fromCfg.length >= 16) return fromCfg;
    const fromEnv = process.env.QFR_ENTITLEMENT_SECRET;
    return typeof fromEnv === 'string' ? fromEnv : '';
}

function ensurePlane(sess, bridge) {
    if (sess.framePlane) return sess.framePlane;
    const kvm = sess.kvm;
    const plane = createFramePlane({
        screenW: kvm && kvm.screenW || 0,
        screenH: kvm && kvm.screenH || 0,
        maxAgeMs:5000,
    });
    sess.framePlane = plane;
    if (kvm && kvm._planeHooked !== true) {
        // Invalidate immediately on cmd 7, before a replacement stream
        // or /frame/latest can observe the old-size baseline.
        kvm.onScreenSize = (w, h) => plane.setScreen(w, h);
        const prev = kvm.onTile;
        kvm.onTile = (tile) => {
            try {
                if (kvm.screenW && kvm.screenH) {
                    const cur = plane.screen();
                    if (cur.w !== kvm.screenW || cur.h !== kvm.screenH) plane.setScreen(kvm.screenW, kvm.screenH);
                }
                const result = plane.ingest({ ...tile, sourceSeq: tile.seq });
                if (result.ok && result.changed !== false && sess.fastSession) {
                    // Keep a monotonic ingress stamp for the server-side
                    // delivery phase; it is stripped before the NDJSON write.
                    result.frame._ingressMono=nowMono();
                    if (sess.fastStreamBlocked === true) fastMetrics(sess).droppedOldFrames++;
                    else {
                        const delivered=sess.fastSession.pushFrame(result.frame);
                        if (!delivered.ok) bridge && reviewFastAuthority(bridge,sess);
                    }
                }
            } catch (e) { /* tile stays on the kvm path */ }
            if (typeof prev === 'function') prev(tile);
        };
        kvm._planeHooked = true;
        // KVM normally verified the first full desktop during connect,
        // before a viewer attached. Reuse it only as a first, live base
        // with its original source sequence, age and arrival timestamp.
        if (typeof kvm.snapshot === 'function' && !kvm.closed && !sess.cancelled &&
            Number.isSafeInteger(sess.generation) && sess.generation > 0 &&
            Number.isSafeInteger(kvm._lastFullFrameSeq) && kvm._lastFullFrameSeq === kvm.tileSeq - 1) {
            try {
                const snap=kvm.snapshot({ quietMs:0 });
                if (snap && snap.sessionGeneration === sess.generation && snap.frameComplete === true &&
                    snap.width === kvm.screenW && snap.height === kvm.screenH && !kvm._snapshotDeltaDirty &&
                    snap.lastTileAt === kvm._lastFullFrameWall) {
                    plane.seedFullFrame({ jpeg:snap.jpeg, sourceSeq:kvm._lastFullFrameSeq,
                        ageMs:snap.frameAgeMs, arrivedAt:snap.lastTileAt });
                }
            } catch { /* Live tiles and normal shared refresh remain available. */ }
        }
    }
    return plane;
}

function noteDelivery(bridge, sess, frame) {
    // Only new frames successfully served count. A keepalive, historical
    // lookup or a stalled reader must not make stale media look active.
    if (!frame || !(frame.seq > (sess.lastServedSeq || 0)) || bridge.session !== sess || sess.state !== 'live') return;
    sess.lastServedSeq = frame.seq;
    if (nowMono() - (sess.lastServedTouch || 0) < 250) return;
    sess.lastServedTouch = nowMono();
    bridge._touch?.(sess, 'fresh-snapshot');
}

function setRate(sess, targetFps) {
    if (typeof sess.kvm?.setVideoRate !== 'function') return;
    const request = {targetFps, status:'PENDING'};
    sess.rateRequest = request;
    Promise.resolve().then(() => sess.kvm.setVideoRate(targetFps)).then(result => {
        request.status = result?.status || 'UNKNOWN';
        request.intervalMs = result?.intervalMs;
    }).catch(() => { request.status = 'FAILED'; });
}

function fastOf(bridge, sess, claim) {
    if (sess.fastSession) {
        sess.fastSession.review(claim);
        return sess.fastSession;
    }
    const session = createFastSession({
        claim,
        deviceId: sess.nodeId,
        sessionId: sess.id,
        plane: ensurePlane(sess,bridge),
        transport: 'frames',
        operationId: () => crypto.randomUUID(),
        liveAuthority: () => bridge.session === sess && sess.state === 'live' && authorityAllows(bridge,sess,sess.fastClaim),
        continuePinned: (current) => canContinuePinned(bridge, sess, current),
        onExecuted: () => {
            if (bridge.session === sess && sess.state === 'live' && !sess.cancelled && !sess.inputCancelled &&
                typeof bridge._touch === 'function') bridge._touch(sess, 'effective-input');
        },
        releaseInput: (op) => {
            // Only release keys previously recorded on this exact transport.
            if (op.kind==="up" && sess.kvm?.input && Number.isFinite(op.x) && Number.isFinite(op.y)) return sess.kvm.input.up(0x04,op.x,op.y);
            const code=Number(op.code);
            if (Number.isInteger(code) && code >= 1 && code <= 255 && sess.kvm && sess.kvm.input)
                return sess.kvm.input.key(code===91||code===92?3:1,code);
        },
        hostReceipt: (op) => typeof bridge.hostReceiptFor === 'function' ? bridge.hostReceiptFor(op) : null,
        sendInput: (op) => bridge.session === sess && sess.state === 'live' ? bridge.fastSendInput(op) : false,
    });
    sess.fastSession = session;
    return session;
}

// Account/device/bridge-token binding must be supplied by the license authority.
// A signed ticket alone is not proof that the current entitlement or device is valid.
function authorityAvailable(bridge) {
    const file = bridge && bridge.cfg && bridge.cfg.fastAuthorityFile;
    return typeof bridge.fastAuthority === 'function' || (typeof file === 'string' && path.isAbsolute(file));
}

function nowMono() { return Number(process.hrtime.bigint()) / 1e6; }

const FAST_METRIC_SAMPLE_CAP = 2048;
function fastMetrics(sess) {
    if (!sess.fastMetrics || typeof sess.fastMetrics !== 'object') {
        sess.fastMetrics = {
            openCount: 0, openMs: null, openFailures: 0,
            streamStarts: 0, streamResumes: 0,
            firstFrameMs: [], lastFirstFrameMs: null,
            frameCount: 0, frameIntervalsMs: [], lastFrameSeq: null,
            frameEncodeMs: [],
            deliveryFromIngestMs: [],
            droppedOldFrames: 0, backpressureResets: 0,
            streamEnds: {}, lastStreamEndMono: null, lastStreamEndCode: null,
            recoveryMs: [], lastRecoveryMs: null,
            inputOps: 0, inputOk: 0, inputFrameChanged: 0, inputReceiptMs: [],
            inputQueueMs: [], inputSendMs: [], inputHostReceiptWaitMs: [], inputTotalMs: [],
            lastInputPhases: null,
            gateCount: 0, gateMs: [], lastGateMs: null,
            openBodyMs: [], openExecMs: [], openTotalMs: [], lastOpenPhases: null,
            batchCount: 0, batchOk: 0, batchActions: 0, lastBatchCode: null,
            batchTotalMs: [], batchRunMs: [], lastBatchPhases: null,
            authorityDrops: 0, lastAuthorityDrop: null,
        };
    }
    return sess.fastMetrics;
}

function pushMetricSample(list, value) {
    if (!Array.isArray(list) || !Number.isFinite(value) || value < 0) return;
    list.push(Math.round(value * 1000) / 1000);
    if (list.length > FAST_METRIC_SAMPLE_CAP) list.splice(0, list.length - FAST_METRIC_SAMPLE_CAP);
}

function meanOf(values) {
    if (!Array.isArray(values) || !values.length) return null;
    return Math.round(values.reduce((a, b) => a + b, 0) / values.length * 1000) / 1000;
}

function pctOf(values, p) {
    if (!Array.isArray(values) || !values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const at = (sorted.length - 1) * p;
    const lo = Math.floor(at), hi = Math.ceil(at);
    return Math.round((sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo)) * 1000) / 1000;
}

function jitterOf(values) {
    if (!Array.isArray(values) || values.length < 2) return null;
    let sum = 0;
    for (let i = 1; i < values.length; i++) sum += Math.abs(values[i] - values[i - 1]);
    return Math.round(sum / (values.length - 1) * 1000) / 1000;
}

function statOf(values) {
    const list = Array.isArray(values) ? values : [];
    return {
        samples: list.length, meanMs: meanOf(list), p95Ms: pctOf(list, 0.95),
        maxMs: list.length ? Math.max(...list) : null,
        lastMs: list.length ? list[list.length - 1] : null,
    };
}

function fastMetricsView(sess) {
    const m = fastMetrics(sess);
    const intervals = m.frameIntervalsMs;
    const ends = { ...m.streamEnds };
    const unexpectedEnds = (ends.CLIENT_CLOSE || 0) + (ends.WRITE_FAILED || 0) + (ends.BACKPRESSURE_RESET || 0) + (ends.ENTITLEMENT_UNAVAILABLE || 0) + (ends.FAST_LANE_REVOKED || 0);
    return {
        ok: true,
        transportPacing:sess.fastPacing?.view?.()||m.lastPacing||null,
        gate: { requests: m.gateCount, ms: statOf(m.gateMs), lastMs: m.lastGateMs },
        open: {
            count: m.openCount, lastMs: m.openMs, failures: m.openFailures,
            phasesMs: { body: statOf(m.openBodyMs), exec: statOf(m.openExecMs), total: statOf(m.openTotalMs) },
            lastPhases: m.lastOpenPhases,
        },
        rateRequest: sess.rateRequest || null,
        stream: {
            starts: m.streamStarts, resumes: m.streamResumes,
            active: typeof sess.fastStreamEnd === 'function',
            firstFrameMs: {
                samples: m.firstFrameMs.length, meanMs: meanOf(m.firstFrameMs),
                p95Ms: pctOf(m.firstFrameMs, 0.95), maxMs: m.firstFrameMs.length ? Math.max(...m.firstFrameMs) : null,
                lastMs: m.lastFirstFrameMs,
            },
            frameCount: m.frameCount,
            encodeMs: statOf(m.frameEncodeMs),
            serverDeliveryMs: statOf(m.deliveryFromIngestMs),
            intervalMs: {
                samples: intervals.length, meanMs: meanOf(intervals),
                p50Ms: pctOf(intervals, 0.50), p95Ms: pctOf(intervals, 0.95),
                p99Ms: pctOf(intervals, 0.99), maxMs: intervals.length ? Math.max(...intervals) : null,
                jitterMs: jitterOf(intervals),
            },
            droppedOldFrames: m.droppedOldFrames,
            backpressureResets: m.backpressureResets,
            ends,
            unexpectedEnds,
            lastEndCode: m.lastStreamEndCode,
        },
        recovery: { count: m.recoveryMs.length, lastMs: m.lastRecoveryMs, meanMs: meanOf(m.recoveryMs), maxMs: m.recoveryMs.length ? Math.max(...m.recoveryMs) : null },
        input: {
            ops: m.inputOps, ok: m.inputOk, asyncAccepted: m.asyncAccepted || 0, frameChanged: m.inputFrameChanged,
            receiptMs: { samples: m.inputReceiptMs.length, meanMs: meanOf(m.inputReceiptMs), p95Ms: pctOf(m.inputReceiptMs, 0.95), maxMs: m.inputReceiptMs.length ? Math.max(...m.inputReceiptMs) : null },
            queueMs: statOf(m.inputQueueMs), sendMs: statOf(m.inputSendMs), hostReceiptWaitMs: statOf(m.inputHostReceiptWaitMs),
            totalMs: statOf(m.inputTotalMs), lastPhases: m.lastInputPhases,
        },
        batch: {
            count: m.batchCount, ok: m.batchOk, actions: m.batchActions, lastCode: m.lastBatchCode,
            totalMs: statOf(m.batchTotalMs), runMs: statOf(m.batchRunMs), lastPhases: m.lastBatchPhases,
        },
        text: sess.textMetrics ? {
            ops: sess.textMetrics.ops, changed: sess.textMetrics.changed,
            totalMs: statOf(sess.textMetrics.totalMs), queueMs: statOf(sess.textMetrics.queueMs),
            echoWaitMs: statOf(sess.textMetrics.echoMs), last: sess.textMetrics.last || null,
        } : null,
        authority: { drops: m.authorityDrops, lastDrop: m.lastAuthorityDrop },
    };
}

function noteAuthorityDrop(sess, why) {
    const m = fastMetrics(sess);
    m.authorityDrops++;
    m.lastAuthorityDrop = why ? (why.code || why.state || 'unknown') : 'unknown';
}

// Returns one of four states instead of a bare boolean:
//   allow       - a signed authority snapshot binds this exact identity;
//                 observation age and clockSkew are diagnostic metadata;
//   unavailable - file unreadable/truncated/not configured (transient class);
//   revoked     - current snapshot omits the binding or the signature/token is
//                 invalid: this is a real refusal and gets no grace period.
const verifiedAuthorityFiles = new WeakMap();
function authorityState(bridge, sess, claim) {
    if (!claim) return { state: 'revoked', code: 'FAST_LANE_REVOKED' };
    // A Pro ticket is only usable inside the account/device/API-key identity
    // that the issuer signed. Empty fields cannot be used as wildcards.
    if (![claim.account, claim.deviceId, claim.keyId].every((v) => typeof v === 'string' && v.length > 0 && v.length <= 256)) {
        return { state: 'revoked', code: 'FAST_AUTHORITY_IDENTITY_MISSING' };
    }
    if (!authorityAvailable(bridge)) return { state: 'unavailable', code: 'ENTITLEMENT_UNAVAILABLE' };
    try {
        const token = bridge._findGrant ? bridge._findGrant(sess.tokenId) : bridge.tokens.findById(sess.tokenId);
        if (!token || (Number.isFinite(token.expiresAt) && Date.now() >= token.expiresAt)) return { state: 'revoked', code: 'FAST_LANE_REVOKED' };
        // This check applies to both file-backed and function-backed authority.
        // A token rebound to another node must not keep or borrow fast access.
        if (token.boundNodeId !== sess.nodeId) return { state: 'revoked', code: 'FAST_LANE_REVOKED' };
        if (token.localOnly && (token.account!==claim.account || token.deviceId!==claim.deviceId || token.keyId!==claim.keyId)) {
            return {state:'revoked',code:'FAST_AUTHORITY_NOT_BOUND'};
        }
        const wanted = { account: claim.account, deviceId: claim.deviceId, keyId: claim.keyId, nodeId: sess.nodeId, tokenId: sess.tokenId };
        if (typeof bridge.fastAuthority === 'function') {
            return bridge.fastAuthority(wanted) === true ? { state: 'allow', code: 'pro' } : { state: 'revoked', code: 'FAST_LANE_REVOKED' };
        }
        const file = bridge.cfg.fastAuthorityFile;
        let st;
        try { st = fs.statSync(file, {bigint:true}); }
        catch (e) { return { state: 'unavailable', code: e && e.code === 'ENOENT' ? 'FAST_AUTHORITY_MISSING' : 'FAST_AUTHORITY_UNREADABLE' }; }
        if (!st.isFile() || st.size === 0n) return { state: 'unavailable', code: 'FAST_AUTHORITY_EMPTY_OR_NOT_FILE' };
        if (st.size > 1024 * 1024) return { state: 'unavailable', code: 'FAST_AUTHORITY_TOO_LARGE' };
        // The publisher atomically replaces its file four times per second.
        // Reuse only the exact verified identity on an unchanged file.
        // A normal rewrite, rename, key change or expiry is visible at once.
        const secret = secretOf(bridge);
        const stamp = [st.dev,st.ino,st.size,st.ctimeNs,st.mtimeNs].join('/');
        const cached = verifiedAuthorityFiles.get(sess);
        const now = Date.now();
        if (cached && cached.file === file && cached.stamp === stamp && cached.secret === secret &&
            now >= cached.readAt && now - cached.readAt < 250 && now >= cached.issuedAt &&
            now - cached.issuedAt < 1000 && Object.keys(wanted).every(k=>cached.wanted[k]===wanted[k])) {
            return {state:'allow',code:'pro'};
        }
        verifiedAuthorityFiles.delete(sess);
        let encoded;
        try { encoded = fs.readFileSync(file, 'utf8'); }
        catch (e) { return { state: 'unavailable', code: 'FAST_AUTHORITY_UNREADABLE' }; }
        const r = inspectFastAuthority(encoded, secret, wanted);
        if (r.ok) {
            verifiedAuthorityFiles.set(sess,{file,stamp,secret,wanted,issuedAt:r.issuedAt,readAt:now});
            return { state: 'allow', code: 'pro', ageMs:r.ageMs, stale:r.stale, clockSkew:r.clockSkew };
        }
        if (r.code === 'ENTITLEMENT_UNAVAILABLE') return { state: 'unavailable', code: r.code };
        if (r.code === 'FAST_AUTHORITY_STALE') return { state: 'stale', code: r.code, issuedAt: r.issuedAt, ageMs: r.ageMs, matched: true };
        if (r.code === 'FAST_AUTHORITY_BINDING_DRIFT') return { state: 'drift', code: r.code, sameDevice: true, sameToken: r.sameToken === true };
        if (r.code === 'FAST_AUTHORITY_SIGNATURE_INVALID' || r.code === 'FAST_AUTHORITY_NOT_BOUND') return { state: 'revoked', code: r.code };
        // Malformed/truncated content is in the transient class, still bounded by the grace window.
        return { state: 'unavailable', code: r.code || 'FAST_AUTHORITY_UNAVAILABLE' };
    } catch { return { state: 'unavailable', code: 'FAST_AUTHORITY_UNAVAILABLE' }; }
}

function auditAuthorityOnce(bridge, sess, state, code) {
    const tag = state + ':' + (code || '');
    if (sess.fastAuthorityLastState === tag) return;
    sess.fastAuthorityLastState = tag;
    try { bridge.audit.append('fast-authority-' + state, { sessionId: sess.id, generation: sess.generation, code: code || null }); }
    catch (e) { /* audit must not change the gate result */ }
}

function authorityAllows(bridge, sess, claim) {
    const s = authorityState(bridge, sess, claim);
    const now = nowMono();
    const strict = bridge?.cfg?.fastAuthorityStrict === true || /^k_/.test(claim?.keyId || '');
    const grace = Number.isFinite(bridge && bridge.cfg && bridge.cfg.fastAuthorityGraceMs) ? bridge.cfg.fastAuthorityGraceMs : 10000;
    if (s.state === 'allow') {
        sess.fastAuthorityGoodMono = now;
        sess.fastAuthorityLastState = 'allow';
        return true;
    }
    if (s.state === 'drift') {
        // Only a refreshed API-key id for the same account+device+node+session
        // token is a safe drift. A different token is not drift and must not
        // borrow a Pro ticket. Strict mode can still require the exact key id.
        if (strict || s.sameToken !== true) {
            sess.fastAuthorityGoodMono = null;
            auditAuthorityOnce(bridge, sess, 'revoked', s.code);
            return false;
        }
        sess.fastAuthorityGoodMono = now;
        auditAuthorityOnce(bridge, sess, 'binding-drift', s.code);
        return true;
    }
    if (s.state === 'revoked') {
        sess.fastAuthorityGoodMono = null;
        auditAuthorityOnce(bridge, sess, 'revoked', s.code);
        return false;
    }
    // A signed, matched snapshot that is merely late proves the binding up to
    // its issuedAt; grant only the bounded authority grace window. Missing or
    // malformed authority is allowed only while a previous fresh allow is
    // still inside that same window. This keeps already-verified Pro lanes
    // alive through a short publisher/restart glitch without becoming an
    // unlimited fail-open. A fresh signed omission or bad signature is in
    // state=revoked above and never gets grace.
    if (s.state === 'stale' && s.matched === true && Number.isFinite(s.ageMs) && s.ageMs <= grace) {
        auditAuthorityOnce(bridge, sess, 'stale-grace', s.code);
        return true;
    }
    const good = sess.fastAuthorityGoodMono;
    if (Number.isFinite(good) && now - good <= grace) {
        auditAuthorityOnce(bridge, sess, s.state + '-grace', s.code);
        return true;
    }
    auditAuthorityOnce(bridge, sess, s.state + '-expired', s.code);
    return false;
}

function authorityRefusal(why, bridge) {
    const strict = !!(bridge && bridge.cfg && bridge.cfg.fastAuthorityStrict === true);
    const revoked = why && (why.state === 'revoked' || (why.state === 'drift' && (strict || why.sameToken !== true)));
    return revoked
        ? { status: 403, code: 'FAST_LANE_REVOKED' }
        : { status: 503, code: 'ENTITLEMENT_UNAVAILABLE' };
}
function pinTicket(sess, claim) {
    const account = claim && typeof claim.account === 'string' ? claim.account : '';
    const deviceId = claim && typeof claim.deviceId === 'string' ? claim.deviceId : '';
    if (!sess.fastPin) {
        sess.fastPin = { account, deviceId };
        return true;
    }
    return sess.fastPin.account === account && sess.fastPin.deviceId === deviceId;
}

function sameFastIdentity(a, b) {
    return !!(a && b && a.account === b.account && a.deviceId === b.deviceId && a.keyId === b.keyId);
}

// Ticket lifetime is the admission limit. A lane that actually opened can
// continue only under the very same live session, an unexpired Pro plan
// and signed, exact authority. Never extend the ticket or reuse grace after
// a close, a revocation, a missing publisher or an identity change.
function canContinuePinned(bridge, sess, claim) {
    return bridge.session === sess && sess.state === 'live' && !sess.cancelled &&
        (sess.fastOpened === true || sess.fastLaneResumable === true) &&
        sess.fastSession != null && sameFastIdentity(claim, sess.fastClaim) &&
        Number.isFinite(claim.exp) && claim.exp <= Date.now() &&
        decideFastLane(claim).allow && decideFastLane(sess.fastClaim).allow &&
        authorityState(bridge, sess, sess.fastClaim).state === 'allow';
}

// If the short-lived video ticket expires during a publisher stall, the
// media lane must stop. Remember which live session may try a *new* ticket.
// An explicit stop, changed binding, invalid signature, or revoked plan
// never creates this retry state. No input or old ticket is retained here.
function dropForAuthority(bridge, sess, why = authorityState(bridge, sess, sess.fastClaim)) {
    const transient = why.state === 'stale' || why.state === 'unavailable';
    const retry = transient && sess.fastClaim && (sess.fastOpened || sess.fastLaneResumable || sess.fastAuthorityRetry)
        ? { account: sess.fastClaim.account, deviceId: sess.fastClaim.deviceId, keyId: sess.fastClaim.keyId,
            generation: sess.generation, tokenId: sess.tokenId, nodeId: sess.nodeId }
        : null;
    const refused = authorityRefusal(why, bridge);
    const released = dropFast(sess, transient ? refused.code : 'FAST_LANE_REVOKED');
    sess.fastAuthorityRetry = retry;
    return released;
}

function dropFast(sess, endCode) {
    sess.fastAuthorityRetry = null;
    let releasedKeys = [];
    if (sess.fastSession && typeof sess.fastSession.review === 'function') {
        const dropped = sess.fastSession.review(null);
        releasedKeys = dropped && dropped.releasedKeys || [];
    }
    sess.fastOpened = false;
    sess.fastLaneResumable = false;
    if (sess.fastAuthorityTimer) {clearInterval(sess.fastAuthorityTimer);sess.fastAuthorityTimer=null;}
    if (sess.fastStreamEnd) sess.fastStreamEnd(endCode || "FAST_LANE_REVOKED");
    return releasedKeys;
}
// Fast open/input/batch require a license ticket. The client cannot pass
// the receipt or the claim in the body.
async function handleAiSession(bridge, req, res, sessionId, url) {
    const requestStartedMono = nowMono();
    let gateDoneMono = requestStartedMono;
    const auth = bridge._auth(req, ['assistant']);
    if (!auth.ok) return bridge._err(res, auth.code, auth.error);
    const sess = bridge._getSession(sessionId);
    if (!sess && bridge._wasStopped?.(sessionId,auth.rec.id)) return bridge._err(res,410,'USER_DISCONNECT');
    if (!sess) return bridge._err(res, 404, 'session-not-found');
    if (sess.tokenId !== auth.rec.id) return bridge._err(res, 403, 'session-owned-by-other-token');
    if (bridge._grantActive && !bridge._grantActive(sess)) return bridge._err(res,403,'authorization-revoked');
    const path = url.pathname;
    const plane = ensurePlane(sess,bridge);
    if (req.method === 'GET' && path.endsWith('/frame/latest')) {
        const view = url.searchParams?.get('allowHistorical') === '1' ? plane.available() : plane.latest();
        if (view.stale || !view.ok) {
            Promise.resolve(bridge._requestSharedRefresh?.(sess,'ai-snapshot')).catch(()=>{});
        }
        const after=url.searchParams?.get('afterSeq');
        if (after!=null && /^\d{1,16}$/.test(after) &&
                (!view.ok || view.stale || !(view.frame?.seq>Number(after)))) {
            // No large JPEG encoding or copy over the socket on an idle poll.
            return bridge._json(res,200,{ok:true,unchanged:true,mode:'snapshot',video:false});
        }
        if (view.ok && !view.stale) noteDelivery(bridge, sess, view.frame);
        return bridge._json(res, view.ok ? 200 : 409, { ...view, mode: 'snapshot', video: false });
    }
    if (req.method === 'GET' && path.endsWith('/frame/region')) {
        const box = {
            x: Number(url.searchParams.get('x')), y: Number(url.searchParams.get('y')),
            w: Number(url.searchParams.get('w')), h: Number(url.searchParams.get('h')),
        };
        const view = plane.region(box);
        if (view.ok) noteDelivery(bridge, sess, view.frame);
        return bridge._json(res, view.ok ? 200 : 409, { ...view, mode: 'snapshot', video: false });
    }
    const seqMatch = path.match(/\/frame\/seq\/(\d+)$/);
    if (req.method === 'GET' && seqMatch) {
        const view = plane.bySeq(Number(seqMatch[1]));
        return bridge._json(res, view.ok ? 200 : 409, { ...view, video: false });
    }
    if (req.method === 'POST' && path.endsWith('/frame/keyframe')) {
        const asked = plane.requestKeyframe();
        if (typeof bridge._requestSharedRefresh === 'function') {
            Promise.resolve(bridge._requestSharedRefresh(sess, 'ai-keyframe')).catch(() => {});
        }
        return bridge._json(res, 200, { ...asked, mode: 'snapshot', video: false });
    }
    if (req.method === 'POST' && path.endsWith('/ai/op')) {
        if (!sess.snapshotControl) {
            sess.snapshotControl = createFastSession({
                tier: 'snapshot', acceptTransportOnly:true, deviceId: sess.nodeId, sessionId: sess.id, plane,
                operationId: () => crypto.randomUUID(),
                releaseInput: (op) => {
                    // Only release keys previously recorded on this exact transport.
                    if (op.kind==="up" && sess.kvm?.input && Number.isFinite(op.x) && Number.isFinite(op.y)) return sess.kvm.input.up(0x04,op.x,op.y);
                    const code=Number(op.code);
                    if (Number.isInteger(code) && code >= 1 && code <= 255 && sess.kvm && sess.kvm.input)
                        return sess.kvm.input.key(code===91||code===92?3:1,code);
                },
                hostReceipt: (op) => (typeof bridge.hostReceiptFor === 'function' ? bridge.hostReceiptFor(op) : null),
                sendInput: (op) => bridge.session === sess && sess.state === 'live' ? bridge.fastSendInput(op) : false,
            });
            sess.snapshotControl.open();
        }
        let body = {};
        try { body = await bridge._readBody(req); } catch (e) { return bridge._err(res, 400, e.message); }
        if (bridge.session !== sess || sess.state !== 'live') return bridge._err(res,409,'session-replaced');
        const cancellation = new AbortController();
        const cancel = () => cancellation.abort();
        req.once?.('aborted',cancel);
        res.once?.('close',cancel);
        if (req.aborted || res.destroyed) cancel();
        // Retire a downgraded video lane before queuing ordinary input.
        // Its 250 ms review timer may not yet have seen the change.
        if (sess.fastOpened && sess.fastClaim) reviewFastAuthority(bridge,sess);
        const run = () => sess.snapshotControl.runOp({
            opId: body && body.opId, kind: body && body.kind, code: body && body.code,
            x: body && body.x, y: body && body.y, space: body && body.space,
            clientW: body && body.clientW, clientH: body && body.clientH,
            screenW: sess.kvm && sess.kvm.screenW, screenH: sess.kvm && sess.kvm.screenH,
            deltaY: body && body.deltaY, dy: body && body.dy, delta: body && body.delta,
            notches: body && body.notches, amount: body && body.amount, wheel: body && body.wheel,
            deltaX: body && body.deltaX, dx: body && body.dx, scrollY: body && body.scrollY,
            display: body && body.display, expired: body && body.expired === true,
        }, body && body.auto === true, {signal:cancellation.signal, includeFrame:body?.includeFrame});
        let result;
        try {
            result = await (sess.fastOpened && sess.fastSession?.runCompanion ? sess.fastSession.runCompanion(run) : run());
        } finally {
            req.removeListener?.('aborted',cancel);
            res.removeListener?.('close',cancel);
        }
        const status = !result.ok ? 409 : result.hostReceipt ? 200 : 202;
        return bridge._json(res, status, { ...result, fast: false, mode: 'snapshot', video: false });
    }
    const ticket = req.headers && (req.headers['x-qfr-entitlement'] || '');
    let checked = verifyTicket(ticket, secretOf(bridge), Date.now());
    if (!checked.ok) {
        // 2026-12-26 field fix (continuous stream ended after ~120 s and every
        // follow-up returned 409 FAST_CLOSED): the signed bearer ticket is
        // short-lived, but the fast lane is bound to an exact pinned identity
        // and the live authority snapshot is refreshed every 250 ms. When the
        // signature is valid and only exp passed, keep the SAME pinned lane
        // alive while current signed authority still allows that identity.
        // A different identity, bad signature or authority refusal below is
        // still refused exactly as before.
        if (checked.code === 'ENTITLEMENT_EXPIRED' && !path.endsWith('/fast/open') &&
            canContinuePinned(bridge, sess, checked.claim)) {
            checked = { ok: true, code: 'pro', claim: sess.fastClaim, expiredTicket: true };
        }
    }
    if (!checked.ok) {
        // A signed ticket whose account is ordinary, expired or revoked is
        // not a fast-lane credential, but opening the snapshot channel is
        // strictly lower privilege and is exactly what the dual-channel
        // policy requires. Decide this only from the verified claim; never
        // from a header/body flag and never pin/open a fast session here.
        if (checked.claim && req.method === 'POST' && path.endsWith('/fast/open') &&
            (checked.code === 'FAST_LANE_PRO_REQUIRED' || checked.code === 'FAST_LANE_REVOKED')) {
            let snapshotBody = {};
            try { snapshotBody = await bridge._readBody(req); } catch (e) { return bridge._err(res, 400, e.message); }
            const snapshotChoice = requestedChannel(snapshotBody);
            if (!snapshotChoice.valid) {
                return bridge._json(res, 400, { ok: false, code: 'BAD_CHANNEL', ask: false, fast: false, video: false, fallback: 'snapshot' });
            }
            const snapshotOpen = decideFastOpen({ claim: checked.claim, now: Date.now(), chosen: snapshotChoice.chosen });
            if (!snapshotOpen.proceed && snapshotOpen.body.channel === 'snapshot') {
                return bridge._json(res, snapshotOpen.status, snapshotOpen.body);
            }
        }
        // A foreign/invalid ticket must only be refused for this request. It
        // must not knock out another account's already-authorized fast lane.
        const affectsCurrent = sameFastIdentity(checked.claim, sess.fastClaim);
        // A repeated open still needs a fresh ticket. Refusing that request
        // must not disconnect a separately authorized active stream.
        const staleRetry = checked.code === 'ENTITLEMENT_EXPIRED' &&
            path.endsWith('/fast/open') && canContinuePinned(bridge, sess, checked.claim);
        const releasedKeys = affectsCurrent && !staleRetry ? dropFast(sess) : [];
        const status = checked.code === 'ENTITLEMENT_UNAVAILABLE' ? 503 : 403;
        return bridge._json(res, status, {
            ok: false, code: checked.code, fallback: 'snapshot', fast: false, video: false, releasedKeys,
        });
    }
    // Stop-only requests from the verified, pinned owner must still work
    // when the app has already closed its media socket or the publisher
    // is lagging. Neither request opens a lane or grants access.
    if (req.method === 'POST' && (path.endsWith('/fast/pause') || path.endsWith('/fast/close'))) {
        if (!sess.fastSession || !sameFastIdentity(checked.claim, sess.fastClaim)) {
            return bridge._json(res,409,{ok:false,code:'FAST_CLOSED',fallback:'snapshot',fast:false});
        }
        if (path.endsWith('/fast/pause')) return bridge._json(res,200,sess.fastSession.userTakeover());
        if (sess.fastStreamEnd) sess.fastStreamEnd('USER_DISCONNECT');
        sess.fastOpened = false;
        sess.fastLaneResumable = false;
        if (sess.fastAuthorityTimer) {clearInterval(sess.fastAuthorityTimer);sess.fastAuthorityTimer=null;}
        sess.fastAuthorityRetry = null;
        const out = sess.fastSession.disconnect();
        // fast/close alone only leaves the fast lane (snapshot control may stay).
        // A caller that means "stop" must not leave a live session occupying
        // the single-session slot: pass endSession:true (or call
        // POST /session/:id/close, POST /session/:id/stop, DELETE /session/:id).
        let closeBody = {};
        try { closeBody = await bridge._readBody(req); } catch (e) { closeBody = {}; }
        if (closeBody && (closeBody.endSession === true || closeBody.closeSession === true || closeBody.stop === true || closeBody.scope === 'session')) {
            const closed = await bridge._closeSession('assistant-close', sess);
            return bridge._json(res, 200, { ...out, sessionClosed: true, close: closed });
        }
        return bridge._json(res, 200, out);
    }
    if (!authorityAllows(bridge, sess, checked.claim)) {
        const why = authorityState(bridge, sess, checked.claim);
        const refused = authorityRefusal(why, bridge);
        // As above: only the currently pinned identity can end its own lane.
        // Wrong-device/wrong-account tickets are rejected without a cross-kick.
        if (sameFastIdentity(checked.claim, sess.fastClaim)) {
            noteAuthorityDrop(sess, why);
            dropForAuthority(bridge, sess, why);
        }
        return bridge._json(res, refused.status, {
            ok: false, code: refused.code,
            ...(req.method === 'POST' && path.endsWith('/fast/input') ? { dispatched:false } : {}),
            why: why.code, authorityState: why.state, authorityStrict: bridge.cfg.fastAuthorityStrict === true,
            fallback: 'snapshot', fast: false, video: false,
        });
    }
    const retry = sess.fastAuthorityRetry;
    const restart = retry && ((req.method === 'GET' && path.endsWith('/fast/stream')) ||
        (req.method === 'POST' && (path.endsWith('/fast/input') || path.endsWith('/fast/batch'))));
    if (restart) {
        if (bridge.session !== sess || sess.cancelled || sess.state !== 'live' || retry.generation !== sess.generation ||
            retry.tokenId !== sess.tokenId || retry.nodeId !== sess.nodeId || !sameFastIdentity(checked.claim, retry)) {
            return bridge._json(res, 409, { ok: false, code: 'FAST_CLOSED', fast: false, fallback: 'snapshot' });
        }
        // Unlike an uninterrupted stream, restarting requires a live
        // ticket and a fresh exact row. No timestamp grace on this path.
        if (checked.expiredTicket || authorityState(bridge, sess, checked.claim).state !== 'allow') {
            return bridge._json(res, 503, { ok: false, code: 'ENTITLEMENT_UNAVAILABLE', dispatched: false });
        }
    }
    if (!pinTicket(sess, checked.claim)) {
        return bridge._json(res, 403, { ok: false, code: 'WRONG_DEVICE', fallback: 'snapshot', fast: false, video: false });
    }
    sess.fastClaim = checked.claim;
    gateDoneMono=nowMono();
    {
        const gm=fastMetrics(sess);
        gm.gateCount++;
        gm.lastGateMs=gateDoneMono-requestStartedMono;
        pushMetricSample(gm.gateMs, gm.lastGateMs);
    }
    if (req.method === 'GET' && path.endsWith('/fast/metrics')) {
        return bridge._json(res, 200, fastMetricsView(sess));
    }
    if (req.method === 'POST' && path.endsWith('/fast/open')) {
        const m = fastMetrics(sess);
        let openBody = {};
        try { openBody = await bridge._readBody(req); } catch (e) { return bridge._err(res, 400, e.message); }
        const bodyDoneMono=nowMono();
        const choice = requestedChannel(openBody);
        if (!choice.valid) {
            return bridge._json(res, 400, { ok: false, code: 'BAD_CHANNEL', ask: false, fast: false, video: false, fallback: 'snapshot' });
        }
        // A Pro entitlement without a user choice must ask; ordinary, expired
        // and revoked entitlements open the snapshot channel directly. A
        // declared legacy transport is an explicit choice and keeps its old
        // compatibility behaviour below.
        if (!choice.legacyTransport) {
            const channel = decideFastOpen({ claim: checked.claim, now: Date.now(), chosen: choice.chosen });
            if (!channel.proceed) {
                if (channel.body.code === 'CHANNEL_CHOICE_REQUIRED') m.openFailures++;
                return bridge._json(res, channel.status, channel.body);
            }
        }
        const session = fastOf(bridge, sess, checked.claim);
        if (choice.chosen === 'snapshot' && sess.fastStreamEnd) sess.fastStreamEnd('CHANNEL_CHANGE');
        session.setTransport(choice.chosen === 'snapshot' ? 'snapshot' : 'frames');
        const opened = session.open();
        if (!opened.ok) {
            m.openFailures++;
            sess.fastOpened = false;
            const why = opened.code === 'FAST_LANE_REVOKED' ? authorityState(bridge, sess, sess.fastClaim) : null;
            return bridge._json(res, 403, why ? { ...opened, why: why.code, authorityState: why.state } : opened);
        }
        if (choice.chosen === 'snapshot') opened.channel = 'snapshot';
        else if (opened.fast === true) opened.channel = 'video';
        if (choice.chosen === 'snapshot' || opened.fast !== true) {
            opened.ask = false;
            opened.reason = opened.fast === true ? 'PRO_ACTIVE' : (opened.fallbackReason || 'SNAPSHOT_ONLY');
        }
        sess.fastOpened = true;
        sess.fastLaneResumable = false;
        sess.fastAuthorityRetry = null;
        const execDoneMono=nowMono();
        m.openCount++;
        m.openMs = Math.round((execDoneMono - requestStartedMono) * 1000) / 1000;
        pushMetricSample(m.openBodyMs, bodyDoneMono-gateDoneMono);
        pushMetricSample(m.openExecMs, execDoneMono-bodyDoneMono);
        pushMetricSample(m.openTotalMs, execDoneMono-requestStartedMono);
        m.lastOpenPhases={
            gateMs:Math.round((gateDoneMono-requestStartedMono)*1000)/1000,
            bodyMs:Math.round((bodyDoneMono-gateDoneMono)*1000)/1000,
            execMs:Math.round((execDoneMono-bodyDoneMono)*1000)/1000,
            totalMs:Math.round((execDoneMono-requestStartedMono)*1000)/1000,
        };
        if (!sess.fastAuthorityTimer) {
            sess.fastAuthorityTimer=setInterval(()=>reviewFastAuthority(bridge,sess),250);
            sess.fastAuthorityTimer.unref();
        }
        return bridge._json(res, 200, opened);
    }
    // Returning from background: a fresh GET /fast/stream may arrive before
    // the OS reports the old (half-open, backpressured) stream socket closed.
    // There is only one controller for this session, so replace the stale
    // stream now and let the normal resumable path open a new one. Without
    // this, the new request got STREAM_ALREADY_OPEN forever and the frozen
    // old picture stayed on screen.
    if (req.method === 'GET' && path.endsWith('/fast/stream') && sess.fastStreamEnd) {
        try { sess.fastStreamEnd('CLIENT_CLOSE'); } catch (e) {}
    }
    const session = fastOf(bridge, sess, checked.claim);
    if (!sess.fastOpened || !sess.fastSession) {
        // Returning from an app switch: the old stream socket closed
        // (CLIENT_CLOSE/WRITE_FAILED) and left a resumable lane. A GET stream
        // with the still-valid pinned ticket may re-subscribe; it is not a
        // new authority grant, and the ticket/authority checks above already
        // ran. Force a fresh keyframe so the returning canvas never paints a
        // pre-switch recipe as current.
        // 2026-12-26 field fix: a transient stream socket loss left fastOpened
        // false, so the next /fast/input answered 409 FAST_CLOSED until the
        // client re-issued GET /fast/stream. A still-valid pinned ticket +
        // live authority may now re-open the same resumable lane directly;
        // explicit /fast/close, revocation and expiry still clear
        // fastLaneResumable and remain non-resumable.
        const wantsResume = (req.method === 'GET' && path.endsWith('/fast/stream')) ||
            (req.method === 'POST' && (path.endsWith('/fast/input') || path.endsWith('/fast/batch')));
        const canResume = wantsResume && (sess.fastLaneResumable === true || restart) && sess.fastSession;
        if (!canResume) return bridge._json(res,409,{ok:false,code:'FAST_CLOSED',fallback:'snapshot',fast:false});
        const resumed = session.open();
        if (!resumed.ok) return bridge._json(res, 403, { ...resumed, fallback: 'snapshot' });
        sess.fastOpened = true; sess.fastLaneResumable = false;
        sess.fastAuthorityRetry = null;
        if (!sess.fastAuthorityTimer) {
            sess.fastAuthorityTimer = setInterval(()=>reviewFastAuthority(bridge,sess),250);
            sess.fastAuthorityTimer.unref();
        }
        try { if (plane && typeof plane.requestKeyframe === 'function') plane.requestKeyframe(); } catch (e) {}
        if (typeof bridge._requestSharedRefresh === 'function') {
            Promise.resolve(bridge._requestSharedRefresh(sess, 'fast-stream-resume')).catch(()=>{});
        }
    }
    if (req.method === 'GET' && path.endsWith('/fast/stream')) {
        if (session.transportMode() !== 'frames') return bridge._json(res,409,{ok:false,code:'SNAPSHOT_NOT_VIDEO',fallback:'snapshot',video:false});
        if (sess.fastStreamEnd) return bridge._json(res,409,{ok:false,code:'STREAM_ALREADY_OPEN'});
        const m = fastMetrics(sess);
        m.streamStarts++;
        if (m.streamStarts > 1) m.streamResumes++;
        const streamStartedMono = nowMono();
        let lastWriteMono=streamStartedMono;
        const heartbeatMs=Math.max(500,Number(bridge.cfg.fastHeartbeatMs)||5000);
        let ended=false, blocked=false, timer, unsubscribe, bpTimer=null;
        let sentSeq=null,lastRefreshAt=0,lastAuthCheck=0,firstFrameAtMono=null,lastDeliveredMono=null;
        const refs=req.headers?.['x-qfr-frame-format']==='rect-refs-v1';
        // Each subscription starts with its own complete image. Track only
        // descriptors from its last accepted write, including after drain.
        let previous=null;
        let lastCursorSeq=0,unsubscribeCursor=null;
        const pacer=createVideoPacer({now:nowMono,requestRate:fps=>{
            if(!ended&&bridge.session===sess&&sess.fastStreamEnd===end)setRate(sess,fps);
        }});
        sess.fastPacing=pacer;
        const onDrain=()=>{
            if (ended || sess.fastStreamEnd !== end || !blocked) return;
            blocked=false;
            pacer.drained();
            sess.fastStreamBlocked=false;
            if (bpTimer) { clearTimeout(bpTimer); bpTimer=null; }
            emitCursor(sess.kvm?.cursor);
            const latest=plane.latest();
            if (latest.ok) emit(latest.frame);
        };
        const onClose=()=>end('CLIENT_CLOSE');
        const onRequestClose=()=>{ if (!req.complete) onClose(); };
        const end=(code)=>{
            if (ended) return;
            ended=true; clearInterval(timer); if (unsubscribe) unsubscribe();
            pacer.stop();m.lastPacing=pacer.view();if(sess.fastPacing===pacer)sess.fastPacing=null;
            if (unsubscribeCursor) unsubscribeCursor();
            res.removeListener?.('drain', onDrain);
            res.removeListener?.('close', onClose);
            req.removeListener?.('aborted', onClose);
            req.removeListener?.('close', onRequestClose);
            if (bpTimer) { clearTimeout(bpTimer); bpTimer=null; }
            m.streamEnds[code] = (m.streamEnds[code] || 0) + 1;
            if (code === 'BACKPRESSURE_RESET') m.backpressureResets++;
            m.lastStreamEndCode = code;
            m.lastStreamEndMono = nowMono();
            if (sess.fastStreamEnd===end) {
                sess.fastStreamEnd=null;
                setRate(sess,10);
                sess.fastStreamBlocked=false;
            }
            if (code==='CLIENT_CLOSE' || code==='WRITE_FAILED' || code==='BACKPRESSURE_RESET') {
                sess.fastOpened=false;
                sess.fastLaneResumable=true;
                if (sess.fastAuthorityTimer) {clearInterval(sess.fastAuthorityTimer);sess.fastAuthorityTimer=null;}
                session.disconnect({ preservePause:true });
            }
            if (code==='BACKPRESSURE_RESET' || (blocked && code==='CLIENT_CLOSE' && typeof res.destroy==='function')) {
                // Drop the queued old frames with the socket instead of
                // flushing a backlog to a returning client. The client's next
                // GET /fast/stream (same valid ticket) resumes from a fresh
                // keyframe through the resumable lane above.
                try { res.destroy(); } catch (e) {}
                return;
            }
            try { if (!blocked) res.write(JSON.stringify({type:'end',code,complete:false})+'\n'); res.end(); } catch {}
        };
        // State lines can fill the socket just as frame lines can. A blocked
        // state with no subsequent frame must also be recoverable.
        const writeLine=(line)=>{
            const accepted=res.write(line);
            lastWriteMono=nowMono();
            if (ended || sess.fastStreamEnd !== end) return false;
            blocked = !accepted;
            if(blocked)pacer.blocked();
            sess.fastStreamBlocked = blocked;
            if (blocked && !bpTimer) {
                const bpMs = Number.isFinite(bridge.cfg.fastBackpressureResetMs) && bridge.cfg.fastBackpressureResetMs >= 50
                    ? bridge.cfg.fastBackpressureResetMs : 1500;
                bpTimer = setTimeout(() => { bpTimer=null; if (blocked) end('BACKPRESSURE_RESET'); }, bpMs);
                if (bpTimer.unref) bpTimer.unref();
            }
            return true;
        };
        sess.fastStreamEnd=end;
        sess.lastStreamState=null;
        sess.fastStreamBlocked=false;
        const valid=()=> {
            if (bridge.session!==sess || sess.state!=='live' || !sess.fastOpened) {
                dropFast(sess); end('FAST_LANE_REVOKED'); return false;
            }
            const nowWall=Date.now();
            // The 250 ms review timer owns revocation. Re-check the cheap
            // injected authority function on each frame, but cap the
            // file-backed signed-authority read + HMAC at 4/s so a high tile
            // rate cannot spend the event loop on fs reads.
            if (typeof bridge.fastAuthority === 'function' || nowWall - lastAuthCheck >= 250) {
                lastAuthCheck=nowWall;
                if (!authorityAllows(bridge,sess,sess.fastClaim)) {
                    const why = authorityState(bridge, sess, sess.fastClaim);
                    const refused = authorityRefusal(why, bridge);
                    noteAuthorityDrop(sess, why);
                    dropForAuthority(bridge, sess, why); end(refused.code); return false;
                }
                const tv=verifyTicket(ticket,secretOf(bridge),nowWall);
                if (!tv.ok) {
                    if (tv.code !== 'ENTITLEMENT_EXPIRED') { dropFast(sess); return false; }
                    if (!canContinuePinned(bridge,sess,tv.claim)) { dropForAuthority(bridge,sess); return false; }
                }
            }
            return true;
        };
        const emitCursor=(cursor)=>{
            if (ended||blocked||!cursor||cursor.generation!==sess.generation||cursor.seq<=lastCursorSeq||!valid()) return;
            try {
                if(writeLine(JSON.stringify({type:'cursor',cursor})+'\n'))lastCursorSeq=cursor.seq;
            } catch {end('WRITE_FAILED');}
        };
        const emit=(frame)=>{
            // While the client is backpressured, keep only the latest frame
            // in the plane and skip JSON.stringify/base64 work per tile.
            if (ended || blocked || !frame || frame.seq===sentSeq) return;
            if (!valid()) return;
            // Default clients always receive self-contained pictures. The
            // optional format references immutable, byte-identical rectangles
            // in the previous transmitted picture, never a dropped frame.
            const encodeStartedMono=nowMono();
            const {jpeg,_ingressMono,...rest}=frame;
            const message={type:'frame',continuous:true,video:false,frame:rest};
            if (refs && previous && frame.kind==='composite' && frame.width===previous.width &&
                    frame.height===previous.height && Array.isArray(frame.rects)) {
                let reused=false;
                const rects=frame.rects.map(rect=>{
                    if (!previous.indices.has(rect)) return rect;
                    reused=true;
                    return previous.indices.get(rect);
                });
                if (reused) { message.baseSeq=sentSeq; rest.rects=rects; }
            }
            const line=JSON.stringify(message)+'\n';
            pushMetricSample(m.frameEncodeMs,nowMono()-encodeStartedMono);
            try {
                if (!writeLine(line)) return;
                noteDelivery(bridge,sess,frame);
                if (refs) previous=Array.isArray(frame.rects) ? {
                    width:frame.width,height:frame.height,indices:new Map(frame.rects.map((r,i)=>[r,i])),
                } : null;
                sentSeq=frame.seq; sess.lastStreamState=null;
                const deliveredAtMono=nowMono();
                if (firstFrameAtMono === null) {
                    firstFrameAtMono=deliveredAtMono;
                    const firstMs=deliveredAtMono-streamStartedMono;
                    m.lastFirstFrameMs=firstMs;
                    pushMetricSample(m.firstFrameMs, firstMs);
                    if (m.lastStreamEndMono != null) {
                        const recoveryMs=Math.max(0, deliveredAtMono-m.lastStreamEndMono);
                        m.lastRecoveryMs=recoveryMs;
                        pushMetricSample(m.recoveryMs, recoveryMs);
                    }
                }
                if (lastDeliveredMono !== null) pushMetricSample(m.frameIntervalsMs, deliveredAtMono-lastDeliveredMono);
                lastDeliveredMono=deliveredAtMono;
                if(Number.isFinite(frame._ingressMono)) pushMetricSample(m.deliveryFromIngestMs,deliveredAtMono-frame._ingressMono);
                m.frameCount++;
                m.lastFrameSeq=frame.seq;
            } catch {end('WRITE_FAILED');}
        };
        res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store','X-Accel-Buffering':'no',
            ...(refs ? {'X-QFR-Frame-Format':'rect-refs-v1'} : {})});
        if (typeof res.flushHeaders==='function') res.flushHeaders();
        const subscription=session.subscribe(emit);
        unsubscribe=subscription.unsubscribe;
        if (!subscription.ok) { dropFast(sess); return; }
        setRate(sess,60);
        if(typeof sess.kvm?.subscribeCursor==='function')unsubscribeCursor=sess.kvm.subscribeCursor(emitCursor);
        res.on('drain',onDrain);
        res.on('close',onClose);
        req.on('aborted',onClose);
        req.on('close',onRequestClose);
        emitCursor(sess.kvm?.cursor);
        const current=plane.latest();
        if (current.ok) emit(current.frame);
        else if (typeof bridge._requestSharedRefresh==='function') {
            lastRefreshAt=Date.now();
            Promise.resolve(bridge._requestSharedRefresh(sess,'fast-stream-open')).catch(()=>{});
        }
        if (ended) return;
        timer=setInterval(()=>{
            if (!valid()) return;
            pacer.tick();
            // A quiet desktop is valid. Keep idle proxies alive and let the
            // client distinguish silence from a half-open TCP connection.
            if (!blocked && nowMono()-lastWriteMono>=heartbeatMs) {
                try {
                    if (!writeLine('{"type":"heartbeat","complete":false}\n')) return;
                } catch { end('WRITE_FAILED'); return; }
            }
            // First-frame deadline (target <= 1 s): a fresh stream may have no
            // complete plane picture and the 5 s watchdog would not fire yet.
            // Ask for a keyframe/refresh again every 500 ms until the first
            // frame is delivered instead of sitting silent for seconds.
            if (firstFrameAtMono === null && typeof bridge._requestSharedRefresh==='function' && Date.now()-lastRefreshAt>=500) {
                lastRefreshAt=Date.now();
                // Keep tiles already received: a slow refresh can span several
                // timer ticks. Only explicit invalidation starts a new base.
                Promise.resolve(bridge._requestSharedRefresh(sess,'fast-first-frame')).catch(()=>{});
            }
            const watched=plane.watchdog();
            if (watched) {
                if (!blocked && sess.lastStreamState!==watched) {
                    try {
                        if (!writeLine(JSON.stringify({type:'state',code:watched,complete:false})+'\n')) return;
                        sess.lastStreamState=watched;
                    } catch { end('WRITE_FAILED'); return; }
                }
                if (typeof bridge._requestSharedRefresh==='function' && Date.now()-lastRefreshAt>=1000) {
                    lastRefreshAt=Date.now();
                    Promise.resolve(bridge._requestSharedRefresh(sess,'fast-watchdog')).catch(()=>{});
                }
            }
        },250);
        if (timer.unref) timer.unref();
        return;
    }
    if (req.method === 'GET' && path.endsWith('/fast/receipt')) {
        const reply = session.receiptFor(url.searchParams.get('opId'));
        if (!reply) return bridge._json(res,404,{ok:false,code:'RECEIPT_UNKNOWN',replayed:false});
        return bridge._json(res, reply.pending ? 202 : 200, reply);
    }
    if (req.method === 'GET' && path.endsWith('/fast/status')) {
        const d = session.review(checked.claim);
        const compatibility = session.transportMode() === 'snapshot';
        return bridge._json(res, d.ok ? 200 : 403, {
            ...d,
            video: false, continuousFrames: d.fast === true && !compatibility,
            compatibility,
            ...(compatibility && d.fast === true ? { code: 'SNAPSHOT_NOT_VIDEO' } : {}),
        });
    }
    let body = {};
    try { body = await bridge._readBody(req); } catch (e) { return bridge._err(res, 400, e.message); }
    const bodyDoneMono=nowMono();
    if (req.method === 'POST' && path.endsWith('/fast/input')) {
        const inputStartedMono = nowMono();
        const timings = {};
        const cancellation = new AbortController();
        const cancel = () => cancellation.abort();
        req.once?.('aborted',cancel);
        res.once?.('close',cancel);
        if (req.aborted || res.destroyed) cancel();
        let result;
        try {
            result = await session.runOp({
                opId: body && body.opId, kind: body && body.kind, code: body && body.code,
                x: body && body.x, y: body && body.y, space: body && body.space,
                clientW: body && body.clientW, clientH: body && body.clientH,
                screenW: sess.kvm && sess.kvm.screenW, screenH: sess.kvm && sess.kvm.screenH,
                deltaY: body && body.deltaY, dy: body && body.dy, delta: body && body.delta,
                notches: body && body.notches, amount: body && body.amount, wheel: body && body.wheel,
                deltaX: body && body.deltaX, dx: body && body.dx, scrollY: body && body.scrollY,
                display: body && body.display, expired: body && body.expired === true, auto: body && body.auto === true,
            }, body && body.auto === true, { timings, signal:cancellation.signal, includeFrame:body?.includeFrame,
                deferReceipt:body?.awaitReceipt === false || /(?:^|,)\s*respond-async\s*(?:,|$)/i.test(req.headers?.prefer || '') });
        } finally {
            req.removeListener?.('aborted',cancel);
            res.removeListener?.('close',cancel);
        }
        const runDoneMono=nowMono();
        const m = fastMetrics(sess);
        m.inputOps++;
        if (result?.pending) {
            m.asyncAccepted = (m.asyncAccepted || 0) + 1;
            if (bridge.session === sess && sess.state === 'live' && !sess.cancelled) bridge._touch?.(sess, 'effective-input');
        } else if (result?.ok) m.inputOk++;
        if (result && result.frameChanged === true) m.inputFrameChanged++;
        if (!result?.pending) pushMetricSample(m.inputReceiptMs, runDoneMono - inputStartedMono);
        pushMetricSample(m.inputQueueMs, timings.queueMs);
        if (Number.isFinite(timings.sendMs)) pushMetricSample(m.inputSendMs, timings.sendMs);
        if (Number.isFinite(timings.hostReceiptWaitMs)) pushMetricSample(m.inputHostReceiptWaitMs, timings.hostReceiptWaitMs);
        const inputDoneMono=nowMono();
        pushMetricSample(m.inputTotalMs, inputDoneMono-requestStartedMono);
        m.lastInputPhases={
            gateMs:Math.round((gateDoneMono-requestStartedMono)*1000)/1000,
            bodyMs:Math.round((bodyDoneMono-gateDoneMono)*1000)/1000,
            runMs:Math.round((runDoneMono-inputStartedMono)*1000)/1000,
            queueMs:Number.isFinite(timings.queueMs)?Math.round(timings.queueMs*1000)/1000:null,
            sendMs:Number.isFinite(timings.sendMs)?Math.round(timings.sendMs*1000)/1000:null,
            hostReceiptWaitMs:Number.isFinite(timings.hostReceiptWaitMs)?Math.round(timings.hostReceiptWaitMs*1000)/1000:null,
            totalMs:Math.round((inputDoneMono-requestStartedMono)*1000)/1000,
        };
        return bridge._json(res, !result.ok ? 409 : result.pending ? 202 : 200, result);
    }
    if (req.method === 'POST' && path.endsWith('/fast/batch')) {
        const batchStartedMono=nowMono();
        const raw = Array.isArray(body && body.actions) ? body.actions : [];
        const actions = raw.map((action) => ({
            ...action,
            screenW: sess.kvm && sess.kvm.screenW,
            screenH: sess.kvm && sess.kvm.screenH,
        }));
        const cancellation=new AbortController();
        const cancel=()=>cancellation.abort();
        req.once('aborted',cancel);
        if (typeof res.once==='function') res.once('close',cancel);
        if (req.aborted || res.destroyed) cancel();
        let result;
        try {
            result=await session.batch(actions,{timeoutMs:body?.timeoutMs===undefined?1000:Number(body.timeoutMs),signal:cancellation.signal,includeFrame:body?.includeFrame});
        } finally {
            req.removeListener('aborted',cancel);
            if (typeof res.removeListener==='function')res.removeListener('close',cancel);
        }
        const batchDoneMono=nowMono();
        const m=fastMetrics(sess);
        m.batchCount++;
        if (result && result.ok) m.batchOk++;
        m.batchActions += raw.length;
        m.lastBatchCode=(result && result.ok)?'ok':((result && result.code)||'closed');
        pushMetricSample(m.batchRunMs,batchDoneMono-batchStartedMono);
        pushMetricSample(m.batchTotalMs,batchDoneMono-requestStartedMono);
        m.lastBatchPhases={
            gateMs:Math.round((gateDoneMono-requestStartedMono)*1000)/1000,
            bodyMs:Math.round((bodyDoneMono-gateDoneMono)*1000)/1000,
            runMs:Math.round((batchDoneMono-batchStartedMono)*1000)/1000,
            totalMs:Math.round((batchDoneMono-requestStartedMono)*1000)/1000,
            actions:raw.length,
        };
        return bridge._json(res, result.ok ? (result.hostReceipt === true ? 200 : 202) : 409, result);
    }
    return bridge._err(res, 404, 'not-found');
}

function reviewFastAuthority(bridge,sess) {
    if (!sess.fastOpened) return;
    if (!authorityAllows(bridge,sess,sess.fastClaim)) {
        try { bridge.audit.append('fast-authority-dropped', { sessionId: sess.id, generation: sess.generation, why: sess.fastAuthorityLastState || 'unknown' }); } catch (e) {}
        const why = authorityState(bridge, sess, sess.fastClaim);
        noteAuthorityDrop(sess, why);
        dropForAuthority(bridge, sess, why);
    } else if (sess.fastSession && !sess.fastSession.recheck().ok) dropForAuthority(bridge,sess);
}
module.exports = { handleAiSession, ensurePlane, reviewFastAuthority, authorityState, authorityAllows };
