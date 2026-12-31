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
    if (typeof ticket !== 'string' || ticket.length > 8192) return { ok: false, code: 'FAST_LANE_PRO_REQUIRED', fallback: 'snapshot' };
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
    // A ticket without a finite expiry (or with an absurdly long lifetime)
    // must never become an indefinitely replayable Pro credential.
    if (!Number.isFinite(claim.exp) || now >= claim.exp || claim.exp - now > 5 * 60 * 1000) {
        // Return the verified claim as well: an already pinned long-lived fast
        // lane may continue while the live signed authority still allows the
        // same identity (ai-fast-routes decides; new/unpinned requests remain
        // refused because they have no pinned fastClaim to match).
        return { ok: false, code: 'ENTITLEMENT_EXPIRED', fallback: 'snapshot', fast: false, claim };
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
// Detailed signed ownership inspection. The timestamp is display metadata;
// bad signatures and a signed omission remain hard authorization refusals.
function inspectFastAuthority(encoded,secret,wanted,now=Date.now()) {
    if (typeof secret!=='string' || secret.length<16) return { ok:false, code:'ENTITLEMENT_UNAVAILABLE' };
    if (typeof encoded!=='string' || encoded.length>1024*1024 || !binding(wanted)) return { ok:false, code:'FAST_AUTHORITY_INVALID' };
    const parts=encoded.split('.');
    if (parts.length!==2) return { ok:false, code:'FAST_AUTHORITY_INVALID' };
    const [body,sig]=parts;
    const expected=Buffer.from(crypto.createHmac('sha256',secret).update(DOMAIN+body).digest('base64url'));
    const actual=Buffer.from(sig);
    if (actual.length!==expected.length || !crypto.timingSafeEqual(actual,expected)) return { ok:false, code:'FAST_AUTHORITY_SIGNATURE_INVALID' };
    try {
        const parsed=JSON.parse(Buffer.from(body,'base64url').toString('utf8'));
        if (!parsed || parsed.version!==1 || !Number.isFinite(parsed.issuedAt) || !Array.isArray(parsed.rows)) return { ok:false, code:'FAST_AUTHORITY_INVALID' };
        const elapsed=now-parsed.issuedAt;
        const ageMs=Math.max(0,elapsed);
        const rows=parsed.rows.filter(row=>binding(row));
        const matched=rows.some(row=>BIND_FIELDS.every(k=>row[k]===wanted[k]));
        if (!matched) {
            // A fresh signed snapshot can refresh the API-key id for the SAME
            // account+device+node+session-token (key rotation). A token mismatch
            // is NOT drift: a token that is not the bound session token must
            // never borrow another account's Pro ticket.
            const sameToken=rows.some(row=>row.account===wanted.account && row.deviceId===wanted.deviceId && row.nodeId===wanted.nodeId && row.tokenId===wanted.tokenId);
            const sameDevice=rows.some(row=>row.account===wanted.account && row.deviceId===wanted.deviceId && row.nodeId===wanted.nodeId);
            return { ok:false, code:sameToken?'FAST_AUTHORITY_BINDING_DRIFT':'FAST_AUTHORITY_NOT_BOUND', issuedAt:parsed.issuedAt, ageMs, matched:false, sameDevice, sameToken };
        }
        // Signature and exact ownership bind authorization. Publication age
        // and wall-clock adjustment are diagnostics, never an extra gate.
        // Real signed omissions, credential revocation and Pro expiry remain
        // independently enforced by the bridge and the license claim.
        return { ok:true, code:'pro', issuedAt:parsed.issuedAt, ageMs, matched:true,
            stale:ageMs>=1000,clockSkew:elapsed<0 };
    } catch {return { ok:false, code:'FAST_AUTHORITY_INVALID' };}
}
function checkFastAuthority(encoded,secret,wanted,now=Date.now()) {
    return inspectFastAuthority(encoded,secret,wanted,now).ok === true;
}
module.exports = { decideFastLane, claimFromProState, mintTicket, verifyTicket, encodeFastAuthority, checkFastAuthority, inspectFastAuthority };
