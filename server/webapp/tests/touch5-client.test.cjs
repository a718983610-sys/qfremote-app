const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const dir=path.join(__dirname,'..');
const app=fs.readFileSync(path.join(dir,JSON.parse(fs.readFileSync(path.join(dir,'ASSETS.json'))).files['app.js']),'utf8');
const source=app.split('// TOUCH5 CLIENT BEGIN')[1]?.split('// TOUCH5 CLIENT END')[0];
function fn(name){return vm.runInNewContext((source??'')+'\n'+name,{Date,performance});}
const binding={account:'acct',device:'dev',session:'sess',revision:'rev'};
const id='12345678-1234-1234-1234-123456789abc';
function port(override={}){return {permits:()=>true,begin:async()=>id,finish:async(a,op)=>({state:'applied',id:op,action:a,...binding,openKeyboard:true,...override})};}
test('default does not create an operation',async()=>assert.equal(await fn('qfTouchClient')(binding,null,()=>true).perform('tap',{}),null));
test('tap focus only on matching applied receipt, one operation ID',async()=>{
 const c=fn('qfTouchClient')(binding,port(),()=>true);
 assert.equal((await c.perform('tap',{})).openKeyboard,true);
 assert.equal(await c.perform('tap',{}),null);
 for(const key of ['account','device','session','revision','id','action','state']){
  assert.equal(await fn('qfTouchClient')(binding,port({[key]:'wrong'}),()=>true).perform('tap',{}),null);
 }
 assert.equal((await fn('qfTouchClient')(binding,port(),()=>true).perform('double',{})).openKeyboard,false);
});
test('clipboard permissions are distinct and checked before and after delivery',async()=>{
 const p=port();const seen=[];p.permits=s=>(seen.push(s),s==='clipboard:read-host');
 const c=fn('qfTouchClient')(binding,p,()=>true);
 assert.equal(await c.perform('paste',{}),null);
 assert.equal((await c.perform('copy',{})).state,'applied');
 assert.equal(seen[0],'clipboard:write-host');assert.ok(seen.slice(1).every(s=>s==='clipboard:read-host'));
});
test('view closure during request drops stale focus',async()=>{
 let alive=true; const p=port(),finish=p.finish;p.finish=(...args)=>{alive=false;return finish(...args);};
 assert.equal(await fn('qfTouchClient')(binding,p,()=>alive).perform('tap',{}),null);
});
test('gesture distinguishes scrolling, long press and double tap',()=>{
 const g=fn('qfTouchGesture'),pt=(x,y,t)=>({x,y,t});
 assert.equal(g(pt(0,0,0),pt(0,3,550)).action,'right');
 assert.equal(g(pt(0,50,0),pt(0,0,550)).action,'scroll');
 assert.equal(g(pt(2,2,160),pt(2,2,220),pt(2,2,100)).action,'double');
 assert.equal(g(pt(2,2,0),pt(42,2,220)).action,'scroll');
 assert.equal(g(pt(2,2,0),pt(42,2,220)).axis,'x');
 assert.equal(g(pt(2,2,0),pt(42,2,220)).delta,-40);
});
test('trusted revoke watch rejects mismatch, consumes once, and ignores late callbacks',()=>{
 const watch=fn('qfWatchTouchRevocation'); let fire,stops=0,closed=0;
 assert.equal(watch({},binding,()=>closed++),null);
 const stop=watch({watchRevocation:(scope,cb)=>{assert.equal(scope.session,binding.session);fire=cb;return ()=>stops++;}},binding,()=>closed++);
 assert.equal(typeof stop,'function');fire({...binding,revision:'stale'});assert.equal(closed,0);
 fire(binding);fire(binding);stop();stop();assert.equal(closed,1);assert.equal(stops,1);
});
