'use strict';
const {randomBytes,verify}=require('node:crypto');
const reject=()=>{throw Error('RECOVERY_NOT_VERIFIED');};

// Read a current identity from the local service, never from renderer IPC.
// Reset replaces a one-time password; only normal local verification disarms.
function localRecovery({identity,machine,vault,issuerKey,clock=Date.now}){
  let pending=null;
  const current=()=>{
    const host=identity();
    if(!host?.owner||host.interactiveSubject!==host.owner||host.device!==machine.deviceId||
        machine.actualState!=='LOCKED'||machine.desiredState!=='LOCKED'||!machine.lockId)reject();
    return host;
  };
  function begin(){
    const {device,owner,revision,fingerprint}=current();
    const challenge=randomBytes(32).toString('hex');
    const request={device,lock:machine.lockId,revision,fingerprint,challenge};
    pending={...request,owner,started:clock()};
    return Object.freeze(request);
  }
  function reset(receipt,newPassword){
    const expected=pending;
    pending=null;
    const host=current();
    if(!expected||issuerKey.type!=='public'||issuerKey.asymmetricKeyType!=='ed25519'||
       typeof receipt?.body!=='string'||receipt.body.length>2048||typeof receipt.signature!=='string'||
       receipt.signature.length!==86)reject();
    const bytes=Buffer.from(receipt.body,'base64url');
    if(!verify(null,bytes,issuerKey,Buffer.from(receipt.signature,'base64url')))reject();
    const p=JSON.parse(bytes);
    if(p.action!=='qfr.reset-locked.v1'||p.lock!==machine.lockId||p.lock!==expected.lock||
      p.challenge!==expected.challenge||!Number.isSafeInteger(p.issued)||p.issued>clock()||
      p.expires!==p.issued+60000||clock()>=p.expires||clock()-expected.started>60000||
      !['device','owner','revision','fingerprint'].every(k=>p[k]===expected[k]&&p[k]===host[k]))reject();
    vault.set(newPassword);
    return {locked:true};
  }
  return Object.freeze({begin,reset,cancel(){pending=null;}});
}
module.exports={localRecovery};
