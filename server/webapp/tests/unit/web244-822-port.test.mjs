// WEB244 8222058 移植（账号隔离/文件/聊天失败修复）→ 3.0 模块形态回归。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadApp, deferred } from './load-app.mjs';
import { loadWebapp, createLocalStorage } from './load-webapp.mjs';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const assets = JSON.parse(fs.readFileSync(path.join(dir, 'ASSETS.json'), 'utf8')).files;
const app = fs.readFileSync(path.join(dir, assets['app.js']), 'utf8');
const ui = fs.readFileSync(path.join(dir, assets['qf-ui.js']), 'utf8');
const runtime = fs.readFileSync(path.join(dir, assets['qf-runtime.js']), 'utf8');

test('822 confirmModal: stale-session confirm does not run onOk', () => {
  const ctx = loadApp();
  ctx.run(`globalThis.__btns = null; showModal = (t, b, btns) => { globalThis.__btns = btns; };`);
  let ran = 0;
  ctx.__onOk = () => { ran++; };
  ctx.run(`confirmModal('t', 'x', '确认', __onOk); S.sessGen++;`);
  ctx.run(`__btns[1].onClick()`);
  assert.equal(ran, 0);
  ctx.run(`confirmModal('t', 'x', '确认', __onOk); __btns[1].onClick();`);
  assert.equal(ran, 1);
  assert.match(ui, /danger: true, onClick: \(\) => \{ if \(live\(\) && onOk\)/); // 5cd onCancel/live 守卫取代 gen 直比，danger 保留
});

test('822 refreshMyProfile: late profile for old account is dropped', async () => {
  const ctx = loadApp();
  const d = deferred();
  ctx.__apiP = d.promise;
  ctx.run(`S.auth='in'; S.user='old'; api = () => __apiP;`);
  const p = ctx.run(`refreshMyProfile()`);
  ctx.run(`S.sessGen++; S.user='new';`);
  d.resolve({ status: 200, json: { ok: true, username: 'old', effectiveNickname: '旧昵称' } });
  assert.equal(await p, null);
  assert.equal(ctx.run(`MyProfile`), null);
  assert.equal(ctx.run(`S.user`), 'new');
});

test('822 refreshMyProfileLazy: clearMyProfile releases flight, late done keeps newer flight', async () => {
  const ctx = loadApp();
  const d = deferred();
  ctx.__apiP = d.promise;
  ctx.run(`S.auth='in'; S.user='old'; api = () => __apiP; refreshMyProfileLazy();`);
  assert.notEqual(ctx.run(`refreshMyProfileLazy._p`), null);
  ctx.run(`clearMyProfile();`);
  assert.equal(ctx.run(`refreshMyProfileLazy._p`), null);
  ctx.run(`refreshMyProfileLazy._p = 'newer';`);
  d.resolve({ status: 200, json: { ok: true, username: 'old' } });
  await new Promise(setImmediate);
  assert.equal(ctx.run(`refreshMyProfileLazy._p`), 'newer');
});

test('822 xhrSendFile: abort/timeout settle as networkError, never hang', async () => {
  for (const ev of ['onabort', 'ontimeout', 'onerror']) {
    const ctx = loadApp();
    ctx.XMLHttpRequest = class {
      constructor() { this.upload = {}; }
      open() {} setRequestHeader() {}
      send() { this[ev](); }
      abort() {}
    };
    const r = await ctx.run(`xhrSendFile({ filename: 'a' })`);
    assert.equal(r.networkError, true, ev);
    assert.equal(r.status, 0, ev);
  }
  const ctx = loadApp();
  ctx.XMLHttpRequest = class { constructor() { this.upload = {}; } open() { throw new Error('sync'); } };
  assert.equal((await ctx.run(`xhrSendFile({})`)).networkError, true);
});

test('822 readFileBase64: read failure rejects (e8b chunked reader supersedes FileReader abort)', async () => {
  const ctx = loadApp();
  const bad = { size: 3, slice: () => ({ arrayBuffer: async () => { throw new Error('文件读取已取消，请重新选择文件。'); } }) };
  ctx.__badFile = bad;
  await assert.rejects(ctx.run(`readFileBase64(__badFile)`), /文件读取已取消/);
});

test('822 downloadStagedFile: short stream vs Content-Length is not saved as success', async () => {
  const mkFetch = (headers, chunks) => async () => ({
    ok: true, status: 200,
    headers: { get: (k) => headers[k] ?? null },
    body: { getReader: () => { let i = 0; return {
      read: async () => i < chunks.length ? { done: false, value: chunks[i++] } : { done: true },
      cancel: async () => {}, releaseLock() {},
    }; } },
  });
  const short = loadApp({ fetch: mkFetch({ 'Content-Length': '5' }, [new Uint8Array([1, 2])]) });
  await assert.rejects(short.run(`downloadStagedFile('id', 'f.bin')`), /下载中断/);
  // gzip 编码时 Content-Length 不是明文长度，不得误判不完整（走到建 a 标签即算下载成功路径，
  // 沙箱 document 桩无 click 完整实现，故只断言不抛「下载中断/不完整」）。
  const gz = loadApp({ fetch: mkFetch({ 'Content-Length': '5', 'Content-Encoding': 'gzip' }, [new Uint8Array([1, 2])]) });
  await gz.run(`downloadStagedFile('id', 'f.bin')`).then(
    () => {},
    (e) => assert.doesNotMatch(String(e && e.message), /下载中断|下载不完整/),
  );
  assert.match(runtime, /incomplete-download/);
  assert.match(runtime, /reader\.releaseLock\(\)/);
});

test('822 BanLock.recheck: identity change during recheck drops old verdict', async () => {
  const ctx = loadApp();
  const d = deferred();
  ctx.__apiP = d.promise;
  ctx.run(`BanLock.state='locked'; api = () => __apiP;`);
  const p = ctx.run(`BanLock.recheck(false)`);
  ctx.run(`S.sessGen++;`);
  d.resolve({ status: 401, json: null });
  await p;
  assert.equal(ctx.run(`BanLock.state`), 'locked'); // 未被旧 401 打进 expired
});

test('822 chat poll kernel: non-safe-integer seq filtered, cursor not advanced by bad events', () => {
  const { qfChatSyncPlanPage, qfChatSyncAdvanceCursor } = loadWebapp().__qf;
  const plan = qfChatSyncPlanPage({ events: [{ seq: 3 }, { seq: 1.5 }, { seq: '9' }, null, { seq: 5 }] }, 0);
  assert.deepEqual(plan.events.map((e) => e.seq), [3, 5]);
  assert.equal(qfChatSyncAdvanceCursor([{ seq: 2.5 }, { seq: 4 }], 1), 4);
  assert.equal(qfChatSyncPlanPage({ events: 'nope' }, 0).events.length, 0);
});

test('822 SavedCred: legacy stored password scrubbed on load, only account kept', () => {
  const ls = createLocalStorage();
  ls.setItem('qf-console-cred', JSON.stringify({ u: 'alice', p: 'secret' }));
  const ctx = loadApp({ localStorage: ls });
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.run(`SavedCred.load()`))), { u: 'alice' });
  assert.doesNotMatch(ls.getItem('qf-console-cred'), /secret/);
  assert.match(app, /SavedCred\.load\(\); \/\/ WEB244 8222058：启动即洗掉旧版落盘密码/);
  assert.match(app, /const savedAccount = SavedCred\.load\(\)/);
});

test('822 checkSession 401: sessGen bumped and identity cleared even when already out', async () => {
  const ctx = loadApp();
  ctx.run(`S.auth='out'; S.user='ghost'; api = async () => ({ status: 401, json: null });`);
  const gen0 = ctx.run(`S.sessGen`);
  assert.equal(await ctx.run(`checkSessionInner(true)`), false);
  assert.equal(ctx.run(`S.sessGen`), gen0 + 1);
  assert.equal(ctx.run(`S.user`), null);
});

test('822 checkSession restricted switch: userSwitched defined, no ReferenceError', async () => {
  const ctx = loadApp();
  ctx.run(`showAuth = () => {}; toast = () => {};
    S.auth='in'; S.user='old';
    S.license = { ok: true, decision: { allow: false, code: 'G5' } };
    api = async () => ({ status: 200, json: { ok: true, username: 'new', webEnabled: false, hasKey: false, decision: { allow: false, code: 'X9' } } });`);
  assert.equal(await ctx.run(`checkSessionInner(true)`), false);
  assert.equal(ctx.run(`S.auth`), 'out');
});

test('822 app stale guards ported (devices/lock/file-send/points/profile/chat/logout)', () => {
  assert.match(app, /badgeEpoch\+\+; badgeFlight = null; badgeLastFetch = 0; setFriendBadge\(-1\); \} catch \(e\) \{\} \/\/ WEB244 8222058/);
  assert.match(app, /api\('\/logout', \{ timeoutMs: 8000, retry: false \}\)/);
  assert.doesNotMatch(app, /Promise\.race\(\[\s*api\('\/logout'\)/);
  const directory=app.slice(app.indexOf('function renderProductDirectory'),app.indexOf('function applyLockDevices'));
  assert.match(app, /Views\.devices[\s\S]{0,160}renderProductDirectory\(view, seq\)/);
  assert.match(directory, /panel\.isConnected && view\.contains\(panel\)/);
  assert.match(directory, /S\.user === owner && S\.sessGen === generation && renderSeq === paint/);
  assert.match(directory, /active===op&&alive\(\)&&!op\.ctrl\.signal\.aborted/);
  assert.match(app, /initLockPanel[\s\S]{0,300}const stale = \(\) => gen !== S\.sessGen \|\| !body\.isConnected/);
  assert.match(app, /mountFileSend[\s\S]{0,200}const stale = \(\) => gen !== S\.sessGen \|\| !container\.isConnected/);
  assert.match(app, /const fromNode = fromSel\.value \|\| undefined/);
  assert.match(app, /Promise\.all\(\[api\('\/points\/api\/me'\)/);
  assert.match(app, /if \(gen !== S\.sessGen \|\| !box\.isConnected\) return;/);
  assert.match(app, /Views\.profile[\s\S]{0,200}const stale = \(\) => gen !== S\.sessGen \|\| !view\.isConnected/);
  assert.match(app, /chLeaveConversation\(\) \{\n  const draftInput = chEl\('chInput'\)/);
  // 保稿必须发生在第一处 await 之前；失败时共享输入框可能已属于另一会话。
  const send = app.slice(app.indexOf('async function chSendMessage()'), app.indexOf('async function chRecallMessage'));
  assert.match(send, /chSaveDraft\(target, raw, owner\);[\s\S]*await chConvKey\(target\)/);
  assert.doesNotMatch(send, /chSaveDraft\(target, input\.value\)/);
});
