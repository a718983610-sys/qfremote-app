'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { decideFastOpen } = require('./channel-open.cjs');

const NOW = 1_800_000_000_000;
const pro = { source: 'license', permanent: false, proUntil: NOW + 60_000, account: 'a', deviceId: 'd' };

test('有效 Pro 未选通道：不允许默认开视频，要求先问', () => {
  const r = decideFastOpen({ claim: pro, now: NOW, chosen: null });
  assert.equal(r.proceed, false);
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'CHANNEL_CHOICE_REQUIRED');
  assert.equal(r.body.ask, true);
  assert.deepEqual(r.body.choices, ['video', 'snapshot']);
});

test('有效 Pro 选视频：继续走原有 fast/open', () => {
  assert.deepEqual(decideFastOpen({ claim: pro, now: NOW, chosen: 'video' }), { proceed: true });
});

test('有效 Pro 选快照：明确走快照，不偷偷开视频', () => {
  const r = decideFastOpen({ claim: pro, now: NOW, chosen: 'snapshot' });
  assert.equal(r.proceed, false);
  assert.equal(r.body.channel, 'snapshot');
  assert.equal(r.body.mode, 'snapshot');
  assert.equal(r.body.video, false);
  assert.equal(r.body.explicitFallback, true);
});

test('普通会员（无 Pro）：不问，直接快照并带原因码', () => {
  const r = decideFastOpen({ claim: { source: 'license', permanent: false, proUntil: null }, now: NOW, chosen: 'video' });
  assert.equal(r.proceed, false);
  assert.equal(r.body.channel, 'snapshot');
  assert.equal(r.body.ask, false);
  assert.equal(r.body.reason, 'NOT_PRO');
  assert.equal(r.body.explicitFallback, true);
});

test('Pro 过期：不问，走快照，原因码 PRO_EXPIRED（密钥不变）', () => {
  const r = decideFastOpen({ claim: pro, now: NOW + 61_000, chosen: 'video' });
  assert.equal(r.body.channel, 'snapshot');
  assert.equal(r.body.reason, 'PRO_EXPIRED');
  assert.equal(r.body.ask, false);
});

test('Pro 撤销：快照，PRO_REVOKED', () => {
  const r = decideFastOpen({ claim: { ...pro, revoked: true }, now: NOW, chosen: 'video' });
  assert.equal(r.body.reason, 'PRO_REVOKED');
});

test('没有 claim：拒绝，不猜', () => {
  const r = decideFastOpen({ claim: null, now: NOW });
  assert.equal(r.proceed, false);
  assert.equal(r.body.code, 'ENTITLEMENT_UNKNOWN');
});

test('权益恢复后：同一 claim 结构（同一把钥匙）chosen=video 自动恢复视频', () => {
  assert.equal(decideFastOpen({ claim: pro, now: NOW + 61_000, chosen: 'video' }).body.channel, 'snapshot');
  assert.deepEqual(decideFastOpen({ claim: pro, now: NOW, chosen: 'video' }), { proceed: true });
});
