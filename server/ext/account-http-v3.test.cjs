'use strict';
const test=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Readable}=require('node:stream');
const {openAccountRuntime}=require('./account-runtime-v3.cjs');
const {createLeaCore,COMMANDS}=require('./lea/lea-core.js');
const {createAccountHttp,BASE}=require('./account-http-v3.cjs');
test('same-origin account, device manual, owner-only LEA key, revoke, deletion and logout',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'account-flow-'));
  const signingKeyPem=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'});
  const lea=createLeaCore({dir,enableSweeps:false,signingKeyPem});
  const runtime=openAccountRuntime({file:path.join(dir,'id.db'),
    verifyEnrollment:(_,subject)=>({subject,device:'local-pc',fingerprint:'a'.repeat(64),revision:1,expires:Date.now()+5000})});
  t.after(()=>{runtime.close();fs.rmSync(dir,{recursive:true,force:true});});
  const origin='https://demo.invalid',handle=createAccountHttp({runtime,origin,lea,allowExecution:true});
  let cookie='';
  async function post(action,input={},from=origin){
    const data=Buffer.from(JSON.stringify(input)),req=Readable.from([data]);
    Object.assign(req,{socket:{remoteAddress:'127.0.0.1',encrypted:true},url:BASE+action,method:'POST',headers:{cookie},
      headersDistinct:{origin:[from],host:['demo.invalid'],'content-type':['application/json'],'content-length':[String(data.length)]}});
    let result;
    await handle(req,{writeHead(status,h){
      if(h['set-cookie']){a.match(h['set-cookie'],/Secure; HttpOnly; SameSite=Strict/);cookie=h['set-cookie'].split(';')[0];}
    },end(v){result=JSON.parse(v);}});
    return result;
  }
  const input={account:'demo-user',password:'synthetic-password'};
  a.equal((await post('register',input,'https://foreign.invalid')).ok,false);
  a.ok((await post('register',input)).ok);
  const device='local-pc';
  a.equal((await post('generate',{device,consent:true})).ok,false);
  runtime.enroll(cookie.split('=')[1],'test-only');
  lea.recordBinding(device,input.account,'test');
  a.deepEqual((await post('me')).devices,[device]);
  const {manual}=await post('manual',{device});
  for(const name of [input.account,device,...Object.keys(COMMANDS),'特殊字符'])a.ok(manual.includes(name));
  a.equal((await post('generate',{device})).ok,false);
  const key=await post('generate',{device,consent:true});
  a.ok(key.secret&&!manual.includes(key.secret));
  a.deepEqual((await post('list',{device})).keys,[key.id]);
  a.ok((await post('revoke',{device,id:key.id})).ok);
  a.deepEqual((await post('list',{device})).keys,[]);
  a.ok((await post('delete',{confirmText:'注销'})).executeAfter);
  a.ok((await post('logout')).ok);
  a.equal((await post('me')).ok,false);
  a.ok((await post('login',input)).ok);
});
