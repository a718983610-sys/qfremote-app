'use strict';
// 仅临时目录、虚构用户、本机随机端口；图片审核结果可控，不访问外部服务。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const http = require('node:http'), { once } = require('node:events');
const { createHash, randomBytes } = require('node:crypto');
const { createProfileCore } = require('./profile-core');
const reviewModule = require('./profile-review');
const T = Date.parse('2026-12-13T08:00:00Z'), expired = T + 31 * 86400000;
const name = 'fixture-avatar';
// 两张同格式、同长度、内容不同的有效 1 × 1 PNG。
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==', 'base64');
const second = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==', 'base64');
const body = (data = png) => ({ avatar: { mime: 'image/png', dataBase64: data.toString('base64') } });
function fixture(t, opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qfr-profile-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const events = [], logs = [], waits = [];
  const open = () => createProfileCore({ dataDir, reviewModule,
    log: e => logs.push(e), imageMod: () => new Promise(resolve => waits.push(resolve)),
    events: { enqueue: (...a) => events.push(a), resolve: (...a) => events.push(a) }, ...opts });
  return { open, core: open(), waits, events, logs, dir: dataDir };
}
async function rejected(t) {
  const f = fixture(t, { imageMod: async () => ({ usable: false }) });
  const { json } = await f.core.submit(name, body(), T);
  assert.equal(json.applied, false);
  return { ...f, id: json.reviewId, file: path.join(f.core._files.modAvatarsDir, json.reviewId + '.img') };
}
for (const action of ['reset', 'delete', 'migrate', 'freeze', 'ban', 'disabled']) {
  test('在途审核不覆盖更晚处置：' + action, async t => {
    const flags = {};
    const { core, waits, open, dir } = fixture(t, { accountStatus: () => flags });
    const pending = core.submit(name, body(), T);
    if (action === 'reset') core.adminReset(name, { resetAvatar: true }, T);
    if (action === 'delete') await core.submit(name, { avatar: null }, T);
    if (action === 'migrate') core.migrateProfile(name, 'fixture-renamed');
    if (action === 'freeze') flags.frozen = true;
    if (action === 'ban') flags.banned = true;
    if (action === 'disabled') fs.writeFileSync(path.join(dir, 'profile-config.json'), '{"enabled":false}');
    waits[0]({ usable: true });
    const r = await pending;
    assert.equal(r.status, ['reset', 'delete', 'migrate'].includes(action) ? 409 : 403);
    assert.equal(r.json.ok, false);
    assert.deepEqual(fs.readdirSync(core._files.avatarsDir), []);
    assert.deepEqual(open().listRecords(name), []);
  });
}
test('同秒乱序仅最后一笔生效；昵称变更不打断头像；过时拒绝不留快照', async t => {
  const { core, open, waits } = fixture(t);
  const first = core.submit(name, body(), T);
  const next = core.submit(name, body(), T);
  const last = core.submit(name, body(second), T);
  assert.equal((await core.submit(name, { nickname: '云上测试' }, T)).json.applied, true);
  waits[1]({ usable: false });
  assert.equal((await next).json.code, 'PROFILE_SUBMIT_SUPERSEDED');
  waits[2]({ usable: true });
  assert.equal((await last).json.applied, true);
  waits[0]({ usable: true });
  assert.equal((await first).json.code, 'PROFILE_SUBMIT_SUPERSEDED');
  assert.deepEqual(open().readAvatar(name).bytes, second);
  assert.equal(open().viewOf(name).nickname, '云上测试');
  assert.equal(open().listRecords(name).length, 2);
  assert.deepEqual(fs.readdirSync(core._files.modAvatarsDir), []);
});
test('最后一个日限名额由在途头像保留，审核异常后释放', async t => {
  const { core, waits } = fixture(t, { submitPerDay: 1 });
  const pending = core.submit(name, body(), T);
  assert.equal((await core.submit(name, { nickname: '测试' }, T)).status, 429);
  waits[0](null);
  assert.equal((await pending).json.code, 'PROFILE_MOD_UNAVAILABLE');
  assert.equal((await core.submit(name, { nickname: '测试' }, T)).status, 200);
});
test('原件缺失不占一次申诉；恢复后入队，调换同长同格式图片不许补生效', async t => {
  const { core, id, file, events, open } = await rejected(t);
  fs.unlinkSync(file);
  assert.equal(core.appeal(name, id, '', T).json.code, 'PROFILE_SNAPSHOT_GONE');
  assert.equal(core.listRecords(name)[0].hasSnapshot, false);
  assert.equal(events.length, 0);
  fs.writeFileSync(file, png);
  assert.equal(core.appeal(name, id, '请复核', T).status, 200);
  assert.equal(events.length, 1);
  fs.writeFileSync(file, second);
  const again = open();
  assert.equal(again.getSnapshot(id), null);
  assert.equal(again.decideAppeal(id, 'approve', '', 'fixture-admin', T).status, 503);
  assert.equal(again.pendingAppeals()[0].hasSnapshot, false);
  assert.equal(again.readAvatar(name), null);
  assert.equal(again.cleanupSnapshots(expired), 0);
  assert.equal(events.length, 1);
  fs.writeFileSync(file, png);
  assert.equal(again.decideAppeal(id, 'approve', '', 'fixture-admin', T).json.applied, true);
  assert.equal(events.length, 2);
  assert.deepEqual(open().readAvatar(name).bytes, png);
  assert.equal(open().pendingAppeals().length, 0);
  assert.equal(again.cleanupSnapshots(expired), 1);
  assert.equal(fs.existsSync(file), false);
});
test('旧行无摘要可按既有格式复核，审核中读取异常不等同过期', async t => {
  const { core, open, id, file } = await rejected(t);
  const ledger = JSON.parse(fs.readFileSync(core._files.modFile));
  delete ledger.items[0].snapshotSha;
  fs.writeFileSync(core._files.modFile, JSON.stringify(ledger));
  const old = open();
  fs.writeFileSync(file, 'not image data');
  assert.equal(old.appeal(name, id, '', T).json.code, 'PROFILE_SNAPSHOT_UNAVAILABLE');
  fs.writeFileSync(file, png);
  assert.equal(old.appeal(name, id, '', T).status, 200);
  fs.unlinkSync(file);
  assert.equal(old.decideAppeal(id, 'approve', '', 'fixture-admin', T).status, 409);
  assert.equal(old.decideAppeal(id, 'reject', '请重新提交', 'fixture-admin', T).status, 200);
});
test('清理遇到删除或台账故障时保留可重试记录，不谎报成功', async t => {
  const { core, file, logs, open } = await rejected(t);
  const unlink = fs.unlinkSync;
  const blocker = t.mock.method(fs, 'unlinkSync', p => {
    if (p === file) throw Object.assign(new Error('fixture'), { code: 'EBUSY' });
    return unlink(p);
  });
  assert.equal(core.cleanupSnapshots(expired), 0);
  blocker.mock.restore();
  assert.equal(logs.at(-1).ev, 'profile-snapshot-delete-failed');
  assert.equal(open().listRecords(name)[0].hasSnapshot, true);
  const tmp = core._files.modFile + '.tmp';
  fs.mkdirSync(tmp);
  assert.throws(() => core.cleanupSnapshots(expired));
  assert.equal(core.listRecords(name)[0].hasSnapshot, false);
  assert.equal(open().listRecords(name)[0].hasSnapshot, false);
  fs.rmdirSync(tmp);
  assert.equal(core.cleanupSnapshots(expired), 1);
  assert.equal(open().cleanupSnapshots(expired), 0);
});
test('读取短暂故障不能清掉旧头像或在无备份下覆盖；删除失败不能返回成功', async t => {
  const { core, open } = fixture(t, { imageMod: async () => ({ usable: true }) });
  const file = path.join(core._files.avatarsDir, name + '.img');
  assert.equal((await core.submit(name, body(), T)).json.applied, true);
  const read = fs.readFileSync;
  const failure = Object.assign(new Error('fixture'), { code: 'EIO' });
  const io = t.mock.method(fs, 'readFileSync', (p, ...args) => {
    if (p === file) throw failure;
    return read(p, ...args);
  });
  const again = open();
  assert.equal(again.viewOf(name).hasAvatar, true);
  assert.equal((await again.submit(name, body(second), T)).json.code, 'PROFILE_PERSIST_FAILED');
  io.mock.restore();
  const unlink = fs.unlinkSync;
  const block = t.mock.method(fs, 'unlinkSync', p => { if (p === file) throw failure; return unlink(p); });
  assert.throws(() => again.adminReset(name, { resetAvatar: true }, T), { code: 'EIO' });
  block.mock.restore();
  assert.deepEqual(open().readAvatar(name).bytes, png);
  assert.equal(open().listRecords(name).length, 1);
});
test('重复列表不反复读取图片，但申诉仍须重读通过；读失败不占用申诉', async t => {
  const { core, id, file, events } = await rejected(t);
  const read = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', (p, ...args) => {
    if (p === file && ++reads > 1) throw Object.assign(new Error('fixture'), { code: 'EIO' });
    return read(p, ...args);
  });
  assert.equal(core.listRecords(name)[0].hasSnapshot, true);
  assert.equal(core.listRecords(name)[0].hasSnapshot, true);
  assert.equal(reads, 1);
  assert.equal(core.appeal(name, id, '', T).status, 503);
  assert.equal(core.pendingAppeals().length, 0);
  assert.equal(events.length, 0);
});
test('真实 HTTP：删除后审核迟到，记录和头像均不复活；原件丢失不能发起申诉', { timeout: 10000 }, async t => {
  const { dir } = fixture(t), lic = path.join(dir, 'lic');
  fs.mkdirSync(lic);
  fs.writeFileSync(path.join(lic, 'state.json'), JSON.stringify({ version: 1, accounts: {}, keys: {}, keyStrHashes: {} }));
  const nonce = randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify({
    [createHash('sha256').update(nonce).digest('hex')]: { user: name, siteadmin: 0, exp: Date.now() + 60000 },
  }), { mode: 0o600 });
  const env = { QFEXT_NO_LISTEN: '1', QFLIC_DIR: lic, QFEXT_DIR: dir, QFEXT_DATA_DIR: dir, QFEXT_MC_DATA_DIR: dir,
    QFEXT_DB_FILE: path.join(dir, 'db'), QFPROFILE_ALLOW_STUB: '0' };
  const old = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  let server, start, settle;
  const entered = new Promise(resolve => { start = resolve; });
  let moderate = () => new Promise(resolve => { settle = resolve; start(); });
  const moderator = t.mock.method(require('./profile-imagemod'), 'createGlmImageModerator', () => () => moderate());
  const create = http.createServer;
  const capture = t.mock.method(http, 'createServer', (...args) => (server = create(...args)));
  Object.assign(process.env, env);
  try { require('./server'); } finally {
    capture.mock.restore(); moderator.mock.restore();
    for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; }
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  async function request(url, payload) {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/profile/' + url, {
      method: payload ? 'POST' : 'GET', body: payload && JSON.stringify(payload),
      headers: { 'Content-Type': 'application/json', Cookie: 'qfr_ext=' + nonce },
    });
    return { status: res.status, json: await res.json() };
  }
  const sent = request('mod/submit', body());
  await entered;
  const deleted = await request('mod/submit', { avatar: null });
  settle({ usable: true });
  assert.equal(deleted.json.deleted, true);
  assert.equal((await sent).status, 409);
  assert.equal((await request('api/me')).json.hasAvatar, false);
  assert.equal((await request('avatar')).status, 404);
  assert.deepEqual((await request('mod/records')).json.records, []);
  moderate = async () => ({ usable: false });
  const id = (await request('mod/submit', body())).json.reviewId;
  fs.unlinkSync(path.join(dir, 'avatars-mod', id + '.img'));
  assert.equal((await request('mod/' + id + '/appeal', { note: '复核' })).status, 409);
  const [row] = (await request('mod/records')).json.records;
  assert.equal(row.appealStatus, 'none');
  assert.equal(row.hasSnapshot, false);
  assert.equal(row.snapshotSha, undefined);
});
