'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash,generateKeyPairSync,randomBytes,sign}=require('node:crypto');
const {once}=require('node:events');
const http=require('node:http');
const os=require('node:os'),path=require('node:path'),fs=require('node:fs');
const {createSignedAuthorityPorts}=require('./signed-authority-ports.cjs');
const {createVerifiedAccountSource}=require('./authority-boundary.cjs');
const {createProductGateway}=require('./gateway.cjs');
const {createLicenseCore}=require('../ext/license-core.js');
const sha=v=>createHash('sha256').update(v).digest('hex');
const canon=v=>Array.isArray(v)?'['+v.map(canon).join(',')+']':
  v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v);
const domain=(deployment,role)=>Buffer.from('qfr.product-authority/1\n'+deployment+'\n'+role+'\n','ascii');
const A='account-A', D='device-A', subject='historical-entitlement-ledger-key';
const channel='web';
const deployment='isolated-source-local-test';
const pins={kind:'isolated',coordinator:'example-commit-service',mapping:'example-identity-service',
  login:'example-identity-service',binding:'example-device-acl',revocation:'example-device-acl',license:'example-license-writer'};
const roles={login:pins.login,acl:pins.binding,head:pins.coordinator};
function source(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-signed-authority-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  for(const n of ['login','acl','lic','floor'])fs.mkdirSync(path.join(dir,n),{mode:0o700});
  const now=Math.floor(Date.now()/1000);
  const cookie=randomBytes(32).toString('hex'), session_hash=sha(cookie);
  const http_expires_at_ms=(now+120)*1000;
  const context={sessionHash:session_hash,expiresAtMs:http_expires_at_ms,subject:'non-authoritative-name'};
  const times={observed_at_unix:now-1,valid_until_unix:now+15};
  const ids={account_id:A,login_id:'native-login-A',login_generation:9,mapping_revision:3};
  const revisions={acl_revision:18,license_revision:5,revocation_sequence:31};
  const keys=Object.fromEntries(['login','acl','head','unapproved'].map(k=>[k,generateKeyPairSync('ed25519')]));
  const coreDir=path.join(dir,'lic');
  const coreOptions={dir:coreDir,mirrorFile:path.join(dir,'nothing.json'),clock:()=>now*1000};
  fs.writeFileSync(path.join(coreDir,'state.json'),JSON.stringify({version:1,accounts:{},keys:{},keyStrHashes:{}}),{mode:0o600});
  const writeCore=createLicenseCore(coreOptions);
  writeCore.registerSuccess(subject,'','',now*1000);
  const paid=writeCore.issueKey(subject,'d7','paid',now*1000);
  writeCore.activateKey(paid,now*1000);
  writeCore.save();
  let currentLedger=createLicenseCore(coreOptions);
  const metadata={kind:pins.kind,sourceId:pins.license,revision:5,observedAtMs:(now-1)*1000,validUntilMs:(now+14)*1000};
  const committed={serial:29,stableReads:0,headCalls:0,records:new Map(),lastHead:null,modifyHead:null,lowerFloor:false,wrongDigest:false};
  const base=(role, body)=>({schema:'qfr.product-authority.'+role+'.v1',issuer:roles[role],
    deployment,channel,session_hash,...body});
  const seal=(role,record,key=keys[role].privateKey,serial=canon(record))=>{
    const bytes=Buffer.from(serial);
    const signed=sign(null,Buffer.concat([domain(deployment,role),bytes]),key);
    return {digest:sha(bytes),frame:Buffer.from(JSON.stringify({payload:bytes.toString('base64url'),signature:signed.toString('base64url')}))};
  };
  const login=base('login',{...ids,...times,http_expires_at_ms,login_expires_at_unix:now+90,ledger_subject:subject,status:'active'});
  const loginPath=path.join(dir,'login',session_hash+'.json');
  const {digest:loginDigest,frame:loginFrame}=seal('login',login);
  fs.writeFileSync(loginPath,loginFrame,{mode:0o600});
  let headLoginDigest=loginDigest;
  const floorName=(scope,selector)=>path.join(dir,'floor',sha(canon({scope,selector})) + '.json');
  function installFloors() {
    const floor=(scope,selector,access_sha256)=>{
      const p=floorName(scope,selector);
      fs.writeFileSync(p+'.tmp',JSON.stringify({commit_serial:committed.serial,
        login_sha256:headLoginDigest,access_sha256}),{mode:0o600});
      fs.renameSync(p+'.tmp',p);
    };
    floor('login',null,null);
    for(const r of committed.records.values())floor(r.scope,r.selector,r.digest);
  }
  installFloors();

  const aclBody=(scope,attributes)=>base('acl',{...ids,...revisions,...times,scope,
    commit_serial:committed.serial,...attributes});
  function publish(scope, selector, attributes, key, serial){
    const p=path.join(dir,'acl',sha(canon({scope,selector,session_hash}))+'.json');
    const b=aclBody(scope,attributes);
    const {digest,frame}=seal('acl',b,key,serial);
    fs.writeFileSync(p,frame,{mode:0o600});
    committed.records.set(scope+'|'+selector,{digest,frame,p,b,scope,selector});
    installFloors();
  }
  const grant={device_id:D,binding_revision:11,grant:'owner',revoke_state:'clear'};
  publish('page',null,{page_after:null,ids:[D],has_more:false});
  publish('device',D,grant);
  const cfg={deployment,channel,pins,clock:()=>Math.floor(Date.now()/1000),storage:{loginDir:path.join(dir,'login'),aclDir:path.join(dir,'acl')},
    keyByRole:Object.fromEntries(['login','acl','head'].map(r=>[r,keys[r].publicKey])),
    readCommittedCheckpoint(q){
      committed.stableReads++;
      if(q.session_hash!==session_hash) return null;
      const r=JSON.parse(fs.readFileSync(floorName(q.scope,q.selector),'utf8'));
      if(committed.lowerFloor) r.commit_serial--;
      if(committed.wrongDigest) r.login_sha256='a'.repeat(64);
      return r;
    },
    askCurrentHead(query){
      committed.headCalls++;
      assert.equal(query.session_hash,session_hash);
      const h=base('head',{...ids,...revisions,...times,...query,
        commit_serial:committed.serial,login_sha256:headLoginDigest,
        access_sha256:query.scope==='login'?null:committed.records.get(query.scope+'|'+query.selector)?.digest??null});
      const frame=committed.modifyHead?committed.modifyHead(h,seal):seal('head',h).frame;
      committed.lastHead=frame;
      return frame;
    },
    license:{
      get ledger(){
        const readable=new Set(['activeBansFor','activeKeys','effectiveExpiry','proState']);
        return new Proxy(currentLedger,{get(o,k){assert.ok(readable.has(k),'non-read-only ledger method');return o[k];}});
      },
      readMetadata(account){return account===A?metadata:null;}
    }
  };
  const construct=()=>createSignedAuthorityPorts(cfg);
  const auth=construct();
  assert.ok(auth);
  const fresh=()=>auth.ports.resolveVerifiedLogin(context,now);
  const decision=(handle,d=D)=>createVerifiedAccountSource(auth.pins,auth.ports).resolve(d,{loginHandle:handle,channel:'web'});
  return {auth, cfg, dir, now, cookie, subject, session_hash, ids, revisions, times, context, grant, keys,
    committed, login, loginPath, coreDir, writeCore, reloadLedger(){currentLedger=createLicenseCore(coreOptions);},
    metadata, construct, fresh, decision, publish, seal,
    observeLedger(){return JSON.stringify(currentLedger.state());},
    newLogin(form,key){const v=seal('login',form,key);fs.writeFileSync(loginPath,v.frame,{mode:0o600});headLoginDigest=v.digest;installFloors();}
  };
}
test('frozen license source provenance: current checkout must match the independently pinned bytes',()=>{
  const src=fs.readFileSync(require.resolve('../ext/license-core.js'));
  assert.equal(sha(src),
    'd4dbd22f0e86b0a9bfd73abeae2664ec086d186b657ca8989001aa169ed239fc',
    'Frozen source differs; review the pinned original before approving any new digest');
  // These six functions must also match the original source from
  // aeb4303c3ed9c89cb5830b6fcfddf4834cc9bb75, independently of the file pin.
  const original={
    activeBansFor:'d875ec11024cbede00204021f9764d916cc8fd7e920c56f733e02970a582f199',
    activeKeys:'189fcab8e508514873d0aeec462d567a42c1b4e5dbf7c3366b5b9fcf93017d00',
    effectiveExpiry:'121cfd2adf523ca19a5bae2acb72cf802ab21e5f19c210966b0387b67287f113',
    proState:'f7184a59529b3336691c5d63f6d06b21c66c994ef0f4cb31d092f0bbb3b6fad1',
    accountSlotHashes:'877fe4ea104a86d4a5f1d85764bd30712fef263b936e917ac3830b4aaf899f26',
    activeDeviceBan:'8a874bc56488fb8ad2eef8e3884c095196c697dce4d4a9940def269412a288a7',
  };
  for (const [name,pin] of Object.entries(original)) {
    const text=src.toString();
    const start=text.indexOf('  function '+name+'(');
    const end=text.indexOf('\n  }',start);
    assert.ok(start>=0 && end>start,name);
    assert.equal(sha(text.slice(start,end+4)),pin,name);
  }
});

test('local compatibility only: signed stable id and current ledger read without disk or in-memory writes',t=>{
  const f=source(t);
  const ledger=path.join(f.coreDir,'state.json');
  const raw=fs.readFileSync(ledger), before=f.observeLedger();
  const n=f.fresh();assert.equal(n.account_id,A);
  assert.equal(n.login_generation,9);assert.notEqual(n.account_id,f.context.subject);
  assert.deepEqual(f.auth.ports.readBindingPage(n.loginHandle,null,32).ids,[D]);
  const out=f.decision(n.loginHandle);assert.equal(out.ok,true,JSON.stringify(out));
  assert.deepEqual(out.verified_access.capabilities,['ViewDesktop']);
  assert.deepEqual(fs.readFileSync(ledger),raw);
  assert.equal(f.observeLedger(),before);
  assert.ok(f.committed.headCalls>6);assert.ok(f.committed.stableReads>=2*f.committed.headCalls);
});
test('exact ext session hash/expiry binds identity, not a matching legacy name; opaque handles cannot be copied',t=>{
  const f=source(t), n=f.fresh();
  assert.equal(f.auth.ports.resolveVerifiedLogin({...f.context,sessionHash:'0'.repeat(64)},f.now),null);
  assert.equal(f.auth.ports.resolveVerifiedLogin({...f.context,expiresAtMs:f.context.expiresAtMs+1},f.now),null);
  assert.equal(f.auth.ports.resolveVerifiedLogin({...f.context,subject:'renamed-legacy-title'},f.now).account_id,A);
  assert.equal(f.auth.ports.readCheckpoint({...n.loginHandle},D),null);
  f.newLogin({...f.login,account_id:'account-B'});
  assert.equal(f.fresh(),null);
});
test('repeat signed old head is refused even if its stated time and version are still valid',t=>{
  const f=source(t);assert.ok(f.fresh());
  const old=f.committed.lastHead;
  f.committed.modifyHead=()=>old;
  assert.equal(f.fresh(),null);
});
test('separate pins cannot attest other roles; unprovisioned or same signer is not usable',t=>{
  const f=source(t);
  f.cfg.keyByRole.acl=f.cfg.keyByRole.login;
  assert.equal(f.construct(),null);
  f.cfg.keyByRole.acl=f.keys.acl.publicKey;
  f.cfg.keyByRole.login=f.keys.login.privateKey;
  assert.equal(f.construct(),null);
  f.cfg.keyByRole.login=f.keys.login.publicKey;
  f.cfg.pins={...pins,revocation:'not-the-verified-acl-issuer'};
  assert.equal(f.construct(),null);
  f.cfg.pins=pins;
  f.newLogin(f.login,f.keys.unapproved.privateKey);
  assert.equal(f.fresh(),null);
  f.newLogin(f.login);
  f.committed.modifyHead=(h,seal)=>seal('head',h,f.keys.login.privateKey).frame;
  assert.equal(f.fresh(),null);
});
test('snapshot floor absent, older, or crossing the source transaction cannot be treated as current',t=>{
  const f=source(t);
  const floor=f.cfg.readCommittedCheckpoint;
  f.cfg.readCommittedCheckpoint=()=>null;
  assert.equal(f.construct().ports.resolveVerifiedLogin(f.context,f.now),null);
  f.cfg.readCommittedCheckpoint=floor;
  f.committed.lowerFloor=true;
  f.committed.modifyHead=(h,seal)=>seal('head',{...h,commit_serial:h.commit_serial+2}).frame;
  assert.equal(f.fresh(),null);
  f.committed.modifyHead=null;f.committed.lowerFloor=false;
  f.committed.wrongDigest=true;
  assert.equal(f.construct().ports.resolveVerifiedLogin(f.context,f.now),null,'same revision but wrong durable digest');
  f.committed.wrongDigest=false;
  const n=f.fresh();assert.ok(n);
  f.committed.modifyHead=(h,seal)=>{
    const frame=seal('head',h).frame;++f.committed.serial;
    f.publish('device',D,f.grant);
    return frame;
  };
  assert.equal(f.auth.ports.readCheckpoint(n.loginHandle,D),null);
});
test('signed but mixed-device or rewritten snapshot, duplicate canonical fields, symlink fail closed',t=>{
  const f=source(t);const n=f.fresh();
  const p=f.committed.records.get('device|'+D).p;
  f.publish('device',D,{...f.grant,device_id:'device-B'});
  assert.equal(f.auth.ports.readCheckpoint(n.loginHandle,D),null);
  f.publish('device',D,f.grant);
  const good=f.committed.records.get('device|'+D);
  const duplicate=canon(good.b).replace('"account_id":','"account_id":"junk","account_id":');
  f.publish('device',D,f.grant,undefined,duplicate);
  assert.equal(f.auth.ports.readCheckpoint(n.loginHandle,D),null);
  f.publish('device',D,f.grant);
  fs.renameSync(p,p+'.other');
  fs.symlinkSync(p+'.other',p);
  assert.equal(f.auth.ports.readCheckpoint(n.loginHandle,D),null);
});
test('current grants revoke correctly and late old source rows cannot be used under the new checkpoint',t=>{
  const f=source(t);
  const n=f.fresh();assert.equal(f.decision(n.loginHandle).ok,true);
  f.publish('device',D,{...f.grant,grant:'denied',revoke_state:'applied_revocation'});
  // The pinned authority must change its monotonic commit for an amended row.
  assert.equal(f.auth.ports.readCheckpoint(n.loginHandle,D),null);
  f.committed.serial++;f.revisions.revocation_sequence++;
  f.publish('device',D,{...f.grant,grant:'denied',revoke_state:'applied_revocation'});
  const result=f.decision(n.loginHandle);
  assert.equal(result.ok,false);assert.equal(result.code,'REVOKED');
  assert.equal(result.revocation_ack.state,'policy_applied_deny');
  f.committed.serial--;f.revisions.revocation_sequence--;
  f.publish('device',D,f.grant);
  assert.equal(f.auth.ports.readCheckpoint(n.loginHandle,D),null);
});
test('real paid entitlement does not bypass the signed ACL; real ban and wrong revision refuse',t=>{
  const f=source(t),n=f.fresh();
  assert.equal(f.decision(n.loginHandle,'device-B').ok,false);
  f.metadata.revision++;
  assert.equal(f.decision(n.loginHandle).ok,false);
  f.metadata.revision--;
  f.writeCore.applyBan({target:f.subject,targetType:'account',code:'B10',endsAt:(f.now+300)*1000},f.now*1000);
  f.reloadLedger();
  assert.equal(f.decision(n.loginHandle).ok,false);
});
test('existing gateway HTTP binds the signed authority read to the exact current ext session and never asserts connected',async t=>{
  const f=source(t),peers=new WeakSet();
  const origin='https://portal.example.invalid';
  let realSession={user:'old-title-never-used-for-authorization',siteadmin:0,exp:f.context.expiresAtMs};
  let returned=0;
  const gw=createProductGateway({origin,pins:f.auth.pins,signinStatus:true,
    verifyHttpsPeer:s=>peers.has(s),
    ports:{...f.auth.ports,async fetchSelected(h,scope){returned++;return {id:scope.device_id,name:'已核设备',
      platform:'windows',online:true,busy:false,capabilities:['ViewDesktop']};}}
  },hash=>hash===f.session_hash?realSession:null);
  const server=http.createServer(gw.handle);
  server.on('connection',s=>peers.add(s));server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const post=(endpoint,body)=>new Promise((resolve,reject)=>{
    const raw=JSON.stringify(body);
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:'/license/api/qfcore/'+endpoint,
      method:'POST',headers:{host:'portal.example.invalid',origin,cookie:'qfr_ext='+f.cookie,
        'x-forwarded-proto':'https','content-type':'application/json','content-length':Buffer.byteLength(raw)}},
      res=>{let got='';res.on('data',c=>got+=c);res.on('end',()=>resolve([res.statusCode,JSON.parse(got)]));});
    req.on('error',reject);req.end(raw);
  });
  assert.deepEqual(await post('signin-status',{}),[200,{ok:true,code:'SIGNED_IN_VERIFIED'}]);
  assert.equal(returned,0,'identity readiness must not call the device provider');
  const headBefore=f.committed.headCalls;
  assert.deepEqual(await post('signin-status',{after:D}),[400,{ok:false,code:'BAD_REQUEST'}]);
  assert.equal(f.committed.headCalls,headBefore);
  f.committed.wrongDigest=true;
  assert.deepEqual(await post('signin-status',{}),[503,{ok:false,code:'QFCORE_UNAVAILABLE'}]);
  f.committed.wrongDigest=false;
  const [status,page]=await post('directory',{});assert.equal(status,200);
  assert.deepEqual(page.devices.map(d=>d.id),[D]);assert.equal(returned,1);
  assert.deepEqual(await post('session',{deviceId:D}),[503,{ok:false,code:'QFCORE_SESSION_UNAVAILABLE'}]);
  assert.equal(returned,1);
  f.publish('page',null,{page_after:null,ids:[],has_more:false});
  assert.deepEqual(await post('signin-status',{}),[200,{ok:true,code:'SIGNED_IN_VERIFIED'}]);
  assert.equal(returned,1);
  realSession=null;
  assert.deepEqual(await post('signin-status',{}),[401,{ok:false,code:'UNAUTHENTICATED'}]);
  assert.deepEqual(await post('directory',{}),[401,{ok:false,code:'UNAUTHENTICATED'}]);
  assert.equal(returned,1);
});
