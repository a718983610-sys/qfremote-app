'use strict';
// 付款截图保留（V2 方案 B，2026-12-13 补入仓）：按保留期清理已终态订单的截图文件。
// SECTION16-01（裁决 QFR-300-SECTION16-PRODUCTION-EXECUTION-20261202-001 §4.6）：
// 自动与人工 sweep 均已停用——本模块提供真实现但默认不排程，server.js 的人工
// 端点明确拒绝执行（SHOT_RETENTION_PAUSED）。如后续恢复，排程与端点一并启用。
const fs = require('fs');
const path = require('path');

function createShotRetention({ orders, log, retentionDays }) {
  const lg = log || (() => {});
  const days = Number.isFinite(retentionDays) && retentionDays > 0 ? retentionDays : 180;
  const FINAL = ['completed', 'cancelled', 'rejected'];
  function sweep(now) {
    const t = now == null ? Date.now() : now;
    const cutoff = t - days * 86400000;
    let removed = 0, kept = 0, missing = 0;
    const shotsDir = orders.shotsDirOf();
    let entries = [];
    try { entries = fs.readdirSync(shotsDir); } catch (e) { entries = []; }
    for (const f of entries) {
      // 文件名＝订单 id＋扩展名：回查订单终态与结算时间决定去留
      const oid = f.replace(/\.(png|jpg|jpeg)$/i, '');
      const o = orders.getRaw(oid);
      if (!o) continue; // 无对应订单的孤儿文件不动（不猜归属）
      const fp = path.join(shotsDir, f);
      if (FINAL.includes(o.status) && (o.settledAt || 0) < cutoff) {
        try { fs.unlinkSync(fp); removed++; } catch (e) { if (e.code === 'ENOENT') missing++; }
      } else kept++;
    }
    try { lg({ ev: 'shot-retention-sweep', removed, kept, missing, cutoff }); } catch (e) {}
    return { ok: true, removed, kept, missing };
  }
  return { sweep };
}
module.exports = { createShotRetention };
