'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const api = require('./api-manual.cjs');
const entry = require('../../webapp/entry-contract.js');
const lea = require('../lea/lea-core.js');
const perm = require('../permission-settings.js');
const { buildKeyManual } = require('../lea/key-manual.js');
const { manualFor: extManual } = require('./api-key-desk.cjs');
const { manualFor: productManual } = require('../../product-session/api-key-desk.cjs');

const base = { account: 'Alice', deviceId: 'device-abc123', id: 'k_1234567890' };
const settings = { master: true, items: { screen: true, input: false, files: true, system: true, keyboard: false } };

function built(extra) {
  return api.buildManual(Object.assign({}, base, extra));
}

test('1 warning is the exact first line and the manual is account and device specific', () => {
  const out = built({ permissions: settings });
  assert.equal(out.ok, true);
  assert.equal(out.reconstructed, true);
  assert.equal(out.manual.split('\n')[0], '密钥必须同说明书交付');
  assert.match(out.manual, /账号：alice/);
  assert.match(out.manual, /device_id：device-abc123/);
  assert.match(out.manual, /密钥编号：k_1234567890/);
  assert.equal(out.commands.length, 19);
});

test('2 nineteen commands carry the same permission item as the settings map', () => {
  assert.deepEqual(api.COMMANDS, entry.COMMANDS);
  assert.deepEqual([...api.COMMANDS].sort(), Object.keys(lea.COMMANDS).sort());
  const out = built({ permissions: settings });
  for (const command of api.COMMANDS) {
    assert.equal(api.PERMISSION[command], perm.COMMAND_ITEM[command], command);
    assert.match(out.manual, new RegExp('- ' + command.replace('.', '\\.') + '  权限项 ' + api.PERMISSION[command] + '  '));
  }
  assert.match(out.manual, /ui\.input  权限项 input  关/);
  assert.match(out.manual, /ui\.snapshot  权限项 screen  开/);
});

test('3 six interfaces are listed and no extra quota number is invented', () => {
  assert.equal(api.INTERFACES.length, 6);
  const out = built({ quotaTotal: 50, quotaSource: 'NO_TABLE', permissions: settings });
  for (const item of api.INTERFACES) assert.ok(out.manual.includes(item), item);
  assert.match(out.manual, /额度没有权威表，不设上限，不编数字，也不编百分比。/);
  assert.equal(out.manual.includes('50'), false);
  assert.equal(out.manual.includes('%'), false);
});

test('4 stored quota may repeat a ledger number and still does not invent a percent', () => {
  const out = built({ quotaSource: 'STORED', quotaTotal: 4, permissions: settings });
  assert.match(out.manual, /已存额度：4/);
  assert.equal(out.manual.includes('%'), false);
});

test('5 pro asks, standard snapshots, expired returns to snapshot', () => {
  assert.match(built({ pro: true, permissions: settings }).manual, /有效 Pro：连接时询问视频或快照，不默认开视频。/);
  assert.match(built({ pro: false, permissions: settings }).manual, /普通：直接使用快照，不问视频。/);
  assert.match(built({ pro: true, expired: true, permissions: settings }).manual, /已过期：回到快照。/);
});

test('6 rekey is five steps and sent is not executed', () => {
  const out = built({ permissions: settings });
  assert.match(out.manual, /1\. 旧密钥过期或不能再用时/);
  assert.match(out.manual, /2\. 在当前账号购买新密钥并重新绑定生成/);
  assert.match(out.manual, /3\. 把新密钥和新说明书一起交给 AI/);
  assert.match(out.manual, /4\. 额度按新密钥重算/);
  assert.match(out.manual, /5\. 旧密钥一旦换下或撤销，立即失效。/);
  assert.match(out.manual, /已发送不等于已执行。HTTP 202 只表示已受理。/);
});

test('7 a passed secret is ignored and never written', () => {
  const secret = 'qfr_lea_' + 'b'.repeat(24);
  const out = built({ secret, permissions: settings });
  assert.equal(out.ok, true);
  assert.equal(out.containsSecret, false);
  assert.equal(out.manual.includes(secret), false);
  assert.equal(api.validateManual(out.manual).ok, true);
});

test('8 a key-shaped account, device, or id is rejected, and a key-shaped body fails validation', () => {
  const secret = 'qfr_lea_' + 'c'.repeat(24);
  assert.equal(api.buildManual({ account: secret, deviceId: 'device-abc123', id: 'k_1' }).code, 'SECRET_SHAPE');
  assert.equal(api.buildManual({ account: 'alice', deviceId: secret, id: 'k_1' }).code, 'SECRET_SHAPE');
  assert.equal(api.buildManual({ account: 'alice', deviceId: 'device-abc123', id: secret }).code, 'SECRET_SHAPE');
  const dirty = built().manual.replace('账号：alice', '账号：alice ' + secret);
  assert.equal(api.validateManual(dirty).code, 'SECRET_SHAPE');
  assert.equal(api.validateManual('别的第一行\n').code, 'WARNING');
});

test('9 fingerprint ignores time-only input and changes when a bound field changes', () => {
  const a = api.fingerprint(Object.assign({}, base, { permissions: settings, notedAt: 1, pro: false }));
  const b = api.fingerprint(Object.assign({}, base, { permissions: settings, notedAt: 2, pro: false }));
  assert.equal(a, b);
  assert.notEqual(a, api.fingerprint(Object.assign({}, base, { permissions: { master: false, items: settings.items }, pro: false })));
  assert.notEqual(a, api.fingerprint(Object.assign({}, base, { permissions: settings, pro: true })));
  assert.notEqual(a, api.fingerprint(Object.assign({}, base, { permissions: settings, expired: true })));
  assert.notEqual(a, api.fingerprint(Object.assign({}, base, { permissions: settings, quotaSource: 'STORED', quotaTotal: 4 })));
  assert.notEqual(a, api.fingerprint(Object.assign({}, base, { permissions: settings, expiresAt: 9 })));
  assert.notEqual(a, api.fingerprint(Object.assign({}, base, { account: 'bob', permissions: settings })));
  assert.notEqual(a, api.fingerprint(Object.assign({}, base, { deviceId: 'device-zzz123', permissions: settings })));
  assert.notEqual(a, api.fingerprint(Object.assign({}, base, { id: 'k_other', permissions: settings })));
  api.COMMANDS.push('extra.command');
  try {
    assert.notEqual(a, api.fingerprint(Object.assign({}, base, { permissions: settings })));
  } finally {
    api.COMMANDS.pop();
  }
});

test('10 delivery closes only when both pieces are saved', () => {
  assert.deepEqual(api.confirmDelivery({}), { ok: false, code: 'MUST_DELIVER_TOGETHER', missing: ['密钥', '说明书'] });
  assert.deepEqual(api.confirmDelivery({ savedKey: true }), { ok: false, code: 'MUST_DELIVER_TOGETHER', missing: ['说明书'] });
  assert.deepEqual(api.confirmDelivery({ savedManual: true }), { ok: false, code: 'MUST_DELIVER_TOGETHER', missing: ['密钥'] });
  assert.deepEqual(api.confirmDelivery({ savedKey: true, savedManual: true }), { ok: true, code: 'BOTH_SAVED', missing: [] });
});

test('11 filename is exclusive and rejects traversal', () => {
  assert.equal(api.manualFileName('alice', 'device-abc123').name, 'QFRemote-API说明书-alice-device-abc123.md');
  assert.equal(api.manualFileName('../etc', 'device-abc123').ok, false);
  assert.equal(api.manualFileName('alice', 'dev/ice-abc').ok, false);
  assert.equal(api.manualFileName('alice', 'a'.repeat(81)).ok, false);
  assert.equal(api.manualFileName('', 'device-abc123').ok, false);
  assert.equal(built().fileName, 'QFRemote-API说明书-alice-device-abc123.md');
});

test('12 current permission switches are written item by item, including an absent switch', () => {
  const out = built({ permissions: settings });
  assert.match(out.manual, /"keyboard":false/);
  assert.match(out.manual, /"master":true/);
  const missing = built({});
  assert.match(missing.manual, /权限项 screen  未提供/);
  assert.match(missing.manual, /权限快照：未提供/);
});

test('13 entry-contract delegates and does not keep a second writer', () => {
  const out = entry.buildManual(Object.assign({}, base, { secret: 'qfr_lea_' + 'd'.repeat(24), permissions: settings }));
  assert.equal(out.ok, true);
  assert.equal(out.manual.split('\n')[0], api.WARNING);
  assert.equal(out.manual.includes('qfr_lea_'), false);
  assert.equal(out.reconstructed, true);
});

test('14 ext desk ignores a secret argument; product desk keeps the curl appendix', () => {
  const secret = 'qfr_lea_' + 'e'.repeat(24);
  const row = { account: 'alice', deviceId: 'device-abc123', id: 'abcd1234', settings };
  const ext = extManual(row, secret);
  assert.equal(ext.split('\n')[0], api.WARNING);
  assert.equal(ext.includes(secret), false);
  const product = productManual(row);
  assert.equal(product.split('\n')[0], api.WARNING);
  assert.match(product, /设备：device-abc123/);
  assert.match(product, /QFR_BASE='https:\/\/app\.qfremote\.top'/);
  assert.equal(product.includes(secret), false);
});

test('15 lea shim starts with the canonical warning and still names real transport', () => {
  const secret = 'qfr_lea_' + 'f'.repeat(24);
  const text = buildKeyManual({
    record: { key_id: 'k_1234567890', account_id: 'alice', device_scope: 'device-abc123', status: 'active', quota_remaining: 4, expires_at: null },
    permissions: settings,
    commands: lea.COMMANDS,
    secret,
  });
  assert.equal(text.split('\n')[0], api.WARNING);
  assert.equal(text.includes(secret), false);
  assert.equal(text.includes('不限'), false);
  assert.match(text, /quota_remaining 4/);
  assert.match(text, /\/control\/connect/);
  assert.match(text, /X-QFR-Control-Id/);
  assert.match(text, /关旧钥、填新钥、重连、验证/);
  for (const command of api.COMMANDS) assert.ok(text.includes(command), command);
});

test('16 dart mirror matches warning, commands, permissions, interfaces, and filename rules', () => {
  const dart = fs.readFileSync(path.join(__dirname, '../../../android-app/lib/services/api_manual.dart'), 'utf8');
  assert.match(dart, /密钥必须同说明书交付/);
  assert.match(dart, /20261231-rebuild/);
  for (const command of api.COMMANDS) {
    assert.ok(dart.includes("'" + command + "'"), command);
    assert.match(dart, new RegExp("'" + command.replace('.', '\\.') + "': '" + api.PERMISSION[command] + "'"));
  }
  for (const item of api.INTERFACES) assert.ok(dart.includes("'" + item + "'"), item);
  assert.match(dart, /QFRemote-API说明书-\$a-\$d\.md/);
  assert.match(dart, /text\.contains\('\.\.'\)/);
});

test('17 page source wires the warning, both saves, copy, stale prompt, and the script', () => {
  const page = fs.readFileSync(path.join(__dirname, '../../webapp/app-bb5c2b25.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '../../webapp/index.html'), 'utf8');
  assert.equal((page.match(/密钥必须同说明书交付/g) || []).length >= 2, true);
  assert.match(page, /我已保存密钥/);
  assert.match(page, /我已保存说明书/);
  assert.match(page, /ak-close-delivery/);
  assert.match(page, /ak-copy-manual/);
  assert.match(page, /MUST_DELIVER_TOGETHER/);
  assert.match(page, /说明书已过期，须重新下载。/);
  assert.match(page, /QFManual\.confirmDelivery/);
  assert.match(page, /QFManual\.manualFileName/);
  assert.match(html, /<script src="api-manual\.js"><\/script>\s*<script src="app-bb5c2b25\.js"><\/script>/);
  const blue = page.match(/#2470[eE]0|#007[Aa]ff|#1a73e8/g);
  assert.equal(blue, null);
});

test('18 android entry keeps the hash and this run did not execute a device', () => {
  const main = fs.readFileSync(path.join(__dirname, '../../../android-app/lib/main.dart'), 'utf8');
  const web = fs.readFileSync(path.join(__dirname, '../../../android-app/lib/ui/web_page.dart'), 'utf8');
  assert.match(main, /onOpenApiKeys:\s*\(\)\s*=>\s*_openShellWeb\('API 密钥', '\$_startUrl#apikeys'\)/);
  assert.match(web, /initialUrlRequest:\s*URLRequest\(url:\s*WebUri\(widget\.url\)\)/);
  assert.equal(process.env.QFR_ANDROID_DEVICE_WALK || '', '');
});

test('19 create returns the manual and the flag, re-download has no key, other accounts are refused, permission writes are stale', async () => {
  const { fixture } = require('../lea/test/ai-session-fixture.cjs');
  const t = { after(fn) { this._after = this._after || []; this._after.push(fn); } };
  const { issue, call } = fixture(t);
  try {
    const created = await issue();
    assert.equal(created.ok, true);
    assert.equal(typeof created.key, 'string');
    assert.equal(created.mustDeliverTogether, true);
    assert.equal(created.manual.split('\n')[0], api.WARNING);
    assert.equal(created.manual.includes(created.key), false);
    assert.equal(created.reconstructed, true);
    assert.equal(typeof created.fingerprint, 'string');
    assert.match(created.manualFile, /^QFRemote-API说明书-alice-.+\.md$/);
    const again = await call('/keys/' + created.key_id + '/manual');
    assert.equal(again.status, 200);
    assert.equal(Object.hasOwn(again.json, 'key'), false);
    assert.equal(again.json.manual.includes(created.key), false);
    assert.equal(again.json.mustDeliverTogether, undefined);
    assert.equal((await call('/keys/' + created.key_id + '/manual', { user: 'bob' })).status, 404);
    const saved = await call('/permissions', { body: { items: { keyboard: false } } });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.stale, true);
    const next = await call('/keys/' + created.key_id + '/manual');
    assert.match(next.json.manual, /"keyboard":false/);
    assert.notEqual(next.json.fingerprint, created.fingerprint);
    assert.equal(next.json.manual.includes(created.key), false);
  } finally {
    for (const fn of t._after || []) fn();
  }
});
