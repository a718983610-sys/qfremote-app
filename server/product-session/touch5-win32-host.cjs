'use strict';

// Host-side Win32 touch executor. The Node process owns the broker/authority
// and signing keys; the PowerShell child only performs the Win32 mouse calls
// and returns {applied,focus}. It never sees a ticket, key or account secret.
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { createBoundTouchHost, createHostReceiptVerifier } = require('./touch5-host.cjs');

const SUPPORTED = Object.freeze([
    'move', 'down', 'up', 'click', 'dclick', 'rclick', 'wheel',
    'tap', 'double', 'right', 'scroll',
    // Earlier Android/Web builds still send these names. Map them to the
    // same real Win32 mouse actions so both protocol revisions share one
    // host executor and receipts keep the caller's original action name.
    'leftDown', 'leftUp', 'doubleClick', 'rightClick',
]);
const WIN32_ACTION = Object.freeze({
    leftDown: 'down', leftUp: 'up', doubleClick: 'dclick', rightClick: 'rclick',
});
const DEFAULT_SCRIPT = path.join(__dirname, '..', '..', 'tools', 'qfr-host-touch', 'QfHostTouch.ps1');

function createWin32TouchPerformer({ powershell = 'powershell.exe', scriptPath = DEFAULT_SCRIPT, timeoutMs = 4000 } = {}) {
    let child = null;
    let lines = null;
    let closed = false;
    let seq = 0;
    const waiters = new Map();

    function rejectAll(reason) {
        for (const w of waiters.values()) { clearTimeout(w.timer); w.reject(new Error(reason)); }
        waiters.clear();
    }
    function ensure() {
        if (closed) throw new Error('win32-touch-performer-closed');
        if (child && child.exitCode == null && !child.killed) return;
        child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
            stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
        lines = readline.createInterface({ input: child.stdout });
        lines.on('line', (line) => {
            // The helper answers in request order; createBoundTouchHost also
            // serializes perform calls. Match by id when present, else FIFO.
            let msg = null;
            try { msg = JSON.parse(line); } catch (e) { return; }
            let key = null;
            if (msg && typeof msg.id === 'number' && waiters.has(msg.id)) key = msg.id;
            else key = waiters.keys().next().value;
            if (key === undefined) return;
            const w = waiters.get(key); waiters.delete(key); clearTimeout(w.timer); w.resolve(msg);
        });
        child.stderr.on('data', () => { /* diagnostics only; never invoke with secrets */ });
        child.on('exit', () => { rejectAll('win32-touch-performer-exited'); child = null; if (lines) { lines.close(); lines = null; } });
        child.on('error', () => { rejectAll('win32-touch-performer-error'); });
        child.stdin.on('error', () => { rejectAll('win32-touch-performer-stdin'); });
    }
    function request(payload) {
        return new Promise((resolve, reject) => {
            let id;
            try { ensure(); id = ++seq; } catch (e) { reject(e); return; }
            const timer = setTimeout(() => { waiters.delete(id); reject(new Error('win32-touch-timeout')); }, timeoutMs);
            if (timer.unref) timer.unref();
            waiters.set(id, { resolve, reject, timer });
            try { child.stdin.write(JSON.stringify({ id, ...payload }) + '\n'); }
            catch (e) { waiters.delete(id); clearTimeout(timer); reject(e); }
        });
    }
    async function perform(action, payload = {}, signal = null) {
        if (signal && signal.aborted) return null;
        const p = payload || {};
        const actionName = WIN32_ACTION[action] || action;
        const req = {
            action: actionName,
            dx: Number.isFinite(p.dx) ? p.dx : 0,
            dy: Number.isFinite(p.dy) ? p.dy : 0,
            delta: Number.isFinite(p.delta) ? p.delta : 0,
            hx: Number.isFinite(p.dx) ? p.dx : 0,
            x: Number.isFinite(p.x) ? p.x : 0.5,
            y: Number.isFinite(p.y) ? p.y : 0.5,
        };
        let r;
        try { r = await request(req); } catch (e) { return null; }
        if (!r || r.applied !== true) return null;
        if (signal && signal.aborted) return null;
        return { applied: true, focus: r.focus === 'editable' ? 'editable' : 'other' };
    }
    function close() {
        closed = true;
        try { if (child) { child.stdin.end(); child.kill(); } } catch (e) {}
        rejectAll('win32-touch-performer-closed');
        child = null;
        if (lines) { lines.close(); lines = null; }
    }
    return { perform, close };
}

// Returns {execute, verify, close} for injection into createExtServer's
// touchReceiptPorts.hostInput. Signing key stays on the host side; the Win32
// helper never receives it. Only touchpad/touch actions are supported here;
// copy/paste/key return null (unavailable) rather than fabricating success.
function createWin32TouchHost({ binding, receiptPublicKey, signReceipt, isAllowed, performer, powershell, scriptPath, timeoutMs } = {}) {
    const own = !performer;
    const p = performer || createWin32TouchPerformer({ powershell, scriptPath, timeoutMs });
    if (!p || typeof p.perform !== 'function') return null;
    const execute = createBoundTouchHost({
        binding, receiptPublicKey, signReceipt, isAllowed,
        perform: async (action, data, signal) => {
            if (!SUPPORTED.includes(action)) return null;
            if (action === 'scroll' && data && data.axis === 'x') {
                // Legacy vertical `delta` plus axis=x means horizontal scroll.
                const { axis, ...rest } = data;
                return p.perform(action, { ...rest, delta: 0, dx: data.delta }, signal);
            }
            return p.perform(action, data, signal);
        },
    });
    if (!execute) { if (own) p.close(); return null; }
    const verify = createHostReceiptVerifier(receiptPublicKey);
    if (!verify) { if (own) p.close(); return null; }
    return { execute, verify, close: () => { if (own) p.close(); }, supported: SUPPORTED };
}

module.exports = { createWin32TouchPerformer, createWin32TouchHost, SUPPORTED };
