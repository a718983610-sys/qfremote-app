'use strict';
// 付款截图保留清理（V2 方案 B）：保留期 180 天（可配置）。
// SECTION16-01：24 小时自动 sweep 已停用（定时器摘除），人工 sweep 端点亦拒绝
// 实际删除（只保留路由兼容）。本模块随仓库树保留能力定义：sweep 明确返回
// PAUSED 拒绝删除，未来恢复清理时在同一模块内改口径，不散落各处。
function createShotRetention({ orders, log = () => {}, retentionDays = 180, clock = Date.now }) {
  if (!orders || typeof orders.listRecent !== 'function') throw new TypeError('shot-retention requires orders instance');
  return Object.freeze({
    retentionDays,
    // 清理已暂停：不扫描、不删除，如实返回 PAUSED（与 /admin/api/orders/retention-sweep 口径一致）。
    sweep(_now) {
      log({ ev: 'shot-retention-sweep-paused', retentionDays });
      return { ok: false, code: 'PAUSED', msg: '截图保留清理已暂停，暂不执行删除。' };
    },
    _file: null,
  });
}

module.exports = { createShotRetention };
