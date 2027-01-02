'use strict';
// legacy relay session layer for the assistant control bridge.
// Adapted from mc-direct/mc.js (login + control/relay connect) and the
// bridge-harness KvmSession.connect() flow (2026-10-30 Step 0 §五 0b定论集):
//   login -> control.ashx -> authcookie -> nodes (read-only visibility check)
//   -> meshrelay.ashx (browser=1&p=2&nodeid&id&auth) -> tunnel msg -> 'c' pair.
// The bridge runs on the legacy relay host itself, so all of this goes over
// server loopback (127.0.0.1:8443), never the public internet.
//
// 2026-12-04 P1 实施（隔离候选，未部署；SHARED-CONTRACT §三/§六）：
//  - httpReq 增加 timeoutMs（默认 LOGIN_TIMEOUT_MS = 5,000 ms；原先无期限，
//    登录请求在服务器无响应时永久挂起；超时即销毁请求＝取消）。
//  - connectControl/connectRelay 增加可选 wsOpts 透传给 ws-client.connect()
//   （Ping/Pong、keepAlive、socketTimeout、onTransportEvent 等传输选项）。
//
// Security: credentials are read from the secret store at open time and kept
// only in process memory. Nothing in this module prints a credential, cookie,
// or token. Callers must use the provided `redact()` before logging anything.
const fs = require('fs');
const https = require('https');
const wsmod = require('./ws-client');
const { assertLegacyAllowed } = require('./qfcore-channel');

const BASE = 'https://127.0.0.1:8443';
const ORIGIN = 'https://127.0.0.1:8443';
const LOGIN_TIMEOUT_MS = 5000; // HTTP 登录期限（SHARED-CONTRACT §六）

// 2026-12-07 U-6 补正（隔离实施，GAP-D 裁决 §8.3①）：httpReq/login/
// connectControl/connectRelay 新增 AbortSignal 贯穿——abort 时 destroy
// 在途 HTTP 请求／WS 升级请求，真正终止底层连接；另新增可选 base 覆盖
// （默认仍为 BASE，仅供隔离测试指向本地假服务器）。除此之外与候选原件
// 行为一致（见 REPORT.md 对应表）。
function abortErrorFrom(signal) {
    if (signal && signal.reason instanceof Error) return signal.reason;
    const e = new Error('MC_REQ_ABORTED: request aborted');
    e.name = 'AbortError'; e.code = 'ABORT_ERR';
    return e;
}

function httpReq(method, path, { cookie, body, headers = {}, timeoutMs = LOGIN_TIMEOUT_MS, signal = null, base = null } = {}) {
    return new Promise((resolve, reject) => {
        if (signal && signal.aborted) { reject(abortErrorFrom(signal)); return; }
        const u = new URL((base || BASE) + path);
        const req = https.request({
            hostname: u.hostname, port: u.port, path: u.pathname + u.search,
            method, rejectUnauthorized: false,
            headers: Object.assign({ 'Origin': ORIGIN, 'User-Agent': 'qf-assistbridge/1.0' }, headers, cookie ? { 'Cookie': cookie } : {}),
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => { cleanup(); resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }); });
        });
        const onAbort = () => { req.destroy(abortErrorFrom(signal)); };
        const cleanup = () => { if (signal) signal.removeEventListener('abort', onAbort); };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        req.setTimeout(timeoutMs, () => { req.destroy(new Error('HTTP_TIMEOUT: ' + method + ' ' + path + ' did not complete within ' + timeoutMs + ' ms')); });
        req.on('error', (err) => { cleanup(); reject(err); });
        if (body) req.write(body);
        req.end();
    });
}

function collectCookies(setCookieHeaders) {
    const jar = new Map();
    for (const sc of (setCookieHeaders || [])) {
        const pair = sc.split(';')[0];
        const eq = pair.indexOf('=');
        if (eq > 0) jar.set(pair.substring(0, eq).trim(), pair.substring(eq + 1).trim());
    }
    return jar;
}
function jarToHeader(jar) { return Array.from(jar.entries()).map(([k, v]) => k + '=' + v).join('; '); }

async function login(user, pass, opts = {}) {
    assertLegacyAllowed(process.env, opts.config || null);
    const form = 'action=login&username=' + encodeURIComponent(user) + '&password=' + encodeURIComponent(pass) + '&urlargs=';
    const res = await httpReq('POST', '/login', {
        body: form,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) },
        signal: opts.signal || null,
        base: opts.base || null,
        // MG-09 接线：调用方可收紧 HTTP 登录期限（默认 5000ms）；
        // kvm.connect 传入 min(5000, 剩余预算)。期限 abort 为主、
        // HTTP 超时为备，取消时 httpReq 的 onAbort 真正 destroy 请求。
        timeoutMs: Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : LOGIN_TIMEOUT_MS,
    });
    const jar = collectCookies(res.headers['set-cookie']);
    return { status: res.status, jar, cookieHeader: jarToHeader(jar), location: res.headers.location || null };
}

async function connectControl(cookieHeader, wsOpts = {}) {
    assertLegacyAllowed(process.env, wsOpts.config || null);
    const { base, config, ...rest } = wsOpts;
    return wsmod.connect((base || BASE) + '/control.ashx', { 'Cookie': cookieHeader, 'Origin': ORIGIN, 'User-Agent': 'qf-assistbridge/1.0' }, rest);
}

async function connectRelay(cookieHeader, nodeid, tunnelid, authCookie, wsOpts = {}) {
    assertLegacyAllowed(process.env, wsOpts.config || null);
    const { base, config, ...rest } = wsOpts;
    const qs = '?browser=1&p=2&nodeid=' + encodeURIComponent(nodeid) + '&id=' + tunnelid + (authCookie ? ('&auth=' + authCookie) : '');
    return wsmod.connect((base || BASE) + '/meshrelay.ashx' + qs, { 'Cookie': cookieHeader, 'Origin': ORIGIN, 'User-Agent': 'qf-assistbridge/1.0' }, rest);
}

// Load the bridge service-account credentials from the secret store.
// Returns { user, pass, fingerprint } where fingerprint is sha256(pass)[0:12]
// for audit cross-checks (the password itself is never returned to callers
// that do not need it, and is never logged).
function loadServiceCreds(secretStorePath) {
    const doc = JSON.parse(fs.readFileSync(secretStorePath, 'utf8'));
    const pass = doc.pass || doc.password;
    if (!pass) throw new Error('secret store doc has no pass field');
    const crypto = require('crypto');
    const fingerprint = crypto.createHash('sha256').update(String(pass)).digest('hex').slice(0, 12);
    return { user: doc.user || 'qf-assistsvc', pass: String(pass), fingerprint };
}

function redact(obj) {
    if (Array.isArray(obj)) return obj.map(redact);
    if (obj && typeof obj === 'object') {
        const out = {};
        for (const k of Object.keys(obj)) {
            if (/cookie|auth|pass|token|secret/i.test(k)) { const v = obj[k]; out[k] = '<redacted len=' + (v ? String(v).length : 0) + '>'; }
            else out[k] = redact(obj[k]);
        }
        return out;
    }
    return obj;
}

module.exports = { BASE, ORIGIN, LOGIN_TIMEOUT_MS, httpReq, login, connectControl, connectRelay, loadServiceCreds, redact, jarToHeader };
