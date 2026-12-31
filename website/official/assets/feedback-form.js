'use strict';
/* QFRemote 官网公开反馈表单接线候选（gate4，未部署）。
 * 只 POST 同源 /api/feedback，服务端开关默认关时回 FEEDBACK_FORM_CLOSED
 * 并明示暂未开放；转发失败回 502 RELAY_FAILED，编号已记录不变。
 * 本文件不含任何邮箱地址，反馈只经服务端窗口转发。 */
(function () {
  var form = document.getElementById('qf-feedback-form');
  if (!form) return;
  var result = document.getElementById('qf-feedback-result');
  function show(text) { if (result) result.textContent = text; }
  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var data = new FormData(form);
    var payload = {
      content: String(data.get('content') || ''),
      contact: String(data.get('contact') || ''),
      platform: String(data.get('platform') || 'website'),
      source: 'official-help',
      appVersion: String(data.get('appVersion') || ''),
      clientRequestId: String(data.get('clientRequestId') || ''),
    };
    show('正在提交…');
    fetch('/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (body) {
        return { status: res.status, body: body };
      });
    }).then(function (r) {
      var b = r.body || {};
      var id = (b.id && b.id === b.feedbackId && b.id === b.reference) ? b.id : null;
      if (r.status === 502 && b.code === 'RELAY_FAILED' && id) {
        show('转发未成功，已记录待处理，请保留编号稍后查询。反馈编号：' + id);
      } else if (b.ok === true && id) {
        show('反馈已收到。反馈编号：' + id);
      } else if (b.code === 'FEEDBACK_FORM_CLOSED') {
        show('官网反馈表单暂未开放，请先记下版本、时间和复现步骤。');
      } else if (b.code === 'RATE_LIMITED') {
        show('提交过于频繁，请稍后再试。');
      } else {
        show('提交失败，请检查填写内容后重试。');
      }
    }).catch(function () {
      show('提交失败，没有收到服务器响应，请稍后重试。');
    });
  });
})();
