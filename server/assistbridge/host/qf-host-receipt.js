'use strict';

// Host-side sender. This file is loaded on the controlled computer, not by
// bridge.js, and it is not one of the 19 bridge files. Stock MeshAgent does
// not emit qfHostReceipt. Nothing in here treats a transport accept as
// execution. executed is sent only when injectInput returns executed:true.

function asObject(raw) {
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
    let result = null;
    if (typeof injectInput !== 'function') result = { executed: false, reason: 'no-injector' };
    else {
        try { result = injectInput(parsed); }
        catch (e) { result = { executed: false, reason: 'inject-threw' }; }
    }
    const executed = !!(result && result.executed === true);
    const body = receipt(opId, executed ? 'executed' : 'rejected', executed);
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
