'use strict';
// Pure candidate module: not imported by either production gateway.
// Callbacks are trust ports, not inputs to be populated from a client request.
const BINDINGS=Object.freeze(['account','device','session','revision','id','action']);
const SCOPES=Object.freeze(Object.assign(Object.create(null),{
 tap:'input',key:'input',double:'input',right:'input',scroll:'input',
 move:'input',click:'input',doubleClick:'input',rightClick:'input',leftDown:'input',leftUp:'input',
 down:'input',up:'input',dclick:'input',rclick:'input',wheel:'input',
 copy:'clipboard:read-host',paste:'clipboard:write-host',
}));
function createReceiptMatcher(intent,policy={}) {
  const p=Object.freeze(Object.fromEntries([...BINDINGS,'deadline'].map(k=>[k,intent?.[k]])));
  const unavailable=()=>({state:'unavailable'});
  const scope=SCOPES[p.action];
  if (!scope || !Number.isSafeInteger(p.deadline) ||
      !BINDINGS.every(k=>typeof p[k]==='string'&&p[k].length>0&&p[k].length<=256))
    return unavailable;
  const permits=typeof policy?.permits==='function'?policy.permits:()=>false;
  const isTrusted=typeof policy?.isTrusted==='function'?policy.isTrusted:()=>false;
  let consumed=false;
  return (receipt,now)=>{
    if (consumed) return {state:'consumed'};
    if (!Number.isSafeInteger(now)) return unavailable();
    if (now>=p.deadline) {consumed=true;return {state:'timeout'};}
    try {
      if (permits(scope,p,now)!==true) {consumed=true;return unavailable();}
      if (typeof receipt!=='object'||receipt===null) return {state:'unverified'};
      const snapshot=Object.freeze(Object.fromEntries([...BINDINGS,'status','editable'].map(k=>[k,receipt[k]])));
      if (!BINDINGS.every(k=>snapshot[k]===p[k])||
          !['applied','denied'].includes(snapshot.status)||
          isTrusted(receipt,p,now,snapshot)!==true) return {state:'unverified'};
      consumed=true;
      if (permits(scope,p,now)!==true) return unavailable();
      const applied=snapshot.status==='applied';
      return {state:snapshot.status,openKeyboard:applied&&p.action==='tap'&&snapshot.editable===true};
    } catch {
      consumed=true;
      return unavailable();
    }
  };
}
module.exports={createReceiptMatcher};
