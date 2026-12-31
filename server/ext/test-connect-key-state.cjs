'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createApiKeyDesk}=require('./product-session/api-key-desk.cjs');
const good={id:'abcdefgh12345678',account:'alice',deviceId:'d'.repeat(64),hash:'e'.repeat(64),revoked:false,at:1};
for(const [name,value]of [
 ['invalid JSON','{"rows":'],['missing rows',{}],['wrong row container',{rows:{}}],
 ['malformed row',{rows:[{...good,hash:42}]}],['duplicate row',{rows:[good,good]}],
])test('corrupt API binding state is rejected without replacing the original file: '+name,t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-key-state-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'self-api-keys.json'),bytes=typeof value==='string'?value:JSON.stringify(value);fs.writeFileSync(file,bytes);
 assert.throws(()=>createApiKeyDesk({dataDir:dir}));assert.equal(fs.readFileSync(file,'utf8'),bytes);assert.equal(fs.readdirSync(dir).length,1);
});
test('a well-formed bound key can be read after process restart',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-key-state-valid-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'self-api-keys.json'),JSON.stringify({rows:[good]}));assert.equal(createApiKeyDesk({dataDir:dir}).downloadManual('alice',good.id).ok,true);
});
// F20 口径裁决（2026-12-31 站长批准挑入时定版）：保留整合树 legacy 放行。
// 理由：现网旧行可能无 leaDeviceId（deviceId 为空/legacy token-hash 形态），
// 全拒会让绑定台账启动即失败、整账不可用；整合树已对坏 JSON/缺 rows/坏行/
// 重复归属严格拒绝并保留原字节，空 deviceId 行只作待回填处理
// （leaDeviceId=null，linkLegacyDevice 回填），不冒充已绑定设备。
// 原连接审计子用例「unbound device record 拒绝」按此口径改写如下，
// 不是删红灯：断言空 deviceId 行可读、leaDeviceId 为 null、原文件不被改写。
test('legacy unbound row (empty deviceId) stays readable pending backfill, file untouched',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-key-state-legacy-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'self-api-keys.json'),bytes=JSON.stringify({rows:[{...good,deviceId:''}]});fs.writeFileSync(file,bytes);
 const desk=createApiKeyDesk({dataDir:dir});
 const listed=desk.list('alice');assert.equal(listed.ok,true);assert.equal(listed.items.length,1);
 assert.equal(listed.items[0].deviceId,'');assert.equal(listed.items[0].leaDeviceId,null);
 assert.equal(fs.readFileSync(file,'utf8'),bytes);
});
