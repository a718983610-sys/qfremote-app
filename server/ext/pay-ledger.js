'use strict';
// 可信到账台账（V2 方案 B，2026-11-20）：收款记录正本，供到账核验匹配。
// 条目来源：站长手工确认到账（manual）／官方账单 CSV 导入（csv）。
// 一号一记：同 (method, orderNo) 去重；matchedOrderId 标记已核销订单（一号一钥）。
// 原子写＋0600；损坏时 fail-closed（返回空台账），绝不把坏数据当可信到账。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const METHODS = new Set(['wechat', 'alipay']);

function createPayLedger({ dir, log = () => {}, clock = Date.now }) {
  const file = path.join(dir, 'pay-ledger.json');
  let store = { seq: 0, entries: [] };
  function load() {
    try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && Array.isArray(j.entries)) { store = { seq: Number(j.seq) || 0, entries: j.entries }; } } catch (e) { store = { seq: 0, entries: [] }; }
  }
  // 跨实例重读（秒审与队列共用同一台账文件，读取前刷新避免陈旧视图）。
  function reload() { load(); return true; }
  function save() {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store));
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (e) {}
  }
  load();

  function normOrderNo(v) { return String(v || '').trim(); }
  function findKey(method, orderNo) { return store.entries.findIndex((e) => e.method === method && e.orderNo === orderNo); }

  // 记一笔到账：金额>0、方式白名单、订单号 1-128 位；重复同单号返回已存在。
  function add(input, by, now) {
    const at = now != null ? now : clock();
    const method = String(input && input.method || '').trim().toLowerCase();
    const orderNo = normOrderNo(input && input.orderNo);
    const amount = Number(input && input.amount);
    if (!METHODS.has(method)) return { ok: false, code: 'VALIDATION', msg: '支付方式不正确。' };
    if (!orderNo || orderNo.length > 128 || /[\x00-\x1f\x7f]/.test(orderNo)) return { ok: false, code: 'VALIDATION', msg: '订单号不正确。' };
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100000) return { ok: false, code: 'VALIDATION', msg: '金额不正确。' };
    const dup = findKey(method, orderNo);
    if (dup >= 0) return { ok: true, exists: true, entry: store.entries[dup] };
    const entry = {
      id: 'led_' + crypto.randomBytes(8).toString('hex'), seq: ++store.seq,
      method, orderNo, amount, source: input.source === 'csv' ? 'csv' : 'manual',
      remark: String(input.remark || '').slice(0, 200), by: String(by || ''), at,
      matchedOrderId: null, matchedAt: null,
    };
    store.entries.push(entry);
    save();
    log({ ev: 'pay-ledger-add', ledgerId: entry.id, method, amount, source: entry.source, by });
    return { ok: true, entry };
  }

  function list(sinceSeq, limit) {
    const after = Number(sinceSeq) || 0;
    const lim = Math.min(500, Math.max(1, Number(limit) || 200));
    const entries = store.entries.filter((e) => e.seq > after).slice(-lim);
    return { entries, nextSeq: entries.length ? entries[entries.length - 1].seq : after };
  }

  function get(id) { return store.entries.find((e) => e.id === id) || null; }
  function byOrderNo(method, orderNo) {
    const i = findKey(method, normOrderNo(orderNo));
    return i >= 0 ? store.entries[i] : null;
  }

  // 未核销、金额一致、可匹配订单的台账条目（仅给队列/秒审做匹配，不进用户响应）。
  function findUnmatched(method, amount, now) {
    return store.entries.find((e) => !e.matchedOrderId && e.method === method && e.amount === Number(amount));
  }

  function markMatched(entryId, orderId, now) {
    const e = get(entryId);
    if (!e) return false;
    if (orderId == null) { e.matchedOrderId = null; e.matchedAt = null; save(); return true; } // 回滚核销（裁定失败退回）
    if (e.matchedOrderId && e.matchedOrderId !== orderId) return false; // 一号一钥
    e.matchedOrderId = orderId; e.matchedAt = now != null ? now : clock();
    save();
    log({ ev: 'pay-ledger-matched', ledgerId: entryId, orderId });
    return true;
  }

  return Object.freeze({ add, list, get, byOrderNo, findUnmatched, markMatched, reload, _file: file, _entries: () => store.entries.slice() });
}

module.exports = { createPayLedger };
