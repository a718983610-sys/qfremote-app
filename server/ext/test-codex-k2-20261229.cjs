'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createK2Gateway } = require('./k2-gateway.js');
const { createK2Wiring } = require('../k2-wiring');
const { createStore } = require('../friends/support/support-store');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const lic = { evaluate: () => ({ allow: true, code: 'OK' }), buildStatusView: () => ({}) };

test('real wiring receives and rejects hardware-bearing session request before opening a session', async t => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'codex-k2-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const store=createStore(dir);let response;
 const gateway=createK2Gateway({lic,resolveAuth:async()=>({user:'alice'}),dataDir:dir,sendJson:(_r,status,body)=>{response={status,body};},readJsonBody:async()=>({channel:'software',deviceCode:'pc',platform:'pc',username:'bob'}),wiringFactory:()=>createK2Wiring({licenseCore:lic,store,resolvePrincipal:ctx=>({username:ctx.username})})});
 await gateway.handle({}, {}, '/license/api/k2/session');assert.equal(response.status,400);assert.equal(response.body.code,'BAD_REQUEST');assert.equal(Object.keys(store.allSessions()).length,0);
});
test('session and reply error codes map to documented HTTP failures', async () => {
 for(const endpoint of ['session','reply']) {
  const cases={BAD_REQUEST:400,UNAUTHENTICATED:401,SUPPORT_UNAVAILABLE:503,ENTITLEMENT_UNAVAILABLE:503,G1:403,...(endpoint==='reply'?{SESSION_UNAVAILABLE:404,SESSION_BUSY:409}:{})};
  for(const [code,status] of Object.entries(cases)) {
   let got;const gateway=createK2Gateway({lic,resolveAuth:async()=>({user:'alice'}),readJsonBody:async()=>({}),sendJson:(_r,s,b)=>{got={s,b};},wiringFactory:()=>({openSession:async()=>({ok:false,code}),reply:async()=>({ok:false,code})})});
   await gateway.handle({}, {}, '/license/api/k2/'+endpoint);assert.equal(got.s,status,endpoint+':'+code);assert.equal(got.b.code,code);
  }
 }
});
test('success uses trusted principal and malformed JSON cannot invoke wiring', async () => {
 let calls=0, response, broken=false;
 const gateway=createK2Gateway({lic,resolveAuth:async()=>({user:' ALICE '}),readJsonBody:async()=>{if(broken)throw Error('private');return {username:'bob',channel:'software'};},sendJson:(_r,s,b)=>{response={s,b};},wiringFactory:()=>({openSession:async ctx=>{calls++;assert.equal(ctx.username,'alice');return {ok:true,sessionId:'s'};}})});
 await gateway.handle({}, {}, '/license/api/k2/session');assert.equal(response.s,200);broken=true;
 await gateway.handle({}, {}, '/license/api/k2/session');assert.equal(response.s,400);assert.equal(calls,1);assert.equal(JSON.stringify(response).includes('private'),false);
});
