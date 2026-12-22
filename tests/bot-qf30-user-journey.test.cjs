'use strict';
// QFRemote 3.0 automated user-journey test suite (fixtures + local HTTP/HTTPS server).
// NOTE: Fixture/local-server results only — NOT real-device or formal user acceptance!
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { execFileSync } = require('node:child_process');
const { generateKeyPairSync, sign, createHash } = require('node:crypto');

const { openAccountRuntime } = require('../server/ext/account-runtime-v3.cjs');
const { BASE, createAccountHttp, manual } = require('../server/ext/account-http-v3.cjs');
const { DAY } = require('../server/ext/account-deletion-v3.cjs');
const { createFeedback, PATH: FEEDBACK_PATH } = require('../server/product-session/feedback.cjs');
const { createHostControlConsent, hostDecisionBytes, requireHostControl } = require('../server/product-session/host-control-consent.cjs');
const { createTouchSessionBroker } = require('../server/product-session/touch5-session.cjs');
const { createEventsCore } = require('../server/ext/events-core.js');

function makeSelfSignedCert(dir) {
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1',
    '-subj', '/CN=127.0.0.1'
  ], { stdio: 'ignore' });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

function makeFakeLea() {
  const bindings = new Map();
  const grants = new Set();
  const keys = new Map();
  let seq = 1;
  return {
    bind(device, account_id, binding_epoch) {
      bindings.set(device, { account_id, state: 'ACTIVE', binding_epoch });
    },
    getBinding(device) { return bindings.get(device) || null; },
    hasGrant(user) { return grants.has(user); },
    grantMuse(user) { grants.add(user); return { ok: true }; },
    generateKey(user, opts) {
      const id = 'k_' + (seq++);
      const secret = 'qfr_lea_test_' + id;
      const rec = { key_id: id, account_id: user, device_scope: opts.device_scope, status: 'active', binding_epoch: bindings.get(opts.device_scope).binding_epoch };
      keys.set(id, rec);
      return { key: secret, record: rec };
    },
    listKeys(user) { return [...keys.values()].filter(k => k.account_id === user); },
    revokeKey(id, user) {
      const rec = keys.get(id);
      if (!rec || rec.account_id !== user) return { ok: false };
      rec.status = 'revoked';
      return { ok: true };
    },
    purgeAccount(account) {
      for (const [k, v] of bindings) if (v.account_id === account) bindings.delete(k);
      for (const [k, v] of keys) if (v.account_id === account) keys.delete(k);
      grants.delete(account);
      return true;
    }
  };
}

async function httpsPost(origin, pathname, body, cookie) {
  const payload = JSON.stringify(body);
  const u = new URL(pathname, origin);
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      rejectUnauthorized: false,
      headers: {
        host: u.host,
        origin,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        ...(cookie ? { cookie } : {})
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch {}
        const setCookie = (res.headers['set-cookie'] || [])[0] || '';
        const nextCookie = setCookie.split(';')[0] || '';
        resolve({ status: res.statusCode, json, cookie: nextCookie });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function httpPost(origin, pathname, body) {
  const payload = JSON.stringify(body);
  const u = new URL(pathname, origin);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      headers: {
        host: u.host,
        origin,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload)
      }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

test('1-4 & 7-9: full local HTTPS user journey (register/login, auto-bind, API key + personalized manual, password change + old session revoke, 15d cooling deletion + cancel + cleanup + same-name re-register)', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf30-journey-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = Date.UTC(2026, 11, 22, 6, 0, 0);
  const lea = makeFakeLea();
  const purgedSubjects = [];

  const runtime = openAccountRuntime({
    file: path.join(dir, 'accounts.db'),
    clock: () => now,
    verifyEnrollment(receipt, subject) {
      return { subject, device: receipt.device, fingerprint: receipt.fingerprint, revision: receipt.revision, expires: now + 60000 };
    },
    purgeExternal({ subject, account }) {
      purgedSubjects.push({ subject, account });
      return lea.purgeAccount(account);
    }
  });
  t.after(() => runtime.close());

  const tlsOpts = makeSelfSignedCert(dir);
  let origin = '';
  let handler = null;
  const server = https.createServer(tlsOpts, (req, res) => handler(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  origin = 'https://127.0.0.1:' + server.address().port;
  handler = createAccountHttp({ runtime, origin, lea, allowExecution: true });

  // 1) Register & Login
  const reg = await httpsPost(origin, BASE + 'register', { account: 'normaluser01', password: 'InitPassword#2026' });
  assert.equal(reg.status, 200);
  assert.equal(reg.json.ok, true);
  assert.equal(reg.json.user, 'normaluser01');
  assert.ok(reg.cookie.startsWith('__Host-qfr3='));

  const login2 = await httpsPost(origin, BASE + 'login', { account: 'normaluser01', password: 'InitPassword#2026' });
  assert.equal(login2.status, 200);
  const oldSessionCookie = login2.cookie;

  // 2) Auto device binding
  const fp = 'a'.repeat(64);
  const token1 = reg.cookie.slice('__Host-qfr3='.length);
  runtime.enroll(token1, { device: 'win-home-pc', fingerprint: fp, revision: 1 });
  lea.bind('win-home-pc', 'normaluser01', 1);

  const me = await httpsPost(origin, BASE + 'me', {}, reg.cookie);
  assert.equal(me.status, 200);
  assert.deepEqual(me.json.devices, ['win-home-pc']);
  assert.equal(me.json.apiReady, true);

  // 3) API key self-service generate, list, revoke (no manual admin approval needed)
  const gen = await httpsPost(origin, BASE + 'generate', { device: 'win-home-pc', consent: true }, reg.cookie);
  assert.equal(gen.status, 200);
  assert.equal(gen.json.ok, true);
  assert.ok(gen.json.id && gen.json.secret);

  const listed = await httpsPost(origin, BASE + 'list', { device: 'win-home-pc' }, reg.cookie);
  assert.deepEqual(listed.json.keys, [gen.json.id]);

  // 4) Personalized manual generation (account + device specific + command table + AI delivery note)
  const man = await httpsPost(origin, BASE + 'manual', { device: 'win-home-pc' }, reg.cookie);
  assert.equal(man.status, 200);
  assert.match(man.json.manual, /normaluser01/);
  assert.match(man.json.manual, /win-home-pc/);
  assert.match(man.json.manual, /AI 助手/);
  assert.match(man.json.manual, /| 命令 | 权限 | 使用条件 | 最长等待（毫秒） |/);

  // Revoke API key
  const rev = await httpsPost(origin, BASE + 'revoke', { device: 'win-home-pc', id: gen.json.id }, reg.cookie);
  assert.equal(rev.status, 200);
  const listedAfterRev = await httpsPost(origin, BASE + 'list', { device: 'win-home-pc' }, reg.cookie);
  assert.deepEqual(listedAfterRev.json.keys, []);

  // 7) Password change & old session revocation
  const pwRes = await httpsPost(origin, BASE + 'password', {
    oldPassword: 'InitPassword#2026',
    newPassword: 'NewPassword#2026!'
  }, reg.cookie);
  assert.equal(pwRes.status, 200);
  assert.equal(pwRes.json.ok, true);
  assert.ok(pwRes.cookie && pwRes.cookie !== reg.cookie);

  // Both previous sessions must be revoked immediately!
  const staleCheck1 = await httpsPost(origin, BASE + 'me', {}, reg.cookie);
  const staleCheck2 = await httpsPost(origin, BASE + 'me', {}, oldSessionCookie);
  assert.equal(staleCheck1.status, 403);
  assert.equal(staleCheck2.status, 403);

  // Old password login fails; new password login succeeds
  const oldPwLogin = await httpsPost(origin, BASE + 'login', { account: 'normaluser01', password: 'InitPassword#2026' });
  assert.equal(oldPwLogin.status, 403);
  const newSession = pwRes.cookie;
  const freshMe = await httpsPost(origin, BASE + 'me', {}, newSession);
  assert.equal(freshMe.status, 200);

  // 8) Account deletion 15-day cooling period & login cancellation
  const del1 = await httpsPost(origin, BASE + 'delete', { confirmText: '注销' }, newSession);
  assert.equal(del1.status, 200);
  assert.equal(del1.json.executeAfter, now + 15 * DAY);

  // Login 5 days later cancels deletion
  now += 5 * DAY;
  const cancelLogin = await httpsPost(origin, BASE + 'login', { account: 'normaluser01', password: 'NewPassword#2026!' });
  assert.equal(cancelLogin.status, 200);
  // Advance past original 15-day deadline: sweep must NOT delete because login cancelled it
  now += 11 * DAY;
  assert.deepEqual(runtime.sweep(), { deleted: 0, blocked: 0 });

  // 9) Log in fresh after 11 days, request deletion again, do NOT log in for 15 days -> sweep cleans up -> re-register same username & device
  const freshLogin = await httpsPost(origin, BASE + 'login', { account: 'normaluser01', password: 'NewPassword#2026!' });
  assert.equal(freshLogin.status, 200);
  const del2 = await httpsPost(origin, BASE + 'delete', { confirmText: '注销' }, freshLogin.cookie);
  assert.equal(del2.status, 200);
  now += 15 * DAY + 1000;
  const swept = runtime.sweep();
  assert.deepEqual(swept, { deleted: 1, blocked: 0 });
  assert.equal(purgedSubjects.length, 1);

  // Re-register with the exact same username and bind same device fingerprint
  const rereg = await httpsPost(origin, BASE + 'register', { account: 'normaluser01', password: 'RebornPassword#2026' });
  assert.equal(rereg.status, 200);
  assert.equal(rereg.json.user, 'normaluser01');
  const reregToken = rereg.cookie.slice('__Host-qfr3='.length);
  runtime.enroll(reregToken, { device: 'win-home-pc', fingerprint: fp, revision: 1 });
  const reregMe = await httpsPost(origin, BASE + 'me', {}, rereg.cookie);
  assert.deepEqual(reregMe.json.devices, ['win-home-pc']);
});

test('5: feedback submission & receipt judgment over local HTTPS server (fail closed when inbox unconfirmed, receipt only when confirmed)', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf30-fb-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let inboxConfirmed = false;
  let deliverCalls = 0;
  let origin = '';
  let handleFeedback = null;
  const tlsOpts = makeSelfSignedCert(dir);
  const srv = https.createServer(tlsOpts, (req, res) => handleFeedback(req, res));
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());
  origin = 'https://127.0.0.1:' + srv.address().port;

  handleFeedback = createFeedback({
    origin,
    async deliver() {
      deliverCalls++;
      return true;
    },
    async confirmInbox(id) {
      return { id, inbox: inboxConfirmed };
    }
  });

  const id1 = '11111111-1111-4111-8111-111111111111';
  const id2 = '22222222-2222-4222-8222-222222222222';
  // Case A: inbox not confirmed -> must NOT claim delivered
  const unconfirmed = await httpsPost(origin, FEEDBACK_PATH, {
    id: id1,
    type: 'connection',
    title: '未确认收件箱测试',
    description: '反馈表单收件箱未确认测试消息内容足够长',
    contact: '账号内回复',
    attachment: null,
    honey: ''
  });
  assert.notEqual(unconfirmed.status, 200);
  assert.notEqual(unconfirmed.json.code, 'DELIVERED');

  // Case B: inbox confirmed -> returns 200 + DELIVERED receipt
  inboxConfirmed = true;
  const confirmed = await httpsPost(origin, FEEDBACK_PATH, {
    id: id2,
    type: 'connection',
    title: '确认收件箱送达测试',
    description: '反馈表单收件箱确认送达测试消息内容足够长',
    contact: '账号内回复',
    attachment: null,
    honey: ''
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.json.code, 'DELIVERED');
  assert.equal(confirmed.json.id, id2);
  assert.equal(deliverCalls, 2);
});

test('6: account appeal submission and review lifecycle (events-core)', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qf30-appeal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const events = createEventsCore({ dataDir: dir, log: () => {} });
  const created = events.enqueue('appeal', 'ap_test_001', 'normaluser01 账号误冻结申请人工复核');
  assert.ok(created && created.id);
  const listed = events.list(0, { type: 'appeal' });
  assert.equal(listed.events.length, 1);
  assert.equal(listed.events[0].type, 'appeal');
  assert.equal(listed.events[0].refId, 'ap_test_001');
  const resolved = events.resolve('appeal', 'ap_test_001', 'reviewer', 'approved');
  assert.equal(resolved.status, 'done');
  assert.equal(resolved.result, 'approved');
});

test('10: stop control immediately after revocation (host-control-consent + touch5 broker)', async () => {
  const host = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const j = host.publicKey.export({ format: 'jwk' });
  const fp = createHash('sha256').update(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, 'base64url'), Buffer.from(j.y, 'base64url')])).digest('hex');
  const bind = { account: 'normaluser01', device: 'win-home-pc', session: 'sess-1', revision: 'rev-1', hostKey: fp };
  const handle = {};
  let retired = 0;
  const consent = createHostControlConsent({
    hostPublicKey: host.publicKey,
    binding: bind,
    current: () => bind,
    retireView: () => { retired++; },
    now: () => 100000
  });
  const signChoice = (c, choice) => sign('sha256', hostDecisionBytes(c, choice), { key: host.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const allowC = consent.prepare('input');
  assert.ok(consent.accept(allowC, 'allow', signChoice(allowC, 'allow')));
  assert.equal(consent.permits('input', bind), true);

  // Revoke control
  const revC = consent.prepare('input');
  const revRes = consent.accept(revC, 'revoke', signChoice(revC, 'revoke'));
  assert.equal(revRes.decision, 'revoke');
  assert.equal(retired, 1);
  assert.equal(consent.permits('input', bind), false);

  const gate = requireHostControl({ current: () => bind, permits: () => true }, () => consent, () => {});
  const broker = createTouchSessionBroker({ authority: gate.authority, host: { execute: () => null, verify: () => true } });
  const port = broker(handle);
  assert.equal(port, null);
});

test('11: clipboard & 5 touch features logic layer (tap-input keyboard, copy/paste, double-tap open app, long-press right-click, single-finger scroll)', async () => {
  const base = { account: 'normaluser01', device: 'win-home-pc', session: 's1', revision: 'r1', hostKey: 'b'.repeat(64) };
  const binding = { account: 'normaluser01', device: 'win-home-pc', session: 's1', revision: 'r1' };
  const handle = {};
  const allow = new Set(['input', 'clipboard:read-host', 'clipboard:write-host']);
  const executed = [];

  const create = createTouchSessionBroker({
    authority: { current: h => h === handle ? base : null, permits: (_, s) => allow.has(s) },
    host: {
      async execute(_, op, payload) {
        executed.push({ action: op.action, payload });
        if (op.action === 'tap') return { ...op, status: 'applied', editable: true };
        if (op.action === 'copy') return { ...op, status: 'applied', text: 'copied-from-host' };
        if (op.action === 'paste') return { ...op, status: 'applied' };
        return { ...op, status: 'applied' };
      },
      verify: () => true
    }
  });
  const port = create(handle);

  // 1) Tap editable input -> opens keyboard
  const tapId = port.begin('tap', binding);
  const tapRes = await port.finish('tap', tapId, binding, { x: 0.4, y: 0.3 });
  assert.equal(tapRes.state, 'applied');
  assert.equal(tapRes.openKeyboard, true);

  // 2) Copy & Paste (clipboard)
  const copyId = port.begin('copy', binding);
  const copyRes = await port.finish('copy', copyId, binding, {});
  assert.equal(copyRes.state, 'applied');
  assert.equal(copyRes.text, 'copied-from-host');

  const pasteId = port.begin('paste', binding);
  const pasteRes = await port.finish('paste', pasteId, binding, { text: 'hello-remote' });
  assert.equal(pasteRes.state, 'applied');

  // 3) Double-tap -> open app
  const dblId = port.begin('double', binding);
  const dblRes = await port.finish('double', dblId, binding, { x: 0.2, y: 0.2 });
  assert.equal(dblRes.state, 'applied');

  // 4) Long-press -> right-click (context menu)
  const lpId = port.begin('right', binding);
  const lpRes = await port.finish('right', lpId, binding, { x: 0.5, y: 0.5 });
  assert.equal(lpRes.state, 'applied');

  // 5) Single-finger scroll
  const scrId = port.begin('scroll', binding);
  const scrRes = await port.finish('scroll', scrId, binding, { x: 0.5, y: 0.6, delta: -120 });
  assert.equal(scrRes.state, 'applied');

  assert.deepEqual(executed.map(e => e.action), ['tap', 'copy', 'paste', 'double', 'right', 'scroll']);
});
