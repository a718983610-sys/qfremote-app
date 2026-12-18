'use strict';

// Main process only. No Electron network session, Cookie jar, browser-origin
// headers, old login path, redirect handler, user-configured URI or TLS bypass.
const https = require('node:https');
const tls = require('node:tls');
const {
  KeyObject, X509Certificate, createHash, createPublicKey, verify, randomBytes,
} = require('node:crypto');
const NATIVE_PATH = '/license/api/qfcore/native/v1';
const ORIGIN = 'https://app.qfremote.top';
const AUDIENCE = 'qfr.product-native.readonly.v1';
const REPLY_SCHEMA = 'qfr.product-native.v1';
const VIEW_MIME = 'application/vnd.qfr.view-rgba.v1';
const SEGMENT_MIME='application/vnd.qfr.segment-rgba.v1';
const MAX_LEASE_S = 90;
const sha = value => createHash('sha256').update(value).digest('hex');
const now = () => Math.floor(Date.now()/1000);
const validId = s => typeof s==='string' && s===s.trim() && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(s) &&
  s!=='constructor';
const isHash = v => typeof v==='string' && v.length===64 && /^[a-f0-9]+$/.test(v) && !/^0+$/.test(v);
const positive = n => Number.isSafeInteger(n) && n>0;
function must(cond) { if (!cond) throw new Error('native authorization unavailable'); }
function sync(value) {
  if (typeof value?.then!=='function') return value;
  Promise.resolve(value).catch(()=>{});
  throw new Error('native authorization unavailable');
}
function exact(value, keys) {
  return !!value && typeof value==='object' && !Array.isArray(value) && Reflect.ownKeys(value).length===keys.length &&
    keys.every(k=>Object.hasOwn(Object.getOwnPropertyDescriptor(value,k)||{},'value'));
}
function b64(s,max) {
  must(typeof s==='string' && s.length>0 && s.length<=Math.ceil(max*4/3) && /^[A-Za-z0-9_-]+$/.test(s));
  const data=Buffer.from(s,'base64url');
  must(data.length<=max && data.toString('base64url')===s);
  return data;
}
const CLAIMS=['schema','audience','issuer','deployment','origin','channel','purpose','application',
  'token_id','session_hash','account_id','login_id','login_generation','issued_at_unix','expires_at_unix','proof_key'];
function readTicket(ticket, trust) {
  must(typeof ticket==='string' && ticket.length<3060);
  const parts=ticket.split('.');
  must(parts.length===2);
  const data=b64(parts[0],2048), sig=b64(parts[1],64);
  must(sig.length===64 && verify(null,Buffer.concat([Buffer.from('qfr.native-session/1\n'),data]),trust.key,sig));
  const claims=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data));
  must(exact(claims,CLAIMS));
  const canonical=Object.fromEntries([...CLAIMS].sort().map(k=>[k,claims[k]]));
  must(Buffer.from(JSON.stringify(canonical)).equals(data));
  const x=claims;
  must(x.schema==='qfr.native-session.v1' && x.audience===AUDIENCE && x.issuer===trust.issuer &&
    x.deployment===trust.deployment && x.origin===trust.origin && x.channel==='software' &&
    x.purpose==='readonly' && x.application==='windows' &&
    isHash(x.token_id) && isHash(x.session_hash) && validId(x.account_id) && validId(x.login_id) &&
    positive(x.login_generation) && positive(x.issued_at_unix) && positive(x.expires_at_unix) &&
    x.issued_at_unix<=now() && x.expires_at_unix>now() && x.expires_at_unix-x.issued_at_unix<=MAX_LEASE_S &&
    Number.isSafeInteger(x.expires_at_unix*1000));
  const raw=b64(x.proof_key,96);
  const key=createPublicKey({key:raw,format:'der',type:'spki'});
  must(key.asymmetricKeyType==='ec' && key.asymmetricKeyDetails?.namedCurve==='prime256v1' &&
    key.export({type:'spki',format:'der'}).equals(raw));
  return {key,hash:sha(ticket),from:x.issued_at_unix,until:x.expires_at_unix,
    lease:Object.freeze({schema:REPLY_SCHEMA,channel:'software',origin:x.origin,account_id:x.account_id,
      login_id:x.login_id,login_generation:x.login_generation,expiresAtMs:x.expires_at_unix*1000})};
}
function boundedAction(action) {
  must(action && typeof action==='object');
  if (action.action==='identify' && exact(action,['action'])) return '{"action":"identify"}';
  if (action.action==='directory') {
    if (exact(action,['action'])) return '{"action":"directory"}';
    if (exact(action,['action','after']) && validId(action.after)) {
      return JSON.stringify({action:'directory',after:action.after});
    }
  }
  if ((action.action==='view'||action.action==='revalidate') &&
      exact(action,['action','deviceId']) && validId(action.deviceId)) {
    return JSON.stringify({action:action.action,deviceId:action.deviceId});
  }
  if (action.action==='segment' &&
      exact(action,['action','deviceId','bindingRevision','accessRevision','previous','validUntil']) &&
      (action.previous===null||isHash(action.previous)) &&
      validId(action.deviceId) && positive(action.bindingRevision) && positive(action.validUntil) &&
      typeof action.accessRevision==='string' && action.accessRevision.length<=67 &&
      action.accessRevision.split('.').length===4 && action.accessRevision.split('.').every(n=>
        /^[1-9][0-9]*$/.test(n)&&positive(Number(n)))) {
    const {accessRevision,bindingRevision,deviceId,previous,validUntil}=action;
    return JSON.stringify({accessRevision,action:'segment',bindingRevision,deviceId,previous,validUntil});
  }
  throw new Error('invalid native action');
}
const allowedResponseHeaders=new Set(['content-type','content-length','content-encoding','cache-control',
  'cross-origin-resource-policy','transfer-encoding','trailer','qfr-grant-tag','qfr-read-until']);
const notForNative=/^(?:authorization|cookie2?|set-cookie2?|access-control-.*|x-qfr-.*|location)$/;
function responseHeaders(response) {
  const result=new Map();
  const all=response.rawHeaders;
  must(Array.isArray(all)&&all.length%2===0&&all.length<=64);
  for (let i=0;i<all.length;i+=2) {
    const k=String(all[i]).toLowerCase();
    must(!notForNative.test(k));
    if (!allowedResponseHeaders.has(k)) continue;
    must(!result.has(k));
    result.set(k,all[i+1]);
  }
  must(!result.has('content-encoding'));
  if (result.has('transfer-encoding')) must(result.get('transfer-encoding')==='chunked'&&!result.has('content-length'));
  return result;
}

function makeClient(authority, endpoint, ca) {
  try {
    const raw = authority.identity, source = authority.windowsLogin;
    must(raw.publicKey instanceof KeyObject && raw.publicKey.type==='public' && raw.publicKey.asymmetricKeyType==='ed25519' &&
      validId(raw.issuer) && validId(raw.deployment) && isHash(raw.peerSPKI) &&
      typeof source.current==='function' && typeof source.subscribe==='function');
    const trust = Object.freeze({issuer:raw.issuer,deployment:raw.deployment,origin:endpoint.origin,key:raw.publicKey,
      peerSPKI:raw.peerSPKI});
    const read = source.current.bind(source), subscribe = source.subscribe.bind(source);
    let holder=null, verified=null;
    function current(){
      try {
        const offered=sync(read());
        must(offered && Object.isFrozen(offered) && exact(offered,['ticket','sign']) && typeof offered.sign==='function');
        if (holder!==offered) {
          holder=null; verified=null;
          const claims=readTicket(offered.ticket,trust);
          holder=offered;verified=claims;
        }
        const t=now();
        must(verified && t>=verified.from && t<verified.until);
        return verified.lease;
      } catch (_) {
        holder=null;verified=null;
        return null;
      }
    }
    function post(lease,action,signal){
      return Promise.resolve().then(()=>{
        must(!signal.aborted && current()===lease);
        if(action.action==='segment')must(endpoint.protocol==='https:'&&endpoint.hostname==='127.0.0.1');
        const text=boundedAction(action), body=Buffer.from(text), nonce=randomBytes(32).toString('hex'), stamp=now();
        const [expectedIdentity, expectedTicket]=[verified,holder];
        const proofInput=Buffer.from(['qfr.native-request/1',trust.origin,NATIVE_PATH,'POST',expectedIdentity.hash,
          sha(body),nonce,String(stamp),''].join('\n'));
        // The existing *main-process* login installer owns the key. It may
        // supply an OS-backed signer. Nothing in IPC receives this API.
        const sig=sync(expectedTicket.sign(Buffer.from(proofInput)));
        must(!signal.aborted && current()===lease && holder===expectedTicket && now()-stamp<=3 && stamp>=expectedIdentity.from &&
          Buffer.isBuffer(sig) && sig.length===64 &&
          verify('sha256',proofInput,{key:expectedIdentity.key,dsaEncoding:'ieee-p1363'},sig));
        const headers=Object.freeze({'Content-Type':'application/json','Content-Length':body.length,
          'Accept':action.action==='segment'?SEGMENT_MIME:action.action==='view'?VIEW_MIME:'application/json',
          'Authorization':'QFRNative1 '+expectedTicket.ticket,
          'X-QFR-Native-Proof':['v1',nonce,stamp,sig.toString('base64url')].join('.')});
        return new Promise((resolve,reject)=>{
          const req=https.request({
            hostname:endpoint.hostname,port:endpoint.port||443,path:NATIVE_PATH,method:'POST',headers,
            signal,ca,agent:false,rejectUnauthorized:true,minVersion:'TLSv1.2',maxHeaderSize:8192,
            checkServerIdentity(host,cert){
              const err=tls.checkServerIdentity(host,cert);
              if(err) return err;
              try {
                const actual=new X509Certificate(cert.raw).publicKey.export({format:'der',type:'spki'});
                if(sha(actual)===trust.peerSPKI) return undefined;
              } catch (_) {}
              return new Error('native authorization unavailable');
            },
          },res=>{
            // Request and response are bound by Node's validated TLS socket
            // and exact HTTPS request, never a JSON success or renderer event.
            res.on('error',()=>{});
            try {
              must(!signal.aborted && current()===lease && holder===expectedTicket &&
                res.socket?.encrypted===true && res.socket?.authorized===true &&
                res.statusCode===200);
              resolve(Object.freeze({nonce,headers:responseHeaders(res),body:res}));
            } catch (_) {
              res.destroy();
              reject(new Error('native authorization unavailable'));
            }
          });
          req.on('error',()=>reject(new Error('native authorization unavailable')));
          req.end(body);
        });
      });
    }
    return Object.freeze({current,subscribe,post});
  } catch (_) { return null; }
}
function createProductNativeClient(authority) {
  // Pins and already authenticated Windows session provider must be supplied
  // by trusted composition. No fallback to cookies, credential files or env.
  return makeClient(authority,new URL(ORIGIN),tls.rootCertificates);
}
module.exports={createProductNativeClient,REPLY_SCHEMA,AUDIENCE,VIEW_MIME,SEGMENT_MIME,validId,positive};
