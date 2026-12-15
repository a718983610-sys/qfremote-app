'use strict';
// 合成后：试用说明仍单列，不把积分兑换、转赠写进试用说明。
// 现行规则不再命名为「2.3.1 现行规则」，也不再声明覆盖知识库
// （structural-four 晚于 web-three-way，两套提示词标题不能同时成立）。
// 苹果端没有查询密钥入口，文案不得写「走同一网页入口」。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { KB_ENTRIES } = require('./kb-data');
const { CURRENT_RULES, TRIAL_NOTE_30, licenseWebPhrase, licenseStatusText, buildAiSystemPrompt } = require('./support');

const f23 = KB_ENTRIES.find((e) => e.id === 'F23');
assert.ok(f23, 'F23 missing');
for (const text of [f23.formal, f23.plain]) {
  assert.equal(text.includes('苹果端'), false);
  assert.equal(text.includes('同一网页入口'), false);
  assert.equal(text.includes('不包含网页版') || text.includes('不能开网页版'), true);
  assert.equal(text.includes('网页版尚未开通'), true);
}
assert.equal(TRIAL_NOTE_30.includes('转赠'), false);
assert.equal(TRIAL_NOTE_30.includes('积分'), false);
assert.equal(TRIAL_NOTE_30.includes('不包含网页版远程控制'), true);
assert.equal(CURRENT_RULES.includes('转赠：仅付费密钥可转赠'), true);
assert.equal(CURRENT_RULES.includes('福利中心兑换：200 分兑 1 日密钥'), true);
const prompt = buildAiSystemPrompt({ tone: 'formal' });
assert.equal(prompt.includes('3.0 现行规则'), false);
assert.equal(prompt.includes('【3.0 试用说明'), true);
assert.equal(prompt.includes('2.3.1 现行规则'), false);
assert.equal(prompt.includes('不改写积分兑换、转赠'), true);

const now = Date.parse('2026-12-14T00:00:00Z');
function noWrongLabels(text) {
  assert.equal(text.includes('已开通'), false, text);
  assert.equal(text.includes('试用已到期'), false, text);
}
const trialClosed = licenseStatusText({
  found: true, displayStatus: '试用已到期', planName: 'QFRemote 试用套餐',
  webEnabled: false, webBy: null, trialExpiresMs: now + 3600000
}, now);
noWrongLabels(trialClosed);
assert.equal(trialClosed.includes('网页版尚未开通'), true);
const trialFlag = licenseStatusText({
  found: true, displayStatus: '正常', webEnabled: true, webBy: 'trial', trialExpiresMs: now + 3600000
}, now);
noWrongLabels(trialFlag);
const paid = licenseStatusText({
  found: true, displayStatus: '正常', webEnabled: true, webBy: 'paid'
}, now);
assert.equal(paid.includes('网页版：已开通'), true);
assert.equal(licenseWebPhrase({ webEnabled: true, webBy: 'paid' }), '已开通');

const assets = JSON.parse(fs.readFileSync(path.join(__dirname, '../../webapp/ASSETS.json'), 'utf8'));
const schemaPath = path.join(__dirname, '../../webapp', assets.files['qf-schema.js']);
const schema = fs.readFileSync(schemaPath, 'utf8');
const fnSrc = schema.match(/function statusSummary\(j\) \{[\s\S]*?\n\}/);
assert.ok(fnSrc, 'statusSummary missing');
const statusSummary = new Function('fmtDate', `${fnSrc[0]}; return statusSummary;`)(() => '日期');
const prev = Date.now;
Date.now = () => now;
try {
  const closed = statusSummary({ displayStatus: '试用已到期', webEnabled: false, webBy: null, trialExpiresMs: now + 1000 });
  noWrongLabels(closed);
  assert.equal(closed.includes('网页版尚未开通'), true);
  const opened = statusSummary({ displayStatus: '正常', webEnabled: true, webBy: 'paid' });
  assert.equal(opened.includes('网页版：已开通'), true);
} finally {
  Date.now = prev;
}

// —— 复核反例回归 ——
// 1) 整段提示词只留一套试用规则：删掉两句「试用可用网页版」冲突旧句；积分/转赠不动
assert.equal(CURRENT_RULES.includes('试用期内软件端（电脑版/手机版）与网页版均可使用'), false);
assert.equal(CURRENT_RULES.includes('账号在免费试用期内亦可使用'), false);
assert.equal(prompt.includes('试用期内软件端（电脑版/手机版）与网页版均可使用'), false);
assert.equal(prompt.includes('账号在免费试用期内亦可使用'), false);
assert.equal(CURRENT_RULES.includes('转赠：仅付费密钥可转赠'), true);
assert.equal(CURRENT_RULES.includes('福利中心兑换：200 分兑 1 日密钥'), true);
assert.equal(prompt.includes(TRIAL_NOTE_30), true);

// 2) 冻结＋试用状态冲突：不得整条替换成「试用中」
const frozenConflict = licenseStatusText({
  found: true, displayStatus: '已冻结', planName: 'QFRemote 试用套餐',
  webEnabled: false, webBy: null, trialExpiresMs: now + 3600000
}, now);
assert.equal(frozenConflict.includes('账户状态：已冻结'), true, frozenConflict);
assert.equal(frozenConflict.includes('账户状态：试用中'), false, frozenConflict);
const frozenCompound = licenseStatusText({
  found: true, displayStatus: '已冻结（试用已到期）', planName: 'QFRemote 试用套餐',
  webEnabled: false, webBy: null, trialExpiresMs: now + 3600000
}, now);
assert.equal(frozenCompound.includes('已冻结'), true, frozenCompound);
assert.equal(frozenCompound.includes('账户状态：试用中'), false, frozenCompound);
const bannedConflict = licenseStatusText({
  found: true, displayStatus: '已封禁', planName: 'QFRemote 试用套餐',
  webEnabled: false, webBy: null, trialExpiresMs: now + 3600000
}, now);
assert.equal(bannedConflict.includes('账户状态：已封禁'), true, bannedConflict);
assert.equal(bannedConflict.includes('账户状态：试用中'), false, bannedConflict);

// 3) 真实到期：试用确实过期时保留「试用已到期」，不改写成「试用中」
const realExpired = licenseStatusText({
  found: true, displayStatus: '试用已到期', planName: 'QFRemote 试用套餐',
  webEnabled: false, webBy: null, trialExpiresMs: now - 3600000
}, now);
assert.equal(realExpired.includes('账户状态：试用已到期'), true, realExpired);
assert.equal(realExpired.includes('账户状态：试用中'), false, realExpired);

// 4) 有效付费仍开通
const paidOpen = licenseStatusText({
  found: true, displayStatus: '正常', webEnabled: true, webBy: 'paid'
}, now);
assert.equal(paidOpen.includes('网页版：已开通'), true, paidOpen);

// schema 侧同步：冻结/封禁不被整条替换；真实到期保留；付费开通
Date.now = () => now;
try {
  const frozenSum = statusSummary({ displayStatus: '已冻结（试用已到期）', webEnabled: false, webBy: null, trialExpiresMs: now + 1000 });
  assert.equal(frozenSum.includes('已冻结'), true, frozenSum);
  assert.equal(frozenSum.includes('状态：试用中'), false, frozenSum);
  const expiredSum = statusSummary({ displayStatus: '试用已到期', webEnabled: false, webBy: null, trialExpiresMs: now - 1000 });
  assert.equal(expiredSum.includes('状态：试用已到期'), true, expiredSum);
  const paidSum = statusSummary({ displayStatus: '正常', webEnabled: true, webBy: 'paid' });
  assert.equal(paidSum.includes('网页版：已开通'), true, paidSum);
} finally {
  Date.now = prev;
}

console.log('ok  - review counterexamples: single trial rule, freeze/ban preserved, real expiry, paid open');
console.log('ok  - trial note is separate and status labels hold');
