'use strict';
// 可信到账台账（V2 方案 B，2026-11-20）：收款记录正本，供到账核验匹配。
// 条目来源：站长手工确认到账（manual）／官方账单 CSV 导入（csv）。
// 一号一记：同 (method, orderNo) 去重；matchedOrderId 标记已核销订单（一号一钥）。
// 原子写＋0600；损坏时拒绝读写，绝不拿空表覆盖坏账，也不把陈旧内存当作收款凭据。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const METHODS = new Set(['wechat', 'alipay']);

// 三处共用同一核对条件：不按金额猜单，不把同号不同金额当成已付款。
// 调用方在每轮同步处理前 reload；此处只读，不改变订单或台账。
function exactReceipt(ledger, order) {
  if (!order || typeof order.id !== 'string' || !order.id || !METHODS.has(order.method) ||
      typeof order.orderNo !== 'string' || !order.orderNo.trim() || !Number.isFinite(order.amount) || order.amount <= 0) return null;
  const entry = ledger.byOrderNo(order.method, order.orderNo);
  return entry && entry.orderNo === order.orderNo && entry.amount === order.amount && entry.method === order.method &&
    (entry.matchedOrderId === null || entry.matchedOrderId === order.id) ? entry : null;
}

function validStore(j) {
  if (!j || !Array.isArray(j.entries) || !Number.isSafeInteger(j.seq) || j.seq !== j.entries.length) return false;
  const ids = new Set(), keys = new Set();
  return j.entries.every((e, i) => {
    if (!e || e.seq !== i + 1 || typeof e.id !== 'string' || !e.id || !METHODS.has(e.method) ||
        typeof e.orderNo !== 'string' || !e.orderNo || e.orderNo !== e.orderNo.trim() ||
        !Number.isFinite(e.amount) || e.amount <= 0 || e.amount > 100000) return false;
    const key = e.method + ':' + e.orderNo;
    if (ids.has(e.id) || keys.has(key)) return false;
    ids.add(e.id); keys.add(key);
    return e.matchedOrderId === null ? e.matchedAt === null :
      typeof e.matchedOrderId === 'string' && !!e.matchedOrderId && Number.isFinite(e.matchedAt);
  });
}

function createPayLedger({ dir, log = () => {}, clock = Date.now }) {
  const file = path.join(dir, 'pay-ledger.json');
  let store = { seq: 0, entries: [] };
  // 秒审与队列会各自创建实例。每次写前现读，避免旧快照抹掉另一实例的核销。
  // 单进程同步写，rename 成功才发布新内存；未保存的候选不可参与下一次匹配。
  let seenFile = false;
  function reload() {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      seenFile = true;
      const j = JSON.parse(raw);
      if (!validStore(j)) throw new Error('invalid-ledger');
      store = j;
      return true;
    } catch (e) {
      store = { seq: 0, entries: [] };
      if (e.code === 'ENOENT' && !seenFile) return true;
      log({ ev: 'pay-ledger-read-failed', code: e.code || 'INVALID_LEDGER' });
      return false;
    }
  }
  function save(next) {
    const tmp = file + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, file);
      store = next;
      seenFile = true;
      return true;
    } catch (e) {
      log({ ev: 'pay-ledger-write-failed', code: e.code || 'IO' });
      return false;
    }
  }
  reload();
  const unavailable = Object.freeze({ ok: false, code: 'PAY_LEDGER_UNAVAILABLE', msg: '到账台账暂不可用，未确认入账。' });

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
    if (!reload()) return unavailable;
    const dup = findKey(method, orderNo);
    if (dup >= 0 && store.entries[dup].amount !== amount) return { ok: false, code: 'PAY_AMOUNT_CONFLICT', msg: '同一单号的到账金额不一致，请人工核对。' };
    if (dup >= 0) return { ok: true, exists: true, entry: store.entries[dup] };
    const entry = {
      id: 'led_' + crypto.randomBytes(8).toString('hex'), seq: store.seq + 1,
      method, orderNo, amount, source: input.source === 'csv' ? 'csv' : 'manual',
      remark: String(input.remark || '').slice(0, 200), by: String(by || ''), at,
      matchedOrderId: null, matchedAt: null,
    };
    if (!save({ seq: entry.seq, entries: store.entries.concat(entry) })) return unavailable;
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

  // 保留旧查询接口；只可辅助人工查找，不得作为核验或自动审核的依据。
  function findUnmatched(method, amount, now) {
    return store.entries.find((e) => !e.matchedOrderId && e.method === method && e.amount === Number(amount));
  }

  function markMatched(entryId, orderId, now) {
    if (!reload()) return false;
    const e = get(entryId);
    if (!e) return false;
    if (orderId != null && (typeof orderId !== 'string' || !orderId)) return false;
    if (e.matchedOrderId === orderId) return true; // 重试不改首个核销时间
    if (orderId != null && (e.matchedOrderId || store.entries.some((row) => row.matchedOrderId === orderId))) return false;
    const next = { ...e, matchedOrderId: orderId ?? null, matchedAt: orderId == null ? null : (now ?? clock()) };
    if (!save({ seq: store.seq, entries: store.entries.map((row) => row === e ? next : row) })) return false;
    if (orderId != null) log({ ev: 'pay-ledger-matched', ledgerId: entryId, orderId });
    return true;
  }

  return Object.freeze({ add, list, get, byOrderNo, findUnmatched, markMatched, reload, _file: file, _entries: () => store.entries.slice() });
}

module.exports = { createPayLedger, exactReceipt };
