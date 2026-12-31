'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const {createApiKeyDesk,manualFor,describeQuotaSource}=require('./product-session/api-key-desk.cjs');
const {handleKeySettings}=require('./product-session/api-key-settings-http.cjs');
const {defaults}=require('./permission-settings');
const token='codex-device-token-only-for-test';
const deviceId=crypto.createHash('sha256').update(token).digest('hex');
function setup(t) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'codex-api-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const options={dataDir:dir,lookupDevice:()=>({lookup:true,bound:true,owner:'alice',deviceId,tokenHash:deviceId})};
 const desk=createApiKeyDesk(options);return {dir,file:path.join(dir,'self-api-keys.json'),options,desk};
}
test('generated, downloaded and externally built manuals never accept a secret',t=>{
 const {desk,file}=setup(t),out=desk.generate('alice',deviceId,token);assert.equal(out.ok,true);
 for(const manual of [out.manual,desk.downloadManual('alice',out.id).manual,manualFor({account:'alice',deviceId,id:out.id},out.secret)]) {
  assert.equal(manual.includes(out.secret),false);assert.equal(manual.includes(token),false);assert.equal(manual.includes(crypto.createHash('sha256').update(out.secret).digest('hex')),false);
 }
 assert.equal(out.shownOnce,true);assert.equal(fs.readFileSync(file,'utf8').includes(out.secret),false);
 assert.equal(JSON.stringify(desk.list('alice')).includes(out.secret),false);
});
test('ownership and token proof still reject mismatched account or device',t=>{
 const {desk}=setup(t);
 assert.equal(desk.generate('bob',deviceId,token).code,'NOT_OWNED');
 assert.equal(desk.generate('alice',deviceId,'different-token').code,'TOKEN_MISMATCH');
 assert.equal(desk.generate('alice','bad','x').code,'BAD_DEVICE');
});
test('settings default open, persist user switches, and reject caller quota claims',t=>{
 const {desk,options}=setup(t),out=desk.generate('alice',deviceId,token);
 assert.deepEqual(out.settings,defaults());
 const patched=desk.setSettings('alice',out.id,{master:false,items:{input:false},quotaTotal:999});
 assert.equal(patched.settings.master,false);assert.equal(patched.settings.items.input,false);assert.equal(patched.settings.items.system,true);
 assert.deepEqual(describeQuotaSource(patched.quotaTotal),{quotaSource:'NO_TABLE',quotaTotal:null});
 const reload=createApiKeyDesk(options);assert.equal(reload.list('alice').items[0].settings.master,false);
 assert.deepEqual(reload.openAll('alice',out.id).settings,defaults());
 assert.equal(reload.setSettings('bob',out.id,{master:false}).code,'NOT_FOUND');
});
test('stored quota is reported honestly and replacement keeps settings/device and carries usage (night ruling: plain rotation never resets quota for free; fresh entitlement resets)',t=>{
 const {desk,file,options}=setup(t),out=desk.generate('alice',deviceId,token);
 const data=JSON.parse(fs.readFileSync(file,'utf8'));Object.assign(data.rows[0],{quotaTotal:7,quotaUsed:4,settings:{master:true,items:{input:false}}});fs.writeFileSync(file,JSON.stringify(data));
 const reload=createApiKeyDesk(options);
 assert.equal(reload.setSettings('alice',out.id,{quotaTotal:999}).quotaSource,'STORED');
 const next=reload.replaceKey('alice',out.id);assert.equal(next.ok,true);assert.equal(next.quotaTotal,7);assert.equal(next.quotaUsed,4);assert.equal(next.deviceId,deviceId);assert.equal(next.settings.items.input,false);
 assert.equal(next.manual.includes(next.secret),false);assert.equal(reload.verify('alice',out.id,out.secret).ok,false);assert.equal(reload.verify('alice',next.id,next.secret).ok,true);
 assert.equal(reload.downloadManual('alice',out.id).ok,false);assert.equal(JSON.stringify(createApiKeyDesk(options).list('alice')).includes(next.secret),false);
});
test('failed writes leave the prior key and settings valid',t=>{
 const {desk,file}=setup(t),out=desk.generate('alice',deviceId,token);fs.mkdirSync(file+'.tmp');
 assert.equal(desk.replaceKey('alice',out.id).code,'API_KEY_IO');assert.equal(desk.verify('alice',out.id,out.secret).ok,true);
 assert.equal(desk.setSettings('alice',out.id,{master:false}).code,'API_KEY_IO');assert.equal(desk.list('alice').items[0].settings.master,true);
 assert.equal(desk.revoke('alice',out.id).code,'API_KEY_IO');assert.equal(desk.verify('alice',out.id,out.secret).ok,true);
});
test('absent quotas and untrusted health/expiry data add no control gate',t=>{
 const {desk}=setup(t),out=desk.generate('alice',deviceId,token);
 desk.setSettings('alice',out.id,{expired:true,healthy:false,fresh:false,receipt:false,items:{input:true,screen:true}});
 assert.deepEqual(desk.list('alice').items[0].settings,defaults());assert.equal(desk.verify('alice',out.id,out.secret).ok,true);
 assert.deepEqual(describeQuotaSource(0),{quotaSource:'STORED',quotaTotal:0});assert.deepEqual(describeQuotaSource(-1),{quotaSource:'NO_TABLE',quotaTotal:null});
});
test('real HTTP settings/status/replacement preserve scope and show secret only in replacement response',async t=>{
 const {desk}=setup(t),out=desk.generate('alice',deviceId,token);
 const server=http.createServer((req,res)=>handleKeySettings({desk,account:req.headers['x-user'],req,res,url:new URL(req.url,'http://local'),sendJson:(res,status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));},readJsonBody:async req=>{let s='';for await(const c of req)s+=c;return JSON.parse(s);}}));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const req=async(endpoint,user,body)=>{const r=await fetch('http://127.0.0.1:'+server.address().port+'/'+endpoint,{method:body?'POST':'GET',headers:{'x-user':user,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,cache:r.headers.get('cache-control'),body:await r.json()};};
 const changed=await req('settings','alice',{id:out.id,quotaTotal:900,master:false});assert.equal(changed.status,200);assert.equal(changed.body.quotaSource,'NO_TABLE');
 assert.equal((await req('settings','bob',{id:out.id})).status,404);
 const replaced=await req('replace','alice',{id:out.id});assert.equal(replaced.status,200);assert.equal(replaced.cache,'no-store');assert.equal(replaced.body.manual.includes(replaced.body.secret),false);
 const listed=await req('status','alice');assert.equal(JSON.stringify(listed).includes(replaced.body.secret),false);assert.equal(listed.body.items.find(x=>!x.revoked).settings.master,false);
});
