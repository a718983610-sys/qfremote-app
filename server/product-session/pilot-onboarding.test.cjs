'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {generateKeyPairSync,randomBytes,createHash,sign}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {createLicenseCore}=require('../ext/license-core.js');
const {createSignedAuthorityPorts}=require('./signed-authority-ports.cjs');
const {createVerifiedAccountSource}=require('./authority-boundary.cjs');
const modulePath=path.join(__dirname,'pilot-onboarding.cjs');
const open=fs.existsSync(modulePath)?require(modulePath).openPilotOnboarding:()=>null;
const sha=x=>createHash('sha256').update(x).digest('hex');
const nonce=()=>randomBytes(32).toString('hex');
const unix=()=>Math.floor(Date.now()/1000);
const canon=x=>x===null||typeof x!=='object'?JSON.stringify(x):
  '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canon(x[k])).join(',')+'}';
const deployment='isolated-sandbox',channel='software',provider='qfr-lab-issuer-v1',subject=nonce();
const principal=sha('qfr.pilot-subject/1\n'+provider+'\n'+subject);
const ownerSource='host-confirm-lab',username='same-changeable-label';
const device='confirmed-device-A',ledgerSubject='sample-paid-ledger';
const roles=['registrar','authenticator','enrollment','consent','login','acl','head','provider','owner'];
const pins={kind:'isolated',login:'identity-v1',mapping:'identity-v1',binding:'acl-v1',
  revocation:'acl-v1',license:'license-v1',coordinator:'head-v1'};
const signed=(domain,body,key)=>Buffer.from(canon({body,signature:
  sign(null,Buffer.from(domain+'\n'+canon(body)),key).toString('base64url')}));
function fixture(t,{fingerprint=nonce(),keys=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]))}={}){
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-pilot-'));
  const root=path.join(d,'private'),ld=path.join(d,'license'),wall=unix();
  for(const sub of [root,ld])fs.mkdirSync(sub,{mode:0o700});
  fs.writeFileSync(path.join(ld,'state.json'),JSON.stringify({version:1,accounts:{},keys:{},keyStrHashes:{}}),{mode:0o600});
  const lic=createLicenseCore({dir:ld,mirrorFile:path.join(d,'mirror'),clock:()=>wall*1000});
  lic.registerSuccess(ledgerSubject,'','',wall*1000);
  lic.activateKey(lic.issueKey(ledgerSubject,'d7','paid',wall*1000),wall*1000);
  lic.save();
  const review=nonce(), h=nonce(), expiry=(wall+180)*1000, live=new Map([[h,{user:username,exp:expiry}]]);
  let modify=x=>x, response, mode='fresh', serviceKey=keys.provider.privateKey;
  const aCfg={root,deployment,channel,pins,keyByRole:Object.fromEntries(roles.slice(0,-2).map(k=>[k,keys[k].publicKey])),
    readSessionByHash:h=>live.get(h),
    signers:Object.fromEntries(['login','acl','head'].map(k=>[k,m=>sign(null,m,keys[k].privateKey)])),
    license:{ledger:lic,readMetadata:()=>({kind:'isolated',sourceId:pins.license,revision:6,
      observedAtMs:(unix()-1)*1000,validUntilMs:(unix()+25)*1000})}};
  const policy={mode:'isolated_single_device',approval_sha256:review,principal_sha256:principal,
    ledger_subject:ledgerSubject,device_id:device,device_class:'pc',key_fingerprint:fingerprint,
    expires_at_unix:wall+180};
  const cfg={authority:aCfg,pilot:policy,signIn:{issuer:provider,key:keys.provider.publicKey,readCurrent(q){
    if(mode==='missing')return null; if(mode==='legacy')return live.get(h); if(mode==='replay')return response;
    const b=modify({schema:'qfr.pilot-signin.v1',issuer:provider,deployment,channel,session_hash:q.session_hash,
      subject_id:subject,label_sha256:sha(username),http_expires_at_ms:expiry,challenge:q.challenge,status:'active',
      authenticated_at_unix:wall,observed_at_unix:unix(),valid_until_unix:unix()+5});
    response=signed('qfr.pilot-signin/1',b,serviceKey);return response;
  }},ownerConfirmation:{issuer:ownerSource,key:keys.owner.publicKey}};
  let opened;
  t.after(()=>{opened?.close();fs.rmSync(d,{recursive:true,force:true});});
  const make=(action,extra={})=>({schema:'qfr.authority-event.v1',deployment,channel,action,at_unix:unix(),op_id:nonce(),...extra});
  function envelope(e){
    const names={map:['registrar'],login:['authenticator'],verified_login:['authenticator'],bind:['consent','enrollment'],revoke:['enrollment'],logout:['authenticator']}[e.action];
    const signatures=Object.fromEntries(names.map(role=>[role,sign(null,Buffer.from('qfr.authority-source/1\n'+deployment+'\n'+role+'\n'+canon(e)),
      keys[role].privateKey).toString('base64url')]));
    return Buffer.from(canon({event:e,signatures}));
  }
  const map=extra=>make('map',{principal_sha256:principal,ledger_subject:ledgerSubject,review_sha256:review,
    origin:'adjudicated_migration',expected_mapping_revision:0,...extra});
  const login=(id,extra)=>make('login',{account_id:id,mapping_revision:1,principal_sha256:principal,session_hash:h,
    subject_sha256:sha(username),http_expires_at_ms:expiry,...extra});
  const ref={sessionHash:h,subject:username,expiresAtMs:expiry};
  function current(api) {
    const v=createSignedAuthorityPorts(api.verifierConfig);
    return {v,claim:v.ports.resolveVerifiedLogin(ref,unix())};
  }
  function start(){
    const api=f.setup();
    const m=api.approveAccount(h,envelope(map()));assert.equal(m.ok,true);
    const rec=api.recordLogin(envelope(login(m.value.account_id)));assert.equal(rec.ok,true);
    return {api,account:m.value.account_id,login:rec.value.login_id};
  }
  function rowCount(table) {
    const db=new DatabaseSync(path.join(root,'state.sqlite'),{readOnly:true});
    try {return db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n;} finally {db.close();}
  }
  const f={root,keys,live,h,ref,policy,cfg,make,map,login,envelope,current,start,rowCount,authenticatedAt:wall,
    setMode(value){mode=value;},setModify(fn){modify=fn;},setProviderKey(k){serviceKey=k;},
    setup(overrides={},bootstrap=true){opened?.close();opened=open({...cfg,...overrides},{bootstrap});assert.ok(opened);return opened;},
    unsignedProof(pre,extra={}){return signed('qfr.pilot-owner-confirm/2',{
      schema:'qfr.pilot-owner-confirm.v2',issuer:ownerSource,deployment,channel,
      account_id:pre.account_id,login_id:pre.login_id,login_generation:1,mapping_revision:pre.mapping_revision,
      device_id:pre.device_id,key_fingerprint:pre.key_fingerprint,expected_binding_revision:pre.expected_binding_revision,acl_revision:1,
      preflight_sha256:sha(canon(pre)),surface:'host_native_interactive',decision:'allow_view_only',
      observed_at_unix:unix(),valid_until_unix:unix()+5,...extra},keys.owner.privateKey);}
  };
  return f;
}
function deny(x){assert.deepEqual(x,{ok:false,code:'PILOT_REJECTED'});}
test('pilot requires isolated Software pins, separated signer roles and protected fenced DB',t=>{
  const f=fixture(t);
  assert.equal(open({...f.cfg,pilot:null},{bootstrap:true}),null);
  assert.equal(open({...f.cfg,authority:{...f.cfg.authority,channel:'web'}},{bootstrap:true}),null);
  assert.equal(open({...f.cfg,signIn:{...f.cfg.signIn,key:f.keys.owner.publicKey}},{bootstrap:true}),null);
  assert.equal(open({...f.cfg,pilot:{...f.policy,expires_at_unix:unix()-1}},{bootstrap:true}),null);
  const api=f.setup();assert.equal(api.apply,undefined);
  api.close();
  const {openLocalAuthority}=require('./local-authority.cjs');
  assert.equal(openLocalAuthority(f.cfg.authority),null);
  assert.equal(open({...f.cfg,pilot:{...f.policy,key_fingerprint:nonce()}}),null);
});
test('legacy label, expired source, changed subject and invalid registrar approval cannot create a mapping',t=>{
  const f=fixture(t), api=f.setup();
  for(const mode of ['legacy','missing']) {f.setMode(mode);deny(api.approveAccount(f.h,f.envelope(f.map())));}
  f.setMode('fresh');
  for(const diff of [{subject_id:nonce()},{status:'locked'},{authenticated_at_unix:unix()-61},
    {label_sha256:nonce()},{http_expires_at_ms:unix()*1000-1},{issuer:'other-issuer'},{channel:'web'},
    {valid_until_unix:unix()-1},{challenge:nonce()}]) {
    f.setModify(x=>({...x,...diff}));deny(api.approveAccount(f.h,f.envelope(f.map())));
  }
  f.setModify(x=>x);f.setProviderKey(f.keys.authenticator.privateKey);
  deny(api.approveAccount(f.h,f.envelope(f.map())));
  f.setProviderKey(f.keys.provider.privateKey);
  deny(api.approveAccount(f.h,f.envelope(f.map({review_sha256:nonce()}))));
  deny(api.approveAccount(f.h,f.envelope(f.map({ledger_subject:'unapproved-ledger'}))));
  deny(api.approveAccount(f.h,f.envelope(f.map({expected_mapping_revision:1}))));
  assert.equal(f.rowCount('accounts'),0);
  assert.equal(f.rowCount('logins'),0);
  assert.equal(f.rowCount('devices'),0);
});
test('actual SQLite login requires fresh same provider and repeated live checks; mapping alone never grants',t=>{
  const f=fixture(t), api=f.setup();
  const m=api.approveAccount(f.h,f.envelope(f.map()));
  assert.equal(m.ok,true);assert.match(m.value.account_id,/^qfa_[0-9a-f]{32}$/);
  assert.equal(f.rowCount('devices'),0);
  const e=f.envelope(f.login(m.value.account_id));
  f.setMode('replay');deny(api.recordLogin(e));
  f.setMode('fresh');deny(api.recordLogin(f.envelope(f.login(m.value.account_id,{subject_sha256:nonce()}))));
  const login=api.recordLogin(e);assert.equal(login.ok,true);assert.match(login.value.login_id,/^qfl_[0-9a-f]{32}$/);
  assert.equal(api.publish(f.h).ok,true);
  const {v,claim}=f.current(api);
  assert.equal(claim.account_id,m.value.account_id);
  assert.deepEqual(v.ports.readBindingPage(claim.loginHandle,null,32).ids,[]);
  f.setModify(x=>({...x,subject_id:nonce()})); // Same legacy label, different immutable account.
  assert.equal(f.current(api).claim,null);
  deny(api.publish(f.h));
  assert.equal(v.ports.readBindingPage(claim.loginHandle,null,32),null);
});
test('provider-scoped verified login derives account rather than receiving one',t=>{
  const f=fixture(t),api=f.setup();
  const m=api.approveAccount(f.h,f.envelope(f.map()));assert.equal(m.ok,true);
  const {account_id,...old}=f.login(m.value.account_id);
  const fresh={...old,action:'verified_login'};
  f.setMode('replay');deny(api.recordLogin(f.envelope(fresh)));
  f.setMode('fresh');
  const rec=api.recordLogin(f.envelope(fresh));
  assert.equal(rec.ok,true);assert.equal(rec.value.account_id,m.value.account_id);
  assert.equal(f.rowCount('devices'),0);
});
test('already-approved pilot cannot renew its bound registry on changed approval or purpose',t=>{
  const f=fixture(t), {api,account}=f.start();
  assert.equal(api.publish(f.h).ok,true);
  api.close();
  const reboot=f.setup({},false);
  assert.equal(reboot.publish(f.h).ok,true);
  assert.equal(f.current(reboot).claim.account_id,account);
  deny(reboot.approveAccount(f.h,f.envelope(f.map())));
  assert.equal(f.rowCount('accounts'),1);
});
function launchRust(t,keys){
  const {spawn}=require('node:child_process');
  const {once}=require('node:events');
  const {createInterface}=require('node:readline');
  const rust=spawn(process.env.QFR_PILOT_RUST_EXE,['--exact','qfr_pilot_software_proof_fixture','--nocapture','--quiet'],
    {stdio:['pipe','pipe','pipe'],timeout:15000});
  const status=once(rust,'exit');
  const io=createInterface({input:rust.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  const send=v=>rust.stdin.write((Buffer.isBuffer(v)?v.toString('base64url'):v)+'\n');
  t.after(()=>{rust.stdin.end();if(rust.exitCode===null)rust.kill();});
  for(const role of ['authenticator','consent','enrollment'])send(keys[role].publicKey.export({format:'jwk'}).x);
  async function step(){
    for(;;){
      const {done,value}=await io.next();if(done)return null;
      const m=/^@@([a-z_]+) ([a-zA-Z0-9_-]+)$/.exec(value);
      if(m)return [m[1],Buffer.from(m[2],'base64url')];
    }
  }
  async function runFor(account,login){
    send(account);send(login);
    const w={};let pre;
    for(let row;(row=await step());){
      const [k,value]=row;
      assert.equal(Object.hasOwn(w,k),false);
      w[k]=value;
      if(k==='consent_pre'){
        pre=JSON.parse(w.auth_pre.toString().split('\n')[3]);
        assert.equal(pre.channel,'software');
        assert.equal(pre.account_id,account);
        assert.equal(pre.login_id,login);
        for(const role of ['authenticator','consent']){
          const msg=w[role==='authenticator'?'auth_pre':'consent_pre'];
          assert.equal(msg.toString(),'qfr.enrollment-preflight/1\n'+deployment+'\n'+role+'\n'+canon(pre));
          send(sign(null,msg,keys[role].privateKey));
        }
      }
      if(k==='consent'){
        for(const role of ['enrollment','consent'])send(sign(null,w[role],keys[role].privateKey));
      }
    }
    assert.equal((await status)[0],0);
    assert.ok(w.envelope&&pre);
    return {pre,envelope:w.envelope,possession:w.proof_record,consent:w.consent_record};
  }
  return {step,runFor};
}
const rustSkip=!process.env.QFR_PILOT_RUST_EXE?'set exact Software QFCore fixture path in isolated replay':false;
test('actual QFCore Software possession + separate host confirmation gives exactly one view binding', {skip:rustSkip},async t=>{
  const keys=Object.fromEntries(roles.map(r=>[r,generateKeyPairSync('ed25519')]));
  const rust=launchRust(t,keys);
  const [tag,fingerprint]=await rust.step();assert.equal(tag,'device');
  const f=fixture(t,{keys,fingerprint:fingerprint.toString('hex')});
  const {api,account,login}=f.start();
  const q=await rust.runFor(account,login);
  const evidence={envelope:q.envelope,possession:q.possession,consent:q.consent};
  const review=api.reviewDevice(f.h,evidence);
  assert.equal(review.ok,true);assert.equal(review.scope.account_id,account);assert.equal(f.rowCount('devices'),0);
  const pass={envelope:q.envelope,possession:q.possession,consent:q.consent,owner:f.unsignedProof(q.pre)};
  deny(api.bindDevice(f.h,{...pass,owner:f.unsignedProof(q.pre,{acl_revision:99})}));
  deny(api.bindDevice(f.h,{...pass,owner:f.unsignedProof(q.pre,{login_generation:99})}));
  deny(api.bindDevice(f.h,{...pass,owner:null}));
  deny(api.bindDevice(f.h,{...pass,owner:f.unsignedProof(q.pre,{decision:'decline'})}));
  deny(api.bindDevice(f.h,{...pass,owner:f.unsignedProof(q.pre,{surface:'background'})}));
  deny(api.bindDevice(f.h,{...pass,owner:f.unsignedProof({...q.pre,device_id:'identically-named-other-device'})}));
  deny(api.bindDevice(f.h,{...pass,owner:f.unsignedProof(q.pre,{valid_until_unix:unix()-1})}));
  const tampered=Buffer.from(q.possession);tampered[tampered.length-1]^=1;
  const signedBadProof=f.envelope({...JSON.parse(q.envelope).event,possession_sha256:sha(tampered)});
  deny(api.bindDevice(f.h,{...pass,possession:tampered,envelope:signedBadProof}));
  deny(api.bindDevice(nonce(),pass));
  assert.equal(f.rowCount('devices'),0);
  const bind=api.bindDevice(f.h,pass);
  assert.equal(bind.ok,true);assert.equal(bind.value.binding_revision,1);
  deny(api.bindDevice(f.h,pass));
  assert.equal(f.rowCount('devices'),1);
  assert.equal(f.rowCount('evidence'),3);
  assert.equal(bind.owner_confirmation_sha256,sha(pass.owner));
  const audit=new DatabaseSync(path.join(f.root,'state.sqlite'),{readOnly:true});
  try {
    const row=audit.prepare('SELECT device_id,op_id FROM evidence WHERE digest=?').get(sha(pass.owner));
    assert.deepEqual({...row},{device_id:device,op_id:q.pre.op_id});
  } finally {audit.close();}
  assert.equal(api.publish(f.h).ok,true);
  const {v,claim}=f.current(api);
  assert.deepEqual(v.ports.readBindingPage(claim.loginHandle,null,32).ids,[device]);
  const authority=createVerifiedAccountSource(v.pins,v.ports);
  const grant=()=>authority.resolve(device,{loginHandle:claim.loginHandle,channel:'software'});
  assert.deepEqual(grant().verified_access.capabilities,['ViewDesktop']);
  assert.equal(authority.resolve('identically-named-other-device',{loginHandle:claim.loginHandle,channel:'software'}).ok,false);
  assert.equal(api.revoke(f.envelope(f.make('revoke',{account_id:account,device_id:device,expected_binding_revision:1,reason:'owner_request'}))).ok,true);
  assert.equal(grant().ok,false);
  deny(api.bindDevice(f.h,pass));
  const reboot=f.setup({},false);
  assert.equal(reboot.publish(f.h).ok,true);
  const after=f.current(reboot);
  assert.deepEqual(after.v.ports.readBindingPage(after.claim.loginHandle,null,32).ids,[]);
  assert.equal(f.rowCount('revocations'),1);
});
test('the SQLite transaction rolls back binding and all evidence if owner confirmation expires during admission',t=>{
  let wall=Date.now();t.mock.method(Date,'now',()=>wall);
  const f=fixture(t);
  const {openLocalAuthority}=require('./local-authority.cjs');
  const base=f.cfg.authority,old=base.license.ledger;
  const fixedMetadata=base.license.readMetadata();
  let advance=false;
  const license={readMetadata:()=>({...fixedMetadata}),ledger:{
    activeKeys:old.activeKeys.bind(old),activeBansFor:old.activeBansFor.bind(old),effectiveExpiry:old.effectiveExpiry.bind(old),
    proState(...args){const s=old.proState(...args);if(advance)wall+=5000;return s;}
  }};
  const db=openLocalAuthority({...base,license},{bootstrap:true,storeFence:nonce()});assert.ok(db);
  t.after(()=>db.close());
  const map=db.apply(f.envelope(f.map()));assert.equal(map.ok,true);
  const login=db.apply(f.envelope(f.login(map.value.account_id)));assert.equal(login.ok,true);
  const bind=f.envelope(f.make('bind',{account_id:map.value.account_id,login_id:login.value.login_id,
    mapping_revision:1,device_id:device,device_class:'pc',key_fingerprint:f.policy.key_fingerprint,
    expected_binding_revision:0,purpose:'qfcore_owner_view',consent_sha256:nonce(),possession_sha256:nonce()}));
  // Wire proof verification is exercised using QFCore in the preceding test.
  // Here the old transaction operates on already verified disposable digests.
  const approval={sha256:nonce(),valid_until_unix:unix()+5,login_generation:login.value.login_generation,acl_revision:1};
  assert.equal(db.apply(bind).ok,false);
  assert.equal(db.apply(bind,{...approval,acl_revision:2}).ok,false);
  assert.equal(db.apply(bind,{...approval,login_generation:99}).ok,false);
  advance=true;
  const result=db.apply(bind,approval);
  assert.equal(unix(),approval.valid_until_unix);
  assert.equal(result.ok,false);
  assert.equal(f.rowCount('devices'),0);
  assert.equal(f.rowCount('evidence'),0);
});

test('generated P-256 fixture: review is not a grant, owner scope is exact, and revoke persists',t=>{
  const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const jwk=key.publicKey.export({format:'jwk'});
  const point=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x,'base64url'),Buffer.from(jwk.y,'base64url')]);
  const f=fixture(t,{fingerprint:sha(point)});
  const {api,account,login}=f.start();
  const pre=f.make('bind',{account_id:account,login_id:login,mapping_revision:1,device_id:device,device_class:'pc',
    key_fingerprint:f.policy.key_fingerprint,expected_binding_revision:0,purpose:'qfcore_owner_view'});
  const pack=(len,...values)=>Buffer.concat(values.flatMap(v=>{
    const b=Buffer.from(v),h=Buffer.alloc(len);
    if(len===8)h.writeBigUInt64BE(BigInt(b.length));else h.writeUInt32BE(b.length);
    return [h,b];
  }));
  const role=(name)=>{
    const pub=Buffer.from(f.keys[name].publicKey.export({format:'jwk'}).x,'base64url');
    const msg=Buffer.from('qfr.enrollment-preflight/1\n'+deployment+'\n'+name+'\n'+canon(pre));
    return [pub,msg,sign(null,msg,f.keys[name].privateKey)];
  };
  const consent=pack(8,'qfr.consent-evidence/1',...role('consent'));
  const connection=Buffer.alloc(8);connection.writeBigUInt64BE(1n);
  const context=pack(8,'qfr.device-enrollment/1',randomBytes(32),connection,point,...role('authenticator'),consent);
  const kid=Buffer.from(pre.key_fingerprint,'hex');
  const payload=Buffer.concat([pack(4,'qfcore.device-proof.v1','registration'),
    Buffer.from(sha(context),'hex').subarray(0,16),pack(4,device),Buffer.alloc(8),kid]);
  const header=Buffer.concat([Buffer.from('5826a20126045820','hex'),kid]);
  const sigInput=Buffer.concat([Buffer.from('846a','hex'),Buffer.from('Signature1'),header,Buffer.from([0x40,0x58,payload.length]),payload]);
  const sig=sign('sha256',sigInput,{key:key.privateKey,dsaEncoding:'ieee-p1363'});
  const cose=Buffer.concat([Buffer.from('d284','hex'),header,Buffer.from('a0f65840','hex'),sig]);
  const possession=pack(8,'qfr.possession-evidence/1',context,payload,cose);
  const envelope=f.envelope({...pre,consent_sha256:sha(consent),possession_sha256:sha(possession)});
  const records={envelope,possession,consent};
  const review=api.reviewDevice(f.h,records);
  assert.equal(review.ok,true);
  assert.equal(review.scope.account_id,account);
  assert.equal(review.scope.login_id,login);
  assert.equal(f.rowCount('devices'),0);
  for(const wrong of [{login_generation:99},{acl_revision:99},{key_fingerprint:nonce()},{surface:'background'}])
    deny(api.bindDevice(f.h,{...records,owner:f.unsignedProof(pre,wrong)}));
  assert.equal(f.rowCount('devices'),0);
  const owner=f.unsignedProof(pre);
  assert.equal(api.bindDevice(f.h,{...records,owner}).ok,true);
  deny(api.bindDevice(f.h,{...records,owner}));
  assert.equal(f.rowCount('evidence'),3);
  assert.equal(api.publish(f.h).ok,true);
  const {v,claim}=f.current(api);
  const source=createVerifiedAccountSource(v.pins,v.ports);
  const grant=()=>source.resolve(device,{loginHandle:claim.loginHandle,channel:'software'});
  assert.deepEqual(grant().verified_access.capabilities,['ViewDesktop']);
  assert.equal(api.revoke(f.envelope(f.make('revoke',{account_id:account,device_id:device,
    expected_binding_revision:1,reason:'owner_request'}))).ok,true);
  assert.equal(grant().ok,false);
  assert.equal(f.rowCount('revocations'),1);
});

test('injected private sign-in issuer binds stable login through SQLite and revokes the live signed read',t=>{
  const f=fixture(t);
  const {createLoginAttestationIssuer}=require('./login-attestation-issuer.cjs');
  const sourceDb=new DatabaseSync(path.join(path.dirname(f.root),'auth-source-fixture.sqlite'));
  t.after(()=>sourceDb.close());
  sourceDb.exec("CREATE TABLE authenticated(session_hash TEXT PRIMARY KEY, channel TEXT, subject_id TEXT, user TEXT, http_expires_at_ms INTEGER, authenticated_at_unix INTEGER, status TEXT, revision INTEGER) STRICT");
  const original=f.live.get(f.h);
  sourceDb.prepare("INSERT INTO authenticated VALUES(?,?,?,?,?,?,'active',1)").run(f.h,channel,subject,original.user,original.exp,f.authenticatedAt);
  const readCurrent=createLoginAttestationIssuer({
    issuer:provider,deployment,channel,format:'pilot',publicKey:f.keys.provider.publicKey,
    readAuthenticatedSession:hash=>sourceDb.prepare('SELECT * FROM authenticated WHERE session_hash=?').get(hash),
    signAttestation:bytes=>sign(null,bytes,f.keys.provider.privateKey)
  });
  assert.equal(typeof readCurrent,'function');
  const api=f.setup({signIn:{...f.cfg.signIn,readCurrent}});
  const map=api.approveAccount(f.h,f.envelope(f.map()));assert.equal(map.ok,true);
  const {account_id,...parts}=f.login(map.value.account_id);
  const rec=api.recordLogin(f.envelope({...parts,action:'verified_login'}));
  assert.equal(rec.ok,true);
  assert.equal(rec.value.account_id,map.value.account_id);
  assert.equal(api.publish(f.h).ok,true);
  assert.equal(f.current(api).claim.account_id,map.value.account_id);
  assert.equal(f.rowCount('devices'),0);
  sourceDb.prepare("UPDATE authenticated SET status='revoked', revision=revision+1 WHERE session_hash=?").run(f.h);
  assert.equal(f.current(api).claim,null);
  deny(api.refresh(f.h));
});
