/* QFRemote web entry contract. Browser global QFEntry and CommonJS.
   Login, device bind, and remote entry share one decision. No blue UI here.
   Permissions stay default-on; this module does not add an allow/deny list. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.QFEntry = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var COMMANDS = [
    'ui.snapshot', 'ui.tree', 'ui.click', 'ui.input', 'app.open', 'app.close',
    'file.read', 'file.write', 'script.run', 'sys.info', 'sys.ping', 'sys.reset',
    'sys.handshake', 'lea.pause', 'lea.resume', 'lea.revoke-all-keys',
    'lea.authorize-dangerous', 'lea.revoke-dangerous-consent', 'emergency_stop.recover'
  ];

  function norm(s) { return String(s || '').trim().toLowerCase(); }

  function decideRemoteEntry(input) {
    input = input || {};
    if (!input.loggedIn || !norm(input.account)) {
      return { ok: false, code: 'LOGIN', msg: '请先登录后再连接设备。' };
    }
    var id = String(input.deviceId || '').trim();
    var name = String(input.name || '').trim();
    if (!id && !name) {
      return { ok: false, code: 'UNBOUND', msg: '这台设备还没有绑定到当前账号。' };
    }
    if (input.boundAccount && norm(input.boundAccount) !== norm(input.account) && input.shared !== true) {
      return { ok: false, code: 'FOREIGN', msg: '这台设备不属于当前账号。' };
    }
    if (input.owned === false && input.shared !== true) {
      return { ok: false, code: 'UNBOUND', msg: '设备列表里没有这台已绑定设备。' };
    }
    if (input.online === false) {
      return { ok: false, code: 'OFFLINE', msg: '设备离线，暂时不能远控。' };
    }
    return { ok: true, deviceId: id || name, account: norm(input.account) };
  }

  function decideViewChannel(input) {
    input = input || {};
    var choice = input.choice === 'video' || input.choice === 'snapshot' ? input.choice : null;
    // 过期不改通道，也不拒绝键鼠、快照或连接。画面由登录后的选择决定。
    if (!input.pro) {
      return { ask: false, channel: choice || 'snapshot', sameKey: true, tier: 'standard', refused: false };
    }
    if (!choice) return { ask: true, channel: null, sameKey: true, tier: input.expired ? 'expired' : 'pro', refused: false };
    return { ask: false, channel: choice, sameKey: true, tier: input.expired ? 'expired' : 'pro', refused: false };
  }

  function buildFeedback(input) {
    input = input || {};
    var account = norm(input.account);
    if (!account) return { ok: false, code: 'LOGIN', msg: '请先登录后再提交反馈。' };
    if (input.claimedAccount && norm(input.claimedAccount) !== account) {
      return { ok: false, code: 'ACCOUNT_MISMATCH', msg: '反馈只能记在当前登录账号上。' };
    }
    var text = String(input.text || '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
    if (text.length < 2) return { ok: false, code: 'EMPTY', msg: '请填写反馈内容。' };
    if (text.length > 2000) return { ok: false, code: 'TOO_LONG', msg: '反馈内容过长。' };
    return { ok: true, payload: { text: text }, account: account };
  }

  function buildManual(input) {
    input = input || {};
    var account = norm(input.account);
    var deviceId = String(input.deviceId || '').trim();
    if (!account || !deviceId) return { ok: false, code: 'VALIDATION' };
    var cmds = Array.isArray(input.commands) && input.commands.length ? input.commands : COMMANDS.slice();
    var lines = [
      'QFRemote API 专属说明书',
      '账号：' + account,
      'device_id：' + deviceId,
      '密钥编号：' + String(input.id || ''),
      '这份说明书只对上面这一对账号和设备有效。换账号或换设备要重新生成。',
      '完整命令清单：'
    ];
    cmds.forEach(function (c) { lines.push('- ' + c); });
    // Iron rule: the manual never contains the key plaintext, at generation
    // or on re-download. input.secret is deliberately ignored even if a
    // caller passes it; the secret travels once in the generate response
    // `secret` field, separately from this manual.
    lines.push('说明书不含密钥明文。密钥只在生成响应里单独交付一次，请立即保存；把密钥和这份说明书一起交给 AI。再次下载的说明书同样不含密钥。');
    lines.push('权限开关绑在这把密钥上，在 API 设置里逐项开关或一键全开，默认全开，改完立即生效。额度与 Pro 也绑在这把密钥上。');
    lines.push('换钥步骤：');
    lines.push('1. 旧密钥过期或额度用完时，停止把这把旧密钥交给 AI。');
    lines.push('2. 在当前账号购买新密钥并重新绑定生成。说明书按新密钥自动重写，device_id 仍是这台已绑定电脑，旧密钥不恢复权益。');
    lines.push('3. 把新密钥和新说明书一起交给 AI。AI 关闭旧密钥，改用新密钥重连。');
    lines.push('4. 额度按新密钥重算。权限和设备绑定从旧密钥迁过来，不用重新绑机，不用配对。');
    lines.push('5. 旧密钥一旦换下或撤销，立即失效。');
    var manual = lines.join('\n');
    return {
      ok: true,
      manual: manual,
      deviceId: deviceId,
      commands: cmds.slice(),
      containsSecret: false
    };
  }

  function sessionClock() {
    var sessions = new Map();
    return {
      open: function (id) {
        if (sessions.has(id)) return { ok: false, code: 'DUPLICATE' };
        sessions.set(id, { id: id, frames: [], fps: 8, t0: 0, firstFrameAt: null, connectedAt: null });
        return { ok: true, id: id };
      },
      markConnected: function (id, t) {
        var s = sessions.get(id);
        if (!s || s.connectedAt != null) return { ok: false };
        s.connectedAt = t;
        return { ok: true };
      },
      pushFrame: function (id, t, bytes) {
        var s = sessions.get(id);
        if (!s) return { ok: false, code: 'NO_SESSION' };
        if (s.firstFrameAt == null) s.firstFrameAt = t;
        s.frames.push({ t: t, bytes: bytes || 0 });
        return { ok: true, isolated: true };
      },
      setFps: function (id, fps) {
        var s = sessions.get(id);
        if (!s) return { ok: false };
        var n = Number(fps);
        if (!isFinite(n)) return { ok: false, code: 'FPS' };
        s.fps = Math.max(1, Math.min(30, Math.round(n)));
        return { ok: true, fps: s.fps };
      },
      timings: function (id) {
        var s = sessions.get(id);
        if (!s || s.connectedAt == null || s.firstFrameAt == null) return null;
        return { connectMs: s.connectedAt, firstFrameMs: s.firstFrameAt - s.connectedAt, fps: s.fps, frames: s.frames.length };
      },
      foreignFrames: function (id) {
        var n = 0;
        sessions.forEach(function (s, sid) {
          if (sid !== id) n += s.frames.length;
        });
        return n;
      }
    };
  }

  function touchpadGesture(input) {
    input = input || {};
    var x = Number(input.x), y = Number(input.y), w = Number(input.w), h = Number(input.h);
    if (![x, y, w, h].every(function (n) { return isFinite(n) && n >= 0; }) || w <= 0 || h <= 0) {
      return { ok: false, code: 'BOUNDS' };
    }
    if (x > w || y > h) return { ok: false, code: 'OUTSIDE' };
    var kind = input.pointers === 2 ? 'scroll' : (input.phase === 'move' ? 'move' : 'tap');
    return { ok: true, kind: kind, nx: x / w, ny: y / h, fullScreen: x >= 0 && y >= 0 && x <= w && y <= h };
  }

  return {
    COMMANDS: COMMANDS,
    decideRemoteEntry: decideRemoteEntry,
    decideViewChannel: decideViewChannel,
    buildFeedback: buildFeedback,
    buildManual: buildManual,
    sessionClock: sessionClock,
    touchpadGesture: touchpadGesture
  };
});
