'use strict';
const {createPublicKey, randomBytes, sign, verify}=require('node:crypto');
const {canon,checkId,checkHash,fields,now,sha,requireTrue}=require('./local-authority-wire.cjs');
const {AUDIENCE}=require('./native-wire.cjs');
const BASE='/license/api/qfcore/account/v1/';
const random=()=>randomBytes(32).toString('hex');

// Export only this public document to the independent HTTPS site. No client
// supplied origin, session, device selection, ACL or signing keys are used.
function pairing({origin,issuer,deployment,gateway,assetSha256,publicKey,peerSPKI}){
  [issuer,deployment,gateway].forEach(checkId);
  checkHash(assetSha256);
  requireTrue(publicKey.type==='public'&&publicKey.asymmetricKeyType==='ed25519');
  const marker=canon({schema:'qfr.product-session.v1',capability:'qfr.readonly.rgba.v1',
    gateway,authority:issuer,assetSha256});
  const pair={schema:'qfr.android-pair.v1',origin,gateway,authority:issuer,deployment,assetSha256,
    markerSha256:sha(marker),issuerKey:publicKey.export({format:'jwk'}).x};
  if(peerSPKI!==undefined){checkHash(peerSPKI);pair.peerSPKI=peerSPKI;}
  return {marker,pair};
}

// The registration and login signers have separate roles. This adapter cannot
// bind a host or issue consent. Only the existing signed gateway reads devices.
function createNativeAccounts({native,gateway,assetSha256,signingKey,authenticate,
  authority,signRegistration,signLogin,isActive}){
  const {origin,deployment,issuer,publicKey}=native;
  const {marker,pair}=pairing({...native,gateway,assetSha256});
  requireTrue(createPublicKey(signingKey).equals(publicKey)&&
    authority.verifierConfig===native.verifierConfig&&
    [authenticate,signRegistration,signLogin,isActive].every(f=>typeof f==='function'));
  const sessions=new Map(), rates=new Map();
  let pending=0;
  function live(h){
    const s=sessions.get(h);
    if(s&&s.exp>Date.now()&&isActive(s.principal)===true)return s;
    sessions.delete(h);
    return null;
  }
  function readSessionByHash(h){
    const s=live(h);
    return s?{user:s.user,exp:s.exp,principal:s.principal}:null;
  }
  function readNativeSession(h){
    const s=live(h);
    if(!s?.lease||!authority.refresh(h)?.ok)return null;
    return s.lease;
  }
  function apply(action,data,role,signer){
    const event={schema:'qfr.authority-event.v1',deployment,channel:'software',
      op_id:random(),at_unix:now(),action,...data};
    const input=Buffer.from(['qfr.authority-source/1',deployment,role,canon(event)].join('\n'));
    const signatures={[role]:signer(input).toString('base64url')};
    const result=authority.apply(Buffer.from(canon({event,signatures})));
    requireTrue(result?.ok===true);
    return result.value;
  }
  async function issue(action,input,ip,application){
    const {nonce,proofKey,proof,account,password}=fields(input,['nonce','proofKey','proof','account','password']);
    checkHash(nonce);
    requireTrue(typeof proofKey==='string'&&proofKey.length===122&&typeof proof==='string'&&proof.length<=96);
    const spki=Buffer.from(proofKey,'base64url');
    const key=createPublicKey({key:spki,format:'der',type:'spki'});
    requireTrue(key.asymmetricKeyType==='ec'&&key.asymmetricKeyDetails.namedCurve==='prime256v1'&&
      key.export({format:'der',type:'spki'}).toString('base64url')===proofKey&&
      verify('sha256',Buffer.from(['qfr.'+application+'-login/1',action,nonce,proofKey,''].join('\n')),key,Buffer.from(proof,'base64url')));
    const identity=await authenticate({action,account,password,ip});
    const {principal,user,ledgerSubject,mappingRevision}=identity;
    checkHash(principal);checkId(ledgerSubject);checkId(user);
    requireTrue(isActive(principal)===true);
    if(mappingRevision===0){
      const mapped=apply('map',{principal_sha256:principal,ledger_subject:ledgerSubject,
        review_sha256:identity.registrationDigest,origin:'verified_registration',expected_mapping_revision:0},
        'registrar',signRegistration);
      requireTrue(identity.recordMapping(mapped)===true);
    }
    const issued=now(), exp=(issued+90)*1000, h=random(), token_id=random();
    const session={user,principal,exp};
    sessions.set(h,session);
    try{
      const ids=apply('verified_login',{mapping_revision:mappingRevision||1,principal_sha256:principal,
        session_hash:h,http_expires_at_ms:exp,subject_sha256:sha(user)},'authenticator',signLogin);
      requireTrue(authority.publish(h)?.ok===true);
      session.lease=Object.freeze({...ids,token_id,subject:user,audience:AUDIENCE,application,
        channel:'software',expires_at_ms:exp,proof_key_sha256:sha(spki)});
      const claims={...ids,schema:'qfr.native-session.v1',audience:AUDIENCE,issuer,deployment,origin,
        channel:'software',purpose:'readonly',application,token_id,session_hash:h,
        issued_at_unix:issued,expires_at_unix:exp/1000,proof_key:proofKey};
      const payload=Buffer.from(canon(claims));
      const signature=sign(null,Buffer.concat([Buffer.from('qfr.native-session/1\n'),payload]),signingKey);
      return {nonce,ticket:payload.toString('base64url')+'.'+signature.toString('base64url')};
    }catch(error){sessions.delete(h);throw error;}
  }

  async function handle(req,res){
    const send=(status,data)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});
      res.end(typeof data==='string'?data:JSON.stringify(data));};
    const bad={code:'LOGIN_UNAVAILABLE'};
    const headers=req.headersDistinct;
    if(!req.socket.encrypted||headers.host?.length!==1||headers.host[0]!==new URL(origin).host||
       headers.origin||headers.cookie||headers.forwarded||headers['x-forwarded-for'])return send(403,bad);
    if(req.method==='GET'&&req.url===BASE+'marker')return send(200,marker);
    const windows=req.url.startsWith(BASE+'windows/');
    const action=req.url.slice(BASE.length+(windows?8:0));
    if(req.method!=='POST'||!['login','register'].includes(action)||headers['content-type']?.length!==1||
       !/^application\/json(?:;\s*charset=utf-8)?$/i.test(headers['content-type'][0])||
       headers['transfer-encoding']||headers['content-encoding']||headers['content-length']?.length!==1||
       !(Number(headers['content-length'][0])<=4096))return send(400,bad);
    const ip=req.socket.remoteAddress;
    for(const [k,s] of sessions)if(s.exp<=Date.now())sessions.delete(k);
    for(const [k,r] of rates)if(r.until<=Date.now())rates.delete(k);
    const rate=rates.get(ip)??{count:0,until:Date.now()+60000};
    if(pending>=12||sessions.size>=4096||rates.size>=4096||++rate.count>60)return send(429,bad);
    rates.set(ip,rate);
    pending++;
    try{
      const chunks=[];
      for await(const part of req)chunks.push(part);
      const input=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
      return send(200,await issue(action,input,ip,windows?"windows":"android"));
    }catch{return send(403,bad);}
    finally{pending--;}
  }
  return Object.freeze({handle,readSessionByHash,readNativeSession,pair});
}
module.exports={BASE,pairing,createNativeAccounts};
