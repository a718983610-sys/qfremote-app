'use strict';
// 3.0 四端口径：试用不开通网页版。客服知识库、规则摘要、状态行必须与
// license-core 的 G4 翻门一致，不能再对 Windows/Android/网页/苹果用户说试用可开网页版。
const assert = require('assert');
const { KB_ENTRIES } = require('./kb-data');
const { RULES_231, licenseWebPhrase, buildAiSystemPrompt } = require('./support');

const f23 = KB_ENTRIES.find((e) => e.id === 'F23');
assert.ok(f23, 'F23 missing');
const banned = ['可以登录网页版', '网页版均可使用', '网页版都能用', '试用期内亦可使用', '已开通（试用期内）'];
for (const text of [f23.formal, f23.plain, RULES_231]) {
  for (const bad of banned) assert.equal(text.includes(bad), false, bad);
  assert.equal(text.includes('不包含网页版') || text.includes('不能开网页版') || text.includes('都不开通网页版'), true);
}
assert.equal(f23.formal.includes('网页版尚未开通'), true);
assert.equal(f23.plain.includes('网页版尚未开通'), true);
assert.equal(f23.formal.includes('三端登录页'), false);
assert.equal(licenseWebPhrase({ webEnabled: true, webBy: 'paid' }), '已开通');
assert.equal(licenseWebPhrase({ webEnabled: true, webBy: 'trial' }).startsWith('未开通'), true);
assert.equal(licenseWebPhrase({ webEnabled: false, webBy: null }).startsWith('未开通'), true);
const prompt = buildAiSystemPrompt({ tone: 'formal' });
assert.equal(prompt.includes('3.0 现行规则'), true);
assert.equal(prompt.includes('2.3.1 现行规则'), false);
assert.equal(prompt.includes('不包含网页版远程控制'), true);
console.log('ok  - trial web copy aligned across support surfaces');
