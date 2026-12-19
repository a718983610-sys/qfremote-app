'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes, sign, createHash, generateKeyPairSync} = require('node:crypto');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {once} = require('node:events');
const http = require('node:http');
const {createLicenseCore} = require('../ext/license-core.js');
const {createVerifiedAccountSource} = require('./authority-boundary.cjs');
const {createSignedAuthorityPorts} = require('./signed-authority-ports.cjs');
const {spawnSync}=require('node:child_process');
const {openLocalAuthority} = require('./local-authority.cjs');
const digest = value => createHash('sha256').update(value).digest('hex');
const nonce = () => randomBytes(32).toString('hex');
const now = () => Math.floor(Date.now()/1000);
const canon = v => !v || typeof v !== 'object' ? JSON.stringify(v) :
  '{' + Object.keys(v).sort().map(key => JSON.stringify(key)+':'+canon(v[key])).join(',') + '}';
const base = {deployment:'isolated-sandbox',channel:'web'};
const loginName = 'unchanged-display-name';
const ledger = 'isolated-paid-subject';
const pins = {kind:'isolated',login:'identity-v1',mapping:'identity-v1',binding:'acl-v1',
  revocation:'acl-v1',license:'license-v1',coordinator:'head-v1'};
const roleMap = {map:['registrar'],login:['authenticator'],verified_login:['authenticator'],bind:['enrollment','consent'],
  revoke:['enrollment'],logout:['authenticator'],retire:['registrar']};
const device = 'confirmed-device-A';

function setup(t,{pro=false}={}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(),'qfr-local-authority-test-'));
  const root = path.join(d,'private'), lic = path.join(d,'license');
  for (const p of [root,lic]) fs.mkdirSync(p,{mode:0o700});
  const times = now();
  const options = {dir:lic,mirrorFile:path.join(d,'mirror'),clock:()=>times*1000};
  fs.writeFileSync(path.join(lic,'state.json'),JSON.stringify({version:1,accounts:{},keys:{},keyStrHashes:{}}),{mode:0o600});
  const real = createLicenseCore(options);
  function grant(subject) {
    real.registerSuccess(subject,'','',times*1000);
    const key = real.issueKey(subject,'d7','paid',times*1000);
    real.activateKey(key,times*1000);
    if(pro) real.grantPro(subject,'pro7','paid',times*1000);
    real.save();
  }
  grant(ledger);
  const meta = {kind:'isolated',sourceId:pins.license,revision:6,
    observedAtMs:(times-1)*1000,validUntilMs:(times+29)*1000};
  const keyNames = ['registrar','authenticator','enrollment','consent','login','acl','head'];
  const keys = Object.fromEntries(keyNames.map(k=>[k,generateKeyPairSync('ed25519')]));
  const keyByRole = Object.fromEntries(keyNames.map(k=>[k,keys[k].publicKey]));
  const sessions = new Map();
  const cfg = {...base,root,pins,keyByRole,
    readSessionByHash:h=>sessions.get(h),
    license:{ledger:real,readMetadata:()=>({...meta})},
    signers:Object.fromEntries(['login','acl','head'].map(role=>[role,b=>sign(null,b,keys[role].privateKey)]))};
  let instance;
  t.after(()=>{instance?.close();fs.rmSync(d,{recursive:true,force:true});});
  function open(bootstrap=false) {
    instance?.close();
    instance = openLocalAuthority(cfg,{bootstrap});
    assert.ok(instance);
    return instance;
  }
  open(true);
  const event = (action,body={}) => ({schema:'qfr.authority-event.v1',...base,action,op_id:nonce(),
    at_unix:now(),...body});
  function envelope(e,roles=roleMap[e.action],signAs={}) {
    const signatures = {};
    for(const role of roles) {
      const bytes = Buffer.from('qfr.authority-source/1\n'+e.deployment+'\n'+role+'\n'+canon(e));
      signatures[role] = sign(null,bytes,keys[signAs[role]||role].privateKey).toString('base64url');
    }
    return Buffer.from(canon({event:e,signatures}));
  }
  function apply(e) {
    const result=instance.apply(envelope(e));
    assert.equal(result.ok,true,e.action+': '+JSON.stringify(result));
    assert.equal(result.replayed,false);
    return result.value;
  }
  function mapping(changes={}) {
    return event('map',{principal_sha256:nonce(),ledger_subject:ledger,review_sha256:nonce(),
      origin:'adjudicated_migration',expected_mapping_revision:0,...changes});
  }
  function login(m,a,changes={}) {
    const cookie=nonce(), h=digest(cookie), exp=(now()+180)*1000;
    const ref={sessionHash:h,subject:loginName,expiresAtMs:exp};
    sessions.set(h,{exp,user:loginName,siteadmin:0xffffffff});
    const e=event('login',{account_id:a.account_id,mapping_revision:a.mapping_revision,
      principal_sha256:m.principal_sha256,session_hash:h,subject_sha256:digest(loginName),
      http_expires_at_ms:exp,...changes});
    return {cookie,h,ref,e};
  }
  function start(m=mapping()) {
    const a=apply(m), l=login(m,a), session=apply(l.e);
    return {...l,m,a,session};
  }
  function bind(s,changes={}) {
    return event('bind',{account_id:s.a.account_id,mapping_revision:s.a.mapping_revision,
      login_id:s.session.login_id,device_id:device,device_class:'pc',key_fingerprint:nonce(),
      expected_binding_revision:0,possession_sha256:nonce(),consent_sha256:nonce(),
      purpose:'qfcore_owner_view',...changes});
  }
  const revoke = (s,changes={}) => event('revoke',{account_id:s.a.account_id,device_id:device,
    expected_binding_revision:1,reason:'owner_request',...changes});
  const ports = () => {
    const a=createSignedAuthorityPorts(instance.verifierConfig);
    assert.ok(a);
    const source = createVerifiedAccountSource(a.pins,a.ports);
    return {...a,login:s=>a.ports.resolveVerifiedLogin(s.ref,now()),
      decision:(h,d=device)=>source.resolve(d,{loginHandle:h,channel:'web'})};
  };
  function publish(s) {
    const result=instance.publish(s.h);
    assert.equal(result.ok,true,JSON.stringify(result));
    return result;
  }
  return {root,cfg,keys,meta,sessions,event,envelope,apply,mapping,start,login,bind,revoke,open,ports,publish,grant,
    get instance(){return instance;}};
}
function refused(result) { assert.equal(result.ok,false,JSON.stringify(result)); }

test('identity evidence binds an opaque nonreused account; one event cannot create an ACL',t=>{
  const f=setup(t), m=f.mapping();
  refused(f.instance.apply(f.envelope({...m,user:loginName,mesh_node:'old'})));
  refused(f.instance.apply(f.envelope({...m,origin:'mesh'})));
  refused(f.instance.apply(f.envelope({...m,origin:'unresolved'})));
  refused(f.instance.apply(f.envelope(m,['registrar'],{registrar:'authenticator'})));
  refused(f.instance.apply(f.envelope({...m,at_unix:now()-65})));
  refused(f.instance.apply(f.envelope({...m,at_unix:now()+3})));
  const s=f.start(m);
  assert.match(s.a.account_id,/^qfa_[a-f0-9]{32}$/);
  assert.notEqual(s.a.account_id,m.ledger_subject);
  assert.notEqual(s.a.account_id,m.principal_sha256);
  assert.equal(s.a.mapping_revision,1);
  const same=f.instance.apply(f.envelope(m));
  assert.equal(same.replayed,true);
  assert.deepEqual(same.value,s.a);
  refused(f.instance.apply(f.envelope({...m,review_sha256:nonce()})));
  refused(f.instance.apply(f.envelope(f.mapping()))); // a different immutable principal cannot reuse the ledger
  refused(f.instance.apply(f.envelope(f.mapping({ledger_subject:ledger.toUpperCase()}))));
  f.publish(s);
  const p=f.ports(),h=p.login(s).loginHandle;
  assert.deepEqual(p.ports.readBindingPage(h,null,32).ids,[]);
  assert.equal(p.decision(h).ok,false);
});

test('same username/siteadmin, wrong stable principal, stale ext or reused session cannot establish trust',t=>{
  const f=setup(t), s=f.start();
  for(const patch of [{principal_sha256:nonce()},{account_id:'someone-else'},
    {mapping_revision:3},{subject_sha256:nonce()},{http_expires_at_ms:(now()+44)*1000},
    {session_hash:nonce()},{account_id:loginName}]) {
    refused(f.instance.apply(f.envelope(f.login(s.m,s.a,patch).e)));
  }
  refused(f.instance.apply(f.envelope({...s.e,op_id:nonce()})));
  const bad = f.envelope(s.e);
  refused(f.instance.apply(Buffer.from(bad+' ')));
  refused(f.instance.apply(Buffer.alloc(20000)));
  refused(f.instance.apply(Buffer.from('{"event":{},"event":{},"signatures":{}}')));
  f.publish(s);
  const p=f.ports();
  assert.ok(p.login(s));
  f.sessions.get(s.h).user = 'someone-else';
  assert.equal(p.login(s),null);
  f.sessions.delete(s.h);
  refused(f.instance.publish(s.h));
});

test('device ownership requires independent trusted proof of possession and consent bound to one exact body',t=>{
  const f=setup(t), s=f.start(), b=f.bind(s);
  for(const roles of [[],['enrollment'],['consent'],['login','acl']]) refused(f.instance.apply(f.envelope(b,roles)));
  refused(f.instance.apply(f.envelope(b,undefined,{consent:'enrollment'})));
  for(const mod of [{mesh_node:'legacy'},{purpose:'control'},{expected_binding_revision:2},
    {device_class:'other'},{login_id:'unverified'},{grant:'owner'},{key_fingerprint:'abc'},
    {possession_sha256:b.consent_sha256},{deployment:'other'},{channel:'software'}]) {
    refused(f.instance.apply(f.envelope({...b,...mod})));
  }
  const altered=JSON.parse(f.envelope(b)); altered.event.device_id='different';
  refused(f.instance.apply(Buffer.from(canon(altered))));
  assert.equal(f.apply(b).binding_revision,1);
  for(const mod of [{possession_sha256:b.possession_sha256},{consent_sha256:b.consent_sha256},
    {key_fingerprint:b.key_fingerprint},{}]) {
    refused(f.instance.apply(f.envelope(f.bind(s,{device_id:'two',...mod,
      ...(Object.keys(mod).length?{}:{device_id:device})}))));
  }
  f.publish(s);
  const p=f.ports(),h=p.login(s).loginHandle;
  assert.deepEqual(p.ports.readBindingPage(h,null,32).ids,[device]);
  const decision=p.decision(h);
  assert.equal(decision.ok,true,JSON.stringify(decision));
  assert.deepEqual(decision.verified_access.capabilities,['ViewDesktop']);
  assert.equal(decision.verified_access.binding_revision,1);
});

test('permanent revocation journal, tombstones, restart, duplicate retry and fresh matching re-enrollment',t=>{
  const f=setup(t),s=f.start(),b=f.bind(s);
  f.apply(b);const first=f.publish(s);
  const p=f.ports(), h=p.login(s).loginHandle;
  assert.ok(p.decision(h).ok);
  const r=f.revoke(s);
  const ack=f.apply(r);
  assert.equal(ack.binding_revision,2);
  assert.equal(ack.state,'policy_applied_deny');
  assert.equal(p.decision(h).ok,false);
  assert.equal(p.login(s),null);
  f.open();
  assert.equal(f.ports().login(s),null);
  const duplicate=f.instance.apply(f.envelope(r));
  assert.deepEqual(duplicate.value,ack);assert.ok(duplicate.replayed);
  const replay=f.instance.apply(f.envelope(b));
  assert.equal(replay.replayed,true);
  refused(f.instance.apply(f.envelope(f.revoke(s))));
  const journal=f.instance.readRevocations(s.a.account_id,0);
  assert.equal(journal.length,1);
  assert.equal(journal[0].sequence,ack.revocation_sequence);
  assert.equal(journal[0].device_id,device);
  const second=f.publish(s);
  assert.ok(second.commit_serial>first.commit_serial);
  const newP=f.ports(), newH=newP.login(s).loginHandle;
  assert.deepEqual(newP.ports.readBindingPage(newH,null,32).ids,[]);
  assert.equal(newP.decision(newH).code,'REVOKED');
  refused(f.instance.apply(f.envelope(f.bind(s,{expected_binding_revision:2}))));
  const reenroll=f.bind(s,{expected_binding_revision:2,key_fingerprint:b.key_fingerprint});
  assert.equal(f.apply(reenroll).binding_revision,3);
  f.publish(s);
  assert.equal(newP.decision(newP.login(s).loginHandle).verified_access.binding_revision,3);
});

test('owner cannot be replaced with a newer signed registration or another account using same ext label',t=>{
  const f=setup(t),s=f.start(),b=f.bind(s);f.apply(b);
  const sub='independent-B'; f.grant(sub);
  const s2=f.start(f.mapping({ledger_subject:sub,origin:'verified_registration'}));
  refused(f.instance.apply(f.envelope(f.bind(s2))));
  refused(f.instance.apply(f.envelope(f.bind(s2,{login_id:s.session.login_id,device_id:'new'}))));
  refused(f.instance.apply(f.envelope(f.revoke(s2))));
  f.apply(f.revoke(s));
  refused(f.instance.apply(f.envelope(f.bind(s2,{expected_binding_revision:2,key_fingerprint:b.key_fingerprint}))));
  f.publish(s2);
  const p=f.ports(),h=p.login(s2).loginHandle;
  assert.equal(p.decision(h).ok,false);
  assert.deepEqual(p.ports.readBindingPage(h,null,32).ids,[]);
});

test('standard tier enforces 2+2 independent of legacy count and invalidates projections on downgrade',t=>{
  const f=setup(t),s=f.start();
  for(const kind of ['pc','mobile']) {
    for(let n=0;n<2;n++) f.apply(f.bind(s,{device_id:kind+n,device_class:kind}));
    refused(f.instance.apply(f.envelope(f.bind(s,{device_id:kind+'2',device_class:kind}))));
  }
  f.publish(s);
  const p=f.ports(), h=p.login(s).loginHandle;
  assert.deepEqual(p.ports.readBindingPage(h,null,32).ids,['mobile0','mobile1','pc0','pc1']);
  f.meta.revision++;
  assert.equal(p.login(s),null);
  assert.equal(p.decision(h,'pc0').ok,false);
  f.publish(s);
  f.meta.revision--;
  refused(f.instance.publish(s.h)); // no license version rollback
  f.meta.validUntilMs = 1;
  refused(f.instance.publish(s.h));
  assert.ok(f.apply(f.revoke(s,{device_id:'pc0'}))); // revoke never needs readable license
});

test('Pro page cursors continue past 256; no duplicate/silent truncation of authorizations',t=>{
  const f=setup(t,{pro:true}),s=f.start();
  for(let i=0;i<257;i++) f.apply(f.bind(s,{device_id:'d'+String(i).padStart(3,'0')}));
  f.publish(s);
  const p=f.ports(),h=p.login(s).loginHandle;
  const ids=[];
  let after=null;
  do {
    const page=p.ports.readBindingPage(h,after,32);
    ids.push(...page.ids);
    after=page.hasMore?page.ids.at(-1):null;
  } while(after);
  assert.equal(new Set(ids).size,257);
  assert.equal(ids.at(-1),'d256');
  assert.equal(p.decision(h,'d256').ok,true);
});

test('logout revokes only the specified session; signed remap retains the original opaque ID but not authorization',t=>{
  const f=setup(t),s=f.start(),b=f.bind(s); f.apply(b);
  const l=f.login(s.m,s.a), l2=f.apply(l.e);
  assert.ok(l2.login_generation>s.session.login_generation);
  f.publish(s);f.publish(l);
  const p=f.ports();
  const get=s=>p.decision(p.login(s).loginHandle);
  assert.ok(get(s).ok);assert.ok(get(l).ok);
  f.apply(f.event('logout',{account_id:s.a.account_id,login_id:s.session.login_id,reason:'user_logout'}));
  assert.equal(p.login(s),null);
  refused(f.instance.publish(s.h));
  f.publish(l); assert.ok(get(l).ok);
  const newSub='reviewed-replacement';
  f.grant(newSub);
  const remap=f.mapping({principal_sha256:s.m.principal_sha256,expected_mapping_revision:1,ledger_subject:newSub});
  const r=f.apply(remap);
  assert.equal(r.account_id,s.a.account_id);
  assert.equal(r.mapping_revision,2);
  assert.equal(p.login(l),null);
  refused(f.instance.apply(f.envelope(f.mapping())));
  refused(f.instance.apply(f.envelope(f.login(s.m,s.a).e)));
  const nl=f.login(remap,r);
  f.apply(nl.e);f.publish(nl);
  assert.equal(get(nl).code,'REVOKED');
  assert.deepEqual(p.ports.readBindingPage(p.login(nl).loginHandle,null,32).ids,[]);
  f.apply(f.event('retire',{account_id:r.account_id,expected_mapping_revision:2,reason:'account_closed'}));
  assert.equal(p.login(nl),null);
  refused(f.instance.apply(f.envelope(f.login(remap,r).e)));
  refused(f.instance.apply(f.envelope(f.mapping({principal_sha256:s.m.principal_sha256,expected_mapping_revision:3}))));
});

test('independent durable checkpoint and challenge head reject file tamper, restoration and old signed replays',t=>{
  const f=setup(t),s=f.start(),b=f.bind(s);f.apply(b);f.publish(s);
  const cfg=f.instance.verifierConfig, p=f.ports(), h=p.login(s).loginHandle;
  const q={scope:'device',selector:device,session_hash:s.h};
  const old=cfg.readCommittedCheckpoint(q,now()), proof=cfg.askCurrentHead({...q,challenge:nonce()});
  assert.ok(old.access_sha256);assert.ok(proof.length);
  const filename=path.join(cfg.storage.aclDir,digest(canon(q))+'.json');
  const saved=fs.readFileSync(filename);
  fs.writeFileSync(filename,Buffer.from('{}'));
  assert.equal(p.decision(h).ok,false);
  fs.writeFileSync(filename,saved);
  const cp=new DatabaseSync(path.join(f.root,'checkpoints.sqlite'));
  cp.prepare('UPDATE partitions SET access_sha256=? WHERE scope=?').run(nonce(),'device');
  cp.close();
  assert.equal(p.decision(h).ok,false);
  f.publish(s);
  assert.ok(p.decision(p.login(s).loginHandle).ok);
  f.apply(f.revoke(s));
  fs.writeFileSync(filename,saved);
  assert.equal(cfg.readCommittedCheckpoint(q,now()),null);
  assert.equal(cfg.askCurrentHead({...q,challenge:nonce()}),null);
  assert.equal(p.decision(h).ok,false);
  const fake=createSignedAuthorityPorts({...cfg,askCurrentHead:()=>proof,readCommittedCheckpoint:()=>old});
  assert.equal(fake.ports.resolveVerifiedLogin(s.ref,now()),null);
});

test('signer failure, pin changes, unsafe directories or missing checkpoint DB never silently bootstrap',t=>{
  const f=setup(t),s=f.start(),b=f.bind(s);f.apply(b);
  f.instance.close();
  const bad={...f.cfg,signers:{...f.cfg.signers,acl:b=>f.cfg.signers.login(b)}};
  const writer=openLocalAuthority(bad);
  assert.ok(writer);
  refused(writer.publish(s.h));
  assert.equal(createSignedAuthorityPorts(writer.verifierConfig).ports.resolveVerifiedLogin(s.ref,now()),null);
  writer.close();
  assert.equal(openLocalAuthority({...f.cfg,keyByRole:{...f.cfg.keyByRole,acl:f.cfg.keyByRole.login}}),null);
  assert.equal(openLocalAuthority({...f.cfg,keyByRole:{...f.cfg.keyByRole,head:generateKeyPairSync('ed25519').publicKey}}),null);
  assert.equal(openLocalAuthority({...f.cfg,channel:'unregistered'}),null);
  assert.equal(openLocalAuthority(f.cfg,{bootstrap:true}),null);
  fs.chmodSync(f.root,0o775);assert.equal(openLocalAuthority(f.cfg),null);fs.chmodSync(f.root,0o700);
  const p=path.join(f.root,'checkpoints.sqlite');
  fs.renameSync(p,p+'.away');
  assert.equal(openLocalAuthority(f.cfg),null);assert.equal(fs.existsSync(p),false);
  fs.symlinkSync(p+'.away',p);
  assert.equal(openLocalAuthority(f.cfg),null);
});

test('concurrent open handles: stale write rolls back atomically; revocation wins even during a read',t=>{
  const f=setup(t),s=f.start(),b=f.bind(s);f.apply(b);f.publish(s);
  const second=openLocalAuthority(f.cfg);
  assert.ok(second);t.after(()=>second.close());
  const p=f.ports(),h=p.login(s).loginHandle;
  const revoke=f.revoke(s);
  const r=second.apply(f.envelope(revoke));
  assert.ok(r.ok);
  refused(f.instance.apply(f.envelope(f.revoke(s))));
  assert.equal(p.decision(h).ok,false);
  assert.equal(f.instance.readRevocations(s.a.account_id,0).length,1);
  assert.deepEqual(second.readRevocations(s.a.account_id,r.value.revocation_sequence),[]);
});

test('existing product HTTP path with actual producer and verifier: stale row not disclosed on revoke mid-read',async t=>{
  const f=setup(t),s=f.start();f.apply(f.bind(s));f.publish(s);
  const p=f.ports(), origin='https://local.test', peers=new WeakSet();
  let onFetch=null;
  const extDir=path.dirname(f.root);
  fs.writeFileSync(path.join(extDir,'sessions.json'),JSON.stringify(Object.fromEntries(f.sessions)),{mode:0o600});
  const env={QFEXT_NO_LISTEN:'1',QFEXT_DATA_DIR:extDir,QFLIC_DIR:path.join(extDir,'license'),QFEXT_DIR:extDir,
    QFEXT_MC_DATA_DIR:extDir,QFEXT_DB_FILE:path.join(extDir,'empty.db'),QFEXT_APPEALS_FILE:path.join(extDir,'appeals.json'),
    QFEXT_ASSISTANT_TOKEN_FILE:path.join(extDir,'test-only-assistant.txt'),QFEXT_OWNER_TOKEN_FILE:path.join(extDir,'test-only-owner.txt')};
  const saved=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  t.after(()=>{for(const [k,v] of Object.entries(saved)) if(v===undefined) delete process.env[k]; else process.env[k]=v;});
  Object.assign(process.env,env);
  const {createExtServer}=require('../ext/server.js');
  const server=createExtServer({origin,pins:p.pins,verifyHttpsPeer:sock=>peers.has(sock),
    ports:{...p.ports,async fetchSelected(h,access){
      assert.equal(access.device_id,device);assert.deepEqual(access.capabilities,['ViewDesktop']);
      if(onFetch) onFetch();
      return {id:device,name:'isolated host',platform:'test',online:true,busy:false,capabilities:['ViewDesktop']};
    }}});
  server.on('connection',sock=>peers.add(sock));
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const request=async(path='directory',body='{}')=>{
    const req=http.request({hostname:'127.0.0.1',port:server.address().port,path:'/license/api/qfcore/'+path,method:'POST',
      headers:{host:'local.test',origin,'x-forwarded-proto':'https','content-type':'application/json',
        'content-length':Buffer.byteLength(body),cookie:'qfr_ext='+s.cookie}});
    req.end(body);
    const [res]=await once(req,'response');
    let data='';for await(const c of res)data+=c;
    return {status:res.statusCode,body:JSON.parse(data)};
  };
  const list=await request();assert.equal(list.status,200);
  assert.deepEqual(list.body.devices.map(d=>d.id),[device]);
  assert.equal((await request('session',JSON.stringify({deviceId:device}))).status,503);
  onFetch=()=>f.apply(f.revoke(s));
  const race=await request();
  assert.ok([401,403,503].includes(race.status));
  assert.equal(JSON.stringify(race).includes('isolated host'),false);
  f.publish(s);onFetch=null;
  assert.deepEqual((await request()).body.devices,[]);
  assert.equal((await request('session',JSON.stringify({deviceId:device}))).status,403);
});

test('verifier receives only a narrowed read-only ledger; no key strings, writer methods or bearer bytes on disk',t=>{
  const f=setup(t),s=f.start();
  f.apply(f.bind(s));f.publish(s);
  const read=f.instance.verifierConfig.license.ledger;
  assert.deepEqual(Object.keys(read).sort(),['activeBansFor','activeKeys','effectiveExpiry','proState']);
  const time=now()*1000, keys=read.activeKeys(ledger,time);
  assert.ok(keys.length);
  assert.ok(keys.every(k=>!Object.hasOwn(k,'str')&&!Object.hasOwn(k,'username')));
  assert.throws(()=>read.effectiveExpiry({...keys[0]},time));
  assert.ok(read.effectiveExpiry(keys[0],time)>time);
  const secrets=[s.cookie,...f.cfg.license.ledger.activeKeys(ledger,time).map(k=>k.str)];
  for (const rel of fs.readdirSync(f.root,{recursive:true})) {
    const file=path.join(f.root,rel),st=fs.lstatSync(file);
    assert.equal(st.mode&0o077,0);
    if(st.isFile()) for(const secret of secrets) assert.equal(fs.readFileSync(file).includes(secret),false);
  }
});
test('a real revisioned tier downgrade pauses excess devices until entitlement is restored, without transferring them',t=>{
  const f=setup(t,{pro:true}),s=f.start();
  for(const id of ['z-first','b-second','a-third']) f.apply(f.bind(s,{device_id:id}));
  f.publish(s);
  const p=f.ports();
  const list=()=>p.ports.readBindingPage(p.login(s).loginHandle,null,32).ids;
  assert.deepEqual(list(),['a-third','b-second','z-first']);
  const l=f.cfg.license.ledger;
  const acct=l.state().accounts[ledger];
  acct.proUntil=(now()-1)*1000; acct.proActive=false;
  l.save();
  f.meta.revision++;
  assert.equal(p.login(s),null);
  f.publish(s);
  assert.deepEqual(list(),['b-second','z-first']);
  assert.equal(p.decision(p.login(s).loginHandle,'a-third').ok,false);
  l.grantPro(ledger,'pro7','paid',now()*1000);
  f.meta.revision++;f.publish(s);
  assert.deepEqual(list(),['a-third','b-second','z-first']);
});
test('single store serves distinct web/software sessions; revocation invalidates both without cross-channel reuse',t=>{
  const f=setup(t),s=f.start();f.apply(f.bind(s));f.publish(s);
  const other=openLocalAuthority({...f.cfg,channel:'software'});
  assert.ok(other); t.after(()=>other.close());
  const q=createSignedAuthorityPorts(other.verifierConfig);
  const p=f.ports();
  const l=f.login(s.m,s.a);
  const wrong=f.envelope(l.e);
  refused(other.apply(wrong));
  const e=f.envelope({...l.e,channel:'software'});
  refused(f.instance.apply(e));
  assert.ok(other.apply(e).ok);
  refused(other.publish(s.h));
  refused(f.instance.publish(l.h));
  assert.ok(other.publish(l.h).ok);
  const wrongChannelLogout=f.event('logout',{account_id:s.a.account_id,login_id:s.session.login_id,
    reason:'user_logout',channel:'software'});
  refused(other.apply(f.envelope(wrongChannelLogout)));
  assert.equal(q.ports.resolveVerifiedLogin(s.ref,now()),null);
  assert.equal(p.login(l),null);
  const h=q.ports.resolveVerifiedLogin(l.ref,now()).loginHandle;
  assert.deepEqual(q.ports.readBindingPage(h,null,32).ids,[device]);
  assert.equal(p.decision(p.login(s).loginHandle).ok,true);
  f.apply(f.revoke(s));
  assert.equal(q.ports.readBindingPage(h,null,32),null);
  assert.equal(p.login(s),null);
});
test('unfinished attached-DB transaction does not persist after process exit',t=>{
  const f=setup(t),s=f.start();
  f.apply(f.bind(s)); const pub=f.publish(s);
  f.instance.close();
  const crash=spawnSync(process.execPath,['-e',
    "const db=new (require('node:sqlite').DatabaseSync)('state.sqlite');"+
    "db.exec(\"ATTACH DATABASE 'checkpoints.sqlite' AS floor; BEGIN IMMEDIATE; UPDATE metadata SET serial=99999;"+
    "DELETE FROM projections; DELETE FROM floor.partitions; UPDATE logins SET active=0;\"); process.exit(47)"],
    {cwd:f.root,env:{},timeout:10000});
  assert.equal(crash.status,47);
  f.open();
  const p=f.ports();
  assert.ok(p.decision(p.login(s).loginHandle).ok);
  assert.equal(f.publish(s).commit_serial,pub.commit_serial+1);
});

test('administrator deny and hardware retirement cannot be undone via ordinary re-enrollment',t=>{
  const f=setup(t),s=f.start();
  for(const reason of ['admin_deny','hardware_retired']) {
    const b=f.bind(s,{device_id:reason});
    f.apply(b);f.apply(f.revoke(s,{device_id:reason,reason}));
    refused(f.instance.apply(f.envelope(f.bind(s,{device_id:reason,key_fingerprint:b.key_fingerprint,
      expected_binding_revision:2}))));
  }
});

test('bounded owner-driven renewal refreshes only proven current inputs; never extends the HTTP session',t=>{
  let ms=Math.floor(Date.now()/1000)*1000;
  t.mock.method(Date,'now',()=>ms);
  const f=setup(t),s=f.start();f.apply(f.bind(s));
  const first=f.publish(s);
  const p=f.ports();
  assert.equal(first.valid_until_unix,now()+20);
  assert.ok(p.login(s));
  assert.equal(f.instance.refresh(s.h).reused,true);
  ms+=16000;
  f.meta.observedAtMs=ms;f.meta.validUntilMs=ms+29000;
  const fresh=f.instance.refresh(s.h);
  assert.ok(fresh.ok && fresh.commit_serial>first.commit_serial);
  ms+=6000;
  assert.ok(p.login(s));
  f.meta.revision++;
  assert.equal(p.login(s),null);
  assert.ok(f.instance.refresh(s.h).commit_serial>fresh.commit_serial);
  ms+=30000;
  assert.equal(p.login(s),null);
  refused(f.instance.refresh(s.h));
  ms=s.ref.expiresAtMs;
  f.meta.observedAtMs=ms;f.meta.validUntilMs=ms+29000;
  refused(f.instance.refresh(s.h));
  assert.equal(p.login(s),null);
});

test('unknown or aliased issuer pins leave a fresh private directory untouched',t=>{
  const f=setup(t),root=path.join(path.dirname(f.root),'blank');
  fs.mkdirSync(root,{mode:0o700});
  const invalid={...f.cfg,root,pins:{...pins,license:pins.coordinator}};
  assert.equal(openLocalAuthority(invalid,{bootstrap:true}),null);
  assert.deepEqual(fs.readdirSync(root),[]);
});

test('verified login derives stable account by adjudicated immutable principal, never external account ID',t=>{
  const f=setup(t),m=f.mapping(),a=f.apply(m);
  const ordinary=f.login(m,a);
  const {account_id,...old}=ordinary.e;
  const input={...old,action:'verified_login'};
  refused(f.instance.apply(f.envelope({...input,account_id:a.account_id})));
  refused(f.instance.apply(f.envelope({...input,principal_sha256:nonce()})));
  refused(f.instance.apply(f.envelope({...input,mapping_revision:99})));
  refused(f.instance.apply(f.envelope(input,['authenticator'],{authenticator:'registrar'})));
  const accepted=f.apply(input);
  assert.equal(accepted.account_id,a.account_id);
  assert.equal(accepted.login_generation,1);
  assert.deepEqual(f.instance.apply(f.envelope(input)),{ok:true,replayed:true,value:accepted});
  f.publish(ordinary);
  const p=f.ports(),v=p.login(ordinary);
  assert.equal(v.account_id,a.account_id);
  assert.deepEqual(p.ports.readBindingPage(v.loginHandle,null,32).ids,[]);
  const next=f.login(m,a);
  const {account_id:ignore,...second}=next.e;
  assert.equal(f.apply({...second,action:'verified_login'}).login_generation,2);
});
test('verified login refuses missing live session and refuses stale mapping after reviewed change', t=>{
  const f=setup(t),m=f.mapping(),a=f.apply(m);
  const l=f.login(m,a),{account_id,...body}=l.e;
  const input={...body,action:'verified_login'};
  const session=f.sessions.get(l.h);
  f.sessions.delete(l.h);
  refused(f.instance.apply(f.envelope(input)));
  f.sessions.set(l.h,session);
  f.grant('approved-remapped-subject');
  const r=f.apply(f.mapping({principal_sha256:m.principal_sha256,ledger_subject:'approved-remapped-subject',expected_mapping_revision:1}));
  assert.equal(r.account_id,a.account_id);
  refused(f.instance.apply(f.envelope(input)));
  assert.equal(f.apply({...input,mapping_revision:r.mapping_revision}).account_id,a.account_id);
});

test('private verified Web bootstrap records a fresh pinned login without registering a device',t=>{
  const {createLoginAttestationIssuer}=require('./login-attestation-issuer.cjs');
  const {openVerifiedWebLoginAuthority}=require('./pilot-onboarding.cjs');
  const f=setup(t);
  const root=path.join(f.root,'verified'); fs.mkdirSync(root,{mode:0o700});
  const issuer='independent-signin', kp=generateKeyPairSync('ed25519');
  const subject=nonce(), principal=digest('qfr.product-subject/1\n'+issuer+'\n'+subject);
  const account=f.mapping({principal_sha256:principal,origin:'verified_registration'});
  let row=null, readCount=0;
  const attest=createLoginAttestationIssuer({...base,issuer,publicKey:kp.publicKey,
    readAuthenticatedSession:h=>{readCount++;return row?.session_hash===h?row:null;},
    signAttestation:bytes=>sign(null,bytes,kp.privateKey)});
  const signIn={issuer,key:kp.publicKey,readCurrent:attest};
  const authority={...f.cfg,root};
  const setupInput={authority,signIn,approvalSha256:nonce()};
  const service=openVerifiedWebLoginAuthority(setupInput,{bootstrap:true});
  assert.ok(service);t.after(()=>service.close());
  const map=service.apply(f.envelope(account));assert.equal(map.ok,true);
  const sess=f.login(account,map.value);
  const {account_id,...unsigned}=sess.e;
  const verified={...unsigned,action:'verified_login'};
  refused(service.apply(f.envelope(sess.e)));
  refused(service.apply(f.envelope(verified)));
  row={session_hash:sess.h,channel:'web',subject_id:subject,user:loginName,
    http_expires_at_ms:sess.e.http_expires_at_ms,authenticated_at_unix:now(),status:'active',revision:1};
  const recorded=service.apply(f.envelope(verified));assert.equal(recorded.ok,true);
  assert.equal(recorded.value.account_id,map.value.account_id);
  refused(service.apply(f.envelope(f.bind({...sess,m:account,a:map.value,session:recorded.value}))));
  assert.equal(service.publish(sess.h).ok,true);
  const ports=createSignedAuthorityPorts(service.verifierConfig).ports;
  const signedIn=ports.resolveVerifiedLogin(sess.ref,now());
  assert.deepEqual(ports.readBindingPage(signedIn.loginHandle,null,32).ids,[]);
  row={...row,subject_id:nonce(),revision:2}; // same label and HTTP cookie are insufficient
  assert.equal(ports.resolveVerifiedLogin(sess.ref,now()),null);
  assert.equal(service.publish(sess.h).ok,false);
  assert.ok(readCount>=6);
  assert.equal(openLocalAuthority(authority),null);
  assert.equal(openVerifiedWebLoginAuthority({...setupInput,approvalSha256:nonce()}),null);
});
