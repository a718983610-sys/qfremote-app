'use strict';

const {createHash,createPrivateKey,X509Certificate}=require('node:crypto');
const {once}=require('node:events');
const {isIP}=require('node:net');
const {createSignedWebStandalone}=require('./signed-web-standalone.cjs');
const FIELDS=Object.freeze(['web','certificateSha256','port']);
const refuse=()=>{throw Error('SIGNED_WEB_STARTUP_REFUSED');};

function ownValues(source, names) {
  if(!source||typeof source!=='object'||Array.isArray(source)||
      Reflect.ownKeys(source).length!==names.length) return refuse();
  return Object.fromEntries(names.map(name=>{
    const property=Object.getOwnPropertyDescriptor(source,name);
    if(!property||!Object.hasOwn(property,'value')) return refuse();
    return [name,property.value];
  }));
}

// Internal entry for explicitly reviewed composition code; not auto-run by CLI or systemd.
// Production authorities are still refused by the signed Web composer.
async function startPreparedWeb(configuration) {
  let server, bindPort;
  try {
    const {web,certificateSha256,port}=ownValues(configuration,FIELDS);
    const opts=ownValues(web,['origin','tls','authority','readSessionByHash','fetchSelected']);
    const tls=ownValues(opts.tls,['key','cert']);
    if(typeof certificateSha256!=='string'||!/^[a-f0-9]{64}$/.test(certificateSha256)||
        !Number.isInteger(port)||port<0||port>65535) return refuse();
    const parsed=new URL(opts.origin);
    if(parsed.protocol!=='https:'||parsed.origin!==opts.origin) return refuse();
    const leaf=new X509Certificate(tls.cert);
    const key=createPrivateKey(tls.key);
    const host=parsed.hostname.replace(/^\[|\]$/g,'');
    const identity=isIP(host)?leaf.checkIP(host):leaf.checkHost(host,{subject:'never',wildcards:false});
    const now=Date.now(),start=Date.parse(leaf.validFrom),end=Date.parse(leaf.validTo);
    if(createHash('sha256').update(leaf.raw).digest('hex')!==certificateSha256||
        !leaf.checkPrivateKey(key)||!identity||!(start<=now&&now<end)) return refuse();
    server=createSignedWebStandalone({...opts,tls});
    bindPort=port;
  } catch {
    return refuse();
  }
  try {
    const ready=once(server,'listening');
    server.listen({port:bindPort,host:'127.0.0.1',exclusive:true});
    await ready;
  } catch (cause) {
    server.close();
    throw Error('SIGNED_WEB_LISTEN_FAILED', {cause});
  }
  const address=Object.freeze({...server.address()});
  let closing;
  function close() {
    if(!closing) closing=new Promise(resolve=>{
      const timer=setTimeout(()=>server.closeAllConnections(),1500);
      timer.unref();
      server.close(()=>{clearTimeout(timer);resolve();});
    });
    return closing;
  }
  return Object.freeze({address,close});
}

module.exports={startPreparedWeb};
