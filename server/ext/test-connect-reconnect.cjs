'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
async function fixture(t,state='lost',stage='peer-connecting',probe='lost'){
 const {loadApp}=await import('../webapp/tests/unit/load-app.mjs');let clock=100000;
 const timers=new Map();let next=0;
 const {w,run}=loadApp(t,{setTimeout:fn=>{const id=++next;timers.set(id,fn);return id;},clearTimeout:id=>timers.delete(id)});
 w.performance.now=()=>clock;
 run([
  "S.user='alice123';Sess.active=true;Sess.gen=4;Sess.nodeid='device-A';Sess.name='Computer';Sess.vm=11;",
  "document.getElementById('view').innerHTML=sessionMarkup('Computer','desktop');",
  "Sess.frame={contentWindow:{location:{href:'https://app.qfremote.top/?qfm=frame&node=device-A'}}};",
  "Sess.t0=1;Sess.stageAt=1;Sess.lostSince=1;Sess.lastLostTry=0;Sess.lostReloaded=true;Sess.reloaded=true;",
  "window.calls=[];window.failures=[];injectFrameGuard=()=>{};injectDeskGestures=()=>{};refreshStageClock=()=>{};",
  "driveConnect=()=>{window.calls.push(Sess.nodeid);return true};armFrameLoad=()=>{};",
  "frameNavigate=url=>window.calls.push(url);showSessionMask=(view,code)=>window.failures.push(code);",
 ].join('\n'));
 run('Sess.state='+JSON.stringify(state)+';Sess.stage='+JSON.stringify(stage)+';probeFrame=()=>'+JSON.stringify(probe));
 run('startSentinel(document.getElementById("view"))');
 const tick=()=>{const fn=timers.get(run('Sess.sentinelTimer'));assert.equal(typeof fn,'function');fn();};
 return{w,run,tick,time:value=>{clock=value;},timers};
}
test('transport drops keep retrying the original device after every former retry deadline and after an hour',async t=>{
 const x=await fixture(t);
 for(const at of [100000,150000,300000,3600000]){x.time(at);x.tick();assert.equal(x.run('Sess.state'),'lost');assert.equal(x.run('Sess.active'),true);}
 assert.equal(x.w.failures.length,0);assert.ok(x.w.calls.length>=4);
 assert.equal(x.w.calls.every(v=>v==='device-A'||v.includes('node=device-A')),true);
});
for(const [stage,probe] of [['iframe-attach','blank'],['iframe-load','blank'],['webapp-ready','blank'],['peer-connecting','binding'],['video-ready','videopending']]){
 test('waiting for '+stage+' does not become a terminal health timeout',async t=>{
  const x=await fixture(t,'connecting',stage,probe);x.tick();
  assert.equal(x.run('Sess.state'),'connecting');assert.equal(x.w.failures.length,0);
  x.run('Sess.forcedConnectN=2;');
  x.time(3700000);x.tick();assert.equal(x.run('Sess.state'),'connecting');
  assert.equal(x.run('Sess.forcedConnectN'),0);
 });
}
test('explicit teardown cancels every later retry without touching another page session',async t=>{
 const a=await fixture(t),b=await fixture(t);
 const old=[...a.timers.values()][0];
 a.run('teardownSession()');const before=a.w.calls.length;
 old();a.time(3700000);old();
 assert.equal(a.run('Sess.active'),false);assert.equal(a.w.calls.length,before);
 b.tick();assert.equal(b.run('Sess.active'),true);assert.equal(b.run('Sess.state'),'lost');
 assert.ok(b.w.calls.length>0);
});
