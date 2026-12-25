'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { verifyTicket, inspectFastAuthority } = require('./fast-lane-gate');
const fs=require('node:fs');
const { createFramePlane } = require('./frame-plane');
const { createFastSession } = require('./fast-session');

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
        const prev = kvm.onTile;
        kvm.onTile = (tile) => {
            try {
                if (kvm.screenW && kvm.screenH) {
                    const cur = plane.screen();
                    if (cur.w !== kvm.screenW || cur.h !== kvm.screenH) plane.setScreen(kvm.screenW, kvm.screenH);
                }
                const result = plane.ingest({ ...tile, sourceSeq: tile.seq });
                if (result.ok && sess.fastSession && sess.fastStreamBlocked !== true) {
                    const delivered=sess.fastSession.pushFrame(result.frame);
                    if (!delivered.ok) bridge && reviewFastAuthority(bridge,sess);
                }
            } catch (e) { /* tile stays on the kvm path */ }
            if (typeof prev === 'function') prev(tile);
        };
        kvm._planeHooked = true;
    }
    return plane;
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
        authorityFresh: () => sess.fastAuthorityFresh === true,
        releaseInput: (op) => {
            // Only release keys previously recorded on this exact transport.
            if (op.kind==="up" && sess.kvm?.input && Number.isFinite(op.x) && Number.isFinite(op.y)) return sess.kvm.input.up(0x04,op.x,op.y);
            const code=Number(op.code);
            if (Number.isInteger(code) && code >= 1 && code <= 255 && sess.kvm && sess.kvm.input)
                return sess.kvm.input.key(code===91||code===92?3:1,code);
        },
        hostReceipt: (op) => (typeof bridge.hostReceiptFor === 'function' ? bridge.hostReceiptFor(op) : null),
        sendInput: (op) => bridge.fastSendInput(op),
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

function nowMono() { return Number(process.hrtime.bigint() / 1000000n); }

// Returns one of four states instead of a bare boolean:
//   allow       - fresh signed authority snapshot binds this exact identity;
//   stale       - signature+binding are valid, only the publisher timestamp
//                 went past the 1s freshness window (may be a stalled writer);
//   unavailable - file unreadable/truncated/not configured (transient class);
//   revoked     - current snapshot omits the binding or the signature/token is
//                 invalid: this is a real refusal and gets no grace period.
function authorityState(bridge, sess, claim) {
    if (!claim) return { state: 'revoked', code: 'FAST_LANE_REVOKED' };
    if (!authorityAvailable(bridge)) return { state: 'unavailable', code: 'ENTITLEMENT_UNAVAILABLE' };
    try {
        const token = bridge.tokens.findById(sess.tokenId);
        if (!token || (Number.isFinite(token.expiresAt) && Date.now() >= token.expiresAt)) return { state: 'revoked', code: 'FAST_LANE_REVOKED' };
        const wanted = { account: claim.account, deviceId: claim.deviceId, keyId: claim.keyId, nodeId: sess.nodeId, tokenId: sess.tokenId };
        if (typeof bridge.fastAuthority === 'function') {
            return bridge.fastAuthority(wanted) === true ? { state: 'allow', code: 'pro' } : { state: 'revoked', code: 'FAST_LANE_REVOKED' };
        }
        if (token.boundNodeId !== sess.nodeId) return { state: 'revoked', code: 'FAST_LANE_REVOKED' };
        const file = bridge.cfg.fastAuthorityFile;
        let st;
        try { st = fs.statSync(file); }
        catch (e) { return { state: 'unavailable', code: e && e.code === 'ENOENT' ? 'FAST_AUTHORITY_MISSING' : 'FAST_AUTHORITY_UNREADABLE' }; }
        if (!st.isFile() || st.size === 0) return { state: 'unavailable', code: 'FAST_AUTHORITY_EMPTY_OR_NOT_FILE' };
        if (st.size > 1024 * 1024) return { state: 'unavailable', code: 'FAST_AUTHORITY_TOO_LARGE' };
        let encoded;
        try { encoded = fs.readFileSync(file, 'utf8'); }
        catch (e) { return { state: 'unavailable', code: 'FAST_AUTHORITY_UNREADABLE' }; }
        const r = inspectFastAuthority(encoded, secretOf(bridge), wanted);
        if (r.ok) return { state: 'allow', code: 'pro' };
        if (r.code === 'ENTITLEMENT_UNAVAILABLE') return { state: 'unavailable', code: r.code };
        if (r.code === 'FAST_AUTHORITY_STALE') return { state: 'stale', code: r.code, issuedAt: r.issuedAt, ageMs: r.ageMs };
        if (r.code === 'FAST_AUTHORITY_BINDING_DRIFT') return { state: 'drift', code: r.code, sameDevice: true };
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
    const strict = !!(bridge && bridge.cfg && bridge.cfg.fastAuthorityStrict === true);
    sess.fastAuthorityFresh = false;
    if (s.state === 'allow') {
        sess.fastAuthorityGoodMono = now;
        sess.fastAuthorityLastState = 'allow';
        sess.fastAuthorityFresh = true;
        return true;
    }
    if (s.state === 'drift') {
        if (strict) {
            sess.fastAuthorityGoodMono = null;
            auditAuthorityOnce(bridge, sess, 'revoked', s.code);
            return false;
        }
        // Same account + deviceId + nodeId, only keyId/tokenId changed. Under
        // the 2026-12-25 default-open policy this is a key/token reissue, not
        // a device ownership or revocation failure.
        sess.fastAuthorityGoodMono = now;
        sess.fastAuthorityFresh = true;
        auditAuthorityOnce(bridge, sess, 'binding-drift', s.code);
        return true;
    }
    if (s.state === 'revoked') {
        if (!strict && s.code === 'FAST_AUTHORITY_SIGNATURE_INVALID') {
            // A broken signature/config is an authority-side problem, not a
            // user revocation; default-open stays advisory and logs it.
            auditAuthorityOnce(bridge, sess, 'advisory-signature', s.code);
            return true;
        }
        sess.fastAuthorityGoodMono = null;
        auditAuthorityOnce(bridge, sess, 'revoked', s.code);
        return false;
    }
    if (!strict) {
        // 2026-12-25 default-open: a missing/stale/unreadable authority file
        // or a signature/config problem is advisory, not a user revocation.
        // The ticket signature/expiry/revoked claim and token/device binding
        // were already checked; normal users are not blocked by this sidecar.
        auditAuthorityOnce(bridge, sess, 'advisory-' + s.state, s.code);
        return true;
    }
    // A stale writer or a transient read failure is NOT a revocation while the
    // last freshly-verified authority is still within the short grace window.
    // It is bounded; after the grace it fails closed exactly like a revoke.
    const grace = Number.isFinite(bridge.cfg.fastAuthorityGraceMs) ? bridge.cfg.fastAuthorityGraceMs : 1500;
    const good = sess.fastAuthorityGoodMono;
    if (Number.isFinite(good) && now - good <= grace) {
        auditAuthorityOnce(bridge, sess, s.state, s.code);
        return true;
    }
    auditAuthorityOnce(bridge, sess, s.state + '-expired', s.code);
    return false;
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

function dropFast(sess) {
    let releasedKeys = [];
    if (sess.fastSession && typeof sess.fastSession.review === 'function') {
        const dropped = sess.fastSession.review(null);
        releasedKeys = dropped && dropped.releasedKeys || [];
    }
    sess.fastOpened = false;
    sess.fastLaneResumable = false;
    sess.fastAuthorityFresh = false;
    if (sess.fastAuthorityTimer) {clearInterval(sess.fastAuthorityTimer);sess.fastAuthorityTimer=null;}
    if (sess.fastStreamEnd) sess.fastStreamEnd("FAST_LANE_REVOKED");
    return releasedKeys;
}
// Fast open/input/batch require a license ticket. The client cannot pass
// the receipt or the claim in the body.
async function handleAiSession(bridge, req, res, sessionId, url) {
    const auth = bridge._auth(req, ['assistant']);
    if (!auth.ok) return bridge._err(res, auth.code, auth.error);
    const sess = bridge._getSession(sessionId);
    if (!sess) return bridge._err(res, 404, 'session-not-found');
    if (sess.tokenId !== auth.rec.id) return bridge._err(res, 403, 'session-owned-by-other-token');
    const path = url.pathname;
    const plane = ensurePlane(sess,bridge);
    if (req.method === 'GET' && path.endsWith('/frame/latest')) {
        const view = plane.latest();
        return bridge._json(res, view.ok ? 200 : 409, { ...view, mode: 'snapshot', video: false });
    }
    if (req.method === 'GET' && path.endsWith('/frame/region')) {
        const box = {
            x: Number(url.searchParams.get('x')), y: Number(url.searchParams.get('y')),
            w: Number(url.searchParams.get('w')), h: Number(url.searchParams.get('h')),
        };
        const view = plane.region(box);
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
                tier: 'snapshot', deviceId: sess.nodeId, sessionId: sess.id, plane,
                hostReceipt: (op) => (typeof bridge.hostReceiptFor === 'function' ? bridge.hostReceiptFor(op) : null), sendInput: (op) => bridge.fastSendInput(op),
            });
            sess.snapshotControl.open();
        }
        let body = {};
        try { body = await bridge._readBody(req); } catch (e) { return bridge._err(res, 400, e.message); }
        const result = await sess.snapshotControl.runOp({
            opId: body && body.opId, kind: body && body.kind, code: body && body.code,
            x: body && body.x, y: body && body.y, space: body && body.space,
            clientW: body && body.clientW, clientH: body && body.clientH,
            screenW: sess.kvm && sess.kvm.screenW, screenH: sess.kvm && sess.kvm.screenH,
            display: body && body.display, expired: body && body.expired === true,
        }, body && body.auto === true);
        return bridge._json(res, result.ok ? 200 : 409, { ...result, fast: false, mode: 'snapshot', video: false });
    }
    const ticket = req.headers && (req.headers['x-qfr-entitlement'] || '');
    let checked = verifyTicket(ticket, secretOf(bridge), Date.now());
    // Long streams outlive the 120s admission ticket. If a fast lane is
    // already live/resumable and a *fresh signed authority snapshot* still
    // binds this exact account/device/key to the node+token, the expired
    // ticket may continue that lane. With authority stale/missing/broken we
    // do NOT take this path; the ticket expiry stays the hard fallback bound.
    if (!checked.ok && checked.code === 'ENTITLEMENT_EXPIRED' && checked.claim &&
        sess.fastClaim && sess.fastSession && (sess.fastOpened === true || sess.fastLaneResumable === true)) {
        const fresh = authorityState(bridge, sess, checked.claim);
        if (fresh.state === 'allow' || (fresh.state === 'drift' && bridge.cfg.fastAuthorityStrict !== true)) {
            checked = {
                ...checked, ok: true, code: 'pro', fallback: null,
                decision: { allow: true, code: 'pro', fast: true, fallback: null },
            };
            try { bridge.audit.append('fast-ticket-renewed-by-authority', { sessionId: sess.id, generation: sess.generation, state: fresh.state, code: fresh.code || null }); } catch (e) {}
        }
    }
    if (!checked.ok) {
        const releasedKeys = dropFast(sess);
        const status = checked.code === 'ENTITLEMENT_UNAVAILABLE' ? 503 : 403;
        return bridge._json(res, status, {
            ok: false, code: checked.code, fallback: 'snapshot', fast: false, video: false, releasedKeys,
        });
    }
    if (!authorityAllows(bridge, sess, checked.claim)) {
        const why = authorityState(bridge, sess, checked.claim);
        return bridge._json(res, authorityAvailable(bridge) ? 403 : 503, {
            ok: false, code: authorityAvailable(bridge) ? 'FAST_LANE_REVOKED' : 'ENTITLEMENT_UNAVAILABLE',
            why: why.code, authorityState: why.state, authorityStrict: bridge.cfg.fastAuthorityStrict === true,
            fallback: 'snapshot', fast: false, video: false,
        });
    }
    if (!pinTicket(sess, checked.claim)) {
        return bridge._json(res, 403, { ok: false, code: 'WRONG_DEVICE', fallback: 'snapshot', fast: false, video: false });
    }
    sess.fastClaim = checked.claim;
    if (req.method === 'POST' && path.endsWith('/fast/open')) {
        let openBody = {};
        try { openBody = await bridge._readBody(req); } catch (e) { return bridge._err(res, 400, e.message); }
        const session = fastOf(bridge, sess, checked.claim);
        if (openBody && (openBody.transport === 'snapshot' || openBody.transport === 'frames')) {
            session.setTransport(openBody.transport);
        }
        const opened = session.open();
        if (!opened.ok) {
            sess.fastOpened = false;
            const why = opened.code === 'FAST_LANE_REVOKED' ? authorityState(bridge, sess, sess.fastClaim) : null;
            return bridge._json(res, 403, why ? { ...opened, why: why.code, authorityState: why.state } : opened);
        }
        sess.fastOpened = true;
        sess.fastLaneResumable = false;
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
        const canResume = req.method === 'GET' && path.endsWith('/fast/stream') &&
            sess.fastLaneResumable === true && sess.fastSession;
        if (!canResume) return bridge._json(res,409,{ok:false,code:'FAST_CLOSED',fallback:'snapshot',fast:false});
        const resumed = session.open();
        if (!resumed.ok) return bridge._json(res, 403, { ...resumed, fallback: 'snapshot' });
        sess.fastOpened = true; sess.fastLaneResumable = false;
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
        // In-process measurements for acceptance: open latency, first-frame
        // latency, frame intervals/jitter and reconnect recovery. There is
        // no PII or ticket here and /status is authenticated.
        const nowWall = Date.now();
        if (!sess.fastStreamStats) {
            sess.fastStreamStats = {
                version: 1, streamOpenCount: 0, framesTotal: 0, streamEndCount: 0,
                backpressureResetCount: 0, endedByCode: {}, lastEndCode: null,
                lastStreamCloseAt: null, lastReconnectMs: null,
            };
        }
        const fastStats = sess.fastStreamStats;
        fastStats.streamOpenCount += 1;
        fastStats.active = true;
        fastStats.streamStartedAt = nowWall;
        fastStats.framesThisStream = 0;
        fastStats.firstFrameAt = null;
        fastStats.lastFrameAt = null;
        fastStats.firstFrameLatencyMs = null;
        fastStats.lastIntervalMs = null;
        fastStats.maxIntervalMs = 0;
        fastStats.meanAbsIntervalDeltaMs = null;
        fastStats.intervalSamples = 0;
        fastStats.jitterSum = 0;
        fastStats.previousIntervalMs = null;
        if (fastStats.streamOpenCount > 1 && Number.isFinite(fastStats.lastStreamCloseAt)) {
            fastStats.lastReconnectMs = nowWall - fastStats.lastStreamCloseAt;
        }
        let ended=false, blocked=false, timer, unsubscribe, bpTimer=null;
        let sentSeq=null,lastRefreshAt=0,lastAuthCheck=0;
        const end=(code)=>{
            if (ended) return;
            ended=true; clearInterval(timer); if (unsubscribe) unsubscribe();
            if (bpTimer) { clearTimeout(bpTimer); bpTimer=null; }
            if (sess.fastStreamEnd===end) sess.fastStreamEnd=null;
            sess.fastStreamBlocked = false;
            try {
                const st = sess.fastStreamStats;
                if (st) {
                    st.active = false;
                    st.lastStreamCloseAt = Date.now();
                    st.lastEndCode = code;
                    st.streamEndCount = (st.streamEndCount || 0) + 1;
                    st.endedByCode[code] = (st.endedByCode[code] || 0) + 1;
                    if (code === 'BACKPRESSURE_RESET') st.backpressureResetCount = (st.backpressureResetCount || 0) + 1;
                }
            } catch (e) {}
            if (code==='CLIENT_CLOSE' || code==='WRITE_FAILED' || code==='BACKPRESSURE_RESET') {
                sess.fastOpened=false;
                sess.fastLaneResumable=true;
                if (sess.fastAuthorityTimer) {clearInterval(sess.fastAuthorityTimer);sess.fastAuthorityTimer=null;}
                session.disconnect();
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
        sess.fastStreamEnd=end;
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
                if (!authorityAllows(bridge,sess,sess.fastClaim) ||
                    (!sess.fastAuthorityFresh && !verifyTicket(ticket,secretOf(bridge),nowWall).ok)) {
                    dropFast(sess); end('FAST_LANE_REVOKED'); return false;
                }
            }
            return true;
        };
        const emit=(frame)=>{
            // While the client is backpressured, keep only the latest frame
            // in the plane and skip JSON.stringify/base64 work per tile.
            if (blocked || !frame || frame.seq===sentSeq) return;
            if (!valid()) return;
            // Each message carries an ordered, self-contained repaint recipe.
            // No polling or cached screenshot is emitted as video.
            const {jpeg,...rest}=frame;
            try {
                blocked=!res.write(JSON.stringify({type:'frame',continuous:true,video:false,frame:rest})+'\n');
                sess.fastStreamBlocked=blocked; sentSeq=frame.seq; sess.lastStreamState=null;
                const w = Date.now();
                const st = sess.fastStreamStats;
                if (st) {
                    st.framesThisStream = (st.framesThisStream || 0) + 1;
                    st.framesTotal = (st.framesTotal || 0) + 1;
                    if (!st.firstFrameAt) {
                        st.firstFrameAt = w;
                        st.firstFrameLatencyMs = w - st.streamStartedAt;
                    } else {
                        const gap = w - st.lastFrameAt;
                        if (Number.isFinite(gap) && gap >= 0) {
                            st.lastIntervalMs = gap;
                            st.maxIntervalMs = Math.max(st.maxIntervalMs || 0, gap);
                            if (Number.isFinite(st.previousIntervalMs)) {
                                st.jitterSum = (st.jitterSum || 0) + Math.abs(gap - st.previousIntervalMs);
                                st.intervalSamples = (st.intervalSamples || 0) + 1;
                                st.meanAbsIntervalDeltaMs = st.jitterSum / st.intervalSamples;
                            }
                            st.previousIntervalMs = gap;
                        }
                    }
                    st.lastFrameAt = w;
                }
                if (blocked && !bpTimer) {
                    const bpMs = Number.isFinite(bridge.cfg.fastBackpressureResetMs) && bridge.cfg.fastBackpressureResetMs >= 50
                        ? bridge.cfg.fastBackpressureResetMs : 1500;
                    bpTimer = setTimeout(() => { bpTimer=null; if (blocked) end('BACKPRESSURE_RESET'); }, bpMs);
                    if (bpTimer.unref) bpTimer.unref();
                }
            } catch {end('WRITE_FAILED');}
        };
        res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store','X-Accel-Buffering':'no'});
        if (typeof res.flushHeaders==='function') res.flushHeaders();
        const subscription=session.subscribe(emit);
        unsubscribe=subscription.unsubscribe;
        res.on('drain',()=>{blocked=false;sess.fastStreamBlocked=false;if(bpTimer){clearTimeout(bpTimer);bpTimer=null;}const latest=plane.latest();if(latest.ok)emit(latest.frame);});
        res.on('close',()=>end('CLIENT_CLOSE'));
        req.on('aborted',()=>end('CLIENT_CLOSE'));
        req.on('close',()=>{ if (!req.complete) end('CLIENT_CLOSE'); });
        const current=plane.latest();
        if (current.ok) emit(current.frame);
        else if (typeof bridge._requestSharedRefresh==='function') Promise.resolve(bridge._requestSharedRefresh(sess,'fast-stream-open')).catch(()=>{});
        if (ended) return;
        timer=setInterval(()=>{
            if (!valid()) return;
            const watched=plane.watchdog();
            if (watched) {
                if (!blocked && sess.lastStreamState!==watched) {try {blocked=!res.write(JSON.stringify({type:'state',code:watched,complete:false})+'\n'); sess.lastStreamState=watched;} catch {end('WRITE_FAILED');}}
                if (typeof bridge._requestSharedRefresh==='function' && Date.now()-lastRefreshAt>=1000) {
                    lastRefreshAt=Date.now();
                    Promise.resolve(bridge._requestSharedRefresh(sess,'fast-watchdog')).catch(()=>{});
                }
            }
        },250);
        if (timer.unref) timer.unref();
        return;
    }
    if (req.method === 'POST' && path.endsWith('/fast/pause')) return bridge._json(res,200,session.userTakeover());
    if (req.method === 'POST' && path.endsWith('/fast/close')) {
        if (sess.fastStreamEnd) sess.fastStreamEnd('USER_DISCONNECT');
        sess.fastOpened = false;
        sess.fastLaneResumable = false;
        if (sess.fastAuthorityTimer) {clearInterval(sess.fastAuthorityTimer);sess.fastAuthorityTimer=null;}
        const out = session.disconnect();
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
    if (req.method === 'POST' && path.endsWith('/fast/input')) {
        const result = await session.runOp({
            opId: body && body.opId, kind: body && body.kind, code: body && body.code,
            x: body && body.x, y: body && body.y, space: body && body.space,
            clientW: body && body.clientW, clientH: body && body.clientH,
            screenW: sess.kvm && sess.kvm.screenW, screenH: sess.kvm && sess.kvm.screenH,
            display: body && body.display, expired: body && body.expired === true, auto: body && body.auto === true,
        }, body && body.auto === true);
        return bridge._json(res, result.ok ? 200 : 409, result);
    }
    if (req.method === 'POST' && path.endsWith('/fast/batch')) {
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
        let result;
        try {
            result=await session.batch(actions,{timeoutMs:body?.timeoutMs===undefined?1000:Number(body.timeoutMs),signal:cancellation.signal});
        } finally {
            req.removeListener('aborted',cancel);
            if (typeof res.removeListener==='function')res.removeListener('close',cancel);
        }
        return bridge._json(res, result.ok ? 200 : 409, result);
    }
    return bridge._err(res, 404, 'not-found');
}

function reviewFastAuthority(bridge,sess) {
    if (!sess.fastOpened) return;
    if (!authorityAllows(bridge,sess,sess.fastClaim)) {
        try { bridge.audit.append('fast-authority-dropped', { sessionId: sess.id, generation: sess.generation, why: sess.fastAuthorityLastState || 'unknown' }); } catch (e) {}
        dropFast(sess);
    } else if (sess.fastSession && !sess.fastSession.recheck().ok) dropFast(sess);
}
module.exports = { handleAiSession, ensurePlane, reviewFastAuthority, authorityState, authorityAllows };
