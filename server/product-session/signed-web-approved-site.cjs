'use strict';

const {KeyObject,X509Certificate}=require('node:crypto');
const {comparePublicMaterial}=require('./web-public-intake.cjs');
const ROLES=['login','acl','head'];
const reject=()=>{throw Error('WEB_SITE_APPROVAL_REFUSED');};

function props(source, keys) {
  if(!source||typeof source!=='object'||Array.isArray(source)||
      Reflect.ownKeys(source).length!==keys.length) reject();
  return Object.fromEntries(keys.map(key=>{
    const field=Object.getOwnPropertyDescriptor(source,key);
    if(!field||!Object.hasOwn(field,'value')) reject();
    return [key,field.value];
  }));
}

function tlsCopy(value) {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (typeof value==='string') return value;
  return reject();
}

// The caller is the reviewed site module, not an HTTP client. Approval is
// independent trusted deployment data, never derived from supplied runtime keys.
function makeApprovedWebSite(input) {
  try {
    const {approved,web,port}=props(input,['approved','web','port']);
    const opts=props(web,['origin','tls','authority','readSessionByHash','fetchSelected']);
    const a=props(opts.authority,[
      'deployment','channel','clock','storage','keyByRole','askCurrentHead','readCommittedCheckpoint','license','pins'
    ]);
    const pins=Object.freeze(props(a.pins,['kind','login','mapping','binding','revocation','coordinator','license']));
    const keyByRole=Object.freeze(props(a.keyByRole,ROLES));
    if(!Number.isInteger(port)||port<0||port>65535||a.channel!=='web'||pins.kind!=='isolated'||
        pins.mapping!==pins.login||pins.revocation!==pins.binding||typeof a.clock!=='function') reject();
    const expected=props(approved,['schema','revision','deployment','origin','source','spkiSha256','certificateSha256','validUntil']);
    const source=props(expected.source,[...ROLES,'license']);
    if(source.login!==pins.login||source.acl!==pins.binding||source.head!==pins.coordinator||
        source.license!==pins.license) reject();
    const pub=Object.fromEntries(ROLES.map(r=>{
      const key=keyByRole[r];
      if(!(key instanceof KeyObject)||key.type!=='public'||key.asymmetricKeyType!=='ed25519') reject();
      return [r,key.export({type:'spki',format:'pem'})];
    }));
    const supplied=props(opts.tls,['key','cert']);
    const tls={key:tlsCopy(supplied.key),cert:tlsCopy(supplied.cert)};
    const leaf=new X509Certificate(tls.cert).toString();
    const review=comparePublicMaterial(expected,{
      schema:expected.schema,revision:expected.revision,deployment:a.deployment,origin:opts.origin,publicKey:pub,certificate:leaf
    });
    if(review.ok!==true||review.result!=='PUBLIC_PINS_MATCH_REVIEW_ONLY') reject();
    const expiry=Date.parse(expected.validUntil);
    const upstreamClock=a.clock;
    const clock=()=>{
      if(Date.now()>=expiry) reject();
      return upstreamClock();
    };
    return Object.freeze({port,certificateSha256:expected.certificateSha256,
      web:Object.freeze({...opts,tls,authority:Object.freeze({...a,keyByRole,pins,clock})})});
  } catch { return reject(); }
}
module.exports={makeApprovedWebSite};
