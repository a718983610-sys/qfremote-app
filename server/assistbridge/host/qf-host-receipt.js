'use strict';

// Host-side sender. This file is loaded on the controlled computer, not by
// bridge.js, and it is not one of the 19 bridge files. Stock MeshAgent does
// not emit qfHostReceipt. Nothing in here treats a transport accept as
// execution. executed is sent only when injectInput returns executed:true.

function asObject(raw) {
    // Buffer is an object too. Decode the relay's JSON bytes or its
    // exact cmd-17 fallback before treating plain objects as parsed ops.
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(raw)) {
        if (raw.length >= 4 && raw.readUInt16BE(0) === 17) {
            if (raw.readUInt16BE(2) !== raw.length) return null;
            raw = raw.subarray(4);
        }
        raw = raw.toString('utf8');
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    if (typeof raw !== 'string') return null;
    let text = raw;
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
    if (result && typeof result.then === 'function') {
        return Promise.resolve(result).then(
            value => report(opId, value),
            () => report(opId, null),
        );
    }
    return report(opId, result);
}

function report(opId, result) {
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
    return out && typeof out.then === 'function' ? out.then(value => sendReport(mesh, value)) : sendReport(mesh, out);
}

function sendReport(mesh, out) {
    let sent;
    try { sent = meshSend(mesh, out); }
    catch { sent = false; }
    return Object.assign({}, out, { sent });
}

// Retransmission can re-use the previous receipt only for the same
// operation. Do not keep keystrokes or coordinates in the reply cache.
// Embedded JS runtimes without createHash can still perform operations,
// but conflicting or uncheckable duplicates must fail closed.
function operationDigest(op) {
    try { return require('crypto').createHash('sha256').update(JSON.stringify(op)).digest('hex'); }
    catch { return null; }
}

function tryInstall(mesh, injectInput) {
    if (!mesh || (typeof mesh.SendCommand !== 'function' && typeof mesh.sendBinary !== 'function')) {
        return { installed: false, hooked: false };
    }
    // Per-hook duplicate suppression. Never repeat the OS action when a
    // receipt was lost. Bound both in-flight work and cached replies.
    const recent = new Map();
    const pending = new Set();
    const deliver = raw => {
        const op = opFrom(raw);
        if (!op || op.opId.length > 256) return null;
        if (pending.has(op.opId)) return null;
        const digest = operationDigest(op);
        const cached = recent.get(op.opId);
        if (cached) {
            const same = digest && digest === cached.digest;
            return sendReport(mesh, same ? cached.out : report(op.opId, null));
        }
        if (pending.size >= 128) return sendReport(mesh, report(op.opId, null));
        pending.add(op.opId);
        const finish = out => {
            pending.delete(op.opId);
            recent.set(op.opId, { digest, out });
            if (recent.size > 512) recent.delete(recent.keys().next().value);
            return sendReport(mesh, out);
        };
        const out = handleHostOp(op, injectInput);
        return out && typeof out.then === 'function' ? out.then(finish) : finish(out);
    };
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
