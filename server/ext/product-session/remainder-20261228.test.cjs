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
const tiles = require(path.join(root, 'server/webapp/tile-plane.js'));
const quality = require('../quality-core.js');
const { createApiKeyDesk } = require('./api-key-desk.cjs');
const { admit, issueAfterLeaAdmit, signManualDelivery, parseHostReceipt, createPipeBridge } = require('./host-receipt.cjs');
const { createAccountSelfService, DELETION_CHECKLIST } = require('../account-selfservice-core');
const { purgeFriendState, anonymizeForum, createDeleteSocialStep, DELETED_AUTHOR } = require('../account-social-purge.cjs');
const { runStrangerChain } = require('./stranger-chain.cjs');

function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

test('expired remote spec does not force snapshot or refuse the channel', () => {
  assert.equal(entry.decideRemoteEntry({ loggedIn: false }).code, 'LOGIN');
  assert.equal(entry.decideRemoteEntry({ loggedIn: true, account: 'a@b.c', owned: false }).code, 'UNBOUND');
  assert.equal(entry.decideRemoteEntry({
    loggedIn: true, account: 'a@b.c', deviceId: 'dev', owned: true, online: true,
  }).ok, true);
  const expired = entry.decideViewChannel({ pro: true, expired: true, choice: 'video' });
  assert.equal(expired.ask, false);
  assert.equal(expired.channel, 'video');
  assert.equal(expired.sameKey, true);
  assert.equal(expired.refused, false);
  assert.equal(expired.tier, 'expired');
  assert.equal(entry.decideViewChannel({ pro: true, choice: 'video' }).channel, 'video');
});

test('api manual is signed as a server receipt and the second copy has no secret', () => {
  const token = 'device-token-remainder';
  const deviceId = crypto.createHash('sha256').update(token).digest('hex');
  const desk = createApiKeyDesk({
    lookupDevice: () => ({ lookup: true, bound: true, owner: 'a@b.c', deviceId, tokenHash: deviceId, revoked: false }),
  });
  const out = desk.generate('A@B.C', deviceId, token);
  const secret = 'receipt-secret-0123456789';
  const adm = admit({ account: out.account, deviceId: out.deviceId, credentialValid: true, leaAllowed: true });
  assert.equal(adm.ok, true);
  const first = signManualDelivery({
    account: out.account,
    deviceId: out.deviceId,
    manual: out.manual,
    shownOnce: true,
    containsSecret: out.manual.includes(out.secret),
  }, secret);
  const parsed = parseHostReceipt(first, secret, { account: out.account, deviceId: out.deviceId });
  assert.equal(parsed.ok, true);
  assert.equal(first.shownOnce, '1');
  assert.equal(first.manualSha256, crypto.createHash('sha256').update(out.manual).digest('hex'));
  const again = desk.downloadManual(out.account, out.id);
  assert.equal(again.manual.includes(out.secret), false);
  const second = signManualDelivery({
    account: out.account,
    deviceId: again.deviceId,
    manual: again.manual,
    shownOnce: false,
    containsSecret: again.manual.includes(out.secret),
  }, secret);
  const parsed2 = parseHostReceipt(second, secret, { account: out.account, deviceId: out.deviceId });
  assert.equal(parsed2.ok, true);
  assert.equal(second.shownOnce, '0');
  assert.notEqual(second.manualSha256, first.manualSha256);
  assert.equal(signManualDelivery({
    account: out.account, deviceId: out.deviceId, manual: again.manual, shownOnce: true, containsSecret: false,
  }, secret).code, 'SECRET_ONCE');
  assert.equal(issueAfterLeaAdmit({ ok: false }, { account: out.account, deviceId: out.deviceId }, secret).code, 'LEA_DENY');
});

test('video tiles are consumed per session and snapshot refuses them', () => {
  assert.equal(tiles.HEALTHY_RTT, quality.HEALTHY.rttMs);
  assert.equal(tiles.BAD_RTT, quality.BAD.rttMs);
  assert.equal(tiles.SEVERE_RTT, quality.SEVERE.rttMs);
  assert.equal(tiles.fpsForRtt(39).fps, 30);
  assert.equal(tiles.fpsForRtt(40).fps, 20);
  assert.equal(tiles.fpsForRtt(80).fps, 12);
  assert.equal(tiles.fpsForRtt(150).fps, 8);
  assert.equal(tiles.fpsForRtt(300).fps, 4);
  assert.equal(tiles.qualifyRtt(10).code, 'HEALTHY');
  assert.equal(tiles.qualifyRtt(301).code, 'BAD');
  assert.equal(tiles.qualifyRtt(801).code, 'SEVERE');

  const plane = tiles.createTilePlane();
  assert.equal(plane.open('snap', 'snapshot').code, 'NOT_VIDEO');
  assert.equal(plane.feed('snap', [{ seq: 1, t: 1, bytes: 10 }]).code, 'NO_SESSION');
  assert.equal(plane.open('v1', 'video').ok, true);
  assert.equal(plane.open('v2', 'video').ok, true);
  assert.equal(plane.markConnected('v1', 1000).ok, true);
  const first = plane.feed('v1', [{ seq: 1, t: 1180, bytes: 20, session: 'v1' }], { rttMs: 20 });
  assert.equal(first.consumed, 1);
  assert.equal(first.firstFrameMs, 180);
  assert.equal(first.fps, 30);
  const foreign = plane.feed('v1', [{ seq: 2, t: 1200, bytes: 20, session: 'v2' }], { rttMs: 20 });
  assert.equal(foreign.dropped, 1);
  assert.equal(plane.foreignConsumed('v1'), 0);
  assert.equal(plane.feed('v2', [{ seq: 1, t: 2000, bytes: 8 }], { rttMs: 20 }).consumed, 1);
  assert.equal(plane.foreignConsumed('v1'), 1);

  const weak = tiles.createTilePlane();
  assert.equal(weak.open('w', 'video').ok, true);
  weak.markConnected('w', 0);
  const batch = [];
  for (let i = 1; i <= 200; i++) batch.push({ seq: i, t: i * 50, bytes: i % 2 === 0 ? 4096 : 100 });
  const t0 = Date.now();
  const soaked = weak.feed('w', batch, { rttMs: 900 });
  assert.ok(Date.now() - t0 < 500);
  assert.equal(soaked.alive, true);
  assert.equal(soaked.fps, 4);
  assert.equal(soaked.grade, 'SEVERE');
  assert.equal(soaked.consumed, 200);
  assert.equal(soaked.dropped, 0);
  assert.equal(soaked.refused, false);
  assert.equal(weak.foreignConsumed('w'), 0);

  const web = read('server/webapp/app.js');
  assert.match(web, /QFTiles\.attachSession\(QF_SESS_CTX\)/);
  assert.match(read('server/webapp/index.html'), /tile-plane\.js/);
  assert.match(read('server/webapp/tests/unit/load-app.mjs'), /tile-plane\.js/);
});

test('deletion stamps the server clock and ignores the client clock', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-auth-'));
  const now = 1_700_000_111_000;
  const svc = createAccountSelfService({ dataDir: dir, now: () => now, coolingMs: 1000 });
  const req = await svc.requestDeletion(
    { username: 'A@B.C', password: 'pw', confirmText: '注销', ip: '127.0.0.1', clientNow: 5, executeAfter: 9 },
    { verifyPassword: async () => true }
  );
  assert.equal(req.ok, true);
  assert.equal(req.authorityAt, now);
  assert.equal(req.authoritySource, 'server-clock');
  assert.equal(req.executeAfter, now + 1000);
  const gate = svc.deletionGate('a@b.c');
  assert.equal(gate.deletionAuthorityAt, now);
  assert.equal(gate.deletionAuthoritySource, 'server-clock');
  assert.equal(Object.prototype.hasOwnProperty.call(gate, 'allow'), false);
  const login = read('server/ext/server.js');
  assert.match(login, /authorityAt: now/);
  assert.match(login, /authoritySource: 'server'/);
  assert.equal(login.includes('body.clientNow'), false);
  assert.equal(login.includes('body.executeAfter'), false);
});

test('windows version strings agree and the live boot path is 3.0.0', () => {
  const pkg = JSON.parse(read('windows/package.json'));
  const info = JSON.parse(read('windows/build-info.json'));
  const nsi = read('windows/installer.nsi');
  assert.equal(pkg.version, '3.0.0');
  assert.equal(info.version, '3.0.0');
  assert.match(nsi, /VIProductVersion "3\.0\.0\.0"/);
  assert.match(nsi, /FileVersion" "3\.0\.0"/);
  assert.equal(nsi.split('\n')[0].includes('v2.4.4'), false);
  assert.match(nsi, /v3\.0\.0 NSIS installer/);
  const main = read('windows/main.js');
  assert.equal(main.includes('agent-heal'), false);
  assert.equal(main.includes('agentHeal'), false);
  assert.equal(main.includes('自愈兜底（2.4.4）'), false);
  assert.match(main, /3\.0\.0：启动不再按 2\.4\.4/);
  assert.match(main, /code: 'no-legacy-repair'/);
});

test('input enqueue stays non-blocking for a burst', async () => {
  const bridge = createPipeBridge();
  const t0 = Date.now();
  for (let i = 0; i < 100; i++) {
    const q = bridge.enqueue({ op: 'input', n: i });
    assert.equal(q.blocked, false);
  }
  assert.ok(Date.now() - t0 < 50);
  let seen = 0;
  assert.equal(bridge.drain((msg) => { if (msg.ok) seen += 1; }).blocked, false);
  await new Promise((r) => setImmediate(r));
  assert.equal(seen, 100);
});

test('touch production binding is the compose path and refuses fixtures', () => {
  const touch = read('android-app/lib/app/session/qf_native_touch5.dart');
  const page = read('android-app/lib/ui/product_native_page.dart');
  assert.match(touch, /QfrTouchGate\? bindProductionTouch/);
  assert.match(touch, /session\.startsWith\('fixture-'\)/);
  assert.match(touch, /session\.startsWith\('test-'\)/);
  assert.match(touch, /qfrFullScreenTouchpad/);
  assert.match(page, /bindProductionTouch\(/);
  assert.match(page, /releaseBuild: kReleaseMode/);
  assert.equal(page.includes('final gate = QfrTouchGate('), false);
});

test('web surface still has no MeshCentral and no brand blue', () => {
  const web = ['app.js', 'app.css', 'session.css', 'index.html', 'entry-contract.js', 'tile-plane.js']
    .map((name) => read('server/webapp/' + name)).join('\n');
  assert.equal(web.includes('MeshCentral'), false);
  for (const color of ['#2470E0', '#3F8CFF', '#5B9BFF', '#0B2B5B']) assert.equal(web.includes(color), false);
});

test('stranger chain records every step without claiming acceptance', async () => {
  const report = await runStrangerChain();
  assert.equal(report.formal, '0/8');
  assert.equal(report.machine, false);
  const ids = [
    'register-bind', 'remote-input-file', 'api-manual', 'pro-invite-points', 'feedback',
    'password', 'revoke', 'logout-deletion', 'upgrade-uninstall', 'reconnect',
    'expire-downgrade', 'four-end', 'official-site', 'permissions-default-on',
  ];
  assert.deepEqual(report.steps.map((s) => s.id), ids);
  for (const s of report.steps) {
    assert.equal(s.acceptance, false);
    assert.ok(s.status === 'ISOLATED' || s.status === 'GAP');
    assert.equal(typeof s.evidence, 'string');
    assert.ok(s.evidence.length > 0);
  }
  const byId = Object.fromEntries(report.steps.map((s) => [s.id, s.status]));
  assert.equal(byId.password, 'GAP');
  assert.equal(byId['four-end'], 'GAP');
  assert.equal(byId['official-site'], 'ISOLATED');
  assert.equal(byId['logout-deletion'], 'ISOLATED');
});

test('lea admit and rtt joint companion prints an isolation report', () => {
  const out = execFileSync(process.execPath, [path.join(root, 'tools/qfr-cohort/lea-rtt-joint.cjs')], { encoding: 'utf8' });
  const report = JSON.parse(out);
  assert.equal(report.formal, '0/8');
  assert.equal(report.sessionKeyAfterAdmit, true);
  assert.equal(report.sessionKeyWithoutAdmit, true);
  assert.equal(report.receiptOk, true);
  assert.equal(report.thresholdsMatch, true);
  assert.equal(report.checks.length, 7);
  assert.equal(report.checks[0].name, 'key-active');
  assert.equal(report.checks[0].ok, true);
  assert.equal(report.checks.filter((c) => c.name !== 'key-active').every((c) => c.ok === false), true);
});

test('social purge removes the friend graph and anonymizes forum posts, and stays disarmed by default', async () => {
  const state = {
    friends: { 'a@b.c': { 'b@b.c': 1 }, 'b@b.c': { 'a@b.c': 1, 'c@b.c': 1 }, 'c@b.c': { 'b@b.c': 1 } },
    requests: [{ from: 'a@b.c', to: 'c@b.c' }, { from: 'b@b.c', to: 'c@b.c' }],
    shares: [
      { owner: 'a@b.c', grantee: 'b@b.c', status: 'active' },
      { owner: 'c@b.c', grantee: 'b@b.c', status: 'active' },
      { owner: 'a@b.c', grantee: 'c@b.c', status: 'revoked' },
    ],
    blocks: { 'a@b.c': { 'c@b.c': 1 }, 'b@b.c': { 'a@b.c': 1 } },
    sessions: { s1: { user: 'a@b.c' }, s2: { user: 'b@b.c' }, 'a@b.c': { user: 'nope' } },
    onboarded: { 'a@b.c': true, 'b@b.c': true },
    searchWindows: { 'a@b.c': 1 },
    requestDays: { 'a@b.c': 1 },
  };
  const purged = purgeFriendState(state, 'A@B.C');
  assert.equal(purged.ok, true);
  assert.equal(purged.account, 'a@b.c');
  assert.equal(state.friends['a@b.c'], undefined);
  assert.equal(state.friends['b@b.c']['a@b.c'], undefined);
  assert.equal(state.friends['b@b.c']['c@b.c'], 1);
  assert.equal(state.friends['c@b.c']['b@b.c'], 1);
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].from, 'b@b.c');
  assert.equal(state.shares[0].status, 'revoked');
  assert.equal(state.shares[0].revokeReason, 'account-delete');
  assert.equal(state.shares[1].status, 'active');
  assert.equal(state.shares[2].status, 'revoked');
  assert.equal(state.shares[2].revokeReason, undefined);
  assert.equal(state.blocks['a@b.c'], undefined);
  assert.equal(state.blocks['b@b.c']['a@b.c'], undefined);
  assert.equal(state.sessions.s1, undefined);
  assert.equal(state.sessions['a@b.c'], undefined);
  assert.equal(state.sessions.s2.user, 'b@b.c');
  assert.equal(state.onboarded['a@b.c'], undefined);
  assert.equal(state.onboarded['b@b.c'], true);

  const db = {
    posts: {
      p1: { author: 'a@b.c', title: 'keep-title', body: 'keep-body' },
      p2: { author: 'b@b.c', title: 'other', body: 'other-body', replyToAuthor: 'a@b.c' },
    },
    replies: {
      r1: { author: 'a@b.c', body: 'reply-body', replyToAuthor: 'b@b.c' },
      r2: { author: 'b@b.c', body: 'stay', replyToAuthor: 'c@b.c' },
    },
    profiles: { 'a@b.c': { nick: 'A' }, 'b@b.c': { nick: 'B' } },
  };
  const anon = anonymizeForum(db, 'a@b.c');
  assert.equal(anon.ok, true);
  assert.equal(anon.author, DELETED_AUTHOR);
  assert.equal(anon.profileRemoved, true);
  assert.equal(db.posts.p1.author, DELETED_AUTHOR);
  assert.equal(db.posts.p1.authorAnonymized, true);
  assert.equal(db.posts.p1.title, 'keep-title');
  assert.equal(db.posts.p1.body, 'keep-body');
  assert.equal(db.posts.p2.author, 'b@b.c');
  assert.equal(db.posts.p2.replyToAuthor, DELETED_AUTHOR);
  assert.equal(db.posts.p2.body, 'other-body');
  assert.equal(db.replies.r1.author, DELETED_AUTHOR);
  assert.equal(db.replies.r1.body, 'reply-body');
  assert.equal(db.replies.r2.author, 'b@b.c');
  assert.equal(db.profiles['a@b.c'], undefined);
  assert.equal(db.profiles['b@b.c'].nick, 'B');
  assert.equal(anonymizeForum(db, DELETED_AUTHOR).code, 'VALIDATION');

  const friendsSrc = read('server/friends/server.js');
  const forumSrc = read('server/forum/server.js');
  const extSrc = read('server/ext/server.js');
  assert.match(friendsSrc, /p === '\/internal\/account-delete-social'/);
  assert.match(friendsSrc, /code: 'SHARE_REVOKE'/);
  assert.match(friendsSrc, /purgeFriendState/);
  assert.match(forumSrc, /sub === '\/internal\/account-delete-social'/);
  assert.match(forumSrc, /anonymizeForum/);
  assert.match(extSrc, /QFEXT_SOCIAL_DELETE !== '0'/);
  assert.match(extSrc, /QFEXT_ACCOUNT_DELETE_EXECUTE === '0'/);
  assert.equal(forumSrc.includes("accountStatus = 'banned'") && friendsSrc.includes("p === '/internal/ban-purge'"), true);

  const prev = process.env.QFEXT_SOCIAL_DELETE;
  delete process.env.QFEXT_SOCIAL_DELETE;
  try {
    let posts = 0;
    const step = createDeleteSocialStep({
      enabled: () => process.env.QFEXT_SOCIAL_DELETE === '1',
      postFriends: async () => { posts += 1; return { ok: true }; },
      postForum: async () => { posts += 1; return { ok: true }; },
    });
    assert.equal(step.available(), false);
    assert.equal((await step('a@b.c')).code, 'NOT_ARMED');
    assert.equal(posts, 0);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-social-'));
    let now = 1_700_000_222_000;
    const svc = createAccountSelfService({ dataDir: dir, now: () => now, coolingMs: 1000 });
    const req = await svc.requestDeletion(
      { username: 'A@B.C', password: 'pw', confirmText: '注销', ip: '127.0.0.1', clientNow: 1, executeAfter: 2 },
      { verifyPassword: async () => true }
    );
    assert.equal(req.ok, true);
    assert.equal(req.executeAfter, now + 1000);
    let calls = 0;
    const steps = { 'delete-social': step };
    for (const item of DELETION_CHECKLIST) {
      if (item.kind !== 'purge' || item.id === 'delete-social') continue;
      steps[item.id] = async () => { calls += 1; return { ok: true }; };
    }
    now += 5000;
    const held = await svc.executeDue({ steps });
    assert.equal(held[0].ok, false);
    assert.equal(calls, 0);
    assert.equal(posts, 0);
    assert.equal(held[0].steps.every((s) => s.result === 'NOT_RUN' || s.result === 'RETAINED'), true);
    assert.equal(svc.deletionStatus('a@b.c').pending, true);

    process.env.QFEXT_SOCIAL_DELETE = '1';
    assert.equal(step.available(), true);
    const done = await svc.executeDue({ steps });
    assert.equal(done[0].ok, true);
    assert.equal(calls, 9);
    assert.equal(posts, 2);
    assert.equal(done[0].steps.filter((s) => s.result === 'DONE').length, 10);
    assert.equal(done[0].steps.filter((s) => s.result === 'RETAINED').length, 2);
    assert.equal(svc.deletionStatus('a@b.c').status, 'executed');
    assert.equal(svc.deletionStatus('a@b.c').pending, false);
  } finally {
    if (prev === undefined) delete process.env.QFEXT_SOCIAL_DELETE;
    else process.env.QFEXT_SOCIAL_DELETE = prev;
  }
});

test('521 item register is still absent and license core was not tagged', () => {
  const hits = [];
  function walk(dir, depth) {
    if (depth > 6) return;
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const name of names) {
      if (name === 'node_modules' || name === '.git' || name === 'ops') continue;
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
  assert.equal(read('server/ext/license-core.js').includes('remainder-20261228'), false);
});
