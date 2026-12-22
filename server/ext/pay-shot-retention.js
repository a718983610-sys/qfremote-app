'use strict';
/*
 * pay-shot-retention.js — 付款截图保留期清理（V2 §7）
 *
 * 规则：仅对 status 为 completed / rejected / cancelled、且 submittedAt 早于
 * now − retentionDays（默认 180 天）的订单，删除截图文件，并置
 * shotFile = null、shotExpired = true。台账（orders-pay.json）与订单号登记
 * （orderNos）永久保留，本模块绝不动它们；未终态（pending_pay / reviewing）
 * 的订单一律不删。
 *
 * 接线方式（不由本模块接 server.js，由协调人/接线方定其一）：
 *   1. 每日 cron：每天一次调 createShotRetention(...).sweep(Date.now())；
 *   2. 管理端触发：管理页加一个「清理过期截图」按钮，后台调 sweep(now)。
 * 两种接线都只调 sweep(now)，不改本模块。
 *
 * 持久化约定：orders 须提供 listRecent(limit) 或 listAllOrders()、
 * getRaw(id)、shotPath(order)；落盘靠可选的 persist(order) 或
 * orders.save()（任一存在即在全部清理后调一次；两者都没有时只改内存＋
 * 删文件，并记 shot-retention-persist-missing 警告——此时须由接线方补一个
 * 持久化入口，否则内存标记在进程重启后丢失，但截图文件本身已删、不会复活）。
 * 枚举优先用 listAllOrders()（无 200 上限）；无此入口时退回 listRecent(200)
 * 并记 truncated 警告。本模块绝不直接读写 orders-pay.json（FIX-B1-3 台账健康闸只认
 * orders-core 自己的 save 路径）。
 */
const fs = require('fs');

const TERMINAL = new Set(['completed', 'rejected', 'cancelled']);
const DAY_MS = 24 * 3600 * 1000;

function createShotRetention(deps) {
  const d = deps || {};
  const orders = d.orders;
  const log = typeof d.log === 'function' ? d.log : () => {};
  const retentionDays = Number.isFinite(Number(d.retentionDays)) && Number(d.retentionDays) > 0
    ? Math.floor(Number(d.retentionDays)) : 180;
  const persist = typeof d.persist === 'function' ? d.persist
    : (orders && typeof orders.save === 'function' ? () => orders.save() : null);

  // SECTION16-01（裁决 QFR-300-SECTION16-PRODUCTION-EXECUTION-20261202-001 §4.7）：付款截图保留期清理已停用，sweep 一律
  // 拒绝执行，不删文件、不改 shotExpired。纵深防御：即使有未知调用方，
  // 执行器本体也不执行删除。
  const SECTION16_SHOT_RETENTION_DISABLED = true;
  function sweep(now) {
    if (SECTION16_SHOT_RETENTION_DISABLED) {
      log({ ev: 'shot-retention-disabled-skip' });
      return { ok: false, code: 'DISABLED_BY_SECTION16', scanned: 0, expired: 0, deleted: 0 };
    }
    const nowMs = Number(now) || Date.now();
    const cutoff = nowMs - retentionDays * DAY_MS;
    if (!orders || (typeof orders.listRecent !== 'function' && typeof orders.listAllOrders !== 'function') || typeof orders.getRaw !== 'function') {
      log({ ev: 'shot-retention-orders-missing' });
      return { ok: false, code: 'ORDERS_MISSING', scanned: 0, expired: 0, deleted: 0 };
    }
    let list = [];
    let truncated = false;
    try {
      if (typeof orders.listAllOrders === 'function') list = orders.listAllOrders() || [];
      else { list = orders.listRecent(200) || []; truncated = list.length >= 200; } // listRecent 上限 200，扫满即可能截断
    } catch (e) {
      log({ ev: 'shot-retention-list-failed', err: String(e && e.message || e) });
      return { ok: false, code: 'LIST_FAILED', scanned: 0, expired: 0, deleted: 0 };
    }
    // listAllOrders 返回原对象、listRecent 返回 view 包装——后续一律以 getRaw 取原对象为准。
    let scanned = 0, expired = 0, deleted = 0;
    const missingFiles = [];
    for (const item of list) {
      const id = item && item.id;
      if (!id) continue;
      let o = null;
      try { o = orders.getRaw(id); } catch (e) { continue; }
      if (!o) continue;
      scanned++;
      if (!TERMINAL.has(o.status)) continue; // 未终态不删
      if (!o.shotFile) continue; // 无截图可删（已清理过或从未提交）
      if (!Number.isFinite(o.submittedAt) || o.submittedAt >= cutoff) continue; // 未满保留期
      expired++;
      let fileDeleted = false, fileMissing = false;
      let sp = null;
      try { sp = typeof orders.shotPath === 'function' ? orders.shotPath(o) : null; } catch (e) { sp = null; }
      if (sp) {
        try { fs.unlinkSync(sp); fileDeleted = true; }
        catch (e) { if (e && e.code === 'ENOENT') fileMissing = true; else throw e; }
      } else { fileMissing = true; }
      if (fileMissing) missingFiles.push(id);
      o.shotFile = null;
      o.shotExpired = true;
      if (fileDeleted) deleted++;
      log({ ev: 'shot-retention-expired', orderId: id, status: o.status, submittedAt: o.submittedAt, fileDeleted, fileMissing });
    }
    if (expired) {
      if (persist) { try { persist(); } catch (e) { log({ ev: 'shot-retention-persist-failed', err: String(e && e.message || e) }); } }
      else log({ ev: 'shot-retention-persist-missing', expired, warn: 'no persist/orders.save provided; in-memory flags not yet durable' });
    }
    if (truncated) log({ ev: 'shot-retention-truncated', scanned, warn: 'listRecent hit 200 cap; older orders may remain unscanned' });
    log({ ev: 'shot-retention-sweep', scanned, expired, deleted, missingFiles: missingFiles.length, truncated });
    return { ok: true, scanned, expired, deleted, missingFiles: missingFiles.length, truncated };
  }

  return { sweep, retentionDays };
}

module.exports = { createShotRetention };
