'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {once}=require('node:events');
const HTTP=require('node:http'), HTTPS=require('node:https');
const {createHash,generateKeyPairSync,randomBytes,sign}=require('node:crypto');
const {openLocalAuthority}=require('./local-authority.cjs');
const {createLicenseCore}=require('../ext/license-core.js');
const {openNativeReplayGuard}=require('./native-replay-guard.cjs');
const {createProductNativeGateway,NATIVE_PATH}=require('./native-gateway.cjs');

const PATH='/license/api/qfcore/native/v1',AUD='qfr.product-native.readonly.v1',DEPLOY='native-isolated-test';
const ISSUER='operator-native-idp',SCHEMA='qfr.product-native.v1';
const sha=x=>createHash('sha256').update(x).digest('hex');
const nonce=()=>randomBytes(32).toString('hex');
const now=()=>Math.floor(Date.now()/1000);
const canonical=v=>v&&typeof v==='object' ?
  '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}':JSON.stringify(v);
const defer=()=>{let resolve;const promise=new Promise(r=>{resolve=r});return {resolve,promise}};
const signatures=(keys,roles,msg)=>Object.fromEntries(roles.map(r=>[r,sign(null,Buffer.from(msg(r)),keys[r].privateKey).toString('base64url')]));

function isolatedTls(t,root) {
  const key=path.join(root,'tls-key.pem'),cert=path.join(root,'tls-cert.pem');
  execFileSync('openssl',['req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes',
    '-days','1','-subj','/CN=loopback-native-fixture','-addext','subjectAltName=IP:127.0.0.1',
    '-keyout',key,'-out',cert],{stdio:'ignore'});
  return {key:fs.readFileSync(key),cert:fs.readFileSync(cert)};
}
function extServer(root,licDir,nativeConfig) {
  const env={ QFEXT_NO_LISTEN:'1',QFEXT_DATA_DIR:root,QFLIC_DIR:licDir,QFEXT_DIR:root,QFEXT_MC_DATA_DIR:root,
    QFEXT_DB_FILE:path.join(root,'mesh-unavailable'),QFEXT_APPEALS_FILE:path.join(root,'appeals.json'),
    QFEXT_ASSISTANT_TOKEN_FILE:path.join(root,'absent-assistant.txt'),QFEXT_OWNER_TOKEN_FILE:path.join(root,'absent-owner.txt')};
  const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  const mod=require.resolve('../ext/server.js');
  delete require.cache[mod];
  try {return require(mod).createExtServer(undefined,nativeConfig);}
  finally {
    delete require.cache[mod];
    for(const [k,v] of Object.entries(previous)) if(v===undefined) delete process.env[k];else process.env[k]=v;
  }
}
async function fixture(t,{arm=true,plain=false,pro=false,mediaMode}={}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-native-gate-test-'));
  const state=path.join(root,'native-id'),repo=path.join(root,'qual'),replay=path.join(root,'replay');
  for(const d of [state,repo,replay]) fs.mkdirSync(d,{mode:0o700});
  fs.writeFileSync(path.join(repo,'state.json'),JSON.stringify({version:1,accounts:{},keys:{},keyStrHashes:{}}),{mode:0o600});
  const ledger=createLicenseCore({dir:repo,mirrorFile:path.join(root,'no-legacy-license-mirror'),clock:()=>Date.now()});
  const serviceTime=now();
  const roles=['registrar','authenticator','enrollment','consent','login','acl','head'];
  const keys=Object.fromEntries([...roles,'audience','untrusted'].map(role=>[role,generateKeyPairSync('ed25519')]));
  const keyByRole=Object.fromEntries(roles.map(r=>[r,keys[r].publicKey]));
  const signers=Object.fromEntries(['login','acl','head'].map(r=>[r,b=>sign(null,b,keys[r].privateKey)]));
  const pins={kind:'isolated',coordinator:'native-head',mapping:'native-login',login:'native-login',
    binding:'native-acl',revocation:'native-acl',license:'native-license'};
  const meta={kind:'isolated',sourceId:pins.license,revision:4,observedAtMs:serviceTime*1000,validUntilMs:(serviceTime+29)*1000};
  const softwareSessions=new Map(), current=new Map(), taken=[];
  let accounts,media=null,mediaDeviceKid;
  const readNativeSession=h=>{media?.nativeLoginSample();return current.get(h)??accounts?.readNativeSession(h)??null;};
  const dbAuthority=openLocalAuthority({deployment:DEPLOY,channel:'software',root:state,pins,keyByRole,signers,
    readSessionByHash:h=>softwareSessions.get(h)??accounts?.readSessionByHash(h),license:{ledger,readMetadata:()=>({...meta})}},{bootstrap:true});
  assert.ok(dbAuthority);
  function apply(action,claims,roles) {
    const event={schema:'qfr.authority-event.v1',deployment:DEPLOY,channel:'software',op_id:nonce(),
      at_unix:now(),action,...claims},serialized=canonical(event);
    const sig=signatures(keys,roles,r=>'qfr.authority-source/1\n'+DEPLOY+'\n'+r+'\n'+serialized);
    const got=dbAuthority.apply(Buffer.from(canonical({event,signatures:sig})));
    assert.equal(got.ok,true,action);
    return got.value;
  }
  const tls=isolatedTls(t,root);
  const dispatch={};
  const srv=plain?HTTP.createServer((req,res)=>dispatch.ext.emit('request',req,res)):
    HTTPS.createServer(tls,(req,res)=>dispatch.ext.emit('request',req,res));
  srv.listen(0,'127.0.0.1');await once(srv,'listening');
  const origin='https://127.0.0.1:'+srv.address().port;
  const hcfg={origin,issuer:ISSUER,deployment:DEPLOY,publicKey:keys.audience.publicKey};
  const guard=openNativeReplayGuard(replay,hcfg,{bootstrap:true});
  assert.ok(guard);
  let nextHook;
  const config={...hcfg,mode:'isolated',verifierConfig:dbAuthority.verifierConfig,
    replay:guard,readNativeSession,async fetchSelected(login,access,{signal}){
      assert.equal(login.account_id,access.account_id);assert.equal(login.login_id,access.login_id);
      assert.deepEqual(access.capabilities,['ViewDesktop']);
      taken.push(access.device_id);
      if(nextHook) {
        const fn=nextHook;nextHook=null;
        const override=await fn(signal,access);
        if(override!==undefined)return override;
      }
      return {id:access.device_id,name:'同名隔离设备',platform:'test-fixture',online:true,busy:false,capabilities:['ViewDesktop']};
    }};
  if(mediaMode) {
    const fixtureModule=require('./test-software-view.fixture.cjs');
    mediaDeviceKid=fixtureModule.DEVICE_KID;
    media=fixtureModule.softwareFixture(t,root,mediaMode,d=>apply('revoke',{
      account_id:d.account,device_id:d.device,expected_binding_revision:1,reason:'owner_request'
    },['enrollment']));
    config.softwareView=mediaMode==='reject-transport'?{openReadonly:()=>{throw Error('must not open');}}:media.softwareView;
  }
  dispatch.ext=extServer(root,repo,arm?config:undefined);
  t.after(()=>{srv.closeAllConnections();srv.close();guard.close();dbAuthority.close();fs.rmSync(root,{recursive:true,force:true});});
  function user(tag,app='android') {
    const principal=nonce(), session_hash=nonce(),label='same-display-label',exp=(now()+180)*1000;
    const subject='legacy-license-key-'+tag;
    ledger.registerSuccess(subject,'','',serviceTime*1000);
    ledger.activateKey(ledger.issueKey(subject,'d7','paid',serviceTime*1000),serviceTime*1000);
    if(pro) ledger.grantPro(subject,'pro7','paid',serviceTime*1000);
    ledger.save();
    const m=apply('map',{principal_sha256:principal,ledger_subject:subject,review_sha256:nonce(),
      origin:'verified_registration',expected_mapping_revision:0},['registrar']);
    softwareSessions.set(session_hash,{user:label,exp});
    const l=apply('login',{...m,principal_sha256:principal,session_hash,http_expires_at_ms:exp,
      subject_sha256:sha(label)},['authenticator']);
    const token_id=nonce(),device=tag+'-host',keyPair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const proof_key_sha256=sha(keyPair.publicKey.export({type:'spki',format:'der'}));
    current.set(session_hash,{token_id,subject:label,audience:AUD,application:app,channel:'software',expires_at_ms:exp,
      proof_key_sha256,account_id:m.account_id,...l});
    return {m,l,app,device,label,tag,exp,session_hash,token_id,keyPair};
  }
  function bind(s,device=s.device,c='pc',fingerprint=nonce()) {
    return apply('bind',{...s.m,login_id:s.l.login_id,device_id:device,device_class:c,
      key_fingerprint:fingerprint,expected_binding_revision:0,possession_sha256:nonce(),consent_sha256:nonce(),
      purpose:'qfcore_owner_view'},['enrollment','consent']);
  }
  function publish(s) {assert.ok(dbAuthority.publish(s.session_hash).ok);}
  // Fixture-only independently observed qualification; no ability to issue
  // or extend the original native login in the read-only publisher.
  function observeQualification(s) {
    const at=now()*1000;
    const subject='legacy-license-key-'+s.tag;
    assert.equal(softwareSessions.get(s.session_hash)?.exp,s.exp);
    assert.ok(s.exp>at);
    assert.ok(at>meta.observedAtMs);
    assert.equal(ledger.activeBansFor(subject,at).length,0);
    assert.ok(ledger.activeKeys(subject,at).some(k=>k.lifecycle==='activated'&&
      k.source==='paid'&&ledger.effectiveExpiry(k,at)>at+29_000));
    meta.observedAtMs=at;meta.validUntilMs=at+29_000;
    return at;
  }
  function revoke(s,device=s.device) {
    return apply('revoke',{account_id:s.m.account_id,device_id:device,expected_binding_revision:1,reason:'owner_request'},['enrollment']);
  }
  function logout(s) {
    return apply('logout',{account_id:s.m.account_id,login_id:s.l.login_id,reason:'user_logout'},['authenticator']);
  }
  function ticket(s,over={},key='audience') {
    const issued=now(), payload={schema:'qfr.native-session.v1',audience:AUD,issuer:ISSUER,deployment:DEPLOY,
      origin,channel:'software',purpose:'readonly',application:s.app,token_id:s.token_id,
      session_hash:s.session_hash,account_id:s.m.account_id,...s.l,issued_at_unix:issued,expires_at_unix:issued+20,
      proof_key:s.keyPair.publicKey.export({type:'spki',format:'der'}).toString('base64url'),...over};
    const serialized=Buffer.from(canonical(payload));
    const signature=sign(null,Buffer.concat([Buffer.from('qfr.native-session/1\n'),serialized]),keys[key].privateKey);
    return serialized.toString('base64url')+'.'+signature.toString('base64url');
  }
  function make(s,action,{token=ticket(s),proofSigner=s.keyPair.privateKey,body=canonical(action),
    sentNonce=nonce(),stamp=now(),headers={},method='POST',endpoint=PATH,proofBody=body}={}) {
    const signed=Buffer.from(['qfr.native-request/1',origin,PATH,'POST',sha(token),sha(proofBody),sentNonce,stamp,''].join('\n'));
    const proof=sign('sha256',signed,{key:proofSigner,dsaEncoding:'ieee-p1363'}).toString('base64url');
    const h={'content-type':'application/json','content-length':Buffer.byteLength(body),authorization:'QFRNative1 '+token,
      'x-qfr-native-proof':['v1',sentNonce,stamp,proof].join('.'),...headers};
    for(const [k,v] of Object.entries(h)) if(v===null) delete h[k];
    return {headers:h,body,method,endpoint,sentNonce};
  }
  function request(info,resp=true) {
    const native=plain?HTTP:HTTPS;
    const req=native.request({hostname:'127.0.0.1',port:srv.address().port,path:info.endpoint,method:info.method,
      headers:info.headers,ca:tls.cert,agent:false});
    const promise=new Promise((resolve,reject)=>{
      req.on('error',reject);
      if(resp) req.on('response',res=>{
        const chunks=[];
        res.on('error',reject);
        res.on('data',b=>chunks.push(b));
        res.on('end',()=>{
          const s=Buffer.concat(chunks).toString();
          try{resolve({status:res.statusCode,headers:res.headers,body:JSON.parse(s)});}catch(err){reject(err);}
        });
      });
    });
    promise.catch(()=>{});
    req.end(info.body);
    return {promise,req};
  }
  async function raw(info,stopFrame){
    const client=HTTPS.request({hostname:'127.0.0.1',port:srv.address().port,path:info.endpoint,
      method:info.method,headers:info.headers,ca:tls.cert,agent:false});
    const started=once(client,'response');
    client.end(info.body);
    const [response]=await started;
    const chunks=[];let count=0,localAbort=false,aborted=false;
    const type=response.headers['content-type'];
    try {
      for await(const b of response){
        chunks.push(b);count+=b.length;
        assert.ok(count<=3*(320*200*4+20));
        if(stopFrame&&type==='application/vnd.qfr.view-rgba.v1'&&count>=stopFrame*(320*200*4+20)){
          localAbort=true;response.destroy();break;
        }
      }
    }catch(e){if(e.code!=='ECONNRESET'&&e.code!=='ERR_STREAM_PREMATURE_CLOSE')throw e;aborted=true;}
    return {status:response.statusCode,headers:response.headers,type,bytes:Buffer.concat(chunks),aborted,localAbort};
  }
  const go=(s,a,opt)=>request(make(s,a,opt)).promise;
  return {go,request,make,user,publish,bind,logout,revoke,guard,hcfg,config,root,replay,current,keys,taken,ticket,dbAuthority,
    media,mediaDeviceKid,raw,observeQualification,
    mountAccounts(){
      const {openAccountRuntime}=require('../ext/account-runtime-v3.cjs');
      const runtime=openAccountRuntime({file:path.join(root,'accounts.db'),registerEntitlement:(user,ip,at)=>{
        ledger.registerSuccess(user,'',ip,at);
        ledger.activateKey(ledger.issueKey(user,'d7','paid',at),at);
        ledger.save();return true;
      }});
      t.after(()=>runtime.close());
      accounts=require('./native-accounts.cjs').createNativeAccounts({
        native:config,gateway:'native-test',assetSha256:nonce(),authority:dbAuthority,
        authenticate:runtime.authenticate,isActive:runtime.isActive,signingKey:keys.audience.privateKey,
        signRegistration:b=>sign(null,b,keys.registrar.privateKey),
        signLogin:b=>sign(null,b,keys.authenticator.privateKey)
      });
      const old=dispatch.ext;
      dispatch.ext={emit(event,req,res){
        if(req.url.startsWith('/license/api/qfcore/account/v1/'))return accounts.handle(req,res);
        return old.emit(event,req,res);
      }};
      return accounts.pair;
    },
    mountForGuard(g){dispatch.ext=extServer(root,repo,{...config,replay:g});},onFetch(fn){nextHook=fn;}};
}
function boundedReply(r) {
  assert.ok(r.headers['cache-control']?.includes('no-store'));
  assert.equal(r.headers['set-cookie'],undefined);
  assert.equal(r.headers['access-control-allow-origin'],undefined);
  assert.equal(r.headers.location,undefined);
}

test('exact composition endpoint is mounted only explicitly; default and old browser paths stay separate',async t=>{
  const f=await fixture(t,{arm:false});
  const u=f.user('a');f.publish(u);
  assert.equal(NATIVE_PATH,PATH);
  const defaultRoute=await f.go(u,{action:'identify'});
  assert.equal(defaultRoute.status,503);boundedReply(defaultRoute);
  const wrong=await f.go(u,{action:'identify'},{endpoint:PATH+'/unknown'});
  assert.equal(wrong.status,404);
  assert.ok(createProductNativeGateway(f.config));
  assert.equal(createProductNativeGateway({...f.config,mode:'production'}),null);
  assert.equal(createProductNativeGateway({...f.config,readNativeSession:undefined}),null);
  assert.equal(createProductNativeGateway({...f.config,publicKey:f.keys.login.publicKey}),null);
  assert.equal(createProductNativeGateway({...f.config,
    verifierConfig:{...f.config.verifierConfig,channel:'web'}}),null);
  assert.equal(createProductNativeGateway({...f.config,fetchSelected:undefined}),null);
});
test('native TLS verifies current software login, directory ACL and exact revalidation without opening the Web worker',async t=>{
  const f=await fixture(t);
  const a=f.user('a'),b=f.user('b','ios');
  f.bind(a);f.bind(b);f.publish(a);f.publish(b);
  const req=f.make(a,{action:'identify'});
  const identity=await f.request(req).promise;
  assert.equal(identity.status,200);boundedReply(identity);
  assert.equal(identity.body.request_nonce,req.sentNonce);
  assert.deepEqual(identity.body.login,{account_id:a.m.account_id,login_id:a.l.login_id,
    login_generation:a.l.login_generation,expires_at_ms:identity.body.login.expires_at_ms});
  assert.ok(identity.body.login.expires_at_ms<=a.exp);
  assert.equal(identity.body.view_available,false);
  const page=await f.go(a,{action:'directory'});
  assert.equal(page.status,200); assert.equal(page.body.schema,SCHEMA);assert.equal(page.body.audience,AUD);
  assert.deepEqual(page.body.devices.map(d=>d.id),[a.device]);
  assert.equal(page.body.devices[0].binding_revision,1);
  assert.equal(page.body.devices[0].name,'同名隔离设备');
  assert.equal(page.body.nextAfter,null);
  const own=await f.go(a,{action:'revalidate',deviceId:a.device});
  assert.equal(own.status,200);assert.equal(own.body.device.id,a.device);
  assert.equal(own.body.device.access_revision,page.body.devices[0].access_revision);
  assert.equal((await f.go(a,{action:'revalidate',deviceId:b.device})).status,403);
  assert.equal((await f.go(a,{action:'view',deviceId:b.device})).status,403);
  const stopped=await f.go(a,{action:'view',deviceId:a.device});
  assert.equal(stopped.status,503);assert.equal(stopped.body.code,'NATIVE_VIEW_UNAVAILABLE');
  assert.notEqual(stopped.headers['content-type'],'application/vnd.qfr.view-rgba.v1');
  assert.deepEqual(f.taken,[a.device]);
  const bpage=await f.go(b,{action:'directory'});
  assert.deepEqual(bpage.body.devices.map(d=>d.id),[b.device]);
});
test('cookie, CORS, HTTP, proof-only recovery, wrong roles, tamper and expired credentials never grant',async t=>{
  const f=await fixture(t); const a=f.user('a');f.bind(a);f.publish(a);
  for(const headers of [{cookie:'qfr_ext='+nonce()},{origin:f.config.origin},{'sec-fetch-site':'same-origin'},
    {referer:f.config.origin},{'x-forwarded-proto':'https'},{'x-qfr-view-continuity':nonce()},
    {'x-qfr-view-page':nonce()},{authorization:null},{'x-qfr-native-proof':null}]) {
    const r=await f.go(a,{action:'directory'},{headers});assert.ok([401,403].includes(r.status),JSON.stringify(headers));
    boundedReply(r);
  }
  for(const over of [{audience:'qfr.browser.v1'},{channel:'web'},{origin:'https://other.invalid'},
    {token_id:nonce()},{account_id:'wrong-id'},{login_generation:a.l.login_generation+1},
    {proof_key:'broken'},{purpose:'remote-input'},{application:'browser'},{application:'windows'},
    {issued_at_unix:now()-10,expires_at_unix:now()-1},{expires_at_unix:now()+121},
  ]) {
    assert.equal((await f.go(a,{action:'directory'},{token:f.ticket(a,over)})).status,401);
  }
  // Keep the timing case separate. A one-second lead can elapse while the
  // local HTTPS request is in flight, so capture and check the premise.
  const before=now(), notBefore=before+10;
  const verdict=await f.go(a,{action:'directory'},{token:f.ticket(a,{expires_at_unix:before+20,issued_at_unix:notBefore})});
  assert.ok(now()<notBefore,'fixture budget elapsed; not a valid future-issuance observation');
  assert.equal(verdict.status,401,'credential outside its validity window must be denied');
  assert.equal((await f.go(a,{action:'directory'},{token:f.ticket(a,{},'untrusted')})).status,401);
  assert.equal((await f.go(a,{action:'directory'},{proofSigner:generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey})).status,401);
  assert.equal((await f.go(a,{action:'directory'},{stamp:now()-9})).status,401);
  assert.equal((await f.go(a,{action:'directory'},{body:'{"action":"identify"}',proofBody:'{"action":"directory"}'})).status,401);
  for (const bad of ['{"action":"view","action":"directory"}','{"action":"directory","account_id":"a"}',
    '{"action":"control","deviceId":"a-host"}','{"action":"view","deviceId":"a-host","url":"https://outside.invalid"}']) {
    assert.equal((await f.go(a,{action:'directory'},{body:bad})).status,400);
  }
  assert.equal((await f.go(a,{action:'directory'},{endpoint:PATH+'?deviceId=x'})).status,400);
  assert.equal((await f.go(a,{action:'directory'},{method:'OPTIONS'})).status,400);
  assert.equal((await f.go(a,{action:'directory'},{endpoint:'/license/api/qfcore/directory'})).status,503);
  assert.equal(f.taken.length,0);
  const unencrypted=await fixture(t,{plain:true});
  const n=unencrypted.user('a');unencrypted.publish(n);
  assert.equal((await unencrypted.go(n,{action:'identify'})).status,403);
});
test('request nonce is durable across gateway restarts; credential may be used only with another live proof',async t=>{
  const f=await fixture(t);const a=f.user('a');f.publish(a);
  const original=f.make(a,{action:'identify'});
  assert.equal((await f.request(original).promise).status,200);
  assert.equal((await f.request(original).promise).status,401);
  f.guard.close();
  const second=openNativeReplayGuard(f.replay,f.hcfg);
  assert.ok(second);t.after(()=>second.close());
  f.mountForGuard(second);
  assert.equal((await f.request(original).promise).status,401);
  assert.equal((await f.go(a,{action:'identify'})).status,200);
  assert.equal(openNativeReplayGuard(f.replay,{...f.hcfg,deployment:'different-native-site'}),null);
  assert.equal(openNativeReplayGuard(f.replay,f.hcfg,{bootstrap:true}),null);
});
test('real revoke during registry lookup never yields a stale authorized row; republish makes directory empty',async t=>{
  const f=await fixture(t);const a=f.user('a');f.bind(a);f.publish(a);
  const enter=defer(),release=defer();
  f.onFetch(()=>{enter.resolve();return release.promise;});
  const req=f.go(a,{action:'directory'});
  await enter.promise;
  const change=f.revoke(a);assert.equal(change.state,'policy_applied_deny');
  assert.equal(f.dbAuthority.readRevocations(a.m.account_id,0).length,1);
  release.resolve();
  const result=await req;
  assert.ok([401,403].includes(result.status));
  assert.equal(JSON.stringify(result.body).includes(a.device),false);
  f.publish(a);
  assert.deepEqual((await f.go(a,{action:'directory'})).body.devices,[]);
  assert.equal((await f.go(a,{action:'view',deviceId:a.device})).status,403);
});
test('signed-out login and replaced authoritative native ticket deny despite still-valid ticket signature',async t=>{
  const f=await fixture(t);const a=f.user('a'),b=f.user('b');f.bind(a);f.publish(a);f.publish(b);
  const signed=f.ticket(a);
  assert.equal((await f.go(a,{action:'directory'},{token:signed})).status,200);
  const cp=f.current.get(a.session_hash);
  f.current.set(a.session_hash,{...cp,token_id:nonce()});
  assert.equal((await f.go(a,{action:'directory'},{token:signed})).status,401);
  f.current.set(a.session_hash,cp);
  f.logout(a);
  assert.equal((await f.go(a,{action:'identify'},{token:signed})).status,401);
  f.publish(b);
  assert.equal((await f.go(b,{action:'identify'})).status,200);
});
test('client cancellation reaches real HTTP handler and stops the outstanding scoped lookup',async t=>{
  const f=await fixture(t);const a=f.user('a');f.bind(a);f.publish(a);
  const enter=defer(),aborted=defer();
  f.onFetch(signal=>new Promise((_,rej)=>{
    enter.resolve();
    signal.addEventListener('abort',()=>{aborted.resolve();rej(Error('isolated canceled'))},{once:true});
  }));
  const req=f.request(f.make(a,{action:'directory'}));
  const time=AbortSignal.timeout(5000);
  function watch(v) { return Promise.race([v,new Promise((_,rej)=>time.addEventListener('abort',()=>rej(Error('timeout')),{once:true}))]); }
  await watch(enter.promise);
  req.req.destroy();
  await watch(aborted.promise);
  await assert.rejects(req.promise);
  assert.equal((await f.go(a,{action:'directory'})).status,200);
});
test('authoritative Pro page stays sorted and scoped; a binding-only caller cannot request a new lease',async t=>{
  const f=await fixture(t,{pro:true});const a=f.user('a','ipados');
  for(let i=0;i<34;i++) f.bind(a,'id-'+String(i).padStart(2,'0'));
  f.publish(a);
  const d1=await f.go(a,{action:'directory'});
  assert.equal(d1.status,200);assert.equal(d1.body.devices.length,32);assert.equal(d1.body.nextAfter,'id-31');
  const d2=await f.go(a,{action:'directory',after:d1.body.nextAfter});
  assert.equal(d2.status,200);assert.deepEqual(d2.body.devices.map(d=>d.id),['id-32','id-33']);
  assert.equal(d2.body.nextAfter,null);
  assert.equal((await f.go(a,{action:'view',deviceId:'id-33'},{headers:{authorization:null}})).status,401);
});

test('an intentionally trusted test issuer cannot replace the App key pinned by the independent login source',async t=>{
  const f=await fixture(t);const a=f.user('a');f.bind(a);f.publish(a);
  const other=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const signed=f.ticket(a,{proof_key:other.publicKey.export({type:'spki',format:'der'}).toString('base64url')});
  const r=await f.go(a,{action:'directory'},{token:signed,proofSigner:other.privateKey});
  assert.equal(r.status,401);
  assert.equal(f.taken.length,0);
  assert.equal((await f.go(a,{action:'directory'})).status,200);
});
test('registry projection refuses a different device, broader capability or shape even with valid ACL and login',async t=>{
  const f=await fixture(t);const a=f.user('a');f.bind(a);f.publish(a);
  for(const x of [{id:'different'},{capabilities:['ViewDesktop','InputKeyboard']},{diagnostics:'private-data'},
    {name:'wrong\nprivate-data'}, {online:1}]) {
    f.onFetch((signal,access)=>({id:access.device_id,name:'normal isolated label',platform:'unit',
      online:true,busy:false,capabilities:['ViewDesktop'],...x}));
    const r=await f.go(a,{action:'directory'});
    assert.equal(r.status,503);
    assert.equal(JSON.stringify(r.body).includes('private-data'),false);
    assert.equal(JSON.stringify(r.body).includes(a.device),false);
  }
  assert.equal((await f.go(a,{action:'directory'})).status,200);
});
test('another independently approved client application cannot use a grant attached to the original app key',async t=>{
  const f=await fixture(t);const a=f.user('a','android');f.bind(a);f.publish(a);
  const b=f.user('b','ios');f.publish(b);
  const wrong=f.ticket(a,{application:b.app});
  assert.equal((await f.go(a,{action:'directory'},{token:wrong})).status,401);
  assert.equal((await f.go(a,{action:'directory'})).status,200);
  assert.deepEqual((await f.go(b,{action:'directory'})).body.devices,[]);
});

test('signed native lease expiring during lookup cannot disclose a prior healthy device',async t=>{
  const f=await fixture(t);const a=f.user('a');f.bind(a);f.publish(a);
  const enter=defer(),release=defer(),until=now()+3;
  f.onFetch(()=>{enter.resolve();return release.promise;});
  const pending=f.go(a,{action:'directory'},{token:f.ticket(a,{expires_at_unix:until})});
  await Promise.race([enter.promise,pending.then(()=>{throw Error('did not reach actual lookup');})]);
  await new Promise(done=>setTimeout(done,Math.max(1,until*1000-Date.now()+25)));
  release.resolve();
  const r=await pending;
  assert.equal(r.status,401);
  assert.deepEqual(r.body,{ok:false,code:'NATIVE_AUTH_REQUIRED'});
  assert.equal((await f.go(a,{action:'directory'})).status,200);
});

const SOFT_CASE={skip:!process.env.QFR_SOFTWARE_MEDIA_TEST_WORKER,timeout:15000};
function raster(bytes) {
  let at=0;const frames=[];
  while(at<bytes.length){
    assert.ok(at+20<=bytes.length && bytes.subarray(at,at+4).toString()==='QFV1');
    const seq=Number(bytes.readBigUInt64BE(at+4)),width=bytes.readUInt32BE(at+12),height=bytes.readUInt32BE(at+16);
    assert.deepEqual([width,height],[320,200]);
    const end=at+20+width*height*4;
    assert.ok(end<=bytes.length);
    const rgba=bytes.subarray(at+20,end);
    assert.ok(rgba.some((n,i)=>i%4!==3&&n!==0),'native raster is visually nonblank');
    assert.ok(rgba.every((n,i)=>i%4!==3||n===255));
    frames.push(seq);at=end;
  }
  return frames;
}
async function openMedia(t,mode,app='windows',body={action:'view',deviceId:'device-a'},captureStop=0) {
  const f=await fixture(t,{mediaMode:mode});
  const a=f.user('view',app);f.bind(a,'device-a','pc',f.mediaDeviceKid);f.publish(a);
  const info=f.make(a,body);
  const reply=await f.raw(info,captureStop);
  assert.ok(reply.headers['cache-control']?.includes('no-store'));
  assert.equal(reply.headers['set-cookie'],undefined);
  assert.equal(reply.headers['x-qfr-view-continuity'],undefined);
  assert.equal(reply.headers.authorization,undefined);
  if(reply.type==='application/vnd.qfr.view-rgba.v1'){
    for(const credential of [info.headers.authorization.split(' ')[1],a.token_id,a.m.account_id,a.l.login_id]) {
      assert.equal(reply.bytes.includes(credential),false);
    }
  }
  return {f,a,reply};
}
test('isolated native software HTTPS consumes the two actual QFCT Software rasters; abort clears the real native session',SOFT_CASE,async t=>{
  const {f,reply}=await openMedia(t,'play','windows',undefined,2);
  assert.equal(reply.status,200);
  assert.equal(reply.type,'application/vnd.qfr.view-rgba.v1');
  assert.equal(reply.localAbort,true);
  assert.equal(f.media.state.issued,1);
  const seq=raster(reply.bytes);
  assert.equal(seq.length,2);assert.ok(seq[1]>seq[0]);
  const real=await f.media.cleanup();
  assert.ok(real.matched>0&&real.checks>=real.matched);
});
test('native current SQLite revoke after native first raster and before first HTTP pixel suppresses every frame',SOFT_CASE,async t=>{
  const {f,a,reply}=await openMedia(t,'withdraw-first','android');
  assert.ok([401,403,503].includes(reply.status));
  assert.notEqual(reply.type,'application/vnd.qfr.view-rgba.v1');
  assert.equal(reply.bytes.includes('QFV1'),false);
  assert.equal(reply.bytes.includes(a.m.account_id),false);
  assert.equal(f.media.state.withdrawnAt,1);
  assert.ok(f.media.decodeCount()>=1);
  assert.equal(f.dbAuthority.readRevocations(a.m.account_id,0).length,1);
  assert.ok((await f.media.cleanup()).matched>0);
});
test('native current SQLite revoke after a second complete QFCT Software raster drops that raster and stops HTTP',SOFT_CASE,async t=>{
  const {f,a,reply}=await openMedia(t,'withdraw-second','ios');
  assert.equal(reply.status,200);
  assert.equal(reply.type,'application/vnd.qfr.view-rgba.v1');
  assert.equal(reply.aborted,true);
  const sent=raster(reply.bytes);assert.equal(sent.length,1);
  assert.ok(f.media.decodeCount()>=2);
  assert.equal(f.media.state.withdrawnAt,2);
  assert.equal(f.dbAuthority.readRevocations(a.m.account_id,0).length,1);
  assert.ok((await f.media.cleanup()).matched>0);
});
test('Software media treats a browser-domain internal bearer as unavailable even though actual native gateway auth passed',SOFT_CASE,async t=>{
  const {f,reply}=await openMedia(t,'web-token','ipados');
  assert.equal(reply.status,503);assert.equal(reply.bytes.includes('QFV1'),false);
  assert.equal(f.media.state.issued,1);
  assert.equal(f.media.decodeCount(),0);
});
test('Software Core itself denies a wrong token pin and denies a differently revised independent grant',SOFT_CASE,async t=>{
  for(const scene of ['wrong-key','wrong-scope']){
    const {f,reply}=await openMedia(t,scene);
    assert.equal(reply.status,503);assert.equal(reply.bytes.includes('QFV1'),false);
    const progress=await f.media.cleanup();
    assert.equal(f.media.decodeCount(),0);
    if(scene==='wrong-key')assert.equal(progress.checks,0);
    else assert.ok(progress.matched>0);
  }
});
test('valid native identity and a lookalike Software transport do not open pixels',SOFT_CASE,async t=>{
  const {f,reply}=await openMedia(t,'reject-transport');
  assert.equal(reply.status,503);
  assert.equal(reply.bytes.includes('QFV1'),false);
  assert.equal(f.media.state.issued,0);
});

for(const application of ['android','windows']){
test('isolated '+application+' registration, issuer, key-bound directory, owner-only enrollment and fresh login',async t=>{
  const f=await fixture(t);
  const pair=f.mountAccounts();
  const keyPair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const proofKey=keyPair.publicKey.export({format:'der',type:'spki'}).toString('base64url');
  const root='/license/api/qfcore/account/v1/';
  const marker=await f.request({method:'GET',endpoint:root+'marker'}).promise;
  assert.equal(sha(canonical(marker.body)),pair.markerSha256);
  async function exchange(action,over={}){
    const n=nonce();
    const proof=sign('sha256',Buffer.from(['qfr.'+application+'-login/1',action,n,proofKey,''].join('\n')),keyPair.privateKey);
    const body=JSON.stringify({account:'example1',password:'synthetic-password',nonce:n,proofKey,
      proof:proof.toString('base64url'),...over});
    return f.request({method:'POST',endpoint:root+(application==='windows'?'windows/':'')+action,body,
      headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)}}).promise;
  }
  assert.equal((await exchange('register',{device_id:'other'})).status,403);
  const first=await exchange('register');
  assert.equal(first.status,200);
  const token=first.body.ticket;
  assert.equal(JSON.parse(Buffer.from(token.split('.')[0],'base64url')).application,application);
  const {account_id,login_id}=JSON.parse(Buffer.from(token.split('.')[0],'base64url'));
  const s={keyPair,m:{account_id,mapping_revision:1},l:{login_id}};
  const page=await f.go(s,{action:'directory'},{token});
  assert.equal(page.status,200);
  assert.deepEqual(page.body.devices,[]);
  f.bind(s,'personal-pc');
  assert.equal((await exchange('login',{password:'wrong-pass'})).status,403);
  const login=await exchange('login');
  assert.equal(login.status,200);
  const result=await f.go(s,{action:'directory'},{token:login.body.ticket});
  assert.equal(result.status,200);
  assert.deepEqual(result.body.devices.map(d=>d.id),['personal-pc']);
});
}
