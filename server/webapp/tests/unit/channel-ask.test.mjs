// channel-ask 单测（2026-12-30 夜 C 线）：Pro 询问 / 普通直连快照 /
// 过期按普通 / 无权益接口降级快照不阻断 / 记住选择可改 / 取消不连接。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  classifyEntitlement, resolveChannelDecision, parseChannelPref,
  readChannelPref, writeChannelPref, connectWithChannelAsk, changeChannelPreference,
  CHANNEL_PREF_KEY,
} from '../../channel-ask.mjs';

const NOW = 1_800_000_000_000;
const PRO = { proActive: true, proUntil: NOW + 86_400_000 };
const PRO_NO_EXPIRY = { proActive: true, proUntil: null };
const EXPIRED = { proActive: true, proUntil: NOW - 1 };
const NORMAL = { proActive: false, proUntil: null };

function memStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map,
  };
}

test('classify: Pro 有效 / 无到期 / 过期 / 普通 / 未知', () => {
  assert.equal(classifyEntitlement(PRO, NOW), 'pro');
  assert.equal(classifyEntitlement(PRO_NO_EXPIRY, NOW), 'pro');
  assert.equal(classifyEntitlement({ proActive: true }, NOW), 'pro');
  assert.equal(classifyEntitlement(EXPIRED, NOW), 'expired');
  assert.equal(classifyEntitlement({ proActive: true, proUntil: NOW }, NOW), 'expired');
  assert.equal(classifyEntitlement(NORMAL, NOW), 'normal');
  assert.equal(classifyEntitlement(null, NOW), 'unknown');
  assert.equal(classifyEntitlement(undefined, NOW), 'unknown');
  assert.equal(classifyEntitlement({}, NOW), 'unknown');
  assert.equal(classifyEntitlement({ proActive: 'yes' }, NOW), 'unknown');
  assert.equal(classifyEntitlement({ proActive: true, proUntil: 'soon' }, NOW), 'unknown');
  assert.equal(classifyEntitlement('pro', NOW), 'unknown');
});

test('classify: 权益跟密钥绑定，密钥侧非 Pro 则非 Pro', () => {
  assert.equal(classifyEntitlement({ ...PRO, keyProActive: true, keyProUntil: NOW + 1000 }, NOW), 'pro');
  assert.equal(classifyEntitlement({ ...PRO, keyProActive: false, keyProUntil: null }, NOW), 'normal');
  assert.equal(classifyEntitlement({ ...PRO, key: { proActive: true, proUntil: NOW - 1 } }, NOW), 'expired');
  assert.equal(classifyEntitlement({ ...PRO, keyProActive: '?' }, NOW), 'unknown');
});

test('decision: Pro 未记住必询问，预选视频流或上次选择', () => {
  assert.deepEqual(resolveChannelDecision({ entitlement: PRO, now: NOW }),
    { action: 'ask', channel: null, preselect: 'video', reason: 'pro-ask', entitlementClass: 'pro' });
  const d = resolveChannelDecision({ entitlement: PRO, pref: { channel: 'snapshot', remember: false }, now: NOW });
  assert.equal(d.action, 'ask');
  assert.equal(d.preselect, 'snapshot');
});

test('decision: Pro 已记住直连记住通道（视频或快照均可）', () => {
  for (const channel of ['video', 'snapshot']) {
    const d = resolveChannelDecision({ entitlement: PRO, pref: { channel, remember: true }, now: NOW });
    assert.equal(d.action, 'direct');
    assert.equal(d.channel, channel);
    assert.equal(d.reason, 'pro-remembered');
  }
});

test('decision: 普通/过期/未知直连快照不询问，旧视频偏好被忽略', () => {
  const pref = { channel: 'video', remember: true };
  for (const [ent, reason] of [[NORMAL, 'normal'], [EXPIRED, 'pro-expired'], [null, 'entitlement-unknown'], [{}, 'entitlement-unknown']]) {
    const d = resolveChannelDecision({ entitlement: ent, pref, now: NOW });
    assert.equal(d.action, 'direct');
    assert.equal(d.channel, 'snapshot');
    assert.equal(d.reason, reason);
  }
});

test('pref: 解析/损坏/存储异常不抛错', () => {
  assert.deepEqual(parseChannelPref('{"channel":"video","remember":true}'), { channel: 'video', remember: true });
  assert.equal(parseChannelPref('not json'), null);
  assert.equal(parseChannelPref({ channel: 'fast' }), null);
  assert.equal(parseChannelPref(null), null);
  const storage = memStorage();
  assert.equal(writeChannelPref(storage, { channel: 'snapshot', remember: true }), true);
  assert.deepEqual(readChannelPref(storage), { channel: 'snapshot', remember: true });
  assert.ok(storage.map.has(CHANNEL_PREF_KEY));
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(readChannelPref(broken), null);
  assert.equal(writeChannelPref(broken, { channel: 'video', remember: true }), false);
  assert.equal(readChannelPref(null), null);
});

test('connect: Pro 询问后按选择连接并记住', async () => {
  const storage = memStorage();
  const connected = [];
  let asked = null;
  const r = await connectWithChannelAsk({
    entitlement: PRO, storage, now: NOW, deviceName: '测试电脑',
    ask: async (args) => { asked = args; return { channel: 'video', remember: true }; },
    connect: (channel) => connected.push(channel),
  });
  assert.equal(asked.preselect, 'video');
  assert.equal(asked.deviceName, '测试电脑');
  assert.deepEqual(connected, ['video']);
  assert.deepEqual(r, { connected: true, channel: 'video', reason: 'pro-asked', entitlementClass: 'pro', remembered: true });
  assert.deepEqual(readChannelPref(storage), { channel: 'video', remember: true });
  // 下次连接：记住后不再询问
  const connected2 = [];
  const r2 = await connectWithChannelAsk({
    entitlement: PRO, storage, now: NOW,
    ask: async () => { throw new Error('不应询问'); },
    connect: (channel) => connected2.push(channel),
  });
  assert.deepEqual(connected2, ['video']);
  assert.equal(r2.reason, 'pro-remembered');
});

test('connect: Pro 选快照不记住，下次仍询问且预选快照', async () => {
  const storage = memStorage();
  const r = await connectWithChannelAsk({
    entitlement: PRO, storage, now: NOW,
    ask: async () => ({ channel: 'snapshot', remember: false }),
    connect: () => {},
  });
  assert.equal(r.channel, 'snapshot');
  assert.equal(r.remembered, false);
  let preselect = null;
  await connectWithChannelAsk({
    entitlement: PRO, storage, now: NOW,
    ask: async (args) => { preselect = args.preselect; return { channel: 'snapshot', remember: false }; },
    connect: () => {},
  });
  assert.equal(preselect, 'snapshot');
});

test('connect: 普通/过期不询问直连快照', async () => {
  for (const ent of [NORMAL, EXPIRED]) {
    const connected = [];
    const r = await connectWithChannelAsk({
      entitlement: ent, storage: memStorage({ [CHANNEL_PREF_KEY]: '{"channel":"video","remember":true}' }), now: NOW,
      ask: async () => { throw new Error('不应询问'); },
      connect: (channel) => connected.push(channel),
    });
    assert.deepEqual(connected, ['snapshot']);
    assert.equal(r.connected, true);
  }
});

test('connect: 无权益接口/查询失败/超时降级快照不阻断', async () => {
  const cases = [
    { entitlement: null },
    {},
    { getEntitlement: async () => { throw new Error('404'); } },
    { getEntitlement: () => new Promise(() => {}), entitlementTimeoutMs: 20 },
    { getEntitlement: async () => undefined },
  ];
  for (const extra of cases) {
    const connected = [];
    const r = await connectWithChannelAsk({
      ...extra, storage: memStorage(), now: NOW,
      ask: async () => { throw new Error('不应询问'); },
      connect: (channel) => connected.push(channel),
    });
    assert.deepEqual(connected, ['snapshot']);
    assert.equal(r.reason, 'entitlement-unknown');
  }
});

test('connect: 异步权益接口返回 Pro 时询问', async () => {
  const connected = [];
  const r = await connectWithChannelAsk({
    getEntitlement: async () => PRO, storage: memStorage(), now: NOW,
    ask: async () => ({ channel: 'video', remember: false }),
    connect: (channel) => connected.push(channel),
  });
  assert.deepEqual(connected, ['video']);
  assert.equal(r.reason, 'pro-asked');
});

test('connect: 用户取消不连接；询问 UI 故障/非法值降级快照连接', async () => {
  const connected = [];
  const r = await connectWithChannelAsk({
    entitlement: PRO, storage: memStorage(), now: NOW,
    ask: async () => null,
    connect: (channel) => connected.push(channel),
  });
  assert.deepEqual(connected, []);
  assert.deepEqual(r, { connected: false, channel: null, reason: 'cancelled', entitlementClass: 'pro', remembered: false });

  for (const ask of [async () => { throw new Error('ui'); }, async () => ({ channel: 'turbo' }), undefined]) {
    const c2 = [];
    const r2 = await connectWithChannelAsk({
      entitlement: PRO, storage: memStorage(), now: NOW, ask,
      connect: (channel) => c2.push(channel),
    });
    assert.deepEqual(c2, ['snapshot']);
    assert.equal(r2.connected, true);
  }
});

test('changePreference: Pro 可改记住通道，普通/过期不弹回快照', async () => {
  const storage = memStorage({ [CHANNEL_PREF_KEY]: '{"channel":"video","remember":true}' });
  const r = await changeChannelPreference({
    entitlement: PRO, storage, now: NOW,
    ask: async (args) => { assert.equal(args.preselect, 'video'); return { channel: 'snapshot', remember: true }; },
  });
  assert.deepEqual(r, { changed: true, channel: 'snapshot', reason: 'pro-asked' });
  assert.deepEqual(readChannelPref(storage), { channel: 'snapshot', remember: true });

  for (const ent of [NORMAL, EXPIRED, null]) {
    const r2 = await changeChannelPreference({
      entitlement: ent, storage, now: NOW,
      ask: async () => { throw new Error('不应询问'); },
    });
    assert.equal(r2.changed, false);
    assert.equal(r2.channel, 'snapshot');
  }
  const r3 = await changeChannelPreference({
    entitlement: PRO, storage, now: NOW, ask: async () => null,
  });
  assert.deepEqual(r3, { changed: false, channel: 'snapshot', reason: 'cancelled' });
});

test('静态: 新模块无蓝色、无色值字面量（黑白灰+Pro 金 token）', () => {
  for (const f of ['channel-ask.mjs', 'channel-ask-entry.mjs']) {
    const src = readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
    assert.ok(!/blue/i.test(src), f + ' 含 blue');
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), f + ' 含 hex 色值');
    assert.ok(!/\brgba?\(/.test(src), f + ' 含 rgb() 色值');
  }
  const entry = readFileSync(new URL('../../channel-ask-entry.mjs', import.meta.url), 'utf8');
  assert.ok(entry.includes('--web-pro-label-ink'), 'Pro 金须走 token');
});
