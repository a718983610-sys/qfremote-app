'use strict';

// Private input and output envelopes. Never imported by a client or HTTP handler.
const {createHash, verify, KeyObject} = require('node:crypto');
const {createSignedAuthorityPorts} = require('./signed-authority-ports.cjs');
const sha = value => createHash('sha256').update(value).digest('hex');
const requireTrue = value => { if(!value) throw Error('AUTHORITY_REFUSED'); };
const checkHash = x => requireTrue(typeof x==='string' && /^[0-9a-f]{64}$/.test(x) && !/^0+$/.test(x));
const checkId = x => requireTrue(typeof x==='string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(x) && x!=='constructor');
const count = x => requireTrue(Number.isSafeInteger(x) && x>=0);
const positive = x => { count(x); requireTrue(x>0); };
const now = () => Math.floor(Date.now()/1000);
function fields(x, names) {
  requireTrue(x && typeof x==='object' && !Array.isArray(x) && Reflect.ownKeys(x).length===names.length);
  for(const k of names) requireTrue(Object.hasOwn(Object.getOwnPropertyDescriptor(x,k) || {}, 'value'));
  return x;
}
function canon(x,depth=0) {
  requireTrue(depth<=4);
  if(x===null || typeof x==='string' || typeof x==='boolean' || Number.isSafeInteger(x)) return JSON.stringify(x);
  if(Array.isArray(x)) return '['+x.map(v=>canon(v,depth+1)).join(',')+']';
  requireTrue(x && typeof x==='object');
  return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canon(x[k],depth+1)).join(',')+'}';
}
function sync(x) {
  if(x && typeof x.then==='function'){
    Promise.resolve(x).catch(()=>{});
    requireTrue(false);
  }
  return x;
}
const actorRoles = ['registrar','authenticator','enrollment','consent'];
const sinkRoles = ['login','acl','head'];
const eventTypes = {
  map: [['registrar'],['principal_sha256','ledger_subject','review_sha256','origin','expected_mapping_revision']],
  login: [['authenticator'],['account_id','mapping_revision','principal_sha256','session_hash','subject_sha256','http_expires_at_ms']],
  // The authenticator attests a reviewed immutable subject, not a target account.
  verified_login: [['authenticator'],['mapping_revision','principal_sha256','session_hash','subject_sha256','http_expires_at_ms']],
  bind: [['enrollment','consent'],['account_id','mapping_revision','login_id','device_id','device_class',
    'key_fingerprint','expected_binding_revision','possession_sha256','consent_sha256','purpose']],
  revoke: [['enrollment'],['account_id','device_id','expected_binding_revision','reason']],
  logout: [['authenticator'],['account_id','login_id','reason']],
  retire: [['registrar'],['account_id','expected_mapping_revision','reason']],
};
const common = ['schema','deployment','channel','op_id','at_unix','action'];
function validate(e) {
  for(const k of ['op_id','principal_sha256','review_sha256','session_hash','subject_sha256','key_fingerprint',
    'possession_sha256','consent_sha256']) if(Object.hasOwn(e,k)) checkHash(e[k]);
  for(const k of ['device_id','ledger_subject','account_id','login_id']) if(Object.hasOwn(e,k)) checkId(e[k]);
  if(Object.hasOwn(e,'mapping_revision')) positive(e.mapping_revision);
  if(Object.hasOwn(e,'expected_mapping_revision')) count(e.expected_mapping_revision);
  if(Object.hasOwn(e,'expected_binding_revision')) count(e.expected_binding_revision);
  positive(e.at_unix);
  switch(e.action){
    case 'map':
      requireTrue(['adjudicated_migration','verified_registration'].includes(e.origin));
      requireTrue(!e.expected_mapping_revision || e.origin==='adjudicated_migration');
      requireTrue(e.principal_sha256!==e.review_sha256);
      break;
    case 'login': case 'verified_login': positive(e.http_expires_at_ms); break;
    case 'bind':
      requireTrue(e.purpose==='qfcore_owner_view' && ['pc','mobile'].includes(e.device_class));
      requireTrue(new Set([e.key_fingerprint,e.possession_sha256,e.consent_sha256,e.op_id]).size===4);
      break;
    case 'revoke': requireTrue(['owner_request','admin_deny','hardware_retired'].includes(e.reason)); break;
    case 'logout': requireTrue(['user_logout','forced_logout'].includes(e.reason)); break;
    case 'retire': requireTrue(e.reason==='account_closed'); break;
  }
}

function makeWire(cfg) {
  const {deployment,channel}=cfg;
  const pins=Object.freeze({...cfg.pins});
  const keys=Object.freeze({...fields(cfg.keyByRole,[...actorRoles,...sinkRoles])});
  const signers=Object.freeze({...fields(cfg.signers,sinkRoles)});
  checkId(deployment);
  requireTrue(['web','software'].includes(channel) && pins.kind==='isolated');
  const names=['coordinator','login','mapping','binding','revocation','license'];
  fields(pins,['kind',...names]);
  for(const n of names) {checkId(pins[n]);requireTrue(!/^fixture-/i.test(pins[n]));}
  requireTrue(pins.login===pins.mapping && pins.binding===pins.revocation &&
    new Set([pins.coordinator,pins.login,pins.binding,pins.license]).size===4);
  requireTrue(sinkRoles.every(r=>typeof signers[r]==='function'));
  requireTrue(new Set(Object.values(signers)).size===sinkRoles.length);
  const keyIds={};
  for(const [r,k] of Object.entries(keys)){
    requireTrue(k instanceof KeyObject && k.type==='public' && k.asymmetricKeyType==='ed25519');
    keyIds[r]=sha(k.export({type:'spki',format:'der'}));
  }
  requireTrue(new Set(Object.values(keyIds)).size===Object.keys(keys).length);
  const identity=sha(canon({version:2,deployment,pins,keyIds}));
  const issuer={login:pins.login,acl:pins.binding,head:pins.coordinator};
  function decode(bytes) {
    requireTrue(Buffer.isBuffer(bytes) && bytes.length>0 && bytes.length<=8192);
    const obj=fields(JSON.parse(bytes.toString('utf8')),['event','signatures']);
    requireTrue(Buffer.from(canon(obj)).equals(bytes));
    const e=obj.event;
    requireTrue(e && typeof e.action==='string' && Object.hasOwn(eventTypes,e.action));
    const [roles,details]=eventTypes[e.action];
    fields(e,[...common,...details]);
    fields(obj.signatures,roles);
    requireTrue(e.schema==='qfr.authority-event.v1' && e.deployment===deployment && e.channel===channel);
    validate(e);
    const plain=canon(e);
    for(const role of roles) {
      const value=obj.signatures[role];
      requireTrue(typeof value==='string' && /^[A-Za-z0-9_-]{86}$/.test(value));
      const sig=Buffer.from(value,'base64url');
      const msg=Buffer.from('qfr.authority-source/1\n'+deployment+'\n'+role+'\n'+plain);
      requireTrue(sig.length===64 && sig.toString('base64url')===value && verify(null,msg,keys[role],sig));
    }
    return {e,digest:sha(plain)};
  }
  function body(role,session_hash,details) {
    return Buffer.from(canon({schema:'qfr.product-authority.'+role+'.v1',issuer:issuer[role],
      deployment,channel,session_hash,...details}));
  }
  function seal(role,payload) {
    const message=Buffer.concat([Buffer.from('qfr.product-authority/1\n'+deployment+'\n'+role+'\n','ascii'),payload]);
    // Opaque preconfigured signing handles only; no private material is provisioned here.
    const signature=sync(signers[role](Buffer.from(message)));
    requireTrue(Buffer.isBuffer(signature) && signature.length===64 && verify(null,message,keys[role],signature));
    const frame=Buffer.from(canon({payload:payload.toString('base64url'),signature:signature.toString('base64url')}));
    requireTrue(frame.length<=32768);
    return frame;
  }
  function forVerifier(components) {
    const keyByRole=Object.freeze(Object.fromEntries(sinkRoles.map(k=>[k,keys[k]])));
    const config=Object.freeze({deployment,channel,pins,keyByRole,clock:now,...components});
    requireTrue(createSignedAuthorityPorts(config));
    return config;
  }
  return {identity,pins,channel,decode,body,seal,forVerifier};
}

module.exports={sha,requireTrue,checkHash,checkId,count,positive,fields,canon,sync,now,makeWire};
