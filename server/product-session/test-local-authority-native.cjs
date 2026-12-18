'use strict';

// Chromium fixture ONLY. Never a product issuer, endpoint, identity migration,
// host consent collector, or source of a production account token.
const assert = require('node:assert/strict');
const {createHash, generateKeyPairSync, randomBytes, sign} = require('node:crypto');
const fs = require('node:fs'), path = require('node:path');
const {createLicenseCore} = require('../ext/license-core.js');
const {openLocalAuthority} = require('./local-authority.cjs');
const {createSignedAuthorityPorts} = require('./signed-authority-ports.cjs');
const {createVerifiedAccountSource} = require('./authority-boundary.cjs');
const {createReadonlyProcessTransport} = require('./readonly-worker.cjs');
const stamp = () => Math.floor(Date.now()/1000);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const nonce = () => randomBytes(32).toString('hex');
const canon = v => v && typeof v==='object' ?
  '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}' : JSON.stringify(v);
const waitpoint = () => {
  let resolve;
  const promise=new Promise(r=>{resolve=r;});
  return {promise,resolve};
};
const KID='qfr-ro-lab-ticket';
const DEVICE='device-a';
// Public fingerprint of QFCore's isolated P-256 test host. This is NOT a
// production identity or a private signing seed. Rust re-derives and checks it.
const HOST_PUBLIC_KID='a4011310f7c1715bc18ed1fa99cc454e0913d0acf373bd4309bf4b967d4f30c1';
const scopes=new Set(['happy','withdraw-first','withdraw-second','wrong-ticket-key','wrong-native-policy']);
const header='qfr-native-live-authority-lab-v1';
const policyDomain='qfr-native-live-lab-policy/1\n';
const evidenceDomain='qfr.authority-source/1\n';
const privateFile=(file,bytes)=>fs.writeFileSync(file,bytes,{mode:0o600,flag:'wx'});

function waitForSignal(value,signal) {
  if(signal.aborted) return Promise.reject(Error('canceled native test pull'));
  let stop;
  const failure=new Promise((_,reject)=>{
    stop=()=>reject(Error('canceled native test pull'));
    signal.addEventListener('abort',stop,{once:true});
  });
  return Promise.race([value,failure]).finally(()=>signal.removeEventListener('abort',stop));
}

async function buildTestAuthority(t,root,scenario) {
  assert.ok(process.env.NODE_TEST_CONTEXT,'fixture is for node:test only');
  assert.ok(scopes.has(scenario));
  const top=fs.mkdtempSync(path.join(root,'native-authority-'));
  const local=path.join(top,'producer'), licDir=path.join(top,'license'), lab=path.join(top,'rust-lab');
  for(const d of [local,licDir,lab]) fs.mkdirSync(d,{mode:0o700});
  const cookie=nonce(), sessionHash=hash(cookie), accountLabel='qfr-local-account-A', subject='local-paid-test-subject';
  const exp=(stamp()+90)*1000, actualSession={user:accountLabel,exp,siteadmin:0};
  const extSessions=Object.freeze({[sessionHash]:Object.freeze(actualSession)});
  privateFile(path.join(top,'sessions.json'),JSON.stringify(extSessions));
  privateFile(path.join(licDir,'state.json'),JSON.stringify({version:1,accounts:{},keys:{},keyStrHashes:{}}));
  const ledger=createLicenseCore({dir:licDir,mirrorFile:path.join(top,'discarded-license-mirror'),clock:()=>Date.now()});
  const time=stamp()*1000;
  ledger.registerSuccess(subject,'','',time);
  ledger.activateKey(ledger.issueKey(subject,'d7','paid',time),time);
  ledger.save();
  const deployed='local-native-verify-proof';
  const meta={kind:'isolated',sourceId:'lab-unique-license',revision:9,observedAtMs:time,validUntilMs:time+29_000};
  const pins={kind:'isolated',coordinator:'lab-head',mapping:'lab-login',login:'lab-login',
    binding:'lab-acl',revocation:'lab-acl',license:meta.sourceId};
  // Keys remain in memory; the native fixture receives only public pins via
  // protected local files, and its one view token on the private inherited pipe.
  const roles=['registrar','authenticator','enrollment','consent','login','acl','head'];
  const keys=Object.fromEntries([...roles,'nativeTicket','nativePolicy','wrongTicket']
    .map(r=>[r,generateKeyPairSync('ed25519')]));
  const keyByRole=Object.fromEntries(roles.map(r=>[r,keys[r].publicKey]));
  const signers=Object.fromEntries(['login','acl','head'].map(r=>[r,b=>sign(null,b,keys[r].privateKey)]));
  const readSession=h=>Object.hasOwn(extSessions,h)?extSessions[h]:null;
  const issuer=openLocalAuthority({deployment:deployed,channel:'web',root:local,pins,keyByRole,signers,
    readSessionByHash:readSession,license:{ledger,readMetadata:()=>({...meta})}},{bootstrap:true});
  assert.ok(issuer);
  t.after(()=>issuer.close());
  function apply(action,details,roles) {
    const event={schema:'qfr.authority-event.v1',deployment:deployed,channel:'web',
      op_id:nonce(),at_unix:stamp(),action,...details};
    const signatures=Object.fromEntries(roles.map(r=>[r,sign(null,Buffer.from(
      evidenceDomain+deployed+'\n'+r+'\n'+canon(event)),keys[r].privateKey).toString('base64url')]));
    const result=issuer.apply(Buffer.from(canon({event,signatures})));
    assert.ok(result.ok && result.replayed===false,action);
    return result.value;
  }
  const principal=nonce();
  const a=apply('map',{principal_sha256:principal,ledger_subject:subject,review_sha256:nonce(),
    origin:'verified_registration',expected_mapping_revision:0},['registrar']);
  const l=apply('login',{...a,principal_sha256:principal,session_hash:sessionHash,
    subject_sha256:hash(accountLabel),http_expires_at_ms:exp},['authenticator']);
  // No generated proof hashes. Verify the signed QFCore evidence in a
  // separate process, then apply the exact Rust-produced canonical bytes.
  const evidence=await require('./test-qfcore-enrollment.cjs').exchange({keys},
    {a,session:l,publicKid:HOST_PUBLIC_KID});
  const binding=issuer.apply(evidence.envelope);
  assert.ok(binding.ok&&!binding.replayed);
  const b=binding.value;
  assert.equal(b.binding_revision,1);
  assert.ok(issuer.publish(sessionHash).ok);
  const verifier=createSignedAuthorityPorts(issuer.verifierConfig);
  assert.ok(verifier);
  const ref={sessionHash,subject:accountLabel,expiresAtMs:exp};
  const source=createVerifiedAccountSource(verifier.pins,verifier.ports);
  const state={verifiedDeviceEnrollment:true,tickets:0,checkedAuthority:false,frames:[],views:[],revocationVerified:false,
    closed:waitpoint(), releaseSecond:waitpoint(),secondArrived:waitpoint(),httpClosed:waitpoint()};
  const publicHex=r=>keys[r].publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('hex');
  privateFile(path.join(lab,'public-fixture.txt'),[header,KID,publicHex('nativeTicket'),
    publicHex('nativePolicy'),HOST_PUBLIC_KID,a.account_id,''].join('\n'));
  const policy=path.join(lab,'current-scope.txt');
  const pipe=path.resolve(process.env.QF_NATIVE_WEB_LIVE_TEST_WORKER);

  // Minimal interoperability vector for the existing Rust signed-token
  // parser. This function is closure-private to node:test, do not export it.
  function makeTestToken(id,login,tokenId,issued,end,role) {
    const u32=n=>{const z=Buffer.alloc(4);z.writeUInt32BE(n);return z;};
    const u64=n=>{const z=Buffer.alloc(8);z.writeBigUInt64BE(BigInt(n));return z;};
    const str=s=>{const bytes=Buffer.from(s,'ascii');return Buffer.concat([u32(bytes.length),bytes]);};
    const claims=Buffer.concat([Buffer.from('QFCORE-ACCOUNT-TOKEN-v1'),str(KID),str(tokenId),str(id),str(login),
      u64(issued),u64(end),u32(1),str(DEVICE),u32(1),Buffer.from([0,1])]); // exactly one ViewDesktop
    return Buffer.concat([claims,sign(null,claims,keys[role].privateKey)]).toString('hex');
  }

  const worker=createReadonlyProcessTransport({
    workerPath:pipe,workerSha256:hash(fs.readFileSync(pipe)),serverAddress:'127.0.0.1:9',
    caPolicyPath:lab,leafPin:'a'.repeat(64), // fixture sentinel, NOT a CA or production pin
    authorizeView(identity,access,context){
      const fresh=verifier.ports.resolveVerifiedLogin(ref,stamp());
      assert.ok(fresh);assert.equal(identity.account_id,a.account_id);assert.equal(identity.login_id,l.login_id);
      assert.equal(identity.login_generation,l.login_generation);assert.equal(access.device_id,DEVICE);
      const g=source.resolve(DEVICE,{loginHandle:fresh.loginHandle,channel:'web'});
      const c=verifier.ports.readCheckpoint(fresh.loginHandle,DEVICE);
      assert.ok(c&&g.ok);
      assert.deepEqual(access,g.verified_access);
      assert.deepEqual([context.mappingRevision,context.licenseRevision,context.revocationSequence],
        [c.mapping_revision,c.license_revision,c.revocation_sequence]);
      state.checkedAuthority=true;
      const tokenId='ro_'+randomBytes(16).toString('hex'),issued=stamp(),end=Math.min(issued+10,access.session_expires_at);
      assert.ok(end>issued+1);
      const signedGrant=Buffer.from(policyDomain+[KID,tokenId,a.account_id,l.login_id,DEVICE,'web',issued,end,
        l.login_generation,scenario==='wrong-native-policy'?b.binding_revision+1:b.binding_revision,
        c.license_revision,c.revocation_sequence,HOST_PUBLIC_KID,''].join('\n'));
      privateFile(policy,Buffer.concat([signedGrant,Buffer.from(
        sign(null,signedGrant,keys.nativePolicy.privateKey).toString('hex')+'\n')]));
      state.tickets++;
      return makeTestToken(a.account_id,l.login_id,tokenId,issued,end,
        scenario==='wrong-ticket-key'?'wrongTicket':'nativeTicket');
    }
  });
  t.after(()=>worker.dispose());

  const ports={...verifier.ports,
    async fetchSelected(h,access){
      assert.equal(access.account_id,a.account_id);assert.equal(access.login_id,l.login_id);
      assert.equal(access.device_id,DEVICE);assert.deepEqual(access.capabilities,['ViewDesktop']);
      assert.equal(access.binding_revision,b.binding_revision);
      return {id:DEVICE,name:'本机隔离合成宿主',platform:'Windows',busy:false,online:true,capabilities:['ViewDesktop']};
    }
  };
  function withdraw() {
    assert.ok(!state.revocationVerified);
    const row=apply('revoke',{account_id:a.account_id,device_id:DEVICE,expected_binding_revision:b.binding_revision,
      reason:'owner_request'},['enrollment']);
    assert.equal(row.state,'policy_applied_deny');
    assert.ok(row.revocation_sequence>1);
    const journal=issuer.readRevocations(a.account_id,0);
    assert.equal(journal.length,1);assert.equal(journal[0].sequence,row.revocation_sequence);
    assert.equal(verifier.ports.resolveVerifiedLogin(ref,stamp()),null);
    // Leave the independent native mirror stale during the HTTP gate. The
    // gateway must suppress this complete frame based on real SQLite alone.
    state.nativeMirrorLagged=fs.statSync(policy).isFile();
    assert.equal(state.nativeMirrorLagged,true);
    state.revocationVerified=true;
  }
  function republishDenial() {
    assert.ok(state.revocationVerified);
    assert.ok(issuer.publish(sessionHash).ok);
    const v=verifier.ports.resolveVerifiedLogin(ref,stamp());
    assert.ok(v);
    assert.deepEqual(verifier.ports.readBindingPage(v.loginHandle,null,32).ids,[]);
    assert.equal(source.resolve(DEVICE,{loginHandle:v.loginHandle,channel:'web'}).code,'REVOKED');
  }
  const nativeTransport={async openReadonly(identity,access,ctx){
    const running=await worker.openReadonly(identity,access,ctx);
    return {async next(signal){
      if(scenario==='happy'&&state.frames.length===2) return waitForSignal(new Promise(()=>{}),signal);
      const frame=await running.next(signal);
      if(!frame)return null;
      const containsPixels=frame.rgba.some((n,i)=>i%4!==3&&n!==0);
      assert.ok(containsPixels);assert.equal(frame.generation,1);
      assert.equal(frame.width,320);assert.equal(frame.height,200);
      state.frames.push({sequence:frame.sequence,containsPixels});
      if(scenario==='withdraw-first'&&state.frames.length===1) withdraw();
      if(scenario==='withdraw-second'&&state.frames.length===2) {
        state.secondArrived.resolve();
        await waitForSignal(state.releaseSecond.promise,signal);
        withdraw();
      }
      return frame;
    },async close(){
      try {
        if(state.revocationVerified&&fs.existsSync(policy)) fs.unlinkSync(policy);
        await running.close();
        const cleanup=path.join(lab,'cleanup-fixture.txt');
        state.nativeQuiescent=fs.existsSync(cleanup)?fs.readFileSync(cleanup,'utf8').trim():null;
      } finally {state.closed.resolve();}
    }};
  }};

  function createIsolatedExt(product) {
    const env={ QFEXT_NO_LISTEN:'1',QFEXT_DATA_DIR:top,QFLIC_DIR:licDir,QFEXT_DIR:top,QFEXT_MC_DATA_DIR:top,
      QFEXT_DB_FILE:path.join(top,'empty.db'),QFEXT_APPEALS_FILE:path.join(top,'appeals.json'),
      QFEXT_ASSISTANT_TOKEN_FILE:path.join(top,'dummy-assistant'),QFEXT_OWNER_TOKEN_FILE:path.join(top,'dummy-owner')};
    const prev=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
    Object.assign(process.env,env);
    const file=require.resolve('../ext/server.js');
    try {
      delete require.cache[file];
      const {createExtServer}=require(file);
      return createExtServer(product);
    } finally {
      delete require.cache[file];
      for(const [k,v] of Object.entries(prev)) if(v===undefined) delete process.env[k]; else process.env[k]=v;
    }
  }
  function observeViewResponse(res) {
    const record={mime:null,uiFrames:0};
    state.views.push(record);
    const writeHead=res.writeHead,write=res.write;
    res.writeHead=function(status,...args){
      const headers=args.find(a=>a&&typeof a==='object');
      record.mime=headers?.['Content-Type']??headers?.['content-type']??null;
      return writeHead.call(this,status,...args);
    };
    res.write=function(chunk,...rest){
      if(Buffer.isBuffer(chunk)&&chunk.subarray(0,4).equals(Buffer.from('QFV1'))) record.uiFrames++;
      return write.call(this,chunk,...rest);
    };
    res.once('close',()=>{
      state.httpClosed.resolve();
    });
  }
  assert.equal(issuer.readRevocations(a.account_id,0).length,0);
  const live=verifier.ports.resolveVerifiedLogin(ref,stamp());
  assert.ok(live);
  assert.equal(live.account_id,a.account_id);
  assert.equal(live.login_id,l.login_id);
  return {pins:verifier.pins,ports,readSession,nativeTransport,createIsolatedExt,observeViewResponse,state,
    republishDenial, tokens:{A:cookie},
    account(req){
      const m=/\bqfr_ext=([0-9a-f]{64})\b/.exec(req.headers.cookie||'');
      return m&&hash(m[1])===sessionHash?{tag:'A',user:accountLabel}:null;
    }};
}
module.exports={buildTestAuthority};
