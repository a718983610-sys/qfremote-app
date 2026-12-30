'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../../android-app/lib/core/watchdog_core.dart'),'utf8');
const script=name=>source.match(new RegExp('const String '+name+" = r'''([\\s\\S]*?)''';"))[1];
async function fixture(t,state,active=true){
 const{loadApp}=await import('../webapp/tests/unit/load-app.mjs');const{w,run}=loadApp(t);w.clicked=[];w.driven=[];
 w.document.getElementById('view').innerHTML='<div class="qf-session-layer"><span>Disconnected</span><div id="qfMask"><button data-act="retry">重试</button></div></div>';
 const button=w.document.querySelector('[data-act="retry"]');button.onclick=()=>w.clicked.push('decoy');
 for(const el of w.document.querySelectorAll('*'))el.getBoundingClientRect=()=>({width:100,height:30,top:0,left:0,bottom:30,right:100});
 run('Sess.active='+active+';Sess.state='+JSON.stringify(state)+";Sess.nodeid='device-A';driveConnect=()=>{window.driven.push(Sess.nodeid);return true;};");
 return{w,run};
}
test('mobile watchdog obeys explicit session stop even with a visible retry decoy',async t=>{
 const f=await fixture(t,'idle',false);assert.notEqual(f.run(script('kDetectJs')),'disconnected');assert.equal(f.run(script('kClickJs')),false);assert.equal(f.w.clicked.length,0);
});
test('mobile watchdog delegates to original-device transport recovery instead of clicking a generic mask button',async t=>{
 const f=await fixture(t,'lost');assert.equal(f.run(script('kDetectJs')),'disconnected');assert.equal(f.run(script('kClickJs')),true);
 assert.deepEqual([...f.w.driven],['device-A']);assert.deepEqual([...f.w.clicked],[]);
});
test('a connected session is not retried just because unrelated text says disconnected',async t=>{
 const f=await fixture(t,'connected');assert.equal(f.run(script('kDetectJs')),'ok');assert.equal(f.run(script('kClickJs')),false);assert.equal(f.w.clicked.length,0);
});
