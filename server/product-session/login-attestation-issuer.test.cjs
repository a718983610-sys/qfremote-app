'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {generateKeyPairSync,sign}=require('node:crypto');
const {sha,now}=require('./local-authority-wire.cjs');
const {createLoginAttestationIssuer}=require('./login-attestation-issuer.cjs');
const {createLoginAttestationVerifier}=require('./pilot-onboarding.cjs');
const t=now(),h=sha('server-session'),subject=sha('opaque-upstream-subject');
const kp=generateKeyPairSync('ed25519');
function make(){
 let row={session_hash:h,channel:'web',subject_id:subject,user:'same-label',
   http_expires_at_ms:(t+120)*1000,authenticated_at_unix:t,status:'active',revision:1};
 let onSign=()=>{};
 const options={issuer:'station',deployment:'sandbox',channel:'web'};
 const readCurrent=createLoginAttestationIssuer({...options,publicKey:kp.publicKey,
   readAuthenticatedSession:hash=>hash===h?row:null,
   signAttestation:bytes=>{onSign();return sign(null,bytes,kp.privateKey);}
 });
 const verify=createLoginAttestationVerifier({...options,readCurrent,key:kp.publicKey,readSession:hash=>
   hash===h?{user:'same-label',exp:(t+120)*1000}:null});
 return {readCurrent,verify,change:x=>{row={...row,...x};},during:f=>{onSign=f;}};
}
test('caller cannot pick subject, scope, or ask the source to attest arbitrary bytes',()=>{
 const f=make(),ask={session_hash:h,challenge:sha('test')};
 assert.ok(Buffer.isBuffer(f.readCurrent(ask)));
 assert.equal(f.readCurrent({...ask,subject_id:sha('b')}),null);
 assert.equal(f.readCurrent({...ask,session_hash:sha('unknown')}),null);
 assert.equal(f.verify(h,true).principal,sha('qfr.product-subject/1\nstation\n'+subject));
});
test('revocation or revision change during signing discards signed data',()=>{
 for(const diff of [{status:'revoked'},{revision:2}]){
   const f=make();f.during(()=>f.change(diff));
   assert.equal(f.verify(h,true),null);
 }
});
test('lane, expiry and unknown immutable identity fail closed',()=>{
 for(const diff of [{channel:'software'},{http_expires_at_ms:1},{subject_id:'same-label'},{status:'suspended'}]){
   const f=make();f.change(diff);assert.equal(f.verify(h,true),null);
 }
});
