'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {generateKeyPairSync,sign,createHash}=require('node:crypto');
const {createHostControlConsent,hostDecisionBytes,requireHostControl}=require('./host-control-consent.cjs');
const {createTouchSessionBroker}=require('./touch5-session.cjs');
const input='input',read='clipboard:read-host',write='clipboard:write-host';
function fixture() {
  const host=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const wrong=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const j=host.publicKey.export({format:'jwk'});
  const fp=createHash('sha256').update(Buffer.concat([Buffer.from([4]),Buffer.from(j.x,'base64url'),Buffer.from(j.y,'base64url')])).digest('hex');
  const bind={account:'pilot-a',device:'host-1',session:'session-1',revision:'rev-1',hostKey:fp};
  const handle={}; let live=bind,views=0,clock=100000,basePermitted=true;
  const upstream={current:h=>h===handle?live:null,permits:h=>h===handle&&basePermitted};
  const start=(extra={})=>createHostControlConsent({hostPublicKey:host.publicKey,binding:bind,current:()=>live,
    retireView:(b)=>{assert.deepEqual(b,bind);views++;},now:()=>clock,...extra});
  const owner=start();
  const signed=(c,choice,keys=host)=>sign('sha256',hostDecisionBytes(c,choice),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
  const accept=(s,choice='allow')=>{const c=owner.prepare(s);return owner.accept(c,choice,signed(c,choice));};
  return {bind,handle,owner,start,signed,accept,wrong,host,views:()=>views,advance:x=>{clock+=x;},stop:()=>{live=null;},noBase:()=>{basePermitted=false;},upstream};
}
test('default denies, one signed decision grants only one exact scope',()=>{
 const f=fixture();assert.equal(f.owner.permits(input,f.bind),false);
 const a=f.accept(input);assert.match(a.digest,/^[a-f0-9]{64}$/);assert.equal(a.scope,input);
 for(const [s,v] of [[input,true],[read,false],[write,false]])assert.equal(f.owner.permits(s,f.bind),v);
 const b=f.accept(read);const c=f.accept(write);assert.notEqual(a.digest,b.digest);assert.notEqual(b.digest,c.digest);
 assert.equal(f.owner.permits(read,f.bind),true);assert.equal(f.owner.permits(write,f.bind),true);
 assert.equal(f.owner.prepare('view'),null);
});
test('challenged scope/session/host cannot be changed; bad signature does not consume good challenge',()=>{
 const f=fixture(),c=f.owner.prepare(read),sig=f.signed(c,'allow');
 for(const altered of [{...c,scope:write},{...c,session:'different'},{...c,revision:'new'},{...c,expiresAt:c.expiresAt+1}])
   assert.equal(f.owner.accept(altered,'allow',sig),null);
 assert.equal(f.owner.accept(c,'allow',f.signed(c,'allow',f.wrong)),null);
 assert.equal(f.owner.accept(c,'deny',sig),null);
 assert.ok(f.owner.accept(c,'allow',sig));assert.equal(f.owner.accept(c,'allow',sig),null);
});
test('separate signed denial does not grant or leak a different scope',()=>{
 const f=fixture();f.accept(read);const r=f.accept(write,'deny');assert.equal(r.decision,'deny');
 assert.equal(f.owner.permits(read,f.bind),true);assert.equal(f.owner.permits(write,f.bind),false);
});
test('expired decision and wrong host key both fail closed',()=>{
 const f=fixture(),c=f.owner.prepare(input);f.advance(16000);
 assert.equal(f.owner.accept(c,'allow',f.signed(c,'allow')),null);
 assert.equal(f.start({hostPublicKey:f.wrong.publicKey}),null);
});
test('scope revocation requires its signed fresh challenge; closes session, clears once, blocks regrant',()=>{
 const f=fixture();f.accept(read);f.accept(write);const c=f.owner.prepare(read);
 assert.equal(f.owner.accept(c,'revoke',f.signed(c,'allow')),null);
 const r=f.owner.accept(c,'revoke',f.signed(c,'revoke'));assert.equal(r.decision,'revoke');assert.equal(r.scope,read);
 assert.equal(f.views(),1);assert.equal(f.owner.permits(read,f.bind),false);assert.equal(f.owner.permits(write,f.bind),false);
 assert.equal(f.owner.prepare(read),null);assert.equal(f.owner.accept(c,'revoke',f.signed(c,'revoke')),null);assert.equal(f.views(),1);
});
test('no local consent object or upstream approval means no remote port/actions',()=>{
 const f=fixture(),fake={permits:()=>true},host={execute:()=>null,verify:()=>true};
 assert.equal(requireHostControl(f.upstream,()=>fake,()=>{})?.authority.current(f.handle),null);
 const gate=requireHostControl(f.upstream,()=>f.owner,()=>{});
 const port=createTouchSessionBroker({authority:gate.authority,host})(f.handle);
 assert.equal(port.begin('tap',f.bind),null);
 f.accept(input);assert.equal(port.permits(input,f.bind),true);f.noBase();assert.equal(port.permits(input,f.bind),false);
});
test('revocation synchronously invalidates authority and aborts in-flight broker, ignoring late receipt',async()=>{
 const f=fixture();f.accept(input);let port,expected,signal;
 const gate=requireHostControl(f.upstream,()=>f.owner,()=>port?.close());
 let started;const ready=new Promise(r=>{started=r});
 const host={execute:(b,op,p,s)=>{signal=s;started();return new Promise(r=>{expected=()=>r({...op,status:'applied',editable:true});});},verify:()=>true};
 port=createTouchSessionBroker({authority:gate.authority,host})(f.handle);
 const id=port.begin('tap',f.bind);assert.ok(id);
 const pending=port.finish('tap',id,f.bind,{x:.5,y:.5});await ready;
 f.accept(input,'revoke');assert.equal(signal.aborted,true);assert.equal(f.views(),1);expected();
 assert.equal((await pending).state,'unavailable');assert.equal(port.begin('tap',f.bind),null);
});
test('upstream loss retires the view and cannot recover with the stale grant',()=>{
 const f=fixture();f.accept(read);f.stop();assert.equal(f.owner.permits(read,f.bind),false);assert.equal(f.views(),1);
 assert.equal(f.owner.prepare(read),null);
});
test('actual Ext factory refuses old injection shape and enforces explicit owner lookup',t=>{
 const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'owner-ext-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 Object.assign(process.env,{QFLIC_DIR:dir,QFEXT_DATA_DIR:dir,QFEXT_DIR:dir,QFEXT_NO_LISTEN:'1'});
 fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({version:1,accounts:{},keys:{},keyStrHashes:{}}));
 const {createExtServer}=require('../ext/server.js');
 const f=fixture(),hostInput={execute:()=>null,verify:()=>false},sessionAuthority=f.upstream;
 assert.equal(createExtServer(undefined,undefined,{sessionAuthority,hostInput}).createTouchSession,undefined);
 const s=createExtServer(undefined,undefined,{sessionAuthority,hostInput,hostOwnerFor:h=>h===f.handle?f.owner:null});
 assert.equal(s.listening,false);assert.equal(s.createTouchSession({}),null);
 const p=s.createTouchSession(f.handle);assert.ok(p);assert.equal(p.begin('copy',f.bind),null);
 let retired=0;assert.equal(p.watchRevocation({...f.bind,session:'old'},()=>retired++),null);
 const detach=p.watchRevocation(f.bind,notice=>{
   assert.deepEqual(notice,{account:f.bind.account,device:f.bind.device,session:f.bind.session,revision:f.bind.revision});
   retired++;
 });
 assert.equal(typeof detach,'function');
 f.accept(read);assert.ok(p.begin('copy',f.bind));f.accept(read,'revoke');
 assert.equal(s.createTouchSession(f.handle),null);assert.equal(p.begin('copy',f.bind),null);assert.equal(retired,1);detach();
});
test('each scope challenge is single-current; grant expiry and trusted disconnect retire view',()=>{
 const f=fixture(),c=f.owner.prepare(input),next=f.owner.prepare(input);
 assert.equal(f.owner.accept(c,'allow',f.signed(c,'allow')),null);
 assert.ok(f.owner.accept(next,'allow',f.signed(next,'allow')));
 f.advance(120000);assert.equal(f.owner.permits(input,f.bind),false);assert.equal(f.views(),1);
 const g=fixture();g.accept(input);g.owner.invalidate();g.owner.invalidate();
 assert.equal(g.views(),1);assert.equal(g.owner.permits(input,g.bind),false);
});
