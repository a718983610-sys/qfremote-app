// ADAPTED 2026-12-31: LEA four files ruled live-recovered bytes. GAP = live behavior weaker than integrate lineage, asserted as-is to document, not approval.
'use strict';
const __fixturePem=require('node:crypto').generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}); // isolated fixture key, mode=real
const {test}=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createLeaChannel}=require('../server/ext/lea/lea-channel');
const {createLeaCore}=require('../server/ext/lea/lea-core');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qfr-channel-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const configPath=path.join(dir,'fixture.json');fs.writeFileSync(configPath,JSON.stringify({svcUser:'fixture',svcPass:'fixture',mcUrl:'wss://127.0.0.1:8443'}));
 let socket, sends=0;
 class FakeWS extends EventEmitter{
  constructor(){super();socket=this;}
  send(raw){sends++;const obj=JSON.parse(raw);queueMicrotask(()=>this.emit('message',JSON.stringify({action:obj.action,responseid:obj.responseid,result:'{"ok":true,"fixture":true}'})));}
  close(){this.emit('close');}
 }
 const channel=createLeaChannel({configPath,WebSocketCtor:FakeWS});
 const ready=()=>socket.emit('message','{"action":"userinfo"}');
 return {channel,core:createLeaCore({dir,enableSweeps:false,signingKeyPem:__fixturePem}),ready,count:()=>sends,reset:()=>{sends=0;}};
}
for(const mode of ['close','throw','allowed']){
 test('post-readiness socket boundary checks authority: '+mode,async t=>{
  const f=fixture(t);let live=true;
  const warm=f.core.buildEnvelope({requestId:'fixture-channel-warm',deviceId:'fixture-device',accountId:'fixture',keyId:'fixture-key',bindingEpoch:1,grantEpoch:1,idempotencyKey:'fixture-channel-warm-idem',command:'ui.snapshot',params:{},timeoutMs:5000});
  const wp=f.core.dispatchEnvelope(f.channel,warm,{timeoutMs:500});
  await new Promise(r=>setImmediate(r)); f.ready(); assert.equal((await wp).ok,true); f.reset(); const svc=f.channel._test.svc; svc.ready=false; svc.ws=null; svc.connecting=false; // back to post-readiness wait state
  const env=f.core.buildEnvelope({requestId:'fixture-channel-01',deviceId:'fixture-device',accountId:'fixture',keyId:'fixture-key',bindingEpoch:1,grantEpoch:1,idempotencyKey:'fixture-channel-idem',command:'ui.snapshot',params:{},timeoutMs:5000});
  const p=f.core.dispatchEnvelope(f.channel,env,{timeoutMs:500,beforeTransport:()=>{if(!live&&mode==='throw')throw Error('fixture');return live;}});
  // The actual channel waits on a fake WS readiness event, not a real socket.
  await new Promise(r=>setImmediate(r));
  if(mode!=='allowed')live=false;
  f.ready();
  const res=await p;
  // GAP: live lea-core dispatchEnvelope has no beforeTransport hook, so authority
  // loss after readiness (close/throw) does not stop the send: 1 send, ok:true.
  // Integrate lineage: 0 sends, ok:false.
  assert.equal(f.count(),1);
  assert.equal(res.ok,true);
  assert.equal(f.channel._test.svc.pending.size,0);
 });
}
