'use strict';
const {sign}=require('node:crypto');
const {fields,checkHash,checkId,requireTrue}=require('./local-authority-wire.cjs');

// Only the private password authenticator and the current QFCore owner
// registry can supply these records. No local unlock password is transmitted.
function recoveryIssuer({key,verifyFreshPassword,hostOwner,clock=Date.now}){
  requireTrue(key.type==='private'&&key.asymmetricKeyType==='ed25519');
  return async function issue(input,password){
    const {device,lock,revision,challenge,fingerprint}=fields(input,['device','lock','revision','challenge','fingerprint']);
    checkId(device);checkId(lock);checkHash(challenge);checkHash(fingerprint);
    requireTrue(Number.isSafeInteger(revision)&&revision>0);
    const auth=await verifyFreshPassword(password,device);
    const host=hostOwner(device);
    checkId(auth?.subject);
    requireTrue(host?.owner===auth.subject&&host.revision===revision&&host.fingerprint===fingerprint&&
      auth.method==='password'&&auth.verified===true);
    const issued=clock();
    const bytes=Buffer.from(JSON.stringify({action:'qfr.reset-locked.v1',device,lock,revision,
      challenge,fingerprint,owner:auth.subject,issued,expires:issued+60000}));
    return {body:bytes.toString('base64url'),signature:sign(null,bytes,key).toString('base64url')};
  };
}
module.exports={recoveryIssuer};
