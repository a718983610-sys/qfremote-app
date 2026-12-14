'use strict';
// 3.0 只单列试用说明。旧摘要仍叫 2.3.1，不把积分兑换、转赠标成 3.0。
// 苹果端没有查询密钥入口，文案不得写「走同一网页入口」。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { KB_ENTRIES } = require('./kb-data');
const { RULES_231, TRIAL_NOTE_30, licenseWebPhrase, licenseStatusText, buildAiSystemPrompt } = require('./support');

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
assert.equal(RULES_231.includes('转赠：仅付费密钥可转赠'), true);
assert.equal(RULES_231.includes('福利中心兑换：200 分兑 1 日密钥'), true);
const prompt = buildAiSystemPrompt({ tone: 'formal' });
assert.equal(prompt.includes('3.0 现行规则'), false);
assert.equal(prompt.includes('【3.0 试用说明'), true);
assert.equal(prompt.includes('2.3.1 现行规则'), true);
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

const schemaPath = path.join(__dirname, '../../webapp/qf-schema-f7faaaae.js');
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
console.log('ok  - trial note is separate and status labels hold');
