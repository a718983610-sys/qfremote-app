'use strict';

// Validate the fixed QFCore DeviceProofPayloadV1 interop. Not a general CBOR
// parser or a registration source. Both the pinned signed enrollment events
// and actual independent owner confirmation remain mandatory at the caller.
const {createPublicKey,verify}=require('node:crypto');
const {canon,sha,requireTrue}=require('./local-authority-wire.cjs');

function boundedRecord(bytes,domain,parts){
  requireTrue(Buffer.isBuffer(bytes)&&bytes.length<=8192);
  const out=[];
  let offset=0;
  for(let i=0;i<=parts;i++) {
    requireTrue(offset+8<=bytes.length);
    const b=bytes.readBigUInt64BE(offset);
    offset+=8;
    requireTrue(b>0n&&b<=BigInt(bytes.length-offset));
    const n=Number(b);
    out.push(bytes.subarray(offset,offset+n));
    offset+=n;
  }
  requireTrue(offset===bytes.length&&out.shift().equals(Buffer.from(domain)));
  return out;
}
function preMessage(deployment, role, pre) {
  return Buffer.from('qfr.enrollment-preflight/1\n'+deployment+'\n'+role+'\n'+canon(pre));
}
function rawEd25519(key) {
  return Buffer.from(key.export({format:'jwk'}).x,'base64url');
}
function checkedRole(role,key,pin,msg,sig,pre){
  requireTrue(pin.equals(rawEd25519(key))&&sig.length===64&&msg.equals(preMessage(pre.deployment,role,pre))&&
    verify(null,msg,key,sig));
}
function length32(x){
  const b=Buffer.from(x),n=Buffer.alloc(4);
  n.writeUInt32BE(b.length);
  return Buffer.concat([n,b]);
}
function checkPossession(event,proof,consent,keys){
  requireTrue(proof.length>0&&proof.length<=8192&&consent.length>0&&consent.length<=4096);
  const {consent_sha256,possession_sha256,...pre}=event;
  requireTrue(sha(proof)===possession_sha256&&sha(consent)===consent_sha256);
  const [cp,cm,cs]=boundedRecord(consent,'qfr.consent-evidence/1',3);
  const [context,payload,cose]=boundedRecord(proof,'qfr.possession-evidence/1',3);
  const [salt,connection,publicPoint,ap,am,as,nestedConsent]=boundedRecord(context,'qfr.device-enrollment/1',7);
  checkedRole('authenticator',keys.authenticator,ap,am,as,pre);
  checkedRole('consent',keys.consent,cp,cm,cs,pre);
  requireTrue(salt.length===32&&connection.length===8&&connection.readBigUInt64BE()>0n&&
    publicPoint.length===65&&publicPoint[0]===4&&sha(publicPoint)===event.key_fingerprint&&nestedConsent.equals(consent));
  const kid=Buffer.from(event.key_fingerprint,'hex');
  const nonce=Buffer.from(sha(context),'hex').subarray(0,16);
  const expected=Buffer.concat([length32('qfcore.device-proof.v1'),length32('registration'),
    nonce,length32(event.device_id),Buffer.alloc(8),kid]);
  const header=Buffer.concat([Buffer.from('5826a20126045820','hex'),kid]);
  const fixed=Buffer.concat([Buffer.from('d284','hex'),header,Buffer.from('a0f65840','hex')]);
  requireTrue(payload.equals(expected)&&payload.length>23&&payload.length<=255&&
    cose.length===fixed.length+64&&cose.subarray(0,fixed.length).equals(fixed));
  const publicKey=createPublicKey({format:'jwk',key:{kty:'EC',crv:'P-256',
    x:publicPoint.subarray(1,33).toString('base64url'),y:publicPoint.subarray(33).toString('base64url')}});
  const message=Buffer.concat([Buffer.from('846a','hex'),Buffer.from('Signature1'),
    header,Buffer.from([0x40,0x58,payload.length]),payload]);
  requireTrue(verify('sha256',message,{key:publicKey,dsaEncoding:'ieee-p1363'},cose.subarray(fixed.length)));
  return sha(canon(pre));
}
module.exports={checkPossession};
