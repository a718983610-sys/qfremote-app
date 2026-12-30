'use strict';
// round13 线3：以 round12 tree/server/ext/server.js 的实际调用面为准的接口对齐测试。
// 只用临时目录与桩，不碰 license 原件、不联网。
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const EXT = path.join(__dirname, '../../..', 'server', 'ext'); // round14: candidate merged into final tree
const themeMod = require(path.join(EXT, 'theme-core'));
const themeAiMod = require(path.join(EXT, 'theme-ai-core'));
const schedMod = require(path.join(EXT, 'review-schedule-core'));
const k2Mod = require(path.join(EXT, 'k2-gateway'));
let n = 0; const ok = (name, cond) => { assert.ok(cond, name); n++; console.log('ok -', name); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-r13-'));
const _pngBuf = Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), Buffer.alloc(32)]);
_pngBuf.writeUInt32BE(64, 16); _pngBuf.writeUInt32BE(64, 20); // IHDR width/height
const PNG = 'data:image/png;base64,' + _pngBuf.toString('base64');

(async () => {
  // theme-core: createThemeCore({dataDir}) / list / viewOf / select / uploadCustom / readCustomIcon
  const themeCore = themeMod.createThemeCore({ dataDir: tmp });
  ok('theme list normal+pro locked for non-pro', themeCore.list(false).some(t => t.tier === 'pro' && t.locked) && themeCore.list(true).every(t => !t.locked));
  ok('theme viewOf default classic', themeCore.viewOf('alice', false).selected === 'classic');
  ok('theme select pro denied non-pro 403', themeCore.select('alice', 'pro-black-gold', false).status === 403);
  ok('theme select normal ok', themeCore.select('alice', 'mono-dark', false).status === 200);
  ok('theme select unknown 400', themeCore.select('alice', 'nope', true).status === 400);
  ok('theme uploadCustom denied non-pro', themeCore.uploadCustom('alice', PNG, false).status === 403);
  ok('theme uploadCustom pro ok + readCustomIcon', themeCore.uploadCustom('alice', PNG, true).status === 200 && themeCore.readCustomIcon('alice').mime === 'image/png');
  ok('theme pro expiry downgrades view to classic', themeCore.viewOf('alice', false).selected === 'classic');

  // theme-ai-core: createThemeAiCore({dataDir,themeCore,proFor,adapter}) / status / getJob / submit
  // server.js 未配 endpoint 时注入 createUnavailableAdapter() —— 默认关/如实未接通
  let pro = true;
  const ai = themeAiMod.createThemeAiCore({ dataDir: tmp, themeCore, proFor: () => pro, adapter: themeAiMod.createUnavailableAdapter() });
  ok('theme-ai status aiReady=false unconfigured', ai.status('alice', true).aiReady === false);
  ok('theme-ai submit non-pro 403', ai.submit('alice', { dataUrl: PNG, prompt: 'x' }, false).status === 403);
  const sub = ai.submit('alice', { dataUrl: PNG, prompt: 'x' }, true);
  ok('theme-ai submit pro 202 queued', sub.status === 202);
  const done = await ai.whenDone(sub.json.job.id);
  ok('theme-ai unconfigured job fails AI_NOT_CONFIGURED (no fake success)', done.state === 'failed' && done.error.code === 'AI_NOT_CONFIGURED');
  ok('theme-ai getJob other user 404', ai.getJob('bob', sub.json.job.id).status === 404);
  ok('theme-ai http adapter unconfigured flag', themeAiMod.createHttpAdapter({}).configured === false);

  // review-schedule-core: createReviewSchedule({dataDir,log}) / status / claimRound / completeRound / isLegacyRoundTime
  const sched = schedMod.createReviewSchedule({ dataDir: tmp, log: () => {} });
  const now = Date.parse('2026-12-29T10:00:00+08:00');
  ok('sched status roundTimes 09/15/21', JSON.stringify(sched.status(now).roundTimes) === '["09:00","15:00","21:00"]');
  ok('sched isLegacyRoundTime 09:30/20:30', schedMod.isLegacyRoundTime('09:30') && schedMod.isLegacyRoundTime('20:30') && !schedMod.isLegacyRoundTime('09:00'));
  const claim = sched.claimRound(now, 'scheduler', ['e1', 'e2'], { force: false });
  ok('sched claimRound ok preserves taskIds', claim.ok && JSON.stringify(claim.run.taskIds) === '["e1","e2"]');
  ok('sched duplicate claim same actor rejected', sched.claimRound(now, 'scheduler', ['e1'], {}).code === 'ROUND_CLAIMED');
  ok('sched completeRound ok + duplicated', sched.completeRound(claim.round.roundId, { done: 2 }, now + 1000, 'scheduler').ok && sched.completeRound(claim.round.roundId, null, now + 2000, 'scheduler').duplicated === true);
  ok('sched claim after complete rejected', sched.claimRound(now, 'scheduler', [], {}).code === 'ROUND_ALREADY_RUN');
  // 损坏防重记录 -> 构造抛错 -> server.js 映射 503（fail-closed，不当空轮次）
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-r13-bad-'));
  fs.writeFileSync(path.join(tmp2, 'review-rounds.json'), '{broken');
  assert.throws(() => schedMod.createReviewSchedule({ dataDir: tmp2, log: () => {} }), /review-rounds-unavailable/);
  ok('sched corrupt store throws (server maps 503)', true);

  // k2-gateway: createK2Gateway({lic,log,sendJson,readJsonBody,resolveAuth,dataDir}) / available / handle
  const calls = [];
  const sendJson = (res, code, obj) => { calls.push({ code, obj }); return obj; };
  const licStub = { evaluate: () => ({ allow: true }), buildStatusView: () => ({}) };
  // 默认装配：candidate 树内无 ../friends/support 与 ../k2-wiring -> available=false，handle 503 不匿名放行
  const gw = k2Mod.createK2Gateway({ lic: licStub, log: () => {}, sendJson, readJsonBody: async () => ({}), resolveAuth: async () => ({ user: 'alice' }), dataDir: tmp });
  ok('k2 default wiring missing -> available=false', gw.available() === false);
  await gw.handle({ headers: {} }, {}, '/license/api/k2/authorize');
  ok('k2 unavailable handle 503 K2_UNAVAILABLE', calls.at(-1).code === 503 && calls.at(-1).obj.code === 'K2_UNAVAILABLE');
  assert.throws(() => k2Mod.createK2Gateway({}), /license core/);
  ok('k2 requires lic/resolveAuth (throws, server catches -> 503)', true);
  // 注入 wiring 桩：身份只认 resolveAuth，请求体伪造 username 不进 context
  let seenCtx = null;
  const gw2 = k2Mod.createK2Gateway({ lic: licStub, log: () => {}, sendJson, readJsonBody: async () => ({ channel: 'software', username: 'forged' }), resolveAuth: async () => ({ user: 'Alice' }), dataDir: tmp,
    wiringFactory: () => ({ authorize: async (ctx) => { seenCtx = ctx; return { ok: true, allowed: true }; }, openSession: async () => ({ ok: true }), reply: async () => ({ ok: true }) }) });
  ok('k2 injected wiring available=true', gw2.available() === true);
  await gw2.handle({ headers: {} }, {}, '/license/api/k2/authorize');
  ok('k2 identity from session only, body forged ignored', seenCtx.username === 'alice' && calls.at(-1).code === 200);
  const gw3 = k2Mod.createK2Gateway({ lic: licStub, log: () => {}, sendJson, readJsonBody: async () => ({}), resolveAuth: async () => null, dataDir: tmp,
    wiringFactory: () => ({ authorize: async () => ({ ok: true }) }) });
  await gw3.handle({ headers: {} }, {}, '/license/api/k2/authorize');
  ok('k2 unauthenticated 401', calls.at(-1).code === 401);

  console.log(`\nTOTAL ${n}/${n} PASS`);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
