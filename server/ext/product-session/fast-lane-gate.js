'use strict';

const crypto = require('crypto');

// Pro fast lane is decided only from a license-core claim. A local flag,
// a request header, or a bare proActive bit is not a claim.
function decideFastLane(claim, now = Date.now()) {
    if (!claim || typeof claim !== 'object' || claim.source !== 'license') {
        return { allow: false, code: 'FAST_LANE_PRO_REQUIRED', fallback: 'snapshot', fast: false };
    }
    if (claim.revoked === true) {
        return { allow: false, code: 'FAST_LANE_REVOKED', fallback: 'snapshot', fast: false };
    }
    if (claim.permanent === true) {
        return { allow: true, code: 'pro', mode: 'permanent-pro', fast: true, fallback: null };
    }
    if (Number.isFinite(claim.proUntil) && claim.proUntil > now) {
        return { allow: true, code: 'pro', mode: 'limited-pro', fast: true, fallback: null };
    }
    return { allow: false, code: 'FAST_LANE_PRO_REQUIRED', fallback: 'snapshot', fast: false };
}

function claimFromProState(pro, now, extra = {}) {
    return {
        source: 'license',
        permanent: !!(pro && pro.permanent === true),
        proUntil: pro && Number.isFinite(pro.proUntil) ? pro.proUntil : null,
        revoked: !!(pro && pro.revoked === true),
        account: typeof extra.account === 'string' ? extra.account : '',
        deviceId: typeof extra.deviceId === 'string' ? extra.deviceId : '',
        exp: now + (Number.isFinite(extra.ttlMs) ? extra.ttlMs : 120000),
    };
}

function mintTicket(claim, secret) {
    if (typeof secret !== 'string' || secret.length < 16) {
        const err = new Error('entitlement-secret-missing');
        err.code = 'ENTITLEMENT_UNAVAILABLE';
        throw err;
    }
    const body = Buffer.from(JSON.stringify(claim)).toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    return body + '.' + sig;
}

function verifyTicket(ticket, secret, now = Date.now()) {
    if (typeof secret !== 'string' || secret.length < 16) return { ok: false, code: 'ENTITLEMENT_UNAVAILABLE', fallback: 'snapshot' };
    if (typeof ticket !== 'string') return { ok: false, code: 'FAST_LANE_PRO_REQUIRED', fallback: 'snapshot' };
    const dot = ticket.indexOf('.');
    if (dot <= 0) return { ok: false, code: 'FAST_LANE_PRO_REQUIRED', fallback: 'snapshot' };
    const body = ticket.slice(0, dot);
    const sig = ticket.slice(dot + 1);
    const expect = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    const a = Buffer.from(expect);
    const b = Buffer.from(sig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, code: 'FAST_LANE_PRO_REQUIRED', fallback: 'snapshot' };
    }
    let claim;
    try { claim = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); }
    catch (e) { return { ok: false, code: 'FAST_LANE_PRO_REQUIRED', fallback: 'snapshot' }; }
    if (Number.isFinite(claim.exp) && now >= claim.exp) {
        return { ok: false, code: 'ENTITLEMENT_EXPIRED', fallback: 'snapshot', fast: false };
    }
    const decision = decideFastLane(claim, now);
    return { ok: decision.allow, code: decision.allow ? 'pro' : decision.code, claim, decision, fallback: decision.fallback };
}

module.exports = { decideFastLane, claimFromProState, mintTicket, verifyTicket };
