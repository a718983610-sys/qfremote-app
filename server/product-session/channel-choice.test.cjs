'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { decideChannel, REASON, CHANNEL_VIDEO, CHANNEL_SNAPSHOT } = require('./channel-choice.cjs');

const NOW = 1_800_000_000_000;

test('有效 Pro 未选过通道：必须询问，不默认开视频', () => {
  const r = decideChannel({ account: { pro: true }, now: NOW });
  assert.equal(r.action, 'ask');
  assert.equal(r.ask, true);
  assert.equal(r.channel, null);
});

test('有效 Pro 已选视频流：不再询问，直接开视频', () => {
  const r = decideChannel({ account: { pro: true }, now: NOW, chosen: CHANNEL_VIDEO });
  assert.equal(r.action, 'open');
  assert.equal(r.channel, CHANNEL_VIDEO);
  assert.equal(r.ask, false);
});

test('有效 Pro 已选快照流：开快照，不重复问', () => {
  const r = decideChannel({ account: { permanent: true }, now: NOW, chosen: CHANNEL_SNAPSHOT });
  assert.equal(r.channel, CHANNEL_SNAPSHOT);
  assert.equal(r.ask, false);
});

test('普通会员：不询问，直接快照，并给出原因码', () => {
  const r = decideChannel({ account: { pro: false }, now: NOW });
  assert.equal(r.action, 'open');
  assert.equal(r.channel, CHANNEL_SNAPSHOT);
  assert.equal(r.ask, false);
  assert.equal(r.reason, REASON.NOT_PRO);
});

test('Pro 过期：不询问，走快照，原因码为过期（密钥不变）', () => {
  const r = decideChannel({ account: { pro: true, proUntil: NOW - 1000 }, now: NOW });
  assert.equal(r.channel, CHANNEL_SNAPSHOT);
  assert.equal(r.ask, false);
  assert.equal(r.reason, REASON.PRO_EXPIRED);
  assert.equal(r.explicitFallback, true);
});

test('Pro 撤销：不询问，走快照，原因码为撤销', () => {
  const r = decideChannel({ account: { pro: true, revoked: true }, now: NOW });
  assert.equal(r.channel, CHANNEL_SNAPSHOT);
  assert.equal(r.reason, REASON.PRO_REVOKED);
});

test('联调查不到权益：拒绝而不是猜', () => {
  const r = decideChannel({ account: null, now: NOW });
  assert.equal(r.action, 'refuse');
  assert.equal(r.reason, REASON.ENTITLEMENT_UNKNOWN);
});

test('权益恢复后同一把钥匙自动恢复视频资格（同一 chosen=video 输入）', () => {
  const expired = decideChannel({ account: { proUntil: NOW - 1 }, now: NOW, chosen: CHANNEL_VIDEO });
  assert.equal(expired.channel, CHANNEL_SNAPSHOT);
  const restored = decideChannel({ account: { proUntil: NOW + 60_000 }, now: NOW, chosen: CHANNEL_VIDEO });
  assert.equal(restored.channel, CHANNEL_VIDEO);
});

test('proUntil 恰好等于当前时刻：视为过期（边界不放宽）', () => {
  const r = decideChannel({ account: { proUntil: NOW }, now: NOW, chosen: CHANNEL_VIDEO });
  assert.equal(r.channel, CHANNEL_SNAPSHOT);
  assert.equal(r.reason, REASON.PRO_EXPIRED);
});
