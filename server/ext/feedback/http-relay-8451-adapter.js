'use strict';
/**
 * 8451 现行契约适配器（round4 隔离候选，未部署）。
 * 实测契约（东京 relay.cjs 806a7047…，2026-12-29 只读核）：
 *   POST /relay (或 /)  Authorization: Bearer <apiKey>
 *                       Idempotency-Key: <reference UUIDv4>
 *                       body {to,reference,subject,type,title,description,contact,attachment}
 *                       -> 202 {ok:true,id:reference,state:'accepted'}（无 reference/providerId 字段）
 *   GET  /status?reference=<id>  Authorization: Bearer <apiKey>
 *                       -> 200 {ok:true,id,inbox,state,acceptedAt,deliveredAt,inboxAt}
 * apiKey/allowedTo 只由接线方注入（部署配置），不落盘/不进日志/不进响应；
 * allowedTo 不得写进四端/官网文案。providerId 8451 不回传：本适配器回
 * providerId:null，上层 reconcile 须对 http-relay-8451 豁免
 * accepted-without-provider-id，或先给 8451 响应补 providerId 再开对账。
 */
function clean(v, max) { return String(v || '').replace(/[\r\n]+/g, ' ').slice(0, max); }

function createHttpRelay8451Transport(opts) {
  opts = opts || {};
  const endpoint = opts.endpoint || 'http://127.0.0.1:8451/relay';
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  return {
    name: 'http-relay-8451',
    providerIdOptional: true, // 8451 成功不回 providerId，reconcile 豁免（round5）
    async send(message) {
      if (!fetchImpl || !opts.allowedTo || typeof opts.apiKeyProvider !== 'function') {
        return { ok: false, code: 'RELAY_NOT_CONFIGURED' };
      }
      const apiKey = await opts.apiKeyProvider();
      if (!apiKey) return { ok: false, code: 'RELAY_NOT_CONFIGURED' };
      const content = String(message.content || '');
      const payload = {
        to: opts.allowedTo,
        reference: message.reference,
        subject: 'QFRemote 用户反馈',
        type: clean(message.platform || message.source || 'feedback', 40) || 'feedback',
        title: clean(content, 100) || '用户反馈',
        description: [
          content, '', '——',
          '来源：' + (message.platform || '-') + ' / ' + (message.source || '-'),
          '版本：' + (message.appVersion || '-'),
          '提交时间：' + (message.submittedAt || '-'),
          '反馈编号：' + message.reference,
        ].join('\n').slice(0, 4000),
        contact: clean(message.contact, 200),
        attachment: message.attachment || null,
      };
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + apiKey,
          'Idempotency-Key': message.reference,
        },
        body: JSON.stringify(payload),
      });
      let body = null;
      try { body = await res.json(); } catch (e) {}
      if (!res.ok || !body || body.ok !== true) {
        return { ok: false, code: 'relay-http-' + (res.status || 'error') +
          (body && body.code ? ':' + clean(body.code, 40) : '') };
      }
      // 8451 回 id（=reference），不回 reference 字段：同号以 id 为准。
      if (body.id !== message.reference) {
        return { ok: true, reference: body.id || '', providerId: null };
      }
      return { ok: true, reference: body.id, providerId: body.providerId || null,
               relayState: body.state || null, duplicate: !!body.duplicate };
    },
  };
}

/**
 * 8451 /status -> round3 probe 接口。
 * 注意：inboxProbe=off 时 inbox 恒 false、state 至多 delivered；
 * 此时 found=false 不等于未送达，probeEnabled 必须保持关，
 * 直到 IMAP inboxProbe 真配置或改以 delivered 为对账等级。
 */
function createHttpRelay8451Probe(opts) {
  opts = opts || {};
  const base = (opts.baseUrl || 'http://127.0.0.1:8451').replace(/\/$/, '');
  const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  return {
    name: 'http-relay-8451-status',
    async check({ reference }) {
      if (!fetchImpl || typeof opts.apiKeyProvider !== 'function') {
        return { found: false, reference, status: 'probe-not-configured' };
      }
      const apiKey = await opts.apiKeyProvider();
      const res = await fetchImpl(base + '/status?reference=' + encodeURIComponent(reference), {
        headers: { Authorization: 'Bearer ' + apiKey },
      });
      let body = null;
      try { body = await res.json(); } catch (e) {}
      if (!res.ok || !body || body.ok !== true) {
        return { found: false, reference, status: 'status-http-' + (res.status || 'error') };
      }
      return { found: body.inbox === true, reference: body.id,
               status: body.state || null, inbox: body.inbox === true };
    },
  };
}

module.exports = { createHttpRelay8451Transport, createHttpRelay8451Probe };
