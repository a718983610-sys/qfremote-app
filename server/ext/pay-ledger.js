'use strict';
// 可信到账台账（V2 方案 B，2026-12-13 补入仓）：追加式台账（JSONL，一行一条），
// 支持单笔导入与官方账单 CSV 批量导入（GBK→UTF-8 解码由调用方完成，见 server.js）。
// 匹配口径：订单号归一化（去非字母数字、统一小写）相等；订单与账单都带金额时
// 金额必须相等（0.01 元容差）；账单缺金额时按订单号单因子匹配（记 matchLevel）。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function normKey(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^0-9a-z]/g, ''); }

function createPayLedger({ dir, log }) {
  const file = path.join(dir, 'pay-ledger.jsonl');
  const lg = log || (() => {});
  function load() {
    try {
      return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
    } catch (e) { return []; }
  }
  function append(bill) {
    try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(file, JSON.stringify(bill) + '\n'); return true; }
    catch (e) { try { lg({ ev: 'pay-ledger-append-failed', err: String(e && e.message) }); } catch (e2) {} return false; }
  }
  function addBill(input, now, by) {
    const orderNo = String((input && input.orderNo) || '').trim();
    if (orderNo.length < 4 || orderNo.length > 64) return { ok: false, code: 'VALIDATION', msg: '订单号须为 4-64 字符。' };
    const amountRaw = (input && input.amount) == null || String(input.amount).trim() === '' ? null : Number(input.amount);
    if (amountRaw !== null && (!Number.isFinite(amountRaw) || amountRaw <= 0)) return { ok: false, code: 'VALIDATION', msg: '金额须为正数。' };
    const bill = {
      id: 'bl_' + crypto.randomBytes(6).toString('hex'),
      orderNo, key: normKey(orderNo),
      amount: amountRaw === null ? null : Math.round(amountRaw * 100) / 100,
      payer: String((input && input.payer) || '').slice(0, 64),
      remark: String((input && input.remark) || '').slice(0, 200),
      at: now, by: by || null, source: 'manual',
    };
    if (!append(bill)) return { ok: false, code: 'IO', msg: '台账写入失败，请稍后再试。' };
    try { lg({ ev: 'pay-bill-added', billId: bill.id, orderNoTail: orderNo.slice(-4) }); } catch (e) {}
    return { ok: true, bill };
  }
  // 官方账单 CSV（UTF-8 文本）：按列名模糊定位 金额/订单号/收支 列，只导入收入行。
  // 列名匹配容差大（各银行口径不一），匹配不到的列宁可不导，不猜测。
  function importCsv(csvText, now, by) {
    const text = String(csvText || '').trim();
    if (!text) return { ok: false, code: 'VALIDATION', msg: '账单文本为空。' };
    const lines = text.split(/\r?\n/).filter(Boolean);
    const header = (lines[0] || '').split(',').map((h) => h.trim());
    if (header.length < 2) return { ok: false, code: 'VALIDATION', msg: '账单表头不可解析。' };
    const idx = (names) => { for (const n of names) { const i = header.findIndex((h) => h.includes(n)); if (i >= 0) return i; } return -1; };
    const ciAmt = idx(['金额']);
    if (ciAmt < 0) return { ok: false, code: 'VALIDATION', msg: '账单缺少金额列，无法导入。' };
    const ciNo = idx(['订单号', '交易单号', '商户单号', '商户订单号', '订单编号']);
    const ciType = idx(['收/支', '收支', '交易类型', '资金流向']);
    let added = 0, skipped = 0;
    for (let i = 1; i < lines.length; i++) {
      const cells = lines[i].split(',').map((c) => c.trim());
      if (cells.length <= Math.max(ciAmt, ciNo < 0 ? 0 : ciNo)) { skipped++; continue; }
      const amtRaw = parseFloat(String(cells[ciAmt]).replace(/[￥¥,元\s]/g, ''));
      if (!Number.isFinite(amtRaw) || amtRaw <= 0) { skipped++; continue; }
      if (ciType >= 0 && /支出/.test(cells[ciType]) && !/收入/.test(cells[ciType])) { skipped++; continue; }
      const orderNo = ciNo >= 0 ? String(cells[ciNo]).trim() : '';
      if (orderNo.length < 4 || orderNo.length > 64) { skipped++; continue; }
      const r = addBill({ orderNo, amount: amtRaw }, now, by);
      if (r.ok) added++; else skipped++;
    }
    try { lg({ ev: 'pay-bills-csv-imported', added, skipped, by }); } catch (e) {}
    return { ok: true, added, skipped };
  }
  function list(limit) {
    const all = load();
    return all.slice(-Math.min(200, Math.max(1, Number(limit) || 50))).reverse();
  }
  // 到账匹配：最新一笔为准。订单号归一化相等；金额都带时必须相等（0.01 容差）。
  function findMatches(o) {
    if (!o || !o.orderNo) return null;
    const k = normKey(o.orderNo);
    const bills = load();
    for (let i = bills.length - 1; i >= 0; i--) {
      const b = bills[i];
      if (b.key !== k) continue;
      if (b.amount != null && o.amount != null && Math.abs(b.amount - o.amount) > 0.011) continue;
      return { bill: b, matchLevel: (b.amount != null && o.amount != null) ? 'orderNo+amount' : 'orderNo' };
    }
    return null;
  }
  return { addBill, importCsv, list, findMatches, _file: file };
}
module.exports = { createPayLedger, normKey };
