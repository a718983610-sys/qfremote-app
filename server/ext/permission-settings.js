'use strict';
// QFR 内置权限设置（站长定版 2026-12-25）：开关都在设置里，可权限全开；
// 系统层级默认开；后端不搞多权限门；已授权不逐次审批。
// 服务端仅保留账号设备归属、有效凭据、权益到期、撤权核验。
const ITEMS = ['screen','input','clipboard','files','audio','system'];
function defaults() {
  const items = {}; for (const k of ITEMS) items[k] = true; // 分项默认开，含 system 系统层级
  return { master: true, items };
}
function normalize(raw) {
  const d = defaults(); if (!raw || typeof raw !== 'object') return d;
  if (typeof raw.master === 'boolean') d.master = raw.master;
  if (raw.items && typeof raw.items === 'object')
    for (const k of ITEMS) if (typeof raw.items[k] === 'boolean') d.items[k] = raw.items[k];
  return d;
}
// 已授权且开关开 -> 直接放行，不逐次审批；关开关立即停。
function allows(settings, item, ctx = {}) {
  const s = normalize(settings);
  if (!ctx.owner) return { ok:false, reason:'not-owner' };
  if (!ctx.credentialValid) return { ok:false, reason:'credential' };
  if (ctx.expired) return { ok:false, reason:'expired' };
  if (ctx.revoked) return { ok:false, reason:'revoked' };
  if (!s.master) return { ok:false, reason:'master-off' };
  if (!ITEMS.includes(item)) return { ok:false, reason:'unknown-item' };
  if (!s.items[item]) return { ok:false, reason:'item-off' };
  return { ok:true, approval:'none' };
}
module.exports = { ITEMS, defaults, normalize, allows };
