'use strict';
// 自助账号服务（2026-12-13 做真）：自助改密 / 自助删号的纯逻辑与限流。
// 密码哈希、停服窗写库都在调用方（server.js）沿用既有通道
// （passmod + apply-pass 写库脚本），本模块不含密钥、不碰库。
const path = require('path');

// 新密码规则：8-256 位，不得全空白。
function validateNewPassword(pw) {
  const s = String(pw == null ? '' : pw);
  if (s.length < 8 || s.length > 256) return { ok: false, code: 'BAD_PASSWORD_LENGTH', msg: '新密码长度须为 8-256 位。' };
  if (!s.trim()) return { ok: false, code: 'BAD_PASSWORD_BLANK', msg: '新密码不能全为空白字符。' };
  return { ok: true };
}

// 删除原因清洗：去控制字符，截 200 字；空串返回 null。
function sanitizeReason(reason) {
  const s = String(reason == null ? '' : reason).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 200);
  return s || null;
}

// 尝试限流：maxFails 次失败后锁定 lockMs；windowMs 内的失败计数。
// 服务端故障不计失败（调用方决定何时 onFail）。
function createAttemptLimiter(opts) {
  const o = opts || {};
  const maxFails = Number.isFinite(o.maxFails) && o.maxFails > 0 ? o.maxFails : 5;
  const windowMs = Number.isFinite(o.windowMs) && o.windowMs > 0 ? o.windowMs : 10 * 60 * 1000;
  const lockMs = Number.isFinite(o.lockMs) && o.lockMs > 0 ? o.lockMs : 30 * 60 * 1000;
  const recs = new Map();
  const now = o.clock || Date.now;
  return {
    check(key) {
      const t = now();
      const r = recs.get(key);
      if (!r) return { locked: false, fails: 0 };
      if (r.lockUntil && r.lockUntil > t) return { locked: true, fails: r.fails, retrySec: Math.ceil((r.lockUntil - t) / 1000) };
      if (t - r.windowStart >= windowMs) { recs.delete(key); return { locked: false, fails: 0 }; }
      return { locked: false, fails: r.fails };
    },
    onFail(key) {
      const t = now();
      const r = recs.get(key);
      const base = r && (t - r.windowStart < windowMs) ? r : { fails: 0, windowStart: t, lockUntil: 0 };
      base.fails += 1;
      if (base.fails >= maxFails) base.lockUntil = t + lockMs;
      recs.set(key, base);
      return base;
    },
    onSuccess(key) { recs.delete(key); },
    _size: () => recs.size,
  };
}

// 改密 spool 文件路径：{dataDir}/pwchange-spool/<id>.json
function spoolFor(dataDir, id) {
  return path.join(String(dataDir), 'pwchange-spool', String(id) + '.json');
}

module.exports = { validateNewPassword, sanitizeReason, createAttemptLimiter, spoolFor };
