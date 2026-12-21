import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const assets = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8')).files;
const read = (logical) => fs.readFileSync(path.join(dir, assets[logical]), 'utf8');
const app = read('app.js'), ui = read('qf-ui.js'), runtime = read('qf-runtime.js'), schema = read('qf-schema.js');
const forumHtml = fs.readFileSync(path.join(dir, '../forum/forum.html'), 'utf8');
const forumServer = fs.readFileSync(path.join(dir, '../forum/server.js'), 'utf8');

test('e8bd844 fmtDate NaN guard lands in qf-schema', () => {
  assert.match(schema, /isNaN\(d\.getTime\(\)\)\) return '—'/);
});
test('e8bd844 onceFlight in qf-ui, used by points/apikeys/transfer', () => {
  assert.match(ui, /async function onceFlight\(key, fn\)/);
  for (const k of ['points-redeem:', 'api-revoke:', 'api-revoke-all', 'transfer-claim', 'transfer-gift']) assert.ok(app.includes(k), k);
});
test('compatibility node display keeps ambiguity guard, but retired probes cannot run', () => {
  assert.match(app, /ambig: new Set\(\)/);
  assert.match(app, /nodeMapCache\.ambig\.has\(name\)/);
  assert.doesNotMatch(app, /function (startSlowProbe|controlNodeGroups|checkSessionIdentity)\(/);
});
test('e8bd844 chunked readFileBase64 + checkSession queue in runtime', () => {
  assert.match(runtime, /CHUNK = 3 \* 1024 \* 1024/);
  assert.match(runtime, /prev\.catch\(\(\) => false\)\.then\(\(\) => checkSession/);
});
test('e8bd844 teardown forceDestroy destroys preheat frame', () => {
  assert.match(app, /function destroySessionFrame\(\)/);
  assert.match(app, /function teardownSession\(forceDestroy\)/);
  assert.match(app, /teardownSession\(true\)/);
  assert.match(runtime, /QFHooks\.teardownSession\(true\)/);
});
test('retired engine preload and relay selection no longer ship as app entry points', () => {
  assert.equal(/\b(?:startSessionPreheat|upgradePreheat|sessSelectRelay|QFRelayClient)\s*\(/.test(app), false,
    'the product must not ship obsolete app wiring for the old engine');
  assert.match(app, /function renderProductDirectory\(/);
});
test('retired iframe connect methods are absent from the product Web shell', () => {
  assert.equal(/\b(?:driveConnect|frameSessionStale|connectDesktop|connectTerminal|connectFiles)\s*\(/.test(app), false,
    'the Web shell must not carry callable old-engine connect methods');
  assert.match(app, /function renderProductDirectory\(/);
});
test('e8bd844 identity change rerenders, stats fail clears isAdmin', () => {
  assert.match(app, /const identityChanged =/);
  assert.match(app, /else \{ S\.displayName = me\.json\.username; S\.isAdmin = false; \}/);
});
test('e8bd844 route checks use S.route.name (3.0 shape)', () => {
  assert.doesNotMatch(app, /S\.route==='/);
  assert.match(app, /S\.route\.name==='orders'/);
});
test('e8bd844 chat locks/busy guards', () => {
  assert.match(app, /locked: true, pendingWith/);
  assert.match(app, /_recallBusy/);
  assert.match(app, /chAttemptSilentUnlockInner/);
  assert.match(app, /if \(CH\.locked \|\| !CH\.historyLoaded\) return;/);
});
test('e8bd844 file inbox/sent seq + saved-confirm before ack', () => {
  assert.match(app, /let inboxSeq = 0, sentSeq = 0;/);
  assert.match(app, /确认已保存/);
});
test('e8bd844 purchase/orders/points guards', () => {
  assert.match(app, /function fmtAmt\(v\)/);
  assert.match(app, /data-ord-cd/);
  assert.match(app, /subFail\('福利列表'\)/); // e5d B04 子接口失败态取代 e8b 空态文案
  assert.match(app, /购买前请先登录/);
});
test('e8bd844 forum nested replies + canDelete (html)', () => {
  assert.match(forumHtml, /data-replyto/);
  assert.match(forumHtml, /p\.canDelete/);
  assert.match(forumHtml, /\/delete', \{ method: 'POST'/);
  assert.doesNotMatch(forumHtml, /delete-own/);
});
test('e8bd844 forum server parentId/canDelete/admin delete/tombstone', () => {
  assert.match(forumServer, /canDelete: !!\(sess && \(mine \|\| sess\.isAdmin\)\)/);
  assert.match(forumServer, /parentId: parent \? parent\.id : null/);
  assert.match(forumServer, /delete\(\?:-own\)\?\$/);
  assert.match(forumServer, /tombstones/);
  assert.match(forumServer, /delete-admin/);
});
