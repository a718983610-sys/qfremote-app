'use strict';

const { verifyTicket } = require('./fast-lane-gate');
const { createFramePlane } = require('./frame-plane');
const { createFastSession } = require('./fast-session');

function secretOf(bridge) {
    const cfg = bridge && bridge.cfg;
    const fromCfg = cfg && typeof cfg.entitlementSecret === 'string' ? cfg.entitlementSecret : '';
    if (fromCfg.length >= 16) return fromCfg;
    const fromEnv = process.env.QFR_ENTITLEMENT_SECRET;
    return typeof fromEnv === 'string' ? fromEnv : '';
}

function ensurePlane(sess) {
    if (sess.framePlane) return sess.framePlane;
    const kvm = sess.kvm;
    const plane = createFramePlane({
        screenW: kvm && kvm.screenW || 0,
        screenH: kvm && kvm.screenH || 0,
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
                plane.ingest({ ...tile, sourceSeq: tile.seq });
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
        plane: ensurePlane(sess),
        transport: 'frames',
        hostReceipt: (op) => (typeof bridge.hostReceiptFor === 'function' ? bridge.hostReceiptFor(op) : null),
        sendInput: (op) => bridge.fastSendInput(op),
    });
    sess.fastSession = session;
    return session;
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
    const plane = ensurePlane(sess);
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
    if (!pinTicket(sess, checked.claim)) {
        return bridge._json(res, 403, { ok: false, code: 'WRONG_DEVICE', fallback: 'snapshot', fast: false, video: false });
    }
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
        return bridge._json(res, 200, opened);
    }
    const session = fastOf(bridge, sess, checked.claim);
    if (!sess.fastSession || session.open && sess.fastOpened !== true) {
        const opened = session.open();
        if (!opened.ok) return bridge._json(res, 403, opened);
        sess.fastOpened = true;
    }
    if (req.method === 'POST' && path.endsWith('/fast/close')) {
        sess.fastOpened = false;
        return bridge._json(res, 200, session.disconnect());
    }
    if (req.method === 'GET' && path.endsWith('/fast/status')) {
        const d = session.review(checked.claim);
        const compatibility = session.transportMode() === 'snapshot';
        return bridge._json(res, d.ok ? 200 : 403, {
            ...d,
            video: d.fast === true && !compatibility,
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
            screenW: action && Number.isFinite(Number(action.screenW)) ? Number(action.screenW) : (sess.kvm && sess.kvm.screenW),
            screenH: action && Number.isFinite(Number(action.screenH)) ? Number(action.screenH) : (sess.kvm && sess.kvm.screenH),
        }));
        const result = await session.batch(actions, {
            timeoutMs: Number(body && body.timeoutMs) || 1000,
        });
        return bridge._json(res, result.ok ? 200 : 409, result);
    }
    return bridge._err(res, 404, 'not-found');
}

module.exports = { handleAiSession, ensurePlane };
