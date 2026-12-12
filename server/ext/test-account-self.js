'use strict';
// account-self 纯逻辑单测（2026-12-13）：密码规则、原因清洗、限流、spool 路径。
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const { validateNewPassword, sanitizeReason, createAttemptLimiter, spoolFor } = require('./account-self');
let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };

ok(validateNewPassword('a'.repeat(8)).ok, '8 位合格');
ok(validateNewPassword('a'.repeat(256)).ok, '256 位合格');
ok(!validateNewPassword('a'.repeat(7)).ok, '7 位拒绝');
ok(!validateNewPassword('a'.repeat(257)).ok, '257 位拒绝');
ok(!validateNewPassword('        ').ok, '全空白拒绝');
ok(validateNewPassword('        ').code === 'BAD_PASSWORD_BLANK', '空白错误码');

ok(sanitizeReason('  想换平台\u0000\u001f了  '.repeat(40)).length <= 200, '原因截断与控制字符清除');
ok(sanitizeReason('') === null && sanitizeReason(null) === null, '空原因归一 null');

// 限流：固定时钟注入，5 次失败锁定 30 分钟
let t = 1000000;
const lim = createAttemptLimiter({ maxFails: 5, windowMs: 600000, lockMs: 1800000, clock: () => t });
ok(!lim.check('u1').locked, '初始未锁');
for (let i = 0; i < 4; i++) lim.onFail('u1');
ok(!lim.check('u1').locked, '第 4 次失败仍可用');
lim.onFail('u1');
const g = lim.check('u1');
ok(g.locked && g.retrySec === 1800, '第 5 次失败锁定 30 分钟');
t += 60000; // 1 分钟后仍在锁内
ok(lim.check('u1').locked, '锁内仍锁');
lim.onSuccess('u1');
ok(!lim.check('u1').locked, '成功解锁');
// 窗口过期后计数清零（不靠成功）
lim.onFail('u2'); lim.onFail('u2');
t += 601000;
ok(lim.check('u2').fails === 0, '窗口过期清零');

const sp = spoolFor(path.join(os.tmpdir(), 'x'), 'tok123');
ok(sp === path.join(os.tmpdir(), 'x', 'pwchange-spool', 'tok123.json'), 'spool 路径');

console.log(`account-self tests PASS ${n}/${n}`);
