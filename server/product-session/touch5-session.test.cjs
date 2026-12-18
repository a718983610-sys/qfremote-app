'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createTouchSessionBroker}=require('./touch5-session.cjs');
const base={account:'a',device:'d',session:'s',revision:'r',hostKey:'a'.repeat(64)};
const binding={account:'a',device:'d',session:'s',revision:'r'};
function fixture() {
  const handle={}; let snapshot={...base}; let active=true; let sent=0; let authentic=true;
  let allow=new Set(['input','clipboard:read-host']);
  let work=async (op)=>({...op,status:'applied',editable:true,...(op.action==='copy'?{text:'host'}:{})});
  const create=createTouchSessionBroker({
    authority:{current:h=>h===handle&&active?snapshot:null,permits:(_,s)=>allow.has(s)},
    host:{execute:(_,o,p,signal)=>{sent++;return work(o,p,signal)}, verify:(_,o)=>authentic}
  });
  return {create,handle,drop:()=>{active=false},revise:()=>{snapshot={...base,revision:'r2'}},
    work:w=>{work=w}, trust:v=>{authentic=v}, sent:()=>sent};
}
test('no authority, invented handle or mismatched scope cannot issue',()=>{
  const f=fixture(); assert.equal(createTouchSessionBroker({}),null);
  assert.equal(f.create({}),null);
  assert.equal(f.create(f.handle).begin('tap',{...binding,device:'other'}),null);
  assert.equal(f.sent(),0);
});
test('matching trusted host receipt opens keyboard; duplicate is not sent',async()=>{
  const f=fixture(),p=f.create(f.handle),id=p.begin('tap',binding);
  const r=await p.finish('tap',id,binding,{x:.25,y:.5});
  assert.deepEqual(r,{...binding,id,action:'tap',state:'applied',openKeyboard:true});
  assert.equal((await p.finish('tap',id,binding,{x:.25,y:.5})).state,'unavailable');
  assert.equal(f.sent(),1);
});
test('clipboard direction independent and untrusted receipts do not release text',async()=>{
  const f=fixture(),p=f.create(f.handle);
  assert.equal(p.begin('paste',binding),null);
  f.trust(false);
  assert.equal((await p.finish('copy',p.begin('copy',binding),binding,{})).text,undefined);
  f.trust(true);
  assert.equal((await p.finish('copy',p.begin('copy',binding),binding,{})).text,'host');
});
test('changed revision between begin and send denies without dispatch; bad payload does not dispatch',async()=>{
  const f=fixture(),p=f.create(f.handle);
  assert.equal((await p.finish('scroll',p.begin('scroll',binding),binding,{x:.25,y:.5,delta:0})).state,'unavailable');
  const id=p.begin('tap',binding);f.revise();
  assert.equal((await p.finish('tap',id,binding,{x:.25,y:.5})).state,'unavailable');
  assert.equal(f.sent(),0);
});
test('revocation during dispatch aborts pending host and refuses stale result', {timeout:1500},async()=>{
  const f=fixture(),p=f.create(f.handle);
  let observed=false, enter;
  const entered=new Promise(resolve=>{enter=resolve;});
  f.work((op,payload,signal)=>new Promise(resolve=>{
    signal.addEventListener('abort',()=>{observed=true;resolve({...op,status:'applied'});},{once:true});
    enter();
  }));
  const result=p.finish('tap',p.begin('tap',binding),binding,{x:.25,y:.5});
  await entered;
  f.drop();
  assert.equal((await result).state,'unavailable');assert.equal(observed,true);
});
test('invalid receipt cannot open keyboard, including cross-host identity',async()=>{
  const f=fixture(),p=f.create(f.handle);
  f.work(async o=>({...o,hostKey:'different',status:'applied',editable:true}));
  const r=await p.finish('tap',p.begin('tap',binding),binding,{x:.25,y:.5});
  assert.equal(r.state,'unavailable');assert.equal(r.openKeyboard,undefined);
});

test('actual Ext server exposes private control only with complete explicit bundle', t=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'touch-session-assembly-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  Object.assign(process.env,{QFLIC_DIR:dir,QFEXT_DATA_DIR:dir,QFEXT_DIR:dir,QFEXT_NO_LISTEN:'1'});
  fs.writeFileSync(path.join(dir,'state.json'),JSON.stringify({version:1,accounts:{},keys:{},keyStrHashes:{}}));
  const {createExtServer}=require('../ext/server.js');
  const sessionAuthority={current:()=>null,permits:()=>false};
  assert.equal(createExtServer().createTouchSession,undefined);
  assert.equal(createExtServer(undefined,undefined,{sessionAuthority}).createTouchSession,undefined);
  const s=createExtServer(undefined,undefined,{sessionAuthority,hostInput:{execute:()=>null,verify:()=>false},hostOwnerFor:()=>null});
  assert.equal(typeof s.createTouchSession,'function');
  assert.equal(s.createTouchSession({}),null);
  assert.equal(s.listening,false);
});
