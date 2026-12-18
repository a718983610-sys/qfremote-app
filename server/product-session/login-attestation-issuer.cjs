'use strict';

// Private signer for server-owned, already authenticated session records.
// Do not expose this function as a service to arbitrary callers or construct
// readAuthenticatedSession from a client-supplied ID, username, or Mesh data.
const {KeyObject,verify}=require('node:crypto');
const {canon,sha,now,checkId,checkHash,positive,requireTrue,fields,sync}=require('./local-authority-wire.cjs');
const ROW=['session_hash','channel','subject_id','user','http_expires_at_ms',
  'authenticated_at_unix','status','revision'];
function createLoginAttestationIssuer({issuer,deployment,channel,format='product',publicKey,
  readAuthenticatedSession,signAttestation}={}){
  try{
    checkId(issuer);checkId(deployment);
    requireTrue(['web','software'].includes(channel)&&['product','pilot'].includes(format)&&
      (format!=='pilot'||channel==='software')&&publicKey instanceof KeyObject&&publicKey.type==='public'&&
      publicKey.asymmetricKeyType==='ed25519'&&typeof readAuthenticatedSession==='function'&&typeof signAttestation==='function');
    const domain='qfr.'+format+'-signin';
    function capture(h){
      const s={...fields(sync(readAuthenticatedSession(h)),ROW)};
      checkHash(s.subject_id);positive(s.revision);positive(s.http_expires_at_ms);positive(s.authenticated_at_unix);
      requireTrue(s.session_hash===h&&s.channel===channel&&s.status==='active'&&typeof s.user==='string'&&
        s.user.length>0&&s.user.length<=128&&s.authenticated_at_unix<=now()&&Math.floor(s.http_expires_at_ms/1000)>now());
      return s;
    }
    return query=>{
      try {
        const {session_hash,challenge}=fields(query,['session_hash','challenge']);
        checkHash(session_hash);checkHash(challenge);
        const s=capture(session_hash),observed=now();
        const valid=Math.min(observed+8,Math.floor(s.http_expires_at_ms/1000));
        requireTrue(valid>observed);
        const body={schema:domain+'.v1',issuer,deployment,channel,session_hash,
          subject_id:s.subject_id,label_sha256:sha(s.user),http_expires_at_ms:s.http_expires_at_ms,
          challenge,status:'active',authenticated_at_unix:s.authenticated_at_unix,observed_at_unix:observed,valid_until_unix:valid};
        const message=Buffer.from(domain+'/1\n'+canon(body));
        const value=sync(signAttestation(Buffer.from(message)));
        requireTrue(Buffer.isBuffer(value)&&value.length===64);
        const signature=Buffer.from(value);
        requireTrue(verify(null,message,publicKey,signature));
        const after=capture(session_hash);
        requireTrue(ROW.every(k=>after[k]===s[k])&&now()>=observed&&now()<valid);
        return Buffer.from(canon({body,signature:signature.toString('base64url')}));
      }catch{return null;}
    };
  }catch{return null;}
}
module.exports={createLoginAttestationIssuer};
