'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {generateKeyPairSync, randomBytes} = require('node:crypto');
const {createNativeLoginIssuer} = require('./native-login-issuer.cjs');
const {createNativeAuthorityAssembly, provisionNativeAuthorityKeys} = require('./native-authority-assembly.cjs');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');

function fixture() {
  let now = 1800000000, allowed = true, proEnd = 0, counter = 0, accepted = true;
  const revoked = [];
  const issuer = createNativeLoginIssuer({
    issuer:'qfr-dev-issuer',deployment:'qfr-dev',gateway:'qfr-dev-gateway',
    origin:'https://127.0.0.1:3000',webAssetSha256:'a'.repeat(64),
    now:()=>now,signingKey:generateKeyPairSync('ed25519').privateKey,
    verifyPassword:async()=>accepted,
    evaluateAccount:()=>({allow:allowed}),
    readEntitlement:()=>({allow:allowed,proActive:proEnd>now, proUntil:proEnd*1000, permanent:false}),
    resolveIdentity:async user=>({account_id:'id-'+user,login_id:'login-'+(++counter),
      login_generation:counter,session_hash:randomBytes(32).toString('hex'),http_expires_at_ms:(now+600)*1000}),
    dropIdentity:hash=>revoked.push(hash),
  });
  async function issue(username='test1') {
    const proofKey = generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({type:'spki',format:'der'}).toString('base64url');
    const out = await issuer.issue({username,password:'synthetic',proofKey,application:'android'});
    return JSON.parse(Buffer.from(out.compactTicket.split('.')[0],'base64url')).session_hash;
  }
  return {issue,read:issuer.readNativeSession,revoked,advance:n=>now+=n,pro:s=>proEnd=now+s,allow:v=>allowed=v,accept:v=>accepted=v};
}

test('ordinary trial keeps two sessions by issuance order even within one second', async()=>{
  const f=fixture();
  const other=await f.issue('test2');
  const first=await f.issue(), second=await f.issue(), third=await f.issue();
  assert.equal(Boolean(f.read(first)),false);
  assert.ok(f.read(second)&&f.read(third)&&f.read(other));
  assert.deepEqual(f.revoked,[first]);
});
test('valid Pro remains unlimited, expiry with ordinary balance keeps latest two',async()=>{
  const f=fixture();f.pro(20);
  const rows=[];
  for(let i=0;i<12;i++)rows.push(await f.issue());
  assert.ok(rows.every(hash=>f.read(hash)));
  f.advance(20);
  assert.deepEqual(rows.map(hash=>Boolean(f.read(hash))),rows.map((_,i)=>i>=10));
  const next=await f.issue();
  assert.ok(!f.read(rows[10])&&f.read(rows[11])&&f.read(next));
});
test('expiry without balance and failed login cannot displace another account',async()=>{
  const f=fixture();f.pro(20);
  const first=await f.issue(),second=await f.issue();
  f.accept({ok:false});
  await assert.rejects(f.issue(),{code:'NATIVE_LOGIN_REJECTED'});
  assert.ok(f.read(first)&&f.read(second));
  f.advance(20);f.allow(false);
  assert.equal(Boolean(f.read(first)),false);
  f.allow(true);
  assert.equal(Boolean(f.read(second)),false);
});
test('ticket expiry stops counting even if HTTP binding lasts longer',async()=>{
  const f=fixture(), first=await f.issue();
  f.advance(90);
  assert.equal(Boolean(f.read(first)),false);
  assert.deepEqual(f.revoked,[first]);
});
test('current LEA epoch and signed view worker reach native gateway config',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-v3-test-'));
  const config={deployment:'native-a4-test',origin:'https://127.0.0.1:3000',issuer:'qfr-native-issuer-test',mode:'isolated',
    pins:{kind:'isolated',coordinator:'native-head',mapping:'native-login',login:'native-login',binding:'native-acl',revocation:'native-acl',license:'native-license'},
    storageRoot:path.join(root,'storage'),stateDir:path.join(root,'state'),keysDir:path.join(root,'keys'),replayDir:path.join(root,'replay'),bootstrap:true};
  for (const dir of [config.storageRoot,config.replayDir]) fs.mkdirSync(dir,{mode:0o700});
  provisionNativeAuthorityKeys(config.keysDir);
  let epoch=2;
  const softwareView={signerSha256:'a'.repeat(64)};
  const ledger={activeKeys:()=>[{id:'test',plan:'trial',source:'free',lifecycle:'activated',activatedAt:Date.now()-10000,expiresBaseMs:2000000000000}],
    activeBansFor:()=>[],effectiveExpiry:k=>k.expiresBaseMs,proState:()=>({proActive:false,permanent:false,pcMax:2,mobileMax:2,proUntil:null})};
  const stableKey=ledger.activeKeys(); ledger.activeKeys=()=>stableKey;
  const assembly=createNativeAuthorityAssembly(config,{ledger,listBoundDevices:()=>[{deviceId:'test-node',state:'ACTIVE',epoch}],
    softwareView,issuerPublicKey:generateKeyPairSync('ed25519').publicKey});
  t.after(()=>{assembly.close();fs.rmSync(root,{recursive:true,force:true});});
  const login=await assembly.resolveIdentity('test1');
  const registry=JSON.parse(fs.readFileSync(path.join(config.stateDir,'registry.json')));
  const [device]=Object.keys(registry.accounts.test1.devices), gateway=assembly.gatewayRest();
  assert.equal(gateway.softwareView,softwareView);
  assert.equal(gateway.validateLiveBinding(login.account_id,device),true);
  assert.equal(gateway.validateLiveBinding('other',device),false);
  epoch++;
  assert.equal(gateway.validateLiveBinding(login.account_id,device),false);
});
