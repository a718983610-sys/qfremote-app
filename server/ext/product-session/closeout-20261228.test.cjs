'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../../..');
const entry = require(path.join(root, 'server/webapp/entry-contract.js'));
const { createApiKeyDesk } = require('./api-key-desk.cjs');
const { admit, issueSessionKey, signReceipt, parseHostReceipt, createPipeBridge } = require('./host-receipt.cjs');
const { createFeedbackStore } = require('../account-feedback.cjs');
const { createAccountSelfService, DELETION_CHECKLIST, validateNewPassword } = require('../account-selfservice-core');
const { COMMAND_ITEM, ITEMS, defaults } = require('../permission-settings');
const { planRollback } = require(path.join(root, 'windows/update.js'));
const { loadWithPackage } = require(path.join(root, 'windows/qfr-companion.js'));
const policy = require(path.join(root, 'windows/reconnect-policy.js'));

function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

test('remote entry, channel, feedback, manual, clock, touch', () => {
  assert.equal(entry.decideRemoteEntry({ loggedIn: false }).code, 'LOGIN');
  assert.equal(entry.decideRemoteEntry({ loggedIn: true, account: 'a@b.c', owned: false }).code, 'UNBOUND');
  assert.equal(entry.decideRemoteEntry({ loggedIn: true, account: 'a@b.c', name: 'pc', boundAccount: 'other@b.c' }).code, 'FOREIGN');
  assert.equal(entry.decideRemoteEntry({ loggedIn: true, account: 'a@b.c', name: 'pc', owned: true, online: false }).code, 'OFFLINE');
  assert.equal(entry.decideRemoteEntry({ loggedIn: true, account: 'a@b.c', deviceId: 'dev', owned: true, online: true }).ok, true);

  assert.equal(entry.decideViewChannel({ pro: false }).channel, 'snapshot');
  assert.equal(entry.decideViewChannel({ pro: true }).ask, true);
  assert.equal(entry.decideViewChannel({ pro: true, choice: 'video' }).channel, 'video');
  const expired = entry.decideViewChannel({ pro: true, expired: true, choice: 'video' });
  assert.equal(expired.channel, 'video');
  assert.equal(expired.sameKey, true);
  assert.equal(expired.refused, false);

  const fb = entry.buildFeedback({ account: 'A@B.C', text: '画面卡住', claimedAccount: 'other@b.c' });
  assert.equal(fb.code, 'ACCOUNT_MISMATCH');
  assert.equal(entry.buildFeedback({ account: 'A@B.C', text: '画面卡住' }).account, 'a@b.c');

  const manual = entry.buildManual({ account: 'A@B.C', deviceId: 'dev1', id: 'k1', secret: 'sekret-one', commands: entry.COMMANDS });
  assert.equal(manual.containsSecret, true);
  assert.match(manual.manual, /device_id：dev1/);
  assert.equal(entry.COMMANDS.every((c) => manual.manual.includes(c)), true);
  assert.deepEqual([...entry.COMMANDS].sort(), Object.keys(COMMAND_ITEM).sort());

  const clock = entry.sessionClock();
  clock.open('s1'); clock.open('s2');
  clock.markConnected('s1', 1000); clock.markConnected('s2', 5000);
  clock.pushFrame('s1', 1100, 10);
  clock.setFps('s1', 99);
  assert.equal(clock.timings('s1').firstFrameMs, 100);
  assert.equal(clock.timings('s1').fps, 30);
  assert.equal(clock.foreignFrames('s1'), 0);
  clock.pushFrame('s2', 5200, 4);
  assert.equal(clock.foreignFrames('s1'), 1);
  assert.equal(clock.timings('s2').frames, 1);

  const g = entry.touchpadGesture({ x: 10, y: 20, w: 100, h: 200, pointers: 1, phase: 'move' });
  assert.equal(g.fullScreen, true);
  assert.equal(g.kind, 'move');
  assert.equal(entry.touchpadGesture({ x: 1, y: 1, w: 10, h: 10, pointers: 2 }).kind, 'scroll');
  assert.equal(entry.touchpadGesture({ x: 11, y: 1, w: 10, h: 10 }).ok, false);
});

test('api desk delivers secret once inside the manual', () => {
  const token = 'device-token-closeout';
  const deviceId = crypto.createHash('sha256').update(token).digest('hex');
  const desk = createApiKeyDesk({
    lookupDevice: () => ({ lookup: true, bound: true, owner: 'a@b.c', deviceId, tokenHash: deviceId, revoked: false }),
  });
  const out = desk.generate('A@B.C', deviceId, token);
  assert.equal(out.ok, true);
  assert.equal(out.manual.includes(out.secret), true);
  assert.equal(out.manual.includes('device_id：' + deviceId), true);
  assert.equal(Object.keys(COMMAND_ITEM).every((c) => out.manual.includes(c)), true);
  const again = desk.downloadManual('a@b.c', out.id);
  assert.equal(again.ok, true);
  assert.equal(again.manual.includes(out.secret), false);
  assert.equal(desk.revokeAccount('a@b.c').revoked, 1);
  assert.equal(desk.downloadManual('a@b.c', out.id).ok, false);
});

test('host receipt signature and non-blocking pipe', async () => {
  const secret = '0123456789abcdef';
  assert.equal(admit({ account: 'a@b.c', deviceId: 'dev', credentialValid: true, leaAllowed: false }).code, 'LEA_DENY');
  const adm = admit({ account: 'A@B.C', deviceId: 'dev', credentialValid: true, leaAllowed: true, revoked: false, expired: false });
  const issued = issueSessionKey(adm, secret);
  assert.equal(issued.ok, true);
  const raw = signReceipt({ ok: true, account: issued.account, deviceId: issued.deviceId, op: 'input', sessionKey: issued.sessionKey }, secret);
  const parsed = parseHostReceipt(raw, secret, { account: 'a@b.c', deviceId: 'dev', sessionKey: issued.sessionKey });
  assert.equal(parsed.ok, true);
  assert.equal(parseHostReceipt(Object.assign({}, raw, { sig: '' }), secret).code, 'UNSIGNED');
  assert.equal(parseHostReceipt(Object.assign({}, raw, { sig: 'bm9wZQ==' }), secret).code, 'BAD_SIG');

  const bridge = createPipeBridge();
  const t0 = Date.now();
  const queued = bridge.enqueue({ op: 'input', x: 1 });
  assert.equal(queued.blocked, false);
  assert.ok(Date.now() - t0 < 50);
  let seen = 0;
  const drained = bridge.drain((msg) => { seen += msg.ok ? 1 : 0; });
  assert.equal(drained.blocked, false);
  await new Promise((r) => setImmediate(r));
  assert.equal(seen, 1);
});

test('feedback is stored on the caller account only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-fb-'));
  const store = createFeedbackStore({ dataDir: dir });
  assert.equal(store.submit('A@B.C', '同号反馈').account, 'a@b.c');
  assert.equal(store.list('a@b.c').length, 1);
  assert.equal(store.purge('a@b.c').removed, 1);
  assert.equal(store.list('a@b.c').length, 0);
});

test('deletion scope is 12 and execute stays fail-closed without every adapter', async () => {
  assert.equal(DELETION_CHECKLIST.length, 12);
  assert.equal(DELETION_CHECKLIST.filter((x) => x.kind === 'purge').length, 10);
  assert.equal(DELETION_CHECKLIST.filter((x) => x.kind === 'retain').length, 2);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-del-'));
  let now = 1_700_000_000_000;
  const svc = createAccountSelfService({ dataDir: dir, now: () => now, coolingMs: 1000 });
  const req = await svc.requestDeletion(
    { username: 'A@B.C', password: 'pw', confirmText: '注销', ip: '127.0.0.1' },
    { verifyPassword: async () => true, invalidateSessions: async () => ({ ok: true }) }
  );
  assert.equal(req.ok, true);
  const gate = svc.deletionGate('a@b.c');
  assert.equal(gate.deletionPending, true);
  assert.equal(svc.deletionScope().length, 12);
  assert.equal(gate.deletionPending === true && Object.prototype.hasOwnProperty.call(gate, 'allow') === false, true);

  const partial = {};
  for (const item of DELETION_CHECKLIST) {
    if (item.kind === 'purge' && item.id !== 'delete-social') partial[item.id] = async () => ({ ok: true });
  }
  now += 5000;
  const held = await svc.executeDue({ steps: partial });
  assert.equal(held[0].ok, false);
  assert.equal(held[0].steps.every((s) => s.result === 'NOT_RUN' || s.result === 'RETAINED'), true);

  const full = {};
  for (const item of DELETION_CHECKLIST) {
    if (item.kind === 'purge') full[item.id] = async () => ({ ok: true });
  }
  const done = await svc.executeDue({ steps: full });
  assert.equal(done[0].ok, true);
  assert.equal(done[0].steps.filter((s) => s.result === 'DONE').length, 10);
  assert.equal(done[0].steps.filter((s) => s.result === 'RETAINED').length, 2);
  assert.equal(svc.deletionGate('a@b.c').deletionPending, false);
});

test('password rules reject a weak password and accept a mixed one', () => {
  assert.equal(validateNewPassword('aaaa', 'aaaa', 'a@b.c').ok, false);
  assert.equal(validateNewPassword('Correct-horse-1', 'Correct-horse-1', 'a@b.c').ok, true);
});

test('permissions stay default-on with no deny list', () => {
  const d = defaults();
  assert.equal(d.master, true);
  for (const item of ITEMS) assert.equal(d.items[item], true);
});

test('windows package loads companion, rollback is isolation-only, installer text', () => {
  const pkg = JSON.parse(read('windows/package.json'));
  const loaded = loadWithPackage(pkg);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.blocked, false);
  const posted = loaded.bridge.postInput({ kind: 'move', x: 1, y: 2 });
  assert.equal(posted.blocked, false);
  assert.equal(pkg.build.files.includes('reconnect-ticket.js'), true);
  assert.equal(pkg.build.files.includes('reconnect-policy.js'), true);
  assert.equal(typeof policy.decide, 'function');
  assert.equal(policy.classifyPageState('login'), 'credential');
  assert.equal(policy.shouldRetry('credential'), false);

  const roll = planRollback('3.0.0', '2.4.4');
  assert.equal(roll.ok, true);
  assert.equal(roll.machine, false);
  assert.equal(planRollback('2.4.4', '2.4.4').ok, false);
  assert.equal(planRollback('3.0.0', '9.9.9').code, 'TARGET');

  const nsi = read('windows/installer.nsi');
  assert.equal(nsi.includes('MUI_ABORTWARNING'), false);
  assert.match(nsi, /MessageBox[^\n]*\/SD IDNO/);
  assert.match(nsi, /IfSilent langDone/);
  assert.match(nsi, /QuietUninstallString" '"\$INSTDIR\\Uninstall QFRemote\.exe" \/S'/);
  assert.match(nsi, /UninstallString" '"\$INSTDIR\\Uninstall QFRemote\.exe"'/);
  assert.match(read('windows/privacy-lock/install-upgrade.ps1'), /Clear-StaleResidue/);
  assert.match(read('windows/privacy-lock/src/internal/core/update.go'), /selfUpdateOriginHost = "app\.qfremote\.top"/);
  assert.equal(read('windows/privacy-lock/src/internal/core/update.go').includes('54.248.9.192'), false);
});

test('main.js has no agent-heal reference and the web surface has no MeshCentral or brand blue', () => {
  const main = read('windows/main.js');
  assert.equal(main.includes('agent-heal'), false);
  assert.equal(main.includes('agentHeal'), false);
  assert.equal(main.includes("require('./agent-heal')"), false);
  const web = ['server/webapp/app.js', 'server/webapp/app.css', 'server/webapp/session.css', 'server/webapp/index.html', 'server/webapp/entry-contract.js']
    .map(read).join('\n');
  assert.equal(web.includes('MeshCentral'), false);
  assert.equal(web.includes('#2470E0'), false);
  assert.equal(web.includes('#3F8CFF'), false);
  assert.equal(web.includes('#5B9BFF'), false);
  assert.match(read('server/webapp/app.js'), /license\/api\/self-api-key\/generate/);
  assert.match(read('server/webapp/app.js'), /license\/api\/feedback/);
  assert.match(read('server/webapp/app.js'), /license\/api\/account\/change-password/);
  assert.match(read('server/webapp/app.js'), /license\/api\/account\/delete-request/);
  assert.match(read('server/ext/server.js'), /deletionScope/);
  assert.equal(read('server/ext/license-core.js').includes('closeout-20261228'), false);
});

test('file-manifest repairs 76 bad lines to a reparse with zero bad lines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-man-'));
  const lines = [];
  for (let i = 0; i < 76; i++) {
    const rel = `dir${i % 7}/file-${i}.bin`;
    const hex = crypto.createHash('sha256').update(String(i)).digest('hex').toUpperCase();
    if (i % 4 === 0) lines.push('SHA256  ' + hex + '  ' + rel.replace(/\//g, '\\'));
    else if (i % 4 === 1) lines.push('\ufeff' + hex + '  "' + rel + '"');
    else if (i % 4 === 2) lines.push(hex + ' *' + rel);
    else lines.push(hex + '  ' + rel);
  }
  lines.push('/abs/nope');
  lines.push('..\\escape');
  const src = path.join(dir, 'bad.txt');
  const out = path.join(dir, 'file-manifest.txt');
  fs.writeFileSync(src, lines.join('\n') + '\n');
  const py = execFileSync('python3', [path.join(root, 'windows/tools/file_manifest.py'), '--repair', src, '--out', out], { encoding: 'utf8' });
  assert.match(py, /repaired_bad=/);
  const body = fs.readFileSync(out, 'utf8');
  const check = execFileSync('python3', ['-c', `
import sys
sys.path.insert(0, ${JSON.stringify(path.join(root, 'windows/tools'))})
from file_manifest import repair_text
entries, bad = repair_text(open(${JSON.stringify(out)}, encoding='utf-8').read())
print(len(entries), bad)
`], { encoding: 'utf8' });
  const [n, bad] = check.trim().split(/\s+/).map(Number);
  assert.equal(bad, 0);
  assert.equal(n, 76);
  assert.equal(body.split('\n').filter(Boolean).length, 76);
});

test('USH whitelist header matches the shipped helper bytes', () => {
  const exe = path.join(root, 'windows/ush/QFUserHelper.exe');
  const digest = crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex');
  const header = read('windows/lea/whitelist.h');
  assert.match(header, new RegExp(digest));
});

test('521 ledger is not in this tree and scores are not rewritten', () => {
  const hits = [];
  function walk(dir, depth) {
    if (depth > 6) return;
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const name of names) {
      if (name === 'node_modules' || name === '.git') continue;
      const p = path.join(dir, name);
      let st;
      try { st = fs.statSync(p); } catch (e) { continue; }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (/521|ledger/i.test(name) && st.size < 2_000_000) hits.push(p);
    }
  }
  walk(root, 0);
  const scored = hits.filter((p) => {
    const t = fs.readFileSync(p, 'utf8');
    return t.includes('未做剩余') && t.includes('217');
  });
  assert.equal(scored.length, 0);
});
