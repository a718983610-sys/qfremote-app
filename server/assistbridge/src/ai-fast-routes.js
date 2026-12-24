'use strict';

const crypto = require('node:crypto');
const { verifyTicket, checkFastAuthority } = require('./fast-lane-gate');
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
                if (result.ok && sess.fastSession) {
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
    return typeof bridge.fastAuthority==='function' || (typeof bridge.cfg.fastAuthorityFile==='string' && bridge.cfg.fastAuthorityFile.startsWith('/'));
}
function authorityAllows(bridge, sess, claim) {
    if (!claim || !authorityAvailable(bridge)) return false;
    try {
        const token = bridge.tokens.findById(sess.tokenId);
        if (!token || (Number.isFinite(token.expiresAt) && Date.now() >= token.expiresAt)) return false;
        const wanted={account:claim.account,deviceId:claim.deviceId,keyId:claim.keyId,nodeId:sess.nodeId,tokenId:sess.tokenId,sessionId:sess.id};
        if (typeof bridge.fastAuthority==='function') return bridge.fastAuthority(wanted)===true;
        if (token.boundNodeId!==sess.nodeId) return false;
        const file=bridge.cfg.fastAuthorityFile;
        if (fs.statSync(file).size>1024*1024) return false;
        return checkFastAuthority(fs.readFileSync(file,'utf8'),secretOf(bridge),wanted);
    } catch { return false; }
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
    const checked = verifyTicket(ticket, secretOf(bridge), Date.now());
    if (!checked.ok) {
        const releasedKeys = dropFast(sess);
        const status = checked.code === 'ENTITLEMENT_UNAVAILABLE' ? 503 : 403;
        return bridge._json(res, status, {
            ok: false, code: checked.code, fallback: 'snapshot', fast: false, video: false, releasedKeys,
        });
    }
    if (!authorityAllows(bridge, sess, checked.claim)) {
        return bridge._json(res, authorityAvailable(bridge) ? 403 : 503, {ok:false, code:authorityAvailable(bridge) ? "FAST_LANE_REVOKED" : "ENTITLEMENT_UNAVAILABLE", fallback:"snapshot", fast:false, video:false});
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
            return bridge._json(res, 403, opened);
        }
        sess.fastOpened = true;
        if (!sess.fastAuthorityTimer) {
            sess.fastAuthorityTimer=setInterval(()=>reviewFastAuthority(bridge,sess),250);
            sess.fastAuthorityTimer.unref();
        }
        return bridge._json(res, 200, opened);
    }
    if (!sess.fastOpened || !sess.fastSession)
        return bridge._json(res,409,{ok:false,code:'FAST_CLOSED',fallback:'snapshot',fast:false});
    const session = fastOf(bridge, sess, checked.claim);
    if (req.method === 'GET' && path.endsWith('/fast/stream')) {
        if (session.transportMode() !== 'frames') return bridge._json(res,409,{ok:false,code:'SNAPSHOT_NOT_VIDEO',fallback:'snapshot',video:false});
        if (sess.fastStreamEnd) return bridge._json(res,409,{ok:false,code:'STREAM_ALREADY_OPEN'});
        let ended=false, blocked=false, timer, unsubscribe;
        let sentSeq=null,lastRefreshAt=0;
        const end=(code)=>{
            if (ended) return;
            ended=true; clearInterval(timer); if (unsubscribe) unsubscribe();
            if (sess.fastStreamEnd===end) sess.fastStreamEnd=null;
            if (code==='CLIENT_CLOSE' || code==='WRITE_FAILED') {
                sess.fastOpened=false;
                if (sess.fastAuthorityTimer) {clearInterval(sess.fastAuthorityTimer);sess.fastAuthorityTimer=null;}
                session.disconnect();
            }
            try { if (!blocked) res.write(JSON.stringify({type:'end',code,complete:false})+'\n'); res.end(); } catch {}
        };
        sess.fastStreamEnd=end;
        const valid=()=> {
            if (bridge.session!==sess || sess.state!=='live' || !sess.fastOpened ||
                !authorityAllows(bridge,sess,sess.fastClaim) ||
                !verifyTicket(ticket,secretOf(bridge),Date.now()).ok) {
                dropFast(sess); end('FAST_LANE_REVOKED'); return false;
            }
            return true;
        };
        const emit=(frame)=>{
            if (!valid() || blocked || !frame || frame.seq===sentSeq) return;
            // Each message carries an ordered, self-contained repaint recipe.
            // No polling or cached screenshot is emitted as video.
            const {jpeg,...rest}=frame;
            try { blocked=!res.write(JSON.stringify({type:'frame',continuous:true,video:false,frame:rest})+'\n'); sentSeq=frame.seq;sess.lastStreamState=null; } catch {end('WRITE_FAILED');}
        };
        res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store','X-Accel-Buffering':'no'});
        if (typeof res.flushHeaders==='function') res.flushHeaders();
        const subscription=session.subscribe(emit);
        unsubscribe=subscription.unsubscribe;
        res.on('drain',()=>{blocked=false;const latest=plane.latest();if(latest.ok)emit(latest.frame);});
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
        if (sess.fastAuthorityTimer) {clearInterval(sess.fastAuthorityTimer);sess.fastAuthorityTimer=null;}
        return bridge._json(res, 200, session.disconnect());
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
    if (!authorityAllows(bridge,sess,sess.fastClaim)) dropFast(sess);
    else if (sess.fastSession && !sess.fastSession.recheck().ok) dropFast(sess);
}
module.exports = { handleAiSession, ensurePlane, reviewFastAuthority };
