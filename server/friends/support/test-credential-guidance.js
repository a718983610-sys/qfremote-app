'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const {KB_ENTRIES} = require('./kb-data');
for (const voice of ['plain','formal']) {
  test('F02 '+voice+': expiry and shared devices',()=>{
    const s=KB_ENTRIES.find(e=>e.id==='F02')[voice];
    assert.match(s,/会话到期/); assert.match(s,/重新登录/); assert.match(s,/共享设备/); assert.doesNotMatch(s,/30 天|不会因此被退出/);
  });
  test('F03 '+voice+': no unconditional encryption, logout or cross-device guarantee',()=>{
    const s=KB_ENTRIES.find(e=>e.id==='F03')[voice];
    assert.match(s,/内嵌网页/); assert.match(s,/历史版本/); assert.match(s,/密码管理器/); assert.match(s,/不等于|不代表/);
    assert.doesNotMatch(s,/将加密保存|只在本机解开|都会自己登回来|自动恢复登录，无需/);
  });
}
for(const voice of ['formal','plain']) test('S07 '+voice+': post-update support stays consistent',()=>{
 const s=KB_ENTRIES.find(e=>e.id==='S07')[voice];
 assert.match(s,/官方登录页/);assert.match(s,/密码管理器/);assert.match(s,/聊天/);assert.doesNotMatch(s,/将自动恢复登录|都会自己登回来/);
});
