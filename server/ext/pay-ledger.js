'use strict';
/*
 * QFRemote 密钥销售 AI 自动审核升级 V2（方案 B）· B 线
 * 可信收款台账 pay-ledger
 * ================================================================
 * 只在沙箱工作，绝不碰生产。文件：pay-ledger.json（0600，
 * tmp+rename 原子落盘，与 orders-pay.json 同目录、同备份策略）。
 *
 * 记录字段：
 *   { id, channel, payee, amountCents, providerTxId, paidAt,
 *     source(manual-confirm|bill-import), sourceRef, confirmedBy,
 *     confirmedAt, orderId(null 待占用), createdAt }
 * 去重键：channel＋payee＋providerTxId（插入前查，重复返回已有
 * 记录 duplicated:true，不建第二条）。
 * 占用与发钥同一事务的上游：匹配成功后由 pay-verify-queue 在同一
 * 轮 tick 内完成 occupy → markPaymentVerified → issueKeyIfVerified。
 * 导入账单后不自动发钥（调用方调 queue.retryUnverified）。
 * 金额一律整数分，全链路不许浮点比较。
 *
 * 损坏处置（fail-closed，与 orders-core FIX-B1-3 同口径）：
 * 台账文件存在但解析失败/形状非法时构造函数直接抛错，绝不以空表
 * 启动覆写——台账是钱的记录，丢一条即对不上账。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CHANNELS = ['wechat', 'alipay'];

function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
}

function createPayLedger(opts) {
  const o = opts || {};
  if (!o.dir) throw new Error('pay-ledger: dir is required');
  const dir = o.dir;
  const log = o.log || (() => {});
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'pay-ledger.json');

  let store = { version: 1, records: [], imports: [] };
  (function load() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (e) {
      if (e && e.code === 'ENOENT') { save(); return; } // 首启：先落空表再回执
      throw new Error('pay-ledger: 台账文件不可读: ' + String(e && e.message || e));
    }
    let v = null;
    try { v = JSON.parse(raw); } catch (e) {
      throw new Error('pay-ledger: 台账文件解析失败，拒绝以空表启动: ' + String(e && e.message || e));
    }
    if (!v || typeof v !== 'object' || !Array.isArray(v.records)) {
      throw new Error('pay-ledger: 台账文件形状非法（records 不是数组），拒绝以空表启动');
    }
    store = v;
    if (!Array.isArray(store.imports)) store.imports = [];
  })();

  function save() {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(store, null, 1), { mode: 0o600 });
    try { const fd = fs.openSync(tmp, 'r'); try { fs.fsyncSync(fd); } catch (e) {} fs.closeSync(fd); } catch (e) {}
    fs.renameSync(tmp, file);
    try { const dfd = fs.openSync(dir, 'r'); try { fs.fsyncSync(dfd); } catch (e) {} fs.closeSync(dfd); } catch (e) {}
  }

  function dedupKey(channel, payee, providerTxId) {
    return [channel, payee || '', providerTxId].join('|');
  }
  function recordIdFor(channel, payee, providerTxId) {
    // 确定性 id：同一去重键恒为同一条记录，崩溃重试也不会建出第二条。
    return 'led_' + sha256Hex(dedupKey(channel, payee, providerTxId)).slice(0, 24);
  }
  function findByKey(channel, payee, providerTxId) {
    const id = recordIdFor(channel, payee, providerTxId);
    return store.records.find((r) => r.id === id) || null;
  }
  function validAmountCents(n) {
    return Number.isSafeInteger(n) && n > 0;
  }

  // 站长在管理页「确认到账」（主路径）。source 恒为 manual-confirm。
  function recordManualConfirm(input) {
    const inp = input || {};
    const channel = String(inp.channel || '');
    const payee = inp.payee == null ? '' : String(inp.payee);
    const amountCents = inp.amountCents;
    const providerTxId = String(inp.providerTxId || '').trim();
    const paidAt = inp.paidAt;
    if (CHANNELS.indexOf(channel) < 0 || !validAmountCents(amountCents) ||
        !providerTxId || !Number.isFinite(paidAt)) {
      return { ok: false, code: 'VALIDATION', msg: 'channel/amountCents/providerTxId/paidAt 不正确。' };
    }
    const existed = findByKey(channel, payee, providerTxId);
    if (existed) {
      if (existed.amountCents !== amountCents || existed.paidAt !== paidAt) return {ok:false,code:'LEDGER_CONFLICT',msg:'该交易已有不同到账记录，请先人工核对原记录，未覆盖。'};
      return { ok: true, record: existed, duplicated: true };
    }
    const nowMs = Number.isFinite(inp.now) ? inp.now : Date.now();
    const rec = {
      id: recordIdFor(channel, payee, providerTxId),
      channel, payee, amountCents, providerTxId, paidAt,
      source: 'manual-confirm',
      sourceRef: inp.sourceRef != null ? String(inp.sourceRef) : null,
      confirmedBy: inp.confirmedBy != null ? String(inp.confirmedBy) : null,
      confirmedAt: nowMs,
      orderId: null,
      createdAt: nowMs,
    };
    store.records.push(rec);
    save();
    try { log({ ev: 'pay-ledger-manual-confirm', recordId: rec.id, channel, amountCents, providerTxIdTail: providerTxId.slice(-4), confirmedBy: rec.confirmedBy }); } catch (e) {}
    return { ok: true, record: rec, duplicated: false };
  }

  // 占用：未占用则占；已占用返回 ALREADY_OCCUPIED（带占单方 orderId）；
  // 同一单重复占返回 duplicated:true（崩溃重试幂等）。
  function occupy(recordId, orderId) {
    const rec = store.records.find((r) => r.id === recordId) || null;
    if (!rec) return { ok: false, code: 'NOT_FOUND', msg: '台账记录不存在。' };
    if (!orderId) return { ok: false, code: 'VALIDATION', msg: 'orderId 不能为空。' };
    if (rec.orderId && rec.orderId !== orderId) {
      return { ok: false, code: 'ALREADY_OCCUPIED', orderId: rec.orderId };
    }
    if (rec.orderId === orderId) return { ok: true, record: rec, duplicated: true };
    rec.orderId = orderId;
    save();
    try { log({ ev: 'pay-ledger-occupied', recordId: rec.id, orderId }); } catch (e) {}
    return { ok: true, record: rec, duplicated: false };
  }

  // 匹配：金额全等、paidAt 在 [afterTs, beforeTs] 内（beforeTs 默认
  // afterTs+24h）。payee：调用方给了且记录也有值时须全等；任一为空
  // 时不拿 payee 卡匹配（调用方无基准时不误杀）。候选优先取未占用
  // 的；若只有已被他单占用的，照常返回、由 occupy 挡下（调用方按
  // ALREADY_OCCUPIED 走异常流程）；若已有被本单占用的，优先返回它
  // （崩溃夹在占用与发钥之间的幂等重跑）。
  function findMatch(q) {
    const query = q || {};
    const afterTs = Number.isFinite(query.afterTs) ? query.afterTs : 0;
    const beforeTs = Number.isFinite(query.beforeTs) ? query.beforeTs : afterTs + 24 * 3600 * 1000;
    const cands = store.records.filter((r) => {
      if (query.channel && r.channel !== query.channel) return false;
      if (query.amountCents != null && r.amountCents !== query.amountCents) return false;
      if (query.providerTxId && r.providerTxId !== query.providerTxId) return false;
      if (query.payee && r.payee !== query.payee) return false;
      if (!(r.paidAt >= afterTs && r.paidAt <= beforeTs)) return false;
      return true;
    });
    if (!cands.length) return null;
    cands.sort((a, b) => {
      const aOwn = query.orderId && a.orderId === query.orderId ? 0 : (a.orderId ? 2 : 1);
      const bOwn = query.orderId && b.orderId === query.orderId ? 0 : (b.orderId ? 2 : 1);
      if (aOwn !== bOwn) return aOwn - bOwn;
      return a.paidAt - b.paidAt;
    });
    return cands[0];
  }

  function get(recordId) {
    return store.records.find((r) => r.id === recordId) || null;
  }

  // admin 侧列表：按 paidAt 倒序，limit 默认 50。
  function list(limit) {
    const lim = Math.min(200, Math.max(1, Number(limit) || 50));
    const sorted = store.records.slice().sort((a, b) => b.paidAt - a.paidAt);
    return { records: sorted.slice(0, lim), total: store.records.length };
  }

  // ---------- 官方账单 CSV 导入（辅路径） ----------
  function parseCsv(text) {
    const s = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [], cur = '', inQ = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (inQ) {
        if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
        else cur += c;
      } else if (c === '"') inQ = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n') { row.push(cur); cur = ''; rows.push(row); row = []; }
      else if (c === '\r') { /* 随 \n 处理 */ }
      else cur += c;
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }
  function normHeader(h) {
    return String(h || '').replace(/[\s　]/g, '').replace(/（/g, '(').replace(/）/g, ')');
  }
  function colIdx(headers, names) {
    for (let i = 0; i < headers.length; i++) {
      const h = normHeader(headers[i]);
      for (const n of names) if (h.indexOf(n) >= 0) return i;
    }
    return -1;
  }
  function parseAmountCents(s) {
    const t = String(s || '').replace(/[¥￥,\s]/g, '').trim();
    if (!t) return null;
    const n = Number(t);
    if (!Number.isFinite(n) || n <= 0) return null;
    const cents = Math.round(n * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0) return null;
    return cents;
  }
  function parsePaidAt(s) {
    const m = String(s || '').trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
    if (!m) return null;
    const t = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
    return Number.isFinite(t) ? t : null;
  }
  function cell(row, idx) {
    if (idx < 0 || idx >= row.length) return '';
    return String(row[idx] == null ? '' : row[idx]).trim();
  }

  // 微信官方账单列：交易时间/交易对方/收/支/金额(元)/当前状态/交易单号。
  // 支付宝官方账单列：交易号/付款时间（无则交易创建时间）/交易对方/
  // 收/支/金额（元）/交易状态。支付宝文件常带账号说明前导行，表头行
  // 靠扫描定位，不假定行号。只收「收入」且状态含「成功」的行；其余
  // 行计 skipped（坏行同时进 errors，errors 上限 100 条）。
  function importBillCsv(csvText, opts) {
    const o2 = opts || {};
    const fileSha256 = sha256Hex(csvText);
    const nowMs = Number.isFinite(o2.now) ? o2.now : Date.now();
    const rows = parseCsv(csvText);
    let headerIdx = -1, channel = null;
    for (let i = 0; i < rows.length; i++) {
      const hs = rows[i].map(normHeader);
      const hasTx = hs.some((h) => h.indexOf('交易单号') >= 0);
      const hasTx2 = hs.some((h) => h.indexOf('交易号') >= 0);
      const hasAmt = hs.some((h) => h.indexOf('金额') >= 0);
      if (hasAmt && (hasTx || hasTx2)) { headerIdx = i; channel = hasTx ? 'wechat' : 'alipay'; break; }
    }
    if (headerIdx < 0) {
      return { ok: false, code: 'CSV_HEADER_NOT_FOUND', msg: '未识别到官方账单表头（须含交易单号/交易号与金额列）。', imported: 0, skipped: 0, errors: [{ row: 0, reason: 'header_not_found' }], fileSha256 };
    }
    const headers = rows[headerIdx];
    const cTx = colIdx(headers, channel === 'wechat' ? ['交易单号'] : ['交易号']);
    const cAmt = colIdx(headers, ['金额']);
    const cTime = channel === 'wechat'
      ? colIdx(headers, ['交易时间'])
      : (colIdx(headers, ['付款时间']) >= 0 ? colIdx(headers, ['付款时间']) : colIdx(headers, ['交易创建时间']));
    const cPayee = colIdx(headers, ['交易对方']);
    const cDir = colIdx(headers, ['收/支']);
    const cStatus = colIdx(headers, channel === 'wechat' ? ['当前状态'] : ['交易状态']);
    if ([cTx,cAmt,cTime,cDir,cStatus].some(index => index < 0)) return {ok:false,code:'CSV_REQUIRED_COLUMNS',msg:'账单缺少交易、金额、时间、收支或状态列，未导入。',imported:0,skipped:0,errors:[{row:headerIdx+1,reason:'missing_required_columns'}]};
    let imported = 0, skipped = 0;
    const errors = [];
    const pushErr = (rowNo, reason) => { if (errors.length < 100) errors.push({ row: rowNo, reason }); };
    for (let i = headerIdx + 1; i < rows.length; i++) {
      const row = rows[i];
      if (!row.some((c) => String(c == null ? '' : c).trim() !== '')) continue; // 全空行不计
      const rowNo = i + 1;
      const providerTxId = cell(row, cTx);
      const amountCents = parseAmountCents(cell(row, cAmt));
      const paidAt = parsePaidAt(cell(row, cTime));
      const counterparty = cell(row, cPayee);
      const payee = String((o2.payees && o2.payees[channel]) || o2.payee || '');
      const dirVal = cell(row, cDir);
      const statusVal = cell(row, cStatus);
      if (!providerTxId || amountCents == null || paidAt == null) {
        skipped++;
        pushErr(rowNo, !providerTxId ? 'missing_tx_id' : (amountCents == null ? 'bad_amount' : 'bad_time'));
        continue;
      }
      if (dirVal !== '收入') { skipped++; pushErr(rowNo, 'not_confirmed_income'); continue; } // 支出行不入库
      if (dirVal && dirVal.indexOf('收') < 0) { skipped++; pushErr(rowNo, 'bad_direction'); continue; }
      if (!['交易成功','支付成功','收款成功','已收款','交易完成'].includes(statusVal)) { skipped++; pushErr(rowNo, 'not_settled_success'); continue; } // 非成功状态不入库
      if (findByKey(channel, payee, providerTxId)) { skipped++; continue; } // 去重：已入库
      const rec = {
        id: recordIdFor(channel, payee, providerTxId),
        channel, payee, amountCents, providerTxId, paidAt,
        counterparty,
        source: 'bill-import',
        sourceRef: fileSha256,
        confirmedBy: o2.importedBy != null ? String(o2.importedBy) : null,
        confirmedAt: nowMs,
        orderId: null,
        createdAt: nowMs,
      };
      store.records.push(rec);
      imported++;
    }
    store.imports.push({
      fileSha256, fileName: o2.fileName != null ? String(o2.fileName) : null,
      importedBy: o2.importedBy != null ? String(o2.importedBy) : null,
      importedAt: nowMs, imported, skipped,
    });
    save();
    try { log({ ev: 'pay-ledger-bill-import', channel, fileSha256: fileSha256.slice(0, 12), imported, skipped, importedBy: o2.importedBy || null }); } catch (e) {}
    return { ok: true, imported, skipped, errors, fileSha256 };
  }

  return {
    filePath: file,
    recordManualConfirm, occupy, findMatch, importBillCsv, list, get,
  };
}

module.exports = { createPayLedger };
