'use strict';
// X2 第七轮 §2 末回归：强制下线回执不得误报。旧文案只看顶层 error，
// webPush.pushed=false / 恢复未确认时仍报「已强制下线已登录会话」。
// 四组结果：推送成功且恢复、推送失败、恢复未确认（含 already-locked）、
// 顶层 error/null。运行前置同 test-guardcheck.js（隔离临时目录）。
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qfext-flfb-'));
process.env.QFEXT_NO_LISTEN = '1';
process.env.QFEXT_DATA_DIR = path.join(tmp, 'data');
process.env.QFEXT_DB_FILE = path.join(tmp, 'no-such.db');
process.env.QFEXT_LEDGER_FILE = path.join(tmp, 'no-ledger.json');
fs.mkdirSync(path.join(tmp, 'lic'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'lic', 'state.json'), JSON.stringify({ version: 1, accounts: {}, keys: {}, keyStrHashes: {} }));
process.env.QFLIC_DIR = path.join(tmp, 'lic');

const { forceLogoutFeedback } = require('./server');

let passed = 0, failed = 0;
function t(name, cond) {
  if (cond) { passed++; console.log('ok  -', name); }
  else { failed++; console.log('FAIL-', name); }
}
const base = { revokedXids: 2, extSessionsCleared: 1 };

// 组 1：推送关闭成功且权限位已恢复——可报已完成，并呈现已做动作计数。
const g1 = forceLogoutFeedback({ ...base, webPush: { pushed: true, detail: 'closed-and-restored' } });
t('组1 成功：报已推送关闭且权限位已恢复', g1.includes('已推送关闭在线网页会话') && g1.includes('权限位已恢复'));
t('组1 成功：呈现已做动作计数', g1.includes('已撤销已知登录凭证 2 条') && g1.includes('清除本站会话 1 条'));
t('组1 成功：不带未确认警示', !g1.includes('未确认') && !g1.includes('可能仍可用'));

// 组 2：推送失败（pushed=false）——已做动作照报，下线结果报未确认。
for (const detail of ['lock-cmd-failed', 'users-cmd-failed', 'svc-config-unavailable', 'user-not-found']) {
  const g2 = forceLogoutFeedback({ ...base, webPush: { pushed: false, detail } });
  t('组2 推送失败 ' + detail + '：报未确认下线', g2.includes('未确认下线') && g2.includes('可能仍可用') && g2.includes(detail));
  t('组2 推送失败 ' + detail + '：不宣称已下线', !g2.includes('已强制下线') && !g2.includes('已推送关闭'));
}
const g2b = forceLogoutFeedback({ ...base, webPush: { pushed: false, detail: 'skipped-guarded-admin' } });
t('组2 护栏跳过：报跳过且未确认', g2b.includes('因护栏跳过') && g2b.includes('未确认下线'));
const g2c = forceLogoutFeedback({ ...base, webPush: { pushed: false, detail: 'error:/opt/secret/path boom' } });
t('组2 异常 detail：不透传异常原文/路径', !g2c.includes('/opt/secret') && g2c.includes('未确认下线'));

// 组 3：已推送关闭但恢复未确认 / 已锁定未推送——分开呈现，不报全成功。
const g3 = forceLogoutFeedback({ ...base, webPush: { pushed: true, detail: 'closed-restore-unconfirmed' } });
t('组3 恢复未确认：报已推送关闭+恢复未确认', g3.includes('已推送关闭在线网页会话') && g3.includes('恢复未确认'));
t('组3 恢复未确认：不宣称权限位已恢复', !g3.includes('权限位已恢复'));
const g3b = forceLogoutFeedback({ ...base, webPush: { pushed: true, detail: 'already-locked' } });
t('组3 已锁定：报未执行关闭推送+最终状态未确认', g3b.includes('未执行关闭推送') && g3b.includes('最终状态未确认'));

// 组 4：顶层 error / null / 缺 webPush——一律未确认，不宣称已下线。
for (const [name, exec] of [['顶层 error', { error: 'boom' }], ['null', null], ['undefined', undefined]]) {
  const g4 = forceLogoutFeedback(exec);
  t('组4 ' + name + '：报未确认完成', g4.includes('未确认完成') && g4.includes('可能仍可用') && !g4.includes('已强制下线'));
}
const g4b = forceLogoutFeedback({ ...base });
t('组4 缺 webPush：报未确认下线', g4b.includes('未确认下线'));

// 两处回执（转赠领取、管理员收回）都须走同一文案函数，旧无条件宣称已删。
const src = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
t('接线：领取回执走 forceLogoutFeedback(fl)', src.includes('forceLogoutFeedback(fl)'));
t('接线：收回回执走 forceLogoutFeedback(forceLogoutExec)', src.includes('forceLogoutFeedback(forceLogoutExec)'));
t('接线：旧无条件文案已删除', !src.includes('其在线会话已强制下线') && !src.includes("'已强制下线已登录会话。'"));

console.log(`\n${passed} passed, ${failed} failed`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
