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
        keyId: typeof extra.keyId === 'string' ? extra.keyId : '',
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

const BIND_FIELDS=['account','deviceId','keyId','nodeId','tokenId'];
const DOMAIN='qfr-fast-authority-v1:';
function binding(row) {
    if (!row || !BIND_FIELDS.every(k=>typeof row[k]==='string' && row[k].length>0 && row[k].length<=256)) return null;
    return Object.fromEntries(BIND_FIELDS.map(k=>[k,row[k]]));
}
function encodeFastAuthority(rows,secret,now=Date.now()) {
    if (typeof secret!=='string' || secret.length<16 || !Array.isArray(rows) || rows.length>1000) throw new Error('authority-unavailable');
    const safe=rows.map(binding);
    if (safe.some(r=>!r)) throw new Error('bad-authority-binding');
    const body=Buffer.from(JSON.stringify({version:1,issuedAt:now,rows:safe})).toString('base64url');
    return body+'.'+crypto.createHmac('sha256',secret).update(DOMAIN+body).digest('base64url');
}
function checkFastAuthority(encoded,secret,wanted,now=Date.now()) {
    if (typeof secret!=='string' || secret.length<16 || typeof encoded!=='string' || encoded.length>1024*1024 || !binding(wanted)) return false;
    const parts=encoded.split('.');
    if (parts.length!==2) return false;
    const [body,sig]=parts;
    const expected=Buffer.from(crypto.createHmac('sha256',secret).update(DOMAIN+body).digest('base64url'));
    const actual=Buffer.from(sig);
    if (actual.length!==expected.length || !crypto.timingSafeEqual(actual,expected)) return false;
    try {
        const parsed=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));
        if (parsed.version!==1 || !Number.isFinite(parsed.issuedAt) || now<parsed.issuedAt || now-parsed.issuedAt>=1000 || !Array.isArray(parsed.rows)) return false;
        return parsed.rows.some(row=>binding(row) && BIND_FIELDS.every(k=>row[k]===wanted[k]));
    } catch {return false;}
}
module.exports = { decideFastLane, claimFromProState, mintTicket, verifyTicket, encodeFastAuthority,checkFastAuthority };
