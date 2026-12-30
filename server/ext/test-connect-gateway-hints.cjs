'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http');
const {createProductGateway}=require('./product-session/gateway.cjs');
async function fixture(t){
 const expires=Date.now()+60000,handle={};const gateway=createProductGateway({
  origin:'https://app.qfremote.top',signinStatus:true,verifyHttpsPeer:()=>true,
  pins:{kind:'isolated',coordinator:'coord',mapping:'map',login:'login',binding:'binding',revocation:'revocation',license:'license'},
  ports:{clock:()=>Math.floor(Date.now()/1000),resolveVerifiedLogin:()=>({loginHandle:handle,account_id:'account-A',login_id:'login-A',login_generation:1}),
   readBindingPage:()=>{},readCheckpoint:()=>{},readVerifiedGrant:()=>{},fetchSelected:()=>{}},
 },()=>({user:'alice',exp:expires}));assert.ok(gateway);
 const server=http.createServer(gateway.handle);await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>{server.closeAllConnections();server.close(r);}));
 return (h={})=>new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port:server.address().port,path:'/license/api/qfcore/signin-status',method:'POST',
   headers:{origin:'https://app.qfremote.top',host:'app.qfremote.top','x-forwarded-proto':'https',cookie:'qfr_ext='+'a'.repeat(64),'content-type':'application/json','content-length':'2',...h}},res=>{
    let body='';res.on('data',v=>body+=v);res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(body)}));
   });req.on('error',reject);req.end('{}');
 });
}
test('client health, directory and expiry hints cannot veto independently verified sign-in',async t=>{
 const request=await fixture(t);
 for(const event of ['device-offline','device-missing','auth-expired','auth-revoked','unrecognized']){
  const r=await request({'x-qfr-keepalive-event':event,'x-qfr-keepalive-device':'device-A'});
  assert.equal(r.status,200,event);assert.equal(r.body.code,'SIGNED_IN_VERIFIED');
 }
});
test('ignoring client health hints still requires the genuine credential and trusted origin',async t=>{
 const request=await fixture(t);
 assert.equal((await request({cookie:'','x-qfr-keepalive-event':'network-recovery'})).status,401);
 assert.equal((await request({origin:'https://other.example','x-qfr-keepalive-event':'network-recovery'})).status,403);
});
