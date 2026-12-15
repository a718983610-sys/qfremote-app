'use strict';
/*
 * 外部 AI → LEA 链的离线夹具。
 *
 * 冻结头 52633454 上先复现、再由本文件锁住：
 *   同账号 recordBinding（桌面登录后的 rebind）整对象替换绑定记录，
 *   抹掉 completeSelfBind 写入的设备公钥／设备名／平台／最后在线。
 *   代次不变时准入仍通过，但续期报 QFR_LEA_NOT_BOUND；
 *   代次前进（本机 logout 升 epoch 后再登录）时准入 409，
 *   selfBindStatus 仍返回 status=active，页面据此显示「可以远程控制」。
 *
 * 本文件不连生产、不读真实密钥、不启动 Windows 服务。
 * 运行：node server/ext/lea/test/test-external-ai-chain.js
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const { createLeaCore } = require('../lea-core');
const { createLeaRoutes } = require('../lea-routes');

let pass = 0, fail = 0;
const failures = [];
function t(name, cond) {
  if (cond) { pass++; console.log('ok  -', name); }
  else { fail++; failures.push(name); console.log('FAIL-', name); }
}

const DEV_A = 'node//test-computer-a';
const DEV_B = 'node//test-computer-b';
const USER = 'fixture-user';

function signingFile(dir) {
  const kp = crypto.generateKeyPairSync('ed25519');
  const priv = kp.privateKey.export({ format: 'der', type: 'pkcs8' });
  const pub = kp.publicKey.export({ format: 'der', type: 'spki' });
  const file = path.join(dir, 'sign.b64');
  fs.writeFileSync(file, Buffer.concat([priv.subarray(-32), pub.subarray(-32)]).toString('base64'));
  return file;
}
function makeCore(dir, devices) {
  return createLeaCore({
    dir, enableSweeps: false, signingKeyFile: signingFile(dir),
    whitelist: devices || [DEV_A, DEV_B],
  });
}
function deviceKey() {
  const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = pair.publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { pubB64: raw.toString('base64'), priv: pair.privateKey };
}
function bare(id) { return String(id).replace(/^node\/\//, ''); }
function signBytes(core, priv, bytes) {
  const der = crypto.sign('sha256', Buffer.from(bytes, 'utf8'), priv);
  return core.ecdsaDerToP1363(der).toString('base64');
}
function linkA(core, nonce, name) {
  core.grantMuse(USER, 'owner');
  core.recordBinding(DEV_A, USER, 'login');
  const dk = deviceKey();
  const iss = core.issueSelfBindTicket(USER, DEV_A, { device_name: name || 'TEST-A', platform: 'windows', nonce });
  const sig = signBytes(core, dk.priv, core.selfBindCompleteSigningBytes({
    account_id: USER, device_id: bare(DEV_A), ticket: iss.ticket, challenge: iss.challenge,
    nonce, device_pubkey: dk.pubB64, expires_at: iss.expires_at,
  }));
  const done = core.completeSelfBind({
    ticket: iss.ticket, account_id: USER, device_id: DEV_A, nonce,
    device_pubkey: dk.pubB64, signature: sig,
  });
  return { dk, done, iss };
}
function patchKeyExpiry(dir, keyId, expiresAt) {
  const p = path.join(dir, 'keys.json');
  const st = JSON.parse(fs.readFileSync(p, 'utf8'));
  const rec = st.keys.find((k) => k && k.key_id === keyId);
  rec.expires_at = expiresAt;
  fs.writeFileSync(p, JSON.stringify(st));
}
function envelopeOf(cmd) {
  if (typeof cmd !== 'string' || !cmd.includes(' dispatch ')) return null;
  try { return JSON.parse(Buffer.from(cmd.trim().split(/\s+/).pop(), 'base64').toString('utf8')); }
  catch (e) { return null; }
}
function clickCount(calls) {
  return calls.filter((c) => {
    const env = envelopeOf(c.cmd);
    return env && (env.command === 'ui.click' || env.command === 'ui.input');
  }).length;
}

// ---------- 1. 同账号再绑定不得抹掉已确认的设备身份 ----------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-keep-'));
  const core = makeCore(dir);
  const linked = linkA(core, 'nonce-keep-0001', 'TEST-A');
  core.touchDeviceSeen(DEV_A);
  const before = core.getBinding(DEV_A);
  t('P0-01 链接完成后身份已确认且可控',
    before.device_pubkey === linked.dk.pubB64 && before.device_name === 'TEST-A'
    && core.selfBindStatus(USER, DEV_A).status === 'active'
    && core.selfBindStatus(USER, DEV_A).controllable === true);
  core.recordBinding(DEV_A, USER, 'login');
  const after = core.getBinding(DEV_A);
  t('P0-01 同账号再绑定保留设备公钥', after.device_pubkey === linked.dk.pubB64);
  t('P0-01 同账号再绑定保留设备名与平台', after.device_name === 'TEST-A' && after.platform === 'windows');
  t('P0-01 同账号再绑定保留最后在线', after.last_seen_at === before.last_seen_at);
  const key = core.findKeyById(linked.done.record.key_id);
  const adm = core.admit({ key, deviceId: DEV_A, command: 'ui.click' });
  t('P0-01 代次未变时准入仍通过', adm.ok === true);
  t('P0-01 再绑定后仍可控', core.selfBindStatus(USER, DEV_A).controllable === true);
  patchKeyExpiry(dir, key.key_id, Date.now() + 24 * 3600 * 1000);
  const ts = Math.floor(Date.now() / 1000);
  const nonce = 'renew-keep-01';
  const renSig = signBytes(core, linked.dk.priv, core.selfBindRenewSigningBytes({
    account_id: USER, device_id: bare(DEV_A), key_id: key.key_id, nonce, timestamp: ts,
  }));
  let renewErr = null;
  let ren = null;
  try {
    ren = core.renewSelfBindKey({ key_id: key.key_id, device_id: DEV_A, nonce, timestamp: ts, signature: renSig });
  } catch (e) { renewErr = e && e.code; }
  t('P0-01 再绑定后续期不再因公钥丢失报未绑定', renewErr === null && ren && ren.ok === true);
  const st = core.selfBindStatus(USER, DEV_A);
  t('P0-01 状态不含密钥明文', !('key' in st) && !JSON.stringify(st).includes(linked.done.key));
}

// ---------- 2. 代次前进、绑定未确认、未完成绑定，都不得显示可控 ----------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-epoch-'));
  const core = makeCore(dir);
  const linked = linkA(core, 'nonce-epoch-0001', 'TEST-A');
  const beforeEpoch = core.getBinding(DEV_A).binding_epoch;
  core.recordBinding(DEV_A, USER, 'login', { bindingEpoch: beforeEpoch + 2 });
  const after = core.getBinding(DEV_A);
  const key = core.findKeyById(linked.done.record.key_id);
  const st = core.selfBindStatus(USER, DEV_A);
  const adm = core.admit({ key, deviceId: DEV_A, command: 'ui.click' });
  t('P0-01 代次前进仍保留设备公钥', after.device_pubkey === linked.dk.pubB64);
  t('P0-04 代次前进后准入拒绝且不执行', adm.ok === false && adm.status === 409 && adm.code === 'QFR_BINDING_CHANGED');
  t('P0-01 代次不一致时不得标成可控', st.controllable === false && st.identity_confirmed === true);
  // 绑定确认中：直接改台账（recordBinding 只写 ACTIVE）。Key 记录仍在。
  const bs = JSON.parse(fs.readFileSync(path.join(dir, 'bindings.json'), 'utf8'));
  bs.bindings[bare(DEV_A)].state = 'PENDING';
  bs.bindings[bare(DEV_A)].binding_epoch = key.binding_epoch;
  fs.writeFileSync(path.join(dir, 'bindings.json'), JSON.stringify(bs));
  const pending = core.selfBindStatus(USER, DEV_A);
  t('P0-01 绑定确认中不得标成可控', pending.binding_state === 'PENDING' && pending.controllable === false);
  // 只有绑定、没有完成自助链接。
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-nobind-'));
  const core2 = makeCore(dir2);
  let genErr = null;
  try { core2.generateKey(USER, { device_scope: DEV_A }); } catch (e) { genErr = e && e.code; }
  t('P0-01 未绑定不得生成 Key', genErr === 'QFR_MUSE_NOT_AUTHORIZED' || genErr === 'QFR_DEVICE_SCOPE_REQUIRED');
  core2.grantMuse(USER, 'owner');
  genErr = null;
  try { core2.generateKey(USER, { device_scope: DEV_A }); } catch (e) { genErr = e && e.code; }
  t('P0-01 未完成绑定不得生成 Key', genErr === 'QFR_SCOPE_DENIED' || genErr === 'QFR_DEVICE_SCOPE_REQUIRED');
  core2.recordBinding(DEV_A, USER, 'login');
  const bs2 = JSON.parse(fs.readFileSync(path.join(dir2, 'bindings.json'), 'utf8'));
  bs2.bindings[bare(DEV_A)].state = 'PENDING';
  fs.writeFileSync(path.join(dir2, 'bindings.json'), JSON.stringify(bs2));
  genErr = null;
  try { core2.generateKey(USER, { device_scope: DEV_A }); } catch (e) { genErr = e && e.code; }
  t('P0-01 绑定确认中不得生成 Key', genErr === 'QFR_LEA_BINDING_PENDING');
  const none = core2.selfBindStatus(USER, DEV_A);
  t('P0-01 只有未确认绑定、没有 Key 时不可控', none.status !== 'active' && none.controllable === false);
}

// ---------- 3. 页面声称可控的纯函数：助手未就绪、身份未确认都不可控 ----------
{
  const webappDir = path.join(__dirname, '..', '..', '..', 'webapp');
  const appFile = JSON.parse(fs.readFileSync(path.join(webappDir, 'ASSETS.json'), 'utf8')).files['app.js'];
  const app = fs.readFileSync(path.join(webappDir, appFile), 'utf8');
  const start = app.indexOf('function leaControlClaim(');
  t('P0-01 页面存在可控判定函数', start > 0);
  const open = app.indexOf('{', start);
  let depth = 0, end = -1;
  for (let i = open; i < app.length; i++) {
    if (app[i] === '{') depth++;
    else if (app[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  const sandbox = {};
  vm.runInNewContext(app.slice(start, end) + '\nthis.leaControlClaim = leaControlClaim;', sandbox);
  const ready = { status: 'active', binding_state: 'ACTIVE', controllable: true };
  const agent = { ok: true };
  const okClaim = sandbox.leaControlClaim(ready, agent);
  t('P0-01 绑定、身份、助手都就绪才可声称可控', okClaim.claimControl === true && okClaim.phase === 'controllable');
  const noAgent = sandbox.leaControlClaim(ready, { ok: false });
  t('P0-01 助手未运行不得声称可控', noAgent.claimControl === false && noAgent.phase === 'agent-not-ready');
  t('P0-01 未做助手探活不得声称可控', sandbox.leaControlClaim(ready, null).claimControl === false);
  t('P0-01 绑定确认中不得声称可控', sandbox.leaControlClaim(
    { status: 'active', binding_state: 'PENDING', controllable: true }, agent).phase === 'binding-unconfirmed');
  t('P0-01 服务端未给出可控标志时不得声称可控', sandbox.leaControlClaim(
    { status: 'active', binding_state: 'ACTIVE' }, agent).claimControl === false);
  t('P0-01 服务端明确不可控时不得声称可控', sandbox.leaControlClaim(
    { status: 'active', binding_state: 'ACTIVE', controllable: false }, agent).phase === 'not-controllable');
  t('P0-01 已吊销不得声称可控', sandbox.leaControlClaim(
    { status: 'revoked', binding_state: 'ACTIVE', controllable: true }, agent).claimControl === false);
  t('P0-01 状态账号与当前会话不一致不得声称可控', sandbox.leaControlClaim(
    Object.assign({ account_id: 'fixture-user' }, ready), agent, 'fixture-other').phase === 'identity-mismatch'
    && sandbox.leaControlClaim(Object.assign({ account_id: 'fixture-user' }, ready), agent, 'fixture-other').claimControl === false);
  t('P0-01 身份未确认不得声称可控', sandbox.leaControlClaim(
    Object.assign({}, ready, { identity_confirmed: false, account_id: 'fixture-user' }), agent, 'fixture-user').claimControl === false);
  t('P0-01 页面把可控标记写进渲染属性',
    app.includes('data-claim-control="${claim.claimControl ? \'true\' : \'false\'}"')
    && app.includes('data-lea-phase=')
    && app.indexOf('function leaControlClaim(') < app.indexOf('data-claim-control='));
}
function deregisterLinked(core, dk, account, device) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = 'dereg' + crypto.randomBytes(8).toString('hex');
  const sig = signBytes(core, dk.priv, core.deregisterSigningBytes({
    account_id: account, device_id: bare(device), nonce, timestamp: ts,
  }));
  return core.deregisterDevice({
    account_id: account, device_id: device, nonce, timestamp: ts, signature: sig,
  });
}
// ---------- 3b. 换账号、解绑再登记、授权撤销、停控：不得留错身份或旧可控 ----------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-switch-'));
  const core = makeCore(dir);
  const linked = linkA(core, 'nonce-switch-001', 'TEST-A');
  const key = core.findKeyById(linked.done.record.key_id);
  core.recordBinding(DEV_A, 'fixture-user-b', 'login');
  const switched = core.getBinding(DEV_A);
  const oldStatus = core.selfBindStatus(USER, DEV_A);
  const newStatus = core.selfBindStatus('fixture-user-b', DEV_A);
  const oldAdmit = core.admit({ key, deviceId: DEV_A, command: 'ui.click' });
  t('P0-01 换账号不保留上一份设备公钥', switched.account_id === 'fixture-user-b' && !switched.device_pubkey);
  t('P0-01 换账号后原账号准入失败且不可控', oldAdmit.ok === false && oldStatus.controllable === false && oldStatus.status !== 'active');
  t('P0-01 新账号没有继承已确认身份', newStatus.identity_confirmed === false && newStatus.controllable === false);
}
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-dereg-'));
  const core = makeCore(dir);
  const linked = linkA(core, 'nonce-dereg-0001', 'TEST-A');
  const key = core.findKeyById(linked.done.record.key_id);
  const beforeEpoch = core.getBinding(DEV_A).binding_epoch;
  const gone = deregisterLinked(core, linked.dk, USER, DEV_A);
  t('P0-01 解绑删除绑定', gone.ok === true && core.getBinding(DEV_A) === null);
  core.recordBinding(DEV_A, USER, 'login');
  const again = core.getBinding(DEV_A);
  const adm = core.admit({ key, deviceId: DEV_A, command: 'ui.click' });
  const st = core.selfBindStatus(USER, DEV_A);
  t('P0-01 解绑后再登记不复活旧代次', again.binding_epoch > beforeEpoch && !again.device_pubkey);
  t('P0-01 解绑后再登记旧 Key 准入失败且不可控', adm.ok === false && adm.code === 'QFR_BINDING_CHANGED' && st.controllable === false);
}
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-grant-'));
  const core = makeCore(dir);
  const linked = linkA(core, 'nonce-grant-0001', 'TEST-A');
  const key = core.findKeyById(linked.done.record.key_id);
  core.revokeGrant(USER, 'owner');
  const adm = core.admit({ key, deviceId: DEV_A, command: 'ui.click' });
  const st = core.selfBindStatus(USER, DEV_A);
  t('P0-01 授权撤销后准入失败', adm.ok === false && adm.code === 'QFR_GRANT_REVOKED');
  t('P0-01 授权撤销后不得再标可控', st.status === 'active' && st.controllable === false && st.identity_confirmed === true);
}
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-stop-'));
  const core = makeCore(dir);
  const linked = linkA(core, 'nonce-stop-00001', 'TEST-A');
  const key = core.findKeyById(linked.done.record.key_id);
  core.recordEmergencyStop({ accountId: USER, deviceId: DEV_A, stopEventId: 'estop-fixture-1', stopSeq: 1 });
  const adm = core.admit({ key, deviceId: DEV_A, command: 'ui.click' });
  const st = core.selfBindStatus(USER, DEV_A);
  t('P0-01 紧急停控后准入失败', adm.ok === false && adm.code === 'QFR_LEA_EMERGENCY_STOPPED');
  t('P0-01 紧急停控后不得再标可控', st.controllable === false);
}

// ---------- 4. 执行链：失败不成功、未知不重发、越权与吊销不下发 ----------
function routesFor(core, channel) {
  const sent = [];
  const routes = createLeaRoutes(core, channel, {
    sendJson: (res, code, obj) => { sent.push({ code, obj }); },
    readJsonBody: async (req) => req._body || {},
    log: () => {},
    verifyPassword: async () => true,
    resolveConsoleAuth: async () => ({ user: USER, siteadmin: 0 }),
    isSiteAdmin: () => false,
    listVisibleDeviceIds: async () => [DEV_A, DEV_B],
  });
  async function call(method, url, headers, body) {
    sent.length = 0;
    const req = { method, url, headers: headers || {}, _body: body || {}, socket: { remoteAddress: '127.0.0.1' } };
    await routes.handle(req, {});
    return sent.length ? sent[sent.length - 1] : null;
  }
  return { call };
}
function headers(plain, idem) {
  return {
    authorization: 'Bearer ' + plain,
    'x-qfr-timestamp': String(Math.floor(Date.now() / 1000)),
    'x-qfr-nonce': 'n-' + crypto.randomBytes(6).toString('hex'),
    'x-qfr-request-id': 'req-' + crypto.randomBytes(6).toString('hex'),
    'idempotency-key': idem,
  };
}
function scriptedChannel(onCommand, online) {
  const calls = [];
  return {
    calls,
    async runCommand(nodeId, cmd) {
      calls.push({ nodeId, cmd });
      const env = envelopeOf(cmd);
      if (env && env.command === 'sys.handshake') {
        return JSON.stringify({ ok: true, code: 'done', request_id: env.request_id });
      }
      return onCommand(env, cmd);
    },
    async nodeOnline() { return online; },
    async listNodes() { return []; },
  };
}

(async () => {
  // 离线：503，不建成功任务，不下发。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-off-'));
    const core = makeCore(dir);
    core.grantMuse(USER, 'owner');
    core.recordBinding(DEV_A, USER, 'login');
    const gen = core.generateKey(USER, { device_scope: DEV_A });
    const ch = scriptedChannel(() => 'ok', false);
    const { call } = routesFor(core, ch);
    const r = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-offline-1'),
      { device_id: DEV_A, command: 'ui.click', params: { target: 'fixture' } });
    const jobs = core._test.loadJobs().jobs || {};
    t('P0-05 助手离线返回 503 且不谎称已执行', r && r.code === 503 && r.obj.ok === false && r.obj.code === 'QFR_LEA_NOT_INSTALLED');
    t('P0-02 离线请求不下发、不留下成功任务', ch.calls.length === 0 && !Object.values(jobs).some((j) => j && j.status === 'SUCCEEDED'));
  }
  // 通道未知：同样 503，不建会话成功态。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-null-'));
    const core = makeCore(dir);
    core.grantMuse(USER, 'owner');
    core.recordBinding(DEV_A, USER, 'login');
    const gen = core.generateKey(USER, { device_scope: DEV_A });
    const ch = scriptedChannel(() => 'ok', null);
    const { call } = routesFor(core, ch);
    const r = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-null-1'),
      { device_id: DEV_A, command: 'ui.click', params: {} });
    t('P0-05 通道不可达返回 503 且不下发', r && r.code === 503 && r.obj.ok === false && ch.calls.length === 0);
  }
  // 只有 ACK：202 UNKNOWN，不把点击当成已生效，同键不再下发。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-ack-'));
    const core = makeCore(dir);
    core.grantMuse(USER, 'owner');
    core.recordBinding(DEV_A, USER, 'login');
    const gen = core.generateKey(USER, { device_scope: DEV_A });
    const ch = scriptedChannel((env) => {
      if (env && env.command === 'ui.click') {
        return JSON.stringify({ ok: true, code: 'QFR_LEA_ACCEPTED', request_id: env.request_id });
      }
      return 'ok';
    }, true);
    const { call } = routesFor(core, ch);
    const idem = 'idem-ack-0001';
    const r = await call('POST', '/api/lea/v1/execute', headers(gen.key, idem),
      { device_id: DEV_A, command: 'ui.click', params: { target: 'fixture' } });
    const clicks = clickCount(ch.calls);
    const ackJobs = Object.values(core._test.loadJobs().jobs || {});
    t('P0-03 只有 ACK 时返回 202 且结果未知', r && r.code === 202 && r.obj.ok === false && r.obj.status === 'UNKNOWN' && r.obj.code === 'QFR_LEA_EXECUTION_UNKNOWN' && !r.obj.result
      && ackJobs.some((j) => j && j.status === 'UNKNOWN' && j.command === 'ui.click'));
    t('P0-05 未知结果不自动再发点击', clicks === 1);
    const again = await call('POST', '/api/lea/v1/execute', headers(gen.key, idem),
      { device_id: DEV_A, command: 'ui.click', params: { target: 'fixture' } });
    t('P0-05 同一未知点击的同键重提被拒绝且不再下发', again && again.code === 409 && clickCount(ch.calls) === 1);
  }
  // 回包无法解析：结果未知，普通点击也不再发第二次。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-bad-'));
    const core = makeCore(dir);
    core.grantMuse(USER, 'owner');
    core.recordBinding(DEV_A, USER, 'login');
    const gen = core.generateKey(USER, { device_scope: DEV_A });
    const ch = scriptedChannel((env) => {
      if (env && env.command === 'ui.click') return 'Microsoft Windows\r\nC:\\>exit\r\n';
      return 'ok';
    }, true);
    const { call } = routesFor(core, ch);
    const r = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-bad-0001'),
      { device_id: DEV_A, command: 'ui.click', params: { target: 'fixture' } });
    t('P0-05 无法确认执行结果时不返回成功', r && r.obj.ok === false && r.code !== 200);
    t('P0-05 无法确认的点击只下发一次', clickCount(ch.calls) === 1);
  }
  // 下发超时：不把超时当成已执行，不重发。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-to-'));
    const core = makeCore(dir);
    core.grantMuse(USER, 'owner');
    core.recordBinding(DEV_A, USER, 'login');
    const gen = core.generateKey(USER, { device_scope: DEV_A });
    const ch = scriptedChannel((env) => {
      if (env && env.command === 'ui.click') throw new Error('svc-timeout');
      return 'ok';
    }, true);
    const { call } = routesFor(core, ch);
    const r = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-timeout-1'),
      { device_id: DEV_A, command: 'ui.click', params: {} });
    const toJobs = Object.values(core._test.loadJobs().jobs || {});
    t('P0-05 下发超时返回未知且不重发', r && r.code === 202 && r.obj.ok === false && r.obj.code === 'QFR_LEA_DISPATCH_TIMEOUT' && clickCount(ch.calls) === 1
      && toJobs.some((j) => j && j.status === 'DISPATCH_TIMEOUT'));
  }
  // 点击真正到达替身：替身记录目标与文本，响应里带本次结果，不是旧帧。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-land-'));
    const core = makeCore(dir);
    core.grantMuse(USER, 'owner');
    core.recordBinding(DEV_A, USER, 'login');
    core.recordBinding(DEV_B, USER, 'login');
    const gen = core.generateKey(USER, { device_scope: DEV_A });
    const seen = [];
    const ch = scriptedChannel((env) => {
      if (!env) return 'ok';
      seen.push({ command: env.command, device: env.device_id, params: env.params });
      if (env.command === 'ui.click' || env.command === 'ui.input') {
        return JSON.stringify({
          ok: true, code: 'done', request_id: env.request_id,
          result: { confirmed: true, command: env.command, text: env.params && env.params.text || null },
        });
      }
      if (env.command === 'ui.snapshot') {
        return JSON.stringify({
          ok: true, code: 'done', request_id: env.request_id,
          result: { snapshot_id: 'snap-' + env.request_id, bytes: 3 },
        });
      }
      return JSON.stringify({ ok: true, code: 'done', request_id: env.request_id });
    }, true);
    const { call } = routesFor(core, ch);
    const click = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-land-click'),
      { device_id: DEV_A, command: 'ui.click', params: { target: 'fixture-window' } });
    const typed = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-land-text'),
      { device_id: DEV_A, command: 'ui.input', params: { target: 'fixture-window', text: 'run-only-text' } });
    const snap = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-land-snap'),
      { device_id: DEV_A, command: 'ui.snapshot', params: { mode: 'file' } });
    const clickLanded = seen.find((s) => s.command === 'ui.click');
    const textLanded = seen.find((s) => s.command === 'ui.input');
    t('P0-03 点击下发到测试机 A 且响应不是仅凭 ACK',
      click && click.code === 200 && click.obj.ok === true && click.obj.result && click.obj.result.code === 'done'
      && clickLanded && bare(clickLanded.device) === bare(DEV_A));
    t('P0-03 文本下发到测试机 A 且替身看到本次文本',
      typed && typed.code === 200 && textLanded && textLanded.params && textLanded.params.text === 'run-only-text'
      && typed.obj.result && typed.obj.result.result && typed.obj.result.result.text === 'run-only-text');
    t('P0-03 新快照带本次 request，不是旧帧标志',
      snap && snap.code === 200 && snap.obj.result && snap.obj.result.result
      && snap.obj.result.result.snapshot_id === 'snap-' + snap.obj.result.request_id);
    const other = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-land-b'),
      { device_id: DEV_B, command: 'ui.click', params: { target: 'fixture-window' } });
    t('P0-04 未授权设备 B 被拒绝且替身没有收到', other && other.code === 403 && other.obj.ok === false
      && !seen.some((s) => s.command === 'ui.click' && bare(s.device) === bare(DEV_B)));
    core.revokeKey(gen.record.key_id, USER, 'user-revoke');
    const before = ch.calls.length;
    const revoked = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-land-revoked'),
      { device_id: DEV_A, command: 'ui.input', params: { text: 'after-revoke' } });
    t('P0-04 吊销后下一次动作失效且不再下发', revoked && revoked.code === 401 && revoked.obj.ok === false && ch.calls.length === before);
  }
  // 代次前进后的下一次动作：路由拒绝，通道零调用。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-next-'));
    const core = makeCore(dir);
    const linked = linkA(core, 'nonce-next-0001', 'TEST-A');
    const epoch = core.getBinding(DEV_A).binding_epoch;
    core.recordBinding(DEV_A, USER, 'login', { bindingEpoch: epoch + 2 });
    const ch = scriptedChannel(() => JSON.stringify({ ok: true, code: 'done' }), true);
    const { call } = routesFor(core, ch);
    const r = await call('POST', '/api/lea/v1/execute', headers(linked.done.key, 'idem-next-0001'),
      { device_id: DEV_A, command: 'ui.click', params: {} });
    t('P0-04 绑定代次变化后新动作失效且不下发', r && r.code === 409 && r.obj.code === 'QFR_BINDING_CHANGED' && ch.calls.length === 0);
  }
  // 回执只有 ok、或 request_id 属于别的请求：不记成功，不第二次下发。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-partial-'));
    const core = makeCore(dir);
    core.grantMuse(USER, 'owner');
    core.recordBinding(DEV_A, USER, 'login');
    const gen = core.generateKey(USER, { device_scope: DEV_A });
    const ch = scriptedChannel((env) => {
      if (env && env.command === 'ui.click') return JSON.stringify({ ok: true });
      return 'ok';
    }, true);
    const { call } = routesFor(core, ch);
    const r = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-partial-01'),
      { device_id: DEV_A, command: 'ui.click', params: { target: 'fixture' } });
    const jobs = Object.values(core._test.loadJobs().jobs || {});
    t('P0-02 不完整回执不返回成功', r && r.code === 202 && r.obj.ok === false && r.obj.status === 'UNKNOWN'
      && jobs.some((j) => j && j.status === 'UNKNOWN') && !jobs.some((j) => j && j.status === 'SUCCEEDED'));
    t('P0-02 不完整回执的点击只下发一次', clickCount(ch.calls) === 1);
  }
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-foreign-'));
    const core = makeCore(dir);
    core.grantMuse(USER, 'owner');
    core.recordBinding(DEV_A, USER, 'login');
    const gen = core.generateKey(USER, { device_scope: DEV_A });
    const ch = scriptedChannel((env) => {
      if (env && env.command === 'ui.click') {
        return JSON.stringify({ ok: true, code: 'done', request_id: 'other-session-req', result: { confirmed: true } });
      }
      return 'ok';
    }, true);
    const { call } = routesFor(core, ch);
    const r = await call('POST', '/api/lea/v1/execute', headers(gen.key, 'idem-foreign-01'),
      { device_id: DEV_A, command: 'ui.click', params: { target: 'fixture' } });
    const jobs = Object.values(core._test.loadJobs().jobs || {});
    t('P0-02 其他请求的回执不得把本次记成成功', r && r.obj.ok === false && r.obj.status === 'UNKNOWN'
      && jobs.every((j) => !j || j.status !== 'SUCCEEDED') && clickCount(ch.calls) === 1);
  }
  // 同一幂等键换到另一台设备：不得回放第一台的成功，也不得对第二台再执行。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-devswap-'));
    const core = makeCore(dir);
    core.grantMuse(USER, 'owner');
    core.recordBinding(DEV_A, USER, 'login');
    core.recordBinding(DEV_B, USER, 'login');
    const gen = core.generateKey(USER, { device_scope: DEV_A });
    const ch = scriptedChannel((env) => {
      if (!env) return 'ok';
      if (env.command === 'ui.click') {
        return JSON.stringify({ ok: true, code: 'done', request_id: env.request_id, result: { confirmed: true, command: 'ui.click' } });
      }
      return JSON.stringify({ ok: true, code: 'done', request_id: env.request_id });
    }, true);
    const { call } = routesFor(core, ch);
    const idem = 'idem-devswap-1';
    const first = await call('POST', '/api/lea/v1/execute', headers(gen.key, idem),
      { device_id: DEV_A, command: 'ui.click', params: { target: 'fixture' } });
    const clicksAfter = clickCount(ch.calls);
    const second = await call('POST', '/api/lea/v1/execute', headers(gen.key, idem),
      { device_id: DEV_B, command: 'ui.click', params: { target: 'fixture' } });
    t('P0-02 换设备后不回放旧成功且不再下发', first && first.code === 200 && first.obj.ok === true
      && second && second.code === 409 && second.obj.code === 'QFR_LEA_IDEMPOTENT_MISMATCH' && second.obj.ok !== true
      && clickCount(ch.calls) === clicksAfter);
  }
  // 取消先落地，完成回执后到：任务保持取消，界面不得显示成功。
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lea-xai-cancel-'));
    const core = makeCore(dir);
    core.grantMuse(USER, 'owner');
    core.recordBinding(DEV_A, USER, 'login');
    const gen = core.generateKey(USER, { device_scope: DEV_A });
    let release = null;
    const gate = new Promise((resolve) => { release = resolve; });
    const ch = scriptedChannel(async (env) => {
      if (env && env.command === 'ui.click') {
        await gate;
        return JSON.stringify({ ok: true, code: 'done', request_id: env.request_id, result: { confirmed: true } });
      }
      return JSON.stringify({ ok: true, code: 'done', request_id: env && env.request_id });
    }, true);
    const execApi = routesFor(core, ch);
    const cancelApi = routesFor(core, ch);
    const idem = 'idem-cancel-0001';
    const pending = execApi.call('POST', '/api/lea/v1/execute', headers(gen.key, idem),
      { device_id: DEV_A, command: 'ui.click', params: { target: 'fixture' } });
    for (let i = 0; i < 100 && clickCount(ch.calls) < 1; i++) await new Promise((r) => setTimeout(r, 5));
    const job = Object.values(core._test.loadJobs().jobs || {}).find((j) => j && j.command === 'ui.click');
    const cancelled = await cancelApi.call('POST', '/api/lea/v1/jobs/' + job.job_id + '/cancel', headers(gen.key, 'idem-cancel-do'), {});
    release();
    const finished = await pending;
    const finalJob = core.getJob(job.job_id);
    t('P0-02 取消请求本身成功', cancelled && cancelled.obj && cancelled.obj.status === 'CANCELLED');
    t('P0-02 迟到完成不把已取消改成成功', finalJob && finalJob.status === 'CANCELLED'
      && finished && finished.obj.ok === false && finished.obj.status === 'CANCELLED');
    t('P0-02 取消与完成交错时点击只下发一次', clickCount(ch.calls) === 1);
  }

  console.log(pass + ' passed, ' + fail + ' failed');
  if (fail) {
    console.log('failed: ' + failures.join(' | '));
    process.exit(1);
  }
})().catch((e) => { console.error('测试崩溃：', e); process.exit(2); });
