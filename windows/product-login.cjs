'use strict';
const https=require('node:https');
const tls=require('node:tls');
const {createHash,randomBytes,generateKeyPairSync,sign,createPublicKey,X509Certificate}=require('node:crypto');
const {createProductNativeClient}=require('./product-native-client.cjs');
const origin='https://app.qfremote.top';
const accountPath=origin+'/license/api/qfcore/account/v1/';
const sha=x=>createHash('sha256').update(x).digest('hex');
const check=ok=>{if(!ok)throw Error('LOGIN_UNAVAILABLE');};

// The two fixed HTTPS sites are independent. No renderer-originated URL,
// key material, persisted password, redirect or browser session is accepted.
function transfer(url,pin,body){
  return new Promise((resolve,reject)=>{
    const req=https.request(url,{
      method:body?'POST':'GET',minVersion:'TLSv1.2',agent:false,signal:AbortSignal.timeout(8000),
      headers:body?{'content-type':'application/json','content-length':body.length}:{},
      checkServerIdentity(host,cert){
        const error=tls.checkServerIdentity(host,cert);
        if(error)return error;
        if(pin&&sha(new X509Certificate(cert.raw).publicKey.export({format:'der',type:'spki'}))!==pin)
          return Error('PEER_CHANGED');
      }
    },async res=>{
      try{
        check(res.statusCode===200);
        let size=0;
        const parts=[];
        for await(const chunk of res){size+=chunk.length;check(size<=8192);parts.push(chunk);}
        resolve(Buffer.concat(parts));
      }catch(error){res.destroy();reject(error);}
    });
    req.on('error',reject);req.end(body);
  });
}

function createLogin(){
  let client=null,epoch=0,expiry;
  const listeners=new Set();
  function logout(){
    epoch++;clearTimeout(expiry);client=null;
    for(const listener of listeners)listener();
  }
  async function login(action,account,password){
    check(['register','login'].includes(action)&&typeof account==='string'&&account.length<=64&&
      typeof password==='string'&&password.length<=256);
    logout();
    const attempt=epoch;
    const pair=JSON.parse(await transfer('https://qfremote.top/.well-known/qfr-native-v1.json'));
    check(pair.schema==='qfr.android-pair.v1'&&pair.origin===origin&&/^[a-f0-9]{64}$/.test(pair.peerSPKI));
    const publicKey=createPublicKey({key:{kty:'OKP',crv:'Ed25519',x:pair.issuerKey},format:'jwk'});
    const marker=await transfer(accountPath+'marker',pair.peerSPKI);
    check(attempt===epoch&&sha(marker)===pair.markerSha256);
    const spec=JSON.parse(marker);
    check(spec.schema==='qfr.product-session.v1'&&spec.authority===pair.authority&&
      spec.gateway===pair.gateway&&spec.assetSha256===pair.assetSha256&&spec.capability==='qfr.readonly.rgba.v1');
    const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const proofKey=key.publicKey.export({format:'der',type:'spki'}).toString('base64url');
    const nonce=randomBytes(32).toString('hex');
    const msg=Buffer.from(['qfr.windows-login/1',action,nonce,proofKey,''].join('\n'));
    const proof=sign('sha256',msg,key.privateKey).toString('base64url');
    const body=Buffer.from(JSON.stringify({nonce,account,password,proofKey,proof}));
    let response;
    try{response=JSON.parse(await transfer(accountPath+'windows/'+action,pair.peerSPKI,body));}
    finally{body.fill(0);}
    check(epoch===attempt&&response.nonce===nonce);
    const offered=Object.freeze({ticket:response.ticket,
      sign:bytes=>sign('sha256',bytes,{key:key.privateKey,dsaEncoding:'ieee-p1363'})});
    const next=createProductNativeClient({
      identity:{issuer:pair.authority,deployment:pair.deployment,publicKey,peerSPKI:pair.peerSPKI},
      windowsLogin:{current:()=>offered,subscribe:()=>()=>{}}
    });
    const lease=next?.current();
    check(lease&&JSON.parse(Buffer.from(response.ticket.split('.')[0],'base64url')).proof_key===proofKey);
    client=next;
    expiry=setTimeout(logout,lease.expiresAtMs-Date.now());
    expiry.unref();
    return true;
  }
  return Object.freeze({login,logout,current:()=>client?.current()??null,
    subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
    post(...args){check(client);return client.post(...args);}});
}
module.exports={createLogin};
