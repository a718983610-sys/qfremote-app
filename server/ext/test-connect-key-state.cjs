'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createApiKeyDesk}=require('./product-session/api-key-desk.cjs');
const good={id:'abcdefgh12345678',account:'alice',deviceId:'d'.repeat(64),hash:'e'.repeat(64),revoked:false,at:1};
for(const [name,value]of [
 ['invalid JSON','{"rows":'],['missing rows',{}],['wrong row container',{rows:{}}],
 ['malformed row',{rows:[{...good,hash:42}]}],['duplicate row',{rows:[good,good]}],
 ['unbound device record',{rows:[{...good,deviceId:''}]}],
])test('corrupt API binding state is rejected without replacing the original file: '+name,t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-key-state-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'self-api-keys.json'),bytes=typeof value==='string'?value:JSON.stringify(value);fs.writeFileSync(file,bytes);
 assert.throws(()=>createApiKeyDesk({dataDir:dir}));assert.equal(fs.readFileSync(file,'utf8'),bytes);assert.equal(fs.readdirSync(dir).length,1);
});
test('a well-formed bound key can be read after process restart',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-key-state-valid-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'self-api-keys.json'),JSON.stringify({rows:[good]}));assert.equal(createApiKeyDesk({dataDir:dir}).downloadManual('alice',good.id).ok,true);
});
