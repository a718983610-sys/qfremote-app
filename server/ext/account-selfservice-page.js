'use strict';
/* 账号安全页（自助改密/注销）：GET /account/security，登录后可达。
 * 纯静态页 + fetch 调 /license/api/account/*；密码只经 HTTPS 提交，
 * 不落 localStorage、不回显。 */
function accountSecurityPageHtml({ deletionV3 = false } = {}) {
  return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>账号安全 - QFRemote</title>'
    + '<style>body{font-family:system-ui,sans-serif;margin:0;background:#f5f5f5;color:#1c1c1c}'
    + '.wrap{max-width:560px;margin:24px auto;padding:0 16px}.card{background:#fff;border-radius:12px;padding:20px;margin-bottom:16px;box-shadow:0 1px 4px rgba(0,0,0,.08)}'
    + 'h1{font-size:20px}h2{font-size:16px;margin-top:0}label{display:block;margin:12px 0 4px;font-size:14px}'
    + 'input{width:100%;box-sizing:border-box;padding:10px;border:1px solid #cccccc;border-radius:8px;font-size:15px}'
    + 'button{margin-top:16px;padding:10px 18px;border:0;border-radius:8px;background:#1c1c1c;color:#fff;font-size:15px;cursor:pointer}'
    + 'button.danger{background:#454545}button.ghost{background:#e5e5e5;color:#1c1c1c}'
    + 'button[aria-disabled="true"]{cursor:wait;opacity:.75}.back{display:inline-flex;align-items:center;min-height:44px;color:#333333}.back:focus-visible,input:focus-visible,button:focus-visible,#del-state:focus{outline:2px solid #333333;outline-offset:3px}'
    + '.msg{margin-top:12px;font-size:14px}.err{color:#454545}.ok{color:#333333}.note{font-size:13px;color:#606060;line-height:1.6}'
    + (deletionV3 ? 'body{background:#f5f5f5}input{border-color:#bcbcbc}button{min-height:44px;background:#1c1c1c}button.ghost{background:#e8e8e8}button.danger{background:#1c1c1c;border:2px solid #1c1c1c}.back{text-decoration:underline;color:#1c1c1c}.back:focus-visible,input:focus-visible,button:focus-visible,#del-state:focus{outline-color:#333}.err,.ok,.note{color:#454545}' : '')
    + '</style></head><body>'
    + '<main class="wrap"><a class="back" href="/home">返回个人主页</a><h1>账号安全</h1>'
    + '<div class="card"><h2>修改密码</h2>'
    + '<label for="cp-old">当前密码</label><input id="cp-old" type="password" autocomplete="current-password" maxlength="256">'
    + '<label for="cp-new">新密码（至少 8 位，含字母与数字）</label><input id="cp-new" type="password" autocomplete="new-password" maxlength="64">'
    + '<label for="cp-new2">再次输入新密码</label><input id="cp-new2" type="password" autocomplete="new-password" maxlength="64">'
    + '<button type="button" id="cp-btn">确认修改</button><div class="msg" id="cp-msg" role="status" aria-atomic="true"></div>'
    + '<p class="note">修改成功后全部登录会话失效，须用新密码重新登录。</p></div>'
    + '<div class="card" data-deletion-policy="' + (deletionV3 ? 'v3' : 'legacy') + '"><h2>注销账号</h2><div id="del-state" class="note" role="status" tabindex="-1">正在查询注销状态…</div><button type="button" class="ghost" id="del-retry" hidden>重新查询</button><button type="button" class="ghost" id="del-stop" aria-keyshortcuts="Escape" hidden>停止等待查询</button>'
    + '<div id="del-form" hidden><label for="del-pw">账号密码（身份核验）</label><input id="del-pw" type="password" autocomplete="current-password" maxlength="256">'
    + '<label for="del-confirm">请输入「注销」二字确认</label><input id="del-confirm" type="text" maxlength="8">'
    + '<button class="danger" id="del-btn">提交注销申请</button></div>'
    + '<div id="del-cancel" hidden><label for="cancel-pw">账号密码（撤销核验）</label><input id="cancel-pw" type="password" autocomplete="current-password" maxlength="256">'
    + '<button class="ghost" id="cancel-btn">撤销注销申请</button></div>'
    + '<div class="msg" id="del-msg" role="status"></div>'
    + (deletionV3
      ? '<p class="note">确认后进入 15 天冷静期。期间同一账号本人主动成功登录并通过核验，会自动取消注销申请；登录失败、后台刷新或静默续期均不会取消。到期不代表已注销；删除执行须经批准并开启后才可处理，以实际状态确认为准。处理完成后不可恢复。设备、机器指纹绑定、注册台账、密钥、会话、账号关联和个人资料按清单处理，必要订单与审计依法留存。</p></div>'
      : '<p class="note">注销申请受理后有 15 天冷静期，期内可撤销。到期不代表已注销，账号、设备绑定、密钥权益与个人资料按清单处理后不可恢复。订单与审计记录依法留存。删除执行默认关闭，父线未打开开关前不会删账号。</p></div>')
    + '</main><script>'
    + 'function show(id,j){var e=document.getElementById(id);e.textContent=j.msg||(j.ok?"完成":"失败");e.className="msg "+(j.ok?"ok":"err")}'
    + `
(function () {
  var old = document.getElementById('cp-old');
  var next = document.getElementById('cp-new');
  var confirm = document.getElementById('cp-new2');
  var button = document.getElementById('cp-btn');
  var status = document.getElementById('cp-msg');
  var busy = false;
  var v3 = ${deletionV3 === true};
  var offlineAttempt = false;
  if (v3) window.addEventListener('online', function () {
    if (!offlineAttempt || busy || navigator.onLine === false) return;
    offlineAttempt = false;
    status.className = 'msg';
    status.textContent = '网络已恢复连接，请手动提交改密。';
  });
  function setBusy(on) {
    busy = on;
    old.readOnly = next.readOnly = confirm.readOnly = on;
    if (on) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }
  async function changePassword() {
    if (busy) return;
    if (v3 && navigator.onLine === false) {
      offlineAttempt = true;
      show('cp-msg', {msg: '网络未连接，未发送改密请求。请恢复网络后手动提交。'});
      return;
    }
    offlineAttempt = false;
    setBusy(true);
    status.className = 'msg';
    status.textContent = '正在核对改密结果…';
    var changed = false;
    try {
      var options = {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({currentPassword: old.value, newPassword: next.value, newPassword2: confirm.value})
      };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        options.signal = AbortSignal.timeout(30000);
      }
      var response = await fetch('/license/api/account/change-password', options);
      var receipt = await response.json();
      if (!response.ok || !receipt || typeof receipt.ok !== 'boolean') throw Error('missing receipt');
      show('cp-msg', receipt);
      if (receipt.ok) {
        changed = true;
        old.value = next.value = confirm.value = '';
        if (receipt.code !== 'SESSIONS_UNCONFIRMED' && receipt.sessionsRevoked !== false) {
          setTimeout(function () { location.href = '/'; }, 1500);
        }
      }
    } catch (e) {
      show('cp-msg', {msg: '改密结果未确认。请先核对能否登录，再决定是否重试。'});
    } finally {
      if (!changed) setBusy(false);
    }
  }
  button.onclick = changePassword;
  confirm.onkeydown = function (event) {
    if (event.key !== 'Enter' || event.defaultPrevented || event.repeat || event.isComposing ||
        event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    changePassword();
  };
})();
(function () {
  var el = function (id) { return document.getElementById(id); };
  var retry = el('del-retry');
  var stop = el('del-stop');
  var readRevision = 0;
  var controller = null;
  var querying = false;
  var v3 = ${deletionV3 === true};
  var offlineCheck = false;
  if (v3) window.addEventListener('online', function () {
    if (!offlineCheck || querying || navigator.onLine === false) return;
    offlineCheck = false;
    state('网络已恢复连接，请手动重新查询。当前注销状态尚未确认。', 'retry');
  });
  function state(text, action) {
    var status = el('del-state');
    var moveFocus = action !== 'retry' && document.activeElement === retry;
    status.textContent = text;
    el('del-form').hidden = action !== 'request';
    el('del-cancel').hidden = action !== 'cancel';
    if (moveFocus) status.focus();
    retry.hidden = action !== 'retry';
  }
  function unavailable(status) {
    if (status === 401 && v3) {
      return state('登录已过期，当前注销状态尚未确认。若要保留注销申请，请不要仅为查询而重新登录；冷静期内重新登录并通过核验可取消申请。若已在其他标签页登录，可在这里重新查询。', 'retry');
    }
    state(status === 401 ? '登录已过期。请重新登录后查询注销状态。'
      : '暂时无法确认注销状态。请重新查询，不要重复提交。', 'retry');
  }
  function renderStatus(j) {
    if (!j || j.ok !== true || typeof j.pending !== 'boolean') return unavailable();
    if (j.pending && j.phase !== undefined) {
      if (j.status !== 'pending') return unavailable();
      if (j.phase === 'uncertain') {
        return state('账号清理已开始，部分结果待核对，尚未确认完成。请重新查询或联系站长。', 'retry');
      }
      if (j.phase === 'retry') {
        return state('账号清理尚未完成，正在等待重试。请稍后重新查询，无需重复提交。', 'retry');
      }
      return unavailable();
    }
    if (v3 && j.status === 'cleanup_pending') {
      return state('已开始清理账号，尚未完成。请稍后重新查询，无需重复提交。', 'retry');
    }
    if (j.pending) {
      var deadline = new Date(j.executeAfter);
      if (j.status !== 'pending' || !Number.isFinite(j.executeAfter) || j.executeAfter <= 0 ||
          !Number.isFinite(deadline.getTime())) return unavailable();
      // A past deadline alone does not establish completion. The server
      // decides cancellation eligibility, not the clock on this device.
      return state('注销申请已提交，尚未确认处理完成。冷静期截止：' +
        deadline.toLocaleString() + (v3 ? '。冷静期内重新登录并通过核验可取消。' : '。能否撤销以服务器核验为准。'),
        v3 ? 'retry' : 'cancel');
    }
    if (j.status === 'cancelled') return state('上一笔注销申请已撤销。', 'request');
    if (v3 && j.status === 'uncertain') return state('注销结果待核对，尚未确认完成。', 'retry');
    if (j.status === 'executed') return state('服务器已记录注销执行完成。');
    if (v3 ? j.status !== 'none' : j.status !== undefined) return unavailable();
    state('当前没有进行中的注销申请。', 'request');
  }
  async function refreshDel(fromRetry) {
    if (querying) return;
    if (v3 && navigator.onLine === false) {
      offlineCheck = true;
      return state('网络未连接，未查询注销状态。请恢复网络后手动重查。', 'retry');
    }
    offlineCheck = false;
    querying = true;
    var attempt = ++readRevision;
    var timer;
    if (fromRetry) retry.setAttribute?.('aria-disabled', 'true');
    state('正在查询注销状态…', fromRetry ? 'retry' : undefined);
    if (v3) stop.hidden = false;
    try {
      var options = { cache: 'no-store' };
      if (v3 && typeof AbortController === 'function') {
        var active = new AbortController();
        controller = active;
        options.signal = active.signal;
        timer = setTimeout(function () { active.abort(); }, 30000);
      } else if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        options.signal = AbortSignal.timeout(30000);
      }
      var response = await fetch('/license/api/account/deletion-status', options);
      if (attempt !== readRevision) return;
      if (!response.ok) return unavailable(response.status);
      var body = await response.json();
      if (attempt === readRevision) renderStatus(body);
    } catch (e) { if (attempt === readRevision) unavailable(); }
    finally {
      clearTimeout(timer);
      if (attempt === readRevision) {
        querying = false;
        controller = null;
        if (fromRetry) retry.removeAttribute?.('aria-disabled');
        if (document.activeElement === stop) (retry.hidden ? el('del-state') : retry).focus();
        stop.hidden = true;
      }
    }
  }
  if (v3) {
    retry.parentElement.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape' || event.defaultPrevented || stop.hidden) return;
      if (event.target !== retry && event.target !== stop && event.target !== el('del-state')) return;
      event.preventDefault();
      stop.click();
    });
  }
  stop.onclick = function () {
    if (!v3 || !querying || stop.hidden) return;
    const wasFocused = document.activeElement === stop;
    readRevision++;
    querying = false;
    controller?.abort();
    controller = null;
    retry.removeAttribute?.('aria-disabled');
    state('已停止等待，注销状态尚未确认。你可以手动重新查询。', 'retry');
    if (wasFocused) retry.focus();
    stop.hidden = true;
  };
  function showReceipt(httpOK, j, cancel) {
    if (httpOK && j && j.ok === true) {
      return show('del-msg', { ok: true, msg: cancel ? '注销申请已撤销。' : '注销申请已提交，不代表账号已删除。' });
    }
    var messages = {
      COOLING_EXPIRED: '冷静期已结束，无法撤销。请核对注销状态。',
      CONFIRM_MISMATCH: '请在确认框输入「注销」二字。',
      VERIFY_LOCKED: '核验失败次数过多，请 1 小时后再试。',
      VERIFY_FAILED: '密码核验未通过，本次操作未完成。',
      SETPASS_UNAVAILABLE: '暂时无法核验，请稍后再试或联系站长。',
      DELETION_PENDING: '已有注销申请，请勿重复提交。',
      DELETION_REQUEST_REVOKE: '注销申请已记录，其他会话的退出尚未确认。请核对注销状态或联系站长。',
      NOT_PENDING: '当前没有可撤销的注销申请。'
    };
    var known = httpOK && j && j.ok === false && Object.prototype.hasOwnProperty.call(messages, j.code);
    show('del-msg', { msg: known ? messages[j.code] : '未收到有效回执，请先核对注销状态。' });
  }
  async function submit(path, body, cancel) {
    var follow = document.activeElement === el('del-btn') || document.activeElement === el('cancel-btn');
    el('del-msg').textContent = '';
    el('del-pw').value = el('cancel-pw').value = el('del-confirm').value = '';
    if (v3 && navigator.onLine === false) {
      offlineCheck = true;
      state(cancel ? '网络未连接，未发送撤销申请。请联网后先重新查询。'
        : '网络未连接，未发送注销申请。请联网后先重新查询。', 'retry');
      if (follow) retry.focus();
      return;
    }
    state('正在核对操作结果…');
    try {
      var options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        options.signal = AbortSignal.timeout(30000);
      }
      var response = await fetch(path, options);
      showReceipt(response.ok, await response.json(), cancel);
    } catch (e) { show('del-msg', { msg: '未收到操作回执，请先核对注销状态。' }); }
    await refreshDel();
  }
  retry.onclick = function () {
    if (retry.hidden) return;
    el('del-msg').textContent = '';
    return refreshDel(true);
  };
  el('del-btn').onclick = function () {
    if (el('del-form').hidden) return;
    return submit('/license/api/account/delete-request', {
      password: el('del-pw').value, confirmText: el('del-confirm').value
    }, false);
  };
  el('cancel-btn').onclick = function () {
    if (el('del-cancel').hidden) return;
    return submit('/license/api/account/delete-cancel', { password: el('cancel-pw').value }, true);
  };
  refreshDel();
})();
`
    + '</script></body></html>';
}
module.exports = { accountSecurityPageHtml };
