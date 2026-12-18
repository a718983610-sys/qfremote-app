'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {generateKeyPairSync,sign}=require('node:crypto');
const {canon,sha,now}=require('./local-authority-wire.cjs');
const {createLoginAttestationVerifier}=require('./pilot-onboarding.cjs');
const keys=generateKeyPairSync('ed25519'),subject=sha('immutable-subject'),h=sha('server-hash');
function setup(){
  const t=now(),s={user:'display-user',exp:(t+80)*1000};let prior=null,change=b=>b,modes={};
  const verifier=createLoginAttestationVerifier({issuer:'issuer-A',deployment:'isolated-product',channel:'web',key:keys.publicKey,
    readSession:hash=>hash===h?s:null,
    readCurrent(q){
      if(modes.replay)return prior;
      const body=change({schema:'qfr.product-signin.v1',issuer:'issuer-A',deployment:'isolated-product',channel:'web',
        session_hash:h,subject_id:subject,label_sha256:sha(s.user),http_expires_at_ms:s.exp,challenge:q.challenge,status:'active',
        authenticated_at_unix:t,observed_at_unix:t,valid_until_unix:t+8});
      return prior=Buffer.from(canon({body,signature:sign(null,Buffer.from('qfr.product-signin/1\n'+canon(body)),keys.privateKey).toString('base64url')}));
    }
  });
  return {verifier,modes,set:f=>{change=f;}};
}
test('product login attestation validates trusted source, live session and immutable principal',()=>{
  const f=setup(),data=f.verifier(h,true);
  assert.equal(data.principal,sha('qfr.product-subject/1\nissuer-A\n'+subject));
  assert.equal(Object.isFrozen(data),true);
  f.modes.replay=true;assert.equal(f.verifier(h),null);
});
test('product verifier refuses cross-lane and old login data',()=>{
  const f=setup();
  for(const diff of [{channel:'software'},{schema:'qfr.pilot-signin.v1'},{label_sha256:sha('different')},
    {authenticated_at_unix:now()-61},{http_expires_at_ms:1},{status:'blocked'}]){
    f.set(b=>({...b,...diff}));assert.equal(f.verifier(h,true),null);
  }
});
