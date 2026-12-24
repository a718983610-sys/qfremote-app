'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {generateKeyPairSync}=require('node:crypto');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {createNativeAuthorityAssembly,provisionNativeAuthorityKeys}=require('./native-authority-assembly.cjs');
const {readLicenseSnapshot}=require('./license-snapshot.cjs');

test('a single native grant read crossing the cache cutover keeps its clock, never a changed license',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-clock-test-'));
  const settings={deployment:'native-clock-test',origin:'https://127.0.0.1:3000',issuer:'native-clock-issuer',mode:'isolated',
    pins:{kind:'isolated',coordinator:'native-head',mapping:'native-login',login:'native-login',binding:'native-acl',revocation:'native-acl',license:'native-license'},
    storageRoot:path.join(root,'storage'),stateDir:path.join(root,'state'),keysDir:path.join(root,'keys'),replayDir:path.join(root,'replay'),bootstrap:true};
  for (const dir of [settings.storageRoot,settings.replayDir]) fs.mkdirSync(dir,{mode:0o700});
  provisionNativeAuthorityKeys(settings.keysDir);
  let wall=Math.floor(Date.now()/1000)*1000;
  t.mock.method(Date,'now',()=>wall);
  const row={id:'trial1',plan:'trial',source:'free',lifecycle:'activated',activatedAt:wall,expiresBaseMs:wall+7200000};
  const ledger={activeKeys:()=>[row],activeBansFor:()=>[],effectiveExpiry:k=>k.expiresBaseMs,
    proState:()=>({proActive:false,permanent:false,pcMax:2,mobileMax:2,proUntil:null})};
  const assembly=createNativeAuthorityAssembly(settings,{ledger,listBoundDevices:()=>[],issuerPublicKey:generateKeyPairSync('ed25519').publicKey});
  t.after(()=>{assembly.close();fs.rmSync(root,{recursive:true,force:true});});
  const {account_id:accountId}=await assembly.resolveIdentity('clock0001');
  const {license}=assembly.authority.verifierConfig;
  const {ledger_subject:ledgerSubject}=JSON.parse(fs.readFileSync(path.join(settings.stateDir,'registry.json'))).accounts.clock0001;
  function snapshot(change){
    const nowMs=wall;
    const revision=license.readMetadata(accountId).revision;
    let read=0;
    return readLicenseSnapshot({
      ledger:license.ledger,
      resolveVerifiedSubject:()=>({accountId,ledgerSubject,revision}),
      readMetadata:()=>{
        if (++read===2) {
          wall+=1001;
          if(change) row.expiresBaseMs-=50000;
        }
        return license.readMetadata(accountId,nowMs);
      }
    },{kind:'isolated',sourceId:settings.pins.license,revision,accountId,channel:'software',nowMs});
  }
  wall+=3000;
  const rollover=snapshot(false);
  assert.equal(rollover.ok,true,rollover.code);
  assert.equal(snapshot(true).code,'SOURCE_CHANGED');
});
