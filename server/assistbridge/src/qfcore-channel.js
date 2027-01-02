'use strict';
// Gate-8 candidate: QFCore transport adapter for assistbridge.
//
// Replaces the legacy relay dependency (127.0.0.1:8443 control.ashx +
// meshrelay.ashx) with the QFCore kernel channel. The bridge talks to
// the QFCore server through the qfcore-controller binary (QUIC); no
// legacy endpoint is dialed in qfcore mode (mc-session guards enforce
// this, see assertLegacyAllowed).
//
// Default transport stays 'legacy': production behaviour is unchanged
// until an operator explicitly sets transport:'qfcore' (config) or
// QFR_BRIDGE_TRANSPORT=qfcore (env) AND the cutover is approved.
// This module never falls back to legacy silently: a qfcore failure is
// reported as a qfcore failure.
const { spawn } = require('child_process');
const fs = require('fs');

const TRANSPORTS = ['legacy', 'qfcore'];

function resolveTransport(config = {}, env = process.env) {
    const raw = (env && env.QFR_BRIDGE_TRANSPORT) || config.transport || 'legacy';
    const t = String(raw).toLowerCase();
    if (!TRANSPORTS.includes(t)) {
        const e = new Error('QFCORE_TRANSPORT_INVALID: unknown transport ' + JSON.stringify(raw));
        e.code = 'QFCORE_TRANSPORT_INVALID';
        throw e;
    }
    return t;
}

// Process-level configured transport, registered by the Bridge at
// construction from its resolved config (single-bridge process). This
// closes the config-only gap: selecting transport:'qfcore' in the
// config file alone (env unset) must still refuse every legacy dial,
// even from callers that hold no config object (mc-session entries).
let _configuredTransport = null;
function setConfiguredTransport(t) {
    if (t == null) { _configuredTransport = null; return null; }
    const v = String(t).toLowerCase();
    if (!TRANSPORTS.includes(v)) {
        const e = new Error('QFCORE_TRANSPORT_INVALID: unknown transport ' + JSON.stringify(t));
        e.code = 'QFCORE_TRANSPORT_INVALID';
        throw e;
    }
    _configuredTransport = v;
    return v;
}
function configuredTransport() { return _configuredTransport; }

// Called by mc-session before any legacy dial. In qfcore mode the
// legacy relay must not be contacted at all (gate-8 zero-dependency).
// qfcore selected by ANY source refuses: env QFR_BRIDGE_TRANSPORT,
// an explicit config object ({transport:'qfcore'}), or the transport
// the Bridge registered from its config file. Fail-closed on purpose:
// an env=legacy override does not silently re-enable legacy dials
// while the config file still says qfcore.
function assertLegacyAllowed(env = process.env, config = null) {
    const byEnv = !!(env && String(env.QFR_BRIDGE_TRANSPORT || '').toLowerCase() === 'qfcore');
    const byConfig = !!(config && String(config.transport || '').toLowerCase() === 'qfcore');
    const byRegistered = _configuredTransport === 'qfcore';
    if (byEnv || byConfig || byRegistered) {
        const e = new Error('LEGACY_TRANSPORT_DISABLED: qfcore transport selected; legacy relay dial refused');
        e.code = 'LEGACY_TRANSPORT_DISABLED';
        throw e;
    }
}

function parseServerAddr(addr) {
    const m = /^([A-Za-z0-9._-]+):(\d{1,5})$/.exec(String(addr || ''));
    if (!m) return null;
    const port = Number(m[2]);
    if (port < 1 || port > 65535) return null;
    return { host: m[1], port };
}

class QfcoreChannel {
    // opts: { server, controllerBin, provisionFile, serverCertDer,
    //         allowTestKeys, account, timeoutMs, spawnImpl }
    constructor(opts = {}) {
        this.server = opts.server || '127.0.0.1:19443';
        if (!parseServerAddr(this.server)) {
            const e = new Error('QFCORE_CONFIG_INVALID: bad server address ' + JSON.stringify(this.server));
            e.code = 'QFCORE_CONFIG_INVALID'; throw e;
        }
        this.controllerBin = opts.controllerBin || '';
        if (!this.controllerBin) {
            const e = new Error('QFCORE_CONFIG_INVALID: controllerBin is required');
            e.code = 'QFCORE_CONFIG_INVALID'; throw e;
        }
        this.allowTestKeys = opts.allowTestKeys === true;
        this.provisionFile = opts.provisionFile || '';
        this.serverCertDer = opts.serverCertDer || '';
        if (!this.allowTestKeys && (!this.provisionFile || !this.serverCertDer)) {
            const e = new Error('QFCORE_CONFIG_INVALID: provisionFile and serverCertDer are required unless allowTestKeys (isolation only)');
            e.code = 'QFCORE_CONFIG_INVALID'; throw e;
        }
        this.account = opts.account || '';
        this.timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 30000;
        this._spawn = opts.spawnImpl || spawn;
    }

    static fromConfig(config = {}, env = process.env) {
        return new QfcoreChannel({
            server: env.QFR_QFCORE_SERVER || config.qfcoreServer,
            controllerBin: env.QFR_QFCORE_CONTROLLER_BIN || config.qfcoreControllerBin,
            provisionFile: env.QFR_QFCORE_PROVISION_FILE || config.qfcoreProvisionFile,
            serverCertDer: env.QFR_QFCORE_SERVER_CERT_DER || config.qfcoreServerCertDer,
            allowTestKeys: env.QFR_QFCORE_ALLOW_TEST_KEYS === '1' || config.qfcoreAllowTestKeys === true,
            account: env.QFR_QFCORE_ACCOUNT || config.qfcoreAccount || '',
        });
    }

    _authArgs() {
        if (this.allowTestKeys) return ['--test-keys'];
        return ['--provision-file', this.provisionFile, '--server-cert-der', this.serverCertDer];
    }

    _run(args, { timeoutMs = this.timeoutMs, signal = null } = {}) {
        return new Promise((resolve, reject) => {
            if (signal && signal.aborted) {
                const e = new Error('QFCORE_ABORTED'); e.code = 'ABORT_ERR'; reject(e); return;
            }
            const full = [...args, '--server', this.server, ...this._authArgs()];
            if (this.account) full.push('--account', this.account);
            let child;
            try { child = this._spawn(this.controllerBin, full, { shell: false }); }
            catch (err) { reject(err); return; }
            let out = '', errOut = '', settled = false;
            const finish = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
            const timer = setTimeout(() => {
                try { child.kill('SIGKILL'); } catch (_) {}
                const e = new Error('QFCORE_TIMEOUT: controller ' + args[0] + ' exceeded ' + timeoutMs + 'ms');
                e.code = 'QFCORE_TIMEOUT'; finish(reject, e);
            }, timeoutMs);
            const onAbort = () => {
                try { child.kill('SIGKILL'); } catch (_) {}
                const e = new Error('QFCORE_ABORTED'); e.code = 'ABORT_ERR'; finish(reject, e);
            };
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            child.stdout.on('data', (d) => { out += d; });
            child.stderr.on('data', (d) => { errOut += d; });
            child.on('error', (err) => finish(reject, err));
            child.on('close', (code) => {
                if (signal) signal.removeEventListener('abort', onAbort);
                if (code === 0) finish(resolve, { stdout: out, stderr: errOut });
                else {
                    const e = new Error('QFCORE_CONTROLLER_FAILED: ' + args[0] + ' exit=' + code + ' ' + errOut.trim().slice(0, 300));
                    e.code = 'QFCORE_CONTROLLER_FAILED'; e.exitCode = code; finish(reject, e);
                }
            });
        });
    }

    // Device list replaces the legacy control-channel nodes read.
    async listDevices(opts = {}) {
        const { stdout } = await this._run(['list-devices'], opts);
        return stdout.split('\n').filter(Boolean).map((line) => {
            const [id, name, platform, state] = line.split('\t');
            return { id, name: name || '', platform: platform || '', online: state === 'online' };
        });
    }

    // Open a session and pull N desktop frames (frame plane proof).
    async connectFrames(device, frames = 5, opts = {}) {
        const { stdout } = await this._run(
            ['connect', '--device', String(device), '--frames', String(frames)], opts);
        const frameLines = stdout.split('\n').filter((l) => l.startsWith('frame seq='));
        const summary = /frames=(\d+) keyframes=(\d+) gaps=(\d+)/.exec(stdout);
        const session = /session open: device=(\S+) generation=(\S+)/.exec(stdout);
        return {
            device: session ? session[1] : String(device),
            generation: session ? session[2] : null,
            frames: frameLines.length,
            framesDecoded: summary ? Number(summary[1]) : frameLines.length,
            keyframes: summary ? Number(summary[2]) : null,
            gaps: summary ? Number(summary[3]) : null,
        };
    }

    async clipboardGet(device, opts = {}) {
        const { stdout } = await this._run(['clip-get', '--device', String(device)], opts);
        return stdout.replace(/\n$/, '');
    }

    async clipboardSet(device, text, opts = {}) {
        const { stdout } = await this._run(
            ['clip-set', '--device', String(device), '--text', String(text)], opts);
        return stdout.trim();
    }

    async fileGet(device, remote, local, opts = {}) {
        const { stdout } = await this._run(
            ['get', '--device', String(device), '--remote', String(remote), '--local', String(local)], opts);
        return { bytes: fs.existsSync(local) ? fs.statSync(local).size : null, line: stdout.trim() };
    }

    async filePut(device, local, remote, opts = {}) {
        const { stdout } = await this._run(
            ['put', '--device', String(device), '--local', String(local), '--remote', String(remote)], opts);
        return { line: stdout.trim() };
    }

    // Parameterised keyboard/mouse injection via the controller `input`
    // command. Contract (agreed shape, kernel side implements the same):
    //   qfcore-controller input --device <id> --events '<JSON array>'
    // Event objects, applied in order by the host agent:
    //   {type:'move',  x, y}                       absolute pointer move
    //   {type:'click', button, x?, y?}             button: left|right|middle
    //   {type:'wheel', dx, dy}                     scroll deltas
    //   {type:'key',   key, down?}                 key name; down defaults true
    //                                              (press+release when omitted
    //                                              is host-side semantics)
    //   {type:'text',  text}                       literal text input
    // Unknown event types / malformed fields fail closed here, before any
    // spawn; a controller failure surfaces as-is, never falls back to the
    // legacy relay. Timeout/AbortSignal pass through _run opts.
    async input(device, events, opts = {}) {
        const clean = validateInputEvents(events);
        const { stdout } = await this._run(
            ['input', '--device', String(device), '--events', JSON.stringify(clean)], opts);
        const acked = /acked=(\d+)/.exec(stdout);
        return {
            events: clean.length,
            acked: acked ? Number(acked[1]) : null,
            line: stdout.trim(),
        };
    }
}

const INPUT_EVENT_TYPES = ['move', 'click', 'wheel', 'key', 'text'];
const INPUT_BUTTONS = ['left', 'right', 'middle'];

function validateInputEvents(events) {
    const bad = (msg) => {
        const e = new Error('QFCORE_INPUT_INVALID: ' + msg);
        e.code = 'QFCORE_INPUT_INVALID'; throw e;
    };
    if (!Array.isArray(events) || events.length === 0) bad('events must be a non-empty array');
    const num = (v, name) => {
        if (!Number.isFinite(v)) bad(name + ' must be a finite number');
        return v;
    };
    return events.map((ev, i) => {
        if (!ev || typeof ev !== 'object' || !INPUT_EVENT_TYPES.includes(ev.type)) {
            bad('events[' + i + '].type must be one of ' + INPUT_EVENT_TYPES.join('|'));
        }
        switch (ev.type) {
            case 'move':
                return { type: 'move', x: num(ev.x, 'x'), y: num(ev.y, 'y') };
            case 'click': {
                const out = { type: 'click', button: ev.button || 'left' };
                if (!INPUT_BUTTONS.includes(out.button)) bad('button must be left|right|middle');
                if (ev.x !== undefined) out.x = num(ev.x, 'x');
                if (ev.y !== undefined) out.y = num(ev.y, 'y');
                return out;
            }
            case 'wheel':
                return { type: 'wheel', dx: num(ev.dx ?? 0, 'dx'), dy: num(ev.dy ?? 0, 'dy') };
            case 'key': {
                if (typeof ev.key !== 'string' || !ev.key) bad('key must be a non-empty string');
                const out = { type: 'key', key: ev.key };
                if (ev.down !== undefined) out.down = ev.down === true;
                return out;
            }
            case 'text':
                if (typeof ev.text !== 'string') bad('text must be a string');
                return { type: 'text', text: ev.text };
            default:
                return bad('unreachable');
        }
    });
}

module.exports = { QfcoreChannel, resolveTransport, assertLegacyAllowed, setConfiguredTransport, configuredTransport, parseServerAddr, validateInputEvents, TRANSPORTS, INPUT_EVENT_TYPES };
