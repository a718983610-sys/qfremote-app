'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {generateKeyPairSync,sign,createHash}=require('node:crypto');
const {createTouchSessionBroker}=require('./touch5-session.cjs');
const {createBoundTouchHost,createHostReceiptVerifier}=require('./touch5-host.cjs');
const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const jwk=publicKey.export({format:'jwk'});
const hostKey=createHash('sha256').update(Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x,'base64url'),Buffer.from(jwk.y,'base64url')])).digest('hex');
const binding={account:'A',device:'D',session:'S',revision:'R',hostKey},point={x:.2,y:.4};
function make({transform=r=>r,tap=async()=>({applied:true,focus:'editable'}),after=null}={}){
  const can=new Set(['input','clipboard:read-host']);let calls=0;
  const execute=createBoundTouchHost({
    binding,receiptPublicKey:publicKey,
    signReceipt:bytes=>sign('sha256',bytes,{key:privateKey,dsaEncoding:'ieee-p1363'}),
    isAllowed:(b,scope)=>can.has(scope),
    perform:async(a,p,signal)=>{calls++; const r=a==='copy'?{applied:true,text:'host'}:await tap(a,p,signal);after?.(can);return r;}
  });
  const host={execute:async(...args)=>transform(await execute(...args)),verify:createHostReceiptVerifier(publicKey)};
  const handle={};const authority={current:h=>h===handle?binding:null,permits:()=>true};
  return {port:createTouchSessionBroker({authority,host})(handle),execute,can,calls:()=>calls};
}
const go=(p,a,payload)=>p.finish(a,p.begin(a,binding),binding,payload);
test('broker only opens keyboard after signed editable host focus',async()=>{
 const f=make();
 assert.equal((await go(f.port,'tap',point)).openKeyboard,true);
 const secure=make({tap:async()=>({applied:true,focus:'secure'})});
 assert.equal((await go(secure.port,'tap',point)).openKeyboard,false);
});
test('read and write clipboard are separate at host and signed text cannot be substituted',async()=>{
 const f=make();assert.equal((await go(f.port,'paste',{text:'local'})).state,'unavailable');assert.equal(f.calls(),0);
 assert.equal((await go(f.port,'copy',{})).text,'host');
 const tampered=make({transform:r=>({...r,text:'tampered'})});
 assert.equal((await go(tampered.port,'copy',{})).state,'unavailable');
});
test('host checks own live authority after action and before any signed success',async()=>{
 const f=make({after:can=>can.delete('input')});
 assert.equal((await go(f.port,'tap',point)).state,'unavailable');
 assert.equal(f.calls(),1);
});

test('scroll carries optional axis and diagnostic host timing without weakening the signed receipt',async()=>{
 const f=make();
 const r=await go(f.port,'scroll',{x:.2,y:.4,delta:-12,axis:'x'});
 assert.equal(r.state,'applied');
 assert.equal(typeof r.timing,'object');
 assert.equal(Number.isFinite(r.timing.serverReceivedAtMs),true);
 assert.equal(Number.isFinite(r.timing.serverReplyAtMs),true);
 assert.equal(Number.isFinite(r.timing.hostPerformMs),true);
 assert.equal(r.openKeyboard,false);
 assert.equal((await go(f.port,'scroll',{x:.2,y:.4,delta:-12,axis:'z'})).state,'unavailable');
});

test('touchpad relative move and button actions pass strict input normalization',async()=>{
 const f=make();
 const m=await go(f.port,'move',{dx:4,dy:-3});
 assert.equal(m.state,'applied');
 assert.equal(typeof m.timing,'object');
 assert.equal((await go(f.port,'move',{dx:0,dy:0})).state,'unavailable');
 assert.equal((await go(f.port,'move',{dx:1.5,dy:0})).state,'unavailable');
 for(const a of ['click','doubleClick','rightClick','leftDown','leftUp']){
  assert.equal((await go(f.port,a,{})).state,'applied',a);
  assert.equal((await go(f.port,a,{extra:1})).state,'unavailable',a+' extra');
 }
});
test('host refuses operation for another revision or stale operation before effect',async()=>{
 const f=make();
 const op={...binding,action:'tap',deadline:Date.now()-1,id:'a0c35540-6692-4680-b18a-2a7a98720faf'};
 const signal=new AbortController().signal;
 assert.equal(await f.execute(binding,op,point,signal),null);
 assert.equal(await f.execute(binding,{...op,deadline:Date.now()+1000,revision:'another'},point,signal),null);
 assert.equal(f.calls(),0);
});
