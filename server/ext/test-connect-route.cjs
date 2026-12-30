'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
async function fixture(t){
 const{loadApp}=await import('../webapp/tests/unit/load-app.mjs');const{w,run}=loadApp(t);
 run("S.user='alice123';S.auth='in';window.requests=[];nodeMapCache={byName:new Map([['Computer','device-B']]),byId:new Map(),ambig:new Set()};buildSessionFrame=async()=>window.requests.push(Sess.nodeid);wireSession=()=>{};resolveDeviceId=async()=>({ok:true,nodeid:'device-B'});");
 return{w,run};
}
test('a session URL pins the immutable device id instead of a name that another computer can acquire',async t=>{
 const f=await fixture(t);f.run("openSession('desktop',{name:'Computer',nodeid:'device-A'})");
 const route=f.run('parseRoute()');assert.match(route.param,/device-A/);assert.notEqual(route.param,'Computer');
});
test('mobile interprets pinned encoded device routes without turning an id into a name or another mode',t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'connect-route-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const core=path.join(__dirname,'../../android-app/lib/core/session_stage.dart');
 const code=[
  'import '+JSON.stringify(core)+';',
  "void main(){assert(bareNodeId('node//device-A')=='device-A');",
  "for(final vm in [11,12,13]){final r=parseSessionRoute('https://app.qfremote.top/#session/id%3A$vm%3Adevice%2BA');assert(r!=null);assert(r!.nodeid=='device+A');assert(r!.viewMode==vm);}",
  "assert(parseSessionRoute('https://app.qfremote.top/console-engine/?node=device-A&viewmode=13')!.viewMode==13);}",
 ].join('\n');
 const file=path.join(dir,'check.dart');fs.writeFileSync(file,code);
 const r=spawnSync(process.env.GROWTH_DART||'dart',['--enable-asserts',file],{encoding:'utf8',timeout:30000});
 assert.equal(r.status,0,String(r.error||'')+r.stdout+r.stderr);
});
test('refresh of an explicit device-id route cannot resolve the id as another device name',async t=>{
 const f=await fixture(t);f.run("QF_SESS_CTX=null;nodeMapCache.byName.set('id:device-A','device-B');nodeMapCache.byName.set('device-A','device-B');");
 await f.run("Views.session(document.getElementById('view'),'id:device-A')");
 assert.equal(f.run('Sess.nodeid'),'device-A');assert.deepEqual([...f.w.requests],['device-A']);
});
test('reload preserves terminal or files mode on the same immutable target',async t=>{
 for(const [kind,vm]of [['terminal',12],['files',13]]){
  const f=await fixture(t);await f.run("Views.session(document.getElementById('view'),"+JSON.stringify('id:'+vm+':device-A')+")");
  assert.equal(f.run('Sess.nodeid'),'device-A');assert.equal(f.run('Sess.vm'),vm);
 }
});
test('duplicate route rendering for a pinned live session does not tear down or recreate its iframe',async t=>{
 const f=await fixture(t);f.run("Sess.active=true;Sess.nodeid='device-A';Sess.name='Computer';Sess.vm=11;Sess.gen=20;Sess.root=document.getElementById('view');history.replaceState(null,'','#session/id%3A11%3Adevice-A');");
 await f.run('render()');assert.equal(f.run('Sess.gen'),20);assert.equal(f.w.requests.length,0);
});
