'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
async function fixture(t){
  const {loadApp,tick}=await import('../webapp/tests/unit/load-app.mjs');
  const {w,run}=loadApp(t);run([
    "S.user='alice123';Sess.active=true;Sess.nodeid='device-A';Sess.name='Computer';Sess.vm=11;",
    "document.getElementById('view').innerHTML=sessionMarkup('Computer','desktop');",
    "const frame=document.createElement('iframe');document.body.appendChild(frame);QF_PRE.frame=frame;",
    "checkSessionIdentity=async()=>({status:'match'});armFrameLoad=()=>{};",
    "frameNavigate=url=>{window.navigated=url};syncSessionFrameGeometry=()=>{};sessDelay=()=>{};",
    "startSentinel=()=>{window.mounted=true};",
  ].join('\n'));
  return{w,run,tick};
}
for(const pre of [
  {ok:true,code:'STALE',fresh:false,online:false},
  {ok:true,code:'OFFLINE',fresh:false,online:false},
  {ok:false,code:'TIMEOUT'},
  {ok:false,code:'AUTH'},
  {ok:true,code:'ONLINE',online:true,fresh:false},
]){
  test('presence observation does not veto an authenticated session attempt: '+pre.code+' fresh='+pre.fresh,async t=>{
    const {run,w}=await fixture(t);w.observation=pre;
    run('checkPresence=async()=>window.observation');
    await run('buildSessionFrame(document.getElementById("view"))');
    assert.equal(run('Sess.adopted'),true);
    assert.equal(w.mounted,true);
    assert.match(w.navigated,/node=device-A/);
    assert.equal(run('Sess.state'),'connecting');
  });
}
test('an unavailable or slow presence service cannot delay mounting and late telemetry cannot replace the active device',async t=>{
  const {run,w,tick}=await fixture(t);let release;
  w.pending=new Promise(resolve=>{release=resolve;});
  run('checkPresence=()=>window.pending');
  const build=run('buildSessionFrame(document.getElementById("view"))');
  await tick();
  const mounted=w.mounted===true;
  run("Sess.nodeid='device-B';Sess.gen++;Sess.preflight=null;");
  release({ok:true,code:'ONLINE',fresh:true,nodeid:'device-A'});
  await build;await tick();
  assert.equal(mounted,true);
  assert.equal(run('Sess.nodeid'),'device-B');
  assert.equal(run('Sess.preflight'),null);
});
test('retrying the same device also mounts without waiting for, or being vetoed by, a stale probe',async t=>{
  const {run,w,tick}=await fixture(t);let release;
  w.pending=new Promise(resolve=>{release=resolve;});run('checkPresence=()=>window.pending');
  const retry=run('retryFromMaskInner(document.getElementById("view"))');
  await tick();const mounted=w.mounted===true;
  release({ok:true,code:'STALE',fresh:false,nodeid:'device-A'});await retry;await tick();
  assert.equal(mounted,true);assert.equal(run('Sess.state'),'connecting');
});
