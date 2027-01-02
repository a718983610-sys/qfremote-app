'use strict';
// Protocol witness beside APK UI chain: register A/B/C, create one real
// device through the authorization chain (A creates an MC device group,
// downloads and runs the agent so a real node becomes visible to A only,
// then A's authenticated console session calls the LEA rebind route,
// which checks node visibility + existence + not-bound-to-other before
// recordBinding writes the ledger with trigger 'manual-rebind'), then prove at
// protocol level with the same isolated stack the APK talks to:
//   A native directory = exactly the preset device (positive ownership)
//   B native directory = 0; B revalidate A's device = 403
//   B LEA rebind grab = 403; B self-bind/issue grab = 403
//   A directory still = 1 after B's grab attempts
// plus the original C chain: shim login/logout old-cookie 401, native
// login + directory via TLS, http directory 403, old ticket 401.
// Evidence is desensitized: accounts are A/B/C labels + username sha256,
// device ids are hashed/truncated, no passwords/tickets/cookies.
const https = require('https'), http = require('http'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const S = process.env.GATE1CI_STACK, EV = path.join(process.env.GITHUB_WORKSPACE, 'gate1-evidence');
const acct = JSON.parse(fs.readFileSync(path.join(S, 'accounts.json'), 'utf8'));
const { A, B, C } = acct;
let presetDeviceId = acct.preset.deviceId;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const labelOf = u => u === A ? 'A' : u === B ? 'B' : 'C';
let expectedQfd = 'qfd_' + sha('qfr.device/1\ngate1ci-isolated\n' + presetDeviceId).slice(0, 32);
const truncId = id => id ? id.slice(0, 12) + '…' + id.slice(-4) : null;
const log = [];
function rec(step, status, detail) { const r = { at: new Date().toISOString(), step, status, detail }; log.push(r); console.log(JSON.stringify(r)); }
function req(o, body) {
  return new Promise((resolve, reject) => {
    const lib = o.proto === 'https' ? https : http;
    const r = lib.request({ hostname: '127.0.0.1', port: o.port, path: o.path, method: o.method || 'GET', headers: o.headers || {}, rejectUnauthorized: false, servername: o.servername, timeout: 20000 }, res => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => { const buf = Buffer.concat(c); resolve({ status: res.statusCode, headers: res.headers, buf, body: buf.toString('utf8') }); });
    });
    r.on('timeout', () => r.destroy(new Error('timeout'))); r.on('error', reject);
    if (body) r.write(body); r.end();
  });
}
async function register(u) {
  const body = JSON.stringify({ username: u.user, password: u.pass, password2: u.pass });
  const r = await req({ proto: 'https', port: 18445, path: '/api/register', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'CF-Connecting-IP': u.ip, Cookie: 'qfr_did=' + u.did } }, body);
  let j = {}; try { j = JSON.parse(r.body); } catch {}
  rec('register ' + labelOf(u), r.status, { ok: j.ok, code: j.code || null, userSha256: sha(u.user) }); return r.status;
}
async function shimLogin(u) {
  const body = new URLSearchParams({ username: u.user, password: u.pass, qfrememberdevice: '1' }).toString();
  const r = await req({ port: 18450, path: '/qf-login', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, body);
  const cookies = (r.headers['set-cookie'] || []).map(c => c.split(';')[0]);
  rec('shim-login ' + labelOf(u), r.status, { cookieNames: cookies.map(c => c.split('=')[0]) });
  return cookies.join('; ');
}
async function me(cookie, label) {
  const r = await req({ port: 8448, path: '/license/api/me', headers: { Cookie: cookie } });
  let j = {}; try { j = JSON.parse(r.body); } catch {}
  const who = j.username || j.user || null;
  rec('ext-me ' + label, r.status, { ok: j.ok, userSha256: who ? sha(who) : null, code: j.code || null }); return r.status;
}
async function nativeLogin(u) {
  const kp = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const proofKey = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const body = JSON.stringify({ username: u.user, password: u.pass, application: 'android', proofKey });
  const r = await req({ proto: 'https', port: 18446, servername: 'app.qfremote.top', path: '/license/api/qfcore/native-login/v1', method: 'POST', headers: { Host: 'app.qfremote.top', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, body);
  let j = {}; try { j = JSON.parse(r.body); } catch {}
  rec('native-tls443-login ' + labelOf(u), r.status, { ok: j.ok, code: j.code || null, ticketSha256: j.compactTicket ? sha(j.compactTicket) : null });
  return { j, kp };
}
async function nativeCall(sess, actionObj, label, proto, port) {
  const body = Buffer.from(JSON.stringify(actionObj));
  const nonce = crypto.randomBytes(32).toString('hex'), stamp = Math.floor(Date.now() / 1000);
  const input = Buffer.from(['qfr.native-request/1', 'https://app.qfremote.top', '/license/api/qfcore/native/v1', 'POST', sha(sess.j.compactTicket), sha(body), nonce, String(stamp), ''].join('\n'));
  const sig = crypto.sign('sha256', input, { key: sess.kp.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const r = await req({ proto: proto || 'https', port: port || 18446, servername: 'app.qfremote.top', path: '/license/api/qfcore/native/v1', method: 'POST', headers: { Host: 'app.qfremote.top', 'Content-Type': 'application/json', 'Content-Length': body.length, Authorization: 'QFRNative1 ' + sess.j.compactTicket, 'x-qfr-native-proof': 'v1.' + nonce + '.' + stamp + '.' + sig } }, body);
  let j = {}; try { j = JSON.parse(r.body); } catch {}
  rec('native-' + actionObj.action + ' ' + label, r.status, {
    ok: j.ok, code: j.code || null, revoked: j.revoked ?? null,
    devices: Array.isArray(j.devices) ? j.devices.length : null,
    deviceIdsTrunc: Array.isArray(j.devices) ? j.devices.map(d => truncId(d.id)) : null,
    deviceNames: Array.isArray(j.devices) ? j.devices.map(d => d.name) : null,
  });
  return { status: r.status, j };
}
async function leaPost(cookie, pathname, obj, label) {
  const body = JSON.stringify(obj);
  const r = await req({ port: 8448, path: pathname, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Cookie: cookie } }, body);
  let j = {}; try { j = JSON.parse(r.body); } catch {}
  rec(label, r.status, { ok: j.ok, code: j.code || j.error || null });
  return { status: r.status, j };
}

// --- Real authorization chain helpers (2027-01-02 authz-original) ---
// MC control channel as account A (x-meshauth), same as gate3 walk.
function mcWs(u) {
  const WebSocket = require(path.join(S, 'mc/node_modules/ws'));
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(u.user).toString('base64') + ',' + Buffer.from(u.pass).toString('base64');
    const ws = new WebSocket('wss://127.0.0.1:18443/control.ashx',
      { rejectUnauthorized: false, headers: { 'x-meshauth': auth } });
    const waiters = [];
    ws.on('message', d => { let m; try { m = JSON.parse(d); } catch { return; }
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i].pred(m)) { waiters[i].res(m); waiters.splice(i, 1); } } });
    ws.on('error', reject);
    ws.on('open', () => resolve({ ws, call: (obj, pred, ms) => new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('mc timeout ' + obj.action)), ms || 15000);
      waiters.push({ pred, res: m => { clearTimeout(t); res(m); } });
      ws.send(JSON.stringify(obj)); }) }));
  });
}
const bareId = id => String(id || '').replace(/^node\/\//, '');
async function authorizeDeviceForA() {
  // 1) A creates its own MC device group (authorization source: A).
  const mc = await mcWs(A);
  rec('authz-mc-control-ws A', 200, { account: 'A', userSha256: sha(A.user) });
  const cm = await mc.call({ action: 'createmesh', meshname: 'gate1-authz-' + Date.now().toString(36), meshtype: 2, desc: '' },
    m => m.action === 'createmesh' || m.action === 'meshes');
  const meshid = cm.meshid || (cm.meshes && Object.keys(cm.meshes)[0]);
  rec('authz-mc-createmesh A', meshid ? 200 : 0,
    { meshIdSha256: meshid ? sha(String(meshid)) : null, owner: 'A' });
  if (!meshid) throw new Error('createmesh failed');
  // 2) Grant the LEA service account visibility of the group so the
  //    rebind route's existence check (svc channel listNodes) can pass;
  //    B gets nothing.
  try {
    const r = await mc.call({ action: 'addmeshuser', meshid, username: 'user//gate1svc', userid: 'user//gate1svc', meshadmin: 4294967295 },
      m => m.action === 'addmeshuser' || m.action === 'meshes' || m.action === 'meshchange', 8000);
    rec('authz-mc-addmeshuser svc', 200, { action: r.action, grantee: 'svc' });
  } catch (e) { rec('authz-mc-addmeshuser svc', 0, { err: String(e.message) }); }
  // 3) Download the real agent + settings for A's group and run it; the
  //    node that connects is the device whose ownership is authorized.
  const meshHex = String(meshid).replace(/^mesh\/\//, '');
  const auth = Buffer.from(A.user).toString('base64') + ',' + Buffer.from(A.pass).toString('base64');
  const ag = await req({ proto: 'https', port: 18443,
    path: '/meshagents?id=6&meshid=' + encodeURIComponent(meshHex) + '&installflags=0',
    headers: { 'x-meshauth': auth } });
  rec('authz-mc-agent-download A', ag.status,
    { bytes: ag.buf ? ag.buf.length : 0, agentSha256: ag.buf ? sha(ag.buf) : null });
  if (ag.status !== 200 || !ag.buf || ag.buf.length < 100000) throw new Error('agent download failed');
  const agentPath = path.join(S, 'meshagent-authz');
  fs.writeFileSync(agentPath, ag.buf, { mode: 0o755 });
  const msh = await req({ proto: 'https', port: 18443,
    path: '/meshagents?id=' + encodeURIComponent(meshHex), headers: { 'x-meshauth': auth } });
  rec('authz-mc-msh-download A', msh.status, { bytes: msh.buf ? msh.buf.length : 0, hasServer: /MeshServer/.test(msh.body) });
  if (msh.status !== 200 || !/MeshServer/.test(msh.body)) throw new Error('msh download failed');
  fs.writeFileSync(path.join(S, 'meshagent-authz.msh'), msh.buf);
  const { spawn } = require('child_process');
  const agent = spawn(agentPath, ['-connect'], { cwd: S, detached: true,
    stdio: ['ignore', fs.openSync(path.join(EV, 'authz-agent.log'), 'a'), fs.openSync(path.join(EV, 'authz-agent.log'), 'a')] });
  agent.unref();
  fs.writeFileSync(path.join(S, 'authz-agent.pid'), String(agent.pid));
  rec('authz-agent-started', 200, { pid: agent.pid });
  // 4) Wait until A (and only A) sees the connected node.
  let nodeId = null;
  for (let i = 0; i < 45 && !nodeId; i++) {
    try {
      const nm = await mc.call({ action: 'nodes' }, m => m.action === 'nodes', 8000);
      const flat = [];
      for (const mid of Object.keys(nm.nodes || {}))
        for (const n of nm.nodes[mid]) flat.push({ ...n, _meshid: mid });
      const mine = flat.filter(n => String(n._meshid) === String(meshid));
      if (mine.length) nodeId = bareId(mine[0]._id);
    } catch (e) { /* retry */ }
    if (!nodeId) await new Promise(r => setTimeout(r, 2000));
  }
  rec('authz-node-visible-to-A', nodeId ? 200 : 0,
    { deviceIdSha256: nodeId ? sha(nodeId) : null,
      deviceIdTrunc: nodeId ? nodeId.slice(0, 8) + '…' + nodeId.slice(-4) : null });
  if (!nodeId) throw new Error('agent node never became visible to A');
  mc.ws.close();
  return { meshid: String(meshid), nodeId };
}

(async () => {
  let fail = 0; const expect = (name, got, want) => { if (got !== want) { fail = 1; rec('EXPECT-FAIL ' + name, got, { want }); } };
  expect('registerA', await register(A), 200);
  expect('registerB', await register(B), 200);
  expect('registerC', await register(C), 200);
  // Authorization original (2027-01-02): NO direct ledger write. The
  // device is created through the real chain and bound by A's own
  // authenticated rebind call; the ledger write happens inside the
  // route after visibility/existence/ownership checks (trigger
  // 'manual-rebind', audited as lea-rebind). Desensitized original is
  // written to authz-original.json.
  const authz = await authorizeDeviceForA();
  presetDeviceId = authz.nodeId;
  expectedQfd = 'qfd_' + sha('qfr.device/1\ngate1ci-isolated\n' + presetDeviceId).slice(0, 32);
  acct.preset = { deviceId: presetDeviceId, meshId: authz.meshid };
  fs.writeFileSync(path.join(S, 'accounts.json'), JSON.stringify(acct), { mode: 0o600 });
  const cookieA = await shimLogin(A);
  expect('authzMeA', await me(cookieA, 'A authz-session'), 200);
  const bind = await leaPost(cookieA,
    '/api/lea/v1/devices/' + encodeURIComponent(presetDeviceId) + '/rebind',
    { account_id: A.user }, 'authz-a-rebind-own-device');
  expect('authzRebindStatus', bind.status, 200);
  expect('authzRebindOk', bind.j && bind.j.ok === true ? 1 : 0, 1);
  const { createLeaCore } = require(path.join(process.env.GITHUB_WORKSPACE, 'server/ext/lea/lea-core.js'));
  const lea = createLeaCore({ dir: path.join(S, 'lea'), signingKeyFile: path.join(S, 'lea-signing-key.b64'), log: () => {} });
  const binding = lea.getBinding(presetDeviceId);
  rec('authz-ledger-binding', binding && binding.account_id === A.user ? 200 : 0, {
    deviceIdSha256: sha(presetDeviceId),
    owner: binding && binding.account_id === A.user ? 'A' : 'other',
    ownerUserSha256: binding ? sha(binding.account_id) : null,
    bindingEpoch: binding ? binding.binding_epoch : null,
    state: binding ? binding.state : null,
    trigger: binding ? binding.trigger : null,
    devicesForA: lea.devicesForAccount(A.user).length,
    devicesForB: lea.devicesForAccount(B.user).length,
  });
  expect('authzBindingOwnerA', binding && binding.account_id === A.user ? 1 : 0, 1);
  expect('authzBindingTrigger', binding && binding.trigger === 'manual-rebind' ? 1 : 0, 1);
  expect('presetDevicesForA', lea.devicesForAccount(A.user).length, 1);
  expect('presetDevicesForB', lea.devicesForAccount(B.user).length, 0);
  // Independent audit original: the lea-rebind audit line the route's
  // ledger write emitted (desensitized: labels + hashes only).
  let auditLine = null;
  for (const f of fs.readdirSync(path.join(S, 'lea')).filter(x => /^audit-.*\.jsonl$/.test(x))) {
    for (const line of fs.readFileSync(path.join(S, 'lea', f), 'utf8').split('\n').filter(Boolean)) {
      try { const j = JSON.parse(line);
        if (j.ev === 'lea-rebind' && bareId(j.device_id) === presetDeviceId) auditLine = j;
      } catch {}
    }
  }
  rec('authz-audit-lea-rebind', auditLine ? 200 : 0, auditLine ? {
    triggerReason: auditLine.trigger_reason || null,
    oldAccount: auditLine.old_account_id ? 'other' : null,
    newOwner: auditLine.new_account_id === A.user ? 'A' : 'other',
    oldEpoch: auditLine.old_binding_epoch, newEpoch: auditLine.new_binding_epoch,
  } : {});
  expect('authzAuditPresent', auditLine ? 1 : 0, 1);
  const authzOriginal = {
    schema: 'qfr.gate1-authz-original/1',
    at: new Date().toISOString(),
    deployment: 'gate1ci-isolated',
    authorizedBy: 'A',
    authorizerUserSha256: sha(A.user),
    action: 'A created MC device group, ran its agent (real node), then A authenticated console session POST /api/lea/v1/devices/{id}/rebind; route checked node visibility to A, svc-channel existence, not-bound-to-other, then recordBinding trigger=manual-rebind',
    meshIdSha256: sha(authz.meshid),
    deviceIdSha256: sha(presetDeviceId),
    deviceIdTrunc: presetDeviceId.slice(0, 8) + '…' + presetDeviceId.slice(-4),
    expectedDirectoryIdTrunc: expectedQfd.slice(0, 12) + '…' + expectedQfd.slice(-4),
    expectedDeviceName: 'QFRemote 设备 ' + expectedQfd.slice(-4),
    rebindStatus: bind.status,
    bindingEpoch: binding ? binding.binding_epoch : null,
    bindingState: binding ? binding.state : null,
    bindingTrigger: binding ? binding.trigger : null,
    audit: auditLine ? { ev: 'lea-rebind', triggerReason: auditLine.trigger_reason || null,
      oldEpoch: auditLine.old_binding_epoch, newEpoch: auditLine.new_binding_epoch,
      newOwner: auditLine.new_account_id === A.user ? 'A' : 'other' } : null,
    devicesForA: lea.devicesForAccount(A.user).length,
    devicesForB: lea.devicesForAccount(B.user).length,
  };
  fs.writeFileSync(path.join(EV, 'authz-original.json'), JSON.stringify(authzOriginal, null, 1));
  fs.writeFileSync(path.join(EV, 'preset.json'), JSON.stringify({
    preset: 'real-authz-chain-a-createmesh-agent-rebind',
    deployment: 'gate1ci-isolated',
    deviceIdSha256: sha(presetDeviceId),
    expectedDirectoryIdTrunc: authzOriginal.expectedDirectoryIdTrunc,
    expectedDeviceName: authzOriginal.expectedDeviceName,
    accountAUserSha256: sha(A.user),
    accountBUserSha256: sha(B.user),
  }, null, 1));
  // Positive ownership at protocol level (same stack the APK uses).
  const sessA = await nativeLogin(A);
  if (sessA.j.ok) {
    const dirA = await nativeCall(sessA, { action: 'directory' }, 'A positive-ownership');
    expect('dirAStatus', dirA.status, 200);
    expect('dirADevices', Array.isArray(dirA.j.devices) ? dirA.j.devices.length : -1, 1);
    expect('dirADeviceIdMatch', dirA.j.devices && dirA.j.devices[0] && dirA.j.devices[0].id === expectedQfd ? 1 : 0, 1);
    const revA = await nativeCall(sessA, { action: 'revalidate', deviceId: expectedQfd }, 'A own-device');
    expect('revalidateAOwn', revA.status, 200);
  } else fail = 1;
  // B: directory empty, cannot revalidate/occupy A's device.
  const sessB = await nativeLogin(B);
  if (sessB.j.ok) {
    const dirB = await nativeCall(sessB, { action: 'directory' }, 'B must-not-see');
    expect('dirBStatus', dirB.status, 200);
    expect('dirBDevices', Array.isArray(dirB.j.devices) ? dirB.j.devices.length : -1, 0);
    const revB = await nativeCall(sessB, { action: 'revalidate', deviceId: expectedQfd }, 'B grab-revalidate expect403');
    expect('revalidateBGrab403', revB.status, 403);
  } else fail = 1;
  // B grab via LEA console routes (real rebind + self-bind issue).
  const cookieB = await shimLogin(B);
  const grab1 = await leaPost(cookieB, '/api/lea/v1/devices/' + encodeURIComponent(presetDeviceId) + '/rebind', { account_id: B.user }, 'B lea-rebind-grab expect403');
  expect('leaRebindGrab403', grab1.status, 403);
  const grab2 = await leaPost(cookieB, '/api/lea/v1/self-bind/issue', { device_id: presetDeviceId, device_name: 'grab', platform: 'windows', nonce: crypto.randomBytes(8).toString('hex') }, 'B self-bind-issue-grab expect403');
  expect('selfBindGrab403', grab2.status, 403);
  // Grab attempts must not have stolen the binding.
  expect('afterGrabDevicesForA', lea.devicesForAccount(A.user).length, 1);
  expect('afterGrabDevicesForB', lea.devicesForAccount(B.user).length, 0);
  if (sessA.j.ok) {
    const dirA2 = await nativeCall(sessA, { action: 'directory' }, 'A after-grab-attempts');
    expect('dirAAfterGrabDevices', Array.isArray(dirA2.j.devices) ? dirA2.j.devices.length : -1, 1);
  }
  // Closure chain (2027-01-02 merge): gateway logout action revokes
  // exactly the presented ticket on this same isolated stack. Fresh A
  // session: directory+identify 200, logout 200 revoked:true, then the
  // OLD ticket is refused 401 on directory AND identify, a re-login
  // issues a NEW ticket that works, and A's original session above is
  // untouched by the other session's logout. Labels + ticket sha256
  // only; no ticket/username/password plaintext in evidence.
  const sessA2 = await nativeLogin(A);
  if (sessA2.j.ok) {
    const dirA3 = await nativeCall(sessA2, { action: 'directory' }, 'A closure-before-logout');
    expect('closureDirBeforeStatus', dirA3.status, 200);
    expect('closureDirBeforeDevices', Array.isArray(dirA3.j.devices) ? dirA3.j.devices.length : -1, 1);
    expect('closureIdentifyBefore', (await nativeCall(sessA2, { action: 'identify' }, 'A closure-before-logout')).status, 200);
    const loA = await nativeCall(sessA2, { action: 'logout' }, 'A closure-gateway-logout');
    expect('closureLogoutStatus', loA.status, 200);
    expect('closureLogoutRevoked', loA.j.revoked === true ? 1 : 0, 1);
    expect('closureOldTicketDirectory401',
      (await nativeCall(sessA2, { action: 'directory' }, 'A closure-old-ticket-directory expect401')).status, 401);
    expect('closureOldTicketIdentify401',
      (await nativeCall(sessA2, { action: 'identify' }, 'A closure-old-ticket-identify expect401')).status, 401);
    const sessA3 = await nativeLogin(A);
    if (sessA3.j.ok) {
      expect('closureReloginNewTicket',
        sessA3.j.compactTicket && sessA3.j.compactTicket !== sessA2.j.compactTicket ? 1 : 0, 1);
      const dirA4 = await nativeCall(sessA3, { action: 'directory' }, 'A closure-after-relogin');
      expect('closureReloginDirStatus', dirA4.status, 200);
      expect('closureReloginDirDevices', Array.isArray(dirA4.j.devices) ? dirA4.j.devices.length : -1, 1);
      const loA3 = await nativeCall(sessA3, { action: 'logout' }, 'A closure-relogin-logout-cleanup');
      expect('closureReloginLogoutStatus', loA3.status, 200);
    } else fail = 1;
    if (sessA.j.ok) {
      const dirA5 = await nativeCall(sessA, { action: 'directory' }, 'A closure-original-session-unaffected');
      expect('closureOriginalSessionStill200', dirA5.status, 200);
      expect('closureOriginalSessionDevices', Array.isArray(dirA5.j.devices) ? dirA5.j.devices.length : -1, 1);
    }
  } else fail = 1;
  // Original C chain.
  const cookieC = await shimLogin(C);
  expect('meC', await me(cookieC, 'C before logout'), 200);
  const sess = await nativeLogin(C);
  if (sess.j.ok) {
    expect('dirTls', (await nativeCall(sess, { action: 'directory' }, 'C via TLS443')).status, 200);
    expect('dirHttp403', (await nativeCall(sess, { action: 'directory' }, 'C via http8448 expect403', 'http', 8448)).status, 403);
  } else fail = 1;
  const lo = await req({ port: 18450, path: '/logout', headers: { Cookie: cookieC } });
  rec('shim-logout C', lo.status, {});
  expect('oldCookie401', await me(cookieC, 'C old cookie after logout expect401'), 401);
  if (sess.j.ok) expect('oldTicket401', (await nativeCall(sess, { action: 'directory' }, 'C old ticket after logout expect401')).status, 401);
  rec('witness-overall', fail ? 0 : 200, { fail });
  fs.writeFileSync(path.join(EV, 'witness.json'), JSON.stringify(log, null, 1));
  process.exit(fail);
})().catch(e => { rec('fatal', 0, { err: String(e && e.message || e) }); fs.writeFileSync(path.join(EV, 'witness.json'), JSON.stringify(log, null, 1)); process.exit(1); });
