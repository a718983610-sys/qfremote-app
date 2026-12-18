const {test}=require('node:test');
const a=require('node:assert/strict');
const {createTouch,normal}=require('../product-touch5.cjs');
const b={account:'a',device:'d',session:'s',revision:'r'};
const id='12345678-1234-1234-1234-123456789abc';
const port={permits:()=>true,begin:async()=>id,finish:async(action,id)=>({...b,id,action,state:'applied',openKeyboard:true})};
test('default no authority',()=>a.equal(createTouch(null,'d',()=>true),null));
test('only delivered matching key is accepted, duplicate is blocked',async()=>{
 const c=createTouch({binding:b,port},'d',()=>true);
 a.equal((await c.perform('key',{code:'KeyA',modifiers:[]})).state,'applied');
 a.equal((await c.perform('key',{code:'KeyA',modifiers:[]})).state,'unavailable');
 for(const k of ['account','device','session','revision','id','action']) {
  const wrong={...port,finish:async(action,id)=>({...await port.finish(action,id),[k]:'wrong'})};
  a.equal((await createTouch({binding:b,port:wrong},'d',()=>true).perform('tap',{x:.1,y:.1})).state,'unavailable');
 }
});
test('closed or revoked after delivery, no success',async()=>{
 let live=true; const p={...port,finish:async(action,id)=>{live=false;return port.finish(action,id);}};
 a.equal((await createTouch({binding:b,port:p},'d',()=>live).perform('tap',{x:.2,y:.3})).state,'unavailable');
 a.equal(createTouch({binding:b,port},'different',()=>true),null);
});
test('clipboard permissions are separate; no local read when denied',async()=>{
 let reads=0;const p={...port,permits:s=>s==='clipboard:read-host'};
 const c=createTouch({binding:b,port:p},'d',()=>true,{readText:()=>{reads++;return 'x';}});
 a.equal((await c.perform('paste',{})).state,'unavailable');a.equal(reads,0);
});
test('only valid bounded action data',()=>{
 a.equal(normal('key',{code:'arbitrary',modifiers:[]}),null);
 a.equal(normal('tap',{x:0.1,y:0.1,account:'spoof'}),null);
 a.equal(normal('scroll',{x:.1,y:.5,delta:9999}),null);
});
test('bound revoke watch ignores stale notifications, closes once and detaches',()=>{
 const {watchRevocation}=require('../product-touch5.cjs');
 const b={account:'a',device:'d',session:'s',revision:'r'};
 let fire,retired=0,unsub=0;
 a.equal(watchRevocation({binding:b,port:{}},()=>retired++),null);
 const stop=watchRevocation({binding:b,port:{watchRevocation:(scope,cb)=>{a.deepEqual(scope,b);fire=cb;return ()=>unsub++;}}},()=>retired++);
 fire({...b,session:'wrong'});a.equal(retired,0);fire(b);fire(b);stop();stop();
 a.equal(retired,1);a.equal(unsub,1);
});
