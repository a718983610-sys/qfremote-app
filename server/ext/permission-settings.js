'use strict';

// QFR 账号级权限设置（站长 2026-12-25 11:53 定版）。
// 开关都在设置里；每个普通账号默认全开、可自行调整。
// 这里只裁决“功能开关”；账号归属、凭据有效、撤权/到期由核心鉴权先判。
const fs = require('node:fs');
const path = require('node:path');

const LEGACY = Object.freeze(['screen', 'input', 'clipboard', 'files', 'audio', 'system']);
const ITEMS = Object.freeze([...LEGACY, 'mouse', 'keyboard', 'screenshot', 'snapshot', 'video', 'touch', 'command', 'dangerousConfirmation']);
const SUBITEMS = Object.freeze({
  'ui.click': ['mouse'], 'ui.input': ['keyboard'], 'ui.touch': ['touch'],
  'ui.snapshot': ['screenshot'], 'screen.snapshot': ['snapshot'], 'ui.tree': ['snapshot'],
  'script.run': ['command'], 'screen.video': ['video'],
});
const COMMAND_ITEM = Object.freeze({
  'screen.video': 'screen', 'screen.snapshot': 'screen', 'ui.snapshot': 'screen', 'ui.tree': 'screen',
  'ui.click': 'input', 'ui.input': 'input', 'app.open': 'input', 'app.close': 'input',
  'file.read': 'files', 'file.write': 'files',
  'script.run': 'system',
  'sys.info': 'system', 'sys.ping': 'system', 'sys.reset': 'system', 'sys.handshake': 'system',
  'lea.pause': 'system', 'lea.resume': 'system', 'lea.revoke-all-keys': 'system',
  'lea.authorize-dangerous': 'system', 'lea.revoke-dangerous-consent': 'system',
  'emergency_stop.recover': 'system',
});

function defaults() {
  const items = {};
  for (const key of ITEMS) items[key] = true;
  items.dangerousConfirmation = false; // Extra API confirmation is opt-in.
  return { master: true, items };
}

function normalize(raw) {
  const out = defaults();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  if (typeof raw.master === 'boolean') out.master = raw.master;
  if (raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items)) {
    for (const key of ITEMS) if (typeof raw.items[key] === 'boolean') out.items[key] = raw.items[key];
  }
  return out;
}

// 仅保留账号/设备归属、有效凭据、撤权/到期。权限开关本身不是审批流；
// 已归属且有效的账号打开开关后直接放行，不再逐次请站长/助手确认。
function allows(settings, item, ctx = {}) {
  if (!ctx || ctx.owner !== true) return { ok: false, reason: 'not-owner' };
  if (ctx.credentialValid !== true) return { ok: false, reason: 'credential' };
  if (ctx.expired === true) return { ok: false, reason: 'expired' };
  if (ctx.revoked === true) return { ok: false, reason: 'revoked' };
  if (!ITEMS.includes(item)) return { ok: false, reason: 'unknown-item' };
  const s = normalize(settings);
  if (!s.master) return { ok: false, reason: 'master-off' };
  if (!s.items[item]) return { ok: false, reason: 'item-off' };
  return { ok: true, approval: 'none', item };
}

function itemOf(command) {
  const name = String(command || '');
  if (Object.hasOwn(COMMAND_ITEM, name)) return COMMAND_ITEM[name];
  for (const [prefix, item] of [['clipboard.', 'clipboard'], ['audio.', 'audio'], ['file.', 'files'], ['app.', 'input'], ['ui.', 'input']]) {
    if (name.startsWith(prefix)) return item;
  }
  if (name.startsWith('sys.')) return 'system';
  return null;
}

const MANUAL_TEXT = '权限开关在 API 功能设置里：全开 + 画面/键鼠/剪贴板/文件/音频/系统层级分项，所有用户默认全开；已归属且凭据有效的账号直接用，不逐次审批；关掉后新操作立即停，在途任务取消。账号归属、设备归属、撤权/到期和系统本人确认仍有效。';

function createStore(file = null) {
  let rows = null;
  function load() {
    if (file == null) return rows || (rows = Object.create(null));
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('permission-store-invalid');
      for (const row of Object.values(parsed)) {
        if (!row || !Number.isSafeInteger(row.generation) || row.generation < 1 ||
            !row.settings || typeof row.settings.master !== 'boolean' || !row.settings.items ||
            !LEGACY.every((key) => typeof row.settings.items[key] === 'boolean') ||
            !ITEMS.every((key) => !Object.hasOwn(row.settings.items, key) || typeof row.settings.items[key] === 'boolean')) {
          throw Error('permission-record-invalid');
        }
      }
      return Object.assign(Object.create(null), parsed);
    } catch (error) {
      // GAP-FIX 2026-12-31: a provisioned ledger that disappears must fail
      // closed, never reopen denied accounts as default-all-open. Provisioning
      // is explicit (create the file, e.g. {}); get/set throw, check denies,
      // and the file is not recreated implicitly.
      if (error && error.code === 'ENOENT') throw Error('permission-store-missing');
      throw error;
    }
  }
  function save(data) {
    if (file == null) { rows = data; return; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
  }
  function get(account) {
    const row = load()[String(account)];
    return { settings: normalize(row && row.settings), generation: (row && row.generation) || 0 };
  }
  return {
    get,
    set(account, patch = {}) {
      const all = load();
      const cur = get(account);
      const next = normalize(Object.assign({}, cur.settings, patch, {
        items: Object.assign({}, cur.settings.items, (patch && patch.items) || {}),
      }));
      const turnedOff = (cur.settings.master && !next.master) ||
        ITEMS.some((key) => key !== 'dangerousConfirmation' && cur.settings.items[key] && !next.items[key]) ||
        (!cur.settings.items.dangerousConfirmation && next.items.dangerousConfirmation);
      const generation = cur.generation + 1;
      all[String(account)] = { settings: next, generation, updated_at: Date.now() };
      save(all);
      return { settings: next, generation, turnedOff };
    },
    check(account, command) {
      const item = itemOf(command);
      try {
        const row = get(account);
        if (!item) return { ok: false, reason: 'unknown-command', item: 'unknown', generation: row.generation };
        const blocked = Object.hasOwn(SUBITEMS, command) && SUBITEMS[command].find(k => !row.settings.items[k]);
        if (blocked) return {ok:false, item:blocked, reason:'item-off', generation:row.generation};
        const result = allows(row.settings, item, { owner: true, credentialValid: true });
        return Object.assign({}, result, { item, generation: row.generation, settings: row.settings });
      } catch (error) {
        return { ok: false, reason: 'permission-store-unavailable', item: item || 'unknown' };
      }
    },
  };
}

module.exports = { ITEMS, COMMAND_ITEM, MANUAL_TEXT, defaults, normalize, allows, itemOf, createStore };
