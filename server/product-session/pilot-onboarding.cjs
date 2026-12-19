'use strict';

// Operator-assembled isolated pilot only. No listener, HTTP endpoint,
// external service calls, credential intake, generic signer or legacy import.
const {KeyObject,randomBytes,verify}=require('node:crypto');
const {sha,requireTrue,checkHash,checkId,positive,fields,canon,sync,now,makeWire}=require('./local-authority-wire.cjs');
const {openLocalAuthority}=require('./local-authority.cjs');
const {createSignedAuthorityPorts}=require('./signed-authority-ports.cjs');
const {checkPossession}=require('./pilot-possession.cjs');

const reject=Object.freeze({ok:false,code:'PILOT_REJECTED'});
const protect=(fn,fallback=reject)=>{try{return fn();}catch{return fallback;}};
const keyPin=k=>{
  requireTrue(k instanceof KeyObject&&k.type==='public'&&k.asymmetricKeyType==='ed25519');
  return sha(k.export({type:'spki',format:'der'}));
};
const digestBuffers=(v,n)=>{
  requireTrue(Buffer.isBuffer(v)&&v.length>0&&v.length<=n);
  return Buffer.from(v);
};
const signInFields=['schema','issuer','deployment','channel','session_hash','subject_id','label_sha256','http_expires_at_ms',
  'challenge','status','authenticated_at_unix','observed_at_unix','valid_until_unix'];
const ownerScopeFields=['account_id','login_id','login_generation','mapping_revision','device_id','key_fingerprint',
  'expected_binding_revision','acl_revision','preflight_sha256'];
const ownerFields=['schema','issuer','deployment','channel',...ownerScopeFields,'surface','decision',
  'observed_at_unix','valid_until_unix'];

function checkFrame(bytes,domain,key,bodyFields,seconds){
  const next=digestBuffers(bytes,8192);
  const obj=fields(JSON.parse(next.toString('utf8')),['body','signature']);
  const b=fields(obj.body,bodyFields);
  requireTrue(next.equals(Buffer.from(canon(obj)))&&typeof obj.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(obj.signature));
  const sig=Buffer.from(obj.signature,'base64url');
  requireTrue(sig.length===64&&sig.toString('base64url')===obj.signature&&verify(null,Buffer.from(domain+'\n'+canon(b)),key,sig));
  positive(b.observed_at_unix);positive(b.valid_until_unix);
  const time=now();
  requireTrue(b.observed_at_unix<=time&&time<b.valid_until_unix&&b.valid_until_unix-b.observed_at_unix<=seconds);
  return b;
}

// This verifier is a private ingress for a separately operated sign-in source.
// It neither issues proof nor derives authorization from account labels.
function createLoginAttestationVerifier({issuer,deployment,channel,key,readSession,readCurrent,format='product'}={}){
  return protect(()=>{
    checkId(issuer);checkId(deployment);keyPin(key);
    requireTrue(['web','software'].includes(channel)&&['product','pilot'].includes(format)&&
      (format!=='pilot'||channel==='software')&&typeof readSession==='function'&&typeof readCurrent==='function');
    const domain='qfr.'+format+'-signin';
    return (h,first=false)=>protect(()=>{
      checkHash(h);requireTrue(typeof first==='boolean');
      const challenge=randomBytes(32).toString('hex');
      const fact=checkFrame(sync(readCurrent(Object.freeze({session_hash:h,challenge}))),domain+'/1',key,signInFields,10);
      positive(fact.authenticated_at_unix);positive(fact.http_expires_at_ms);
      checkHash(fact.subject_id);checkHash(fact.label_sha256);
      const principal=sha('qfr.'+format+'-subject/1\n'+issuer+'\n'+fact.subject_id);
      const s=sync(readSession(h));
      const time=now();
      requireTrue(fact.schema===domain+'.v1'&&fact.issuer===issuer&&fact.deployment===deployment&&
        fact.channel===channel&&fact.session_hash===h&&fact.challenge===challenge&&fact.status==='active'&&
        fact.authenticated_at_unix<=fact.observed_at_unix&&
        (!first||(time>=fact.authenticated_at_unix&&time-fact.authenticated_at_unix<60))&&
        s&&typeof s.user==='string'&&s.user.length>0&&s.user.length<=128&&sha(s.user)===fact.label_sha256&&
        s.exp===fact.http_expires_at_ms&&Math.floor(s.exp/1000)>time&&fact.valid_until_unix>time);
      return Object.freeze({user:s.user,exp:s.exp,principal});
    },null);
  },null);
}

function openPilotOnboarding(config,{bootstrap=false}={}){
  let authority;
  try{
    const input=fields(config,['authority','pilot','signIn','ownerConfirmation']);
    const aCfg={...input.authority,keyByRole:Object.freeze({...input.authority.keyByRole})};
    const wire=makeWire(aCfg);
    requireTrue(wire.channel==='software'&&typeof aCfg.readSessionByHash==='function');
    const pilot=Object.freeze({...fields(input.pilot,['mode','approval_sha256','principal_sha256','ledger_subject',
      'device_id','device_class','key_fingerprint','expires_at_unix'])});
    const signIn=Object.freeze({...fields(input.signIn,['issuer','key','readCurrent'])});
    const owner=Object.freeze({...fields(input.ownerConfirmation,['issuer','key'])});
    checkId(signIn.issuer);checkId(owner.issuer);
    requireTrue(signIn.issuer!==owner.issuer&&typeof signIn.readCurrent==='function');
    const signerPins=Object.values(aCfg.keyByRole).map(keyPin);
    const providerPin=keyPin(signIn.key),ownerPin=keyPin(owner.key);
    requireTrue(new Set([...signerPins,providerPin,ownerPin]).size===9);
    checkId(pilot.ledger_subject);checkId(pilot.device_id);
    for(const h of [pilot.approval_sha256,pilot.principal_sha256,pilot.key_fingerprint])checkHash(h);
    requireTrue(new Set([pilot.approval_sha256,pilot.principal_sha256,pilot.key_fingerprint]).size===3);
    requireTrue(pilot.mode==='isolated_single_device'&&['pc','mobile'].includes(pilot.device_class));
    positive(pilot.expires_at_unix);
    requireTrue(pilot.expires_at_unix<=now()+900 && (!bootstrap||pilot.expires_at_unix>now()));
    const fence=sha(canon({pilot,provider_pin:providerPin,provider:signIn.issuer,owner_pin:ownerPin,owner:owner.issuer}));
    const active=()=>requireTrue(now()<pilot.expires_at_unix);
    const verifiedLogin=createLoginAttestationVerifier({...signIn,deployment:aCfg.deployment,channel:wire.channel,
      readSession:aCfg.readSessionByHash,format:'pilot'});
    requireTrue(verifiedLogin);
    function current(h,first=false){
      active();
      const fact=verifiedLogin(h,first);
      requireTrue(fact&&fact.principal===pilot.principal_sha256);
      active();
      return {user:fact.user,exp:fact.exp};
    }
    authority=openLocalAuthority({...aCfg,readSessionByHash:h=>protect(()=>current(h),null)},{bootstrap,storeFence:fence});
    requireTrue(authority);
    const ports=createSignedAuthorityPorts(authority.verifierConfig)?.ports;
    requireTrue(ports);
    function event(data,action){
      const bytes=digestBuffers(data,8192);
      const {e}=wire.decode(bytes);
      requireTrue(e.action===action);
      return {e,bytes};
    }
    const applied=(bytes,approval=null)=>{
      const ack=authority.apply(bytes,approval);
      requireTrue(ack.ok);
      return ack;
    };
    const published=(h,fn)=>{
      const ack=fn(h);
      requireTrue(ack.ok);
      return ack;
    };
    function approveAccount(h,data){return protect(()=>{
      const {e,bytes}=event(data,'map');
      current(h,true);
      requireTrue(e.principal_sha256===pilot.principal_sha256&&e.ledger_subject===pilot.ledger_subject&&
        e.review_sha256===pilot.approval_sha256&&e.expected_mapping_revision===0);
      return applied(bytes);
    });}
    function recordLogin(data){return protect(()=>{
      const bytes=digestBuffers(data,8192);
      const {e}=wire.decode(bytes);
      requireTrue(e.action==='verified_login'||e.action==='login');
      const ref=current(e.session_hash,true);
      requireTrue(e.principal_sha256===pilot.principal_sha256&&e.mapping_revision===1&&
        e.subject_sha256===sha(ref.user)&&e.http_expires_at_ms===ref.exp);
      return applied(bytes);
    });}
    function checkedDevice(h,r){
      const {e,bytes}=event(r.envelope,'bind');
      requireTrue(e.device_id===pilot.device_id&&e.device_class===pilot.device_class&&e.key_fingerprint===pilot.key_fingerprint&&
        e.mapping_revision===1&&e.expected_binding_revision===0&&e.purpose==='qfcore_owner_view');
      const proof=digestBuffers(r.possession,8192), consent=digestBuffers(r.consent,4096);
      const hash=checkPossession(e,proof,consent,aCfg.keyByRole);
      const ref=current(h);
      published(h,authority.refresh);
      const login=ports.resolveVerifiedLogin({sessionHash:h,subject:ref.user,expiresAtMs:ref.exp},now());
      requireTrue(login&&login.account_id===e.account_id&&login.login_id===e.login_id);
      const acl=ports.readBindingPage(login.loginHandle,null,32);
      requireTrue(acl && acl.account_id===e.account_id && acl.login_id===e.login_id && acl.login_generation===login.login_generation);
      active();
      const scope=Object.freeze({
        account_id:e.account_id,login_id:e.login_id,login_generation:login.login_generation,mapping_revision:e.mapping_revision,
        device_id:e.device_id,key_fingerprint:e.key_fingerprint,expected_binding_revision:e.expected_binding_revision,
        acl_revision:acl.revision,preflight_sha256:hash
      });
      return {e,bytes,scope};
    }
    // Private app-assembly input for a trusted host prompt. No HTTP route,
    // no signer, and returned fields alone never authorize anything.
    function reviewDevice(h,records){return protect(()=>{
      const {scope}=checkedDevice(h,fields(records,['envelope','possession','consent']));
      return {ok:true,scope};
    });}
    function bindDevice(h,records){return protect(()=>{
      const r=fields(records,['envelope','possession','consent','owner']);
      const {e,bytes,scope}=checkedDevice(h,r);
      const ownerFrame=digestBuffers(r.owner,8192);
      const o=checkFrame(ownerFrame,'qfr.pilot-owner-confirm/2',owner.key,ownerFields,15);
      requireTrue(o.schema==='qfr.pilot-owner-confirm.v2'&&o.issuer===owner.issuer&&o.deployment===aCfg.deployment&&
        o.channel==='software'&&ownerScopeFields.every(k=>o[k]===scope[k])&&o.surface==='host_native_interactive'&&
        o.decision==='allow_view_only'&&o.observed_at_unix>=e.at_unix&&o.valid_until_unix>now());
      active();
      const digest=sha(ownerFrame);
      const ack=applied(bytes,{sha256:digest,valid_until_unix:Math.min(o.valid_until_unix,pilot.expires_at_unix),
        login_generation:scope.login_generation,acl_revision:scope.acl_revision});
      requireTrue(!ack.replayed);
      return {...ack,owner_confirmation_sha256:digest};
    });}
    // Only original signed deny actions are possible, even after the pilot
    // deadline. No reset or rebind is available through this boundary.
    function revoke(data){return protect(()=>{
      const {e,bytes}=event(data,'revoke');
      requireTrue(e.device_id===pilot.device_id&&e.expected_binding_revision===1);
      return applied(bytes);
    });}
    function logout(data){return protect(()=>applied(event(data,'logout').bytes));}
    return Object.freeze({approveAccount,recordLogin,reviewDevice,bindDevice,revoke,logout,
      publish:h=>protect(()=>published(h,authority.publish)),refresh:h=>protect(()=>published(h,authority.refresh)),
      verifierConfig:authority.verifierConfig,readRevocations:authority.readRevocations,close:authority.close});
  }catch{authority?.close();return null;}
}
// Private isolated Web sign-in intake. Trust the existing authenticated session
// and a different, pinned login producer jointly. There is no raw password,
// account auto-mapping, device enrollment, legacy login, or public route here.
function openVerifiedWebLoginAuthority(config,{bootstrap=false}={}) {
  let authority;
  try {
    const input=fields(config,['authority','signIn','approvalSha256']);
    checkHash(input.approvalSha256);
    const cfg={...input.authority,keyByRole:Object.freeze({...input.authority.keyByRole})};
    const wire=makeWire(cfg);
    const source=fields(input.signIn,['issuer','key','readCurrent']);
    const pin=keyPin(source.key);
    requireTrue(wire.channel==='web'&&Object.values(cfg.keyByRole).every(k=>keyPin(k)!==pin));
    const check=createLoginAttestationVerifier({issuer:source.issuer,deployment:cfg.deployment,
      channel:'web',key:source.key,readSession:cfg.readSessionByHash,readCurrent:source.readCurrent});
    requireTrue(check);
    const storeFence=sha(canon({lane:'verified-web-login',approval:input.approvalSha256,
      issuer:source.issuer,public_key_sha256:pin}));
    authority=openLocalAuthority({...cfg,readSessionByHash:h=>check(h)},{bootstrap,storeFence});
    requireTrue(authority);
    function apply(data) {
      return protect(()=>{
        const bytes=digestBuffers(data,8192), {e}=wire.decode(bytes);
        if(e.action==='verified_login') {
          const current=check(e.session_hash,true);
          requireTrue(current&&e.principal_sha256===current.principal&&
            e.subject_sha256===sha(current.user)&&e.http_expires_at_ms===current.exp);
        } else {
          requireTrue(['map','logout','retire'].includes(e.action));
        }
        const result=authority.apply(bytes);
        requireTrue(result.ok);
        return result;
      });
    }
    return Object.freeze({apply,publish:authority.publish,refresh:authority.refresh,
      verifierConfig:authority.verifierConfig,close:authority.close});
  } catch {authority?.close();return null;}
}

module.exports={openPilotOnboarding,createLoginAttestationVerifier,openVerifiedWebLoginAuthority};
