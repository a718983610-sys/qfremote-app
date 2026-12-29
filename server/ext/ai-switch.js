'use strict';
/* AI 开关分面（2026-12-13 补改线5）：此前客服/OCR/头像审核共用 ai-config.json
   的单一 enabled，关客服大脑会误杀 OCR 与头像审核，换 GLM 大脑令与总开关冲突。
   现口径（candidate2 合并定版）：分面开关显式存在时只认布尔 true（可独立于
   总开关开启，如生产 enabled:false+imageModEnabled:true；畸形值 fail-closed）；
   分面缺省时随总开关 enabled。旧配置只有 enabled 时行为不变。 */
function surfaceEnabled(cfg, surface) {
  if (!cfg) return false;
  const k = surface + 'Enabled';
  if (Object.hasOwn(cfg, k)) return cfg[k] === true;
  return cfg.enabled === true;
}
function relativeDeadline(cfg, nowMs) {
  if (!cfg || typeof cfg !== 'object') return { open: true, ignoredAbsolute: false };
  const ignoredAbsolute = cfg.disableAt != null;
  if (cfg.disableAfterMs == null) return { open: true, ignoredAbsolute };
  const start = Number(cfg.enabledSinceMs);
  const after = Number(cfg.disableAfterMs);
  const now = Number(nowMs);
  if (!Number.isFinite(start) || !Number.isFinite(after) || after < 0 || !Number.isFinite(now)) {
    return { open: false, code: 'BAD_RELATIVE', ignoredAbsolute };
  }
  return { open: now < start + after, ignoredAbsolute };
}

module.exports = { surfaceEnabled, relativeDeadline };
