/* QFRemote API manual. Rebuilt 2026-12-31 because night-20261230/api-manual/
   was not in this environment. This is not the parent original.
   Browser global QFManual and CommonJS. No key plaintext. No blue UI. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.QFManual = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var WARNING = '密钥必须同说明书交付';
  var VERSION = '20261231-rebuild';
  var COMMANDS = [
    'ui.snapshot', 'ui.tree', 'ui.click', 'ui.input', 'app.open', 'app.close',
    'file.read', 'file.write', 'script.run', 'sys.info', 'sys.ping', 'sys.reset',
    'sys.handshake', 'lea.pause', 'lea.resume', 'lea.revoke-all-keys',
    'lea.authorize-dangerous', 'lea.revoke-dangerous-consent', 'emergency_stop.recover'
  ];
  var PERMISSION = {
    'ui.snapshot': 'screen', 'ui.tree': 'screen', 'ui.click': 'input', 'ui.input': 'input',
    'app.open': 'input', 'app.close': 'input', 'file.read': 'files', 'file.write': 'files',
    'script.run': 'system', 'sys.info': 'system', 'sys.ping': 'system', 'sys.reset': 'system',
    'sys.handshake': 'system', 'lea.pause': 'system', 'lea.resume': 'system',
    'lea.revoke-all-keys': 'system', 'lea.authorize-dangerous': 'system',
    'lea.revoke-dangerous-consent': 'system', 'emergency_stop.recover': 'system'
  };
  var INTERFACES = [
    'POST /api/lea/v1/keys',
    'GET /api/lea/v1/keys',
    'GET /api/lea/v1/keys/{key_id}/manual',
    'POST /api/lea/v1/keys/{key_id}/revoke',
    'GET /api/lea/v1/permissions',
    'POST /api/lea/v1/permissions'
  ];
  var KEY_RE = /qfr_lea_[A-Za-z0-9_-]{20,}/;

  function norm(value) { return String(value || '').trim().toLowerCase(); }

  function switchText(permissions, item) {
    if (!permissions || typeof permissions !== 'object') return '未提供';
    var settings = permissions.settings && typeof permissions.settings === 'object' ? permissions.settings : permissions;
    if (typeof settings.master !== 'boolean' || !settings.items || typeof settings.items[item] !== 'boolean') return '未提供';
    if (settings.master !== true) return '总开关关';
    return settings.items[item] === true ? '开' : '关';
  }

  function quotaLine(input) {
    if (!input || input.quotaSource !== 'STORED' || typeof input.quotaTotal !== 'number' || !isFinite(input.quotaTotal)) {
      return '额度没有权威表，不设上限，不编数字，也不编百分比。';
    }
    return '已存额度：' + String(input.quotaTotal) + '。这是账上已有的数，不是本说明书编的。';
  }

  function pictureLine(input) {
    if (input && input.expired === true) return '已过期：回到快照。';
    if (input && input.pro === true) return '有效 Pro：连接时询问视频或快照，不默认开视频。';
    return '普通：直接使用快照，不问视频。';
  }

  function permissionSnapshot(permissions) {
    if (!permissions || typeof permissions !== 'object') return '未提供';
    var settings = permissions.settings && typeof permissions.settings === 'object' ? permissions.settings : permissions;
    if (typeof settings.master !== 'boolean' || !settings.items || typeof settings.items !== 'object') return '未提供';
    var items = {};
    Object.keys(settings.items).sort().forEach(function (key) {
      if (typeof settings.items[key] === 'boolean') items[key] = settings.items[key];
    });
    return JSON.stringify({ master: settings.master, items: items });
  }

  function fingerprint(input) {
    input = input || {};
    var perms = input.permissions && input.permissions.settings ? input.permissions.settings : input.permissions;
    var items = {};
    if (perms && perms.items && typeof perms.items === 'object') {
      Object.keys(perms.items).sort().forEach(function (key) {
        if (typeof perms.items[key] === 'boolean') items[key] = perms.items[key];
      });
    }
    var body = JSON.stringify({
      v: VERSION,
      account: norm(input.account),
      deviceId: String(input.deviceId || '').trim(),
      id: String(input.id || '').trim(),
      master: !!(perms && perms.master === true),
      items: items,
      pro: input.pro === true,
      expired: input.expired === true,
      quotaSource: input.quotaSource === 'STORED' ? 'STORED' : 'NO_TABLE',
      quotaTotal: input.quotaSource === 'STORED' && typeof input.quotaTotal === 'number' ? input.quotaTotal : null,
      expiresAt: typeof input.expiresAt === 'number' ? input.expiresAt : null,
      commands: COMMANDS.join(','),
      interfaces: INTERFACES.join(',')
    });
    var h = 5381;
    for (var i = 0; i < body.length; i++) h = ((h * 33) ^ body.charCodeAt(i)) >>> 0;
    return 'fp_' + h.toString(16);
  }

  function manualFileName(account, deviceId) {
    function clean(value) {
      var text = String(value || '').trim();
      if (!text || text.length > 80) return '';
      if (text.indexOf('..') !== -1 || /[\\/\0\r\n]/.test(text)) return '';
      return text;
    }
    var a = clean(account);
    var d = clean(deviceId);
    if (!a || !d) return { ok: false, code: 'BAD_NAME' };
    return { ok: true, name: 'QFRemote-API说明书-' + a + '-' + d + '.md' };
  }

  function buildManual(input) {
    input = input || {};
    var account = norm(input.account);
    var deviceId = String(input.deviceId || '').trim();
    var id = String(input.id || '').trim();
    if (!account || !deviceId || !id) return { ok: false, code: 'VALIDATION' };
    if (KEY_RE.test(account) || KEY_RE.test(deviceId) || KEY_RE.test(id) || KEY_RE.test(String(input.secret || ''))) {
      if (KEY_RE.test(account) || KEY_RE.test(deviceId) || KEY_RE.test(id)) return { ok: false, code: 'SECRET_SHAPE' };
    }
    var named = manualFileName(account, deviceId);
    if (!named.ok) return named;
    var lines = [
      WARNING,
      'QFRemote API 专属说明书',
      '版本：' + VERSION,
      '文件名：' + named.name,
      '账号：' + account,
      'device_id：' + deviceId,
      '密钥编号：' + id,
      '这份说明书只对上面这一对账号和设备有效。',
      '说明书不含密钥明文。生成时即使传入密钥，也不会写进正文。',
      pictureLine(input),
      quotaLine(input),
      '当前权限：',
      '权限快照：' + permissionSnapshot(input.permissions)
    ];
    COMMANDS.forEach(function (command) {
      lines.push('- ' + command + '  权限项 ' + PERMISSION[command] + '  ' + switchText(input.permissions, PERMISSION[command]));
    });
    lines.push('接口清单：');
    INTERFACES.forEach(function (item) { lines.push('- ' + item); });
    lines.push('到期与换钥：');
    lines.push('1. 旧密钥过期或不能再用时，停止把旧密钥交给 AI。');
    lines.push('2. 在当前账号购买新密钥并重新绑定生成。说明书按新密钥重写，设备仍是这台已绑定电脑。');
    lines.push('3. 把新密钥和新说明书一起交给 AI。AI 关闭旧密钥，改用新密钥重连。');
    lines.push('4. 额度按新密钥重算。权限和设备绑定从旧密钥迁过来，不用重新绑机，不用配对。');
    lines.push('5. 旧密钥一旦换下或撤销，立即失效。');
    lines.push('已发送不等于已执行。HTTP 202 只表示已受理。');
    var manual = lines.join('\n') + '\n';
    var checked = validateManual(manual);
    if (!checked.ok) return checked;
    return {
      ok: true,
      reconstructed: true,
      manual: manual,
      containsSecret: false,
      fileName: named.name,
      fingerprint: fingerprint(input),
      version: VERSION,
      warning: WARNING,
      commands: COMMANDS.slice(),
      interfaces: INTERFACES.slice()
    };
  }

  function validateManual(manual) {
    var text = String(manual || '');
    if (!text || text.split('\n')[0] !== WARNING) return { ok: false, code: 'WARNING' };
    if (KEY_RE.test(text)) return { ok: false, code: 'SECRET_SHAPE' };
    return { ok: true, stale: false };
  }

  function confirmDelivery(input) {
    input = input || {};
    var missing = [];
    if (input.savedKey !== true) missing.push('密钥');
    if (input.savedManual !== true) missing.push('说明书');
    if (missing.length) return { ok: false, code: 'MUST_DELIVER_TOGETHER', missing: missing };
    return { ok: true, code: 'BOTH_SAVED', missing: [] };
  }

  return {
    WARNING: WARNING,
    VERSION: VERSION,
    COMMANDS: COMMANDS,
    PERMISSION: PERMISSION,
    INTERFACES: INTERFACES,
    buildManual: buildManual,
    validateManual: validateManual,
    confirmDelivery: confirmDelivery,
    manualFileName: manualFileName,
    fingerprint: fingerprint,
    KEY_RE: KEY_RE
  };
});
