'use strict';
// Test-only host signer/bridge verifier. A random in-memory fixture key is
// intentionally separate from real enrollment; never installed by production.
const crypto=require('node:crypto');
function installSimulatedReceiptVerifier(bridge){
 const key=crypto.randomBytes(32),signature=proof=>crypto.createHmac('sha256',key).update(JSON.stringify(proof)).digest('hex');
 bridge.verifyHostReceipt=raw=>{
  const value=typeof raw==='string'?JSON.parse(raw):raw;
  if(!value?.proof||typeof value.signature!=='string'||!/^[a-f0-9]{64}$/.test(value.signature)||
    !crypto.timingSafeEqual(Buffer.from(value.signature,'hex'),Buffer.from(signature(value.proof),'hex')))return null;
  return {...value.proof,verified:true};
 };
 return body=>{
  const binding=bridge._hostReceipts.get(body.opId)?.binding;
  const proof={...binding,opId:body.opId,status:body.status,accepted:body.accepted===true,executedAtMs:Date.now(),
    resultCode:body.status==='executed'?'SIMULATED_OS_INSERTED':'SIMULATED_HOST_REFUSED'};
  return {...body,proof,signature:signature(proof)};
 };
}
module.exports={installSimulatedReceiptVerifier};
