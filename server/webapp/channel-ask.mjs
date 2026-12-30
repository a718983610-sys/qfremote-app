/*
 * 连接时通道询问（Web，2026-12-30 夜 C 线候选）：纯逻辑 + 编排，注入式可离线单测。
 *
 * 产品规则（站长定版）：
 *   - 账号有 Pro 且绑定密钥带 Pro：连接设备时询问走视频流还是快照流；
 *     选择可记住（勾选后下次直连记住的通道），也可随时改（changePreference）。
 *   - 普通会员：不询问，直接快照流。
 *   - Pro 已过期：按普通处理，直接快照流，不询问。
 *   - 权益跟密钥绑定：entitlement 是服务端按绑定密钥投影的只读结果
 *     （license.entitlement / boot entitlement，形状 {proActive, proUntil}，
 *     与 theme-icon-switch 同源）；若服务端另带密钥侧字段
 *     （keyProActive/keyProUntil 或 key:{proActive,proUntil}），两侧须同时有效。
 *   - 无权益接口 / 权益未知 / 查询超时或失败：诚实降级快照流直接连接，
 *     绝不阻断连接、不设判定门（健康/新鲜度/回执不拦连接的定版口径）。
 *   - 自动重连不走本模块（调用方只在用户主动点连接时调用），重连沿用原通道。
 *
 * 本模块不发网络请求、不碰 DOM：权益来源、存储、询问 UI、真正连接
 * 全部由调用方注入（见 channel-ask-entry.mjs 的浏览器接线）。
 */

export const CHANNEL_VIDEO = 'video';
export const CHANNEL_SNAPSHOT = 'snapshot';
export const CHANNEL_PREF_KEY = 'qf-channel-pref-v1';

export function isValidChannel(v) {
  return v === CHANNEL_VIDEO || v === CHANNEL_SNAPSHOT;
}

function sideState(active, until, now) {
  if (typeof active !== 'boolean') return 'unknown';
  if (active !== true) return 'inactive';
  if (until == null) return 'active'; // 与 theme-icon-switch 一致：null = 无到期时刻
  const t = Number(until);
  if (!Number.isFinite(t)) return 'unknown';
  return t > now ? 'active' : 'expired';
}

/*
 * 权益判定：返回 'pro' | 'normal' | 'expired' | 'unknown'。
 * - entitlement 缺失/形状不对/proActive 非布尔 => 'unknown'（接口未接线或未确认）。
 * - proActive=false => 'normal'（普通，或服务端已按过期投影为 false）。
 * - proActive=true 但 proUntil 已过 => 'expired'。
 * - 密钥侧字段存在时同样判定，任一侧 inactive/expired 即非 Pro；
 *   任一侧 unknown 且另一侧未明确 inactive/expired => 'unknown'（降级快照）。
 */
export function classifyEntitlement(entitlement, now = Date.now()) {
  if (!entitlement || typeof entitlement !== 'object' || Array.isArray(entitlement)) return 'unknown';
  const sides = [sideState(entitlement.proActive, entitlement.proUntil, now)];
  const key = (entitlement.key && typeof entitlement.key === 'object') ? entitlement.key : null;
  if (key) sides.push(sideState(key.proActive, key.proUntil, now));
  else if ('keyProActive' in entitlement || 'keyProUntil' in entitlement) {
    sides.push(sideState(entitlement.keyProActive, entitlement.keyProUntil, now));
  }
  if (sides.includes('expired')) return 'expired';
  if (sides.includes('inactive')) return 'normal';
  if (sides.includes('unknown')) return 'unknown';
  return 'pro';
}

/* 记住的选择：{channel:'video'|'snapshot', remember:boolean} 或 null（无/损坏）。 */
export function parseChannelPref(raw) {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch { return null; }
  }
  if (!obj || typeof obj !== 'object' || !isValidChannel(obj.channel)) return null;
  return { channel: obj.channel, remember: obj.remember === true };
}

export function readChannelPref(storage) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return null;
    return parseChannelPref(storage.getItem(CHANNEL_PREF_KEY));
  } catch { return null; } // 存储不可用（隐私模式等）不阻断连接
}

export function writeChannelPref(storage, pref) {
  const clean = parseChannelPref(pref);
  if (!clean) return false;
  try {
    if (!storage || typeof storage.setItem !== 'function') return false;
    storage.setItem(CHANNEL_PREF_KEY, JSON.stringify(clean));
    return true;
  } catch { return false; }
}

/*
 * 连接决策（纯函数）：
 *   Pro + 已记住且勾选记住 => direct 记住的通道（reason 'pro-remembered'）
 *   Pro + 未记住           => ask，preselect = 上次选择或视频流（reason 'pro-ask'）
 *   普通/过期/未知          => direct 快照（reason 'normal'|'pro-expired'|'entitlement-unknown'）
 * 普通/过期/未知时记住的视频流选择一律忽略，绝不凭旧偏好开视频流。
 */
export function resolveChannelDecision({ entitlement, pref = null, now = Date.now() } = {}) {
  const cls = classifyEntitlement(entitlement, now);
  const cleanPref = parseChannelPref(pref);
  if (cls === 'pro') {
    if (cleanPref && cleanPref.remember) {
      return { action: 'direct', channel: cleanPref.channel, preselect: cleanPref.channel, reason: 'pro-remembered', entitlementClass: cls };
    }
    return { action: 'ask', channel: null, preselect: cleanPref ? cleanPref.channel : CHANNEL_VIDEO, reason: 'pro-ask', entitlementClass: cls };
  }
  const reason = cls === 'expired' ? 'pro-expired' : cls === 'normal' ? 'normal' : 'entitlement-unknown';
  return { action: 'direct', channel: CHANNEL_SNAPSHOT, preselect: CHANNEL_SNAPSHOT, reason, entitlementClass: cls };
}

async function resolveEntitlement(opts) {
  if (opts.entitlement !== undefined) return opts.entitlement;
  if (typeof opts.getEntitlement !== 'function') return null;
  const timeoutMs = Number.isFinite(opts.entitlementTimeoutMs) ? opts.entitlementTimeoutMs : 800;
  try {
    const pending = Promise.resolve().then(() => opts.getEntitlement());
    if (!(timeoutMs > 0)) return await pending;
    let timer = null;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
    const result = await Promise.race([pending, timeout]);
    if (timer !== null) clearTimeout(timer);
    return result === undefined ? null : result;
  } catch { return null; } // 查询失败 = 未知 = 降级快照，不阻断
}

/*
 * 编排：查权益 -> 决策 -> （Pro 时）询问 -> 连接。connect(channel, decision)
 * 至多调用一次；用户在询问里取消则不连接（这是用户选择，不是判定门）。
 * 询问 UI 抛错/返回非法值时降级快照连接，不把用户卡在连接前。
 * 返回 {connected, channel, reason, entitlementClass, remembered}。
 */
export async function connectWithChannelAsk(opts = {}) {
  if (typeof opts.connect !== 'function') throw new Error('channel-ask: connect 注入缺失');
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const pref = opts.pref !== undefined ? parseChannelPref(opts.pref) : readChannelPref(opts.storage);
  const entitlement = await resolveEntitlement(opts);
  const decision = resolveChannelDecision({ entitlement, pref, now });

  if (decision.action === 'direct') {
    await opts.connect(decision.channel, decision);
    return { connected: true, channel: decision.channel, reason: decision.reason, entitlementClass: decision.entitlementClass, remembered: decision.reason === 'pro-remembered' };
  }

  let answer = null;
  try {
    if (typeof opts.ask !== 'function') throw new Error('channel-ask: ask 注入缺失');
    answer = await opts.ask({ preselect: decision.preselect, pref, deviceName: opts.deviceName || '' });
  } catch {
    await opts.connect(CHANNEL_SNAPSHOT, { ...decision, reason: 'ask-unavailable' });
    return { connected: true, channel: CHANNEL_SNAPSHOT, reason: 'ask-unavailable', entitlementClass: decision.entitlementClass, remembered: false };
  }
  if (answer == null) {
    return { connected: false, channel: null, reason: 'cancelled', entitlementClass: decision.entitlementClass, remembered: false };
  }
  const chosen = typeof answer === 'string' ? answer : answer.channel;
  const remember = typeof answer === 'object' && answer.remember === true;
  if (!isValidChannel(chosen)) {
    await opts.connect(CHANNEL_SNAPSHOT, { ...decision, reason: 'ask-invalid' });
    return { connected: true, channel: CHANNEL_SNAPSHOT, reason: 'ask-invalid', entitlementClass: decision.entitlementClass, remembered: false };
  }
  writeChannelPref(opts.storage, { channel: chosen, remember });
  await opts.connect(chosen, { ...decision, channel: chosen });
  return { connected: true, channel: chosen, reason: 'pro-asked', entitlementClass: decision.entitlementClass, remembered: remember };
}

/*
 * 改选择入口（会话工具栏/设置里「切换通道」用）：Pro 时重新询问并保存，
 * 非 Pro 不弹、直接回快照。返回 {changed, channel, reason}；取消时 changed=false，
 * channel 为原偏好通道（无偏好时快照），调用方据此决定是否重连。
 */
export async function changeChannelPreference(opts = {}) {
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const pref = opts.pref !== undefined ? parseChannelPref(opts.pref) : readChannelPref(opts.storage);
  const entitlement = await resolveEntitlement(opts);
  const cls = classifyEntitlement(entitlement, now);
  if (cls !== 'pro') {
    return { changed: false, channel: CHANNEL_SNAPSHOT, reason: cls === 'expired' ? 'pro-expired' : cls === 'normal' ? 'normal' : 'entitlement-unknown' };
  }
  let answer = null;
  try {
    if (typeof opts.ask !== 'function') throw new Error('channel-ask: ask 注入缺失');
    answer = await opts.ask({ preselect: pref ? pref.channel : CHANNEL_VIDEO, pref, deviceName: opts.deviceName || '' });
  } catch {
    return { changed: false, channel: pref ? pref.channel : CHANNEL_SNAPSHOT, reason: 'ask-unavailable' };
  }
  if (answer == null) return { changed: false, channel: pref ? pref.channel : CHANNEL_SNAPSHOT, reason: 'cancelled' };
  const chosen = typeof answer === 'string' ? answer : answer.channel;
  if (!isValidChannel(chosen)) return { changed: false, channel: pref ? pref.channel : CHANNEL_SNAPSHOT, reason: 'ask-invalid' };
  const remember = typeof answer === 'object' ? answer.remember === true : !!(pref && pref.remember);
  writeChannelPref(opts.storage, { channel: chosen, remember });
  return { changed: true, channel: chosen, reason: 'pro-asked' };
}
