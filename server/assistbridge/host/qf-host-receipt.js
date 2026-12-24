'use strict';

// Unsigned legacy frames can only elicit a rejection. The desktop
// process below uses a separate per-binding authenticated protocol.
const {createHmac, randomBytes, timingSafeEqual, createHash} = require('node:crypto');

function asObject(raw) {
    if (Buffer.isBuffer(raw)) raw = raw.toString('utf8');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    let text = raw;
    if (typeof text !== 'string') {
        if (typeof Buffer !== 'undefined' && Buffer.isBuffer(text)) text = text.toString('utf8');
        else return null;
    }
    text = String(text).trim();
    if (!text.startsWith('{')) return null;
    try { return JSON.parse(text); } catch (e) { return null; }
}

function receipt(opId, status, accepted) {
    return {
        qfHostReceipt: true,
        opId: String(opId),
        status,
        host: true,
        accepted: accepted === true,
    };
}

function encodeCmd17(obj) {
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    const frame = Buffer.alloc(4 + body.length);
    frame.writeUInt16BE(17, 0);
    frame.writeUInt16BE(frame.length, 2);
    body.copy(frame, 4);
    return frame;
}

function consoleFrame(obj) {
    return JSON.stringify({ type: 'console', msg: JSON.stringify(obj) });
}

function opFrom(raw) {
    const obj = asObject(raw);
    if (!obj || obj.type !== 'qfHostOp' || typeof obj.opId !== 'string' || !obj.opId) return null;
    return obj;
}

function handleHostOp(op, injectInput) {
    const parsed = opFrom(op) || (op && op.type !== 'qfHostOp' && typeof op.opId === 'string' ? op : null);
    const opId = parsed && typeof parsed.opId === 'string' ? parsed.opId : '';
    if (!opId) return null;
    const body = receipt(opId, 'rejected', false);
    return { receipt: body, cmd17: encodeCmd17(body), consoleText: consoleFrame(body) };
}

function meshSend(mesh, out) {
    if (!mesh || !out) return false;
    if (typeof mesh.sendBinary === 'function') {
        mesh.sendBinary(out.cmd17);
        return true;
    }
    if (typeof mesh.SendCommand === 'function') {
        mesh.SendCommand({ action: 'msg', type: 'console', value: JSON.stringify(out.receipt) });
        return true;
    }
    return false;
}

// Called when the host actually sees a desktop frame. Does not send until
// then. A missing injector sends rejected, never executed.
function onHostFrame(raw, injectInput, mesh) {
    const op = opFrom(raw);
    if (!op) return null;
    const out = handleHostOp(op, injectInput);
    if (!out) return null;
    return Object.assign({}, out, { sent: meshSend(mesh, out) });
}

function tryInstall(mesh, injectInput) {
    if (!mesh || (typeof mesh.SendCommand !== 'function' && typeof mesh.sendBinary !== 'function')) {
        return { installed: false, hooked: false };
    }
    const deliver = (raw) => onHostFrame(raw, injectInput, mesh);
    let hooked = false;
    if (typeof mesh.addEventListener === 'function') {
        mesh.addEventListener('desktop-text', deliver);
        hooked = true;
    }
    return { installed: true, hooked, deliver };
}

module.exports = {
    handleHostOp, onHostFrame, encodeCmd17, consoleFrame, tryInstall, opFrom,
};

// The binding key is independent of the controller's bearer and of
// entitlement tickets. The request and response MACs use distinct domains.
function channel(key, binding, allowed, now) {
    if (!Buffer.isBuffer(key) || key.length !== 32 || typeof allowed !== 'function' ||
        !['account','deviceId','session','revision'].every(k =>
            typeof binding?.[k] === 'string' && binding[k].length > 0)) throw Error('INVALID_CHANNEL');
    const context = Object.freeze({...binding});
    const mac = (domain, data) => createHmac('sha256', key).update('QFR/1/' + domain + '\n')
        .update(data).digest('hex');
    const signed = (domain, value) => ({...value,tag:mac(domain,JSON.stringify(value))});
    function check(domain, packet) {
        if (!packet || typeof packet.tag !== 'string' || !/^[a-f0-9]{64}$/.test(packet.tag)) return false;
        const {tag,...body} = packet;
        if (!Object.keys(context).every(k => context[k] === body[k])) return false;
        return timingSafeEqual(Buffer.from(tag),Buffer.from(mac(domain,JSON.stringify(body))));
    }
    function live(packet) {
        try {
            return Number.isSafeInteger(packet.deadline) && packet.deadline > now() &&
                packet.deadline <= now()+10000 && allowed(packet) === true;
        } catch { return false; }
    }
    return {context,check,mac,signed,live};
}

function complete(result) {
    return result?.executed === true && result.partial !== true && !result.transport &&
        Number.isSafeInteger(result.expected) && result.expected > 0 &&
        result.inserted === result.expected && !result.error &&
        (!result.status || result.status === 'executed');
}

function createSender({key,binding,allowed,injectInput,now=Date.now,sign=(data,mac)=>mac(data)}) {
    const c=channel(key,binding,allowed,now);
    const seen=new Set();
    return async raw => {
        const req=asObject(raw);
        if (!c.check('op',req) || req.type!=='qfHostOp' || req.action?.opId!==req.opId ||
            !c.live(req) || seen.has(req.opId) || seen.size>=65536) return null;
        // Reserve BEFORE calling user-session code. Never roll back on
        // timeout, thrown exception, partial insertion or a lost response.
        seen.add(req.opId);
        try {
            const result=await injectInput(Object.freeze({...req.action}));
            if (!complete(result) || !c.live(req)) return null;
            const body={...c.context,qfHostReceipt:true,host:true,accepted:true,status:'executed',
                opId:req.opId,challenge:req.challenge,deadline:req.deadline,
                requestHash:createHash('sha256').update(req.tag).digest('hex'),
                expected:result.expected,inserted:result.inserted,openKeyboard:result.openKeyboard===true};
            if (req.action.kind==='copy' && typeof result.text==='string') body.text=result.text;
            const tag=await sign(JSON.stringify(body),data=>c.mac('receipt',data));
            return c.live(req) ? {...body,tag} : null;
        } catch { return null; }
    };
}

function createVerifier({key,binding,allowed,now=Date.now}) {
    const c=channel(key,binding,allowed,now);
    const pending=new Map(), used=new Set();
    return {
        issue(action,ttl=3000) {
            const opId=action?.opId;
            if (typeof opId!=='string' || !/^[a-zA-Z0-9.:_-]{1,128}$/.test(opId) ||
                used.has(opId) || used.size>=65536 || pending.size>=128) return null;
            const req={...c.context,type:'qfHostOp',opId,action:{...action},
                deadline:now()+ttl,challenge:randomBytes(24).toString('hex')};
            if (!c.live(req)) return null;
            used.add(opId);
            const packet=c.signed('op',req);
            pending.set(opId,{challenge:req.challenge,deadline:req.deadline,
                hash:createHash('sha256').update(packet.tag).digest('hex')});
            return packet;
        },
        cancel(opId) { pending.delete(opId); },
        consume(proof) {
            const row=pending.get(proof?.opId);
            if (!row || !c.check('receipt',proof)) return false;
            pending.delete(proof.opId);
            return proof.challenge===row.challenge && proof.requestHash===row.hash &&
                proof.deadline===row.deadline && c.live(proof) && proof.qfHostReceipt===true &&
                proof.status==='executed' && proof.host===true && proof.accepted===true &&
                Number.isSafeInteger(proof.expected) && proof.expected>0 && proof.inserted===proof.expected;
        },
    };
}
Object.assign(module.exports,{createSender,createVerifier});
