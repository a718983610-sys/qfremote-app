'use strict';

// Read-only consumer; no signer, public endpoint, mutable auth data, new
// login, storage bootstrap, legacy identity fallback, or network side effect.
const fs = require('node:fs');
const path = require('node:path');
const {createHash,createPublicKey,randomBytes,verify,KeyObject}=require('node:crypto');
const {readLicenseSnapshot}=require('./license-snapshot.cjs');
const MAX_FRAME=32*1024;
const PAGE_SIZE=32;
const WINDOW_S=20;
const NAMES=['coordinator','mapping','login','binding','revocation','license'];
const IDENT=['account_id','login_id','login_generation','mapping_revision'];
const COMMITS=['acl_revision','license_revision','revocation_sequence'];
const MINTED=['observed_at_unix','valid_until_unix'];
const COMMON=['schema','issuer','deployment','channel','session_hash'];
const ID=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/;
const HASH=/^[a-f0-9]{64}$/;
const okId=s=>typeof s==='string'&&ID.test(s)&&s!=='constructor';
const okHash=s=>typeof s==='string'&&HASH.test(s);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const okClock=n=>positive(n)&&Number.isSafeInteger(n*1000);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const equiv=(a,b,keys)=>keys.every(k=>a[k]===b[k]);
const refuse=()=>{throw Error('AUTHORITY_UNAVAILABLE');};
const bounded=fn=>{try{return fn();}catch{return null;}};
function synchronous(value) {
  if(value&&typeof value.then==='function'){
    Promise.resolve(value).catch(()=>{});
    refuse();
  }
  return value;
}

function record(value,keys) {
  if (!value||typeof value!=='object'||Array.isArray(value)||Reflect.ownKeys(value).length!==keys.length) refuse();
  const out=Object.create(null);
  for(const k of keys) {
    const d=Object.getOwnPropertyDescriptor(value,k);
    if(!d||!Object.hasOwn(d,'value')) refuse();
    out[k]=d.value;
  }
  return out;
}

function canonical(value,depth=0) {
  if(depth>6) refuse();
  if(value===null||typeof value==='string'||typeof value==='boolean'||Number.isSafeInteger(value))
    return JSON.stringify(value);
  if(Array.isArray(value)) return '['+value.map(v=>canonical(v,depth+1)).join(',')+']';
  if(value&&typeof value==='object') return '{'+Object.keys(value).sort()
    .map(k=>JSON.stringify(k)+':'+canonical(value[k],depth+1)).join(',')+'}';
  refuse();
}

function fromB64(s,cap) {
  if(typeof s!=='string'||!/^[A-Za-z0-9_-]+$/.test(s)||s.length>Math.ceil(cap*4/3)) refuse();
  const b=Buffer.from(s,'base64url');
  if(!b.length||b.length>cap||b.toString('base64url')!==s) refuse();
  return b;
}

function pinsPublicKey(input) {
  const key=input instanceof KeyObject ? input :
    Buffer.isBuffer(input)?createPublicKey({key:input,type:'spki',format:'der'}):null;
  if(key?.type!=='public'||key.asymmetricKeyType!=='ed25519') refuse();
  return key;
}

function signed(bytes,key,deployment,role,issuer,sessionHash,channel,fields) {
  if(!Buffer.isBuffer(bytes)||bytes.length>MAX_FRAME) refuse();
  const wrapper=record(JSON.parse(bytes.toString('utf8')),['payload','signature']);
  if(!Buffer.from(canonical(wrapper),'utf8').equals(bytes)) refuse();
  const payload=fromB64(wrapper.payload,MAX_FRAME);
  const signature=fromB64(wrapper.signature,64);
  const domain=Buffer.from('qfr.product-authority/1\n'+deployment+'\n'+role+'\n','ascii');
  if(signature.length!==64||!verify(null,Buffer.concat([domain,payload]),key,signature)) refuse();
  const decoded=JSON.parse(payload.toString('utf8'));
  if(!Buffer.from(canonical(decoded),'utf8').equals(payload)) refuse();
  const value=record(decoded,[...COMMON,...fields]);
  if(value.schema!=='qfr.product-authority.'+role+'.v1'||value.issuer!==issuer||
      value.deployment!==deployment||value.channel!==channel||value.session_hash!==sessionHash) refuse();
  return {value,digest:hash(payload)};
}

function timebound(r,now) {
  if(!okClock(r.observed_at_unix)||!okClock(r.valid_until_unix)||
      r.observed_at_unix>now||r.valid_until_unix<=now||
      r.valid_until_unix-r.observed_at_unix>WINDOW_S) refuse();
}

function readAtomic(dir,base) {
  if(!okHash(base)) refuse(); // names are hashes, never external paths
  const full=path.join(dir,base+'.json');
  // Operator supplies actual protected absolute directories. The final file
  // must be regular and not symlinked; a content rewrite between fstat calls
  // is not an immutable snapshot. A valid atomic replacement still has to
  // match the two independent current head proofs.
  if(!Number.isInteger(fs.constants.O_NOFOLLOW)) refuse();
  const fd=fs.openSync(full,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    const before=fs.fstatSync(fd,{bigint:true});
    if(!before.isFile()||before.size<=0n||before.size>BigInt(MAX_FRAME)||(before.mode&0o022n)!==0n) refuse();
    const bytes=Buffer.alloc(Number(before.size));
    let n=0;
    while(n<bytes.length) {
      const read=fs.readSync(fd,bytes,n,bytes.length-n,n);
      if(!read) refuse();
      n+=read;
    }
    const after=fs.fstatSync(fd,{bigint:true});
    for(const k of ['dev','ino','size','mtimeNs','ctimeNs','uid','gid','mode'])
      if(before[k]!==after[k]) refuse();
    return bytes;
  } finally{fs.closeSync(fd);}
}

function trustedDirectory(dir) {
  if(typeof dir!=='string'||!path.isAbsolute(dir)||path.normalize(dir)!==dir||
      fs.realpathSync(dir)!==dir||!fs.lstatSync(dir).isDirectory()||(fs.lstatSync(dir).mode&0o022)!==0) refuse();
  return dir;
}

function accessName(sessionHash,scope,selector) {
  return hash(Buffer.from(canonical({scope,selector,session_hash:sessionHash})));
}

function createSignedAuthorityPorts(cfg) {
  return bounded(()=>{
    const {deployment,channel='web',clock,storage,keyByRole,askCurrentHead,readCommittedCheckpoint,license}=cfg;
    if(!okId(deployment)||(channel!=='web'&&channel!=='software')||typeof clock!=='function'||
        typeof askCurrentHead!=='function'||typeof readCommittedCheckpoint!=='function'||
        askCurrentHead===readCommittedCheckpoint||!license||typeof license.readMetadata!=='function'||
        !['activeBansFor','activeKeys','effectiveExpiry','proState'].every(k=>typeof license.ledger?.[k]==='function')) refuse();
    const pins=record(cfg.pins,['kind',...NAMES]);
    if(pins.kind!=='isolated'||NAMES.some(k=>!okId(pins[k])||/^fixture-/i.test(pins[k]))) refuse();
    // These two statements are made by the verified producer of the
    // composite record, not an independently signed fourth/fifth issuer.
    // Never re-label them as sources we did not authenticate.
    if(pins.mapping!==pins.login||pins.revocation!==pins.binding||
        new Set([pins.login,pins.binding,pins.coordinator,pins.license]).size!==4) refuse();
    const keys=record(keyByRole,['login','acl','head']);
    for(const r of Object.keys(keys)) keys[r]=pinsPublicKey(keys[r]);
    if(new Set(Object.values(keys).map(k=>hash(k.export({format:'der',type:'spki'})))).size!==3) refuse();
    const loginDir=trustedDirectory(storage.loginDir), aclDir=trustedDirectory(storage.aclDir);
    if(loginDir===aclDir) refuse();
    const handles=new WeakMap();

    function checkedNow() {
      const time=synchronous(clock());
      if(!okClock(time)||Math.abs(time-Math.floor(Date.now()/1000))>5) refuse();
      return time;
    }

    function getHead(sessionHash,scope,selector,now) {
      const challenge=randomBytes(32).toString('hex');
      const partition=Object.freeze({session_hash:sessionHash,scope,selector});
      const query=Object.freeze({...partition,challenge});
      // A distinct, authenticated durable checkpoint reader is required.
      // Matching a number alone is insufficient: one commit cannot be
      // repurposed for another content hash, including after restart.
      const committedKeys=['commit_serial','login_sha256','access_sha256'];
      const before=record(synchronous(readCommittedCheckpoint(partition,now)),committedKeys);
      const {value:r}=signed(synchronous(askCurrentHead(query)),keys.head,deployment,'head',pins.coordinator,sessionHash,channel,
        ['scope','selector','challenge',...committedKeys,...IDENT,...COMMITS,...MINTED]);
      const after=record(synchronous(readCommittedCheckpoint(partition,checkedNow())),committedKeys);
      if(r.challenge!==challenge||r.scope!==scope||r.selector!==selector||
          !positive(r.commit_serial)||!equiv(r,before,committedKeys)||!equiv(r,after,committedKeys)||
          !okHash(r.login_sha256)||(scope==='login'?r.access_sha256!==null:!okHash(r.access_sha256))||
          !okId(r.account_id)||!okId(r.login_id)||
          ![r.login_generation,r.mapping_revision,...COMMITS.map(k=>r[k])].every(positive)) refuse();
      timebound(r,checkedNow());
      return r;
    }

    function load(sessionHash,expiry,scope,selector,known) {
      const now=checkedNow();
      const h=getHead(sessionHash,scope,selector,now);
      if(known&&(h.commit_serial<known.commit||!equiv(h,known.login,IDENT)||
          h.login_sha256!==known.loginDigest)) refuse();
      const lr=signed(readAtomic(loginDir,sessionHash),keys.login,deployment,'login',pins.login,sessionHash,channel,
        [...IDENT,...MINTED,'http_expires_at_ms','login_expires_at_unix','ledger_subject','status']);
      const l=lr.value;
      timebound(l,now);
      if(!equiv(h,l,IDENT)||lr.digest!==h.login_sha256||!okId(l.ledger_subject)||
          l.status!=='active'||!okClock(l.login_expires_at_unix)||l.login_expires_at_unix<=now||
          l.http_expires_at_ms!==expiry||!positive(expiry)||expiry<=now*1000) refuse();
      let acl=null;
      if(scope!=='login') {
        const selectorFields=scope==='device'?['device_id','binding_revision','grant','revoke_state']:
          ['page_after','ids','has_more'];
        const ar=signed(readAtomic(aclDir,accessName(sessionHash,scope,selector)),keys.acl,deployment,'acl',pins.binding,sessionHash,channel,
          [...IDENT,...COMMITS,...MINTED,'scope','commit_serial',...selectorFields]);
        acl=ar.value;
        timebound(acl,now);
        if(!equiv(h,acl,[...IDENT,...COMMITS,'scope','commit_serial'])||h.access_sha256!==ar.digest)
          refuse();
        if(scope==='device') {
          if(acl.device_id!==selector||!positive(acl.binding_revision)||
              !['owner','shared_readonly','denied'].includes(acl.grant)||
              !['clear','pending','applied_revocation'].includes(acl.revoke_state)) refuse();
        } else if(acl.page_after!==selector||typeof acl.has_more!=='boolean'||!Array.isArray(acl.ids)||
            acl.ids.length>PAGE_SIZE||(acl.has_more&&acl.ids.length!==PAGE_SIZE)||
            acl.ids.some((x,i)=>!okId(x)||(i?acl.ids[i-1]>=x:selector&&selector>=x))) refuse();
      }
      const end=checkedNow();
      const current=getHead(sessionHash,scope,selector,end);
      if(end<now||!equiv(h,current,[...IDENT,...COMMITS,'commit_serial','login_sha256','access_sha256'])) refuse();
      timebound(l,end);
      if(acl) timebound(acl,end);
      if(end>=l.login_expires_at_unix||end*1000>=expiry) refuse();
      if(known) {
        if(h.commit_serial>known.commit) known.partitions.clear();
        const part=scope+'|'+(selector??'');
        if(known.partitions.has(part)&&known.partitions.get(part)!==h.access_sha256) refuse();
        if(known.partitions.size>=80&&!known.partitions.has(part)) refuse();
        known.partitions.set(part,h.access_sha256);
        known.commit=h.commit_serial;
      }
      return {h,acl,login:l,loginDigest:lr.digest};
    }

    function using(handle,scope,target) {
      const h=handles.get(handle);
      if(!h) refuse();
      return load(h.login.session_hash,h.login.http_expires_at_ms,scope,target,h);
    }

    const ports=Object.freeze({
      clock:checkedNow,
      resolveVerifiedLogin(ref,now){
        return bounded(()=>{
          // ref.subject is the old display/login name and isn't the key of
          // any source lookup. Exact server-owned session hash is mandatory.
          const ctx=record(ref,['sessionHash','subject','expiresAtMs']);
          if(!okHash(ctx.sessionHash)||!okClock(now)||Math.abs(now-checkedNow())>5) refuse();
          const row=load(ctx.sessionHash,ctx.expiresAtMs,'login',null);
          const loginHandle=Object.freeze(Object.create(null));
          handles.set(loginHandle,{...row,commit:row.h.commit_serial,partitions:new Map()});
          return {loginHandle,account_id:row.login.account_id,login_id:row.login.login_id,
            login_generation:row.login.login_generation};
        });
      },
      readBindingPage(handle,after,limit) {
        return bounded(()=>{
          if(limit!==PAGE_SIZE||(after!==null&&!okId(after))) refuse();
          const {acl:a}=using(handle,'page',after);
          return {account_id:a.account_id,login_id:a.login_id,login_generation:a.login_generation,
            revision:a.acl_revision,ids:[...a.ids],hasMore:a.has_more};
        });
      },
      readCheckpoint(handle,device) {
        return bounded(()=>{
          if(!okId(device)) refuse();
          const {acl:a,login:l}=using(handle,'device',device);
          return {schema:'qfr.account-authority.checkpoint.v1',kind:pins.kind,source_id:pins.coordinator,
            account_id:a.account_id,login_id:a.login_id,device_id:a.device_id,
            mapping_revision:a.mapping_revision,login_generation:a.login_generation,binding_revision:a.binding_revision,
            license_revision:a.license_revision,revocation_sequence:a.revocation_sequence,
            observed_at_unix:Math.max(a.observed_at_unix,l.observed_at_unix),
            valid_until_unix:Math.min(a.valid_until_unix,l.valid_until_unix)
          };
        });
      },
      readVerifiedGrant(handle,device) {
        return bounded(()=>{
          if(!okId(device)) refuse();
          const {acl:a,login:l}=using(handle,'device',device);
          const nowMs=checkedNow()*1000;
          const result=readLicenseSnapshot({
            ledger:license.ledger,
            readMetadata:()=>synchronous(license.readMetadata(a.account_id,nowMs)),
            resolveVerifiedSubject(id){
              if(id!==a.account_id) return null;
              return {accountId:id,ledgerSubject:l.ledger_subject,revision:a.license_revision};
            },
          },{kind:pins.kind,sourceId:pins.license,revision:a.license_revision,accountId:a.account_id,channel,nowMs});
          if(!result.ok) refuse();
          const {acl:current}=using(handle,'device',device);
          if(!equiv(a,current,[...IDENT,...COMMITS,...MINTED,'device_id','binding_revision','grant','revoke_state','commit_serial'])) refuse();
          return {schema:'qfr.account-authority.read.v1',kind:pins.kind,
            mapping:{source_id:pins.mapping,account_id:a.account_id,revision:a.mapping_revision,status:'verified'},
            login:{source_id:pins.login,account_id:a.account_id,login_id:a.login_id,
              generation:a.login_generation,status:'active',expires_at_unix:l.login_expires_at_unix},
            binding:{source_id:pins.binding,account_id:a.account_id,device_id:a.device_id,
              revision:a.binding_revision,grant:a.grant},
            revocation:{source_id:pins.revocation,account_id:a.account_id,login_id:a.login_id,
              login_generation:a.login_generation,device_id:a.device_id,binding_revision:a.binding_revision,
              sequence:a.revocation_sequence,state:a.revoke_state},
            license:result.snapshot
          };
        });
      }
    });
    return Object.freeze({pins:Object.freeze(pins),ports});
  });
}

module.exports={createSignedAuthorityPorts};
