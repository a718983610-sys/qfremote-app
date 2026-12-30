'use strict';

const {verify,createPublicKey}=require('node:crypto');
const {sha,checkHash,checkId,positive,fields,canon,requireTrue}=require('./local-authority-wire.cjs');
const NATIVE_PATH='/license/api/qfcore/native/v1';
// R8-02-PURPOSE-01 scheme B: ticket is identity only (see
// touch-authenticate.cjs). Audience renamed with purpose so a legacy
// readonly ticket can never be reinterpreted as an identity ticket.
const AUDIENCE='qfr.product-native.identity.v1';
const IDENTITY_PURPOSE='identity';
const SCHEMA='qfr.product-native.v1';
const CLAIMS_SCHEMA='qfr.native-session.v1';
const APPS=new Set(['windows','android','ios','ipados']);
const MAX_TICKET_AGE=90;
const PROOF_WINDOW=5;
const MAX_BODY=1024;
function b64(x,max){
  requireTrue(typeof x==='string'&&x.length>0&&x.length<=Math.ceil(max*4/3)&&/^[A-Za-z0-9_-]+$/.test(x));
  const out=Buffer.from(x,'base64url');
  requireTrue(out.length<=max&&out.toString('base64url')===x);
  return out;
}
function parseCanonical(buf){
  const row=JSON.parse(buf.toString('utf8'));
  requireTrue(Buffer.from(canon(row)).equals(buf));
  return row;
}
// purposes: explicit allowlist from composition; default is the
// identity purpose only. Touch authentication passes TOUCH_PURPOSES
// explicitly; control authorization is host consent + upstreamPermits
// per op, never the ticket purpose. No control-purpose ticket exists.
function signedLease(header,cfg,now,opts) {
  const purposes=opts?.purposes instanceof Set?opts.purposes:new Set([IDENTITY_PURPOSE]);
  requireTrue(typeof header==='string'&&header.length<=3072&&header.startsWith('QFRNative1 '));
  const compact=header.slice('QFRNative1 '.length);
  const bits=compact.split('.');
  requireTrue(bits.length===2);
  const payload=b64(bits[0],2048),sig=b64(bits[1],64);
  requireTrue(sig.length===64&&verify(null,Buffer.concat([Buffer.from('qfr.native-session/1\n'),payload]),cfg.publicKey,sig));
  const x=fields(parseCanonical(payload),['schema','audience','issuer','deployment','origin','channel','purpose','application',
    'token_id','session_hash','account_id','login_id','login_generation','issued_at_unix','expires_at_unix','proof_key']);
  requireTrue(x.schema===CLAIMS_SCHEMA&&x.audience===AUDIENCE&&x.issuer===cfg.issuer&&x.deployment===cfg.deployment&&
    x.origin===cfg.origin&&x.channel==='software'&&purposes.has(x.purpose)&&APPS.has(x.application));
  checkHash(x.token_id);checkHash(x.session_hash);checkId(x.account_id);checkId(x.login_id);
  positive(x.login_generation);positive(x.issued_at_unix);positive(x.expires_at_unix);
  requireTrue(x.issued_at_unix<=now&&x.expires_at_unix>now&&x.expires_at_unix-x.issued_at_unix<=MAX_TICKET_AGE);
  const wire=b64(x.proof_key,96);
  const proof=createPublicKey({key:wire,format:'der',type:'spki'});
  requireTrue(proof.asymmetricKeyType==='ec'&&proof.asymmetricKeyDetails?.namedCurve==='prime256v1'&&
    proof.export({type:'spki',format:'der'}).equals(wire));
  return {claims:Object.freeze(x),compactHash:sha(compact),proof};
}
const TOUCH_PATHS=new Set(['/license/api/qfcore/touch/v1/open','/license/api/qfcore/touch/v1/close',
  '/license/api/qfcore/touch/v1/begin','/license/api/qfcore/touch/v1/finish','/license/api/qfcore/touch/v1/status']);
function verifyRequest(header,body,lease,cfg,now){
  return verifyRequestForPath(header,body,lease,cfg,now,NATIVE_PATH);
}
// Same proof, bound to an allowlisted touch path instead of NATIVE_PATH, so
// a proof minted for the readonly gateway can never be replayed as input
// (and vice versa): the signed message contains the exact path.
function verifyRequestForPath(header,body,lease,cfg,now,path){
  requireTrue(path===NATIVE_PATH||TOUCH_PATHS.has(path));
  const m=typeof header==='string'&&header.length<=182&&
    /^v1\.([a-f0-9]{64})\.([1-9][0-9]{0,13})\.([A-Za-z0-9_-]{86})$/.exec(header);
  requireTrue(m);
  const [,nonce,stamp,c]=m,at=Number(stamp);checkHash(nonce);positive(at);
  requireTrue(at<=now&&now-at<=PROOF_WINDOW&&at>=lease.claims.issued_at_unix);
  const sig=b64(c,64);
  const input=Buffer.from(['qfr.native-request/1',cfg.origin,path,'POST',lease.compactHash,sha(body),nonce,stamp,''].join('\n'));
  requireTrue(sig.length===64&&verify('sha256',input,{key:lease.proof,dsaEncoding:'ieee-p1363'},sig));
  return nonce;
}
function action(body){
  const a=parseCanonical(body);
  switch(a?.action){
    case 'identify': fields(a,['action']);break;
    case 'directory':
      fields(a,Object.hasOwn(a,'after')?['action','after']:['action']);
      if(Object.hasOwn(a,'after'))checkId(a.after);
      break;
    case 'segment':
      fields(a,['accessRevision','action','bindingRevision','deviceId','previous','validUntil']);
      if(a.previous!==null)checkHash(a.previous);
      checkId(a.deviceId);positive(a.bindingRevision);positive(a.validUntil);
      requireTrue(typeof a.accessRevision==='string'&&a.accessRevision.length<=67&&
        a.accessRevision.split('.').length===4&&a.accessRevision.split('.').every(n=>
          /^[1-9][0-9]*$/.test(n)&&Number.isSafeInteger(Number(n))));
      break;
    case 'view':case 'revalidate':
      fields(a,['action','deviceId']);checkId(a.deviceId);break;
    default:requireTrue(false);
  }
  return a;
}
module.exports={NATIVE_PATH,TOUCH_PATHS,AUDIENCE,IDENTITY_PURPOSE,SCHEMA,MAX_BODY,signedLease,verifyRequest,verifyRequestForPath,action};
