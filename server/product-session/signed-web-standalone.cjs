'use strict';

const {createSignedAuthorityPorts}=require('./signed-authority-ports.cjs');
const {createStandalone}=require('./standalone.cjs');
const FIELDS=Object.freeze(['origin','tls','authority','readSessionByHash','fetchSelected']);
const refuse=()=>{throw Error('SIGNED_WEB_CONFIGURATION_REFUSED');};

// Trusted composition only. Never invoked by the CLI, HTTP, environment or systemd.
// Prepares Web directory integration with signed sources. Deliberately no media,
// input, native authority, proxy TLS claims, or production-mode override.
function createSignedWebStandalone(configuration) {
  try {
    if(!configuration||typeof configuration!=='object'||Array.isArray(configuration)||
        Reflect.ownKeys(configuration).length!==FIELDS.length) return refuse();
    const entries=FIELDS.map(k=>{
      const d=Object.getOwnPropertyDescriptor(configuration,k);
      if(!d||!Object.hasOwn(d,'value')) return refuse();
      return [k,d.value];
    });
    const {origin,tls,authority,readSessionByHash,fetchSelected}=Object.fromEntries(entries);
    if(typeof origin!=='string'||!URL.canParse(origin)||!origin.startsWith('https://')||
        new URL(origin).origin!==origin||!tls?.key||!tls?.cert||
        authority?.channel!=='web'||authority?.pins?.kind!=='isolated'||
        typeof readSessionByHash!=='function'||typeof fetchSelected!=='function'||
        readSessionByHash===fetchSelected) return refuse();
    const signed=createSignedAuthorityPorts(authority);
    if(!signed) return refuse();
    return createStandalone({
      tls:{key:tls.key,cert:tls.cert,minVersion:'TLSv1.2'},
      web:{readSessionByHash,options:{origin,signinStatus:true,pins:signed.pins,
        ports:Object.freeze({...signed.ports,fetchSelected})}}
    });
  } catch {
    return refuse();
  }
}

module.exports={createSignedWebStandalone};
