'use strict';
/**
 * 反馈表单显示编号适配层（round5 隔离候选，未部署、表单默认关）。
 * 四端/官网共用语义：只认服务端返回的同号三字段 id/feedbackId/reference，
 * 三者缺一或不一致时绝不显示/编造编号，显式报编号不一致待核查。
 * 文案纪律：relayed-same-id 只说「已受理」（中继 accepted），不说已送达/
 * 已进收件箱（inboxProbe=off 时无此证据）；relay-failed/disabled/mismatch
 * 明示转发未成功、编号已记录待处理。本文件不含任何邮箱地址/发信链接，
 * 反馈只经服务端窗口转发。匿名 claimToken 由调用方存本机，查询时带回；
 * 登录态查询靠会话 cookie，编号查询仅本人可见（服务端 NOT_FOUND 不区分）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.QFFeedbackForm = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /** 校验同号三字段；返回 {ok, displayId} 或显式错误，displayId 永不编造。
   *  502 RELAY_FAILED 同样带三字段同号（已落盘、转发失败），认号不认送达。 */
  function parseFeedbackId(body) {
    if (!body || (body.ok !== true && body.code !== 'RELAY_FAILED')) {
      return { ok: false, code: 'NOT_OK', displayId: null };
    }
    const ids = [body.id, body.feedbackId, body.reference];
    if (ids.some(v => typeof v !== 'string' || !UUID_RE.test(v))) {
      return { ok: false, code: 'FEEDBACK_ID_MISSING', displayId: null };
    }
    if (!(ids[0] === ids[1] && ids[1] === ids[2])) {
      return { ok: false, code: 'FEEDBACK_ID_MISMATCH', displayId: null };
    }
    return { ok: true, displayId: ids[0] };
  }

  const RELAY_TEXT = {
    'relayed-same-id': '已受理，正在处理。',
    'relay-failed': '转发未成功，已记录待处理，请保留编号稍后查询。',
    'relay-disabled': '转发暂未开启，已记录待处理，请保留编号稍后查询。',
    'relay-id-mismatch': '转发编号核对不一致，已记录待人工核查，请保留编号。',
    'pending': '已记录，转发处理中，请保留编号稍后查询。',
  };

  /** 提交响应 -> 视图模型 {state, displayId, headline, detail, claimToken?} */
  function submitView(body) {
    if (!body || typeof body !== 'object') {
      return { state: 'error', displayId: null, headline: '提交失败',
               detail: '没有收到服务器响应，请稍后重试。' };
    }
    if (body.ok !== true && body.code !== 'RELAY_FAILED') {
      if (body.code === 'FEEDBACK_FORM_CLOSED') {
        return { state: 'closed', displayId: null, headline: '反馈表单暂未开放',
                 detail: '先在本机记下版本、时间和复现步骤，开放后再提交。' };
      }
      if (body.code === 'RATE_LIMITED') {
        return { state: 'error', displayId: null, headline: '提交过于频繁',
                 detail: '请稍后再试。' };
      }
      return { state: 'error', displayId: null, headline: '提交失败',
               detail: String(body.msg || '请检查填写内容后重试。') };
    }
    const parsed = parseFeedbackId(body);
    if (!parsed.ok) {
      return { state: 'id-mismatch', displayId: null, headline: '编号核对不一致',
               detail: '服务器返回的编号不一致，未显示编号，请稍后重试或联系客服核查。' };
    }
    const relayStatus = String(body.relayStatus || 'pending');
    const relayOk = relayStatus === 'relayed-same-id';
    const view = {
      state: relayOk ? 'accepted' : 'recorded-relay-pending',
      displayId: parsed.displayId,
      relayStatus,
      headline: '反馈已收到',
      detail: '反馈编号：' + parsed.displayId + '。' +
              (RELAY_TEXT[relayStatus] || RELAY_TEXT.pending),
    };
    if (typeof body.claimToken === 'string' && body.claimToken) view.claimToken = body.claimToken;
    return view;
  }

  /** 查询响应 -> 视图模型；404 一律通用文案，不区分不存在/非本人。 */
  function lookupView(body) {
    if (!body || body.ok !== true) {
      return { state: 'not-found', displayId: null, headline: '未找到该编号的反馈',
               detail: '请确认编号无误，并用提交时的账号或本机记录查询。' };
    }
    const parsed = parseFeedbackId(body);
    if (!parsed.ok) {
      return { state: 'id-mismatch', displayId: null, headline: '编号核对不一致',
               detail: '服务器返回的编号不一致，未显示详情。' };
    }
    const relayStatus = String(body.relayStatus || 'pending');
    return {
      state: 'found', displayId: parsed.displayId, relayStatus,
      headline: '反馈编号：' + parsed.displayId,
      detail: RELAY_TEXT[relayStatus] || RELAY_TEXT.pending,
      content: String(body.content || ''),
      submittedAt: String(body.submittedAt || ''),
    };
  }

  function renderViewHtml(view) {
    const idAttr = view.displayId ? ' data-feedback-id="' + esc(view.displayId) + '"' : '';
    return '<div class="qf-feedback-result" data-state="' + esc(view.state) + '"' + idAttr + '>' +
      '<p class="qf-feedback-headline">' + esc(view.headline) + '</p>' +
      '<p class="qf-feedback-detail">' + esc(view.detail) + '</p></div>';
  }

  async function submitFeedback(opts) {
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) return submitView(null);
    let body = null;
    try {
      const res = await fetchImpl(opts.endpoint || '/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(opts.payload || {}),
      });
      body = await res.json().catch(() => null);
    } catch (e) { body = null; }
    const view = submitView(body);
    // 匿名查询凭据只存本机（调用方注入 storage），不进 URL、不外发。
    if (view.displayId && view.claimToken && opts.storage &&
        typeof opts.storage.setItem === 'function') {
      try { opts.storage.setItem('qfFeedbackClaim:' + view.displayId, view.claimToken); } catch (e) {}
    }
    return view;
  }

  async function lookupFeedback(opts) {
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) return lookupView(null);
    const headers = {};
    let claim = opts.claimToken || null;
    if (!claim && opts.storage && typeof opts.storage.getItem === 'function') {
      try { claim = opts.storage.getItem('qfFeedbackClaim:' + opts.id); } catch (e) {}
    }
    if (claim) headers['x-feedback-claim'] = claim;
    let body = null;
    try {
      const res = await fetchImpl(
        (opts.endpoint || '/api/feedback') + '?id=' + encodeURIComponent(opts.id || ''),
        { headers, credentials: 'same-origin' });
      body = await res.json().catch(() => null);
    } catch (e) { body = null; }
    return lookupView(body);
  }

  return { parseFeedbackId, submitView, lookupView, renderViewHtml,
           submitFeedback, lookupFeedback, RELAY_TEXT };
});
